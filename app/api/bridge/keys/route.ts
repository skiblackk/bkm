import { NextResponse } from 'next/server';
import { createBridgeKey, listBridgeKeys, requireBridgeAccess, revokeBridgeKey } from '@/lib/bridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The bridge key: issue, list, revoke.
 *
 * Administrator only, and the check is the first thing that happens — before the
 * body is read, before a key is generated. A client session reaching this route
 * gets a 403 and learns nothing about whether the bridge exists.
 */
/**
 * One guard for the whole bridge, defined in `lib/bridge.ts`.
 *
 * This file used to carry its own check — `isAdmin`, nothing more. That was a
 * second definition of the same rule and the two could drift; worse, `isAdmin`
 * was the wrong rule. `manage_system_bridge` is the right one.
 */
async function guard() {
  const access = await requireBridgeAccess();
  if (!access.ok) {
    return { error: NextResponse.json({ error: access.error }, { status: access.status }) } as const;
  }
  return { session: access.session } as const;
}

export async function GET() {
  const auth = await guard();
  if ('error' in auth) return auth.error;
  return NextResponse.json({ keys: await listBridgeKeys() });
}

export async function POST(request: Request) {
  const auth = await guard();
  if ('error' in auth) return auth.error;

  const body = await request.json().catch(() => ({})) as { label?: string };
  /* The label is the only thing a person will have to recognise this key by six
   * months from now, so a vague one is refused rather than defaulted. During
   * testing three proof keys were issued as "E2E proof key" and the panel then
   * showed four rows where one was expected. */
  const label = (body.label ?? '').trim();
  if (label.length < 4) {
    return NextResponse.json({ error: 'Give the key a name you will recognise later, for example "AgentPlus production".' }, { status: 400 });
  }
  try {
    const created = await createBridgeKey(label, auth.session.staffId ?? null);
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
  const auth = await guard();
  if ('error' in auth) return auth.error;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id) return NextResponse.json({ error: 'Which key?' }, { status: 400 });
  await revokeBridgeKey(id, auth.session.staffId ?? null);
  return NextResponse.json({ revoked: true });
}
