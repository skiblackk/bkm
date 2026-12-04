import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { forgetConnection, getConnection, readRefreshToken, recordMailActivity } from '@/lib/mail/connections';
import { PROVIDERS, revokeToken } from '@/lib/mail/providers';
import { forgetCachedToken } from '@/lib/mail/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/mail/disconnect   { connectionId }
 *
 * Disconnect is two acts, and the order matters:
 *   1. Revoke at the provider, so BKM's access genuinely ends there too.
 *   2. Destroy the stored credential and mark the row revoked.
 *
 * The local delete happens even if revocation fails — an employee who asks to
 * disconnect must not stay connected because a provider endpoint was slow. The
 * outcome is reported, so "we removed our copy but could not revoke at Google"
 * is visible rather than assumed away.
 */
export async function POST(request: Request) {
  try {
    if (!hasSupabaseConfiguration) {
      return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });
    }
    const session = await requirePermission('disconnect_mail_account');
    if (!session.staffId) return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });

    const body = await request.json().catch(() => ({})) as { connectionId?: string };
    if (!body.connectionId) return NextResponse.json({ error: 'A connection is required.' }, { status: 400 });

    // Scoped read: an employee cannot disconnect somebody else's mailbox even
    // by guessing its id.
    const connection = await getConnection(session.staffId, body.connectionId);
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }

    let revokedAtProvider = false;
    const refreshToken = await readRefreshToken(connection.id).catch(() => null);
    if (refreshToken) revokedAtProvider = await revokeToken(connection.provider, refreshToken);

    const removed = await forgetConnection(session.staffId, connection.id);
    // Nothing about the connection should outlive the disconnect, including an
    // access token sitting in this process's memory.
    forgetCachedToken(connection.id);
    const label = PROVIDERS[connection.provider].label;

    await recordMailActivity({
      profileId: session.staffId,
      connectionId: connection.id,
      action: 'disconnected',
      targetRef: connection.emailAddress,
      detail: revokedAtProvider
        ? `${label} revoked at the provider and deleted locally.`
        : `${label} deleted locally; the provider was not revoked and may still show BKM under app permissions.`,
      request,
    });

    return NextResponse.json({
      disconnected: removed,
      revokedAtProvider,
      provider: connection.provider,
      providerLabel: label,
      message: revokedAtProvider
        ? `${connection.emailAddress} is disconnected. Access was revoked at ${label}.`
        : `${connection.emailAddress} is disconnected and its credentials are destroyed. ${label} may still list BKM under app permissions — remove it there to be certain.`,
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The mailbox could not be disconnected.' },
      { status: 500 },
    );
  }
}
