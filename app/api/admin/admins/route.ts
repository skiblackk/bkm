import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RosterRow = {
  profile_id: string;
  full_name: string | null;
  email: string | null;
  role_name: string | null;
  is_admin: boolean;
  active: boolean;
  is_owner: boolean;
  created_at: string;
};

/**
 * Who holds administrator access, and who may grant it.
 *
 * The database decides all three facts: who is the owner, how many invited
 * seats exist, and whether the caller is allowed to change them. This route is
 * a thin, honest window onto that — a permission check written twice is a
 * permission check that can disagree with itself.
 */
async function roster() {
  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error('Supabase is not configured.');
  const [{ data, error }, { data: owner }] = await Promise.all([
    admin.rpc('bkm_admin_roster'),
    admin.rpc('bkm_break_glass_user_id'),
  ]);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as RosterRow[], ownerId: owner ? String(owner) : null };
}

export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });
  if (!session.isAdmin) return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });

  try {
    const { rows, ownerId } = await roster();
    const admin = createSupabaseAdminClient();
    const { data: staffRows } = admin
      ? await admin.from('profiles').select('id, full_name, email, is_admin, active, roles(name)').eq('active', true).order('full_name')
      : { data: [] as Array<Record<string, unknown>> };

    const seatIds = new Set(rows.filter((row) => row.is_admin).map((row) => row.profile_id));
    const candidates = (staffRows ?? [])
      .filter((row) => !seatIds.has(String(row.id)))
      .map((row) => ({
        profileId: String(row.id),
        fullName: String(row.full_name ?? ''),
        email: String(row.email ?? ''),
      }));

    const invited = rows.filter((row) => row.is_admin && row.profile_id !== ownerId);
    return NextResponse.json({
      roster: {
        seats: rows.map((row) => ({
          profileId: row.profile_id,
          fullName: row.full_name ?? '',
          email: row.email ?? '',
          roleName: row.role_name ?? '',
          isAdmin: row.is_admin,
          active: row.active,
          isOwner: row.is_owner,
          grantedAt: row.created_at,
        })),
        limit: 3,
        used: invited.length,
        canManage: session.staffId === ownerId || session.account === ownerId,
        isOwner: session.staffId === ownerId || session.account === ownerId,
      },
      candidates,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The roster could not be loaded.' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });
  if (!session.isAdmin) return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const profileId = String(body.profileId ?? '');
  const enable = body.enable === true;
  if (!UUID.test(profileId)) return NextResponse.json({ error: 'Choose a staff member.' }, { status: 400 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Supabase is not configured.' }, { status: 503 });

  const actor = session.staffId ?? session.account;
  const { data, error } = await admin.rpc('bkm_set_admin_access', {
    p_actor: actor,
    p_target: profileId,
    p_enable: enable,
    p_reason: body.reason ? String(body.reason).slice(0, 300) : null,
  });

  if (error) return NextResponse.json({ error: error.message }, { status: 403 });

  // A person cannot be an administrator and not know it.
  const { data: person } = await admin.from('profiles').select('full_name, email').eq('id', profileId).maybeSingle();
  const result = (data ?? {}) as { seatsUsed?: number; seatLimit?: number };
  await admin.from('notifications').insert({
    recipient_id: profileId,
    category: 'access',
    priority: 'high',
    title: enable ? 'You now have administrator access in BKM' : 'Your administrator access was removed',
    body: enable
      ? `${session.name} granted you administrator access. You can now approve leave, manage attendance and receive critical alerts.`
      : `${session.name} removed your administrator access. Your workspace and personal records are unchanged.`,
    link_path: '/admin',
    related_type: 'access',
  }).then(() => undefined, () => undefined);

  return NextResponse.json({
    ok: true,
    message: enable
      ? `${person?.full_name ?? 'That person'} can now act as an administrator (${result.seatsUsed ?? 0}/${result.seatLimit ?? 3} invited seats).`
      : `${person?.full_name ?? 'That person'} no longer has administrator access.`,
  });
}
