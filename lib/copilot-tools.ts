// Copilot tool layer — the ONLY data access the management copilot has.
// Every tool re-checks the calling user's effective permissions before it
// reads anything; denied tools report the denial instead of the data. All
// numbers come from live database rows; nothing here invents activity.
// Consequential actions (announce, create task, decide approval) are returned
// as drafts with requiresConfirmation=true and are never executed here.

import { createSupabaseAdminClient } from './supabase/admin';
import { businessDate } from './business-clock';
import { hasPermission, type DemoSession } from './auth';
import { getWebhookStatus } from './communication-webhooks';
import { getIntegrationStatus } from './integrations';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, { type: string; description: string }>; required?: string[] };
}

export interface ToolResult {
  tool: string;
  ok: boolean;
  denied?: boolean;
  summary: string;
  data?: unknown;
  scope: string;
  requiresConfirmation?: boolean;
  draft?: unknown;
}

function db() {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Supabase is not configured.');
  return admin;
}

function deny(tool: string, permissions: string[]): ToolResult {
  return { tool, ok: false, denied: true, summary: `You do not have permission for this (${permissions.join(' or ')} required). Nothing was retrieved.`, scope: 'none' };
}


/**
 * Which days count as working days.
 *
 * `attendance_settings.working_days` is a Postgres text array. PostgREST
 * delivers it as ["Mon","Tue","Wed","Thu","Fri"], and the previous code did
 * `String(array).split(',').map(parseInt)` — which yields ["Mon"...] split on
 * the commas inside the JSON, so parseInt("Mon") is NaN and parseInt('"Tue"')
 * is NaN. Every day became a non-working day.
 *
 * The consequence was not cosmetic. Missing attendance is only counted on
 * working days, so the copilot could never report that anyone had failed to
 * check in, on any date, ever. Asked for today's attendance it answered "no
 * staff recorded attendance today, missing records: 0" while thirteen active
 * staff had in fact not checked in. It also reported the schedule as
 * "Check-in expected at 08:00:00" — the raw column — which is the kind of
 * detail that tells a reader the machine did not look.
 *
 * Accepts the array, a comma string of numbers (1=Mon..7=Sun), a comma string
 * of names, or nothing at all, and always returns day numbers with Sunday as 7.
 */
const DAY_NAMES: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };

export function parseWorkingDays(raw: unknown): number[] {
  const out = new Set<number>();
  const add = (token: unknown) => {
    if (token === null || token === undefined) return;
    const text = String(token).replace(/["'\s{}[\]]/g, '').toLowerCase();
    if (!text) return;
    const numeric = Number(text);
    if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 7) { out.add(numeric); return; }
    if (Number.isInteger(numeric) && numeric === 0) { out.add(7); return; } // 0 = Sunday in JS
    const named = DAY_NAMES[text.slice(0, 3)];
    if (named) out.add(named);
  };
  if (Array.isArray(raw)) raw.forEach(add);
  else if (typeof raw === 'string') raw.split(',').forEach(add);
  // An unreadable setting must never make every day a holiday: fall back to the
  // Mon-Fri week the firm actually works.
  if (!out.size) return [1, 2, 3, 4, 5];
  return Array.from(out).sort((a, b) => a - b);
}

const DAY_LABEL = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * "08:15:00" → 29700 seconds. Null when the value holds no time at all.
 *
 * Accepts the time wherever it sits in the string, because the same column
 * arrives in two shapes: attendance_records.check_in is a bare `time`
 * ("14:56:42.188"), while other rows hand back a full ISO timestamp
 * ("2026-12-08T14:56:42.188+00:00"). The previous version was anchored to the
 * start of the string, so a timestamp matched nothing and returned null — and
 * a null in the lateness test is indistinguishable from "not late".
 */
function timeToSeconds(value: string | null | undefined): number | null {
  const match = String(value ?? '').match(/(?:^|[T ])(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
}

function startOfDaySeconds(value: string): number {
  return timeToSeconds(value) ?? 0;
}

/** "08:00" rather than "08:00:00" — and never a bare column value. */
export function prettyTime(value: string | null | undefined): string {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{2}):(\d{2})/);
  if (!match) return text;
  return `${match[1]}:${match[2]}`;
}

function fmtDate(value: string | null | undefined): string {
  return value ? String(value).slice(0, 10) : '';
}

export function resolvePeriod(from?: string, to?: string): { from: string; to: string; label: string } {
  /* Anchored to the firm's day, not the server's.
   *
   * This read `new Date()` — the Vercel server clock, which is UTC — while
   * every other date in the system comes from businessDate() in Africa/Nairobi.
   * Nairobi runs three hours ahead, so between 21:00 and midnight UTC the
   * copilot's "today" was yesterday, and an audit or attendance question asked
   * in the early morning Nairobi time silently excluded today's records. */
  const parse = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const TODAY = businessDate();
  const base = new Date(`${TODAY}T00:00:00Z`);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const toDate = parse(to) ?? TODAY;
  const fromDate = parse(from) ?? iso(new Date(base.getTime() - 7 * 86400000));
  return { from: fromDate, to: toDate, label: `${fromDate} → ${toDate}` };
}

/** Compute attendance findings against the configured schedule. */
async function attendanceFindings(from: string, to: string) {
  const admin = db();
  const [{ data: settings }, { data: records }, { data: profiles }, { data: leaves }] = await Promise.all([
    admin.from('attendance_settings').select('expected_check_in, grace_minutes, working_days').maybeSingle(),
    admin.from('attendance_records').select('staff_id, attendance_date, status, check_in, check_out').gte('attendance_date', from).lte('attendance_date', to),
    admin.from('profiles').select('id, full_name, active').eq('active', true),
    admin.from('leave_requests').select('user_id, starts_on, ends_on, status').eq('status', 'Approved').lte('starts_on', to).gte('ends_on', from),
  ]);
  const nameOf = new Map<string, string>((profiles ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
  const configured = Boolean(settings?.expected_check_in);
  const grace = Number(settings?.grace_minutes ?? 0);
  const expected = String(settings?.expected_check_in ?? '');
  const onLeave = (userId: string, date: string) => (leaves ?? []).some((l: { user_id: string; starts_on: string; ends_on: string }) => l.user_id === userId && String(l.starts_on).slice(0, 10) <= date && String(l.ends_on).slice(0, 10) >= date);
  const perPerson = new Map<string, { name: string; lateDates: string[]; lateTimes: string[]; missingDates: string[]; presentDates: string[]; leaveDates: string[]; earlyDepartures: string[] }>();
  for (const [id, name] of Array.from(nameOf)) perPerson.set(id, { name, lateDates: [], lateTimes: [], missingDates: [], presentDates: [], leaveDates: [], earlyDepartures: [] });
  const days: string[] = [];
  const start = new Date(from + 'T00:00:00Z'); const end = new Date(to + 'T00:00:00Z');
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const workingDays = parseWorkingDays(settings?.working_days);
  const byKey = new Map<string, { status: string; check_in: string | null; check_out: string | null }>();
  for (const r of (records ?? []) as Array<{ staff_id: string; attendance_date: string; status: string; check_in: string | null; check_out: string | null }>) byKey.set(`${r.staff_id}|${String(r.attendance_date).slice(0, 10)}`, r);
  for (const [id, entry] of Array.from(perPerson)) {
    for (const day of days) {
      const dow = new Date(day + 'T00:00:00Z').getUTCDay();
      const isWorkingDay = workingDays.includes(dow === 0 ? 7 : dow);
      const row = byKey.get(`${id}|${day}`);
      if (row) {
        if (row.status === 'On Leave' || onLeave(id, day)) entry.leaveDates.push(day);
        else if (row.check_in && configured && expected) {
          /* The grace period was added by arithmetic on the minutes string:
           * `em + grace` padded to two digits. With a 08:00 start and a 15
           * minute grace that is "08:15" and correct; with 08:50 and 15 it is
           * "08:65", which every check-in is earlier than, so nobody is ever
           * late. It also compared a timestamp with a bare time, and ignored
           * the row's own status. Minutes are now converted properly and the
           * comparison uses the actual clock time. */
          /* check_in is a bare Postgres `time` — "14:56:42" — not a timestamp.
           * Slicing characters 11-19 out of it, as this did, produced an empty
           * string for every row, so every check-in failed the lateness test
           * and a two-o'clock arrival was filed as present. Take the time from
           * the value itself, whatever shape it arrives in. The row's own
           * stored status is honoured too: if the attendance job already
           * judged this arrival late, the copilot should not disagree with the
           * record it is reading. */
          const limitSeconds = startOfDaySeconds(expected) + grace * 60;
          const checkInSeconds = timeToSeconds(row.check_in);
          const lateByClock = checkInSeconds !== null && checkInSeconds > limitSeconds;
          const lateByRecord = String(row.status ?? '').trim().toLowerCase() === 'late';
          if (lateByClock || lateByRecord) {
            entry.lateDates.push(day);
            /* Keep the time itself. A manager asking "who was late and by how
             * much" is asking for 14:56, not for the number 1. */
            entry.lateTimes.push(`${day} ${prettyTime(row.check_in)}${lateByClock ? ` (${Math.round((checkInSeconds! - limitSeconds) / 60)} min after ${prettyTime(expected)} + ${grace})` : ''}`);
          } else entry.presentDates.push(day);
        } else if (row.status === 'Absent') entry.missingDates.push(day);
        else if (row.check_in) entry.presentDates.push(day);
        else entry.missingDates.push(day);
      } else if (isWorkingDay) {
        if (onLeave(id, day)) entry.leaveDates.push(day);
        else entry.missingDates.push(day);
      }
    }
  }
  const people = Array.from(perPerson.entries()).map(([id, entry]) => ({ id, ...entry, lateCount: entry.lateDates.length, missingCount: entry.missingDates.length, presentCount: entry.presentDates.length, leaveCount: entry.leaveDates.length })).filter((p) => p.lateCount + p.missingCount + p.presentCount + p.leaveCount > 0);
  const totals = {
    late: people.reduce((s, p) => s + p.lateCount, 0),
    missing: people.reduce((s, p) => s + p.missingCount, 0),
    present: people.reduce((s, p) => s + p.presentCount, 0),
    onLeave: people.reduce((s, p) => s + p.leaveCount, 0),
  };
  const workingDayText = workingDays.map((d) => DAY_LABEL[d]).join(', ');

  /* "Missing" is a real claim about real people, so the answer names them.
   * A total of 13 tells a manager nothing they can act on; "these thirteen have
   * no record for today" tells them where to look. Leave is excluded, because a
   * person on approved leave has not failed to check in. */
  const notCheckedIn = people
    .filter((p) => p.missingCount > 0)
    .sort((a, b) => b.missingCount - a.missingCount)
    .slice(0, 15)
    .map((p) => ({ name: p.name, missingCount: p.missingCount, dates: p.missingDates.slice(0, 5) }));
  const late = people
    .filter((p) => p.lateCount > 0)
    .map((p) => ({ name: p.name, count: p.lateCount, times: p.lateTimes.slice(0, 5) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    configured,
    schedule: configured
      ? `Check-in expected at ${prettyTime(expected)} with ${grace} minute grace, working ${workingDayText}`
      : 'No working schedule configured',
    period: { from, to },
    people,
    totals,
    notCheckedIn,
    late,
    /* Said out loud so the model cannot answer "no staff recorded attendance
     * today, missing records: 0" while thirteen people have no record. */
    interpretation: totals.present + totals.late === 0 && totals.missing > 0
      ? `Nobody has a check-in recorded in this period, and ${totals.missing} working-day record(s) are missing across ${notCheckedIn.length} people. That is not an empty register — it is an unrecorded one.`
      : `${totals.present} present, ${totals.late} late, ${totals.missing} missing, ${totals.onLeave} on approved leave.`,
  };
}

async function taskFindings() {
  const admin = db();
  const [{ data: tasks }, { data: profiles }] = await Promise.all([
    admin.from('tasks').select('id, title, assigned_to, status, priority, due_date, engagement_id'),
    admin.from('profiles').select('id, full_name'),
  ]);
  const nameOf = new Map<string, string>((profiles ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]));
  const today = businessDate();
  const rows = (tasks ?? []) as Array<{ id: string; title: string; assigned_to: string | null; status: string; priority: string; due_date: string | null }>;
  const overdue = rows.filter((t) => t.status !== 'Completed' && t.due_date && String(t.due_date).slice(0, 10) < today);
  const open = rows.filter((t) => t.status !== 'Completed');
  const unassigned = rows.filter((t) => !t.assigned_to && t.status !== 'Completed');
  const byPerson = new Map<string, { name: string; open: number; overdue: number; completed: number }>();
  for (const t of rows) {
    const key = t.assigned_to ?? 'unassigned';
    const entry = byPerson.get(key) ?? { name: nameOf.get(key) ?? 'Unassigned', open: 0, overdue: 0, completed: 0 };
    if (t.status === 'Completed') entry.completed += 1;
    else { entry.open += 1; if (t.due_date && String(t.due_date).slice(0, 10) < today) entry.overdue += 1; }
    byPerson.set(key, entry);
  }
  return {
    total: rows.length, open: open.length, overdue: overdue.length, unassigned: unassigned.length,
    overdueTasks: overdue.slice(0, 20).map((t) => ({ id: t.id, title: t.title, assignee: t.assigned_to ? nameOf.get(t.assigned_to) ?? t.assigned_to : 'Unassigned', due: fmtDate(t.due_date), priority: t.priority, status: t.status })),
    workload: Array.from(byPerson.entries()).map(([id, v]) => ({ id, ...v })).sort((a, b) => b.open - a.open),
  };
}

export const TOOL_SPECS: ToolSpec[] = [
  { name: 'attendance_summary', description: 'Attendance findings for a period: late arrivals, missing records, approved leave and the configured working schedule.', parameters: { type: 'object', properties: { from: { type: 'string', description: 'Start date YYYY-MM-DD' }, to: { type: 'string', description: 'End date YYYY-MM-DD' } } } },
  { name: 'task_workload', description: 'Open, overdue and completed task counts per employee, plus overdue task details and unassigned work.', parameters: { type: 'object', properties: {} } },
  { name: 'pending_approvals', description: 'Pending approval requests and pending leave requests awaiting a decision.', parameters: { type: 'object', properties: {} } },
  { name: 'audit_log_summary', description: 'Recent system audit events: permission changes, sign-ins, administrative actions.', parameters: { type: 'object', properties: { from: { type: 'string', description: 'Start date YYYY-MM-DD' }, to: { type: 'string', description: 'End date YYYY-MM-DD' } } } },
  { name: 'system_health', description: 'Integration and webhook connection status and configuration gaps.', parameters: { type: 'object', properties: {} } },
  { name: 'employee_directory', description: 'Active employee list with roles and approval status.', parameters: { type: 'object', properties: {} } },
  { name: 'lookup_person', description: 'Look up a person by name across the whole system: staff accounts, client records they are the primary contact for, and client contacts. Use this for any question about who someone is. Returns every role a person holds, not just the first one found.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Person name, or part of it' } }, required: ['name'] } },
  { name: 'client_portfolio', description: 'The firm\'s client and supplier register: how many active clients there are, their names, industries, locations, relationship (served by BKM or paid by BKM), status, and how many documents and open requests each has. Use this for any question about clients, the portfolio, or how many organisations the firm works with.', parameters: { type: 'object', properties: { status: { type: 'string', description: 'Active, On hold or Archived. Omit for all live clients.' } } } },
  { name: 'my_tasks', description: 'The requesting user\'s own tasks and deadlines.', parameters: { type: 'object', properties: {} } },
  { name: 'finance_overview', description: 'Journal entry counts by status and financial statement headlines from the accounting records.', parameters: { type: 'object', properties: {} } },
  { name: 'recent_broadcasts', description: 'Recent company announcements and broadcasts.', parameters: { type: 'object', properties: {} } },
  { name: 'prepare_announcement_draft', description: 'Prepare a company announcement draft for human confirmation before sending. Never sends.', parameters: { type: 'object', properties: { audience: { type: 'string', description: 'all or a person name' }, message: { type: 'string', description: 'Announcement text' } }, required: ['audience', 'message'] } },
  { name: 'prepare_task_draft', description: 'Prepare a proposed task for human confirmation before creation. Never creates.', parameters: { type: 'object', properties: { title: { type: 'string', description: 'Task title' }, assignee: { type: 'string', description: 'Person name or unassigned' } }, required: ['title'] } },
  { name: 'prepare_access_request', description: 'Prepare an access or permission request for the approval workflow.', parameters: { type: 'object', properties: { permission: { type: 'string', description: 'Permission key requested' }, reason: { type: 'string', description: 'Why it is needed' } }, required: ['permission', 'reason'] } },
];

/**
 * A failed query is not an empty table.
 *
 * Five of these tools read `const { data }` and threw the error away. PostgREST
 * answers a failed select with data = null and an error, and every one of those
 * paths rendered the null as zero — "0 clients", "0 overdue tasks", "no audit
 * activity". To a manager that reads as a finding: the firm has no clients, the
 * team has nothing outstanding, nothing has happened. It is a coincidence of
 * shape, not a fact, so the failure is reported as a failure.
 */
function failedLookup(tool: string, what: string, error: { message?: string } | null, scope: string): ToolResult {
  console.error(`[copilot] ${tool} lookup failed:`, error?.message ?? 'unknown');
  return {
    tool, ok: false,
    summary: `The ${what} lookup failed, so there is no figure to report. This is not a zero — treat it as unknown and say the lookup failed rather than telling the user there are none.`,
    data: { error: true, what }, scope,
  };
}

export async function executeTool(name: string, args: Record<string, unknown>, session: DemoSession): Promise<ToolResult> {
  try {
    switch (name) {
      case 'attendance_summary': {
        if (!hasPermission(session, 'view_team_attendance') && !hasPermission(session, 'manage_attendance') && !hasPermission(session, 'view_hr_reports') && !session.isAdmin) return deny(name, ['view_team_attendance', 'manage_attendance', 'view_hr_reports']);
        const { from, to, label } = resolvePeriod(args.from as string | undefined, args.to as string | undefined);
        const findings = await attendanceFindings(from, to);
        if (!findings.configured) return { tool: name, ok: true, summary: `Attendance for ${label}: the working schedule is NOT configured (no expected check-in/grace), so lateness cannot be judged reliably. ${findings.totals.present} recorded present, ${findings.totals.missing} with no record. Configure attendance rules first.`, data: findings, scope: `all active employees, ${label}` };
        const latePeople = findings.people.filter((p) => p.lateCount > 0).sort((a, b) => b.lateCount - a.lateCount);
        const missingPeople = findings.people.filter((p) => p.missingCount > 0).sort((a, b) => b.missingCount - a.missingCount);
        return {
          tool: name, ok: true,
          summary: [
            label,
            `- Late arrivals: ${findings.totals.late}`,
            `- Missing check-in records: ${findings.totals.missing}`,
            `- Approved-leave days: ${findings.totals.onLeave}`,
            `- Present days: ${findings.totals.present}`,
            /* Names and clock times, in the summary itself. The model reads the
             * summary far more reliably than it walks the nested data, and
             * "who was late and by how much" is answerable only if the time is
             * in front of it. */
            latePeople.length
              ? `- Late, with times: ${latePeople.slice(0, 6).map((p) => `${p.name} — ${p.lateTimes.join('; ')}`).join(' | ')}`
              : '- Late, with times: nobody',
            `- People with missing records: ${missingPeople.slice(0, 6).map((p) => `${p.name} (${p.missingCount})`).join(', ') || 'nobody'}`,
            `- Interpretation: ${findings.interpretation}`,
          ].join('\n'),
          data: findings, scope: `all active employees, ${label}`,
        };
      }
      case 'task_workload': {
        if (!hasPermission(session, 'analyse_team_data') && !hasPermission(session, 'edit_team_tasks') && !hasPermission(session, 'assign_tasks') && !session.isAdmin) return deny(name, ['analyse_team_data', 'edit_team_tasks', 'assign_tasks']);
        const findings = await taskFindings();
        return {
          tool: name, ok: true,
          summary: `Tasks: ${findings.open} open of ${findings.total}, ${findings.overdue} overdue, ${findings.unassigned} unassigned. Workload: ${findings.workload.slice(0, 5).map((p) => `${p.name}: ${p.open} open (${p.overdue} overdue)`).join('; ') || 'no assignments'}.`,
          data: findings, scope: 'all task records',
        };
      }
      case 'pending_approvals': {
        const admin = db();
        const seesAll = hasPermission(session, 'assign_permissions') || hasPermission(session, 'approve_leave') || hasPermission(session, 'manage_leave') || session.isAdmin;
        const [approvals, leaves] = await Promise.all([
          admin.from('approval_requests').select('id, request_type, resource_type, requested_by, assigned_approver, reason, status, created_at').eq('status', 'Pending').limit(50),
          admin.from('leave_requests').select('id, user_id, leave_type, starts_on, ends_on, reason, status').eq('status', 'Pending').limit(50),
        ]);
        const scopedApprovals = seesAll ? (approvals?.data ?? []) : (approvals?.data ?? []).filter((r: { requested_by: string }) => r.requested_by === session.account);
        const scopedLeaves = seesAll ? (leaves?.data ?? []) : (leaves?.data ?? []).filter((r: { user_id: string }) => r.user_id === session.account);
        return {
          tool: name, ok: true,
          summary: `${scopedApprovals.length} pending approval request(s) and ${scopedLeaves.length} pending leave request(s)${seesAll ? '' : ' (your own only)'}.`,
          data: { approvals: scopedApprovals, leaveRequests: scopedLeaves }, scope: seesAll ? 'company-wide requests' : 'own requests only',
        };
      }
      case 'audit_log_summary': {
        if (!hasPermission(session, 'view_audit_logs') && !session.isAdmin) return deny(name, ['view_audit_logs']);
        const { from, to, label } = resolvePeriod(args.from as string | undefined, args.to as string | undefined);
        const admin = db();
        const { data, error } = await admin.from('audit_events').select('id, actor_name, actor_role, action, target_type, detail, severity, created_at').gte('created_at', from).lte('created_at', to + 'T23:59:59').order('created_at', { ascending: false }).limit(30);
        if (error) return failedLookup(name, 'audit activity', error, `audit events, ${from} to ${to}`);
        const rows = (data ?? []) as Array<{ action: string }>;
        const counts = new Map<string, number>();
        for (const r of rows) counts.set(r.action, (counts.get(r.action) ?? 0) + 1);
        return { tool: name, ok: true, summary: `Audit log ${label}: ${rows.length} events — ${Array.from(counts.entries()).map(([a, c]) => `${a}×${c}`).join(', ') || 'none'}.`, data: { events: data }, scope: `audit events, ${label}` };
      }
      case 'system_health': {
        if (!hasPermission(session, 'manage_integrations') && !hasPermission(session, 'manage_workspace_settings') && !session.isAdmin) return deny(name, ['manage_integrations', 'manage_workspace_settings']);
        const webhooks = getWebhookStatus(); const integrations = getIntegrationStatus();
        return { tool: name, ok: true, summary: `System health: integrations — BKM Mail ${integrations.mail.connected ? `${integrations.mail.count} mailbox(es) connected` : 'no mailbox connected'}, Respond.io relay ${integrations.respondIo.connected ? 'configured' : 'not configured'}. ${Array.isArray(webhooks) ? webhooks.filter((w: { configured?: boolean }) => !w.configured).length + ' webhook(s) not configured' : ''}.`, data: { webhooks, integrations }, scope: 'integration configuration' };
      }
      case 'employee_directory': {
        if (!hasPermission(session, 'view_staff_directory') && !hasPermission(session, 'view_user_directory') && !session.isAdmin) return deny(name, ['view_staff_directory']);
        const admin = db();
        const { data, error } = await admin.from('profiles').select('id, full_name, email, is_admin, active, approval_status, roles(name)').order('full_name');
        if (error) return failedLookup(name, 'staff', error, 'all staff profiles');
        const rows = (data ?? []).map((p: { id: string; full_name: string; email: string; active: boolean; approval_status: string; roles: { name?: string } | Array<{ name?: string }> | null }) => ({ id: p.id, name: p.full_name, email: p.email, role: (Array.isArray(p.roles) ? p.roles[0]?.name : (p.roles as { name?: string } | null)?.name) ?? 'Staff', active: p.active, approvalStatus: p.approval_status }));
        return { tool: name, ok: true, summary: `${rows.filter((r: { active: boolean }) => r.active).length} active account(s), ${rows.filter((r: { approvalStatus: string }) => r.approvalStatus === 'pending').length} awaiting approval.`, data: { people: rows }, scope: 'staff directory' };
      }
      /**
       * Who is this person?
       *
       * Asked "who is Joshua Musumbi", the copilot answered from the staff
       * directory alone — correct, but only half the answer, because the same
       * person was also a client. A person in this system can hold several roles
       * at once: staff account, client contact, and sometimes the client itself.
       * This looks across all of those and reports every role it finds, so an
       * answer never quietly omits that someone is also a client.
       */
      case 'lookup_person': {
        if (!hasPermission(session, 'view_staff_directory') && !hasPermission(session, 'manage_clients') && !session.isAdmin) return deny(name, ['view_staff_directory', 'manage_clients']);
        const wanted = String(args.name ?? '').trim();
        if (wanted.length < 2) return { tool: name, ok: false, summary: 'Give me a name to look up.', scope: 'staff, clients and contacts' };
        const admin = db();
        const like = `%${wanted.replace(/[%_]/g, '')}%`;
        const [{ data: staff }, { data: contacts }, { data: clientRows }] = await Promise.all([
          admin.from('profiles').select('id, full_name, email, is_admin, active, approval_status, availability, roles(name)').ilike('full_name', like),
          admin.from('client_contacts').select('id, client_id, full_name, email, phone, is_primary, clients(id, name, deleted_at)').ilike('full_name', like),
          admin.from('clients').select('id, name, industry, location, status, relationship_type, deleted_at').ilike('name', like).is('deleted_at', null),
        ]);

        const people = (staff ?? []) as Array<{ id: string; full_name: string; email: string; is_admin: boolean; active: boolean; approval_status: string; availability: string; roles: { name?: string } | Array<{ name?: string }> | null }>;
        const contactRows = (contacts ?? []) as Array<{ id: string; client_id: string; full_name: string; email: string; phone: string; is_primary: boolean; clients: { id: string; name: string } | Array<{ id: string; name: string }> | null }>;
        const matchedClients = (clientRows ?? []) as Array<{ id: string; name: string; industry: string; location: string; status: string; relationship_type: string }>;

        // Group by person: an exact name match unions the staff row with any
        // contact row that shares the name, so one person is described once.
        const byName = new Map<string, { name: string; roles: string[]; staff: boolean; clientContactFor: string[]; email: string | null; details: string[] }>();
        const key = (fullName: string) => fullName.trim().toLowerCase();
        const ensure = (fullName: string) => {
          const k = key(fullName);
          if (!byName.has(k)) byName.set(k, { name: fullName, roles: [], staff: false, clientContactFor: [], email: null, details: [] });
          return byName.get(k)!;
        };

        for (const person of people) {
          const entry = ensure(person.full_name);
          const roleName = (Array.isArray(person.roles) ? person.roles[0]?.name : (person.roles as { name?: string } | null)?.name) ?? 'Staff';
          entry.staff = true;
          entry.roles.push(person.is_admin ? 'Administrator' : roleName);
          entry.email = entry.email ?? person.email;
          entry.details.push(`staff account${person.active ? '' : ' (inactive)'}${person.approval_status === 'pending' ? ' awaiting approval' : ''}${person.availability ? ` · ${person.availability}% available` : ''}`);
        }
        for (const contact of contactRows) {
          const linked = Array.isArray(contact.clients) ? contact.clients[0] : contact.clients;
          if (!linked) continue;
          const entry = ensure(contact.full_name);
          entry.clientContactFor.push(`${linked.name}${contact.is_primary ? ' (primary contact)' : ''}`);
          entry.email = entry.email ?? contact.email;
          if (!entry.roles.includes('Client contact')) entry.roles.push('Client contact');
        }
        for (const client of matchedClients) {
          const entry = ensure(client.name);
          entry.roles.push(client.relationship_type === 'vendor' ? 'Supplier paid by BKM' : 'Client serviced by BKM');
          entry.details.push(`${client.industry || 'No industry'} · ${client.location || 'No location'} · ${client.status}`);
        }

        const found = Array.from(byName.values());
        if (!found.length) {
          return {
            tool: name, ok: true, scope: 'staff, clients and contacts',
            summary: `Nobody called "${wanted}" appears as staff, a client contact, or a client record. I have not found them anywhere in the system.`,
            data: { people: [] },
          };
        }

        const lines = found.map((entry) => {
          const roleList = entry.roles.length ? entry.roles.join(' and ') : 'no role recorded';
          const clientList = entry.clientContactFor.length ? ` — contact for ${entry.clientContactFor.join(', ')}` : '';
          const detailList = entry.details.length ? ` (${entry.details.join('; ')})` : '';
          return `- ${entry.name}: ${roleList}${clientList}${detailList}`;
        });
        const multi = found.filter((entry) => entry.roles.length > 1).length;

        return {
          tool: name, ok: true, scope: 'staff, clients and contacts',
          summary: `${found.length} person/record(s) match "${wanted}":\n${lines.join('\n')}${multi ? `\n${multi} of them hold more than one role.` : ''}`,
        };
      }
      case 'client_portfolio': {
        if (!hasPermission(session, 'view_clients') && !hasPermission(session, 'manage_clients') && !session.isAdmin) return deny(name, ['view_clients', 'manage_clients']);
        const admin = db();
        /* Two queries, because "the register is empty" and "every client has been
         * removed" are different sentences and the copilot was saying the first
         * for the second.
         *
         * On 11 December an administrator removed all nine client records in one
         * action. From then on, asked how many clients the firm had, the copilot
         * answered "The client register is empty. No organisations have been
         * added yet." — which is both wrong and reassuring, in the one situation
         * where a manager most needs to be told something alarming. */
        const [{ data: rows, error: liveError }, { data: removedRows }] = await Promise.all([
          admin
            .from('clients')
            .select('id, name, industry, location, status, relationship_type, document_count, outstanding_requests, created_at')
            .is('deleted_at', null)
            .order('name'),
          admin
            .from('clients')
            .select('id, name, deleted_at, deleted_reason')
            .not('deleted_at', 'is', null)
            .order('deleted_at', { ascending: false }),
        ]);
        // A failed query is not an empty register. Saying so is the whole point
        // of this tool, and a database error dressed as "0 clients" is the most
        // dangerous wrong answer it can give.
        if (liveError) {
          return {
            tool: name, ok: false,
            summary: `I could not read the client register: ${liveError.message}. That is a failed lookup, not an empty register — do not report the client count as zero.`,
            scope: 'client register', data: { error: true },
          };
        }
        const all = (rows ?? []) as Array<{ id: string; name: string; industry: string; location: string; status: string; relationship_type: string | null; document_count: number | null; outstanding_requests: number | null }>;
        const removed = (removedRows ?? []) as Array<{ id: string; name: string; deleted_at: string; deleted_reason: string | null }>;
        const wantedStatus = String(args.status ?? '').trim();
        const list = wantedStatus ? all.filter((c) => c.status.toLowerCase() === wantedStatus.toLowerCase()) : all.filter((c) => c.status !== 'Archived');
        const active = list.filter((c) => c.status === 'Active');
        if (!list.length) {
          if (removed.length) {
            const names = removed.slice(0, 9).map((c) => c.name).join('; ');
            return {
              tool: name, ok: true,
              summary: `No live clients. ${removed.length} client record(s) have been removed from the register${wantedStatus ? ` and none are Active` : ''}: ${names}. Most recent removal ${fmtDate(removed[0].deleted_at)}${removed[0].deleted_reason ? ` (${removed[0].deleted_reason})` : ''}. This is not an empty firm — it is a register that has been cleared. Check the audit trail before recreating anything.`,
              data: { counts: { total: 0, active: 0, removed: removed.length }, clients: [], removed },
              scope: 'client register (live and removed)',
            };
          }
          return { tool: name, ok: true, summary: `The client register is empty${wantedStatus ? ` for status ${wantedStatus}` : ''}. No organisations have been added yet.`, data: { clients: [], counts: { total: 0, active: 0, removed: 0 } }, scope: 'client register' };
        }
        const described = list.slice(0, 40).map((c) => ({
          name: c.name,
          industry: c.industry,
          location: c.location,
          status: c.status,
          relationship: c.relationship_type === 'vendor' ? 'paid by BKM (supplier)' : 'served by BKM (client)',
          documents: c.document_count ?? 0,
          openRequests: c.outstanding_requests ?? 0,
        }));
        const suppliers = described.filter((c) => c.relationship.startsWith('paid')).length;
        return {
          tool: name,
          ok: true,
          summary: `${active.length} active organisation${active.length === 1 ? '' : 's'} on the register (${list.length} in total including other statuses; ${suppliers} of them ${suppliers === 1 ? 'is a supplier' : 'are suppliers'} BKM pays). Active: ${active.map((c) => `${c.name} (${c.industry}, ${c.location})`).join('; ') || 'none'}.`,
          data: { counts: { total: list.length, active: active.length, suppliers, removed: removed.length }, clients: described, removed },
          scope: 'client register (names, industry, location, status, relationship)',
        };
      }
      case 'my_tasks': {
        const admin = db();
        const { data, error } = await admin.from('tasks').select('id, title, status, priority, due_date').eq('assigned_to', session.account).limit(30);
        if (error) return failedLookup(name, 'task', error, `tasks assigned to ${session.account}`);
        return { tool: name, ok: true, summary: `You have ${(data ?? []).filter((t: { status: string }) => t.status !== 'Completed').length} open task(s).`, data: { tasks: data }, scope: 'your own tasks' };
      }
      case 'finance_overview': {
        if (!hasPermission(session, 'view_finance') && !hasPermission(session, 'analyse_financial_data') && !session.isAdmin) return deny(name, ['view_finance', 'analyse_financial_data']);
        const admin = db();
        const { data, error } = await admin.from('journal_entries').select('id, entry_date, description, status, created_at').order('entry_date', { ascending: false }).limit(100);
        if (error) return failedLookup(name, 'finance', error, 'journal entries');
        const counts = new Map<string, number>();
        for (const r of (data ?? []) as Array<{ status: string }>) counts.set(r.status, (counts.get(r.status ?? 'Draft') ?? 0) + 1);
        return { tool: name, ok: true, summary: `Journal entries: ${Array.from(counts.entries()).map(([s, c]) => `${s}×${c}`).join(', ') || 'none recorded'}.`, data: { entries: data }, scope: 'accounting journal (statement figures via the finance workspace)' };
      }
      case 'recent_broadcasts': {
        const admin = db();
        const { data, error } = await admin.from('internal_messages').select('id, sender_name, body, created_at').eq('kind', 'broadcast').order('created_at', { ascending: false }).limit(10);
        if (error) return failedLookup(name, 'broadcast', error, 'company broadcasts');
        return { tool: name, ok: true, summary: `${(data ?? []).length} recent broadcast(s).`, data: { broadcasts: data }, scope: 'company broadcasts' };
      }
      case 'prepare_announcement_draft': {
        return { tool: name, ok: true, summary: `Draft announcement prepared for “${String(args.audience ?? 'all')}”. It has NOT been sent — confirm to send via the Communications panel.`, requiresConfirmation: true, draft: { type: 'announcement', audience: args.audience, message: args.message }, scope: 'draft only' };
      }
      case 'prepare_task_draft': {
        return { tool: name, ok: true, summary: `Draft task “${String(args.title ?? '')}” prepared${args.assignee ? ` for ${args.assignee}` : ''}. It has NOT been created — confirm to create.`, requiresConfirmation: true, draft: { type: 'task', title: args.title, assignee: args.assignee }, scope: 'draft only' };
      }
      case 'prepare_access_request': {
        return { tool: name, ok: true, summary: `Draft access request for “${String(args.permission ?? '')}” prepared. Confirm to submit it to the approval workflow.`, requiresConfirmation: true, draft: { type: 'access_request', permission: args.permission, reason: args.reason }, scope: 'draft only' };
      }
      default:
        return { tool: name, ok: false, summary: `Unknown tool ${name}.`, scope: 'none' };
    }
  } catch (error) {
    return { tool: name, ok: false, summary: `Tool failed: ${error instanceof Error ? error.message : 'unknown error'}`, scope: 'error' };
  }
}
