import { NextResponse } from 'next/server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection, readRefreshToken, recordMailActivity } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, createDraft, MailProviderError } from '@/lib/mail/gmail';
import { summariseMessage, readMessage, writeDraft, resolveAddressee, AssistantUnavailable, type FirmDocument } from '@/lib/mail/assistant';
import { mailContextFor, recentFirmDocuments } from '@/lib/mail/context';
import { attachmentPrompt, readAttachments } from '@/lib/mail/attachments';
import { renderStoredPdf } from '@/lib/quotation-service';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { memoryContext } from '@/lib/ai/memories';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;


const formatMoney = (currency: string, value: number) =>
  `${currency} ${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value || 0)}`;

const formatDate = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

/**
 * Which of our documents is this covering letter for?
 *
 * A quotation or invoice email must quote a document that exists. This picks one
 * from the register by comparing the request against the service and number,
 * and returns nothing when there is no honest match — because the alternative is
 * a letter presenting a figure nobody in the firm has agreed.
 */
function pickDocument(input: {
  documents: FirmDocument[];
  kind: 'quotation' | 'invoice';
  goal: string;
  scopeNotes: string;
}): FirmDocument | null {
  const candidates = input.documents.filter((doc) => doc.kind === input.kind);
  if (!candidates.length) return null;

  const words = `${input.goal} ${input.scopeNotes}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3);
  if (!words.length) return candidates[0];

  let best: { doc: FirmDocument; score: number } | null = null;
  for (const doc of candidates) {
    const haystack = `${doc.number} ${doc.service} ${doc.clientName}`.toLowerCase();
    const score = words.reduce((total, word) => (haystack.includes(word) ? total + 1 : total), 0);
    if (!best || score > best.score) best = { doc, score };
  }
  // With exactly one candidate on file, any phrasing is a fair match — the person
  // is asking for the only quotation there is. With several, a zero score means
  // the request did not name any of them, and guessing would be worse than asking.
  if (candidates.length === 1) return candidates[0];
  return best && best.score > 0 ? best.doc : null;
}

/**
 * The documents a covering letter could present.
 *
 * Called by the panel once a person chooses "Quotation" or "Invoice", so the
 * letter is written for a document they picked rather than one the model
 * guessed at. Read-only and permission-scoped: nothing here is shown to anyone
 * who cannot already see the Quotations register.
 */
export async function GET(request: Request) {
  try {
    const session = await requirePermission('read_own_mail');
    const url = new URL(request.url);
    const kindParam = url.searchParams.get('kind');
    if (kindParam !== 'quotation' && kindParam !== 'invoice') {
      return NextResponse.json({ error: 'Ask for kind=quotation or kind=invoice.' }, { status: 400 });
    }
    if (kindParam === 'invoice' && !hasPermission(session, 'view_finance')) {
      return NextResponse.json({ documents: [], note: 'Your account cannot see invoices.' });
    }
    const documents = await recentFirmDocuments({ kind: kindParam });
    return NextResponse.json({
      documents: documents.map((doc) => ({
        ...doc,
        label: `${doc.number} · ${doc.clientName}${doc.service && doc.service !== 'Invoice' ? ` · ${doc.service}` : ''} · ${doc.currency} ${doc.total}`,
      })),
      canPresent: hasPermission(session, 'send_own_mail'),
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'The document list could not be read.' }, { status: 500 });
  }
}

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
      /** The exact document to present, chosen by the person. */
      documentNumber?: string;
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
    /* Who wrote to us, kept for the greeting.
     *
     * `getMessageBody` has this on every message and it was being dropped here —
     * the one fact needed to address a reply correctly. */
    let senderName: string | null = null;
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
      senderName = message.fromName ?? null;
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

    /* A covering letter is not a reply, and must not be written as one.
     *
     * The first attempt at this passed the inbound thread to the same reader a
     * reply uses, and the writer then produced "We will pay the outstanding USD
     * 774.44" — the firm writing as though it were the client paying its own
     * invoice. The persona inverted because the reading was about the wrong side
     * of the conversation.
     *
     * For a quotation or an invoice the thing to read is our own register: the
     * document to present, and who it goes to. If the register has nothing that
     * matches the request, the honest answer is to say so rather than let the
     * model compose a covering letter for a document that does not exist.
     */
    let readback;
    let documentsForWriter;
    /** The quotation or invoice this covering letter presents, if any. */
    let presentedDocument: { id: string; number: string } | null = null;

    if (kind === 'reply') {
      const reading = await readMessage({
        subject: thread[0]?.subject ?? null,
        // The name the provider gave us, not null. Sending null here is what
        // made every reply open "Dear Joshua".
        fromName: senderName,
        fromAddress: thread[0]?.from ?? null,
        receivedAt: thread[0]?.date ?? null,
        body: thread.map((entry) => entry.body).join('\n\n'),
        attachments: thread.some((entry) => entry.body.includes('ATTACHMENTS ON THIS MESSAGE'))
          ? thread.map((entry) => entry.body).join('\n\n')
          : null,
        clientContext: context.facts,
        goal,
      });
      readback = reading.readback;
      documentsForWriter = context.documents.slice(0, 2);
    } else {
      /* Choose the document: the one the person picked, else the best match
       * from the whole register, never a made-up one. */
      const register = await recentFirmDocuments({ kind, limit: 25 });
      const wanted = String(body.documentNumber ?? '').trim();
      const picked = wanted ? register.find((doc) => doc.number === wanted) ?? null : null;
      const match = picked ?? pickDocument({ documents: register, kind, goal, scopeNotes });
      if (match?.id) presentedDocument = { id: match.id, number: match.number };
      if (!match) {
        return NextResponse.json(
          {
            error: kind === 'quotation'
              ? 'There is no quotation on file that matches that. Create it in Quotations first, then draft the covering email — the letter must quote a real figure, not one the assistant invented.'
              : 'There is no invoice on file that matches that. Raise it from an accepted quotation first, then draft the covering email.',
            needsDocument: kind,
            available: register.map((doc) => ({ number: doc.number, label: `${doc.number} · ${doc.clientName} · ${doc.currency} ${doc.total}` })),
          },
          { status: 409 },
        );
      }
      readback = {
        theyWant: `Send ${match.kind} ${match.number} to ${match.clientName} with a covering email that presents it.`,
        establishedFacts: [
          `${match.kind === 'quotation' ? 'Quotation' : 'Invoice'} ${match.number} for ${match.service}`,
          `Total ${formatMoney(match.currency, match.total)}`,
          match.issued ? `Issued ${formatDate(match.issued)}` : '',
          match.validUntil ? `${match.kind === 'quotation' ? 'Valid until' : 'Due'} ${formatDate(match.validUntil)}` : '',
          ...(match.lines ?? []).map((line) => `${line.description} — ${line.quantity} × ${match!.currency} ${line.unitPrice}`),
        ].filter(Boolean),
        mustAddress: [
          `Say clearly that this is ${match.kind} ${match.number}`,
          `State the total: ${formatMoney(match.currency, match.total)}`,
          match.validUntil ? `Give the ${match.kind === 'quotation' ? 'validity' : 'due'} date: ${formatDate(match.validUntil)}` : '',
          'Say what happens next',
        ].filter(Boolean),
        tone: 'warm, confident and concise — this is the firm presenting its own work, not asking for anything',
        dontGuess: ['Do not compute, round or restate any figure that is not in the document block.'],
        isRoutine: false,
        discrepancies: [],
        // A covering letter is addressed to the document's client, whose name we
        // hold in the register — the one case where we know it for certain.
        ...(() => {
          const who = resolveAddressee({ fromName: match.clientName, knownContacts: [match.clientName] });
          return { greeting: who.greeting, addressee: who.addressee };
        })(),
      };
      documentsForWriter = [match];
    }

    /* STEP TWO — write, to a stated standard, from the reading and the records. */
    const savedStaffMemory = await memoryContext(session.staffId, 'mail');
    const draft = await writeDraft({
      readback,
      // A covering letter goes out as a fresh message. Passing the inbound thread
      // is what made the writer adopt the other side's voice.
      thread: kind === 'reply' ? thread : [],
      goal,
      kind,
      senderName: sessionName,
      senderRole: sessionRole,
      firmDocuments: documentsForWriter,
      clientContext: context.facts,
      scopeNotes,
      staffMemory: savedStaffMemory,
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

    /* A covering letter whose whole purpose is to present a document must
     * actually carry it. The document is rendered from our own register, never
     * from anything the model wrote, and it is attached to the draft only —
     * still nothing leaves the building until a person sends it. */
    let attachments: Array<{ filename: string; mimeType: string; content: Buffer }> = [];
    let attachmentNote = '';
    if (kind !== 'reply' && presentedDocument) {
      try {
        const rendered = await renderStoredPdf(presentedDocument.id, sessionName);
        attachments = [{
          filename: rendered.filename,
          mimeType: 'application/pdf',
          content: rendered.buffer,
        }];
        attachmentNote = ` ${rendered.filename} is attached.`;
      } catch (attachError) {
        // Say so rather than let the letter claim something is enclosed when it
        // is not. A covering letter promising an attachment that is missing is
        // exactly the sort of thing that makes a firm look careless.
        attachmentNote = ' The document could not be rendered, so nothing is attached yet — open it in Quotations, download the PDF, and attach it before sending.';
        console.error('covering-letter attachment failed', attachError);
      }
    }

    const saved = await createDraft({
      provider: connection.provider,
      accessToken: token.accessToken,
      from: { name: sessionName, address: connection.emailAddress },
      message: {
        to: [recipients[0]],
        subject: kind === 'reply' ? replySubject : draft.subject,
        text: draft.text,
        html: draft.html,
        ...(attachments.length ? { attachments } : {}),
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
      // A drafted reply has resolved the AI's "needs reply" work item. Link the
      // provider draft to the triage record so the same email leaves the
      // assistant's pending queue, while remaining safely unsent in Drafts.
      if (kind === 'reply' && messageId) {
        const { error: triageUpdateError } = await admin.from('mail_triage')
          .update({ draft_id: saved.draftId })
          .eq('connection_id', connection.id)
          .eq('provider_message_id', messageId);
        if (triageUpdateError) console.error('Could not mark drafted reply in triage:', triageUpdateError.message);
      }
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
      attachments: attachments.map((item) => item.filename),
      note: (sendAllowed
        ? 'Saved to your Gmail Drafts. Read it, then send it when you are happy with it.'
        : 'Saved to your Gmail Drafts. Your account is not permitted to send from BKM Mail, so it can be sent from Gmail itself.') + attachmentNote,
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
