import crypto from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getConnection } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, listMessages, sendMessage, validAddress, inboxVersion, createDraft, MailProviderError } from '@/lib/mail/gmail';
import { saveMessages } from '@/lib/mail/store';
import { readMessage, writeDraft, looksLikeBulk, triageMessage, type TriageVerdict } from '@/lib/mail/assistant';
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
  /** Mailboxes whose history id had not changed, so nothing was fetched. */
  skippedUnchanged: number;
  /** Real messages found in Spam or Trash that the firm should answer. */
  rescued: number;
  errors: string[];
};

/**
 * How much of each mailbox the sweep looks at in one pass.
 *
 * This was 15, on the reasoning that a sweep running every five minutes only
 * ever needs the delta. The reasoning held while the job actually ran every five
 * minutes. It stopped holding the moment the schedule had a window: mail that
 * arrived after the job's last run of the day was still outside the newest 15
 * by the time it ran again, and a message that was never in the window could
 * never be triaged at all. Fifty-six messages in one mailbox were in that state.
 *
 * Eighty is chosen so a day of quiet mail still fits inside one pass after an
 * outage, while the per-run model budget below keeps the cost bounded: bulk mail
 * is settled without the model, and anything over budget is picked up next run.
 */
const PER_MAILBOX_LIMIT = 80;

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
    return { notify_needs_reply: true, notify_all_mail: false, auto_draft: false, out_of_office_enabled: false, out_of_office_message: null };
  }
  const { data } = await admin.from('mail_assistant_settings').select('*').eq('profile_id', profileId).maybeSingle();
  return {
    notify_needs_reply: data?.notify_needs_reply ?? true,
    notify_all_mail: data?.notify_all_mail ?? false,
    auto_draft: data?.auto_draft ?? false,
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
export async function runTriageSweep(input: { now?: Date; connectionId?: string; force?: boolean } = {}): Promise<SweepResult> {
  const result: SweepResult = {
    connections: 0, triaged: 0, skippedBulk: 0, notified: 0, drafts: 0, outOfOffice: 0,
    budgetExhausted: false, skippedUnchanged: 0, rescued: 0, errors: [],
  };

  const admin = createSupabaseAdminClient();
  if (!admin) {
    result.errors.push('Database is not configured.');
    return result;
  }

  const now = input.now ?? new Date();
  const todayKey = now.toISOString().slice(0, 10);

  const connectionQuery = admin
    .from('mail_connections')
    .select('id, profile_id, provider, email_address, status')
    .eq('status', 'connected');
  // A person pressing "catch up now" wants their own mailbox read, not the whole
  // firm's — and wants it read even if the cheap unchanged-mailbox check would
  // have said there is nothing to do.
  const { data: connections } = await (input.connectionId ? connectionQuery.eq('id', input.connectionId) : connectionQuery);

  let modelCalls = 0;

  for (const connection of connections ?? []) {
    result.connections += 1;
    const profileId = connection.profile_id as string;

    try {
      const settings = await settingsFor(profileId);
      const resolved = await getConnection(profileId, connection.id);
      if (!resolved) continue;
      const { data: ownedMailboxes } = await admin.from('mail_connections').select('email_address')
        .eq('profile_id', profileId).eq('status', 'connected');
      const ownedAddresses = new Set((ownedMailboxes ?? []).map((row: { email_address: string }) => row.email_address.trim().toLowerCase()).filter(Boolean));

      const token = await getAccessToken(profileId, connection.id, { request: new Request('https://internal/triage') });
      if (!token.ok) continue;

      /* ---- Step 0: has anything changed at all? ----------------------------
       * One tiny call. If Gmail's history id is the one we saw last time, there
       * is nothing new and this mailbox costs us almost nothing this run. Before
       * this, every sweep listed and fetched fifteen messages whether or not a
       * single email had arrived — which is precisely the waste the employee
       * asked to avoid.
       */
      const version = await inboxVersion({ provider: resolved.provider, accessToken: token.accessToken }).catch(() => null);
      const { data: stateRow } = await admin
        .from('mail_sync_state')
        .select('triage_version')
        .eq('connection_id', connection.id)
        .maybeSingle();

      // Its own column, not mail_sync_state.cursor: that one belongs to the
      // folder sync the inbox screen depends on, and sharing it would mean each
      // consumer overwriting the other's idea of where it got to.
      const lastVersion = (stateRow?.triage_version as string | null) ?? null;
      if (!input.force && version && lastVersion && version === lastVersion) {
        result.skippedUnchanged += 1;
        continue;
      }

      /* ---- Step 1: what is here. ------------------------------------------
       * The "wide" scope, not INBOX: Gmail's filters can put a client's email in
       * Spam, a swipe can archive it, and a rule can file it. Reading only the
       * inbox answers a different question from the one being asked.
       */
      const page = await listMessages({
        provider: resolved.provider,
        accessToken: token.accessToken,
        folder: 'wide',
        maxResults: PER_MAILBOX_LIMIT,
      });

      /* Put what we just read into the store.
       *
       * Without this the sweep judged mail that existed nowhere the interface
       * could see: a message rescued from Spam would be classified, notified
       * about, and then be absent from the Needs reply list, because that list
       * joins verdicts to stored messages. It is also why a newly arrived email
       * only appeared after a manual refresh — the sweep had read it, but never
       * written it down.
       *
       * Headers and snippets only, exactly like the folder sync: bodies are
       * still fetched one at a time, by a person, when they open a message.
       * This sits inside the unchanged-mailbox gate, so a quiet run still writes
       * nothing at all.
       */
      await saveMessages(connection.id, page.messages).catch((error) => {
        result.errors.push(`${connection.email_address}: could not store mail: ${error instanceof Error ? error.message : 'failed'}`);
      });

      const leave = settings.out_of_office_enabled ? await activeLeave(profileId, todayKey) : null;
      let rateLimited = false;

      // The name that goes on a draft is the employee's, not the firm's: they
      // will read it and send it, so it should already look like their writing.
      let profileName = resolved.emailAddress;
      if (settings.auto_draft) {
        const { data: profileRow } = await admin.from('profiles').select('full_name').eq('id', profileId).maybeSingle();
        if (profileRow?.full_name) profileName = String(profileRow.full_name);
      }
      // Loud mail is triaged after quiet mail. If the budget runs out mid-run, it
      // should run out on a newsletter rather than on the client email that
      // arrived at the same time.
      const ordered = [...(page.messages ?? [])].sort((a, b) => Number(a.isUnread === false) - Number(b.isUnread === false));
      // A sent Work→Mail handoff can land in another mailbox owned by the same
      // staff member. It is an outgoing proposal copy, not an inbound request;
      // never notify or auto-draft a reply to our own generated attachment.
      const { data: handoffRows } = await admin.from('ai_handoff_queue').select('payload')
        .eq('actor_id', profileId).eq('status', 'completed').order('created_at', { ascending: false }).limit(500);
      const handoffPairs = new Set((handoffRows ?? []).flatMap((row: { payload?: Record<string, unknown> | null }) => {
        const payload = row.payload as { senderEmail?: string; recipient?: { email?: string } } | null;
        const sender = payload?.senderEmail?.toLowerCase(); const recipient = payload?.recipient?.email?.toLowerCase();
        return sender && recipient ? [`${sender}|${recipient}`] : [];
      }));

      for (const message of ordered) {
        const providerMessageId = message.providerMessageId;

        const { data: existing } = await admin
          .from('mail_triage')
          .select('id')
          .eq('connection_id', connection.id)
          .eq('provider_message_id', providerMessageId)
          .maybeSingle();
        if (existing) continue;

        const handoffPair = message.fromAddress && resolved.emailAddress
          ? `${message.fromAddress.toLowerCase()}|${resolved.emailAddress.toLowerCase()}`
          : '';
        if (handoffPair && handoffPairs.has(handoffPair) && message.hasAttachments && message.toAddresses.some((address) => address.toLowerCase() === resolved.emailAddress.toLowerCase())) {
          await admin.from('mail_triage').insert({
            connection_id: connection.id, profile_id: profileId, provider_message_id: providerMessageId,
            needs_reply: false, category: 'internal_work_handoff', priority: 'Low',
            summary: 'Work Assistant document handoff sent by this staff member.',
            reason: 'Matched the sender, recipient, and attached-document handoff record. No reply or notification is needed.',
            model: 'handoff-provenance',
          });
          continue;
        }

        // Mailbox identity is the whole set of accounts attached to this staff
        // profile, not just the mailbox currently being scanned. A message from
        // another one of their own accounts is still self-mail; classifying it as
        // a client query leads to an embarrassing reply-to-yourself draft.
        if (message.fromAddress && ownedAddresses.has(message.fromAddress.trim().toLowerCase())) continue;

        const inTrash = (message.labels ?? []).includes('TRASH');
        const inSpam = (message.labels ?? []).includes('SPAM');

        /* ---- Step 2: bulk, settled without the model. ---- */
        const bulk = message.subject && message.subject.trim().length > 0
          && !inSpam && !inTrash
          && looksLikeBulk({ fromAddress: message.fromAddress, subject: message.subject, labels: message.labels ?? [] });

        if (bulk) {
          result.skippedBulk += 1;
          await admin.from('mail_triage').insert({
            connection_id: connection.id, profile_id: profileId, provider_message_id: providerMessageId,
            needs_reply: false, category: 'marketing', priority: 'Low',
            summary: 'Bulk or automated mail, skipped without using the model.',
            reason: 'Matched the cheap pre-filter: promotional label, no-reply sender or newsletter wording.',
            model: 'pre-filter',
          });
          continue;
        }

        /* ---- Step 3: the model. ---- */
        if (modelCalls >= MAX_MODEL_CALLS_PER_RUN) {
          result.budgetExhausted = true;
          break;
        }

        let verdict: TriageVerdict;
        let body;
        try {
          body = await getMessageBody({
            provider: resolved.provider,
            accessToken: token.accessToken,
            messageId: providerMessageId,
          });
          modelCalls += 1;
          // A message with no subject is passed through with an explicit marker
          // rather than an empty field, so the model reads it as "this email has
          // no subject line" instead of as missing input.
          verdict = await triageMessage({
            subject: body.subject && body.subject.trim() ? body.subject : '(no subject)',
            fromName: body.fromName,
            fromAddress: body.fromAddress,
            body: body.textBody || '(this message has no readable text body)',
            inTrash,
            inSpam,
          });
        } catch (error) {
          const text = error instanceof Error ? error.message : 'triage failed';
          // A rate limit is not a verdict. Touching the version below would make
          // the next run believe this mail had been judged and skip it for good,
          // so the mailbox is left unmarked and the message is retried.
          if (/\b429\b|rate limit/i.test(text)) {
            result.errors.push(`${connection.email_address}: model rate limit, will retry`);
            rateLimited = true;
            break;
          }
          result.errors.push(`${connection.email_address}: ${text}`);
          continue;
        }

        result.triaged += 1;
        // A real person's message in Spam or Trash that the firm should answer is
        // the single most valuable thing this feature can surface. Count it.
        if ((inTrash || inSpam) && verdict.needsReply) result.rescued += 1;

        const { data: triageRow } = await admin.from('mail_triage').insert({
          connection_id: connection.id, profile_id: profileId, provider_message_id: providerMessageId,
          needs_reply: verdict.needsReply, category: verdict.category, priority: verdict.priority,
          summary: verdict.summary, reason: verdict.reason, model: verdict.model,
        }).select('id').maybeSingle();

        /* ---- Step 3b: write the reply, if asked to. ----
         *
         * The toggle has promised this since the assistant shipped and nothing
         * implemented it, which is worse than not offering it: a person sees the
         * switch on and stops expecting to write replies.
         *
         * What this creates is a Gmail draft. Not a send. The draft sits in the
         * employee's own Drafts folder, unread by anyone else, and sending it
         * still requires them to open it and press send. That boundary is the one
         * thing about this feature that must not drift.
         *
         * Only for mail that needs a reply, only when the model has already been
         * paid for once in this run, and never when the budget is out. A draft is
         * the most expensive thing here - a second full model call - so it goes
         * last and yields to everything else.
         */
        if (settings.auto_draft && verdict.needsReply && verdict.category !== 'marketing' && modelCalls < MAX_MODEL_CALLS_PER_RUN) {
          try {
            /* The same two steps the panel uses, on the same standard.
             *
             * An automatic draft is read by a person before it is sent, so it is
             * held to the same rule as a requested one: understand first, then
             * write. A sweep that skips the reading step produces the flat
             * acknowledgement that makes people stop opening drafts.
             */
            const threadEntry = {
              from: body.fromName ? `${body.fromName} <${body.fromAddress ?? ''}>` : (body.fromAddress ?? 'unknown'),
              to: resolved.emailAddress,
              subject: body.subject,
              date: body.sentAt ?? null,
              body: body.textBody || '',
            };
            const reading = await readMessage({
              subject: body.subject,
              // The provider's display name, which was being dropped here too.
              fromName: body.fromName ?? null,
              fromAddress: body.fromAddress ?? null,
              receivedAt: body.sentAt ?? null,
              body: threadEntry.body,
            });
            const draft = await writeDraft({
              readback: reading.readback,
              thread: [threadEntry],
              goal: 'Reply briefly and professionally. Confirm receipt, answer the question if the message contains one, and state the next step. Do not invent facts, figures or commitments that are not in the message.',
              kind: 'reply',
              senderName: profileName,
              senderRole: 'BenKim Associates',
            });
            modelCalls += 1;

            if (body.fromAddress && validAddress(body.fromAddress)) {
              const stored = await createDraft({
                provider: resolved.provider,
                accessToken: token.accessToken,
                from: { name: profileName, address: resolved.emailAddress },
                message: {
                  to: [body.fromAddress],
                  cc: [],
                  subject: draft.subject || `Re: ${body.subject ?? '(no subject)'}`,
                  text: draft.text,
                  html: draft.html,
                  inReplyTo: null,
                  references: null,
                },
              });

              await admin.from('mail_ai_drafts').insert({
                profile_id: profileId, connection_id: connection.id, kind: 'reply',
                provider_message_id: providerMessageId, provider_thread_id: stored.threadId,
                prompt_instruction: 'automatic reply draft', body: draft.text,
                model: draft.model, status: 'proposed',
              });
              if (triageRow?.id) {
                await admin.from('mail_triage').update({ draft_id: stored.draftId }).eq('id', triageRow.id);
              }
              result.drafts += 1;
            }
          } catch (error) {
            // A failed draft must not cost the notification. Say so and carry on.
            result.errors.push(`${connection.email_address}: draft not written: ${error instanceof Error ? error.message : 'failed'}`);
          }
        }

        /* ---- Out of office. ---- */
        if (leave && verdict.needsReply && message.fromAddress && validAddress(message.fromAddress)) {
          const already = await admin.from('mail_out_of_office').select('id')
            .eq('profile_id', profileId).eq('connection_id', connection.id)
            .eq('recipient_hash', hashAddress(message.fromAddress)).maybeSingle();

          if (!already.data) {
            try {
              const { data: profile } = await admin.from('profiles').select('full_name').eq('id', profileId).maybeSingle();
              const senderName = profile?.full_name ?? 'A BKM team member';
              await sendMessage({
                provider: resolved.provider, accessToken: token.accessToken,
                from: { name: senderName, address: resolved.emailAddress },
                message: {
                  to: [message.fromAddress],
                  subject: `Automatic reply: ${message.subject ?? 'your message'}`.slice(0, 180),
                  text: outOfOfficeText({ senderName, endsOn: leave.endsOn, custom: settings.out_of_office_message }),
                  inReplyTo: null, references: null,
                },
              });
              await admin.from('mail_out_of_office').insert({
                profile_id: profileId, connection_id: connection.id,
                recipient_hash: hashAddress(message.fromAddress), leave_request_id: leave.requestId,
              });
              result.outOfOffice += 1;
            } catch (error) {
              result.errors.push(`out-of-office to ${message.fromAddress}: ${error instanceof Error ? error.message : 'failed'}`);
            }
          }
        }

        /* ---- Step 4: tell them, in two places. ----------------------------
         * A push notification can only reach a device that granted permission
         * and kept the browser installed. The in-app row always lands, so the
         * bell is correct even when the desktop alert is not — and a mail screen
         * that says nothing happened when something did is the exact complaint
         * this is fixing.
         */
        /* What is worth interrupting someone for.
         *
         * The default is "reply needed", not "everything the model looked at".
         * A first run with Spam included produced seven notifications, six of
         * them casino promotions - the swept mailbox is mostly noise, and an
         * alert stream that is mostly noise gets muted, which puts us back where
         * this started.
         *
         * So a verdict raises a popup when it needs a reply, or when the model
         * judged it high or urgent. Junk is still classified, still stored, and
         * still visible in the inbox; it just does not ring the phone.
         */
        const important = verdict.priority === 'Urgent' || verdict.priority === 'High';
        const shouldNotify = verdict.needsReply
          ? settings.notify_needs_reply
          : settings.notify_all_mail && important;
        /* Where the alert should lead.
         *
         * A notification that says "reply needed" and then drops the reader on a
         * folder list is only half an alert: they still have to find the message.
         * The link carries both identifiers — the row uuid for related_id, which
         * makes the notification joinable, and the Gmail id, which is what the
         * provider API needs to open the body.
         */
        let storedId: string | null = null;
        if (shouldNotify) {
          const { data: storedRow } = await admin
            .from('mail_messages')
            .select('id')
            .eq('connection_id', connection.id)
            .eq('provider_message_id', providerMessageId)
            .maybeSingle();
          storedId = storedRow?.id ? String(storedRow.id) : null;
        }
        const deepLink = `/mail?message=${encodeURIComponent(providerMessageId)}${storedId ? `&id=${encodeURIComponent(storedId)}` : ''}`;

        if (shouldNotify) {
          await admin.from('notifications').insert({
            recipient_id: profileId,
            category: verdict.needsReply ? 'mail_reply_needed' : 'mail_triage',
            priority: verdict.priority === 'Urgent' ? 'high' : verdict.priority === 'High' ? 'normal' : 'low',
            title: verdict.needsReply
              ? `${message.fromName ?? message.fromAddress ?? 'New mail'} — reply needed`
              : `${message.fromName ?? message.fromAddress ?? 'New mail'}`,
            body: `${verdict.summary}${inSpam ? ' (found in Spam)' : inTrash ? ' (found in Trash)' : ''}${leave && verdict.needsReply ? ' Automatic reply sent.' : ''}`.slice(0, 500),
            link_path: deepLink,
            related_type: 'mail',
            // The row's own uuid, not the Gmail id: this column is a uuid, and a
            // hex message id silently rejected the whole insert — which is how a
            // notification feature ends up with no notifications. The Gmail id
            // still travels in dedupe_key, which is text and unique, so the same
            // message can never notify twice.
            ...(storedId ? { related_id: storedId } : {}),
            dedupe_key: `mail-${providerMessageId}`,
          }).then((response) => {
            // Silently swallowing this is exactly how the bell ended up empty
            // while every count said the feature was working.
            if (response.error) result.errors.push(`notification not written: ${response.error.message}`);
          }, (error) => { result.errors.push(`notification not written: ${error instanceof Error ? error.message : 'failed'}`); });

          const push = await sendPushToProfile(profileId, {
            title: verdict.needsReply ? `${message.fromName ?? message.fromAddress ?? 'New mail'} · reply needed` : 'New mail',
            body: verdict.summary,
            linkPath: deepLink,
            tag: `mail-${providerMessageId}`,
            category: verdict.needsReply ? 'mail_reply_needed' : 'mail_triage',
          }).catch(() => ({ sent: 0 }));
          if (push.sent > 0) result.notified += 1;

          await admin.from('mail_triage').update({ notified_at: new Date().toISOString() })
            .eq('connection_id', connection.id).eq('provider_message_id', providerMessageId);
        }
      }

      /* ---- Remember where we got to. ----
       * Never on a rate-limited run: marking the mailbox as read up to this
       * version would tell the next run there is nothing new, and the messages
       * the model never saw would be skipped permanently.
       */
      if (version && !rateLimited) {
        await admin.from('mail_sync_state').upsert(
          { connection_id: connection.id, triage_version: version },
          { onConflict: 'connection_id' },
        ).then(() => undefined, () => undefined);
      }
    } catch (error) {
      if (error instanceof MailProviderError && error.status === 401) continue;
      result.errors.push(`${connection.email_address}: ${error instanceof Error ? error.message : 'sweep failed'}`);
    }
  }

  return result;
}
