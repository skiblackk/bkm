import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection, readRefreshToken, recordMailActivity } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, createDraft, MailProviderError } from '@/lib/mail/gmail';
import { summariseMessage, draftReply, AssistantUnavailable } from '@/lib/mail/assistant';
import { attachmentPrompt, readAttachments } from '@/lib/mail/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/mail/assistant
 *
 *   { action: 'summarise', connectionId, messageId }
 *   { action: 'draft',     connectionId, messageId?, goal, kind? }
 *   { action: 'refuse' }   — a deliberate 400 naming what this endpoint cannot do
 *
 * There is no `send` action, and adding one would be a mistake. The assistant
 * saves drafts; a person sends them. See the note at the top of
 * lib/mail/assistant.ts for why that boundary is drawn here and not later.
 *
 * Everything the assistant reads comes through the requesting employee's own
 * connection, resolved by profile id — so the model can never be handed another
 * person's mail by passing a guessed id.
 */
export async function POST(request: Request) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) {
      return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: string;
      connectionId?: string;
      messageId?: string;
      goal?: string;
      kind?: string;
      /** false = summarise the message only, ignoring its attachments. */
      withAttachments?: boolean;
    };

    const action = String(body.action ?? '').trim();

    // Named refusal, so a caller asking for the thing this design forbids gets a
    // sentence explaining the design rather than a 404 it will retry.
    if (action === 'send' || action === 'send_now' || action === 'auto_send') {
      return NextResponse.json(
        {
          error:
            'The assistant does not send email. It writes a draft into your own Drafts folder, and you send it. That is deliberate: an assistant that writes and sends on its own will eventually send something nobody read.',
          sendAllowed: false,
        },
        { status: 400 },
      );
    }

    if (!['summarise', 'draft'].includes(action)) {
      return NextResponse.json({ error: 'Unknown action. Use "summarise" or "draft".' }, { status: 400 });
    }

    const connection = await getConnection(session.staffId, String(body.connectionId ?? ''));
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }
    if (connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'Reconnect this mailbox before using the assistant.', needsReconnect: true },
        { status: 409 },
      );
    }

    const token = await getAccessToken(session.staffId, connection.id, { request });
    if (!token.ok) {
      return NextResponse.json(
        { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
        { status: token.reason === 'transient' ? 503 : 409 },
      );
    }

    /* ------------------------------------------------------------------ *
     * Summarise one message.
     * ------------------------------------------------------------------ */
    if (action === 'summarise') {
      const messageId = String(body.messageId ?? '').trim();
      if (!messageId) return NextResponse.json({ error: 'Which message?' }, { status: 400 });

      const message = await getMessageBody({
        provider: connection.provider,
        accessToken: token.accessToken,
        messageId,
      });

      /* Read what is attached before deciding what the message says.
       *
       * Most emails that matter to this firm carry their content in the file, not
       * the covering line. A summary of "please see attached" is worth nothing;
       * a summary of the invoice inside it is the whole point.
       *
       * `withAttachments: false` is honoured for anyone who wants the message read
       * without its files — the reader decides, not the code.
       */
      const withAttachments = body.withAttachments !== false;
      const read = withAttachments && message.attachments.length
        ? await readAttachments({
            provider: connection.provider,
            accessToken: token.accessToken,
            messageId,
            attachments: message.attachments,
          })
        : { digests: [], skipped: [] };
      const attachmentsBlock = attachmentPrompt(read.digests, read.skipped);

      const brief = await summariseMessage({
        subject: message.subject,
        fromName: message.fromName,
        fromAddress: message.fromAddress,
        receivedAt: message.sentAt,
        body: message.textBody || message.subject || '',
        attachments: attachmentsBlock,
      });

      await recordMailActivity({
        profileId: session.staffId,
        connectionId: connection.id,
        action: 'assistant_summarised',
        targetRef: messageId,
        detail: `Summarised by ${brief.model}.`,
        request,
      }).catch(() => undefined);

      return NextResponse.json({
        brief,
        sendAllowed: false,
        // Said out loud rather than implied: "read 2 attachments" and "read none,
        // the invoice was a scan" are very different answers to the same click.
        attachments: {
          opened: read.digests.filter((file) => file.text).map((file) => ({ filename: file.filename, kind: file.kind, note: file.note })),
          unreadable: read.digests.filter((file) => !file.text).map((file) => ({ filename: file.filename, note: file.note })),
          skipped: read.skipped,
        },
      });
    }

    /* ------------------------------------------------------------------ *
     * Draft a reply or a proposal, saved into the employee's Drafts.
     * ------------------------------------------------------------------ */
    const goal = String(body.goal ?? '').trim().slice(0, 1200);
    if (!goal) {
      return NextResponse.json(
        { error: 'Say what the message should achieve — for example "ask for the missing bank statements by Friday".' },
        { status: 400 },
      );
    }

    const kind = body.kind === 'proposal' ? 'proposal' : 'reply';
    const thread: Array<{ from: string; to: string; subject: string | null; date: string | null; body: string }> = [];

    const messageId = String(body.messageId ?? '').trim();
    if (messageId) {
      const message = await getMessageBody({
        provider: connection.provider,
        accessToken: token.accessToken,
        messageId,
      });
      /* A reply to an invoice that cannot name the invoice is a bad reply.
       *
       * The attachment text goes into the thread body so the model can quote the
       * reference number, the amount and the period — the three things a person
       * would otherwise have to retype from the file. Same rule as everywhere
       * else: read, use, discard. Nothing is stored. */
      const draftRead = body.withAttachments !== false && message.attachments.length
        ? await readAttachments({
            provider: connection.provider,
            accessToken: token.accessToken,
            messageId,
            attachments: message.attachments,
            maxFiles: 2,
          })
        : { digests: [], skipped: [] };
      const draftAttachmentText = attachmentPrompt(draftRead.digests, draftRead.skipped);

      thread.push({
        from: message.fromAddress ?? 'unknown',
        to: message.toAddresses.join(', '),
        subject: message.subject,
        date: message.sentAt,
        body: [message.textBody, draftAttachmentText].filter(Boolean).join('\n\n'),
      });
      // Gmail's own thread id is the reliable way to pull the rest of the
      // conversation, and the provider is the source of truth for it.
      if (kind === 'reply' && message.providerThreadId) {
        try {
          const response = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(message.providerThreadId)}?format=metadata`,
            { headers: { Authorization: `Bearer ${token.accessToken}`, Accept: 'application/json' }, cache: 'no-store' },
          );
          if (response.ok) {
            const payload = (await response.json()) as { messages?: Array<{ id: string }> };
            const ids = (payload.messages ?? []).map((entry) => entry.id).filter((id) => id !== messageId).slice(-5);
            for (const id of ids) {
              const earlier = await getMessageBody({
                provider: connection.provider,
                accessToken: token.accessToken,
                messageId: id,
              });
              thread.unshift({
                from: earlier.fromAddress ?? 'unknown',
                to: earlier.toAddresses.join(', '),
                subject: earlier.subject,
                date: earlier.sentAt,
                body: earlier.textBody,
              });
            }
          }
        } catch {
          // A thread we cannot expand is still a thread we can answer: the one
          // message in hand is enough. Never fail the draft over history.
        }
      }
    }

    const sessionName = session.name;
    const sessionRole = session.role;

    const draft = await draftReply({
      thread,
      goal,
      kind,
      senderName: sessionName,
      senderRole: sessionRole,
    });

    // Recipients are taken from the thread, never from the model: a drafted
    // address that the model invented is exactly how a reply goes to a stranger.
    const recipients = thread.length
      ? Array.from(new Set(thread.map((entry) => entry.from).filter((address) => /@/.test(address))))
      : [];

    if (!recipients.length) {
      // No thread to reply to. Return the text so the employee can use it, but do
      // not invent a recipient to make a draft file.
      return NextResponse.json({
        draft: { subject: draft.subject, text: draft.text, model: draft.model },
        saved: false,
        reason: 'No recipient could be determined, so the message was not saved as a draft. Copy the text or start from a message in the thread.',
        sendAllowed: false,
      });
    }

    const replySubject = /^re:/i.test(draft.subject) ? draft.subject : `Re: ${draft.subject}`;

    const saved = await createDraft({
      provider: connection.provider,
      accessToken: token.accessToken,
      from: { name: sessionName, address: connection.emailAddress },
      message: {
        to: [recipients[0]],
        subject: kind === 'reply' ? replySubject : draft.subject,
        text: draft.text,
        html: draft.html,
      },
    });

    await recordMailActivity({
      profileId: session.staffId,
      connectionId: connection.id,
      action: 'assistant_drafted',
      targetRef: saved.draftId,
      detail: `Draft created by ${draft.model}. Not sent — awaiting the employee.`,
      request,
    }).catch(() => undefined);

    return NextResponse.json({
      draft: { subject: kind === 'reply' ? replySubject : draft.subject, text: draft.text, model: draft.model },
      saved: true,
      draftId: saved.draftId,
      recipient: recipients[0],
      sendAllowed: false,
      note: 'Saved to your Gmail Drafts. Open it there to read it and send it yourself.',
    });
  } catch (error) {
    if (isPermissionError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof AssistantUnavailable) {
      return NextResponse.json({ error: error.message, configured: false }, { status: 503 });
    }
    if (error instanceof MailProviderError) {
      return NextResponse.json({ error: error.message }, { status: error.status >= 400 && error.status < 600 ? error.status : 502 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The assistant could not complete that request.' },
      { status: 500 },
    );
  }
}
