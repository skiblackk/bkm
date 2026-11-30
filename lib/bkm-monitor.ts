import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  agentPlusConfigured,
  logDelivery,
  readCheckState,
  sendAlert,
  writeCheckState,
  type AlertSeverity,
  type BkmAlert,
} from '@/lib/agentplus-alerts';

/**
 * BKM health monitor.
 *
 * Runs inside BKM, not in AgentPlus: BKM is the system being watched, so it is
 * the thing that knows what "broken" looks like here. Every check below reads
 * the live database and reports one fact; the runner turns failing checks into
 * one alert per state change and a recovery note when the check passes again.
 *
 * Two callers are expected:
 *   - GET  /api/monitor   (read-only view of current health, for a person)
 *   - POST /api/monitor   (the sweep, for Supabase pg_cron, every 15 minutes)
 *
 * Checks are deliberately about the business, not about the server: an
 * untouched request queue and a stuck queue look identical to a CPU graph.
 */

export type CheckState = 'ok' | 'failing';

export interface CheckResult {
  key: string;
  label: string;
  severity: AlertSeverity;
  state: CheckState;
  /** One line a person can read; it becomes the notification body. */
  detail: string;
  fingerprint: string;
  metrics?: Record<string, number | string>;
}

type Row = Record<string, unknown>;
type Client = NonNullable<ReturnType<typeof createSupabaseAdminClient>>;

async function count(client: Client, table: string, apply: (query: ReturnType<Client['from']>) => unknown): Promise<number> {
  const query = apply(client.from(table)) as { count?: number | null; error?: { message: string } | null };
  const { count: value, error } = await (query as unknown as Promise<{ count: number | null; error: { message: string } | null }>);
  if (error) throw new Error(`${table}: ${error.message}`);
  return value ?? 0;
}

const hoursSince = (iso: string | null | undefined) => {
  if (!iso) return Number.POSITIVE_INFINITY;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return Number.POSITIVE_INFINITY;
  return (Date.now() - then) / 3_600_000;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Data access itself. If this fails, the other checks cannot be trusted either. */
async function checkDatabase(client: Client): Promise<CheckResult> {
  const started = Date.now();
  const { error } = await client.from('profiles').select('id', { head: true, count: 'exact' }).limit(1);
  const ms = Date.now() - started;
  if (error) {
    return {
      key: 'database',
      label: 'Database reachable',
      severity: 'critical',
      state: 'failing',
      detail: `BKM could not read its own database: ${error.message}`,
      fingerprint: 'database:unreachable',
      metrics: { latencyMs: ms },
    };
  }
  // A healthy read is normally well under a second; five is "something is wrong".
  const slow = ms > 5000;
  return {
    key: 'database',
    label: 'Database reachable',
    severity: slow ? 'warning' : 'critical',
    state: slow ? 'failing' : 'ok',
    detail: slow ? `Database answered in ${(ms / 1000).toFixed(1)}s (expected under 1s).` : `Database answered in ${ms}ms.`,
    fingerprint: `database:latency:${slow ? 'slow' : 'normal'}`,
    metrics: { latencyMs: ms },
  };
}

/** Requests for access, leave or permissions that nobody has decided on. */
async function checkApprovalBacklog(client: Client): Promise<CheckResult> {
  const { data, error } = await client
    .from('approval_requests')
    .select('created_at')
    .eq('status', 'Pending')
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  const oldest = rows.length ? hoursSince(String(rows[0].created_at)) : 0;
  const stale = rows.length > 0 && oldest >= 48;
  return {
    key: 'approvals',
    label: 'Approvals waiting',
    severity: 'warning',
    state: stale ? 'failing' : 'ok',
    detail: rows.length
      ? `${plural(rows.length, 'request')} waiting; oldest ${Math.floor(oldest)}h old.`
      : 'No access or leave request is waiting.',
    fingerprint: `approvals:pending:${rows.length > 0 && stale}`,
    metrics: { pending: rows.length, oldestHours: Math.floor(oldest) },
  };
}

/** Quotations the client has not answered and that have passed their valid-until date. */
async function checkExpiredQuotations(client: Client): Promise<CheckResult> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await client
    .from('quotations')
    .select('id, status_enum, valid_until')
    .lt('valid_until', today)
    .in('status_enum', ['Sent', 'Viewed'])
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  return {
    key: 'quotations_expired',
    label: 'Quotations past their validity',
    severity: 'warning',
    state: rows.length > 0 ? 'failing' : 'ok',
    detail: rows.length
      ? `${plural(rows.length, 'quotation')} passed its valid-until date without an answer.`
      : 'No quotation is past its validity date unanswered.',
    fingerprint: `quotations:expired:${rows.length > 0}`,
    metrics: { expired: rows.length },
  };
}

/** Invoices that are due, unpaid and past the due date. */
async function checkOverdueInvoices(client: Client): Promise<CheckResult> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await client
    .from('invoices')
    .select('id, invoice_number, due_date, balance')
    .lt('due_date', today)
    .in('status', ['Issued', 'Partly paid'])
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  const outstanding = rows.reduce((sum, row) => sum + Number(row.balance ?? 0), 0);
  return {
    key: 'invoices_overdue',
    label: 'Overdue invoices',
    severity: 'warning',
    state: rows.length > 0 ? 'failing' : 'ok',
    detail: rows.length
      ? `${plural(rows.length, 'invoice')} overdue with KES ${outstanding.toLocaleString('en-KE', { maximumFractionDigits: 0 })} still open.`
      : 'No invoice is overdue.',
    fingerprint: `invoices:overdue:${rows.length > 0}`,
    metrics: { overdue: rows.length, outstanding },
  };
}

/** Sessions left open overnight: people are still "signed in" at the office. */
async function checkOpenSessions(client: Client): Promise<CheckResult> {
  const cutoff = new Date(Date.now() - 16 * 3_600_000).toISOString();
  const { data, error } = await client
    .from('staff_sessions')
    .select('id, user_name, signed_in_at')
    .is('signed_out_at', null)
    .lt('signed_in_at', cutoff)
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  return {
    key: 'open_sessions',
    label: 'Sessions open too long',
    severity: 'info',
    state: rows.length > 0 ? 'failing' : 'ok',
    detail: rows.length
      ? `${plural(rows.length, 'person', 'people')} still signed in from more than 16h ago (${rows.slice(0, 3).map((r) => String(r.user_name)).join(', ')}${rows.length > 3 ? '…' : ''}).`
      : 'No session has been left open overnight.',
    fingerprint: `sessions:open:${rows.length > 0}`,
    metrics: { open: rows.length },
  };
}

/** A scheduled sweep that has stopped running looks exactly like nothing to report. */
async function checkScheduledJobs(client: Client): Promise<CheckResult> {
  const { data, error } = await client.from('attendance_alert_log').select('created_at').order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const last = (data ?? [])[0] as Row | undefined;
  // The attendance sweeps run every five minutes on weekdays; two hours of
  // silence on a weekday means the schedule stopped, not that everyone is on time.
  const weekday = ![0, 6].includes(new Date().getDay());
  const silent = hoursSince(last?.created_at ? String(last.created_at) : null);
  const failing = weekday && silent >= 2;
  return {
    key: 'attendance_scheduler',
    label: 'Attendance sweeps running',
    severity: 'warning',
    state: failing ? 'failing' : 'ok',
    detail: Number.isFinite(silent)
      ? `Last attendance sweep ran ${silent < 1 ? 'within the hour' : `${Math.floor(silent)}h ago`}.`
      : 'No attendance sweep has ever run.',
    fingerprint: `scheduler:attendance:${failing}`,
    metrics: { hoursSinceRun: Number.isFinite(silent) ? Math.floor(silent) : -1 },
  };
}

/** Unread notifications nobody has opened for three days means nobody is reading them. */
async function checkNotificationBacklog(client: Client): Promise<CheckResult> {
  const cutoff = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const { data, error } = await client.from('notifications').select('id').eq('is_read', false).lt('created_at', cutoff).limit(500);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];
  return {
    key: 'notifications_unread',
    label: 'Unread in-app notifications',
    severity: 'info',
    state: rows.length >= 25 ? 'failing' : 'ok',
    detail: rows.length ? `${plural(rows.length, 'notification')} unread for over 3 days.` : 'The notification tray is being kept up to date.',
    fingerprint: `notifications:unread:${rows.length >= 25}`,
    metrics: { unreadOver3Days: rows.length },
  };
}

export async function runChecks(): Promise<CheckResult[]> {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required to monitor BKM.');

  const database = await checkDatabase(client);
  const results: CheckResult[] = [database];
  // Every other check reads the same database; if it is unreachable their
  // errors would be noise on top of the real one.
  if (database.state === 'failing' && database.fingerprint === 'database:unreachable') return results;

  const runners: Array<() => Promise<CheckResult>> = [
    () => checkApprovalBacklog(client),
    () => checkExpiredQuotations(client),
    () => checkOverdueInvoices(client),
    () => checkOpenSessions(client),
    () => checkScheduledJobs(client),
    () => checkNotificationBacklog(client),
  ];
  for (const runner of runners) {
    try {
      results.push(await runner());
    } catch (error) {
      results.push({
        key: 'check_error',
        label: 'Monitor check failed',
        severity: 'warning',
        state: 'failing',
        detail: error instanceof Error ? error.message : 'A monitor check could not run.',
        fingerprint: 'monitor:check_error',
      });
    }
  }
  return results;
}

/**
 * How many alerts a check must be failing for before it is worth sending.
 * `info` checks are observations and are never sent.
 */
const SEND_SEVERITIES: AlertSeverity[] = ['warning', 'critical'];

/**
 * Run every check, then send only what changed since the previous run:
 * a failing check that was ok last time, and a recovery when it passes again.
 * Repeats are recorded in agentplus_alert_log with status=skipped.
 */
export async function runMonitorAndSend() {
  const startedAt = new Date().toISOString();
  const results = await runChecks();
  const configured = agentPlusConfigured();
  const sent: Array<{ key: string; status: string; event: string }> = [];

  for (const result of results) {
    const previous = await readCheckState(result.key);
    const previousState = previous?.last_state ?? 'ok';
    const changed = previousState !== result.state;
    const sendable = SEND_SEVERITIES.includes(result.severity);

    if (!changed) {
      // Still failing: record the check without sending a second alert.
      await writeCheckState({
        checkKey: result.key,
        severity: result.severity,
        state: result.state,
        fingerprint: result.fingerprint,
        detail: result.detail,
        sent: false,
      });
      sent.push({ key: result.key, status: 'unchanged', event: result.state });
      continue;
    }

    if (!sendable) {
      await writeCheckState({
        checkKey: result.key,
        severity: result.severity,
        state: result.state,
        fingerprint: result.fingerprint,
        detail: result.detail,
        sent: false,
      });
      sent.push({ key: result.key, status: 'not_sent_info', event: result.state });
      continue;
    }

    const recovering = result.state === 'ok';
    const alert: BkmAlert = {
      event: recovering ? 'bkm_recovered' : `bkm_check_failed:${result.key}`,
      severity: recovering ? 'info' : result.severity,
      title: recovering ? `BKM recovered: ${result.label}` : `BKM issue: ${result.label}`,
      message: result.detail,
      fingerprint: `${result.key}:${recovering ? 'recovered' : 'failing'}`,
      details: { check: result.key, state: result.state, ...(result.metrics ?? {}), checkedAt: startedAt },
    };

    const delivery = configured
      ? await sendAlert(alert)
      : ({ status: 'skipped', detail: 'BKM_ALERT_SECRET is not set' } as const);

    await logDelivery(result.key, alert, delivery);
    await writeCheckState({
      checkKey: result.key,
      severity: result.severity,
      state: result.state,
      fingerprint: result.fingerprint,
      detail: result.detail,
      sent: delivery.status === 'sent' || delivery.status === 'duplicate',
    });
    sent.push({ key: result.key, status: delivery.status, event: alert.event });
  }

  const failing = results.filter((result) => result.state === 'failing');
  return {
    checkedAt: startedAt,
    configured,
    agentplus: new URL(process.env.AGENTPLUS_ALERT_URL || 'https://agentplusmanagement.vercel.app/api/bkm/alerts').host,
    healthy: failing.length === 0,
    failures: failing.map((result) => ({ key: result.key, severity: result.severity, detail: result.detail })),
    alerts: sent,
    checks: results.map(({ key, label, state, severity, detail }) => ({ key, label, state, severity, detail })),
  };
}

/** Fire-and-forget: a page view must never wait on AgentPlus. */
export function monitorInBackground() {
  void runMonitorAndSend().catch((error) => console.error('[monitor] sweep failed', error));
}
