export type HandoffRetryPolicy = { exhausted: boolean; delaySeconds: number };

/** Bounded exponential retry schedule, aligned with the queue's five-attempt limit. */
export function handoffRetryPolicy(attempts: number): HandoffRetryPolicy {
  const attempt = Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : 1;
  return {
    exhausted: attempt >= 5,
    delaySeconds: Math.min(30 * 60, 30 * 2 ** Math.max(0, attempt - 1)),
  };
}
