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
      return NextResponse.json({ error: error.message }, { status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The message could not be opened.' },
      { status: 500 },
    );
  }
}
