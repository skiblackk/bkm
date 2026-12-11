import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { clearAllNotifications, clearReadNotifications, deleteNotifications, listNotifications, markAllNotificationsRead, setNotificationRead } from '@/lib/private-messaging';

function recipientId(session: Awaited<ReturnType<typeof getDemoSession>>) { return session?.staffId ?? session?.account ?? ''; }

export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!hasPermission(session, 'send_messages')) return NextResponse.json({ error: 'Notification permission is required.' }, { status: 403 });
  const unreadOnly = new URL(request.url).searchParams.get('unread') === 'true';
  const [items, unread] = await Promise.all([listNotifications(recipientId(session), unreadOnly), listNotifications(recipientId(session), true)]);
  return NextResponse.json({ notifications: items, unreadCount: unread.length });
}

export async function PATCH(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!hasPermission(session, 'send_messages')) return NextResponse.json({ error: 'Notification permission is required.' }, { status: 403 });
  try {
    const input = await request.json() as { notificationId?: string; isRead?: boolean; markAllRead?: boolean };
    const id = recipientId(session);
    if (input.markAllRead) return NextResponse.json({ notifications: await markAllNotificationsRead(id), unreadCount: 0 });
    if (!input.notificationId) return NextResponse.json({ error: 'A notification is required.' }, { status: 400 });
    const notification = await setNotificationRead(input.notificationId, id, input.isRead !== false);
    return NextResponse.json({ notification, unreadCount: (await listNotifications(id, true)).length });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Notification update failed.' }, { status: 403 }); }
}

/**
 * DELETE /api/notifications
 *
 *   { id }            remove one
 *   { ids: [...] }    remove several
 *   { clearRead }     remove everything already read, keep unread
 *   { clearAll }      remove everything
 *
 * Answers with the remaining list and count so the bell updates in one round
 * trip rather than refetching straight after.
 */
export async function DELETE(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!hasPermission(session, 'send_messages')) return NextResponse.json({ error: 'Notification permission is required.' }, { status: 403 });

  const id = recipientId(session);
  const body = (await request.json().catch(() => ({}))) as {
    id?: string;
    ids?: string[];
    clearRead?: boolean;
    clearAll?: boolean;
  };

  try {
    let removed = 0;
    if (body.clearAll) removed = await clearAllNotifications(id);
    else if (body.clearRead) removed = await clearReadNotifications(id);
    else {
      const ids = [...(body.id ? [body.id] : []), ...(Array.isArray(body.ids) ? body.ids : [])];
      if (!ids.length) return NextResponse.json({ error: 'Choose a notification to remove.' }, { status: 400 });
      removed = await deleteNotifications(id, ids);
    }
    const [items, unread] = await Promise.all([listNotifications(id), listNotifications(id, true)]);
    return NextResponse.json({ removed, notifications: items, unreadCount: unread.length });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The notification could not be removed.' }, { status: 500 });
  }
}
