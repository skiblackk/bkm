import { NextResponse } from 'next/server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection, readRefreshToken, recordMailActivity } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, createDraft, MailProviderError } from '@/lib/mail/gmail';
import { summariseMessage, readMessage, writeDraft, AssistantUnavailable } from '@/lib/mail/assistant';
import { mailContextFor } from '@/lib/mail/context';
import { attachmentPrompt, readAttachments } from '@/lib/mail/attachments';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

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
      /** Free-form scope notes for a quotation or invoice covering email. */
      scopeNotes?: string;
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

    /* May this person send from this mailbox?
     *
     * A draft is only half the job: the other half is the person reading it and
     * sending it. `sendAllowed` used to be a hard-coded `false` on every branch,
     * which the panel never read, so the interface had no way to know whether it
     * could offer the send. It is a permission question, and now asked properly.
     */
    const sendAllowed = hasPermission(session, 'send_own_mail');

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
        sendAllowed,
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

    /* Three document kinds now, and each has its own contract.
     *
     *   reply     — answer the message in front of us.
     *   quotation — present a quotation; every figure comes from a quotation on file.
     *   invoice   — present an invoice; every figure comes from an invoice on file.
     *
     * `proposal` was the old name and is still accepted so an open tab does not
     * break; it writes a covering email for work, which is what a quotation is.
     */
    const kind: 'reply' | 'quotation' | 'invoice' =
      body.kind === 'invoice' ? 'invoice' : body.kind === 'quotation' || body.kind === 'proposal' ? 'quotation' : 'reply';
    const scopeNotes = String(body.scopeNotes ?? '').trim().slice(0, 2000);
    const thread: Array<{ from: string; to: string; subject: string | null; date: string | null; body: string }> = [];

    const messageId = String(body.messageId ?? '').trim();
    /** The subject of the message being answered, for the notification text. */
    let sourceSubject = '';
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

      sourceSubject = message.subject ?? '';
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

    /* What BKM already holds about whoever wrote to us.
     *
     * Read before writing, from our own tables, and only what this person is
     * allowed to see. An empty result is normal — a first enquiry gets answered
     * as a first enquiry, not with an invented history.
     */
    const context = await mailContextFor({
      fromAddress: thread[0]?.from ?? null,
      canSeeFinance: hasPermission(session, 'view_finance'),
    });

    /* STEP ONE — understand.
     *
     * The reading is a separate model call so that the model has to commit to an
     * interpretation before it writes a word. It is returned to the reader, and
     * an incorrect reading is visible in three seconds instead of being buried
     * under fluent prose that answers the wrong question.
     */
    const reading = await readMessage({
      subject: thread[0]?.subject ?? null,
      fromName: null,
      fromAddress: thread[0]?.from ?? null,
      receivedAt: thread[0]?.date ?? null,
      body: thread.map((entry) => entry.body).join('\n\n'),
      attachments: thread.some((entry) => entry.body.includes('ATTACHMENTS ON THIS MESSAGE'))
        ? thread.map((entry) => entry.body).join('\n\n')
        : null,
      clientContext: context.facts,
      goal,
    });

    /* STEP TWO — write, to a stated standard, from the reading and the records. */
    const draft = await writeDraft({
      readback: reading.readback,
      thread,
      goal,
      kind,
      senderName: sessionName,
      senderRole: sessionRole,
      firmDocuments: kind === 'reply' ? context.documents.slice(0, 2) : context.documents.slice(0, 4),
      clientContext: context.facts,
      scopeNotes,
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
        readback: draft.readback,
        groundedIn: draft.groundedIn,
        qualityNotes: draft.qualityNotes,
        saved: false,
        reason: 'No recipient could be determined, so the message was not saved as a draft. Copy the text or start from a message in the thread.',
        sendAllowed,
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

    /* Tell the person, at the moment it happens.
     *
     * A draft that appears only in a panel below the fold, in a mailbox they are
     * not looking at, is a draft they will forget. Writing to `notifications` is
     * what puts it in the bell, on the phone, and through the push dispatcher —
     * the same single row that every other alert in this system uses, so there is
     * no second channel to maintain and no extra polling.
     */
    const admin = createSupabaseAdminClient();
    if (admin) {
      const draftLink = `/mail?connectionId=${encodeURIComponent(connection.id)}&message=${encodeURIComponent(messageId)}&draft=1`;
      const { error: notifyError } = await admin.from('notifications').insert({
        recipient_id: session.staffId,
        category: 'mail_draft_ready',
        priority: 'normal',
        title: `Draft ready — ${recipients[0]}`.slice(0, 160),
        body: `A reply to "${(sourceSubject || 'your message').slice(0, 100)}" is written. What it understood: ${draft.readback.theyWant.slice(0, 220)}`.slice(0, 500),
        link_path: draftLink.slice(0, 500),
        related_type: 'mail',
        dedupe_key: `mail-draft-${saved.draftId}`,
      });
      if (notifyError) {
        // A missing notification must not lose the draft that was already made.
        await recordMailActivity({
          profileId: session.staffId,
          connectionId: connection.id,
          action: 'assistant_draft_notify_failed',
          targetRef: saved.draftId,
          outcome: 'error',
          detail: notifyError.message,
          request,
        }).catch(() => undefined);
      }
    }

    return NextResponse.json({
      draft: { subject: kind === 'reply' ? replySubject : draft.subject, text: draft.text, model: draft.model },
      // What it understood, and which of our own facts it used. The pair is the
      // difference between "a reply appeared" and "a reply that read the file".
      readback: draft.readback,
      groundedIn: draft.groundedIn,
      qualityNotes: draft.qualityNotes,
      client: context.client,
      saved: true,
      draftId: saved.draftId,
      recipient: recipients[0],
      sendAllowed,
      // The thread facts the send route needs. Passing the Gmail id lets the
      // provider thread the reply; it must never be mistaken for the row uuid.
      thread: { inReplyTo: null, providerThreadId: saved.threadId },
      note: sendAllowed
        ? 'Saved to your Gmail Drafts. Read it, then send it when you are happy with it.'
        : 'Saved to your Gmail Drafts. Your account is not permitted to send from BKM Mail, so it can be sent from Gmail itself.',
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
    /* Say what happened in terms of what the person can do next.
     *
     * A model that ran out of room, a provider having a bad minute and a rate
     * limit are three different things and none of them is "the system is
     * broken". The provider's own wording ("json_validate_failed") is for the
     * logs; this is for the reader. */
    const kind = (error as Error & { aiKind?: string }).aiKind;
    if (kind === 'rate_limited') {
      return NextResponse.json(
        { error: 'The assistant is receiving too many requests right now. Wait a minute and try again — the message is untouched.' },
        { status: 429 },
      );
    }
    if (kind === 'truncated' || kind === 'provider_error' || kind === 'failed') {
      return NextResponse.json(
        {
          error: 'The assistant could not finish writing that one. Try again — and if it keeps happening, ask for a shorter reply (fewer points in the instruction).',
          detail: error instanceof Error ? error.message.slice(0, 200) : undefined,
        },
        { status: 502 },
      );
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The assistant could not complete that request.' },
      { status: 500 },
    );
  }
}
