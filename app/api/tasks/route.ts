import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * The task list and the people a task can be assigned to.
 *
 * Two different scopes are answered here on purpose: a manager who may assign
 * work needs the whole roster, while an employee needs the tasks they are part
 * of. Which one the caller gets is decided by their permissions, not by asking
 * the browser to filter what it was given.
 */
export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  const me = session.staffId ?? session.account;
  const canSeeAllTasks = session.isAdmin
    || session.permissions.includes('manage_tasks')
    || session.permissions.includes('edit_team_tasks')
    || session.permissions.includes('assign_tasks');
  const canAssign = session.isAdmin || session.permissions.includes('assign_tasks') || session.permissions.includes('manage_tasks');

  let query = admin
    .from('tasks')
    .select('id, title, description, assigned_to, created_by, engagement_id, department_id, priority, status, due_date, start_date, completion_notes, attachments, attachment_links, updated_at, created_at')
    .order('created_at', { ascending: false })
    .limit(500);

  // Without this an employee would be handed every task in the company by a
  // service-role query, and the screen would have to hide them — which is the
  // pattern the brief explicitly rules out.
  if (!canSeeAllTasks) {
    const { data: mine } = await admin
      .from('profiles')
      .select('department_id')
      .eq('id', me)
      .maybeSingle();
    const { data: managed } = await admin
      .from('departments')
      .select('id')
      .eq('manager_id', me);
    const managedIds = new Set((managed ?? []).map((row) => String(row.id)));
    const visible = await admin
      .from('tasks')
      .select('id')
      .or(`assigned_to.eq.${me},created_by.eq.${me}`)
      .limit(500);
    const ids = (visible.data ?? []).map((row) => String(row.id));
    if (ids.length === 0) {
      query = query.in('id', ['00000000-0000-0000-0000-000000000000']);
    } else {
      query = query.in('id', ids);
    }
    // Department managers also see their department's work.
    if (managedIds.size > 0) {
      const departmentTasks = await admin.from('tasks').select('id').in('department_id', Array.from(managedIds)).limit(500);
      const extra = (departmentTasks.data ?? []).map((row) => String(row.id)).filter((id) => !ids.includes(id));
      if (extra.length > 0) {
        query = admin
          .from('tasks')
          .select('id, title, description, assigned_to, created_by, engagement_id, department_id, priority, status, due_date, start_date, completion_notes, attachments, attachment_links, updated_at, created_at')
          .in('id', [...ids, ...extra])
          .order('created_at', { ascending: false })
          .limit(500);
      }
    }
  }

  const [tasks, people, departments, clientRows, engagementRows] = await Promise.all([
    query,
    canAssign
      ? admin.from('profiles').select('id, full_name').eq('active', true).order('full_name')
      : Promise.resolve({ data: [{ id: me, full_name: session.name }] }),
    admin.from('departments').select('id, name').eq('is_active', true).order('name'),
    /* Clients and engagements are sent so the create form can ask for the client
     * first and then offer only that client's engagements and the people on
     * them. Without them the form could only offer every engagement in the firm
     * and every member of staff, which is how a task ends up against the wrong
     * client's job and assigned to somebody not on it. */
    admin.from('clients').select('id, name').is('deleted_at', null).order('name'),
    admin.from('engagements').select('id, client_id, name, manager_id').order('name'),
  ]);

  if (tasks.error) {
    return NextResponse.json({ error: 'Tasks could not be loaded.' }, { status: 500 });
  }

  const rows = (tasks.data ?? []).map((task) => ({
    id: String(task.id),
    title: String(task.title ?? ''),
    description: String(task.description ?? ''),
    assignedTo: task.assigned_to ? String(task.assigned_to) : 'unassigned',
    createdBy: task.created_by ? String(task.created_by) : '',
    clientId: '',
    engagementId: task.engagement_id ? String(task.engagement_id) : '',
    departmentId: task.department_id ? String(task.department_id) : '',
    priority: String(task.priority ?? 'Medium'),
    status: String(task.status ?? 'Not Started'),
    dueDate: task.due_date ? String(task.due_date) : '',
    startDate: task.start_date ? String(task.start_date) : '',
    completionNotes: String(task.completion_notes ?? ''),
    updatedAt: String(task.updated_at ?? task.created_at ?? ''),
    attachments: Array.isArray(task.attachments) ? task.attachments : [],
    attachmentLinks: Array.isArray(task.attachment_links) ? task.attachment_links : [],
  }));

  return NextResponse.json({
    tasks: rows,
    people: (people.data ?? []).map((person) => ({ id: String(person.id), name: String(person.full_name) })),
    departments: (departments.data ?? []).map((item) => ({ id: String(item.id), name: String(item.name) })),
    clients: ((clientRows.data ?? []) as Array<{ id: string; name: string }>).map((row) => ({ id: String(row.id), name: String(row.name) })),
    engagements: ((engagementRows.data ?? []) as Array<{ id: string; client_id: string; name: string; manager_id: string | null }>).map((row) => ({
      id: String(row.id), clientId: String(row.client_id), name: String(row.name), managerId: row.manager_id ? String(row.manager_id) : '',
    })),
    canAssign,
    canDeleteAny: session.isAdmin || session.permissions.includes('delete_team_tasks'),
  });
}
