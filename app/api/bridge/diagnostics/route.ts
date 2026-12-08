import { NextResponse } from 'next/server';
import { authenticateBridgeKey, recordDiagnostics, type DiagnosticsReport } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/bridge/diagnostics
 *
 * The partner system pushes what it found wrong. Authenticated by bridge key, not
 * by session: AgentPlus is a system, and giving it a staff login would give it a
 * staff member's reach for the sake of one write.
 *
 * Nothing here is reachable by a client, because a client has neither a session
 * that passes nor a key.
 */
export async function POST(request: Request) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
  const key = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? request.headers.get('x-bkm-bridge-key');
  const auth = await authenticateBridgeKey(key, 'diagnostics:write', ip);
  // One response for every failure mode: unknown key, revoked key, wrong scope.
  // Telling them apart only helps someone probing.
  if (!auth) return NextResponse.json({ error: 'Not authorised.' }, { status: 401 });

  const report = await request.json().catch(() => null) as DiagnosticsReport | null;
  if (!report || !Array.isArray(report.issues)) {
    return NextResponse.json({ error: 'Expected { issues: [...] , summary?: {...} }.' }, { status: 400 });
  }
  if (report.issues.length > 200) {
    return NextResponse.json({ error: 'Send at most 200 issues per report.' }, { status: 400 });
  }

  try {
    const stored = await recordDiagnostics(report);
    return NextResponse.json({ accepted: true, ...stored }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The report could not be stored.' }, { status: 500 });
  }
}
