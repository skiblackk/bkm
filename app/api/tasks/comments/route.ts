import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * The comment thread on a task.
 *
 * Comments follow the task: if you cannot see the task you cannot read its
 * thread, and the refusal is a 404 rather than a 403 so the endpoint cannot be
 * used to discover which task ids exist.
 */
export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const taskId = new URL(request.url).searchParams.get('taskId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return NextResponse.json({ error: 'A task is required.' }, { status: 400 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  const me = session.staffId ?? session.account;
  const { data: task } = await admin
    .from('tasks')
    .select('id, assigned_to, created_by, department_id')
    .eq('id', taskId)
    .maybeSingle();
  if (!task) return NextResponse.json({ error: 'No such task.' }, { status: 404 });

  const { data: managed } = task.department_id
    ? await admin.from('departments').select('id').eq('id', task.department_id).eq('manager_id', me).maybeSingle()
    : { data: null };

  const canSee = session.isAdmin
    || session.permissions.includes('manage_tasks')
    || session.permissions.includes('edit_team_tasks')
    || task.assigned_to === me
    || task.created_by === me
    || Boolean(managed);
  if (!canSee) return NextResponse.json({ error: 'No such task.' }, { status: 404 });

  const { data, error } = await admin
    .from('task_comments')
    .select('id, body, author_id, created_at, profiles(full_name)')
    .eq('task_id', taskId)
    .order('created_at', { ascending: true });
  if (error) return NextResponse.json({ error: 'Comments could not be loaded.' }, { status: 500 });

  return NextResponse.json({
    comments: (data ?? []).map((row) => {
      const author = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      return {
        id: String(row.id),
        body: String(row.body ?? ''),
        author_id: String(row.author_id ?? ''),
        created_at: String(row.created_at ?? ''),
        author: String((author as { full_name?: string } | null)?.full_name ?? 'Colleague'),
      };
    }),
  });
}
