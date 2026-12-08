import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { listBackups, signBackupDownload } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * List the bundles, or get a five-minute link to one.
 *
 * The link is what lets the partner system keep its copy: it asks with its
 * `backup:read` key, gets a URL, and pulls the file. The URL expires, and the
 * bundle records that a copy was taken.
 */
export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session || session.account?.startsWith('client:') || !session.isAdmin) {
    return NextResponse.json({ error: 'Administrator sign-in is required.' }, { status: 403 });
  }

  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const signed = await signBackupDownload(id);
    if (!signed) return NextResponse.json({ error: 'That bundle has no stored file.' }, { status: 404 });
    return NextResponse.json(signed);
  }

  const backups = await listBackups();
  return NextResponse.json({ backups });
}
