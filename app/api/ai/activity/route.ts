import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await requirePermission('use_assistant');
    const url = new URL(request.url);
    const assistant = url.searchParams.get('assistant');
    const admin = createSupabaseAdminClient();
    if (!admin) return NextResponse.json({ error: 'AI activity storage is not configured.' }, { status: 503 });
    let query = admin.from('ai_activity').select('id, assistant, action, actor_id, input_ref, output, final_output, approved_by, approved_at, edited, created_at, metadata').order('created_at', { ascending: false }).limit(100);
    if (assistant && ['work', 'mail', 'register'].includes(assistant)) query = query.eq('assistant', assistant);
    if (!session.isAdmin) query = query.eq('actor_id', session.staffId ?? session.account);
    const { data, error } = await query;
    if (error) return NextResponse.json({ error: `AI activity could not be read: ${error.message}` }, { status: 503 });
    return NextResponse.json({ activities: data ?? [] });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'AI activity could not be loaded.' }, { status: 500 });
  }
}
