import { NextResponse } from 'next/server';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { logDelivery, sendAlert, type AlertSeverity, type BkmAlert } from '@/lib/agentplus-alerts';

export const dynamic = 'force-dynamic';

/**
 * One fact from elsewhere in BKM, handed straight to AgentPlus.
 *
 * The periodic sweep in `lib/bkm-monitor.ts` covers the slow, business-level
 * conditions. This route is for things that just happened and are worth a
 * notification immediately — a failed webhook run, a quotation that could not
 * be emailed, a login burst. Callers must already be signed in with audit
 * access, so it is not a public relay to AgentPlus.
 *
 *   POST /api/bridge
 *   { event, severity, title, message, fingerprint, details }
 */
export async function POST(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!hasPermission(session, 'send_messages')) return NextResponse.json({ error: 'Notification access is required.' }, { status: 403 });

  let input: Record<string, unknown>;
  try {
    input = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }

  const event = String(input.event ?? '').trim().slice(0, 80);
  const title = String(input.title ?? '').trim().slice(0, 200);
  const message = String(input.message ?? '').trim().slice(0, 500);
  if (!event || !title) return NextResponse.json({ error: 'event and title are required.' }, { status: 400 });

  const severity: AlertSeverity = input.severity === 'critical' ? 'critical' : input.severity === 'warning' ? 'warning' : 'info';
  const alert: BkmAlert = {
    event,
    severity,
    title,
    message,
    fingerprint: String(input.fingerprint ?? `${event}:${session.account}`).slice(0, 120),
    details: {
      raisedBy: session.name,
      source: 'bkm/api/bridge',
      ...(typeof input.details === 'object' && input.details ? (input.details as Record<string, unknown>) : {}),
    },
  };

  const delivery = await sendAlert(alert);
  await logDelivery(`relay:${event}`, alert, delivery);
  return NextResponse.json(delivery, { status: delivery.status === 'failed' ? 502 : 202 });
}
