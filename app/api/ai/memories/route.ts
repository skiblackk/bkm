import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
const memoryInput = z.object({ id: z.string().uuid().optional(), assistant: z.enum(['shared','work','mail','register','copilot']), label: z.string().trim().min(1).max(80), content: z.string().trim().min(1).max(2000) });

export async function GET(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    const assistant = new URL(request.url).searchParams.get('assistant') ?? 'work';
    if (!['work','mail','register','copilot'].includes(assistant)) return NextResponse.json({ error: 'Unknown assistant.' }, { status: 400 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Memory storage is not configured.' }, { status: 503 });
    const { data, error } = await admin.from('ai_memories').select('id, assistant, label, content, updated_at').eq('profile_id', session.staffId ?? session.account).in('assistant', ['shared', assistant]).order('updated_at', { ascending: false }).limit(50);
    if (error) return NextResponse.json({ error: 'Memories could not be loaded. Apply the AI memories database migration.' }, { status: 503 });
    return NextResponse.json({ memories: data ?? [] });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Memories could not be loaded.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    const parsed = memoryInput.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Provide a label and memory text (maximum 2,000 characters).' }, { status: 400 });
    const memory = parsed.data;
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Memory storage is not configured.' }, { status: 503 });
    const profileId = session.staffId ?? session.account;
    const { data, error } = await admin.from('ai_memories').upsert({ profile_id: profileId, assistant: memory.assistant, label: memory.label, content: memory.content, updated_at: new Date().toISOString() }, { onConflict: 'profile_id,assistant,label' }).select('id, assistant, label, content, updated_at').single();
    if (error) return NextResponse.json({ error: 'Memory could not be saved.' }, { status: 503 });
    return NextResponse.json({ memory: data });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Memory could not be saved.' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'Which memory should be removed?' }, { status: 400 });
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'Memory storage is not configured.' }, { status: 503 });
    const { error } = await admin.from('ai_memories').delete().eq('id', id).eq('profile_id', session.staffId ?? session.account);
    if (error) return NextResponse.json({ error: 'Memory could not be removed.' }, { status: 503 });
    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Memory could not be removed.' }, { status: 500 });
  }
}
