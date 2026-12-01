import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { unlockStaffSession } from '@/lib/staff-activity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Re-verify the password and clear the idle lock.
 *
 * The lock itself is recorded by /api/staff (action=lock) and by the passage of
 * time; this is the only way out of it. Signing in again through
 * /api/auth/login is deliberately not enough to unlock: on a shared machine the
 * next person must not be able to resume someone else's session by logging
 * themselves in, and the person who owns the session is the one who should
 * prove it.
 */
export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const password = String(body.password ?? '');
  const email = session.email ?? '';
  if (!password) return NextResponse.json({ error: 'Enter your password to unlock.' }, { status: 400 });
  if (!email) return NextResponse.json({ error: 'This account has no email on file, so it cannot be re-verified here. Sign out and sign in again.' }, { status: 400 });

  try {
    // Verify against Supabase with a throwaway client so the verification cannot
    // disturb the session cookie the browser is holding.
    const { createClient } = await import('@supabase/supabase-js');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });

    const verifier = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await verifier.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      return NextResponse.json({ error: 'That password was not accepted.' }, { status: 401 });
    }
    if (data.user.id !== session.account) {
      return NextResponse.json({ error: 'Those credentials belong to a different account.' }, { status: 403 });
    }

    const cleared = await unlockStaffSession(session);
    if (!cleared) return NextResponse.json({ error: 'The session could not be unlocked. Sign out and back in.' }, { status: 503 });

    return NextResponse.json({ ok: true, unlockedAt: new Date().toISOString() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unlock failed.' }, { status: 500 });
  }
}
