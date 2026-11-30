import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { monitorInBackground } from '@/lib/bkm-monitor';

/**
 * Signed-in check, and the heartbeat that keeps the BKM -> AgentPlus bridge
 * alive without a second scheduler to remember.
 *
 * Every signed-in page view refreshes this route. One sweep runs at most every
 * fifteen minutes, guarded in-process; on serverless that means one per warm
 * instance, which is exactly the "somebody is using BKM right now" scope the
 * monitor needs. The scheduled sweep in /api/monitor exists for quiet hours,
 * when nobody is around to trigger this.
 */
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
let lastSweep = 0;

export async function GET() {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ session: null }, { status: 401 });

  if (Date.now() - lastSweep > SWEEP_INTERVAL_MS) {
    lastSweep = Date.now();
    monitorInBackground();
  }

  return NextResponse.json({ session });
}
