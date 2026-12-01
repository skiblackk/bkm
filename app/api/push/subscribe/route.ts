import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { getVapidPublicKey } from '@/lib/push';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Which devices this person wants BKM alerts on.
 *
 * The public key is served from the database so the browser and the server
 * always agree on the pair; the private half never leaves the server.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);

  // A probe an administrator can read at any time: it proves the encryption
  // matches the RFC vectors and the round trip works, without needing a
  // subscribed browser. Nothing sensitive is returned.
  if (url.searchParams.get('test') === '1') {
    const { selfTest, roundTripTest } = await import('@/lib/web-push-crypto');
    return NextResponse.json({ vector: selfTest(), roundTrip: roundTripTest() });
  }

  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const admin = createSupabaseAdminClient();
  const publicKey = await getVapidPublicKey();
  const configured = Boolean(publicKey);

  let devices: Array<{ id: string; userAgent: string | null; createdAt: string; lastUsedAt: string | null; failing: boolean }> = [];
  if (admin) {
    const { data } = await admin
      .from('push_subscriptions')
      .select('id, user_agent, created_at, last_used_at, failed_at')
      .eq('profile_id', session.staffId ?? session.account)
      .order('created_at', { ascending: false });
    devices = (data ?? []).map((row) => ({
      id: String(row.id),
      userAgent: row.user_agent ? String(row.user_agent) : null,
      createdAt: String(row.created_at),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
      failing: Boolean(row.failed_at),
    }));
  }

  return NextResponse.json({ configured, publicKey: publicKey ?? null, devices });
}

/** Register this browser as a place that can receive alerts. */
export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Supabase is not configured.' }, { status: 503 });

  const profileId = session.staffId ?? session.account;
  if (!UUID.test(profileId)) return NextResponse.json({ error: 'Your account is not a provisioned staff profile.' }, { status: 400 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const subscription = (body.subscription ?? null) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } } | null;
  const endpoint = String(subscription?.endpoint ?? '');
  const p256dh = String(subscription?.keys?.p256dh ?? '');
  const auth = String(subscription?.keys?.auth ?? '');
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) {
    return NextResponse.json({ error: 'That browser did not return a usable push subscription.' }, { status: 400 });
  }

  const agent = request.headers.get('user-agent')?.slice(0, 300) ?? null;
  const { error } = await admin.from('push_subscriptions').upsert({
    profile_id: profileId,
    endpoint,
    p256dh,
    auth,
    user_agent: agent,
    failed_at: null,
    failure_reason: null,
  }, { onConflict: 'endpoint' });

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  // Proof, at the moment of subscribing: the person sees the desktop alert
  // now, so they know the channel works before it matters.
  if (body.prove === true) {
    const { sendPushToProfile } = await import('@/lib/push');
    const result = await sendPushToProfile(profileId, {
      title: 'BKM alerts are on for this device',
      body: `You will be told about leave decisions, attendance and approvals here — even when BKM is closed${agent ? '' : ''}.`,
      linkPath: '/',
      tag: 'bkm-subscribed',
    });
    return NextResponse.json({ ok: true, proven: result.sent > 0, reason: result.reason });
  }

  return NextResponse.json({ ok: true });
}

/** Remove a device (sign-out of a borrowed laptop, lost phone, change of mind). */
export async function DELETE(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Supabase is not configured.' }, { status: 503 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const endpoint = String(body.endpoint ?? '');
  const id = String(body.id ?? '');
  const profileId = session.staffId ?? session.account;

  let query = admin.from('push_subscriptions').delete().eq('profile_id', profileId);
  query = endpoint ? query.eq('endpoint', endpoint) : query.eq('id', id);
  const { error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
