import { z } from 'zod';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { HandoffPayloadSchema, type HandoffPayload } from './schemas';
import { recordAiActivity } from './activity';

export async function enqueueWorkMailHandoff(input: HandoffPayload) {
  const payload = HandoffPayloadSchema.parse(input);
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Work-to-Mail handoff queue is unavailable because Supabase is not configured.');
  const { data, error } = await admin.from('ai_handoff_queue').insert({
    document_id: payload.documentId,
    actor_id: payload.initiatedBy,
    payload: payload as unknown as Record<string, unknown>,
  }).select('id').single();
  if (error) throw new Error(`The document could not be queued for Mail Assistant: ${error.message}`);
  const id = String(data.id);
  await recordAiActivity({ assistant: 'work', action: 'handoff_queued', actorId: payload.initiatedBy, inputRef: { handoffId: id, documentId: payload.documentId }, output: { status: 'pending', title: payload.title } });
  return { handoffId: id, status: 'pending' as const };
}

export type HandoffDraftResult = { mailDraftId: string };
export async function processNextWorkMailHandoff(process: (payload: HandoffPayload) => Promise<HandoffDraftResult>, actorId?: string, handoffId?: string) {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Work-to-Mail handoff queue is unavailable because Supabase is not configured.');
  const { data, error } = await admin.rpc('bkm_claim_ai_handoff_for_actor', { p_actor_id: actorId ?? null, p_handoff_id: handoffId ?? null });
  if (error) throw new Error(`Could not claim a Mail Assistant handoff: ${error.message}`);
  const job = Array.isArray(data) ? data[0] : null;
  if (!job) return { processed: false as const };
  const id = String(job.id);
  const parsed = HandoffPayloadSchema.safeParse(job.payload);
  if (!parsed.success) {
    await admin.from('ai_handoff_queue').update({ status: 'failed', last_error: 'Queued handoff payload failed schema validation.', updated_at: new Date().toISOString() }).eq('id', id);
    return { processed: true as const, id, status: 'failed' as const };
  }
  try {
    const result = await process(parsed.data);
    await admin.from('ai_handoff_queue').update({ status: 'completed', mail_draft_id: result.mailDraftId, last_error: null, updated_at: new Date().toISOString() }).eq('id', id);
    await recordAiActivity({ assistant: 'mail', action: 'handoff_draft_created', actorId: parsed.data.initiatedBy, inputRef: { handoffId: id, documentId: parsed.data.documentId }, output: { mailDraftId: result.mailDraftId } });
    return { processed: true as const, id, status: 'completed' as const, mailDraftId: result.mailDraftId };
  } catch (error) {
    const attempts = Number(job.attempts ?? 1);
    const exhausted = attempts >= 5;
    const delaySeconds = Math.min(30 * 60, 30 * 2 ** Math.max(0, attempts - 1));
    await admin.from('ai_handoff_queue').update({
      status: exhausted ? 'failed' : 'pending',
      next_attempt_at: new Date(Date.now() + delaySeconds * 1000).toISOString(),
      last_error: (error instanceof Error ? error.message : 'Mail handoff failed').slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq('id', id);
    return { processed: true as const, id, status: exhausted ? 'failed' as const : 'retrying' as const };
  }
}

export const HandoffIdSchema = z.string().uuid();
