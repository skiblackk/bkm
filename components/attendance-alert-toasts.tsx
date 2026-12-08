'use client';

import { AlertTriangle, BellRing, CheckCircle2, Clock3, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibleInterval } from '@/components/use-visible-interval';

/**
 * Pop-up attendance alerts for the administrator.
 *
 * The 09:30 sweep runs on the server whether or not anyone is signed in, so the
 * pop-up is simply the delivery surface: it polls the existing notification
 * centre endpoint and raises a toast for any attendance notification that
 * appears while the admin is looking.
 *
 * Every id is remembered once seen (localStorage, plus sessionStorage for the
 * current browser session). That keeps the pop-up quiet across reloads while
 * still letting the bell keep the unread badge.
 */

type Notification = {
  id: string;
  category: string;
  priority: 'Low' | 'Normal' | 'High' | 'Urgent' | string;
  title: string;
  body: string;
  createdAt: string;
  isRead: boolean;
  linkPath?: string;
};

const SEEN_KEY = 'bkm-attendance-toast-seen';
const MAX_TOASTS = 3;
const POLL_MS = 60_000;

function readSeen(): Set<string> {
  try {
    const stored = window.localStorage.getItem(SEEN_KEY);
    return new Set(stored ? (JSON.parse(stored) as string[]) : []);
  } catch {
    return new Set();
  }
}

function writeSeen(ids: Set<string>) {
  try {
    // keep the list bounded so storage never grows without limit
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(Array.from(ids).slice(-300)));
  } catch {
    /* storage unavailable: the toast still shows, it simply will not persist */
  }
}

const clock = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

export default function AttendanceAlertToasts() {
  const [toasts, setToasts] = useState<Notification[]>([]);
  const seen = useRef<Set<string>>(new Set());
  const ready = useRef(false);
  // Collapsed until asked for: a notification must not cover the page it is about.
  const [expanded, setExpanded] = useState(false);

  // Mount-time setup only: read the already-seen ids once.
  useEffect(() => {
    seen.current = readSeen();
    ready.current = true;
  }, []);

  // The poll lives at component scope because a hook cannot be called from
  // inside useEffect — doing so is an invalid hook call and unmounts the tree
  // (React error #321). useVisibleInterval also skips hidden tabs, so the
  // cancelled flag the old effect carried is no longer needed: nothing runs
  // once the component is gone.
  const poll = useCallback(async () => {
    try {
      const response = await fetch('/api/notifications?unread=true', { cache: 'no-store' });
      if (!response.ok) return;
      const payload = (await response.json()) as { notifications?: Notification[] };
      if (!ready.current) return;
      // Mail toasts are included here rather than in a second poller: two
      // components polling the same endpoint is twice the requests for the same
      // answer, and the employee asked for this to stay light. Mail needs reply
      // is prioritised in the ordering below so it is not pushed out by routine
      // attendance reminders.
      const WANTED = new Set(['Attendance', 'mail_reply_needed', 'mail_triage']);
      const fresh = (payload.notifications ?? []).filter(
        (item) => WANTED.has(item.category) && !seen.current.has(item.id),
      );
      if (!fresh.length) return;
      // newest first, and never flood the screen
      const weight = (item: Notification) => (item.category === 'mail_reply_needed' ? 0 : 1);
      const ordered = fresh.sort((a, b) => weight(a) - weight(b) || b.createdAt.localeCompare(a.createdAt));
      for (const item of ordered) seen.current.add(item.id);
      writeSeen(seen.current);
      setToasts((current) => [...current, ...ordered.filter((item) => !current.some((toast) => toast.id === item.id))].slice(0, MAX_TOASTS));
    } catch {
      /* a failed poll must never disturb the page */
    }
  }, []);

  useVisibleInterval(() => void poll(), POLL_MS, { runOnMount: true });

  const dismiss = (id: string) => setToasts((current) => current.filter((toast) => toast.id !== id));

  const openRecord = async (toast: Notification) => {
    dismiss(toast.id);
    // mark read the same way the notification centre does, then deep-link
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId: toast.id, isRead: true }),
    }).catch(() => undefined);
    window.location.assign(toast.linkPath ?? (toast.category.startsWith('mail') ? '/mail' : '/admin/people'));
  };

  if (!toasts.length) return null;

  return (
    // Collapsed to a single pill by default.
    //
    // Every position for a stack of these cards obstructs something: under the
    // header it covered the primary action ("Add client"), along the bottom it
    // covers the message box on the assistant screens. A notification must not
    // block the work it is notifying about, so the cards stay out of the layout
    // until asked for — one counter, one click.
    <div className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(390px,calc(100vw-2rem))] flex-col items-end gap-2" role="status" aria-live="polite" aria-label="Alerts">
      {!expanded && (
        <button
          type="button"
          data-testid="attendance-alert-pill"
          onClick={() => setExpanded(true)}
          className="pointer-events-auto flex items-center gap-2 rounded-full border border-gold/50 bg-white pl-2.5 pr-3.5 py-2 text-[11px] font-semibold text-navy shadow-deep transition hover:border-gold"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white">{toasts.length}</span>
          {(() => {
            // The pill names what it is holding. Calling a mail alert an
            // "attendance alert" teaches people to ignore both.
            const mail = toasts.filter((t) => t.category.startsWith('mail')).length;
            const attendance = toasts.length - mail;
            if (mail && !attendance) return `email alert${mail === 1 ? '' : 's'}`;
            if (mail && attendance) return `${attendance} attendance · ${mail} email`;
            return `attendance alert${attendance === 1 ? '' : 's'}`;
          })()}
          <span className="text-[10px] font-normal text-slate-400">click to review</span>
        </button>
      )}
      {expanded && (
        <div data-testid="attendance-alert-stack" className="pointer-events-auto flex max-h-[min(60vh,30rem)] w-full flex-col gap-2 overflow-y-auto overscroll-contain">
          <button type="button" onClick={() => setExpanded(false)} className="self-end rounded-md border border-line bg-white px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500 shadow-sm hover:border-gold hover:text-navy">
            Hide
          </button>
      {toasts.length > 1 && (
        <button
          type="button"
          onClick={() => setToasts([])}
          className="pointer-events-auto self-end rounded-md border border-line bg-white px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500 shadow-sm hover:border-gold hover:text-navy"
        >
          Dismiss all {toasts.length}
        </button>
      )}
      {toasts.map((toast) => {
        const missing = /not checked in/i.test(toast.title);
        const urgent = toast.priority === 'High' || toast.priority === 'Urgent';
        const isMail = toast.category.startsWith('mail');
        const heading = isMail
          ? (toast.category === 'mail_reply_needed' ? 'Needs your reply' : 'New mail')
          : `Attendance alert${urgent ? ' · priority' : ''}`;
        return (
          <div key={toast.id} className="pointer-events-auto animate-page-in overflow-hidden rounded-2xl border border-gold/50 bg-white shadow-deep">
            <div className="flex items-start gap-3 bg-gradient-to-r from-gold/15 to-white p-4">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white ${isMail ? 'bg-navy' : missing ? 'bg-red-600' : 'bg-amber-500'}`}>
                {isMail ? <BellRing size={17} /> : missing ? <AlertTriangle size={17} /> : <Clock3 size={17} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-gold">{heading}</div>
                  <button type="button" onClick={() => dismiss(toast.id)} aria-label="Dismiss alert" className="text-slate-400 hover:text-navy"><X size={14} /></button>
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-navy">
                  <BellRing size={13} className="shrink-0 text-gold" />{toast.title}
                </div>
                <p className="mt-1 text-xs leading-5 text-slate-600">{toast.body}</p>
                <div className="mt-3 flex items-center gap-2">
                  <button type="button" onClick={() => void openRecord(toast)} className="rounded-lg bg-navy px-3 py-1.5 text-[10px] font-bold text-white hover:bg-navy/90">
                    {isMail ? 'Read in BKM Mail' : 'View attendance record'}
                  </button>
                  <button type="button" onClick={() => dismiss(toast.id)} className="rounded-lg border border-line px-3 py-1.5 text-[10px] font-bold text-slate-600 hover:border-gold">
                    Dismiss
                  </button>
                  <span className="ml-auto text-[10px] text-slate-400">{clock(toast.createdAt)}</span>
                </div>
              </div>
            </div>
          </div>
        );
      })}
        </div>
      )}
    </div>
  );
}

/**
 * Small bell button that mirrors the same unread attendance count, so the
 * administrator can re-open recent alerts after dismissing the pop-ups.
 */
export function AttendanceAlertBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>([]);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const response = await fetch('/api/notifications', { cache: 'no-store' });
    if (!response.ok) return;
    const payload = (await response.json()) as { notifications?: Notification[] };
    setItems((payload.notifications ?? []).filter((item) => item.category === 'Attendance').slice(0, 8));
  };

  useEffect(() => { if (open) void load(); }, [open]);

  const openRecord = async (item: Notification) => {
    setBusy(true);
    if (!item.isRead) {
      await fetch('/api/notifications', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notificationId: item.id, isRead: true }) }).catch(() => undefined);
    }
    window.location.assign(item.linkPath ?? '/admin/people');
    setBusy(false);
  };

  const unread = items.filter((item) => !item.isRead).length;

  return (
    <div className="relative z-[80]">
      <button type="button" aria-label="Alerts" onClick={() => setOpen((value) => !value)} className="relative flex h-9 w-9 items-center justify-center rounded-md border border-line bg-white text-navy hover:border-gold">
        <BellRing size={15} />
        {unread > 0 && <span className="absolute -right-1 -top-1 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-gold px-1 text-[9px] font-bold text-navy">{unread}</span>}
      </button>
      {open && <div className="absolute left-0 top-11 z-[95] w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-line bg-white shadow-deep">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div><div className="text-sm font-semibold text-navy">Alerts</div><div className="mt-0.5 text-[10px] text-slate-400">Attendance and email assistant</div></div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="text-slate-400 hover:text-navy"><X size={14} /></button>
        </div>
        <div className="max-h-[340px] overflow-y-auto">
          {items.map((item) => (
            <button key={item.id} type="button" disabled={busy} onClick={() => void openRecord(item)} className={`block w-full border-b border-line px-4 py-3 text-left hover:bg-slate-50 ${item.isRead ? 'bg-white' : 'bg-gold/5'}`}>
              <div className="flex items-start gap-2">
                <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-slate-200' : 'bg-red-500'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-navy">{item.title}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-slate-600">{item.body}</span>
                  <span className="mt-1 block text-[10px] text-slate-400">{clock(item.createdAt)}</span>
                </span>
              </div>
            </button>
          ))}
          {!items.length && <div className="px-4 py-8 text-center"><CheckCircle2 size={18} className="mx-auto text-emerald-400" /><div className="mt-2 text-xs font-semibold text-slate-500">Nothing to report</div><div className="mt-1 text-[10px] text-slate-400">Everyone due in has checked in, and no mail needs you.</div></div>}
        </div>
        {busy && <div className="flex items-center gap-2 border-t border-line px-4 py-2 text-[10px] text-slate-400"><Loader2 size={12} className="animate-spin" />Opening…</div>}
      </div>}
    </div>
  );
}
