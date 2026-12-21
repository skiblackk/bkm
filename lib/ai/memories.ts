import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export type AssistantMemoryScope = 'shared' | 'work' | 'mail' | 'register' | 'copilot';
export type AssistantMemory = { id: string; assistant: AssistantMemoryScope; label: string; content: string; updatedAt: string };

export async function listAssistantMemories(profileId: string, assistant: AssistantMemoryScope): Promise<AssistantMemory[]> {
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data, error } = await admin.from('ai_memories').select('id, assistant, label, content, updated_at').eq('profile_id', profileId).in('assistant', ['shared', assistant]).order('updated_at', { ascending: false }).limit(50);
  if (error) { console.error('AI memory read failed:', error.message); return []; }
  return (data ?? []).map((row) => ({ id: String(row.id), assistant: row.assistant as AssistantMemoryScope, label: String(row.label), content: String(row.content), updatedAt: String(row.updated_at) }));
}

export async function memoryContext(profileId: string, assistant: AssistantMemoryScope): Promise<string> {
  const memories = await listAssistantMemories(profileId, assistant);
  const context = memories.map((memory) => `- ${memory.label}: ${memory.content}`);
  if (assistant === 'mail') {
    const admin = createSupabaseAdminClient();
    const { data } = admin
      ? await admin.from('mail_style_learning').select('approved_edit_count,total_original_words,total_final_words').eq('profile_id', profileId).maybeSingle()
      : { data: null };
    const count = Number(data?.approved_edit_count ?? 0);
    // Avoid overfitting to one edited message; only aggregate word counts are stored.
    if (count >= 2) {
      const original = Number(data?.total_original_words ?? 0);
      const final = Number(data?.total_final_words ?? 0);
      const change = original > 0 ? Math.round(((final - original) / original) * 100) : 0;
      const tendency = change <= -10 ? 'The staff-approved versions tend to be shorter; prefer concise wording.'
        : change >= 10 ? 'The staff-approved versions tend to be more detailed; include enough context without padding.'
        : 'The staff-approved versions are generally close to the proposed length.';
      context.push(`Approved-edit style signal (${count} sent drafts; aggregate word counts only, not client facts): ${tendency}`);
    }
  }
  return context.join('\n');
}
