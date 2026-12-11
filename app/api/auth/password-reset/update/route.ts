import { NextResponse } from 'next/server';
import { verifyResetToken, spendTokenAndSetPassword } from '@/lib/password-reset';

/**
 * Set a new password from a reset link.
 *
 * Two ways in, because two channels deliver links:
 *
 *  - `token` in the body: a link this application minted and signed, sent from
 *    the firm's own mailbox. Verified against the HMAC and the nonce row.
 *  - an active Supabase session: the Supabase template link, which arrives as a
 *    session through /auth/callback. This is the fallback channel, so it has to
 *    keep working.
 *
 * Either way the password is the only thing the caller supplies about the
 * account — there is no way to name somebody else in the request.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const password = String(body.password ?? '');
  const confirmPassword = String(body.confirmPassword ?? '');
  const token = String(body.token ?? '');

  if (password.length < 8) return NextResponse.json({ error: 'Use at least 8 characters.' }, { status: 422 });
  if (password !== confirmPassword) return NextResponse.json({ error: 'The two passwords do not match.' }, { status: 422 });
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return NextResponse.json({ error: 'Include at least one letter and one number.' }, { status: 422 });
  }

  if (token) {
    const checked = await verifyResetToken(token);
    if (!checked.ok) {
      const message = checked.reason === 'expired'
        ? 'This link has expired. Request a new one from the sign-in screen.'
        : checked.reason === 'spent'
          ? 'This link has already been used. If you did not change your password, ask the administrator to reset it.'
          : 'This link is not valid. Request a new one from the sign-in screen.';
      return NextResponse.json({ error: message }, { status: 401 });
    }
    const parts = token.split('.');
    const result = await spendTokenAndSetPassword(checked.userId, parts[2], password);
    if (!result.ok) return NextResponse.json({ error: result.message }, { status: 503 });
    return NextResponse.json({ message: 'Password changed.' });
  }

  /* Fallback: a Supabase-issued session from the template link. */
  const { createSupabaseServerClient } = await import('@/lib/supabase/server');
  const supabase = await createSupabaseServerClient();
  if (!supabase) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    return NextResponse.json(
      { error: 'This reset link has expired or was already used. Request a new one from the sign-in screen.' },
      { status: 401 },
    );
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    console.error('[password-reset] update failed:', error.message);
    return NextResponse.json({ error: 'The password could not be changed. Request a new reset link.' }, { status: 503 });
  }
  await supabase.auth.signOut({ scope: 'others' }).catch(() => undefined);
  return NextResponse.json({ message: 'Password changed.' });
}
