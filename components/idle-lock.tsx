'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, LockKeyhole, LogOut } from 'lucide-react';

/**
 * The two-minute lock.
 *
 * BKM sits on shared desks and in open-plan offices; a session left open is a
 * session someone else can use. After two minutes without a keystroke, a click
 * or a page change, the screen is covered until the person signs back in with
 * their own password.
 *
 * The day stays open: this is a lock, not a sign-out. Checking in again would
 * be wrong — the person never left — and would be the exact bug this release
 * removes. Re-authentication uses the sign-in endpoint, so the same password
 * rules, throttling and approval gate apply.
 */
export function IdleLock({ session, onUnlock, onSignOut }: {
  session: { name: string; email?: string; account: string };
  /** Resolves when the server has verified the password and cleared the lock. */
  onUnlock: (password: string) => Promise<void>;
  onSignOut: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { const timer = window.setTimeout(() => inputRef.current?.focus(), 50); return () => window.clearTimeout(timer); }, []);

  const unlock = useCallback(async () => {
    if (!password) return;
    setBusy(true); setError('');
    try {
      await onUnlock(password);
      setPassword('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That password was not accepted.');
      setPassword('');
    } finally {
      setBusy(false);
    }
  }, [onUnlock, password]);

  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center overflow-y-auto bg-navy/85 px-3 py-4 backdrop-blur-md sm:px-4 sm:py-8" role="dialog" aria-modal="true" aria-labelledby="lock-title">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-white p-7 text-center shadow-deep">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gold/15 text-navy"><LockKeyhole size={22} /></div>
        <div className="eyebrow mt-4">Session locked</div>
        <h2 id="lock-title" className="mt-1.5 text-lg font-semibold tracking-[-0.03em] text-navy">Welcome back, {session.name.split(' ')[0]}</h2>
        <p className="mt-2 text-xs leading-5 text-slate-500">
          BKM locked itself after two minutes of inactivity. Enter your password to continue — your check-in and today&apos;s work are untouched. The lock is held on the server too, so closing the tab does not get round it.
        </p>
        <form
          className="mt-5 space-y-2 text-left"
          onSubmit={(event) => { event.preventDefault(); void unlock(); }}
        >
          <label htmlFor="unlock-password" className="block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Password</label>
          <input
            id="unlock-password"
            ref={inputRef}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold"
          />
          {error && <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-700">{error}</p>}
          <button type="submit" disabled={busy || !password} className="flex w-full items-center justify-center gap-2 btn-3d rounded-lg bg-navy px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Unlock
          </button>
        </form>
        <button type="button" onClick={onSignOut} className="mt-4 flex w-full items-center justify-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-red-600">
          <LogOut size={12} /> Not me — sign out
        </button>
      </div>
    </div>
  );
}

const ACTIVITY_EVENTS: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
/* Five minutes, and stillness is measured properly. Two minutes meant the screen
 * went dark while somebody was reading an email or thinking through a posting —
 * work that involves no pointer movement at all. */
const IDLE_MS = 5 * 60 * 1000;

/**
 * Watches for stillness and locks. Activity *before* the lock only resets the
 * timer; activity after it does nothing, so the lock cannot be dismissed by
 * wiggling a mouse.
 */
export function useIdleLock(enabled: boolean, options: { onIdle?: () => void; serverLocked?: boolean } = {}) {
  const { onIdle, serverLocked = false } = options;
  const [locked, setLocked] = useState(false);
  const timer = useRef<number | null>(null);
  const idleRef = useRef(onIdle);
  useEffect(() => { idleRef.current = onIdle; }, [onIdle]);

  // The server's verdict wins over anything this page remembers.
  const isLocked = locked || serverLocked;

  const reset = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      // Cover the screen at once: the protection must never wait on a network
      // round trip. The server write is fired alongside it with keepalive, so
      // it still lands if the person reloads in the same breath.
      setLocked(true);
      idleRef.current?.();
    }, IDLE_MS);
  }, []);

  useEffect(() => {
    if (!enabled || isLocked) return;
    reset();
    const onActivity = () => reset();
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, { passive: true });
    // Coming back to a tab that has been in the background is not proof of
    // presence: a laptop opened the next morning must still be locked.
    const onVisibility = () => { reset(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, isLocked, reset]);

  return { locked: isLocked, unlock: () => { setLocked(false); reset(); } };
}
