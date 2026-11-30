import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { agentPlusAlertUrl, agentPlusConfigured } from '@/lib/agentplus-alerts';

export const dynamic = 'force-dynamic';

/**
 * Proof of life for the BKM -> AgentPlus bridge, for the person who set it up.
 *
 * Three questions, answered in order:
 *   1. is BKM configured to alert at all          (BKM_ALERT_SECRET present)
 *   2. does AgentPlus accept BKM's credentials    (GET /api/bkm/alerts there)
 *   3. has AgentPlus stored anything from BKM     (last ten stored alerts)
 *
 * It only reads; it never sends a test alert, so opening it cannot ring bells.
 */
export async function GET() {
  const configured = agentPlusConfigured();
  const target = agentPlusAlertUrl();

  let agentplus: { reachable: boolean; accepted: boolean; status?: number; recent?: unknown[]; detail?: string } = {
    reachable: false,
    accepted: false,
  };

  if (configured) {
    const secret = process.env.BKM_ALERT_SECRET as string;
    const statusKey = createHash('sha256').update(`status:${secret}`).digest('hex');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(target, { headers: { 'x-bkm-status': statusKey }, cache: 'no-store', signal: controller.signal });
      const body = (await response.json().catch(() => ({}))) as { recent?: unknown[]; error?: string };
      agentplus = {
        reachable: true,
        accepted: response.ok,
        status: response.status,
        recent: body.recent ?? [],
        detail: body.error,
      };
    } catch (error) {
      agentplus = { reachable: false, accepted: false, detail: error instanceof Error ? error.message : 'AgentPlus did not answer.' };
    } finally {
      clearTimeout(timer);
    }
  }

  const client = createSupabaseAdminClient();
  let deliveries: unknown[] = [];
  if (client) {
    const { data } = await client
      .from('agentplus_alert_log')
      .select('check_key, severity, event, status, response_code, created_at')
      .order('created_at', { ascending: false })
      .limit(10);
    deliveries = data ?? [];
  }

  return NextResponse.json({
    configured,
    agentplusUrl: configured ? target : null,
    agentplus,
    lastDeliveries: deliveries,
    healthy: configured && agentplus.accepted,
  });
}
