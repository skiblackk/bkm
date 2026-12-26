/**
 * Module D — Mail SLA (12-hour promise).
 *
 * Inbound messages that need a reply carry a due time twelve hours after they
 * were received. A countdown chip shows how close each message is to breaching:
 * green under six hours, amber from six to twelve, red after twelve. The
 * dashboard widget counts messages awaiting reply, near breach and breached.
 *
 * The clock is calendar hours (the guide defaults to this unless BKM confirms
 * Nairobi working hours should exclude nights and weekends).
 */
import { createSupabaseAdminClient } from './supabase/admin';

export const SLA_HOURS = 12;
export const NEAR_BREACH_HOURS = 6;

export type SlaStatus = 'green' | 'amber' | 'red' | 'resolved';

/** Statuses that mean the message no longer needs a reply. */
const RESOLVED_STATUSES = new Set(['replied', 'resolved', 'drafted', 'closed', 'archived', 'done']);

export function slaForCase(createdAt: string, status: string | null, now = Date.now()) {
  if (status && RESOLVED_STATUSES.has(status)) return { status: 'resolved' as const, hoursRemaining: null, needsReply: false };
  const received = new Date(createdAt).getTime();
  const elapsedHours = (now - received) / 3_600_000;
  const hoursRemaining = SLA_HOURS - elapsedHours;
  let slaStatus: SlaStatus = 'green';
  if (elapsedHours >= SLA_HOURS) slaStatus = 'red';
  else if (elapsedHours >= NEAR_BREACH_HOURS) slaStatus = 'amber';
  return { status: slaStatus, hoursRemaining, needsReply: true };
}

/** Dashboard widget: emails awaiting reply, near breach, breached. */
export async function getMailSlaSummary(now = Date.now()) {
  const admin = createSupabaseAdminClient();
  if (!admin) return { awaitingReply: 0, nearBreach: 0, breached: 0, total: 0 };
  const { data, error } = await admin.from('bkm_triage_cases').select('created_at, status');
  if (error) return { awaitingReply: 0, nearBreach: 0, breached: 0, total: 0 };

  let awaitingReply = 0;
  let nearBreach = 0;
  let breached = 0;
  for (const row of data ?? []) {
    const sla = slaForCase(String(row.created_at), row.status ?? null, now);
    if (!sla.needsReply) continue;
    awaitingReply += 1;
    if (sla.status === 'amber') nearBreach += 1;
    if (sla.status === 'red') breached += 1;
  }
  return { awaitingReply, nearBreach, breached, total: awaitingReply };
}
