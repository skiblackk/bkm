import { NextResponse } from 'next/server';
import { authenticateBridgeKey, listBackups, requireBridgeAccess, signBackupDownload } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * List the bundles, or get a five-minute link to one.
 *
 * The link is what lets the partner system keep its copy: it asks with a
 * `backup:download` key, gets a URL, and pulls the file. The URL expires, and
 * the bundle records that a copy was taken.
 *
 * Two callers, deliberately:
 *   - an administrator signed in to BKM, who uses the panel;
 *   - a partner system holding a bridge key.
 *
 * The key path was missing, which made `backup:read` a scope nothing outside
 * could use: the partner was told its key was right and then refused by a
 * check that only knew about browser sessions. A key that cannot do the one
 * thing the handover document tells the partner to do is worse than no key.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id');

  /* A browser session must hold `manage_system_bridge`; a partner key must hold
   * `backup:download`. Listing every backup bundle — when each was taken and
   * what each hash is — is not something every administrator needs to see. */
  const access = await requireBridgeAccess();
  const isGrantedPerson = access.ok;

  if (!isGrantedPerson) {
    const raw = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? request.headers.get('x-bkm-bridge-key');
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
    const auth = await authenticateBridgeKey(raw, 'backup:download', ip);
    // One response for every failure mode — unknown, revoked, wrong scope — so
    // the answer cannot be used to learn whether a key was ever real.
    if (!auth) return NextResponse.json({ error: 'Not authorised.' }, { status: 401 });
  }

  if (id) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'That is not a bundle reference.' }, { status: 400 });
    }
    const signed = await signBackupDownload(id);
    if (!signed) return NextResponse.json({ error: 'That bundle has no stored file.' }, { status: 404 });
    return NextResponse.json({ ...signed, restoreWith: 'gunzip the file, then POST each table to /restore' });
  }

  const backups = await listBackups();
  return NextResponse.json({ backups });
}
