'use client';
import { Bell, Check, ExternalLink, Loader2, MailOpen, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useVisibleInterval } from '@/components/use-visible-interval';

type NotificationItem = { id: string; category: string; priority: string; title: string; body: string; createdAt: string; isRead: boolean; linkPath?: string };

function timeLabel(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); }

/**
 * The notification centre.
 *
 * It could mark things read and nothing else, so the list only ever grew: 121
 * notifications had accumulated by December with no way to remove one, and the
 * unread badge only described how much had not been opened, not how much was
 * being kept. Reading and clearing are different acts, and only the second one
 * stops a pile growing — so every row now carries a delete, and there are two
 * bulk modes: remove what has been read, or remove everything.
 *
 * Both bulk modes are scoped to this person on the server, so a request cannot
 * reach somebody else's notifications even with a valid id.
 */
export default function NotificationCenter({ onNavigatePath }: { onNavigatePath?: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState<'' | 'read' | 'all'>('');
  const [error, setError] = useState('');

  const load = async () => {
    const response = await fetch(`/api/notifications${unreadOnly ? '?unread=true' : ''}`, { cache: 'no-store' });
    if (!response.ok) return;
    const payload = await response.json();
    setItems(payload.notifications ?? []);
    setUnreadCount(payload.unreadCount ?? 0);
  };
  useVisibleInterval(() => { void load(); }, 60_000, { runOnMount: true });
  useEffect(() => { void load(); }, [unreadOnly]);

  const update = async (body: Record<string, unknown>) => {
    setBusy(true); setError('');
    const response = await fetch('/api/notifications', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json();
    if (!response.ok) setError(payload.error ?? 'Notification update failed.');
    else await load();
    setBusy(false);
  };
  const openItem = async (item: NotificationItem) => { if (!item.isRead) await update({ notificationId: item.id, isRead: true }); if (item.linkPath) { if (onNavigatePath && item.linkPath.startsWith('/mail')) onNavigatePath(item.linkPath); else window.location.assign(item.linkPath); setOpen(false); } };

  const remove = async (id: string) => {
    /* Gone from the list immediately so the row disappears under the click;
     * the reload afterwards is the authority on what actually remains. */
    setItems((current) => current.filter((item) => item.id !== id));
    setError('');
    const response = await fetch('/api/notifications', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    if (!response.ok) { const payload = await response.json().catch(() => ({})); setError(payload.error ?? 'That notification could not be removed.'); }
    await load();
  };

  const clear = async (mode: 'read' | 'all') => {
    setClearing(mode); setError('');
    const response = await fetch('/api/notifications', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mode === 'read' ? { clearRead: true } : { clearAll: true }),
    });
    if (!response.ok) { const payload = await response.json().catch(() => ({})); setError(payload.error ?? 'Notifications could not be cleared.'); }
    await load();
    setClearing('');
  };

  const readCount = items.filter((item) => item.isRead).length;

  return (
    <div className="relative">
      <button type="button" aria-label="Open notifications" onClick={() => setOpen((value) => !value)} className="relative flex h-9 w-9 items-center justify-center rounded-md border border-line bg-white text-navy hover:border-gold">
        <Bell size={16} />
        {unreadCount > 0 && <span className="absolute -right-1 -top-1 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-gold px-1 text-[9px] font-bold text-navy">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>
      {open && (
        <div className="fixed right-2 top-[calc(4rem+env(safe-area-inset-top))] z-50 flex max-h-[calc(100dvh-5rem-env(safe-area-inset-top))] w-[min(400px,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-line bg-white shadow-deep md:absolute md:right-0 md:top-11 md:max-h-[min(560px,calc(100dvh-6rem))] md:w-[min(400px,calc(100vw-2rem))]">
          <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
            <div>
              <div className="text-sm font-semibold text-navy">Notifications</div>
              <div className="mt-0.5 text-[10px] text-slate-400">{items.length} kept · {unreadCount} unread</div>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" disabled={!unreadCount || busy} onClick={() => void update({ markAllRead: true })} className="text-[10px] font-semibold text-teal-700 disabled:text-slate-300">
                <Check size={12} className="mr-1 inline" />All read
              </button>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="text-slate-400 hover:text-navy"><X size={14} /></button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <div className="flex gap-1">
              <button type="button" onClick={() => setUnreadOnly(false)} className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${!unreadOnly ? 'bg-navy text-white' : 'text-slate-500'}`}>All</button>
              <button type="button" onClick={() => setUnreadOnly(true)} className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${unreadOnly ? 'bg-navy text-white' : 'text-slate-500'}`}>Unread</button>
            </div>
            <div className="flex items-center gap-1.5">
              {readCount > 0 && (
                <button type="button" disabled={!!clearing} onClick={() => void clear('read')} className="rounded border border-line px-2 py-1 text-[10px] font-semibold text-slate-600 hover:border-slate-400 disabled:opacity-40">
                  {clearing === 'read' ? 'Clearing…' : `Clear ${readCount} read`}
                </button>
              )}
              {items.length > 0 && (
                <button type="button" disabled={!!clearing} onClick={() => { if (window.confirm(`Remove all ${items.length} notifications? This cannot be undone.`)) void clear('all'); }} className="rounded border border-red-200 px-2 py-1 text-[10px] font-semibold text-red-700 hover:border-red-400 disabled:opacity-40">
                  {clearing === 'all' ? 'Clearing…' : 'Clear all'}
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto md:max-h-[420px] md:flex-none">
            {busy && <div className="flex items-center gap-2 px-4 py-3 text-[11px] text-slate-400"><Loader2 size={13} className="animate-spin" />Updating…</div>}
            {!items.length && !busy && (
              <div className="px-4 py-10 text-center">
                <MailOpen size={20} className="mx-auto text-slate-300" />
                <div className="mt-2 text-xs font-semibold text-slate-500">No notifications here</div>
                <div className="mt-1 text-[10px] text-slate-400">New private messages and supported workflow events will appear here.</div>
              </div>
            )}
            {items.map((item) => (
              <div key={item.id} className={`group flex items-start gap-1 border-b border-line pr-2 transition ${item.isRead ? 'bg-white' : 'bg-teal-50/40'}`}>
                <button type="button" onClick={() => void openItem(item)} className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left hover:bg-slate-50">
                  <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-slate-200' : item.priority === 'Urgent' || item.priority === 'High' ? 'bg-red-500' : 'bg-teal-500'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-navy">{item.title}</span>
                      {item.linkPath && <ExternalLink size={12} className="shrink-0 text-slate-300" />}
                    </span>
                    <span className="mt-1 block text-[11px] leading-4 text-slate-600">{item.body}</span>
                    <span className="mt-1 block text-[10px] text-slate-400">{item.category} · {timeLabel(item.createdAt)}{item.priority !== 'Normal' ? ` · ${item.priority}` : ''}</span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete notification: ${item.title}`}
                  onClick={() => void remove(item.id)}
                  className="mt-3 shrink-0 rounded p-1 text-slate-300 transition hover:bg-red-50 hover:text-red-600 focus:text-red-600 md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
          {error && <div className="border-t border-red-100 bg-red-50 px-4 py-2 text-[10px] text-red-700">{error}</div>}
        </div>
      )}
    </div>
  );
}
