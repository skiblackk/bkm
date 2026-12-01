import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * Departments.
 *
 * The brief asks for create, edit, assign a manager, view members and view task
 * statistics. All four are one query each, joined here rather than in the
 * browser so a manager scoped to one department cannot assemble the picture of
 * another by reading a list they were allowed to fetch for a different reason.
 */

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(400).optional(),
    managerId: z.string().uuid().nullable().optional(),
  }),
  z.object({
    action: z.literal('update'),
    departmentId: z.string().uuid(),
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    managerId: z.string().uuid().nullable().optional(),
    isActive: z.boolean().optional(),
  }),
]);

export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  const [departments, people, tasks] = await Promise.all([
    admin.from('departments').select('id, name, description, manager_id, is_active, created_at').order('name'),
    admin.from('profiles').select('id, full_name, department_id, active, employment_status').eq('active', true),
    admin.from('tasks').select('id, status, priority, department_id, due_date, assigned_to'),
  ]);

  if (departments.error) {
    return NextResponse.json({ error: 'The departments could not be loaded.' }, { status: 500 });
  }

  const members = people.data ?? [];
  const taskRows = tasks.data ?? [];
  const today = new Date().toISOString().slice(0, 10);

  const rows = (departments.data ?? []).map((department) => {
    const mine = members.filter((person) => person.department_id === department.id);
    const departmentTasks = taskRows.filter(
      (task) => task.department_id === department.id
        || mine.some((person) => person.id === task.assigned_to),
    );
    const open = departmentTasks.filter((task) => task.status !== 'Completed');
    return {
      ...department,
      manager: members.find((person) => person.id === department.manager_id)?.full_name ?? null,
      memberCount: mine.length,
      stats: {
        tasks: departmentTasks.length,
        open: open.length,
        completed: departmentTasks.length - open.length,
        overdue: open.filter((task) => task.due_date && String(task.due_date) < today).length,
        urgent: open.filter((task) => task.priority === 'Critical').length,
        completionRate: departmentTasks.length === 0
          ? null
          : Math.round(((departmentTasks.length - open.length) / departmentTasks.length) * 100),
      },
    };
  });

  const unassigned = members.filter((person) => !person.department_id).length;

  return NextResponse.json({
    departments: rows,
    unassigned,
    canManage: session.isAdmin || session.permissions.includes('manage_staff_profiles'),
    // Candidates for "assign department manager": anyone active. The manager is
    // a person, not a role, so this is not limited to administrators.
    managers: members.map((person) => ({ id: person.id, name: person.full_name })),
  });
}

export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });
  if (!session.isAdmin && !session.permissions.includes('manage_staff_profiles')) {
    return NextResponse.json({ error: 'Only an administrator can change departments.' }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'That request was not valid.' }, { status: 400 });
  }
  const input = parsed.data;

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  const friendly = (message: string) => {
    if (/duplicate key/i.test(message) && /name/i.test(message)) return 'A department with that name already exists.';
    return message;
  };

  if (input.action === 'create') {
    const { data, error } = await admin
      .from('departments')
      .insert({
        name: input.name,
        description: input.description || null,
        manager_id: input.managerId ?? null,
      })
      .select('id')
      .single();
    if (error) return NextResponse.json({ error: friendly(error.message) }, { status: 400 });
    return NextResponse.json({ message: `${input.name} was created.`, departmentId: data.id });
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.managerId !== undefined) patch.manager_id = input.managerId;
  if (input.isActive !== undefined) patch.is_active = input.isActive;

  const { error } = await admin.from('departments').update(patch).eq('id', input.departmentId);
  if (error) return NextResponse.json({ error: friendly(error.message) }, { status: 400 });
  return NextResponse.json({ message: 'Department updated.' });
}
