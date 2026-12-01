'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { IdleLock, useIdleLock } from './idle-lock';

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

type Self = { name: string; email?: string; account: string; isAdmin?: boolean };

export function AdminIdleLock({ session, children }: { session: Self; children: React.ReactNode }) {
  const [serverLocked, setServerLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [manual, setManual] = useState(false);
  const reported = useRef(false);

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
