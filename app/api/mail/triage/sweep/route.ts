import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { runTriageSweep } from '@/lib/mail/triage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/mail/triage/sweep
 *
 * Called by the scheduler. Not by a browser: it acts across every mailbox, so a
 * signed-in session must never be able to trigger it.
 *
 * Auth follows the same pattern as the notification heartbeat — the credential
 * lives in the database, generated there, so a redeploy cannot silently leave
 * the job unable to authenticate.
 */
async function jobAuthorised(request: Request) {
  const provided = request.headers.get('x-bkm-job')
    ?? request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    ?? null;
  if (!provided) return false;

  const admin = createSupabaseAdminClient();
  if (admin) {
    const { data } = await admin.rpc('bkm_job_secret');
    if (typeof data === 'string' && data.length > 20 && data === provided) return true;
  }
  const fallback = process.env.BKM_JOB_SECRET;
  return Boolean(fallback && fallback.length > 20 && fallback === provided);
}

export async function POST(request: Request) {
  if (!(await jobAuthorised(request))) {
    return NextResponse.json({ error: 'Not authorised.' }, { status: 401 });
  }

  const started = Date.now();
  const result = await runTriageSweep();
  return NextResponse.json({
    ...result,
    durationMs: Date.now() - started,
    // Said plainly, because a run that stopped early looks identical to a run
    // that found nothing when only the counts are reported.
    note: result.budgetExhausted
      ? 'Stopped early: the per-run model budget was reached. Remaining mail is picked up on the next run.'
      : null,
  });
}
