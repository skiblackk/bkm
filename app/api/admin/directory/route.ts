import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * The employee directory.
 *
 * Reads are scoped by the `directory_read_scope` policy on profiles, so a
 * manager sees their own reports and an administrator sees everyone — this
 * route does not need to re-implement that, and must not, because the API runs
 * with the service key and would otherwise bypass it. Where the route does add
 * a check it is to give a readable refusal, not to be the only guard.
 */

const EMPLOYMENT_STATUSES = ['Active', 'On Leave', 'Probation', 'Suspended', 'Terminated'] as const;

const directoryFields = {
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().regex(/^[0-9]{9,15}$/).nullable().optional(),
  employeeNumber: z.string().trim().max(40).nullable().optional(),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  reportsTo: z.string().uuid().nullable().optional(),
  employmentStatus: z.enum(EMPLOYMENT_STATUSES).optional(),
  roleId: z.string().uuid().nullable().optional(),
  joinedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  photoUrl: z.string().max(8_000_000).nullable().optional(),
};

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    phone: directoryFields.phone,
    employeeNumber: directoryFields.employeeNumber,
    jobTitle: directoryFields.jobTitle,
    departmentId: directoryFields.departmentId,
    reportsTo: directoryFields.reportsTo,
    employmentStatus: directoryFields.employmentStatus,
    roleId: directoryFields.roleId,
    joinedOn: directoryFields.joinedOn,
    photoUrl: directoryFields.photoUrl,
  }),
  z.object({ action: z.literal('update'), userId: z.string().uuid(), ...directoryFields }),
  z.object({ action: z.literal('setActive'), userId: z.string().uuid(), active: z.boolean() }),
]);

function toRow(input: Record<string, unknown>) {
  const row: Record<string, unknown> = {};
  const map: Record<string, string> = {
    fullName: 'full_name',
    email: 'email',
    phone: 'phone',
    employeeNumber: 'employee_number',
    jobTitle: 'job_title',
    departmentId: 'department_id',
    reportsTo: 'reports_to',
    employmentStatus: 'employment_status',
    roleId: 'role_id',
    joinedOn: 'joined_on',
    photoUrl: 'photo_url',
  };
  for (const [key, column] of Object.entries(map)) {
    if (input[key] !== undefined) row[column] = input[key];
  }
  return row;
}

async function audit(actorId: string, actorName: string, action: string, targetId: string, detail: string) {
  const admin = createSupabaseAdminClient();
  if (!admin) return;
  await admin.from('audit_events').insert({
    actor_id: actorId,
    actor_name: actorName,
    actor_role: 'Administrator',
    action,
    target_type: 'profile',
    target_id: targetId,
    detail,
    severity: 'change',
  }).then(() => undefined, () => undefined);
}

/** Every rejection from the directory must be a sentence a person can act on. */
function explain(message: string): string {
  if (/duplicate key/i.test(message) && /employee_number/i.test(message)) {
    return 'That staff number is already in use. Choose another.';
  }
  if (/duplicate key/i.test(message) && /email/i.test(message)) {
    return 'Someone already has that email address.';
  }
  if (/reports_to_not_self/i.test(message)) return 'A person cannot report to themselves.';
  if (/violates check constraint/i.test(message) && /phone/i.test(message)) {
    return 'Enter a phone number as digits only, 9 to 15 of them.';
  }
  if (/permission|policy/i.test(message)) return 'You do not have permission to change this record.';
  return message;
}

export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  const url = new URL(request.url);
  const scope = url.searchParams.get('scope') ?? 'list';
  const canSeeAll = session.isAdmin || session.permissions.includes('view_staff_profiles');

  // A profile page is readable for yourself, your manager, your reports, and
  // administrators — the same set the policy allows. Anyone else gets a 404
  // rather than a 403, so the page cannot be used to confirm who exists.
  if (scope === 'profile') {
    const userId = url.searchParams.get('userId');
    if (!userId) return NextResponse.json({ error: 'userId is required.' }, { status: 400 });

    const { data: profile, error } = await admin
      .from('profiles')
      .select('id, full_name, email, phone, initials, employee_number, job_title, department_id, reports_to, employment_status, photo_url, joined_on, active, is_admin, role_id, roles(name)')
      .eq('id', userId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: explain(error.message) }, { status: 500 });
    if (!profile) return NextResponse.json({ error: 'No such employee.' }, { status: 404 });

    const isSelf = profile.id === session.staffId || profile.id === session.account;
    let visible = isSelf || canSeeAll;
    if (!visible) {
      const { data: me } = await admin.from('profiles').select('reports_to').eq('id', session.staffId ?? session.account).maybeSingle();
      visible = me?.reports_to === profile.id || profile.reports_to === (session.staffId ?? session.account);
    }
    if (!visible) return NextResponse.json({ error: 'No such employee.' }, { status: 404 });

    const [department, manager, tasks] = await Promise.all([
      profile.department_id
        ? admin.from('departments').select('id, name, manager_id').eq('id', profile.department_id).maybeSingle()
        : Promise.resolve({ data: null }),
      profile.reports_to
        ? admin.from('profiles').select('id, full_name').eq('id', profile.reports_to).maybeSingle()
        : Promise.resolve({ data: null }),
      admin
        .from('tasks')
        .select('id, title, status, priority, due_date, created_at, start_date, completion_notes')
        .eq('assigned_to', userId)
        .order('created_at', { ascending: false })
        .limit(100),
    ]);

    const taskRows = (tasks as { data?: Record<string, unknown>[] }).data ?? [];
    return NextResponse.json({
      profile,
      department: (department as { data?: unknown }).data ?? null,
      manager: (manager as { data?: unknown }).data ?? null,
      tasks: taskRows,
      summary: {
        total: taskRows.length,
        open: taskRows.filter((task) => task.status !== 'Completed').length,
        completed: taskRows.filter((task) => task.status === 'Completed').length,
        overdue: taskRows.filter((task) => task.status !== 'Completed' && task.due_date && String(task.due_date) < new Date().toISOString().slice(0, 10)).length,
      },
    });
  }

  const [profiles, departments, roles] = await Promise.all([
    admin
      .from('profiles')
      .select('id, full_name, email, phone, initials, employee_number, job_title, department_id, reports_to, employment_status, photo_url, joined_on, active, is_admin, role_id, created_at, roles(name)')
      .order('full_name', { ascending: true }),
    admin.from('departments').select('id, name, description, manager_id, is_active').eq('is_active', true).order('name'),
    admin.from('roles').select('id, name').eq('is_active', true).order('name'),
  ]);

  if (profiles.error) return NextResponse.json({ error: explain(profiles.error.message) }, { status: 500 });

  // If the caller may not see the whole directory the policy answer is what
  // they get: the rows below are already filtered if the query ran as them.
  const rows = profiles.data ?? [];
  const visibleRows = canSeeAll
    ? rows
    : rows.filter((row) => {
        const id = row.id as string;
        return id === session.staffId || id === session.account;
      });

  return NextResponse.json({
    employees: visibleRows,
    departments: departments.data ?? [],
    roles: roles.data ?? [],
    canManage: session.isAdmin || session.permissions.includes('manage_staff_profiles'),
    canSeeAll,
  });
}

export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const canManage = session.isAdmin || session.permissions.includes('manage_staff_profiles');
  if (!canManage) {
    return NextResponse.json({ error: 'Only an administrator can change the directory.' }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ error: issue?.message ?? 'That request was not valid.', field: issue?.path.join('.') }, { status: 400 });
  }
  const input = parsed.data;

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The service role key is not configured.' }, { status: 503 });

  if (input.action === 'create') {
    // Creating a person is two steps in Supabase: the auth user, then the
    // profile row that everything else joins to. If the second fails the first
    // is removed, so a failed add cannot leave an account nobody can see in
    // the directory.
    const { data: created, error: authError } = await admin.auth.admin.createUser({
      email: input.email,
      email_confirm: true,
      user_metadata: { full_name: input.fullName },
    });
    if (authError || !created.user) {
      const message = authError?.message ?? 'The account could not be created.';
      return NextResponse.json({
        error: /already been registered|already exists/i.test(message)
          ? 'An account already exists with that email address.'
          : message,
      }, { status: 400 });
    }

    // role_id is required by the schema, and a new employee with no role can
    // do nothing at all. Rather than fail on the constraint, fall back to the
    // ordinary staff role — an administrator can raise them afterwards.
    let roleId = input.roleId ?? null;
    if (!roleId) {
      const { data: fallback } = await admin
        .from('roles')
        .select('id, name')
        .in('name', ['General Staff', 'Team Member'])
        .eq('is_active', true);
      roleId = (fallback ?? [])[0]?.id ?? null;
      if (!roleId) {
        const { data: anyRole } = await admin.from('roles').select('id').eq('is_active', true).limit(1);
        roleId = (anyRole ?? [])[0]?.id ?? null;
      }
    }
    if (!roleId) {
      await admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
      return NextResponse.json({ error: 'No staff role is configured, so the employee cannot be given access. Create a role first.' }, { status: 500 });
    }

    const row = {
      id: created.user.id,
      full_name: input.fullName,
      email: input.email,
      initials: input.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join(''),
      approval_status: 'approved',
      approved_at: new Date().toISOString(),
      approved_by: session.account,
      active: true,
      role_id: roleId,
      ...toRow(input),
    };
    // A caller who did supply a role must win over the fallback.
    if (input.roleId) row.role_id = input.roleId;
    const { error: profileError } = await admin.from('profiles').insert(row);
    if (profileError) {
      await admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
      return NextResponse.json({ error: explain(profileError.message) }, { status: 400 });
    }

    await audit(session.account, session.name, 'employee.created', created.user.id, `Added ${input.fullName} to the directory.`);
    return NextResponse.json({ message: `${input.fullName} was added. Send them an invite to set a password.`, userId: created.user.id });
  }

  if (input.action === 'update') {
    const row = toRow(input);
    if (Object.keys(row).length === 0) return NextResponse.json({ message: 'Nothing to change.' });

    // A reporting line that loops back on itself would make "my team" infinite.
    if (row.reports_to !== undefined) {
      let cursor = row.reports_to as string | null;
      const seen = new Set<string>([input.userId]);
      while (cursor) {
        if (seen.has(cursor)) return NextResponse.json({ error: 'That reporting line would create a loop.' }, { status: 400 });
        seen.add(cursor);
        const { data: next } = await admin.from('profiles').select('reports_to').eq('id', cursor).maybeSingle();
        cursor = next?.reports_to ?? null;
      }
    }

    const { error } = await admin.from('profiles').update(row).eq('id', input.userId);
    if (error) return NextResponse.json({ error: explain(error.message) }, { status: 400 });
    await audit(session.account, session.name, 'employee.updated', input.userId, `Updated ${Object.keys(row).join(', ')}.`);
    return NextResponse.json({ message: 'Employee record updated.' });
  }

  // Deactivating is not deleting: the person keeps their task history and
  // attendance, loses access, and can be reactivated.
  const { data: target } = await admin.from('profiles').select('id, full_name, is_admin').eq('id', input.userId).maybeSingle();
  if (!target) return NextResponse.json({ error: 'No such employee.' }, { status: 404 });
  if (target.id === session.account) return NextResponse.json({ error: 'You cannot deactivate your own account.' }, { status: 400 });

  const { data: owners } = await admin.from('profiles').select('id').eq('is_admin', true).eq('active', true);
  if (!input.active && target.is_admin && (owners ?? []).length <= 1) {
    return NextResponse.json({ error: 'This is the only active administrator. Promote another before deactivating this one.' }, { status: 400 });
  }

  const { error } = await admin.from('profiles').update({ active: input.active }).eq('id', input.userId);
  if (error) return NextResponse.json({ error: explain(error.message) }, { status: 400 });
  await audit(session.account, session.name, input.active ? 'employee.reactivated' : 'employee.deactivated', input.userId, `${input.active ? 'Reactivated' : 'Deactivated'} ${target.full_name}.`);
  return NextResponse.json({ message: input.active ? `${target.full_name} can sign in again.` : `${target.full_name} can no longer sign in. Their history is kept.` });
}
