import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getDemoSession } from '@/lib/auth';
import { closeStaffSession } from '@/lib/staff-activity';

/**
 * Signing out ends the working day.
 *
 * The workspace asks for a check-out before it calls this, but the browser is
 * not the boundary: a replayed request, a stale tab or a direct call would
 * otherwise leave an open session behind and the administrator's "on duty" list
 * would be wrong. The session is closed here, server-side, whatever route the
 * sign-out came through.
 */
export async function POST() {
  const session = await getDemoSession();
  if (session) {
    await closeStaffSession({ session, kind: 'signed_out', note: 'Signed out' }).catch(() => undefined);
  }
  const supabase = await createSupabaseServerClient();
  if (supabase) await supabase.auth.signOut();
  return NextResponse.json({ ok: true });
}
