import { createSupabaseAdminClient } from './supabase/admin';
import { PermissionError } from './permissions';
import { computeAccountingSnapshot, validateJournalEntry, type ChartAccount } from './accounting';
import { enrichSnapshot, getMetrics } from './repository-metrics';
import { searchWorkspaceForAssistant, formatWorkspaceAssistantAnswer, type AssistantData, type AssistantSearchResult } from './assistant-search';

import { attendanceStatusFor, businessDate, businessTime, durationMinutesBetween, minutesFromClock } from './business-clock';
import { attendanceSettings as defaultAttendanceSettings } from './attendance-data';
import type { DemoSnapshot, InternalMessage, Quotation, ReportRecord, TaskAttachment, TaskAttachmentFile, TaskPriority, TaskStatus } from './types';
import type { AccountingSnapshot, AttendanceRecord, DocumentExtraction, JournalEntry, JournalStatus } from './extended-types';
import type { AuditEvent } from './access-control';

/**
 * Production repository: every data-access capability served from the
 * Supabase database. Route code talks to this through `lib/data-access.ts`,
 * All reads map rows to the same view-model shapes the workspace renders.
 */

function db() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for the production repository.');
  return client;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(value: string | null | undefined, fallback = ''): string {
  if (!value) return fallback;
  const date = new Date(value.length <= 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return fallback;
  return `${String(date.getUTCDate()).padStart(2, '0')} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
function toIsoDate(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value.replace(/(\d+)(st|nd|rd|th)/, '$1'));
  if (Number.isNaN(parsed.getTime())) return fallback;
  return parsed.toISOString().slice(0, 10);
}
function relative(value: string | null | undefined): string {
  if (!value) return 'Just now';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return 'Just now';
  const minutes = Math.round((Date.now() - then) / 60000);
  if (minutes < 2) return 'Just now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
function clock(value: string | null | undefined): string | null {
  return value ? value.slice(0, 5) : null;
}

interface ProfileRow { id: string; full_name: string; email: string; initials: string; is_admin: boolean; active: boolean; color: string; availability: number; roles: { name: string } | null }
type Row = Record<string, unknown>;
interface SnapshotRows {
  profiles: ProfileRow[]; clients: Row[]; contacts: Row[]; engagements: Row[]; members: Row[];
  tasks: Row[]; documents: Row[]; quotations: Row[]; items: Row[]; reports: Row[]; activities: Row[];
  charges: Row[]; payments: Row[]; receipts: Row[];
}

let cachedRows: SnapshotRows | null = null;
let cachedAt = 0;
// Short cache: a stale read here means a user can save a change and still be
// shown the previous value. Writes invalidate it explicitly below.
const CACHE_MS = 1500;

/**
 * Read a table that may not exist yet.
 *
 * Migrations are applied by hand on this project, so application code can
 * briefly run ahead of the schema. A missing table must not take the whole
 * workspace down with it: the register still loads, and only the new billing
 * panel is empty.
 */
async function optionalRows(client: ReturnType<typeof db>, table: string): Promise<{ data: Row[] | null; error: null }> {
  const { data, error } = await client.from(table).select('*');
  if (error) {
    const missing = error.code === '42P01' || /does not exist/i.test(error.message);
    if (!missing) console.error(`Optional read failed for ${table}:`, error.message);
    return { data: [], error: null };
  }
  return { data: (data ?? []) as Row[], error: null };
}

async function fetchSnapshotRows(): Promise<SnapshotRows> {
  const client = db();
  const [profiles, clients, contacts, engagements, members, tasks, documents, quotations, items, reports, activities, charges, payments, receipts] = await Promise.all([
    client.from('profiles').select('id, full_name, email, initials, is_admin, active, color, availability, roles(name)').eq('active', true).order('created_at', { ascending: true }),
    // Soft-deleted records (removed by a person or by the agent) stay in the
    // table so they can be restored, but they must not appear in the register.
    client.from('clients').select('*').is('deleted_at', null).order('created_at', { ascending: true }),
    client.from('client_contacts').select('*'),
    client.from('engagements').select('*').order('created_at', { ascending: true }),
    client.from('engagement_members').select('*'),
    client.from('tasks').select('*').order('created_at', { ascending: true }),
    client.from('documents').select('*').order('uploaded_at', { ascending: true }),
    client.from('quotations').select('*').order('created_at', { ascending: true }),
    client.from('quotation_items').select('*'),
    client.from('reports').select('*').order('created_at', { ascending: true }),
    client.from('activity_logs').select('*').order('created_at', { ascending: false }),
    // Billing tables were added in migration 016. Read them through a helper so
    // a deployment that has not run the migration yet serves the register
    // instead of failing the whole snapshot.
    optionalRows(client, 'client_service_charges'),
    optionalRows(client, 'client_payments'),
    optionalRows(client, 'client_receipts'),
  ]);
  for (const result of [profiles, clients, contacts, engagements, members, tasks, documents, quotations, items, reports, activities, charges, payments, receipts]) {
    if (result.error) throw new Error(`Production repository read failed: ${result.error.message}`);
  }
  return {
    profiles: (profiles.data ?? []) as unknown as ProfileRow[],
    clients: clients.data ?? [], contacts: contacts.data ?? [], engagements: engagements.data ?? [], members: members.data ?? [],
    tasks: tasks.data ?? [], documents: documents.data ?? [], quotations: quotations.data ?? [], items: items.data ?? [],
    reports: reports.data ?? [], activities: activities.data ?? [],
    charges: charges.data ?? [], payments: payments.data ?? [], receipts: receipts.data ?? [],
  };
}

async function ensureRows(): Promise<SnapshotRows> {
  if (!cachedRows || Date.now() - cachedAt > CACHE_MS) {
    cachedRows = await fetchSnapshotRows();
    cachedAt = Date.now();
  }
  return cachedRows;
}

async function refreshRows(): Promise<SnapshotRows> {
  // Drop the cache first: otherwise a concurrent request can restore the
  // pre-write snapshot between the update and this fetch, and the caller then
  // returns stale data while the database already holds the new values.
  cachedRows = null;
  cachedAt = 0;
  const rows = await fetchSnapshotRows();
  cachedRows = rows;
  cachedAt = Date.now();
  return rows;
}

function assembleSnapshot(rows: SnapshotRows): DemoSnapshot {
  const engagementClient = new Map<string, string>();
  const engagementTeam = new Map<string, string[]>();
  for (const engagement of rows.engagements) {
    engagementClient.set(String(engagement.id), String(engagement.client_id));
    engagementTeam.set(String(engagement.id), rows.members.filter((member) => member.engagement_id === engagement.id).map((member) => String(member.profile_id)));
  }
  const staff: DemoSnapshot['staff'] = rows.profiles.map((profile) => ({
    id: profile.id,
    name: profile.full_name,
    initials: profile.initials,
    role: Array.isArray(profile.roles) ? profile.roles[0]?.name ?? 'Staff' : (profile.roles as { name?: string } | null)?.name ?? 'Staff',
    email: profile.email,
    activeEngagements: 0, assignedTasks: 0, completedTasks: 0, overdueTasks: 0,
    availability: profile.availability ?? 100,
    color: profile.color ?? '#4e6982',
  }));
  const clients: DemoSnapshot['clients'] = rows.clients.map((client) => {
    const primary = rows.contacts.find((contact) => contact.client_id === client.id && contact.is_primary) ?? rows.contacts.find((contact) => contact.client_id === client.id);
    return {
      id: String(client.id),
      name: String(client.name),
      industry: String(client.industry),
      status: client.status as DemoSnapshot['clients'][number]['status'],
      location: String(client.location),
      contactName: primary ? String(primary.full_name) : '',
      contactEmail: primary ? String(primary.email) : '',
      contactPhone: primary ? String(primary.phone ?? '') : '',
      services: Array.isArray(client.services) ? (client.services as string[]) : ['Audit & Assurance'],
      primaryManagerId: client.primary_manager_id ? String(client.primary_manager_id) : '',
      engagementIds: rows.engagements.filter((engagement) => engagement.client_id === client.id).map((engagement) => String(engagement.id)),
      documentCount: Number(client.document_count ?? 0),
      outstandingRequests: Number(client.outstanding_requests ?? 0),
      lastActivity: String(client.last_activity ?? 'Just now'),
      description: String(client.description ?? ''),
      relationship: client.relationship_type === 'vendor' ? 'vendor' : 'serviced',
      logoUrl: String(client.logo_url ?? ''),
      serviceCharges: rows.charges
        .filter((charge) => charge.client_id === client.id)
        .map((charge) => ({
          id: String(charge.id),
          clientId: String(charge.client_id),
          serviceName: String(charge.service_name ?? ''),
          description: String(charge.description ?? ''),
          direction: charge.direction === 'receivable' ? 'receivable' : 'payable',
          amount: Number(charge.amount ?? 0),
          currency: String(charge.currency ?? 'KES'),
          billingFrequency: (charge.billing_frequency ?? 'monthly') as DemoSnapshot['clients'][number]['serviceCharges'][number]['billingFrequency'],
          status: (charge.status ?? 'Active') as 'Active' | 'Paused' | 'Ended',
          effectiveFrom: String(charge.effective_from ?? ''),
        })),
      payments: rows.payments
        .filter((payment) => payment.client_id === client.id)
        .map((payment) => ({
          id: String(payment.id),
          clientId: String(payment.client_id),
          chargeId: payment.charge_id ? String(payment.charge_id) : null,
          amount: Number(payment.amount ?? 0),
          currency: String(payment.currency ?? 'KES'),
          paidOn: String(payment.paid_on ?? ''),
          method: String(payment.method ?? ''),
          reference: String(payment.reference ?? ''),
          notes: String(payment.notes ?? ''),
        })),
      receipts: rows.receipts
        .filter((receipt) => receipt.client_id === client.id)
        .map((receipt) => ({
          id: String(receipt.id),
          receiptNumber: String(receipt.receipt_number ?? ''),
          paymentId: String(receipt.payment_id),
          clientId: String(receipt.client_id),
          amount: Number(receipt.amount ?? 0),
          currency: String(receipt.currency ?? 'KES'),
          issuedOn: String(receipt.issued_on ?? ''),
          issuedByName: String(receipt.issued_by_name ?? ''),
          notes: String(receipt.notes ?? ''),
        })),
    };
  });
  const engagements: DemoSnapshot['engagements'] = rows.engagements.map((engagement) => ({
    id: String(engagement.id),
    clientId: String(engagement.client_id),
    name: String(engagement.name),
    type: String(engagement.service_type),
    period: String(engagement.period_label),
    status: engagement.status as DemoSnapshot['engagements'][number]['status'],
    managerId: String(engagement.manager_id),
    teamIds: engagementTeam.get(String(engagement.id)) ?? [],
    deadline: fmtDate(String(engagement.deadline), String(engagement.deadline)),
    progress: Number(engagement.progress ?? 0),
    taskIds: [],
    documentCount: Number(engagement.document_count ?? 0),
    outstandingDocuments: Number(engagement.outstanding_documents ?? 0),
    reviewNote: String(engagement.review_note ?? ''),
  }));
  const tasks: DemoSnapshot['tasks'] = rows.tasks.map((task) => ({
    id: String(task.id),
    title: String(task.title),
    description: String(task.description ?? ''),
    clientId: engagementClient.get(String(task.engagement_id)) ?? '',
    engagementId: String(task.engagement_id),
    assignedTo: task.assigned_to ? String(task.assigned_to) : 'unassigned',
    priority: task.priority as TaskPriority,
    dueDate: fmtDate(String(task.due_date), String(task.due_date)),
    status: task.status as TaskStatus,
    updatedAt: fmtDate(String(task.updated_at ?? task.created_at), 'Just now'),
    createdBy: task.created_by ? String(task.created_by) : '',
    startDate: task.start_date ? String(task.start_date) : '',
    completionNotes: String(task.completion_notes ?? ''),
    departmentId: task.department_id ? String(task.department_id) : '',
    // Older rows carry no links; read them as an empty list rather than
    // letting a null reach the render.
    attachmentLinks: Array.isArray(task.attachment_links)
      ? (task.attachment_links as TaskAttachment[])
      : [],
    attachments: Array.isArray(task.attachments)
      ? (task.attachments as TaskAttachmentFile[])
      : [],
  }));
  const documents: DemoSnapshot['documents'] = rows.documents.map((document) => ({
    id: String(document.id),
    clientId: String(document.client_id),
    engagementId: String(document.engagement_id),
    name: String(document.name),
    type: String(document.document_type),
    status: String(document.status) as DemoSnapshot['documents'][number]['status'],
    uploadedAt: fmtDate(String(document.uploaded_at), 'Just now'),
  }));
  const quotations: Quotation[] = rows.quotations.map((quotation) => ({
    id: String(quotation.id),
    clientId: String(quotation.client_id),
    service: String(quotation.service_type),
    description: String(quotation.description),
    terms: String(quotation.terms),
    items: rows.items.filter((item) => item.quotation_id === quotation.id).map((item) => ({ id: String(item.id), description: String(item.description), quantity: Number(item.quantity), unitPrice: Number(item.unit_price) })),
    status: String(quotation.status) as Quotation['status'],
    createdAt: fmtDate(String(quotation.created_at), 'Just now'),
  }));
  const reports: ReportRecord[] = rows.reports.map((report) => ({
    id: String(report.id),
    clientId: String(report.client_id),
    engagementId: String(report.engagement_id),
    reportType: String(report.report_type),
    status: String(report.status) as ReportRecord['status'],
    createdAt: fmtDate(String(report.created_at), 'Just now'),
  }));
  const activities: DemoSnapshot['activities'] = rows.activities.map((activity) => ({
    id: String(activity.id),
    type: activity.event_type as DemoSnapshot['activities'][number]['type'],
    description: String(activity.description),
    actor: String(activity.actor_name ?? 'BKM Operations Hub'),
    timestamp: relative(String(activity.created_at)),
    recordType: activity.record_type as DemoSnapshot['activities'][number]['recordType'],
    recordId: String(activity.record_id ?? ''),
  }));
  return enrichSnapshot({ staff, clients, engagements, tasks, activities, documents, quotations, reports, environment: 'LIVE' });
}

export async function getSnapshot(): Promise<DemoSnapshot> {
  return assembleSnapshot(await ensureRows());
}

export { getMetrics };

export async function getClient(clientId: string) {
  return (await getSnapshot()).clients.find((client) => client.id === clientId);
}

export async function addStaffMember(member: DemoSnapshot['staff'][number]) {
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(member.id)) throw new Error('Production staff members must be provisioned with Supabase Auth (use the administrator user controls).');
  const client = db();
  const { data: role } = await client.from('roles').select('id').eq('name', 'Team Member').single();
  const { error } = await client.from('profiles').upsert({ id: member.id, role_id: role?.id, full_name: member.name, email: member.email, initials: member.initials, color: member.color, availability: member.availability, active: true, is_demo: false });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

export async function getAttendance() {
  const client = db();
  const [records, settings] = await Promise.all([
    client.from('attendance_records').select('*').order('attendance_date', { ascending: false }),
    client.from('attendance_settings').select('*').maybeSingle(),
  ]);
  if (records.error) throw new Error(records.error.message);
  return {
    settings: settings.data ? { expectedCheckIn: clock(settings.data.expected_check_in) ?? defaultAttendanceSettings.expectedCheckIn, graceMinutes: settings.data.grace_minutes, workingDays: settings.data.working_days as string[] } : defaultAttendanceSettings,
    records: (records.data ?? []).map((row) => ({ id: String(row.id), staffId: String(row.staff_id), date: String(row.attendance_date), status: row.status as AttendanceRecord['status'], checkIn: clock(row.check_in), checkOut: clock(row.check_out), note: row.note, durationMinutes: row.duration_minutes })) as AttendanceRecord[],
  };
}

export async function updateAttendance(
  staffId: string,
  action: 'check-in' | 'check-out',
  note?: string,
  // Who performed the action. Without this the audit row named the staff member
  // by their uuid, which is what showed up in the administrator's activity feed.
  actor?: { id: string; name: string; role: string } | null,
) {
  const client = db();
  const today = businessDate();
  const { data: existing } = await client.from('attendance_records').select('*').eq('staff_id', staffId).eq('attendance_date', today).maybeSingle();
  if (action === 'check-in') {
    if (existing?.check_in) throw new Error('Duplicate check-in is not allowed for the same working day.');
    const { settings } = await getAttendance();
    const checkIn = businessTime();
    const status = attendanceStatusFor(checkIn, settings.expectedCheckIn, settings.graceMinutes ?? 0);
    const row = { staff_id: staffId, attendance_date: today, status, check_in: checkIn, check_out: null, note: note ?? null, duration_minutes: null };
    const { error } = existing ? await client.from('attendance_records').update(row).eq('id', existing.id) : await client.from('attendance_records').insert(row);
    if (error) throw new Error(error.message);
  } else {
    if (!existing?.check_in) throw new Error('Check in before checking out.');
    if (existing.check_out) throw new Error('This staff member has already checked out today.');
    const checkOut = businessTime();
    const { error } = await client.from('attendance_records').update({ check_out: checkOut, duration_minutes: durationMinutesBetween(clock(existing.check_in) ?? checkOut, checkOut) }).eq('id', existing.id);
    if (error) throw new Error(error.message);
  }
  const { data: subject } = await client.from('profiles').select('full_name, roles(name)').eq('id', staffId).maybeSingle();
  const subjectRole = Array.isArray(subject?.roles) ? subject.roles[0] : subject?.roles;
  const subjectName = String(subject?.full_name ?? 'Staff member');
  await recordAudit({
    actorId: actor?.id ?? staffId,
    actorName: actor?.name ?? subjectName,
    actorRole: actor?.role ?? (subjectRole as { name?: string } | null)?.name ?? 'Team member',
    action,
    targetType: 'Attendance',
    targetId: staffId,
    detail: `${action === 'check-in' ? 'Checked in' : 'Checked out'}: ${subjectName}${note ? ` — ${note}` : ''}`,
    severity: 'info',
  });
  // A late check-in alerts the administrator immediately. The alert is idempotent
  // and fully isolated: a notification problem must never fail or roll back the
  // attendance record that was just written.
  if (action === 'check-in') {
    const { data: settingsRow } = await client.from('attendance_settings').select('reporting_deadline').maybeSingle();
    const deadline = String(settingsRow?.reporting_deadline ?? '09:30:00').slice(0, 5);
    const justCheckedIn = clock((await client.from('attendance_records').select('check_in').eq('staff_id', staffId).eq('attendance_date', today).maybeSingle()).data?.check_in as string | null);
    if (justCheckedIn && minutesFromClock(justCheckedIn) > minutesFromClock(deadline)) {
      const { notifyLateArrival } = await import('./attendance-alerts');
      await notifyLateArrival(staffId, today).catch(() => undefined);
    }
  }
  return getAttendance();
}

export async function listWorkspaceUsers(): Promise<Array<{ account: string; name: string; email: string; role: string; permissions: string[]; isAdmin: boolean; active: boolean; approvalStatus: string; createdAt: string }>> {
  const client = db();
  const { data, error } = await client.from('profiles')
    .select('id, full_name, email, is_admin, active, approval_status, created_at, roles(name), user_permissions!user_id(permission_key)')
    .order('full_name', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    account: String(row.id),
    name: String(row.full_name),
    email: String(row.email ?? ''),
    role: ((row.roles as { name?: string } | null)?.name) ?? 'Team Member',
    permissions: ((row.user_permissions ?? []) as Array<{ permission_key: string }>).map((p) => p.permission_key),
    isAdmin: Boolean(row.is_admin),
    active: Boolean(row.active),
    approvalStatus: (row.approval_status as string) ?? 'approved',
    createdAt: String(row.created_at ?? ''),
  }));
}

/**
 * Clears every operational record (clients, work, documents, finance entries,
 * messages, attendance, history) while keeping accounts, roles and settings.
 * Used by the administrator "reset workspace" control.
 */
export async function wipeWorkspaceData(): Promise<{ cleared: Record<string, number> }> {
  const client = db();
  const zero = '00000000-0000-0000-0000-000000000000';
  // Children before parents wherever a foreign key exists, then repeat passes so any
  // reference this plan does not know about is cleared on a later sweep instead of
  // blocking the reset.
  const plan: Array<[string, string]> = [
    ['journal_entry_lines', 'journal_entry_id'], ['journal_entries', 'id'], ['accounting_periods', 'id'],
    ['document_extractions', 'id'], ['documents', 'id'], ['task_comments', 'id'], ['tasks', 'id'],
    ['engagement_members', 'engagement_id'], ['reports', 'id'], ['quotation_items', 'id'], ['quotations', 'id'],
    ['engagements', 'id'], ['client_contacts', 'id'], ['clients', 'id'],
    ['activity_logs', 'id'], ['audit_events', 'id'], ['admin_transfers', 'id'], ['attendance_records', 'id'],
    ['internal_messages', 'id'], ['private_messages', 'id'], ['conversation_participants', 'conversation_id'],
    ['conversations', 'id'], ['notifications', 'id'], ['ai_actions', 'id'], ['ai_messages', 'id'],
    ['ai_conversations', 'id'], ['bkm_triage_events', 'id'], ['bkm_triage_drafts', 'id'], ['bkm_triage_cases', 'id'],
    ['user_permissions', 'user_id'],
  ];
  const cleared: Record<string, number> = {};
  const errors: string[] = [];
  for (let pass = 0; pass < 4; pass += 1) {
    errors.length = 0;
    let remaining = 0;
    for (const [table, column] of plan) {
      const already = cleared[table] ?? 0;
      const { count, error } = await client.from(table).delete({ count: 'exact' }).neq(column, zero);
      if (error) {
        errors.push(`${table}: ${error.message}`);
        remaining += 1;
        continue;
      }
      cleared[table] = already + (count ?? 0);
      if ((count ?? 0) > 0) remaining += 1;
    }
    if (remaining === 0 && errors.length === 0) return { cleared };
    if (pass === 3) break;
  }
  throw new Error(`Unable to clear: ${errors.join('; ') || 'rows kept reappearing'}`);
}

/** Administrator-controlled account creation (approved immediately). */
export async function provisionUser(input: { name: string; email: string; roleTitle: string; password?: string; isAdmin?: boolean; permissions?: string[] }): Promise<{ userId: string; tempPassword?: string }> {
  const client = db();
  const email = input.email.trim().toLowerCase();
  const tempPassword = input.password ?? `Bkm-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
  const { data: created, error: createError } = await client.auth.admin.createUser({ email, password: tempPassword, email_confirm: true });
  if (createError || !created.user) throw new Error(/already|exists/i.test(createError?.message ?? '') ? 'An account with this email already exists.' : (createError?.message ?? 'Unable to create the user.'));
  const userId = created.user.id;
  const { data: roles } = await client.from('roles').select('id, name').order('name');
  const role = (roles ?? []).find((item) => item.name.toLowerCase() === input.roleTitle.toLowerCase())
    ?? (roles ?? []).find((item) => item.name === (input.isAdmin ? 'System Administrator' : 'Team Member'))
    ?? (roles ?? [])[0];
  if (!role) throw new Error('No role is configured.');
  const initials = input.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
  const { error: profileError } = await client.from('profiles').insert({
    id: userId, role_id: role.id, full_name: input.name, email, initials,
    is_admin: Boolean(input.isAdmin), active: true, is_demo: false, approval_status: 'approved', approved_at: new Date().toISOString(),
  });
  if (profileError) throw new Error(`User created, but profile creation failed: ${profileError.message}`);
  const permissions = input.permissions ?? [];
  if (permissions.length) await client.from('user_permissions').insert(permissions.map((permission_key) => ({ user_id: userId, permission_key }))).then(() => undefined, () => undefined);
  return { userId, tempPassword: input.password ? undefined : tempPassword };
}

export async function getInternalMessages(): Promise<InternalMessage[]> {
  const client = db();
  const { data, error } = await client.from('internal_messages').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ id: String(row.id), senderId: String(row.sender_id), senderName: String(row.sender_name), recipientId: String(row.recipient_id) as string | 'all', recipientName: String(row.recipient_name), body: String(row.body), createdAt: relative(String(row.created_at)), kind: row.kind as InternalMessage['kind'] }));
}

export async function sendInternalMessage(input: { senderId: string; senderName: string; recipientId: string | 'all'; recipientName: string; body: string; kind?: 'direct' | 'broadcast' | 'alert' }) {
  const body = input.body.trim();
  if (!body) throw new Error('Message cannot be empty.');
  const kind = input.kind ?? (input.recipientId === 'all' ? 'broadcast' : 'direct');
  const client = db();
  const { data, error } = await client.from('internal_messages').insert({ sender_id: input.senderId, sender_name: input.senderName, recipient_id: input.recipientId, recipient_name: input.recipientName, body, kind }).select('*').single();
  if (error) throw new Error(error.message);
  await recordAudit({ actorId: input.senderId, actorName: input.senderName, actorRole: input.senderId === 'benjamin' ? 'System Administrator' : 'Team member', action: kind === 'broadcast' ? 'broadcast_message' : 'send_message', targetType: 'Message', targetId: String(data.id), detail: `${kind === 'broadcast' ? 'Broadcast' : 'Direct message'} sent to ${input.recipientName}`, severity: 'info' });
  return { id: String(data.id), senderId: String(data.sender_id), senderName: String(data.sender_name), recipientId: String(data.recipient_id) as string | 'all', recipientName: String(data.recipient_name), body: String(data.body), createdAt: 'Just now', kind } as InternalMessage;
}

export async function removeUser(staffId: string) {
  const client = db();
  const { data: member } = await client.from('profiles').select('id, full_name').eq('id', staffId).maybeSingle();
  if (!member) throw new Error('User was not found.');
  await client.from('profiles').update({ active: false }).eq('id', staffId);
  await client.from('tasks').update({ assigned_to: null }).eq('assigned_to', staffId);
  await client.from('attendance_records').delete().eq('staff_id', staffId);
  await recordAudit({ actorId: 'benjamin', actorName: 'Benjamin Mutua', actorRole: 'System Administrator', action: 'remove_user', targetType: 'User', targetId: staffId, detail: `${member.full_name} was removed and their tasks were unassigned`, severity: 'security' });
  await refreshRows();
  return getSnapshot();
}

export async function assignTask(taskId: string, staffId: string) {
  await recordAudit({ actorId: 'benjamin', actorName: 'Benjamin Mutua', actorRole: 'System Administrator', action: 'assign_task', targetType: 'Task', targetId: taskId, detail: `Task assigned to ${staffId}`, severity: 'change' });
  return updateTask(taskId, { assignedTo: staffId });
}

async function loadAccountingRows() {
  const client = db();
  const [accounts, entries, lines] = await Promise.all([
    client.from('accounting_accounts').select('*').order('code', { ascending: true }),
    client.from('journal_entries').select('*').order('entry_date', { ascending: true }),
    client.from('journal_entry_lines').select('*'),
  ]);
  for (const result of [accounts, entries, lines]) if (result.error) throw new Error(result.error.message);
  const chart: ChartAccount[] = (accounts.data ?? []).map((row) => ({ id: String(row.id), code: String(row.code), name: String(row.name), type: row.account_type as ChartAccount['type'], balance: 0 }));
  const journal: JournalEntry[] = (entries.data ?? []).map((row) => ({
    id: String(row.id),
    date: String(row.entry_date),
    description: String(row.description),
    reference: String(row.reference),
    status: (row.status ?? 'Posted') as JournalStatus,
    reversedBy: (row.reversed_by as string | null) ?? undefined,
    lines: (lines.data ?? []).filter((line) => line.journal_entry_id === row.id).map((line) => ({ accountId: String(line.account_id), debit: Number(line.debit), credit: Number(line.credit) })),
  }));
  return { chart, journal };
}

export async function getAccounting(options?: { periodStart?: string; periodEnd?: string }): Promise<AccountingSnapshot> {
  const { chart, journal } = await loadAccountingRows();
  return computeAccountingSnapshot(chart, journal, options);
}

export async function addJournalEntry(entry: JournalEntry, createdBy?: string | null) {
  const { chart, journal } = await loadAccountingRows();
  validateJournalEntry(entry, journal.map((item) => item.reference), chart);
  const client = db();
  const { data: created, error } = await client.from('journal_entries').insert({ entry_date: entry.date, description: entry.description, reference: entry.reference, status: entry.status ?? 'Draft', created_by: createdBy ?? null }).select('id').single();
  if (error) throw new Error(error.message);
  const lineRows = entry.lines.map((line) => ({ journal_entry_id: created.id, account_id: line.accountId, debit: line.debit, credit: line.credit }));
  const { error: lineError } = await client.from('journal_entry_lines').insert(lineRows);
  if (lineError) throw new Error(lineError.message);
  return getAccounting();
}

/**
 * Journal state machine with segregation of duties.
 * An entry moves Draft -> Submitted -> Approved -> Posted. The preparer
 * (created_by) can never approve or post their own entry. Only an
 * administrator may override, and every override is returned to the caller so
 * the route can write a security-severity audit record with the reason.
 */
export async function updateJournalStatus(reference: string, options: { to: string; from: string[]; actorId: string; actorName: string; isAdmin: boolean; overrideReason?: string }) {
  const client = db();
  const { data: entry, error } = await client.from('journal_entries').select('*').eq('reference', reference).maybeSingle();
  if (error) return { ok: false as const, status: 400, message: error.message };
  if (!entry) return { ok: false as const, status: 404, message: `Journal ${reference} was not found.` };
  const current = String(entry.status ?? 'Draft');
  if (!options.from.includes(current)) return { ok: false as const, status: 409, message: `Journal ${reference} is ${current}; only ${options.from.join(' or ')} entries can be moved to ${options.to}.` };
  const preparedBy = entry.created_by ? String(entry.created_by) : null;
  const postingActions = options.to === 'Approved' || options.to === 'Posted';
  const isOwnEntry = Boolean(preparedBy && preparedBy === options.actorId);
  if (postingActions && isOwnEntry) {
    if (!options.isAdmin) return { ok: false as const, status: 403, message: `Segregation of duties: you prepared ${reference}, so another person must ${options.to === 'Approved' ? 'approve' : 'post'} it.` };
    if (!options.overrideReason || options.overrideReason.trim().length < 5) return { ok: false as const, status: 400, message: 'Overriding segregation of duties requires a written reason of at least 5 characters.' };
  }
  const patch: Record<string, unknown> = { status: options.to };
  const { error: updateError } = await client.from('journal_entries').update(patch).eq('id', entry.id);
  if (updateError) return { ok: false as const, status: 400, message: updateError.message };
  const accounting = await getAccounting();
  return { ok: true as const, accounting, sodOverride: postingActions && isOwnEntry, preparedBy };
}

export async function reverseJournalEntry(reference: string) {
  const client = db();
  const { data: entry } = await client.from('journal_entries').select('*').eq('reference', reference).maybeSingle();
  if (!entry) throw new Error(`Journal reference ${reference} was not found.`);
  if ((entry.status ?? 'Posted') !== 'Posted') throw new Error('Only posted journal entries can be reversed.');
  const { error } = await client.from('journal_entries').update({ status: 'Reversed' }).eq('id', entry.id);
  if (error) throw new Error(error.message);
  return getAccounting();
}

function extractionFromRow(data: { id: string; filename: string; status: string; summary: string; extracted_json: unknown }): DocumentExtraction {
  const json = (data.extracted_json ?? {}) as Partial<DocumentExtraction> & { warnings?: string[] };
  // Build the record field by field. Spreading the stored JSON would leave
  // fields absent that the finance panel reads, and would ship the full
  // extracted text and grid to the browser on every admin load.
  const transactions = Array.isArray(json.transactions) ? json.transactions : [];
  const unusualItems = Array.isArray(json.unusualItems) && json.unusualItems.length
    ? json.unusualItems
    : Array.isArray(json.warnings) ? json.warnings : [];
  const totalDebits = typeof json.totalDebits === 'number' ? json.totalDebits : 0;
  const totalCredits = typeof json.totalCredits === 'number' ? json.totalCredits : 0;
  return {
    id: String(data.id),
    filename: String(data.filename),
    status: data.status as DocumentExtraction['status'],
    summary: String(data.summary ?? ''),
    transactions,
    totalDebits,
    totalCredits,
    unusualItems,
  };
}

export async function getDocumentIntelligence(): Promise<DocumentExtraction> {
  const client = db();
  const { data, error } = await client.from('document_extractions').select('id, filename, status, summary, extracted_json').order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { id: 'none', filename: 'No evidence uploaded', status: 'Needs Review', summary: 'No document extractions are recorded yet. Upload client evidence to begin review.', transactions: [], totalDebits: 0, totalCredits: 0, unusualItems: [] };
  return extractionFromRow(data as never);
}

export async function approveDocument() {
  const client = db();
  // Uploads are stored with the scanner's own statuses ('AI analyzed', 'Extracted for review'),
  // so approval must match anything that is not already approved rather than one exact string.
  // The row is resolved first because PostgREST rejects order/limit modifiers on an UPDATE.
  const { data: pending, error: findError } = await client.from('document_extractions').select('id').neq('status', 'Approved').order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (findError) throw new Error(findError.message);
  if (!pending) throw new Error('No document extraction is awaiting review.');
  const { data, error } = await client.from('document_extractions').update({ status: 'Approved', approved_at: new Date().toISOString() }).eq('id', pending.id).select('id, filename, status, summary, extracted_json').single();
  if (error) throw new Error(error.message);
  return extractionFromRow(data as never);
}

export async function recordAudit(input: Omit<AuditEvent, 'id' | 'timestamp'>): Promise<AuditEvent> {
  const client = db();
  // actor_id is a uuid column. Background actors (the assistant, the scheduler)
  // have no profile, so they are recorded by name with a null id rather than
  // passed through as the string 'system' — which the column rejects, taking
  // the whole write down with it.
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.actorId ?? '');
  const { data, error } = await client.from('audit_events').insert({ actor_id: uuid ? input.actorId : null, actor_name: input.actorName, actor_role: input.actorRole, action: input.action, target_type: input.targetType, target_id: input.targetId, detail: input.detail, severity: input.severity }).select('*').single();
  if (error) throw new Error(error.message);
  return { id: String(data.id), actorId: data.actor_id ? String(data.actor_id) : '', actorName: String(data.actor_name), actorRole: String(data.actor_role), action: String(data.action), targetType: String(data.target_type), targetId: data.target_id ? String(data.target_id) : undefined, detail: String(data.detail), timestamp: String(data.created_at), severity: data.severity as AuditEvent['severity'] };
}

export async function getAuditEvents(filters?: { actorId?: string; action?: string }): Promise<AuditEvent[]> {
  const client = db();
  let query = client.from('audit_events').select('*').order('created_at', { ascending: false }).limit(200);
  if (filters?.actorId) query = query.eq('actor_id', filters.actorId);
  if (filters?.action) query = query.eq('action', filters.action);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ id: String(row.id), actorId: row.actor_id ? String(row.actor_id) : '', actorName: String(row.actor_name), actorRole: String(row.actor_role), action: String(row.action), targetType: String(row.target_type), targetId: row.target_id ? String(row.target_id) : undefined, detail: String(row.detail), timestamp: String(row.created_at), severity: row.severity as AuditEvent['severity'] }));
}

/**
 * Client creation.
 *
 * The insert used to be a sequence of independent statements, the last of which
 * (the audit write) failed on a non-uuid actor id. The client and its contact
 * had already committed by then, so the caller was told the save failed while
 * the record existed. Everything now runs inside bkm_create_client() so the
 * whole record lands or nothing does, and the real actor is recorded.
 */
export async function createClient(
  input: { name: string; industry: string; location: string; contactName: string; contactEmail: string; contactPhone?: string; services?: string[]; description?: string },
  actor?: { id: string; name: string; role: string },
) {
  const name = input.name.trim();
  if (!name || !input.industry.trim() || !input.location.trim() || !input.contactName.trim() || !input.contactEmail.trim()) {
    throw new Error('Name, industry, location, contact name and contact email are required.');
  }
  const client = db();
  // Assign the acting manager when no explicit manager was supplied.
  const managerId = actor?.id ?? null;
  const { data, error } = await client.rpc('bkm_create_client', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_name: name,
    p_industry: input.industry.trim(),
    p_location: input.location.trim(),
    p_contact_name: input.contactName.trim(),
    p_contact_email: input.contactEmail.trim(),
    p_contact_phone: input.contactPhone?.trim() ?? '',
    p_description: input.description?.trim() ?? null,
    p_manager_id: managerId,
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error('The client record could not be created.');
  await refreshRows();
  return getSnapshot();
}

/**
 * Edit a client, move it between statuses, or archive it.
 * All of it happens inside bkm_update_client() for the same reason as above.
 */
export async function updateClient(
  clientId: string,
  patch: {
    name?: string; industry?: string; location?: string; description?: string;
    status?: 'Active' | 'On hold' | 'Archived';
    contactName?: string; contactEmail?: string; contactPhone?: string;
  },
  actor?: { id: string; name: string; role: string },
) {
  const client = db();
  const { error } = await client.rpc('bkm_update_client', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_client_id: clientId,
    p_name: patch.name ?? null,
    p_industry: patch.industry ?? null,
    p_location: patch.location ?? null,
    p_description: patch.description ?? null,
    p_status: patch.status ?? null,
    p_contact_name: patch.contactName ?? null,
    p_contact_email: patch.contactEmail ?? null,
    p_contact_phone: patch.contactPhone ?? null,
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

/**
 * Record that an organisation is serviced by BKM or paid by BKM.
 *
 * Kept separate from updateClient so the established edit path is untouched.
 */
export async function setClientRelationship(
  clientId: string,
  relationship: 'serviced' | 'vendor',
  actor?: { id: string; name: string; role: string },
) {
  const client = db();
  const { error } = await client.rpc('bkm_set_client_relationship', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_client_id: clientId,
    p_relationship_type: relationship,
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

/** Attach or clear a client logo. Pass null to remove it. */
export async function setClientLogo(
  clientId: string,
  logoUrl: string | null,
  actor?: { id: string; name: string; role: string },
) {
  const client = db();
  const { error } = await client.rpc('bkm_set_client_logo', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_client_id: clientId,
    p_logo_url: logoUrl,
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

/** Agree a service and its amount, in either direction. */
export async function addServiceCharge(
  input: {
    clientId: string; serviceName: string; description?: string;
    direction: 'payable' | 'receivable'; amount: number; currency?: string;
    billingFrequency?: string; effectiveFrom?: string;
  },
  actor?: { id: string; name: string; role: string },
) {
  const client = db();
  const { error } = await client.rpc('bkm_add_service_charge', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_client_id: input.clientId,
    p_service_name: input.serviceName,
    p_description: input.description ?? '',
    p_direction: input.direction,
    p_amount: input.amount,
    p_currency: input.currency ?? 'KES',
    p_billing_frequency: input.billingFrequency ?? 'monthly',
    p_effective_from: input.effectiveFrom ?? new Date().toISOString().slice(0, 10),
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

/** Record money that actually moved. */
export async function recordClientPayment(
  input: {
    clientId: string; chargeId?: string | null; amount: number; currency?: string;
    paidOn?: string; method?: string; reference?: string; notes?: string;
  },
  actor?: { id: string; name: string; role: string },
) {
  const client = db();
  const { error } = await client.rpc('bkm_record_client_payment', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_client_id: input.clientId,
    p_charge_id: input.chargeId || null,
    p_amount: input.amount,
    p_currency: input.currency ?? 'KES',
    p_paid_on: input.paidOn ?? new Date().toISOString().slice(0, 10),
    p_method: input.method ?? 'Bank transfer',
    p_reference: input.reference ?? '',
    p_notes: input.notes ?? '',
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  return getSnapshot();
}

/**
 * Issue (or re-open) the receipt for a payment.
 *
 * The function is idempotent: asking twice returns the same numbered receipt
 * rather than burning a second number.
 */
export async function issueReceipt(paymentId: string, notes: string, actor?: { id: string; name: string; role: string }) {
  const client = db();
  const { data, error } = await client.rpc('bkm_issue_receipt', {
    p_actor_id: actor?.id ?? null,
    p_actor_name: actor?.name ?? 'Workspace user',
    p_actor_role: actor?.role ?? 'Staff',
    p_payment_id: paymentId,
    p_notes: notes,
  });
  if (error) throw new Error(error.message);
  await refreshRows();
  const receipt = (data ?? null) as Row | null;
  const snapshot = await getSnapshot();
  return {
    snapshot,
    receipt: receipt
      ? {
          id: String(receipt.id),
          receiptNumber: String(receipt.receipt_number),
          paymentId: String(receipt.payment_id),
          clientId: String(receipt.client_id),
          amount: Number(receipt.amount),
          currency: String(receipt.currency),
          issuedOn: String(receipt.issued_on),
          issuedByName: String(receipt.issued_by_name ?? ''),
          notes: String(receipt.notes ?? ''),
        }
      : null,
  };
}

export async function updateTask(taskId: string, patch: {
  status?: TaskStatus;
  /** Who is asking. Omitted only by trusted internal callers. */
  actor?: { id: string; canEditAny: boolean };
  assignedTo?: string;
  completionNotes?: string;
  priority?: TaskPriority;
  dueDate?: string;
  startDate?: string;
  departmentId?: string;
  attachmentLinks?: TaskAttachment[];
  attachments?: Record<string, unknown>[];
}) {
  const client = db();
  const { data: task } = await client.from('tasks').select('id, title, status, assigned_to, created_by').eq('id', taskId).maybeSingle();
  if (!task) return null;

  // The API already checked the per-action permission, but that answers "may
  // you edit tasks at all", not "is this task yours". Without this the holder
  // of edit_own_tasks could move work assigned to somebody else — including
  // marking it Completed, which is an approval only a manager should give.
  if (patch.actor && !patch.actor.canEditAny) {
    const mine = task.assigned_to === patch.actor.id || task.created_by === patch.actor.id;
    if (!mine) throw new PermissionError('This task is not yours to change.');
    if (task.status === 'Completed') throw new PermissionError('This task is already completed and closed to edits.');
    // Once work is handed out, the deadline and the priority belong to whoever
    // is accountable for it. An assignee can report progress and say what they
    // did; they cannot quietly move their own deadline or downgrade an urgent
    // task to low.
    if ((patch.priority || patch.dueDate) && task.created_by !== patch.actor.id) {
      throw new PermissionError('Priority and due date are set by the person who assigned the task.');
    }
  }

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.status) updates.status = patch.status;
  if (patch.assignedTo) updates.assigned_to = patch.assignedTo === 'unassigned' ? null : patch.assignedTo;
  if (patch.completionNotes !== undefined) updates.completion_notes = patch.completionNotes.slice(0, 4000);
  if (patch.priority) updates.priority = patch.priority;
  if (patch.dueDate) updates.due_date = toIsoDate(patch.dueDate, '2026-10-15');
  if (patch.startDate) updates.start_date = toIsoDate(patch.startDate, '2026-10-15');
  if (patch.departmentId !== undefined) updates.department_id = patch.departmentId || null;
  if (patch.attachmentLinks) updates.attachment_links = patch.attachmentLinks.slice(0, 20);
  if (patch.attachments) updates.attachments = patch.attachments.slice(-20);
  const { error } = await client.from('tasks').update(updates).eq('id', taskId);
  if (error) throw new Error(error.message);
  await client.from('activity_logs').insert({ event_type: patch.status === 'Completed' ? 'Task completed' : 'Status changed', description: `${task.title} updated in the workspace`, actor_name: 'Workspace user', record_type: 'Task', record_id: taskId });
  await recordAudit({ actorId: 'system', actorName: 'BKM Operations Hub', actorRole: 'System', action: patch.status === 'Completed' ? 'complete_task' : 'update_task', targetType: 'Task', targetId: taskId, detail: `${task.title} changed${patch.assignedTo ? ` and assigned to ${patch.assignedTo}` : ''}`, severity: 'change' });
  await refreshRows();
  return getSnapshot();
}

/**
 * Delete a task.
 *
 * The permission question is answered twice on purpose. The application checks
 * it so the person gets a sentence they can act on; the DELETE policy checks it
 * again in the database, because the API runs with the service key and would
 * otherwise honour whatever this function decided. Deleting a Completed task is
 * refused outright — completed work is a record, not a draft.
 */
export async function deleteTask(taskId: string, actor: { id: string; canDeleteAny: boolean }) {
  const client = db();
  const { data: task } = await client.from('tasks').select('id, title, status, created_by, assigned_to').eq('id', taskId).maybeSingle();
  if (!task) throw new Error('That task no longer exists.');
  // Unconditional, and before the caller's authority is consulted: completion
  // is a record of what happened, not a draft to be tidied away.
  if (task.status === 'Completed') {
    throw new Error('Completed tasks are kept as a record of the work and cannot be deleted.');
  }
  const isOwner = task.created_by === actor.id;
  const isAssignee = task.assigned_to === actor.id;
  if (!actor.canDeleteAny && !isOwner && !isAssignee) {
    throw new Error('You can only delete a task you created or one assigned to you.');
  }
  // Once work has begun the task is no longer a draft: withdrawing it is a
  // manager's decision, not the author's. This applies to the creator too —
  // otherwise a task that others can see in progress could vanish mid-flight.
  if (!actor.canDeleteAny && task.status !== 'Not Started') {
    throw new Error('Work has started on this task. Ask a manager to remove it.');
  }
  // Condition the delete on the status as well as the id: if somebody completed
  // the task between the read above and this line, nothing is deleted.
  const { data: removed, error } = await client.from('tasks').delete().eq('id', taskId).neq('status', 'Completed').select('id');
  if (error) throw new Error(error.message);
  if (!removed || removed.length === 0) throw new Error('That task could not be deleted — it may have just been completed.');

  // Take the files with it. Storage does not cascade from a table row, so
  // without this every deleted task leaves its attachments behind as
  // unreachable objects that still count against the project.
  try {
    const { data: files } = await client.storage.from('task-files').list(taskId, { limit: 100 });
    if (files && files.length > 0) {
      await client.storage.from('task-files').remove(files.map((file) => `${taskId}/${file.name}`));
    }
  } catch {
    /* a failed cleanup must not undo a successful delete */
  }
  await client.from('activity_logs').insert({
    event_type: 'Status changed',
    description: `${task.title} was deleted`,
    actor_name: 'Workspace user',
    record_type: 'Task',
    record_id: taskId,
  });
  await recordAudit({
    actorId: actor.id,
    actorName: 'Workspace user',
    actorRole: 'Staff',
    action: 'delete_task',
    targetType: 'Task',
    targetId: taskId,
    detail: `Deleted ${task.title}`,
    severity: 'change',
  });
  await refreshRows();
  return getSnapshot();
}

/**
 * Add a comment to a task.
 *
 * The body is stored as written; the author is the signed-in person, never a
 * value supplied by the caller. Whether they may comment at all is decided by
 * the `comment_on_tasks` permission before this runs, and by the INSERT policy
 * on task_comments after it.
 */
export async function addTaskComment(taskId: string, body: string, author: { id: string; name: string }) {
  const client = db();
  const { data: task } = await client.from('tasks').select('id, title').eq('id', taskId).maybeSingle();
  if (!task) throw new Error('That task no longer exists.');
  const trimmed = body.trim();
  if (!trimmed) throw new Error('A comment cannot be empty.');
  const { error } = await client.from('task_comments').insert({
    task_id: taskId,
    author_id: author.id,
    body: trimmed.slice(0, 4000),
  });
  if (error) throw new Error(error.message);
  await client.from('activity_logs').insert({
    event_type: 'Status changed',
    description: `${author.name} commented on ${task.title}`,
    actor_name: author.name,
    record_type: 'Task',
    record_id: taskId,
  });
  await refreshRows();
  return getSnapshot();
}


/**
 * Handover log for an engagement.
 *
 * Read as a plain list — newest first — because the only question anyone asks
 * of it is "where did this get to, and who had it last".
 */
export async function listEngagementHandovers(engagementId: string) {
  const client = db();
  const { data, error } = await client
    .from('engagement_handovers')
    .select('id, engagement_id, from_staff_id, from_name, to_staff_id, to_name, work_done, work_remaining, waiting_on, progress_at_note, status_at_note, created_at')
    .eq('engagement_id', engagementId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: String(row.id),
    engagementId: String(row.engagement_id),
    fromStaffId: row.from_staff_id ? String(row.from_staff_id) : null,
    fromName: String(row.from_name ?? ''),
    toStaffId: row.to_staff_id ? String(row.to_staff_id) : null,
    toName: row.to_name ? String(row.to_name) : null,
    workDone: String(row.work_done ?? ''),
    workRemaining: String(row.work_remaining ?? ''),
    waitingOn: String(row.waiting_on ?? ''),
    progress: Number(row.progress_at_note ?? 0),
    status: String(row.status_at_note ?? 'In progress'),
    createdAt: String(row.created_at ?? ''),
  }));
}

/**
 * Record a handover, and move the engagement's own progress/status in the same
 * breath so the register and the log can never tell different stories.
 */
export async function addEngagementHandover(input: {
  engagementId: string;
  toStaffId?: string | null;
  workDone: string;
  workRemaining?: string;
  waitingOn?: string;
  progress: number;
  status: string;
}, actor: { id: string; name: string }) {
  const client = db();
  const { data: engagement } = await client
    .from('engagements')
    .select('id, name, client_id, progress, status, manager_id')
    .eq('id', input.engagementId)
    .maybeSingle();
  if (!engagement) throw new Error('That engagement no longer exists.');

  const workDone = input.workDone.trim();
  if (!workDone) throw new Error('Say what has been done so far — that is the whole point of the note.');

  let toName: string | null = null;
  if (input.toStaffId) {
    const { data: profile } = await client.from('profiles').select('id, full_name').eq('id', input.toStaffId).maybeSingle();
    toName = profile?.full_name ? String(profile.full_name) : null;
  }

  const progress = Math.max(0, Math.min(100, Math.round(Number(input.progress) || 0)));
  const status = input.status.trim() || String(engagement.status ?? 'In progress');

  const { error } = await client.from('engagement_handovers').insert({
    engagement_id: input.engagementId,
    from_staff_id: actor.id || null,
    from_name: actor.name,
    to_staff_id: input.toStaffId || null,
    to_name: toName,
    work_done: workDone.slice(0, 4000),
    work_remaining: (input.workRemaining ?? '').trim().slice(0, 4000),
    waiting_on: (input.waitingOn ?? '').trim().slice(0, 2000),
    progress_at_note: progress,
    status_at_note: status.slice(0, 60),
  });
  if (error) throw new Error(error.message);

  // The completion figure the client sees comes from here, so keep the
  // engagement row in step with the note that was just written.
  await client.from('engagements').update({ progress, status, updated_at: new Date().toISOString() }).eq('id', input.engagementId);

  // Taking on a file means taking on the file: the manager moves with it.
  if (input.toStaffId) {
    await client.from('engagements').update({ manager_id: input.toStaffId }).eq('id', input.engagementId);
  }

  await client.from('activity_logs').insert({
    event_type: 'Status changed',
    description: toName
      ? `${actor.name} handed ${engagement.name} to ${toName} at ${progress}%`
      : `${actor.name} recorded progress on ${engagement.name} at ${progress}%`,
    actor_name: actor.name,
    record_type: 'Engagement',
    record_id: input.engagementId,
  });

  await refreshRows();
  return getSnapshot();
}


/**
 * Duplicate-client detection.
 *
 * Two records for the same organisation quietly split the history: half the
 * work sits on one, half on the other, and neither shows the whole client. It
 * also makes the portfolio count wrong, which is the number the firm quotes.
 *
 * The match is deliberately loose, because the duplicates that actually happen
 * are the ones written differently: "BKM Associates Ltd" against "BKM
 * Associates", "Acme Co." against "ACME Company". Strip the legal suffixes,
 * punctuation and case, collapse whitespace, then compare. A shared contact
 * email is treated as a certain match on its own.
 */
const LEGAL_SUFFIXES = /(limited|ltd|llc|llp|inc|incorporated|plc|company|co|corp|corporation|group|holdings|kenya|east africa|ea)/g;

export function normaliseClientName(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(LEGAL_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * How alike two names are, 0 to 1.
 *
 * Plain equality missed the duplicates actually sitting in this database:
 * "China Yuanda Real Eastate Limited" (a typo in the original entry) and
 * "ChinaYuanda real estate company limited" (a missing space). Both are
 * obviously the same firm to a person reading them, so the comparison has to be
 * a little forgiving too — but not so forgiving that two genuinely different
 * clients collide, which would be worse than the duplicate.
 */
function nameSimilarity(a: string, b: string) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const long = a.length >= b.length ? a : b;
  const short = a.length >= b.length ? b : a;
  if (long.length === 0) return 0;
  // Distance-1 sliding window: if the shorter string appears intact inside the
  // longer one, they are related regardless of trailing words.
  if (long.includes(short) && short.length / long.length >= 0.6) return short.length / long.length;
  // Levenshtein, capped: the names are short, so a full matrix is cheap.
  let previous = Array.from({ length: short.length + 1 }, (_, i) => i);
  for (let i = 1; i <= long.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= short.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (long[i - 1] === short[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - previous[short.length] / long.length;
}

export async function findDuplicateClients(name: string, contactEmail = '') {
  const client = db();
  const wanted = normaliseClientName(name);
  if (!wanted) return { matches: [], total: 0, hidden: 0 };
  // A client's people live in client_contacts, not on the record itself.
  /* Removed clients are still clients.
   *
   * This read only live rows, so once a record was removed the guard went
   * blind to it: re-typing "China Yuanda Real Estate Ltd" after the register
   * was cleared reported no duplicates at all and cheerfully created an
   * eighth copy of a firm already sitting seven times in the deleted rows.
   * A removed record is exactly the one you most need to be told about —
   * the right move is to restore it, not to type it in again.
   *
   * Both sets are read now; removed matches are marked so the screen can say
   * which it is. */
  const [{ data, error }, { data: contacts }] = await Promise.all([
    client.from('clients').select('id, name, status, created_at, deleted_at').limit(2000),
    client.from('client_contacts').select('client_id, email'),
  ]);
  if (error) throw new Error(error.message);
  const email = contactEmail.trim().toLowerCase();
  const emailsByClient = new Map<string, string[]>();
  for (const contact of contacts ?? []) {
    const key = String(contact.client_id ?? '');
    const value = String(contact.email ?? '').trim().toLowerCase();
    if (!key || !value) continue;
    emailsByClient.set(key, [...(emailsByClient.get(key) ?? []), value]);
  }
  const matches = (data ?? [])
    .map((row) => {
      const id = String(row.id);
      const existing = normaliseClientName(String(row.name ?? ''));
      const theirEmails = emailsByClient.get(id) ?? [];
      let reason = '';
      let score = 0;
      if (email && theirEmails.includes(email)) {
        reason = 'already has a contact with that email address';
        score = 100;
      } else if (existing && existing === wanted) {
        reason = 'same name once legal suffixes are ignored';
        score = 95;
      } else if (existing && wanted && (existing.includes(wanted) || wanted.includes(existing)) && Math.min(existing.length, wanted.length) >= 5) {
        reason = 'one name contains the other';
        score = 70;
      } else if (existing && wanted) {
        // Ignore spacing entirely: "ChinaYuanda" and "China Yuanda" are the same
        // firm and normalise to the same letters once the gap is closed.
        const gluedA = existing.replace(/\s+/g, '');
        const gluedB = wanted.replace(/\s+/g, '');
        const similarity = nameSimilarity(gluedA, gluedB);
        if (gluedA === gluedB) {
          reason = 'same name once spacing and suffixes are ignored';
          score = 85;
        } else if (similarity >= 0.9) {
          reason = `near-identical name (${Math.round(similarity * 100)}% alike)`;
          score = 60;
        } else if (similarity >= 0.82) {
          reason = `similar name (${Math.round(similarity * 100)}% alike) — check before adding`;
          score = 40;
        }
      }
      const removedAt = row.deleted_at ? String(row.deleted_at) : '';
      return {
        id,
        name: String(row.name ?? ''),
        status: String(row.status ?? ''),
        contactEmail: theirEmails[0] ?? '',
        createdAt: String(row.created_at ?? ''),
        removedAt,
        /* A removed match outranks a live one at equal similarity: it is the
         * case where adding a new record does the most damage. */
        reason: removedAt && reason ? `${reason} — this record was removed on ${removedAt.slice(0, 10)}; restore it instead of adding it again` : reason,
        score: removedAt && score > 0 ? Math.min(100, score + 1) : score,
      };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  /* Show five, but count them all. "China Yuanda Real Estate Ltd" matches six
   * of the seven copies on file; reporting "5 duplicates" while a sixth sits
   * off the end of the list reads as a complete answer, so the caller gets the
   * true total alongside the rows it is showing. */
  return {
    matches: matches.slice(0, 5).map(({ score: _score, ...rest }) => rest),
    total: matches.length,
    hidden: Math.max(0, matches.length - 5),
  };
}

/**
 * Open an engagement against a client.
 *
 * Engagements had no creation path at all, which is why the register read as
 * "not functioning": the table existed, the screen rendered, and nothing could
 * ever put a row in it.
 */
export async function createEngagement(input: {
  clientId: string;
  name: string;
  serviceType: string;
  periodLabel?: string;
  managerId?: string | null;
  deadline: string;
}, actor: { id: string; name: string; role: string }) {
  const client = db();
  const { data: existingClient } = await client.from('clients').select('id, name').eq('id', input.clientId).maybeSingle();
  if (!existingClient) throw new Error('Choose a client that exists in the portfolio.');
  const { error } = await client.from('engagements').insert({
    client_id: input.clientId,
    name: input.name.trim(),
    service_type: input.serviceType.trim(),
    period_label: input.periodLabel?.trim() || 'Current',
    status: 'In progress',
    manager_id: input.managerId || actor.id || null,
    deadline: input.deadline,
    progress: 0,
    document_count: 0,
    outstanding_documents: 0,
    review_note: '',
  });
  if (error) throw new Error(error.message);
  await client.from('activity_logs').insert({
    event_type: 'Created',
    description: `${actor.name} opened engagement ${input.name} for ${existingClient.name}`,
    actor_name: actor.name,
    record_type: 'Engagement',
    record_id: input.clientId,
  });
  await refreshRows();
  return getSnapshot();
}

export async function createTask(input: {
  title: string;
  description?: string;
  clientId?: string;
  engagementId?: string;
  assignedTo?: string;
  priority?: TaskPriority;
  dueDate?: string;
  startDate?: string;
  departmentId?: string;
  attachmentLinks?: TaskAttachment[];
  /** The signed-in author. Recorded so the task has an owner and an audit line. */
  createdBy?: string;
}) {
  const snapshot = await getSnapshot();
  const title = input.title.trim();
  if (!title) throw new Error('A task title is required.');

  // An internal task has no client engagement. Previously that was an error,
  // which meant the brief's plain "assign this employee a task" was
  // impossible without inventing a client for it.
  let engagementId: string | null = null;
  if (input.engagementId) {
    const named = snapshot.engagements.find((item) => item.id === input.engagementId);
    if (!named) throw new Error('That engagement no longer exists.');
    engagementId = named.id;
  } else if (input.clientId) {
    const client = snapshot.clients.find((item) => item.id === input.clientId);
    if (!client) throw new Error('That client no longer exists.');
    const open = snapshot.engagements.find((item) => item.clientId === client.id && item.status !== 'Completed');
    if (!open) throw new Error(`${client.name} has no open engagement. Choose another client or create an internal task.`);
    engagementId = open.id;
  }

  const supabase = db();
  // due_date is NOT NULL with a database default. A key present with an
  // undefined value is serialised as null, which defeats the default and
  // fails the constraint — so the key is omitted entirely when the caller did
  // not choose a date. (The previous code passed a hard-coded fallback, which
  // stamped every task with a deadline nobody had set.)
  const row: Record<string, unknown> = {
    engagement_id: engagementId,
    title,
    description: input.description?.trim() || '',
    assigned_to: input.assignedTo && input.assignedTo !== 'unassigned' ? input.assignedTo : null,
    priority: input.priority || 'Medium',
    start_date: input.startDate ? toIsoDate(input.startDate, '2026-10-15') : null,
    department_id: input.departmentId || null,
    attachment_links: input.attachmentLinks ?? [],
    created_by: input.createdBy && input.createdBy !== 'assistant' ? input.createdBy : null,
    status: 'Not Started',
  };
  if (input.dueDate) row.due_date = toIsoDate(input.dueDate, '2026-10-15');
  const { data: created, error } = await supabase.from('tasks').insert(row).select('id').single();
  if (error) throw new Error(error.message);
  const where = input.clientId ? snapshot.clients.find((item) => item.id === input.clientId)?.name ?? 'an internal task' : 'an internal task';
  await supabase.from('activity_logs').insert({ event_type: 'Task assigned', description: `${title} was created`, actor_name: 'BKM Work Assistant', record_type: 'Task', record_id: String(created.id) });
  await recordAudit({ actorId: 'assistant', actorName: 'BKM Work Assistant', actorRole: 'Assistant', action: 'create_task', targetType: 'Task', targetId: String(created.id), detail: `Created ${title} for ${where}`, severity: 'change' });
  await refreshRows();
  return getSnapshot();
}

export async function createQuotation(input: { clientId: string; service: string; description: string; terms: string; items: { id: string; description: string; quantity: number; unitPrice: number }[] }): Promise<DemoSnapshot> {
  const supabase = db();
  const { data: created, error } = await supabase.from('quotations').insert({ client_id: input.clientId, service_type: input.service, description: input.description, terms: input.terms, status: 'Ready for review' }).select('id').single();
  if (error) throw new Error(error.message);
  const items = input.items.map((item) => ({ quotation_id: created.id, description: item.description, quantity: item.quantity, unit_price: item.unitPrice }));
  if (items.length) {
    const { error: itemError } = await supabase.from('quotation_items').insert(items);
    if (itemError) throw new Error(itemError.message);
  }
  await supabase.from('activity_logs').insert({ event_type: 'Status changed', description: 'Quotation prepared for review', actor_name: 'Workspace user', record_type: 'Client', record_id: input.clientId });
  await recordAudit({ actorId: 'system', actorName: 'BKM Operations Hub', actorRole: 'System', action: 'create_quotation', targetType: 'Quotation', targetId: String(created.id), detail: 'A quotation was prepared for review', severity: 'change' });
  await refreshRows();
  return getSnapshot();
}

export async function createReport(input: { clientId: string; engagementId: string; reportType: string }): Promise<{ snapshot: DemoSnapshot; report: ReportRecord }> {
  const supabase = db();
  const { data: created, error } = await supabase.from('reports').insert({ client_id: input.clientId, engagement_id: input.engagementId, report_type: input.reportType, status: 'Draft' }).select('id').single();
  if (error) throw new Error(error.message);
  await supabase.from('activity_logs').insert({ event_type: 'Status changed', description: 'Draft report generated', actor_name: 'Workspace user', record_type: 'Engagement', record_id: input.engagementId });
  await recordAudit({ actorId: 'system', actorName: 'BKM Operations Hub', actorRole: 'System', action: 'create_report', targetType: 'Report', targetId: String(created.id), detail: 'A draft report was generated', severity: 'change' });
  await refreshRows();
  const snapshot = await getSnapshot();
  const report = snapshot.reports.find((item) => item.id === String(created.id)) ?? { id: String(created.id), clientId: input.clientId, engagementId: input.engagementId, reportType: input.reportType, status: 'Draft', createdAt: 'Just now' };
  return { snapshot, report };
}

async function assistantData(): Promise<AssistantData> {
  const snapshot = await getSnapshot();
  return { snapshot, attendance: await getAttendance(), accounting: await getAccounting(), businessDay: businessDate(), metrics: getMetrics(snapshot) };
}

export async function searchForAssistant(question: string): Promise<AssistantSearchResult> {
  return searchWorkspaceForAssistant(question, await assistantData());
}

export async function formatAssistantAnswer(question: string, result: AssistantSearchResult): Promise<string> {
  return formatWorkspaceAssistantAnswer(question, result, await assistantData());
}
