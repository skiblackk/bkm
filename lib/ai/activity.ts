import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export type AiAssistantId = 'work' | 'mail' | 'register';
export type AiActivityInput = {
  assistant: AiAssistantId;
  action: string;
  actorId: string | null;
  inputRef?: Record<string, unknown>;
  output?: unknown;
  originalOutput?: unknown;
  finalOutput?: unknown;
  approvedBy?: string | null;
  approvedAt?: string | null;
  edited?: boolean;
  metadata?: Record<string, unknown>;
};

/** Best-effort audit writer. It never logs model input/output into application logs. */
export async function recordAiActivity(input: AiActivityInput): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  if (!admin) { console.error('AI activity could not be persisted: Supabase admin is not configured.'); return null; }
  const { data, error } = await admin.from('ai_activity').insert({
    assistant: input.assistant,
    action: input.action,
    actor_id: input.actorId,
    input_ref: input.inputRef ?? {},
    output: input.output ?? null,
    original_output: input.originalOutput ?? null,
    final_output: input.finalOutput ?? null,
    approved_by: input.approvedBy ?? null,
    approved_at: input.approvedAt ?? null,
    edited: input.edited ?? false,
    metadata: input.metadata ?? {},
  }).select('id').single();
  if (error) { console.error('AI activity insert failed:', error.message); return null; }
  return String(data.id);
}

export async function completeAiActivity(input: { id: string; finalOutput: unknown; approvedBy?: string | null; edited: boolean }) {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Supabase admin is not configured.');
  const { error } = await admin.from('ai_activity').update({
    final_output: input.finalOutput,
    approved_by: input.approvedBy ?? null,
    approved_at: input.approvedBy ? new Date().toISOString() : null,
    edited: input.edited,
  }).eq('id', input.id);
  if (error) throw new Error(`AI activity could not be updated: ${error.message}`);
}
