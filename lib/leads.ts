/**
 * Module D — leads and consultation pipeline.
 *
 * A lead is an enquiry before it is a client. It is captured from the public
 * website webhook or entered manually, carries a simple stage pipeline, and —
 * on conversion — becomes a client and an engagement through the existing
 * creation code. A new lead triggers a Mail Assistant draft reply for staff
 * approval; the draft is best-effort (it needs a connected mailbox) and never
 * sends.
 */
import { createSupabaseAdminClient } from './supabase/admin';
import { recordAudit } from './data-access';
import { createNotification } from './private-messaging';
import { createClient, openEngagementFromTemplate } from './data-access';
import { writeDraft } from './mail/assistant';

export type LeadStage = 'new' | 'call_booked' | 'proposal_sent' | 'won' | 'lost';
export const LEAD_STAGES: LeadStage[] = ['new', 'call_booked', 'proposal_sent', 'won', 'lost'];

export type Lead = {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  source: string;
  message: string;
  stage: LeadStage;
  owner_id: string | null;
  converted_client_id: string | null;
  created_at: string;
  updated_at: string;
};

function client() {
  const supabase = createSupabaseAdminClient();
  if (!supabase) throw new Error('Leads require the Supabase service key.');
  return supabase;
}

/**
 * Create a lead. Inserts the record, writes an audit line, notifies the owner,
 * and attempts a Mail Assistant draft reply. The draft is best-effort: without
 * a connected mailbox it is skipped and the lead is still created.
 */
export async function createLead(input: {
  name: string;
  company?: string;
  email?: string;
  phone?: string;
  source?: string;
  message?: string;
  ownerId?: string | null;
}, actor: { id: string; name: string; role: string }) {
  const name = input.name.trim();
  if (!name) throw new Error('A lead needs a name.');
  const supabase = client();
  const uuid = (value?: string | null) => Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));
  const ownerId = uuid(input.ownerId) ? input.ownerId! : (uuid(actor.id) ? actor.id! : null);
  const { data, error } = await supabase.from('leads').insert({
    name,
    company: input.company?.trim() ?? '',
    email: input.email?.trim() ?? '',
    phone: input.phone?.trim() ?? '',
    source: input.source?.trim() || 'website',
    message: input.message?.trim() ?? '',
    stage: 'new',
    owner_id: ownerId,
  }).select('*').single();
  if (error) throw new Error(error.message);
  const lead = data as Lead;

  await recordAudit({
    actorId: actor.id, actorName: actor.name, actorRole: actor.role,
    action: 'lead_created', targetType: 'lead', targetId: lead.id,
    detail: `New lead captured from ${lead.source}: ${lead.name}.`, severity: 'change',
  }).catch(() => undefined);

  if (lead.owner_id) {
    await createNotification({
      recipientId: lead.owner_id,
      category: 'leads',
      priority: 'normal',
      title: 'New lead waiting for a reply',
      body: `${lead.name}${lead.company ? ` at ${lead.company}` : ''} sent an enquiry. A Mail Assistant draft reply is ready to review.`,
      linkPath: '/leads',
      relatedId: lead.id,
      dedupeKey: `lead-new-${lead.id}`,
    }).catch(() => undefined);
  }

  await draftLeadReply(lead, actor).catch(() => undefined);
  return lead;
}

/** Best-effort Mail Assistant draft reply to a new lead's enquiry. */
async function draftLeadReply(lead: Lead, actor: { id: string; name: string; role: string }) {
  if (!lead.email) return;
  await writeDraft({
    readback: {
      theyWant: 'To find out how BKM Associates can help with their enquiry.',
      establishedFacts: lead.message ? [lead.message.slice(0, 400)] : [],
      mustAddress: ['Acknowledge the enquiry', 'Offer a call to understand the need'],
      tone: 'Professional and welcoming',
      dontGuess: ['Fees', 'Scope', 'Timeline'],
      isRoutine: true,
      greeting: lead.name ? `Dear ${lead.name.split(' ')[0]}` : 'Dear there',
      addressee: lead.name || lead.email || 'the enquirer',
      discrepancies: [],
    },
    thread: [
      {
        from: lead.email,
        to: 'BKM Associates',
        subject: 'New enquiry',
        date: lead.created_at,
        body: lead.message || `${lead.name} submitted an enquiry through the website.`,
      },
    ],
    goal: 'Draft a friendly, professional acknowledgement of the enquiry and offer a call to discuss how BKM can help. Do not state fees, scope or timelines.',
    kind: 'reply',
    senderName: actor.name,
    senderRole: actor.role,
  }).catch(() => undefined);
}

export async function listLeads(filters: { stage?: LeadStage; ownerId?: string; limit?: number } = {}) {
  let query = client().from('leads').select('*').order('created_at', { ascending: false }).limit(filters.limit ?? 200);
  if (filters.stage) query = query.eq('stage', filters.stage);
  if (filters.ownerId) query = query.eq('owner_id', filters.ownerId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as Lead[];
}

export async function updateLeadStage(id: string, stage: LeadStage, actor: { id: string; name: string; role: string }) {
  if (!LEAD_STAGES.includes(stage)) throw new Error('Choose a valid lead stage.');
  const { data, error } = await client().from('leads').update({ stage, updated_at: new Date().toISOString() }).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  await recordAudit({
    actorId: actor.id, actorName: actor.name, actorRole: actor.role,
    action: 'lead_stage_changed', targetType: 'lead', targetId: id,
    detail: `Lead moved to ${stage}.`, severity: 'change',
  }).catch(() => undefined);
  return data as Lead;
}

/**
 * Convert a lead to a client and open an engagement from a template. Reuses the
 * existing client and engagement creation code; sets the stage to 'won' and
 * records the converted client on the lead.
 */
export async function convertLead(input: {
  leadId: string;
  templateId: string;
  engagementName: string;
  engagementDeadline: string;
  managerId?: string | null;
  partnerId?: string | null;
}, actor: { id: string; name: string; role: string }) {
  const supabase = client();
  const { data: lead, error: readError } = await supabase.from('leads').select('*').eq('id', input.leadId).maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!lead) throw new Error('Lead not found.');
  const leadRow = lead as Lead;
  if (leadRow.converted_client_id) throw new Error('This lead has already been converted.');

  // 1. The client, from the lead's details.
  const snapshot = await createClient({
    name: leadRow.company?.trim() || leadRow.name.trim(),
    industry: 'General',
    location: 'Nairobi, Kenya',
    contactName: leadRow.name.trim(),
    contactEmail: leadRow.email || 'unknown@example.com',
    contactPhone: leadRow.phone || undefined,
    description: leadRow.message?.slice(0, 400) || undefined,
  }, actor);
  const createdClient = snapshot.clients.find((client) => client.name === (leadRow.company?.trim() || leadRow.name.trim()));
  if (!createdClient) throw new Error('The client record could not be located after creation.');

  // 2. The engagement from the chosen template.
  await openEngagementFromTemplate({
    clientId: createdClient.id,
    templateId: input.templateId,
    name: input.engagementName,
    deadline: input.engagementDeadline,
    managerId: input.managerId ?? actor.id,
    partnerId: input.partnerId ?? null,
  }, actor);

  // 3. Close out the lead.
  const { data: updated, error: updateError } = await supabase.from('leads').update({
    stage: 'won',
    converted_client_id: createdClient.id,
    updated_at: new Date().toISOString(),
  }).eq('id', input.leadId).select('*').single();
  if (updateError) throw new Error(updateError.message);

  await recordAudit({
    actorId: actor.id, actorName: actor.name, actorRole: actor.role,
    action: 'lead_converted', targetType: 'lead', targetId: input.leadId,
    detail: `Lead ${leadRow.name} converted to client ${createdClient.name} with a new engagement.`, severity: 'change',
  }).catch(() => undefined);

  return { lead: updated as Lead, client: createdClient };
}
