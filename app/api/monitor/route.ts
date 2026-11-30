import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { runChecks, runMonitorAndSend } from '@/lib/bkm-monitor';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Cron secret for the scheduled sweep. Absent means only a signed-in admin may sweep. */
function cronAuthorised(request: Request) {
  const expected = process.env.BKM_MONITOR_CRON_SECRET;
  if (!expected) return false;
  const header = request.headers.get('x-bkm-cron');
  const bearer = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return header === expected || bearer === expected;
}

async function adminSession() {
  const session = await getDemoSession();
  if (!session) return { error: NextResponse.json({ error: 'Sign in is required.' }, { status: 401 }) } as const;
  if (!hasPermission(session, 'view_audit_logs')) return { error: NextResponse.json({ error: 'Audit-log access is required.' }, { status: 403 }) } as const;
  return { session } as const;
}

/** Current health, read-only: what a person sees when they open the monitor. */
export async function GET() {
  const access = await adminSession();
  if ('error' in access) return access.error;
  try {
    const checks = await runChecks();
    return NextResponse.json({
      healthy: checks.every((check) => check.state === 'ok'),
      bridged: Boolean(process.env.BKM_ALERT_SECRET && process.env.AGENTPLUS_ALERT_URL),
      checks,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Monitor failed.' }, { status: 503 });
  }
}

/** The sweep: check, then send only what changed to AgentPlus. */
export async function POST(request: Request) {
  const fromCron = cronAuthorised(request);
  if (!fromCron) {
    const access = await adminSession();
    if ('error' in access) return access.error;
  }
  try {
    const result = await runMonitorAndSend();
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Monitor failed.' }, { status: 503 });
  }
}
