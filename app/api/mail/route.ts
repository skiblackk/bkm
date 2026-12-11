import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { listConnections } from '@/lib/mail/connections';
import { PROVIDERS, providerConfigured, type MailProvider } from '@/lib/mail/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mail
 *
 * The employee's own mailbox state, plus which providers this deployment is
 * able to connect. Nothing here is inferred: `connections` is a database read
 * of rows that exist because an OAuth exchange succeeded.
 *
 * A provider with no client credentials reports `available: false` and the UI
 * disables its button. That is the difference between "you have not connected
 * yet" and "this deployment cannot connect", and the interface must not
 * confuse the two.
 */
export async function GET() {
  try {
    if (!hasSupabaseConfiguration) {
      return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });
    }
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) {
      return NextResponse.json({ error: 'This account has no staff record, so no mailbox can be attached to it.' }, { status: 409 });
    }

    const connections = await listConnections(session.staffId);

    const providers = (Object.keys(PROVIDERS) as MailProvider[]).map((id) => ({
      id,
      label: PROVIDERS[id].label,
      connectLabel: PROVIDERS[id].connectLabel,
      scopeSummary: PROVIDERS[id].scopeSummary,
      available: providerConfigured(id),
      // Deliberately explicit so the UI never has to guess why a button is off.
      unavailableReason: providerConfigured(id)
        ? null
        : `${PROVIDERS[id].label} has not been configured by an administrator for this deployment.`,
    }));

    return NextResponse.json({
      // Whether this person may connect the firm's shared inbox. Sent so the
      // button appears only when the server would allow it — the button is a
      // convenience, the check in the OAuth route is the control.
      canConnectOfficial: session.isAdmin,
      // Sent so the screen can offer "use another of my own mailboxes" without
      // an extra round trip, and so the admin authorisation call has the right
      // person to attach the address to. It is the caller's own id — not a
      // choice the client makes about whose mailbox it may widen.
      staffId: session.staffId ?? null,
      canAuthoriseOwnMailbox: session.isAdmin,
      connections: connections.map((connection) => ({
        id: connection.id,
        provider: connection.provider,
        providerLabel: PROVIDERS[connection.provider].label,
        emailAddress: connection.emailAddress,
        // Sent so the screen can label the firm inbox as shared. A screen that
        // showed a shared mailbox with the same "only you can read it" line as a
        // personal one would be telling the employee something false about who
        // can see what they are reading.
        mailboxSlot: connection.mailboxSlot,
        status: connection.status,
        grantedScopes: connection.grantedScopes,
        lastSyncedAt: connection.lastSyncedAt,
        connectedAt: connection.connectedAt,
        lastError: connection.lastError,
        // Sent so the screen can warn days before the credential lapses. Google
        // puts a seven-day life on these tokens while its OAuth app is in
        // Testing status, and that is invisible to the employee until the mail
        // stops arriving.
        refreshTokenExpiresAt: connection.refreshTokenExpiresAt,
        // A connection in `error` cannot fetch mail until the employee
        // reconnects. The UI turns this into a single Reconnect button rather
        // than showing a mailbox that will fail on the next click.
        needsReconnect: connection.status === 'error',
      })),
      providers,
      // True only when at least one real, token-bearing connection exists.
      connected: connections.some((connection) => connection.status === 'connected'),
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Mailbox state could not be read.' },
      { status: 500 },
    );
  }
}
