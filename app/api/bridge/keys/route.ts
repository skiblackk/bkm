import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { createBridgeKey, listBridgeKeys, revokeBridgeKey } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The bridge key: issue, list, revoke.
 *
 * Administrator only, and the check is the first thing that happens — before the
 * body is read, before a key is generated. A client session reaching this route
 * gets a 403 and learns nothing about whether the bridge exists.
 */
async function requireAdmin() {
  const session = await getDemoSession();
  // A client account is a client account whatever permissions its role carries:
  // the bridge is never part of what a client is allowed to know about.
  if (!session || session.account?.startsWith('client:') || !session.isAdmin) {
    return { error: NextResponse.json({ error: 'Administrator sign-in is required.' }, { status: 403 }) } as const;
  }
  return { session } as const;
}

export async function GET() {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;
  return NextResponse.json({ keys: await listBridgeKeys() });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;

  const body = await request.json().catch(() => ({})) as { label?: string };
  try {
    const created = await createBridgeKey(body.label ?? 'AgentPlus system', auth.session.staffId ?? null);
    // The key leaves the server exactly once, here. It is not stored anywhere
    // recoverable, so the screen must show it now or it is gone.
    return NextResponse.json({
      key: created.key,
      record: created.record,
      notice: 'Copy this key now. It is stored only as a hash and cannot be shown again.',
    }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The key could not be created.' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id) return NextResponse.json({ error: 'Which key?' }, { status: 400 });
  await revokeBridgeKey(id, auth.session.staffId ?? null);
  return NextResponse.json({ revoked: true });
}
