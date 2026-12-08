import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { buildBackup, storeBackup } from '@/lib/bridge';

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
  const session = await getDemoSession();
  if (!session || session.account?.startsWith('client:') || !session.isAdmin) {
    return NextResponse.json({ error: 'Administrator sign-in is required.' }, { status: 403 });
  }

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
