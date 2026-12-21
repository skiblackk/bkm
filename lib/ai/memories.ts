import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { approvedEditStyleHint } from '@/lib/mail/style-learning';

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
    // Avoid overfitting to one edited message; only aggregate word counts are stored.
    const hint = approvedEditStyleHint({
      count: Number(data?.approved_edit_count ?? 0),
      originalWords: Number(data?.total_original_words ?? 0),
      finalWords: Number(data?.total_final_words ?? 0),
    });
    if (hint) context.push(hint);
  }
  return context.join('\n');
}
