import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { MailProviderError, modifyMessage } from '@/lib/mail/gmail';
import { patchStoredLabels } from '@/lib/mail/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Action = 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'unarchive';

const CHANGES: Record<Action, { add?: string[]; remove?: string[] }> = {
  read: { remove: ['UNREAD'] },
  unread: { add: ['UNREAD'] },
  star: { add: ['STARRED'] },
  unstar: { remove: ['STARRED'] },
  archive: { remove: ['INBOX'] },
  unarchive: { add: ['INBOX'] },
};

/**
 * POST /api/mail/messages/{id}/state   { connectionId, action }
 *
 * Read, star and archive. The change is applied at the provider first; if the
 * provider refuses, our stored row is left alone so the list never claims a
 * state the mailbox does not have.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });

    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { connectionId?: string; action?: Action };
    const action = body.action;
    if (!action || !(action in CHANGES)) {
      return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    }

    const connection = await getConnection(session.staffId, body.connectionId ?? '');
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }
    if (connection.status !== 'connected') {
      return NextResponse.json({ error: 'Reconnect this mailbox first.', needsReconnect: true }, { status: 409 });
    }

    const token = await getAccessToken(session.staffId, connection.id, { request });
    if (!token.ok) {
      return NextResponse.json(
        { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
        { status: token.reason === 'transient' ? 503 : 409 },
      );
    }

    const change = CHANGES[action];
    const result = await modifyMessage({
      provider: connection.provider,
      accessToken: token.accessToken,
      messageId: id,
      addLabelIds: change.add,
      removeLabelIds: change.remove,
    });

    await patchStoredLabels(connection.id, id, result.labels);

    return NextResponse.json({
      ok: true,
      labels: result.labels,
      isUnread: result.labels.includes('UNREAD'),
      isStarred: result.labels.includes('STARRED'),
      isArchived: !result.labels.includes('INBOX') && !result.labels.includes('SENT') && !result.labels.includes('DRAFT'),
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof MailProviderError) {
      return NextResponse.json({ error: error.message }, { status: error.code === 'not_implemented' ? 501 : 502 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The change could not be saved.' },
      { status: 500 },
    );
  }
}
