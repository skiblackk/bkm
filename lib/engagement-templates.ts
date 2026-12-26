/**
 * Module B — engagement templates, stages, sign-off and checklist.
 *
 * Service templates carry the default tasks, evidence requests and planned
 * hours for each kind of engagement. Opening an engagement from a template
 * creates the engagement, its task list, its document-request checklist and
 * the client's compliance deadlines in one flow. Stage transitions are
 * recorded with who and when; the checklist's percent complete replaces the
 * manual outstanding-documents counter.
 *
 * Visibility (assigned / team / all, and restricted engagements) is enforced
 * by row-level security on the tables; this module writes through the admin
 * client, which is the service-role path.
 */
import { createSupabaseAdminClient } from './supabase/admin';
import { businessDate } from './business-clock';
import { generateDeadlines } from './compliance';
import { recordAudit } from './data-access';

export type EngagementStage = 'not_started' | 'in_progress' | 'in_review' | 'partner_signoff' | 'completed';
export const ENGAGEMENT_STAGES: EngagementStage[] = ['not_started', 'in_progress', 'in_review', 'partner_signoff', 'completed'];

export type EngagementTemplate = {
  id: string;
  service_type: string;
  name: string;
  default_tasks: string[];
  default_document_request_items: Array<{ description: string; required: boolean }>;
  default_planned_hours: number;
  default_stages: string[];
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type DocumentRequestItem = {
  id: string;
  engagement_id: string;
  description: string;
  required: boolean;
  received: boolean;
  linked_document_id: string | null;
  requested_at: string;
  received_at: string | null;
  received_by: string | null;
};

function client() {
  const supabase = createSupabaseAdminClient();
  if (!supabase) throw new Error('Engagement templates require the Supabase service key.');
  return supabase;
}

/* ------------------------------------------------------------------ templates */

export async function listTemplates(includeInactive = false) {
  let query = client().from('engagement_templates').select('*').order('service_type').order('name');
  if (!includeInactive) query = query.eq('active', true);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as EngagementTemplate[];
}

export async function getTemplate(id: string) {
  const { data, error } = await client().from('engagement_templates').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as EngagementTemplate | null;
}

export async function createTemplate(input: {
  serviceType: string;
  name: string;
  defaultTasks: string[];
  defaultDocumentRequestItems: Array<{ description: string; required: boolean }>;
  defaultPlannedHours: number;
  defaultStages: string[];
}, actor: { id: string; name: string; role: string }) {
  const name = input.name.trim();
  if (!name) throw new Error('Give the template a name.');
  const { data, error } = await client().from('engagement_templates').insert({
    service_type: input.serviceType.trim(),
    name,
    default_tasks: input.defaultTasks,
    default_document_request_items: input.defaultDocumentRequestItems,
    default_planned_hours: input.defaultPlannedHours,
    default_stages: input.defaultStages,
    active: true,
  }).select('*').single();
  if (error) throw new Error(error.message);
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'created_engagement_template',
    targetType: 'engagement_template',
    targetId: (data as EngagementTemplate).id,
    detail: `Created engagement template ${name}.`,
    severity: 'change',
  });
  return data as EngagementTemplate;
}

export async function updateTemplate(id: string, input: Partial<{
  serviceType: string;
  name: string;
  defaultTasks: string[];
  defaultDocumentRequestItems: Array<{ description: string; required: boolean }>;
  defaultPlannedHours: number;
  defaultStages: string[];
  active: boolean;
}>, actor: { id: string; name: string; role: string }) {
  const patch: Record<string, unknown> = {};
  if (input.serviceType !== undefined) patch.service_type = input.serviceType.trim();
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.defaultTasks !== undefined) patch.default_tasks = input.defaultTasks;
  if (input.defaultDocumentRequestItems !== undefined) patch.default_document_request_items = input.defaultDocumentRequestItems;
  if (input.defaultPlannedHours !== undefined) patch.default_planned_hours = input.defaultPlannedHours;
  if (input.defaultStages !== undefined) patch.default_stages = input.defaultStages;
  if (input.active !== undefined) patch.active = input.active;
  const { data, error } = await client().from('engagement_templates').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'updated_engagement_template',
    targetType: 'engagement_template',
    targetId: id,
    detail: `Updated engagement template ${(data as EngagementTemplate).name}.`,
    severity: 'change',
  });
  return data as EngagementTemplate;
}

export async function deleteTemplate(id: string, actor: { id: string; name: string; role: string }) {
  const { error } = await client().from('engagement_templates').delete().eq('id', id);
  if (error) throw new Error(error.message);
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'deleted_engagement_template',
    targetType: 'engagement_template',
    targetId: id,
    detail: 'Deleted an engagement template.',
    severity: 'change',
  });
  return { ok: true as const };
}

/* ------------------------------------------------------- open from template */

export async function openEngagementFromTemplate(input: {
  clientId: string;
  templateId: string;
  name: string;
  periodLabel?: string;
  managerId?: string | null;
  partnerId?: string | null;
  deadline: string;
  restricted?: boolean;
}, actor: { id: string; name: string; role: string }) {
  const supabase = client();
  const template = await getTemplate(input.templateId);
  if (!template) throw new Error('Choose a template that exists.');
  if (!input.name.trim()) throw new Error('Give the engagement a name.');

  // 1. The engagement, carrying the template's stage, hours and flags.
  const { data: engagement, error: engagementError } = await supabase.from('engagements').insert({
    client_id: input.clientId,
    name: input.name.trim(),
    service_type: template.service_type,
    period_label: input.periodLabel?.trim() || 'Current',
    status: 'In progress',
    manager_id: input.managerId || actor.id || null,
    partner: input.partnerId ?? null,
    deadline: input.deadline,
    progress: 0,
    document_count: 0,
    outstanding_documents: 0,
    review_note: '',
    stage: 'not_started',
    stage_entered_at: new Date().toISOString(),
    planned_hours: template.default_planned_hours,
    restricted: input.restricted ?? template.name === 'Forensic Audit',
    template_id: template.id,
  }).select('*').single();
  if (engagementError) throw new Error(engagementError.message);
  const engagementId = (engagement as { id: string }).id;

  // 2. The checklist from the template's default evidence requests.
  if (template.default_document_request_items.length) {
    const { error: itemsError } = await supabase.from('document_request_items').insert(
      template.default_document_request_items.map((item) => ({
        engagement_id: engagementId,
        description: item.description,
        required: item.required,
        received: false,
      })),
    );
    if (itemsError) throw new Error(itemsError.message);
  }

  // 3. The task list from the template's default tasks.
  for (const title of template.default_tasks) {
    const { error: taskError } = await supabase.from('tasks').insert({
      engagement_id: engagementId,
      title,
      description: '',
      assigned_to: input.managerId || actor.id || null,
      priority: 'Medium',
      status: 'Not Started',
    });
    if (taskError) throw new Error(taskError.message);
  }

  // 4. The client's compliance deadlines (idempotent generator).
  await generateDeadlines(input.clientId, 12, actor).catch(() => undefined);

  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'opened_engagement_from_template',
    targetType: 'engagement',
    targetId: engagementId,
    detail: `Opened ${input.name.trim()} from the ${template.name} template.`,
    severity: 'change',
  });

  return engagement as Record<string, unknown>;
}

/* ----------------------------------------------------------- stage pipeline */

export async function setEngagementStage(engagementId: string, stage: EngagementStage, actor: { id: string; name: string; role: string }, note = '') {
  if (!ENGAGEMENT_STAGES.includes(stage)) throw new Error('Choose a valid engagement stage.');
  const supabase = client();
  const { data: engagement, error: readError } = await supabase.from('engagements').select('stage, stage_entered_at, status').eq('id', engagementId).maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!engagement) throw new Error('Engagement not found.');

  const { error: updateError } = await supabase.from('engagements').update({
    stage,
    stage_entered_at: new Date().toISOString(),
    status: stage === 'completed' ? 'Completed' : 'In progress',
    updated_at: new Date().toISOString(),
  }).eq('id', engagementId);
  if (updateError) throw new Error(updateError.message);

  const { error: historyError } = await supabase.from('engagement_stage_history').insert({
    engagement_id: engagementId,
    stage,
    actor_id: actor.id,
    note,
  });
  if (historyError) throw new Error(historyError.message);

  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'changed_engagement_stage',
    targetType: 'engagement',
    targetId: engagementId,
    detail: `Moved engagement to ${stage}.`,
    severity: 'change',
  });

  return { ok: true as const, previousStage: (engagement as { stage: string }).stage, stage };
}

/* ------------------------------------------------------------- checklist */

/**
 * Completion percentage for a document-request checklist. Pure so the
 * percentage logic is testable without a database. Returns 0 when there are
 * no items, so an empty checklist never shows a spurious 100%.
 */
export function checklistPercent(total: number, received: number): number {
  if (total <= 0) return 0;
  return Math.round((Math.min(received, total) / total) * 100);
}

export async function getEngagementChecklist(engagementId: string) {
  const supabase = client();
  const [itemsRes, engagementRes, historyRes] = await Promise.all([
    supabase.from('document_request_items').select('*').eq('engagement_id', engagementId).order('required', { ascending: false }),
    supabase.from('engagements').select('stage, stage_entered_at, planned_hours, restricted, template_id, status').eq('id', engagementId).maybeSingle(),
    supabase.from('engagement_stage_history').select('stage, actor_id, note, created_at').eq('engagement_id', engagementId).order('created_at', { ascending: false }).limit(20),
  ]);
  if (itemsRes.error) throw new Error(itemsRes.error.message);
  if (engagementRes.error) throw new Error(engagementRes.error.message);
  if (historyRes.error) throw new Error(historyRes.error.message);
  const items = (itemsRes.data ?? []) as DocumentRequestItem[];
  const total = items.length;
  const received = items.filter((item) => item.received).length;
  const requiredReceived = items.filter((item) => item.required && item.received).length;
  const required = items.filter((item) => item.required).length;
  const percent = checklistPercent(total, received);
  const engagement = engagementRes.data as { stage: string; stage_entered_at: string; planned_hours: number; restricted: boolean; template_id: string | null } | null;
  return {
    items, total, received, required, requiredReceived, percent,
    stage: engagement?.stage ?? 'not_started',
    stageEnteredAt: engagement?.stage_entered_at ?? null,
    plannedHours: engagement?.planned_hours ?? 0,
    restricted: engagement?.restricted ?? false,
    stageHistory: (historyRes.data ?? []) as Array<{ stage: string; actor_id: string | null; note: string; created_at: string }>,
  };
}

export async function addDocumentRequest(engagementId: string, description: string, required = true) {
  const { data, error } = await client().from('document_request_items').insert({
    engagement_id: engagementId,
    description: description.trim(),
    required,
    received: false,
  }).select('*').single();
  if (error) throw new Error(error.message);
  return data as DocumentRequestItem;
}

export async function markDocumentRequestReceived(itemId: string, documentId: string | null, actor: { id: string; name: string; role: string }) {
  const { data, error } = await client().from('document_request_items').update({
    received: true,
    received_at: new Date().toISOString(),
    received_by: actor.id,
    linked_document_id: documentId,
    updated_at: new Date().toISOString(),
  }).eq('id', itemId).select('*').single();
  if (error) throw new Error(error.message);
  return data as DocumentRequestItem;
}

/* ------------------------------------------------------ sign-off / review */

export async function addReviewNote(engagementId: string, note: string, actor: { id: string; name: string; role: string }) {
  const { data, error } = await client().from('review_notes').insert({
    engagement_id: engagementId,
    author_id: actor.id,
    note: note.trim(),
  }).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}

export async function recordSignoff(input: {
  engagementId: string;
  preparerId?: string | null;
  reviewerId?: string | null;
  partnerId?: string | null;
  note?: string;
  cleared?: boolean;
}, actor: { id: string; name: string; role: string }) {
  const cleared = input.cleared ?? false;
  const { data, error } = await client().from('engagement_signoffs').insert({
    engagement_id: input.engagementId,
    preparer_id: input.preparerId ?? null,
    reviewer_id: input.reviewerId ?? null,
    partner_id: input.partnerId ?? null,
    note: input.note ?? '',
    cleared,
    cleared_by: cleared ? actor.id : null,
    cleared_at: cleared ? new Date().toISOString() : null,
  }).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}

/** Days the engagement has been sitting in its current stage (for the UI). */
export function daysInStage(stageEnteredAt: string | null, now = new Date()) {
  if (!stageEnteredAt) return 0;
  const entered = new Date(stageEnteredAt);
  return Math.max(0, Math.floor((now.getTime() - entered.getTime()) / 86_400_000));
}

export { businessDate };
