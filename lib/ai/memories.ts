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
  return memories.map((memory) => `- ${memory.label}: ${memory.content}`).join('\n');
}
