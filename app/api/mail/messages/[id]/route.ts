import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getMessageBody, MailProviderError } from '@/lib/mail/gmail';
import { findStored } from '@/lib/mail/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mail/messages/{providerMessageId}?connectionId=
 *
 * One message in full.
 *
 * The body is fetched from the provider on demand and returned straight to the
 * browser; it is never written to the database. A message this person's
 * connection has never listed is still allowed — the provider decides what
 * exists in that mailbox, not our table — but the connection must be theirs.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });

    const { id } = await context.params;
    const connectionId = new URL(request.url).searchParams.get('connectionId') ?? '';

    /* Reject an id that is not a provider message id before anything is queried.
     *
     * A Gmail message id is hex. Anything else — a row uuid pasted from a link,
     * a truncated id from a wrapped email, a stale id from a deleted message —
     * used to travel all the way into Postgres and come back as "Invalid id
     * value", which names the wrong layer and suggests nothing. Test rows of my
     * own, with ids like 'test-b8bea219e5c6', were reachable this way and are the
     * likeliest thing the reader clicked.
     */
    /* A Gmail message id is hexadecimal and nothing else.
     *
     * The earlier check allowed letters, dashes and underscores, which let a row
     * uuid straight through — and the provider's rejection ("Invalid id value")
     * was then shown to the reader as if it were our error. It never was; it was a
     * uuid being posted where a message id belonged.
     */
    if (!/^[0-9a-f]{10,32}$/i.test(id)) {
      return NextResponse.json(
        { error: 'That link does not point at a message. Open the folder and pick the email from the list.', code: 'bad_message_id' },
        { status: 400 },
      );
    }

    const connection = await getConnection(session.staffId, connectionId);
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }
    if (connection.status !== 'connected') {
      return NextResponse.json({ error: 'Reconnect this mailbox to read it.', needsReconnect: true }, { status: 409 });
    }

    const token = await getAccessToken(session.staffId, connection.id, { request });
    if (!token.ok) {
      return NextResponse.json(
        { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
        { status: token.reason === 'transient' ? 503 : 409 },
      );
    }

    const body = await getMessageBody({
      provider: connection.provider,
      accessToken: token.accessToken,
      messageId: id,
    });

    // Header data we already stored is cheaper and more consistent than
    // re-deriving it, but the body is authoritative for everything else.
    const stored = await findStored(connection.id, id);

    return NextResponse.json({
      id: body.providerMessageId,
      threadId: body.providerThreadId,
      subject: body.subject,
      from: body.fromName ?? body.fromAddress,
      fromAddress: body.fromAddress,
      to: body.toAddresses,
      cc: body.ccAddresses,
      sentAt: body.sentAt,
      textBody: body.textBody,
      htmlBody: body.htmlBody,
      attachments: body.attachments,
      labels: stored?.labels ?? [],
      isUnread: stored?.isUnread ?? false,
      isStarred: stored?.isStarred ?? false,
      hasAttachments: body.attachments.length > 0,
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof MailProviderError) {
      const status = error.code === 'not_implemented' ? 501 : error.status === 404 ? 404 : 502;
      // A message Gmail no longer has is a normal outcome, not a failure: it was
      // deleted, or the id belongs to a test rig. Say that, in words a person
      // can act on.
      /* The provider's own wording is not shown.
       *
       * Google's messages are written for developers and include strings like
       * "Invalid id value", which reads to a member of staff as though the whole
       * system is broken. A 400 from the provider is a bad identifier; anything
       * else is a provider problem. Both get said in plain words.
       */
      const message = error.status === 404
        ? 'That message is no longer in the mailbox. It may have been deleted or moved.'
        : error.status === 400
          ? 'That message could not be identified. Refresh the list and open it again.'
          : 'The mailbox provider could not return this message just now. Try again in a moment.';
      return NextResponse.json({ error: message }, { status });
    }
    // Never surface a database error string (e.g. "invalid input syntax for type
    // uuid") to the reader: it leaks the schema and describes nothing they did.
    return NextResponse.json(
      { error: 'That message could not be opened. Refresh the list and try again.' },
      { status: 500 },
    );
  }
}
