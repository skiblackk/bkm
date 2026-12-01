import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { runNotificationTick, dispatchOutbox, sendCheckoutReminders } from '@/lib/notify-dispatch';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The notification heartbeat.
 *
 * pg_cron calls this every minute, so delivery does not depend on anybody
 * having BKM open — which is the whole point, because the people who need
 * telling are usually the people who are not looking.
 *
 *   POST /api/notifications/dispatch            deliver queue + 16:00 reminder
 *
 * The scheduler's credential is read from the database, where it was generated,
 * rather than from a deployment variable. The two can drift — and a drift here
 * means every notification silently stops leaving the building, which is
 * exactly the failure this whole release exists to remove.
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

  return [process.env.BKM_JOB_SECRET, process.env.BKM_MONITOR_CRON_SECRET]
    .filter(Boolean)
    .some((expected) => expected === provided);
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({} as Record<string, unknown>));

  if (!(await jobAuthorised(request))) {
    const session = await getDemoSession();
    if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
    if (!session.isAdmin && !hasPermission(session, 'manage_attendance')) {
      return NextResponse.json({ error: 'Permission required: manage_attendance.' }, { status: 403 });
    }
  }

  try {
    if (body.ping === true) {
      const admin = createSupabaseAdminClient();
      const { count } = admin
        ? await admin.from('notification_outbox').select('id', { count: 'exact', head: true }).eq('status', 'pending')
        : { count: 0 };
      return NextResponse.json({ ok: true, pending: count ?? 0 });
    }

    if (body.reminder === true) {
      return NextResponse.json({ reminders: await sendCheckoutReminders(body.force === true) });
    }

    if (body.dispatchOnly === true) {
      return NextResponse.json({ dispatch: await dispatchOutbox(Number(body.limit ?? 60)) });
    }

    return NextResponse.json({ ok: true, ...(await runNotificationTick()) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The notification sweep failed.' }, { status: 503 });
  }
}
