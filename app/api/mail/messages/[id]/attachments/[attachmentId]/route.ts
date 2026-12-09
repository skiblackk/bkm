import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { getAttachment, MailProviderError } from '@/lib/mail/gmail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/mail/messages/{messageId}/attachments/{attachmentId}?connectionId=&name=
 *
 * Streams one attachment back to the person who opened the message.
 *
 * The file passes through and is never written down: no cache, no copy in the
 * database, nothing that outlives the request. What the assistant reads in order
 * to summarise is the same bytes, and those are dropped too — the privacy page
 * promises this system holds headers and snippets, never bodies, and an attachment
 * is more revealing than a body.
 *
 * Content-Disposition is `attachment`, not `inline`, so a PDF opens in the
 * reader's own viewer rather than inside the app, and an unexpected type can never
 * execute as though it were part of this page.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; attachmentId: string }> },
) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });

    const { id, attachmentId } = await context.params;
    const url = new URL(request.url);
    const connectionId = url.searchParams.get('connectionId') ?? '';
    const name = (url.searchParams.get('name') ?? 'attachment').replace(/[^\w.\- ()]/g, '').slice(0, 120) || 'attachment';

    if (!/^[0-9a-f]{10,32}$/i.test(id)) {
      return NextResponse.json({ error: 'That link does not point at a message.' }, { status: 400 });
    }

    const connection = await getConnection(session.staffId, connectionId);
    if (!connection) return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    if (connection.status !== 'connected') {
      return NextResponse.json({ error: 'Reconnect this mailbox to download it.', needsReconnect: true }, { status: 409 });
    }

    const token = await getAccessToken(session.staffId, connection.id, { request });
    if (!token.ok) {
      return NextResponse.json(
        { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
        { status: token.reason === 'transient' ? 503 : 409 },
      );
    }

    const file = await getAttachment({
      provider: connection.provider,
      accessToken: token.accessToken,
      messageId: id,
      attachmentId,
    });

    return new NextResponse(new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Content-Length': String(file.bytes.length),
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof MailProviderError) {
      return NextResponse.json({ error: error.status === 413 ? error.message : 'That attachment could not be downloaded.' }, { status: error.status === 413 ? 413 : 502 });
    }
    return NextResponse.json({ error: 'That attachment could not be downloaded.' }, { status: 502 });
  }
}
