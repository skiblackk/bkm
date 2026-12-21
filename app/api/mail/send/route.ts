import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getConnection, recordMailActivity } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, sendMessage, validAddress, MailProviderError } from '@/lib/mail/gmail';
import { sendPushToProfile } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/mail/send
 *
 * The only route in the application that sends email on an employee's behalf.
 *
 * It exists as a separate, deliberate endpoint rather than as a flag on the
 * assistant route for one reason: sending is the action that cannot be undone,
 * so it should be a distinct thing a person does, not a parameter a program can
 * flip. The assistant has no path to this endpoint.
 *
 * Three rules, all of them load-bearing:
 *
 *   1. **The body is confirmed, not generated here.** The caller sends the exact
 *      text a human read. This route does not call the model at all, so there is
 *      no code path where an unseen message leaves the building.
 *   2. **The sender is recorded.** The audit row names the employee. A shared
 *      mailbox therefore answers "who sent this as BKM" rather than "someone".
 *   3. **The confirmation is what the notification asks for.** The draft flow
 *      notifies when a draft is ready; this route is what that notification
 *      leads to. The notification never has a "send" action in it — pressing
 *      send requires opening the message and reading it.
 */
export async function POST(request: Request) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) {
      return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      connectionId?: string;
      to?: string | string[];
      cc?: string | string[];
      subject?: string;
      text?: string;
      html?: string | null;
      inReplyTo?: string | null;
      /** The message the draft was written for, so the audit trail links them. */
      sourceMessageId?: string | null;
      /** Original model draft supplied only for approved-edit style learning. */
      assistantDraftOriginal?: string;
    };

    const connection = await getConnection(session.staffId, String(body.connectionId ?? ''));
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }
    if (connection.status !== 'connected') {
      return NextResponse.json({ error: 'Reconnect this mailbox before sending.', needsReconnect: true }, { status: 409 });
    }

    const to = (Array.isArray(body.to) ? body.to : [body.to ?? '']).map((value) => String(value).trim()).filter(Boolean);
    if (!to.length || !to.every(validAddress)) {
      return NextResponse.json({ error: 'That recipient address does not look valid.' }, { status: 400 });
    }
    const subject = String(body.subject ?? '').trim();
    if (!subject) return NextResponse.json({ error: 'A message needs a subject.' }, { status: 400 });
    const text = String(body.text ?? '').trim();
    if (!text) return NextResponse.json({ error: 'A message needs a body.' }, { status: 400 });

    const token = await getAccessToken(session.staffId, connection.id, { request });
    if (!token.ok) {
      return NextResponse.json(
        { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
        { status: token.reason === 'transient' ? 503 : 409 },
      );
    }

    const sent = await sendMessage({
      provider: connection.provider,
      accessToken: token.accessToken,
      // The From address is the mailbox that was authorised, never a value from
      // the request: sending as an address the connection does not own is how a
      // spoofed message leaves a compromised session.
      from: { name: session.name, address: connection.emailAddress },
      message: {
        to,
        cc: Array.isArray(body.cc) ? body.cc.map(String).filter(Boolean) : undefined,
        subject,
        text,
        html: body.html ?? null,
        inReplyTo: body.inReplyTo ?? null,
        references: body.inReplyTo ?? null,
      },
    });

    await recordMailActivity({
      profileId: session.staffId,
      connectionId: connection.id,
      action: connection.mailboxSlot === 'official' ? 'sent_as_official' : 'sent',
      targetRef: sent.messageId,
      detail: `Sent to ${to.join(', ')} — "${subject.slice(0, 80)}"${body.sourceMessageId ? ` (in reply to ${body.sourceMessageId})` : ''}`,
      request,
    }).catch(() => undefined);

    // Learning is recorded only after a human-confirmed send, and only as aggregate
    // word counts. The original/final message bodies are never persisted as learning.
    const originalDraft = typeof body.assistantDraftOriginal === 'string' && body.assistantDraftOriginal.length <= 20000
      ? body.assistantDraftOriginal.trim()
      : '';
    if (originalDraft && originalDraft !== text) {
      const wordCount = (value: string) => value.split(/\s+/).filter(Boolean).length;
      const admin = createSupabaseAdminClient();
      if (admin) {
        const { error } = await admin.rpc('record_mail_style_feedback', {
          p_profile_id: session.staffId,
          p_original_words: wordCount(originalDraft),
          p_final_words: wordCount(text),
        });
        if (error) console.error('Approved mail style signal could not be recorded:', error.message);
      }
    }

    // A shared mailbox is a place where "who sent this" matters, so every other
    // granted administrator is told that a colleague acted as the firm.
    if (connection.mailboxSlot === 'official') {
      const admin = createSupabaseAdminClient();
      const others = admin
        ? (await admin.from('mail_official_access').select('profile_id').is('revoked_at', null).neq('profile_id', session.staffId)).data
        : null;
      for (const row of others ?? []) {
        await sendPushToProfile(row.profile_id as string, {
          title: `${session.name} sent from the BKM inbox`,
          body: subject.slice(0, 120),
          linkPath: '/mail',
          category: 'official_mail_sent',
        }).catch(() => undefined);
      }
    }

    return NextResponse.json({
      sent: true,
      messageId: sent.messageId,
      from: connection.emailAddress,
      to,
      subject,
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof MailProviderError) {
      return NextResponse.json({ error: error.message }, { status: error.status >= 400 && error.status < 600 ? error.status : 502 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The message could not be sent.' },
      { status: 500 },
    );
  }
}
