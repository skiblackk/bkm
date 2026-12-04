/**
 * GET /api/admin/mail-status
 *
 * Which staff have a mailbox connected, and which need to reconnect.
 *
 * This is a deliberate, narrow disclosure. An administrator gets a *state* per
 * employee — connected / needs reconnect / never connected — and nothing else.
 * No email address, no provider account id, no message, no subject, no count of
 * mail. The brief says an employee's mail is never exposed to other staff or
 * admins without explicit authorisation, and "which mailboxes are healthy" is
 * operations data, not mail.
 *
 * It exists because the alternative is worse. Without it, the only way an admin
 * learns that an employee's token died is that employee complaining — and in
 * Testing mode that happens every seven days, to everyone.
 */

import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { listConnections } from '@/lib/mail/connections';
import { describeHealth } from '@/lib/mail/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Row = {
  staffId: string;
  name: string;
  role: string;
  /** 'none' | 'connected' | 'error' | 'revoked' */
  status: 'none' | 'connected' | 'error' | 'revoked';
  providers: string[];
  lastError: string | null;
};

export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });

  // Reading other people's connection *state* is a team-level operation, so it
  // rides on the existing team-management permission rather than a new one.
  const canSee =
    session.isAdmin ||
    hasPermission(session, 'manage_staff') ||
    hasPermission(session, 'view_team_attendance');
  if (!canSee) {
    return NextResponse.json({ error: 'Permission required to view team mail status.' }, { status: 403 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });

  const { data: profiles } = await admin
    .from('profiles')
    .select('id, full_name, email, roles(name)')
    .eq('active', true)
    .order('full_name');

  const rows: Row[] = [];
  for (const profile of profiles ?? []) {
    const roleRow = Array.isArray(profile.roles) ? profile.roles[0] : profile.roles;
    const role = (roleRow as { name?: string } | null)?.name ?? 'Unassigned';

    // listConnections scopes by profile id, so no cross-user read is possible
    // even here: we call it once per person, explicitly.
    const connections = await listConnections(profile.id);
    const healthy = connections.filter((connection) => describeHealth(connection).status === 'connected');
    const broken = connections.filter((connection) => describeHealth(connection).needsReconnect);

    let status: Row['status'] = 'none';
    if (healthy.length > 0) status = 'connected';
    else if (broken.length > 0) status = 'error';
    else if (connections.length > 0) status = 'revoked';

    rows.push({
      staffId: profile.id,
      name: profile.full_name ?? profile.email ?? 'Unnamed',
      role,
      status,
      // Provider names only — never the address on the mailbox.
      providers: Array.from(new Set(connections.map((connection) => connection.provider))),
      lastError: broken[0]?.lastError ?? null,
    });
  }

  const connected = rows.filter((row) => row.status === 'connected').length;
  const needsReconnect = rows.filter((row) => row.status === 'error').length;

  return NextResponse.json({
    staff: rows,
    summary: {
      staff: rows.length,
      connected,
      needsReconnect,
      notConnected: rows.filter((row) => row.status === 'none').length,
    },
    // Stated in the payload so the UI cannot accidentally imply more.
    visibility: 'Connection state only. Mailbox addresses and message content are never returned here.',
  });
}
