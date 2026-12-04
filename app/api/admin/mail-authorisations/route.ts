/**
 * POST /api/admin/mail-authorisations    { staffId, emailAddress, provider?, reason? }
 * GET  /api/admin/mail-authorisations?staffId=...
 * POST /api/admin/mail-authorisations   { remove: id }
 *
 * Administrators authorise a specific mailbox address for a specific person.
 *
 * This exists because BKM staff sign in with one address and mail from another:
 * six of fourteen have an @benkimassociates.co.ke login and a personal Gmail.
 * A rule that said "the mailbox must equal the login" would lock them out of
 * their own mail, so the rule is "the mailbox must be yours, and an
 * administrator can say what 'yours' means."
 *
 * Every write is audited with the administrator's name, because this is the one
 * place where one person widens another person's access to a mailbox.
 */

import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { recordMailActivity } from '@/lib/mail/connections';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireAdmin(isAdmin: boolean) {
  if (!isAdmin) {
    return NextResponse.json(
      { error: 'Only an administrator can authorise a mailbox for another person.' },
      { status: 403 },
    );
  }
  return null;
}

export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  const denied = requireAdmin(session.isAdmin);
  if (denied) return denied;

  const staffId = new URL(request.url).searchParams.get('staffId');
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });

  let query = admin
    .from('mail_authorised_addresses')
    .select('id, profile_id, email_address, provider, reason, created_at, revoked_at')
    .order('created_at', { ascending: false })
    .limit(200);
  if (staffId) query = query.eq('profile_id', staffId);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ authorisations: data ?? [] });
}

export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  const denied = requireAdmin(session.isAdmin);
  if (denied) return denied;

  const body = (await request.json().catch(() => ({}))) as {
    staffId?: string;
    emailAddress?: string;
    provider?: string;
    reason?: string;
    remove?: string;
  };

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });

  // Revoke: soft delete, so the history of who was allowed to attach what survives.
  if (body.remove) {
    const { error } = await admin
      .from('mail_authorised_addresses')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', body.remove);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await recordMailActivity({
      profileId: session.staffId ?? session.account,
      action: 'mail_authorisation_revoked',
      targetRef: body.remove,
      detail: 'An administrator withdrew a mailbox authorisation.',
      request,
    }).catch(() => undefined);
    return NextResponse.json({ message: 'Authorisation withdrawn.' });
  }

  if (!body.staffId) return NextResponse.json({ error: 'Choose the person this mailbox belongs to.' }, { status: 400 });
  const email = (body.emailAddress ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) return NextResponse.json({ error: 'Enter a valid mailbox address.' }, { status: 400 });

  const provider = body.provider === 'google' || body.provider === 'microsoft' ? body.provider : 'any';

  // Refuse to authorise a mailbox that is already somebody else's connected
  // mailbox. Without this, an administrator could hand one person's live
  // mailbox to another, which the brief forbids.
  const { data: taken } = await admin
    .from('mail_connections')
    .select('id, profile_id, email_address')
    .ilike('email_address', email)
    .neq('status', 'revoked_by_user')
    .maybeSingle();
  if (taken && taken.profile_id !== body.staffId) {
    return NextResponse.json(
      { error: 'That mailbox is already connected to another employee. Disconnect it there first.' },
      { status: 409 },
    );
  }

  // The uniqueness rule is a *partial* index (live rows only), so Postgres will
  // not accept it as an ON CONFLICT target. Re-authorising an address therefore
  // has to be an explicit read-then-write rather than an upsert.
  const { data: existing } = await admin
    .from('mail_authorised_addresses')
    .select('id')
    .eq('profile_id', body.staffId)
    .eq('email_address', email)
    .is('revoked_at', null)
    .maybeSingle();

  const row = {
    profile_id: body.staffId,
    email_address: email,
    provider,
    authorised_by: session.staffId ?? session.account,
    reason: (body.reason ?? '').slice(0, 300) || null,
  };

  const write = existing
    ? admin.from('mail_authorised_addresses').update(row).eq('id', existing.id)
    : admin.from('mail_authorised_addresses').insert(row);

  const { data, error } = await write
    .select('id, profile_id, email_address, provider, created_at')
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await recordMailActivity({
    profileId: session.staffId ?? session.account,
    action: 'mail_authorised',
    targetRef: email,
    detail: `An administrator authorised ${email} for staff ${body.staffId}.`,
    request,
  }).catch(() => undefined);

  return NextResponse.json({ authorisation: data, message: `${email} may now be connected by that person.` });
}
