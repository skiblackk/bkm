import { createHash } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * BKM -> AgentPlus alert delivery.
 *
 * BKM watches itself; AgentPlus is where the team reads notifications. This
 * module is the only place that knows how to reach AgentPlus, so every caller
 * sends the same shape with the same signature.
 *
 * Wire format (AgentPlus validates all of it):
 *   POST {AGENTPLUS_ALERT_URL}                    e.g. https://agentplusmanagement.vercel.app/api/bkm/alerts
 *   x-bkm-signature: hex(sha256(`${BKM_ALERT_SECRET}:${body}`))
 *   body: { source, event, severity, title, message, fingerprint, occurredAt, details }
 *
 * Nothing in here throws at a caller: a monitor run must finish even when
 * AgentPlus is down, and the failure is recorded in agentplus_alert_log.
 */

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface BkmAlert {
  event: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  /** Stable per-condition id; AgentPlus collapses repeats of it for 10 minutes. */
  fingerprint: string;
  details?: Record<string, unknown>;
}

export interface AlertDelivery {
  status: 'sent' | 'duplicate' | 'failed' | 'skipped';
  code?: number;
  detail?: string;
}

const DEFAULT_AGENTPLUS_ALERT_URL = 'https://agentplusmanagement.vercel.app/api/bkm/alerts';

export function agentPlusAlertUrl() {
  return (process.env.AGENTPLUS_ALERT_URL || DEFAULT_AGENTPLUS_ALERT_URL).replace(/\/+$/, '');
}

export function agentPlusConfigured() {
  return Boolean(process.env.BKM_ALERT_SECRET);
}

export function signBkmBody(secret: string, body: string) {
  return createHash('sha256').update(`${secret}:${body}`).digest('hex');
}

/**
 * Send one alert. Never throws: the outcome is returned so the caller can log
 * it, and a monitor keeps going even when the bridge is down.
 */
export async function sendAlert(alert: BkmAlert, timeoutMs = 8000): Promise<AlertDelivery> {
  const secret = process.env.BKM_ALERT_SECRET;
  if (!secret) return { status: 'skipped', detail: 'BKM_ALERT_SECRET is not set' };

  const body = JSON.stringify({
    source: 'bkm',
    event: alert.event,
    severity: alert.severity,
    title: alert.title.slice(0, 200),
    message: alert.message.slice(0, 500),
    fingerprint: alert.fingerprint.slice(0, 120),
    occurredAt: new Date().toISOString(),
    details: alert.details ?? {},
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(agentPlusAlertUrl(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bkm-signature': signBkmBody(secret, body),
      },
      body,
      signal: controller.signal,
      cache: 'no-store',
    });
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    // 202 is AgentPlus saying "seen this fingerprint already" — that is success.
    if (response.status === 202) return { status: 'duplicate', code: 202, detail };
    if (response.ok) return { status: 'sent', code: response.status, detail };
    return { status: 'failed', code: response.status, detail };
  } catch (error) {
    return { status: 'failed', detail: error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Record the delivery attempt so the bridge has a trail of its own. */
export async function logDelivery(checkKey: string, alert: BkmAlert, delivery: AlertDelivery) {
  const client = createSupabaseAdminClient();
  if (!client) return;
  const { error } = await client.from('agentplus_alert_log').insert({
    check_key: checkKey,
    severity: alert.severity,
    event: alert.event,
    title: alert.title.slice(0, 200),
    message: alert.message.slice(0, 500),
    fingerprint: alert.fingerprint.slice(0, 200),
    status: delivery.status,
    response_code: delivery.code ?? null,
    response_detail: delivery.detail ?? null,
  });
  if (error) console.error('[agentplus] delivery log write failed', error.message);
}

/** The state of a check, so a persistent fault is reported once, not every run. */
export async function readCheckState(checkKey: string) {
  const client = createSupabaseAdminClient();
  if (!client) return null;
  const { data } = await client
    .from('agentplus_alert_state')
    .select('check_key, severity, last_state, last_fingerprint, last_sent_at')
    .eq('check_key', checkKey)
    .maybeSingle();
  return (data ?? null) as null | { check_key: string; severity: AlertSeverity; last_state: 'ok' | 'failing'; last_fingerprint: string | null; last_sent_at: string | null };
}

export async function writeCheckState(input: {
  checkKey: string;
  severity: AlertSeverity;
  state: 'ok' | 'failing';
  fingerprint: string | null;
  detail: string;
  sent: boolean;
}) {
  const client = createSupabaseAdminClient();
  if (!client) return;
  const now = new Date().toISOString();
  const { error } = await client.from('agentplus_alert_state').upsert(
    {
      check_key: input.checkKey,
      severity: input.severity,
      last_state: input.state,
      last_fingerprint: input.fingerprint,
      last_checked_at: now,
      ...(input.sent ? { last_sent_at: now } : {}),
      detail: input.detail.slice(0, 500),
    },
    { onConflict: 'check_key' },
  );
  if (error) console.error('[agentplus] check state write failed', error.message);
}
