import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { authenticateBridgeKey, requireBridgeAccess, summariseDiagnostics, type IncomingIssue } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/bridge/summary?days=7
 *
 * What to tackle, in order.
 *
 * Two audiences read this: the partner system, which folds it into its own report,
 * and the administrator screen, which shows the same list. The ordering — severity
 * first, then how often it happened — is the whole point; a flat list of forty
 * issues is not a summary.
 *
 * Key-authenticated for the partner. An administrator session is also accepted so
 * the screen does not need a key to read the same answer.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? '7') || 7, 1), 90);

  const key = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? request.headers.get('x-bkm-bridge-key');
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;

  /* Two callers, one rule each.
   *
   * The partner system presents a key. A person presents a session — and that
   * session must hold `manage_system_bridge`, not merely `isAdmin`. This route
   * used to accept any administrator, which meant the operational error feed of
   * the whole company was readable by anyone who could run the workspace. */
  let authorised = Boolean(await authenticateBridgeKey(key, 'backup:read', ip));
  if (!authorised) {
    const access = await requireBridgeAccess();
    authorised = access.ok;
  }
  if (!authorised) return NextResponse.json({ error: 'Not authorised.' }, { status: 401 });

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The database is not configured.' }, { status: 503 });

  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data } = await admin
    .from('bridge_diagnostics')
    .select('reported_at, source, summary, issues')
    .gte('reported_at', since)
    .order('reported_at', { ascending: false })
    .limit(200);

  const rows = (data ?? []) as Array<{ reported_at: string; source: string; summary: Record<string, unknown>; issues: IncomingIssue[] }>;
  const prioritised = summariseDiagnostics(rows);

  const counts = { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>;
  for (const issue of prioritised) counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;

  return NextResponse.json({
    windowDays: days,
    reports: rows.length,
    lastReportAt: rows[0]?.reported_at ?? null,
    counts,
    // The first three are what someone should actually open on Monday.
    tackleFirst: prioritised.slice(0, 3),
    issues: prioritised,
  });
}
