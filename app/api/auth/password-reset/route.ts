import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { issueResetToken } from '@/lib/password-reset';
import { sendResetLinkEmail } from '@/lib/password-reset-email';

/**
 * Request a password reset.
 *
 * Returns the same sentence whether or not the address has an account here.
 * Anything else turns the sign-in screen into a staff directory: type an
 * address, learn from the answer whether that person works at BKM.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email ?? '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid work email address.' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'Authentication is not configured.' }, { status: 503 });

  const said = { message: 'If that address has an account here, a reset link is on its way.' };

  /* Look the person up by address. listUsers is paged, but a firm of this size
   * fits in one page; if that ever stops being true the loop below still walks
   * the pages rather than silently missing the account at the end. */
  let userId: string | null = null;
  let fullName = '';
  for (let page = 1; page <= 20 && !userId; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) {
      console.error('[password-reset] user lookup failed:', error.message);
      break;
    }
    const match = (data?.users ?? []).find((user) => String(user.email ?? '').toLowerCase() === email);
    if (match) {
      userId = match.id;
      fullName = String((match.user_metadata as { full_name?: string } | null)?.full_name ?? '');
    }
    if (!data?.users?.length || data.users.length < 200) break;
  }

  /* No account: answer exactly as if there were one, and stop. */
  if (!userId) return NextResponse.json(said);

  const issued = await issueResetToken(userId);
  if (!issued) {
    return NextResponse.json(
      { error: 'A reset link could not be created right now. Ask the administrator to reset your password.' },
      { status: 503 },
    );
  }

  const origin = new URL(request.url).origin;
  const link = `${origin}/reset-password?token=${encodeURIComponent(issued.token)}`;
  const delivery = await sendResetLinkEmail({ to: email, fullName, link });

  if (!delivery.ok) {
    /* The link exists but nobody received it. Say so plainly and log the
     * reason; a quiet "check your inbox" over a failed send is the exact bug
     * this flow was built to avoid. */
    console.error('[password-reset] delivery failed:', delivery.reason);
    return NextResponse.json(
      { error: 'The reset email could not be sent. Ask the administrator to reset your password from the admin console.' },
      { status: 503 },
    );
  }

  return NextResponse.json(said);
}
