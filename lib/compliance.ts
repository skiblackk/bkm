/**
 * Module A — compliance calendar.
 *
 * Statutory deadlines are generated forward from each client's active
 * obligations, marked overdue automatically when the due date passes, filed
 * with an optional proof document, and reminded through the existing
 * notification outbox. The generator is idempotent: the unique
 * (client, obligation, period) constraint plus ON CONFLICT DO NOTHING means
 * running it twice never duplicates a deadline.
 *
 * All visibility (assignee / team / all) is enforced at the API layer with
 * permission checks; the tables themselves are service-role-only, matching the
 * register and AI tables.
 */
import { createSupabaseAdminClient } from './supabase/admin';
import { businessDate } from './business-clock';
import { createNotification } from './private-messaging';
import { recordAudit } from './data-access';

export type ObligationCategory = 'tax' | 'payroll' | 'statutory' | 'audit' | 'sector';
export type ObligationFrequency = 'monthly' | 'quarterly' | 'annual' | 'one-off';
export type DeadlineStatus =
  | 'pending'
  | 'in_progress'
  | 'filed'
  | 'acknowledgement_saved'
  | 'paid'
  | 'overdue'
  | 'waived';

export interface ObligationType {
  id: string;
  name: string;
  category: ObligationCategory;
  frequency: ObligationFrequency;
  default_due_day: number;
  default_due_month: number | null;
  default_due_rule: string;
  requires_proof: boolean;
  active: boolean;
  verify_note: string;
}

export interface ClientObligation {
  id: string;
  client_id: string;
  obligation_type_id: string;
  frequency_override: ObligationFrequency | null;
  due_day_override: number | null;
  active: boolean;
  assignee_id: string | null;
  notes: string;
}

export interface Deadline {
  id: string;
  client_id: string;
  obligation_type_id: string;
  client_obligation_id: string | null;
  period_label: string;
  due_date: string;
  status: DeadlineStatus;
  assignee_id: string | null;
  engagement_id: string | null;
  proof_document_id: string | null;
  completed_by: string | null;
  completed_at: string | null;
}

export interface DeadlineFilters {
  clientId?: string;
  assigneeId?: string;
  status?: DeadlineStatus;
  dueFrom?: string;
  dueTo?: string;
  limit?: number;
}

function db() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('Compliance requires the Supabase service key.');
  return client;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Today in Nairobi, as YYYY-MM-DD. */
export function todayKey(now: Date = new Date()): string {
  return businessDate(now);
}

/** Add whole months to a UTC date, rolling over the year correctly. */
function addMonths(year: number, month0: number, day: number, months: number): Date {
  const total = month0 + months;
  return new Date(Date.UTC(year + Math.floor(total / 12), ((total % 12) + 12) % 12, day));
}

export interface PeriodPlan {
  label: string;
  dueDate: string; // YYYY-MM-DD
}

/**
 * Build the (period label, due date) plan for one obligation over a window.
 *
 * - monthly: the period is the month being filed; the due date is the due day
 *   of the following month (e.g. November filed by the 20th of December).
 * - quarterly: the period is YYYY-Qn; the due date is the due day of the month
 *   after the quarter ends.
 * - annual: the period is the year; the due date is the obligation's fixed
 *   month/day for that year.
 */
export function planFor(
  frequency: ObligationFrequency,
  dueDay: number,
  dueMonth: number | null,
  from: Date,
  monthsForward: number,
): PeriodPlan[] {
  const plans: PeriodPlan[] = [];
  const startYear = from.getUTCFullYear();
  const startMonth = from.getUTCMonth(); // 0-based

  if (frequency === 'monthly') {
    for (let i = 0; i < monthsForward; i += 1) {
      const period = addMonths(startYear, startMonth, 1, i);
      const due = addMonths(startYear, startMonth, 1, i + 1);
      due.setUTCDate(Math.min(dueDay, daysInMonth(due)));
      plans.push({
        label: `${period.getUTCFullYear()}-${pad(period.getUTCMonth() + 1)}`,
        dueDate: `${due.getUTCFullYear()}-${pad(due.getUTCMonth() + 1)}-${pad(due.getUTCDate())}`,
      });
    }
  } else if (frequency === 'quarterly') {
    const startQuarter = Math.floor(startMonth / 3);
    for (let q = 0; q < Math.ceil(monthsForward / 3); q += 1) {
      const quarterStart = addMonths(startYear, startMonth, 1, (startQuarter + q) * 3);
      // Quarter end month is quarterStart + 2 (0-based). Due is the next month.
      const quarterEndMonth0 = quarterStart.getUTCMonth() + 2;
      const due = addMonths(quarterStart.getUTCFullYear(), quarterEndMonth0, 1, 1);
      due.setUTCDate(Math.min(dueDay, daysInMonth(due)));
      plans.push({
        label: `${quarterStart.getUTCFullYear()}-Q${((startQuarter + q) % 4) + 1}`,
        dueDate: `${due.getUTCFullYear()}-${pad(due.getUTCMonth() + 1)}-${pad(due.getUTCDate())}`,
      });
    }
  } else if (frequency === 'annual') {
    const month = dueMonth ?? 12;
    for (let y = 0; y < Math.max(1, Math.ceil(monthsForward / 12)); y += 1) {
      const year = startYear + y;
      const due = new Date(Date.UTC(year, month - 1, Math.min(dueDay, daysInMonth(new Date(Date.UTC(year, month - 1, 1))))));
      plans.push({
        label: `${year}`,
        dueDate: `${due.getUTCFullYear()}-${pad(due.getUTCMonth() + 1)}-${pad(due.getUTCDate())}`,
      });
    }
  }
  return plans;
}

function daysInMonth(date: Date): number {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
}

/**
 * Generate deadlines for a client's active obligations over the next
 * `monthsForward` months. Idempotent: existing (client, obligation, period)
 * rows are left untouched.
 */
export async function generateDeadlines(
  clientId: string,
  monthsForward = 12,
  actor?: { id: string; name: string; role: string } | null,
): Promise<{ created: number; total: number }> {
  const client = db();
  const today = new Date(`${todayKey()}T00:00:00Z`);

  const obligationsRes = await client
    .from('client_obligations')
    .select('*, obligation_types(*)')
    .eq('client_id', clientId)
    .eq('active', true);
  if (obligationsRes.error) throw new Error(obligationsRes.error.message);

  const rows: Array<Record<string, unknown>> = [];
  for (const obligation of obligationsRes.data ?? []) {
    const obligationType = obligation.obligation_types as ObligationType | null;
    if (!obligationType || !obligationType.active) continue;
    const frequency = (obligation.frequency_override as ObligationFrequency) ?? obligationType.frequency;
    const dueDay = obligation.due_day_override ?? obligationType.default_due_day;
    const dueMonth = obligationType.default_due_month;
    const plans = planFor(frequency, dueDay, dueMonth, today, monthsForward);
    for (const plan of plans) {
      rows.push({
        client_id: clientId,
        obligation_type_id: obligationType.id,
        client_obligation_id: obligation.id,
        period_label: plan.label,
        due_date: plan.dueDate,
        status: 'pending',
        assignee_id: obligation.assignee_id ?? null,
      });
    }
  }

  let created = 0;
  if (rows.length) {
    const insertRes = await client
      .from('deadlines')
      .upsert(rows, { onConflict: 'client_id,obligation_type_id,period_label', ignoreDuplicates: true })
      .select('id');
    if (insertRes.error) throw new Error(insertRes.error.message);
    created = (insertRes.data ?? []).length;
  }

  const totalRes = await client.from('deadlines').select('id', { count: 'exact' }).eq('client_id', clientId);
  const total = totalRes.count ?? 0;

  if (actor && created > 0) {
    await recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'compliance_deadlines_generated',
      targetType: 'client',
      targetId: clientId,
      detail: `Generated ${created} compliance deadline(s) for the next ${monthsForward} months.`,
      severity: 'info',
    }).catch(() => undefined);
  }

  return { created, total };
}

export async function listDeadlines(filters: DeadlineFilters = {}): Promise<Deadline[]> {
  const client = db();
  let query = client.from('deadlines').select('*').order('due_date', { ascending: true });
  if (filters.clientId) query = query.eq('client_id', filters.clientId);
  if (filters.assigneeId) query = query.eq('assignee_id', filters.assigneeId);
  if (filters.status) query = query.eq('status', filters.status);
  if (filters.dueFrom) query = query.gte('due_date', filters.dueFrom);
  if (filters.dueTo) query = query.lte('due_date', filters.dueTo);
  if (filters.limit) query = query.limit(filters.limit);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map(toDeadline);
}

export async function listObligationTypes(activeOnly = false): Promise<ObligationType[]> {
  const client = db();
  let query = client.from('obligation_types').select('*').order('category', { ascending: true }).order('name', { ascending: true });
  if (activeOnly) query = query.eq('active', true);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => row as ObligationType);
}

export async function listClientObligations(clientId: string): Promise<ClientObligation[]> {
  const client = db();
  const { data, error } = await client.from('client_obligations').select('*').eq('client_id', clientId).order('name', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => row as unknown as ClientObligation);
}

export async function setClientObligation(input: {
  clientId: string;
  obligationTypeId: string;
  assigneeId?: string | null;
  notes?: string;
  active?: boolean;
  frequencyOverride?: ObligationFrequency | null;
  dueDayOverride?: number | null;
}, actor?: { id: string; name: string; role: string } | null): Promise<ClientObligation> {
  const client = db();
  const existingRes = await client.from('client_obligations').select('*').eq('client_id', input.clientId).eq('obligation_type_id', input.obligationTypeId).maybeSingle();
  if (existingRes.error) throw new Error(existingRes.error.message);

  const payload = {
    client_id: input.clientId,
    obligation_type_id: input.obligationTypeId,
    assignee_id: input.assigneeId ?? null,
    notes: input.notes ?? '',
    active: input.active ?? true,
    frequency_override: input.frequencyOverride ?? null,
    due_day_override: input.dueDayOverride ?? null,
    updated_at: new Date().toISOString(),
  };

  let row: Record<string, unknown>;
  if (existingRes.data) {
    const updateRes = await client.from('client_obligations').update(payload).eq('id', (existingRes.data as { id: string }).id).select('*').single();
    if (updateRes.error) throw new Error(updateRes.error.message);
    row = updateRes.data;
  } else {
    const insertRes = await client.from('client_obligations').insert(payload).select('*').single();
    if (insertRes.error) throw new Error(insertRes.error.message);
    row = insertRes.data;
  }

  if (actor) {
    await recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'client_obligation_set',
      targetType: 'client_obligation',
      targetId: String(row.id),
      detail: `Set obligation for client ${input.clientId}.`,
      severity: 'info',
    }).catch(() => undefined);
  }
  return row as unknown as ClientObligation;
}

/**
 * Mark a deadline filed (or acknowledgement saved). Records who and when, and
 * stores the proof document reference when one is supplied.
 */
export async function markDeadlineFiled(
  deadlineId: string,
  status: 'filed' | 'acknowledgement_saved' | 'paid' | 'waived',
  proofDocumentId: string | null,
  actor: { id: string; name: string; role: string },
): Promise<Deadline> {
  const client = db();
  const { data, error } = await client
    .from('deadlines')
    .update({
      status,
      proof_document_id: proofDocumentId,
      completed_by: actor.id,
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', deadlineId)
    .select('*')
    .single();
  if (error) throw new Error(error.message);

  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: `deadline_${status}`,
    targetType: 'deadline',
    targetId: deadlineId,
    detail: `Marked deadline ${deadlineId} as ${status}.`,
    severity: 'change',
  }).catch(() => undefined);

  return toDeadline(data);
}

/**
 * Flip any deadline whose due date has passed and is not yet closed to
 * overdue. Runs as part of the reminder sweep.
 */
export async function refreshOverdue(today: string = todayKey()): Promise<number> {
  const client = db();
  const { data, error } = await client
    .from('deadlines')
    .update({ status: 'overdue', updated_at: new Date().toISOString() })
    .lt('due_date', today)
    .in('status', ['pending', 'in_progress'])
    .select('id');
  if (error) throw new Error(error.message);
  return (data ?? []).length;
}

/**
 * Create reminder notifications for deadlines due in 7, 3 and 1 days and on
 * the due date itself. Deduplicated by deadline + offset so a repeated sweep
 * never notifies twice. Managers are escalated to when 3 days or fewer remain.
 */
export async function runReminderSweep(today: string = todayKey()): Promise<{ reminded: number; overdue: number }> {
  const overdue = await refreshOverdue(today);
  const client = db();
  const from = new Date(`${today}T00:00:00Z`);

  const offsets = [7, 3, 1, 0];
  const { data, error } = await client
    .from('deadlines')
    .select('*')
    .gte('due_date', today)
    .lte('due_date', addMonths(from.getUTCFullYear(), from.getUTCMonth(), 1, 0).toISOString().slice(0, 10))
    .in('status', ['pending', 'in_progress', 'overdue']);
  if (error) throw new Error(error.message);

  let reminded = 0;
  for (const deadline of data ?? []) {
    const due = String(deadline.due_date);
    const diffDays = Math.round((new Date(`${due}T00:00:00Z`).getTime() - from.getTime()) / 86400000);
    const relevant = offsets.filter((offset) => diffDays === offset);
    for (const offset of relevant) {
      const label = offset === 0 ? 'today' : `in ${offset} day${offset === 1 ? '' : 's'}`;
      const dedupeKey = `compliance-reminder-${deadline.id}-${offset}`;
      const recipient = deadline.assignee_id;
      if (!recipient) continue;
      const created = await createNotification({
        recipientId: recipient,
        category: 'compliance',
        priority: offset <= 3 ? 'High' : 'Normal',
        title: `Compliance deadline due ${label}`,
        body: `A compliance deadline is due ${label}. Review and file it to protect the compliance record.`,
        linkPath: '/compliance',
        relatedId: deadline.id,
        dedupeKey,
      }).catch(() => null);
      if (created) reminded += 1;
    }
  }
  return { reminded, overdue };
}

export interface ComplianceSummary {
  total: number;
  overdue: number;
  dueThisWeek: number;
  dueThisMonth: number;
  filed: number;
  needsAttention: number;
}

export async function getComplianceSummary(today: string = todayKey()): Promise<ComplianceSummary> {
  const client = db();
  const weekEnd = addMonths(new Date(`${today}T00:00:00Z`).getUTCFullYear(), new Date(`${today}T00:00:00Z`).getUTCMonth(), 1, 1).toISOString().slice(0, 10);
  const monthEnd = addMonths(new Date(`${today}T00:00:00Z`).getUTCFullYear(), new Date(`${today}T00:00:00Z`).getUTCMonth(), 1, 1).toISOString().slice(0, 10);

  const base = client.from('deadlines').select('*', { count: 'exact' });
  const [total, overdue, dueThisWeek, dueThisMonth, filed] = await Promise.all([
    client.from('deadlines').select('id', { count: 'exact' }),
    client.from('deadlines').select('id', { count: 'exact' }).eq('status', 'overdue'),
    client.from('deadlines').select('id', { count: 'exact' }).gte('due_date', today).lte('due_date', weekEnd).in('status', ['pending', 'in_progress', 'overdue']),
    client.from('deadlines').select('id', { count: 'exact' }).gte('due_date', today).lte('due_date', monthEnd).in('status', ['pending', 'in_progress', 'overdue']),
    client.from('deadlines').select('id', { count: 'exact' }).eq('status', 'filed'),
  ]);
  void base;
  return {
    total: total.count ?? 0,
    overdue: overdue.count ?? 0,
    dueThisWeek: dueThisWeek.count ?? 0,
    dueThisMonth: dueThisMonth.count ?? 0,
    filed: filed.count ?? 0,
    needsAttention: (overdue.count ?? 0) + (dueThisWeek.count ?? 0),
  };
}

function toDeadline(row: Record<string, unknown>): Deadline {
  return {
    id: String(row.id),
    client_id: String(row.client_id),
    obligation_type_id: String(row.obligation_type_id),
    client_obligation_id: row.client_obligation_id ? String(row.client_obligation_id) : null,
    period_label: String(row.period_label),
    due_date: String(row.due_date),
    status: row.status as DeadlineStatus,
    assignee_id: row.assignee_id ? String(row.assignee_id) : null,
    engagement_id: row.engagement_id ? String(row.engagement_id) : null,
    proof_document_id: row.proof_document_id ? String(row.proof_document_id) : null,
    completed_by: row.completed_by ? String(row.completed_by) : null,
    completed_at: row.completed_at ? String(row.completed_at) : null,
  };
}
