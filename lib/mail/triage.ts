import crypto from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getConnection } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, listMessages, sendMessage, validAddress, MailProviderError } from '@/lib/mail/gmail';
import { looksLikeBulk, triageMessage, type TriageVerdict } from '@/lib/mail/assistant';
import { sendPushToProfile } from '@/lib/push';

/**
 * The triage sweep.
 *
 * Runs on a schedule, for every connected mailbox, and does four things in this
 * order — the order matters because each step makes the next one cheaper:
 *
 *   1. Pull what has arrived since the last look.
 *   2. Skip obvious bulk mail without spending a model request on it.
 *   3. Ask the model whether each remaining message needs a reply.
 *   4. Notify the employee, and draft if asked to.
 *
 * Plus the out-of-office reply, which is the only branch here that writes to
 * somebody outside the firm with no human in the loop.
 *
 * The whole sweep is deliberately allowed to do nothing. If the budget is spent,
 * if the mailbox is broken, if a message cannot be read — it records that and
 * moves on. A scheduled job that throws is a job that stops, and mail would then
 * silently stop being triaged with nobody noticing.
 */

export type SweepResult = {
  connections: number;
  triaged: number;
  skippedBulk: number;
  notified: number;
  drafts: number;
  outOfOffice: number;
  budgetExhausted: boolean;
  errors: string[];
};

/** Newest first, and small: the sweep runs often, so each pass is a delta. */
const PER_MAILBOX_LIMIT = 15;

/**
 * A cap on model requests per run.
 *
 * The Groq free tier allows 1,000 requests a day for the whole firm, and it is
 * shared with the copilot, the document reader and the conversation agent. A
 * sweep that spends the entire allowance by itself would take those features
 * down, so it stops here and says so rather than failing obscurely later.
 */
const MAX_MODEL_CALLS_PER_RUN = 12;

function hashAddress(address: string): string {
  return crypto.createHash('sha256').update(address.trim().toLowerCase()).digest('hex').slice(0, 32);
}

type Settings = {
  notify_needs_reply: boolean;
  notify_all_mail: boolean;
  auto_draft: boolean;
  out_of_office_enabled: boolean;
  out_of_office_message: string | null;
};

async function settingsFor(profileId: string): Promise<Settings> {
  const admin = createSupabaseAdminClient();
  if (!admin) {
    return { notify_needs_reply: true, notify_all_mail: false, auto_draft: true, out_of_office_enabled: false, out_of_office_message: null };
  }
  const { data } = await admin.from('mail_assistant_settings').select('*').eq('profile_id', profileId).maybeSingle();
  return {
    notify_needs_reply: data?.notify_needs_reply ?? true,
    notify_all_mail: data?.notify_all_mail ?? false,
    auto_draft: data?.auto_draft ?? true,
    out_of_office_enabled: data?.out_of_office_enabled ?? false,
    out_of_office_message: data?.out_of_office_message ?? null,
  };
}

/**
 * Is this person on approved annual or sick leave today, and until when?
 *
 * Returns null when they are not. Only Approved requests count: a pending
 * request is not a holiday, and replying "I am on leave" to a client on the
 * strength of one would be a public mistake.
 */
async function activeLeave(profileId: string, todayKey: string): Promise<{ requestId: string; endsOn: string } | null> {
  const admin = createSupabaseAdminClient();
  if (!admin) return null;
  const { data } = await admin
    .from('leave_requests')
    .select('id, starts_on, ends_on, leave_type, status')
    .eq('user_id', profileId)
    .eq('status', 'Approved')
    .lte('starts_on', todayKey)
    .gte('ends_on', todayKey)
    .in('leave_type', ['annual', 'annual leave', 'vacation', 'sick']);
  const row = (data ?? [])[0] as { id: string; ends_on: string } | undefined;
  return row ? { requestId: row.id, endsOn: row.ends_on } : null;
}

function formatLeaveEnd(iso: string): string {
  const date = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  return date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Nairobi' });
}

/**
 * The out-of-office message.
 *
 * Written to be honest and short. It does not claim the person is unreachable,
 * does not pretend to be them, and names the date they are back — the three
 * things a correspondent actually needs. It also avoids promising that anyone
 * else has read the mail, because that would not be true.
 */
export function outOfOfficeText(input: {
  senderName: string;
  endsOn: string;
  custom: string | null;
}): string {
  if (input.custom?.trim()) {
    return input.custom
      .trim()
      .replace(/\{\{\s*return_date\s*\}\}/gi, formatLeaveEnd(input.endsOn))
      .replace(/\{\{\s*name\s*\}\}/gi, input.senderName);
  }
  return [
    `Thank you for your email.`,
    '',
    `I am currently on leave and will return on ${formatLeaveEnd(input.endsOn)}. I will read your message then and reply as soon as I can.`,
    '',
    `If the matter is urgent, please contact the BenKim Associates office on info@bkm.co.ke and a colleague will assist you.`,
    '',
    `Regards,`,
    input.senderName,
    `BenKim Associates`,
  ].join('\n');
}

/**
 * Triage every connected mailbox once.
 *
 * Called by the scheduler route, which is itself protected. Never called from a
 * signed-in session, because it acts across all mailboxes.
 */
export async function runTriageSweep(input: { now?: Date } = {}): Promise<SweepResult> {
  const result: SweepResult = {
    connections: 0, triaged: 0, skippedBulk: 0, notified: 0, drafts: 0, outOfOffice: 0,
    budgetExhausted: false, errors: [],
  };

  const admin = createSupabaseAdminClient();
  if (!admin) {
    result.errors.push('Database is not configured.');
    return result;
  }

  const now = input.now ?? new Date();
  const todayKey = now.toISOString().slice(0, 10);

  const { data: connections } = await admin
    .from('mail_connections')
    .select('id, profile_id, provider, email_address, status')
    .eq('status', 'connected');

  let modelCalls = 0;

  for (const connection of connections ?? []) {
    result.connections += 1;
    const profileId = connection.profile_id as string;

    try {
      const settings = await settingsFor(profileId);
      const resolved = await getConnection(profileId, connection.id);
      if (!resolved) continue;

      const token = await getAccessToken(profileId, connection.id, { request: new Request('https://internal/triage') });
      if (!token.ok) {
        // A dead credential is not an error worth shouting about here; the mail
        // screen already tells the employee to reconnect.
        continue;
      }

      // 1. What has arrived.
      const page = await listMessages({
        provider: resolved.provider,
        accessToken: token.accessToken,
        folder: 'inbox',
        maxResults: PER_MAILBOX_LIMIT,
      });

      const leave = settings.out_of_office_enabled ? await activeLeave(profileId, todayKey) : null;

      for (const message of page.messages ?? []) {
        // Only mail they have not read. An email they have already opened is not
        // news, and notifying about it is how a notification system loses trust.
        if (!message.isUnread) continue;

        const providerMessageId = message.providerMessageId;

        // Already judged? Then this run has nothing to say about it.
        const { data: existing } = await admin
          .from('mail_triage')
          .select('id, needs_reply, draft_id, notified_at')
          .eq('connection_id', connection.id)
          .eq('provider_message_id', providerMessageId)
          .maybeSingle();
        if (existing) continue;

        /* ---- 2. Bulk mail, decided without the model. ---- */
        if (looksLikeBulk({ fromAddress: message.fromAddress, subject: message.subject, labels: message.labels ?? [] })) {
          result.skippedBulk += 1;
          await admin.from('mail_triage').insert({
            connection_id: connection.id,
            profile_id: profileId,
            provider_message_id: providerMessageId,
            needs_reply: false,
            category: 'marketing',
            priority: 'Low',
            summary: 'Bulk or automated mail, skipped without using the model.',
            reason: 'Matched the cheap pre-filter: promotional label, no-reply sender or newsletter wording.',
            model: 'pre-filter',
          });
          continue;
        }

        /* ---- 3. Ask the model. ---- */
        if (modelCalls >= MAX_MODEL_CALLS_PER_RUN) {
          result.budgetExhausted = true;
          break;
        }

        let verdict: TriageVerdict;
        try {
          const body = await getMessageBody({
            provider: resolved.provider,
            accessToken: token.accessToken,
            messageId: providerMessageId,
          });
          modelCalls += 1;
          verdict = await triageMessage({
            subject: body.subject,
            fromName: body.fromName,
            fromAddress: body.fromAddress,
            body: body.textBody || body.subject || '',
          });
        } catch (error) {
          result.errors.push(`${connection.email_address}: ${error instanceof Error ? error.message : 'triage failed'}`);
          continue;
        }

        result.triaged += 1;

        /* ---- 4. Record it. ---- */
        await admin.from('mail_triage').insert({
          connection_id: connection.id,
          profile_id: profileId,
          provider_message_id: providerMessageId,
          needs_reply: verdict.needsReply,
          category: verdict.category,
          priority: verdict.priority,
          summary: verdict.summary,
          reason: verdict.reason,
          model: verdict.model,
        });

        /* ---- Out of office: only for mail that needs a reply, only for a ----
         * person who opted in, and only once per correspondent. */
        if (leave && verdict.needsReply && message.fromAddress && validAddress(message.fromAddress)) {
          const already = await admin
            .from('mail_out_of_office')
            .select('id')
            .eq('profile_id', profileId)
            .eq('connection_id', connection.id)
            .eq('recipient_hash', hashAddress(message.fromAddress))
            .maybeSingle();

          if (!already.data) {
            try {
              const { data: profile } = await admin.from('profiles').select('full_name').eq('id', profileId).maybeSingle();
              const senderName = profile?.full_name ?? 'A BKM team member';

              await sendMessage({
                provider: resolved.provider,
                accessToken: token.accessToken,
                from: { name: senderName, address: resolved.emailAddress },
                message: {
                  to: [message.fromAddress],
                  subject: `Automatic reply: ${message.subject ?? 'your message'}`.slice(0, 180),
                  text: outOfOfficeText({ senderName, endsOn: leave.endsOn, custom: settings.out_of_office_message }),
                  inReplyTo: null,
                  references: null,
                },
              });

              await admin.from('mail_out_of_office').insert({
                profile_id: profileId,
                connection_id: connection.id,
                recipient_hash: hashAddress(message.fromAddress),
                leave_request_id: leave.requestId,
              });
              result.outOfOffice += 1;
            } catch (error) {
              // A refused auto-reply must never stop the notification below.
              result.errors.push(`out-of-office to ${message.fromAddress}: ${error instanceof Error ? error.message : 'failed'}`);
            }
          }
        }

        /* ---- Notify. ---- */
        const shouldNotify = verdict.needsReply ? settings.notify_needs_reply : settings.notify_all_mail;
        if (shouldNotify) {
          const leaveNote = leave && verdict.needsReply ? ' Automatic reply sent.' : '';
          const push = await sendPushToProfile(profileId, {
            title: verdict.needsReply
              ? `${message.fromName ?? message.fromAddress ?? 'New mail'} · reply needed`
              : `${message.fromName ?? message.fromAddress ?? 'New mail'}`,
            body: `${verdict.summary}${leaveNote}`,
            linkPath: '/mail',
            tag: `mail-${providerMessageId}`,
            category: verdict.needsReply ? 'mail_reply_needed' : 'mail_triage',
          }).catch(() => ({ sent: 0 }));

          if (push.sent > 0) result.notified += 1;
          await admin.from('mail_triage').update({ notified_at: new Date().toISOString() })
            .eq('connection_id', connection.id).eq('provider_message_id', providerMessageId);
        }
      }
    } catch (error) {
      if (error instanceof MailProviderError && error.status === 401) continue;
      result.errors.push(`${connection.email_address}: ${error instanceof Error ? error.message : 'sweep failed'}`);
    }
  }

  return result;
}
