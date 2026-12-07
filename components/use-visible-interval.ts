'use client';

import { useEffect, useRef } from 'react';

/**
 * A setInterval that does not run while nobody is looking.
 *
 * Every screen in this app polled on a fixed timer whether or not the tab was
 * visible. A browser tab left open behind another window — which is normal for a
 * control room, and normal for anyone who opens BKM in the morning and forgets
 * it — kept firing requests every 15 to 30 seconds for hours. Each request is a
 * serverless invocation, and Fluid Active CPU bills for the invocations, not for
 * whether a human was there.
 *
 * Two guards:
 *
 *   document.hidden  — the tab is in the background or the phone is locked.
 *   online           — the device has dropped off the network, so a fetch would
 *                      fail anyway and burn a retry.
 *
 * When the tab becomes visible again the callback fires immediately, once, so
 * the screen is never stale from the user's point of view: they look, and the
 * data refreshes in the same frame.
 *
 * `runOnMount` is kept separate from the interval so a caller that already loads
 * on mount does not turn that into a double fetch.
 */
export function useVisibleInterval(
  callback: () => void,
  intervalMs: number,
  options: { runOnMount?: boolean } = {},
) {
  const { runOnMount = true } = options;
  const saved = useRef(callback);
  saved.current = callback;

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const visible = () =>
      typeof document === 'undefined' || (!document.hidden && (typeof navigator === 'undefined' || navigator.onLine !== false));

    const tick = () => {
      if (visible()) saved.current();
    };

    const start = () => {
      if (timer !== null) return;
      timer = setInterval(tick, intervalMs);
    };

    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };

    if (runOnMount && visible()) saved.current();

    if (visible()) start();

    const onVisibility = () => {
      if (visible()) {
        // Came back: refresh once immediately, then resume the cadence.
        saved.current();
        start();
      } else {
        stop();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    window.addEventListener('offline', onVisibility);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onVisibility);
      window.removeEventListener('offline', onVisibility);
    };
  }, [intervalMs, runOnMount]);
}
