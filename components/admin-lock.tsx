'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { IdleLock, IdleWarning, useIdleLock } from './idle-lock';

/**
 * The administrator console locks too.
 *
 * The workspace has had a two-minute lock since this release; the command
 * centre — which can approve leave, close attendance records, grant permission
 * and read the audit trail — had none. It is the screen most worth walking away
 * from, so it gets the same rule.
 *
 * A context is used so the lock can also be triggered deliberately (the
 * "Lock now" action) from anywhere inside the console without prop-drilling
 * through four levels of panels.
 */
type LockContextValue = { lockNow: () => void };

const LockContext = createContext<LockContextValue>({ lockNow: () => undefined });
export const useAdminLock = () => useContext(LockContext);

/**
 * How often the console says "still here".
 *
 * The console had no heartbeat at all. It read the server's verdict once on
 * mount and then never spoke again, so the server's opinion of the tab was
 * whatever it had been when the page loaded. `requiresUnlock` treats a session
 * it has not heard from in two minutes as abandoned — which is correct for a
 * tab that has gone away and wrong for a person reading an audit trail in
 * `/admin`, because the workspace heartbeat does not run on this screen.
 *
 * The practical result was a lock on an administrator who had done nothing but
 * read a page for two minutes. That is the "timeout is not five minutes"
 * report: the idle timer was five minutes, the presence clock was two, and the
 * presence clock won.
 *
 * A minute is well inside the grace window, so two beats can be lost to a
 * throttled background tab before the server concludes anything.
 */
const ADMIN_HEARTBEAT_MS = 60_000;

type Self = { name: string; email?: string; account: string; isAdmin?: boolean };

export function AdminIdleLock({ session, children }: { session: Self; children: React.ReactNode }) {
  const [serverLocked, setServerLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [manual, setManual] = useState(false);
  const reported = useRef(false);
  // A ref, not state: the heartbeat must not re-render the console every minute,
  // and it must always read the current lock rather than the one it captured.
  const lockedRef = useRef(false);
  lockedRef.current = serverLocked || manual;

  const ping = useCallback(() => {
    void fetch('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ping' }),
    }).catch(() => undefined);
  }, []);

  // Read the server's verdict on load: an administrator who left the console
  // idle for an hour and came back must meet the lock, not the dashboard.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/staff', { cache: 'no-store' });
        if (response.ok) {
          const payload = await response.json();
          if (!cancelled) {
            setServerLocked(Boolean(payload?.sessionLocked) || Boolean(payload?.staffSession?.requiresUnlock));
          }
        }
      } catch { /* an unreachable check must not lock the console forever */ }
      if (!cancelled) setReady(true);
    })();
    return () => { cancelled = true; };
  }, []);

  /* Presence, for as long as the console is open and unlocked.
   *
   * Deliberately independent of the idle timer: someone reading a long audit
   * page is present even though they are not moving a mouse, so this keeps
   * `last_seen_at` fresh and the server never re-derives a lock behind the
   * idle timer's back. While locked it stays quiet — a locked screen is not
   * presence, and pinging through the lock would say the person is at their
   * desk when the whole point is that we do not know that. */
  useEffect(() => {
    if (!session || !ready || lockedRef.current) return;
    ping();
    const beat = window.setInterval(() => {
      if (!lockedRef.current) ping();
    }, ADMIN_HEARTBEAT_MS);
    return () => window.clearInterval(beat);
  }, [session, ready, serverLocked, manual, ping]);

  const reportIdle = useCallback(() => {
    if (reported.current) return;
    reported.current = true;
    // keepalive finishes the write even if the console is reloaded at once.
    void fetch('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'lock' }),
      keepalive: true,
    }).catch(() => undefined);
  }, []);

  const idle = useIdleLock(Boolean(session) && ready, { onIdle: reportIdle, serverLocked });

  const lockNow = useCallback(() => { reportIdle(); setManual(true); }, [reportIdle]);
  const value = useMemo(() => ({ lockNow }), [lockNow]);

  const unlock = async (password: string) => {
    const response = await fetch('/api/auth/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(body?.error ?? 'That password was not accepted.'));
    reported.current = false;
    setManual(false);
    setServerLocked(false);
    idle.unlock();
    void fetch('/api/staff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ping' }) }).catch(() => undefined);
  };

  return (
    <LockContext.Provider value={value}>
      {children}
      {idle.warning && <IdleWarning />}
      {(idle.locked || manual) && (
        <IdleLock
          session={session}
          onUnlock={unlock}
          onSignOut={() => { void fetch('/api/auth/logout', { method: 'POST' }).finally(() => window.location.assign('/')); }}
        />
      )}
    </LockContext.Provider>
  );
}
