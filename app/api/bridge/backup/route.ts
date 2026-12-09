import { NextResponse } from 'next/server';
import { buildBackup, requireBridgeAccess, storeBackup } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Take a backup now.
 *
 * Administrator only. Deliberately not on a schedule yet: a bundle built from a
 * 60-second function has limits (see `incomplete` in the manifest), and those
 * limits should be read once by a person before the thing runs nightly and
 * everyone assumes it is complete.
 */
export async function POST(request: Request) {
  /* Taking a copy of the entire database is the single most consequential thing
   * this system can do. It is behind `manage_system_bridge`, not `isAdmin`. */
  const access = await requireBridgeAccess();
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const session = access.session;

  const body = await request.json().catch(() => ({})) as { reason?: string };
  try {
    const { bundle, manifest } = await buildBackup();
    const stored = await storeBackup(bundle, manifest, session.staffId ?? null, body.reason ?? null);
    return NextResponse.json({
      id: stored.row.id,
      createdAt: stored.row.created_at,
      tables: stTables(manifest, stored.row),
      rows: manifest.rowCount,
      bytes: stored.compressed,
      sha256: stored.sha256,
      incomplete: manifest.incomplete,
      notice: manifest.incomplete.length
        ? 'The bundle was written, but read the "incomplete" list before treating it as a full backup.'
        : 'Complete bundle written.',
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The backup could not be built.' }, { status: 500 });
  }
}

function stTables(manifest: { tables: unknown[] }, row: { table_count?: unknown }) {
  return (row.table_count as number | undefined) ?? manifest.tables.length;
}
