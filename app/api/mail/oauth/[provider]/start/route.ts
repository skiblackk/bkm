import { NextResponse } from 'next/server';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { recordMailActivity } from '@/lib/mail/connections';
import { PROVIDERS, baseUrl, isMailProvider, providerConfigured, providerCredentials, redirectUri } from '@/lib/mail/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mail/oauth/[provider]/start
 *
 * Begins the authorisation-code flow with PKCE.
 *
 * Two values are placed in short-lived httpOnly cookies and checked again on the
 * callback:
 *   - `state`      — CSRF token. An attacker cannot make an employee complete a
 *                    flow that links the attacker's mailbox to the employee's
 *                    account unless they can read this cookie.
 *   - `verifier`   — the PKCE code verifier. Without it the authorisation code
 *                    is useless to anyone who intercepts it.
 * Both are bound with the provider name so a Google state cannot be redeemed on
 * the Microsoft callback.
 *
 * The employee is redirected, never given a token here.
 */
export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  try {
    if (!hasSupabaseConfiguration) {
      return NextResponse.json({ error: 'The production repository is not configured.' }, { status: 503 });
    }
    if (!isMailProvider(provider)) {
      return NextResponse.json({ error: 'Unknown mail provider.' }, { status: 400 });
    }

    const session = await requirePermission('connect_mail_account');
    if (!session.staffId) {
      return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    }
    if (!providerConfigured(provider)) {
      return NextResponse.json(
        { error: `${PROVIDERS[provider].label} has not been configured on this deployment.` },
        { status: 503 },
      );
    }

    // Which mailbox is being connected. Defaults to the employee's own, so an
    // existing bookmark or an older link cannot accidentally claim the firm's
    // shared inbox — claiming it requires asking for it explicitly and holding
    // the grant checked below.
    const requestedSlot = (new URL(request.url).searchParams.get('slot') ?? 'personal').toLowerCase();
    if (!['personal', 'official'].includes(requestedSlot)) {
      return NextResponse.json({ error: 'Unknown mailbox type.' }, { status: 400 });
    }
    if (requestedSlot === 'official' && !session.isAdmin) {
      return NextResponse.json(
        { error: 'Only an administrator can connect the firm\'s official mailbox.' },
        { status: 403 },
      );
    }

    // Google requires the secret at token time; both providers use PKCE here.
    const credentials = providerCredentials(provider)!;
    const config = PROVIDERS[provider];

    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const cookieStore = await cookies();
    const cookieOptions = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/api/mail/oauth',
      maxAge: 10 * 60, // the flow must finish within ten minutes
    };
    // The slot rides in an httpOnly cookie alongside the CSRF state, not in the
    // redirect URL. A URL parameter would be editable by anyone who could
    // intercept the callback, which is the one thing a shared inbox must not
    // let happen.
    cookieStore.set(`mail_oauth_state_${provider}`, state, cookieOptions);
    cookieStore.set(`mail_oauth_verifier_${provider}`, verifier, cookieOptions);
    cookieStore.set(`mail_oauth_slot_${provider}`, requestedSlot, cookieOptions);

    const authorize = new URL(config.authorizeUrl);
    authorize.searchParams.set('client_id', credentials.clientId);
    authorize.searchParams.set('redirect_uri', redirectUri(provider, baseUrl(request)));
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('scope', config.scopes.join(' '));
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('code_challenge', challenge);
    authorize.searchParams.set('code_challenge_method', 'S256');
    // A refresh token must be issued, or the connection dies when the access
    // token expires in an hour.
    authorize.searchParams.set('access_type', 'offline');
    authorize.searchParams.set('prompt', 'consent');

    await recordMailActivity({
      profileId: session.staffId,
      action: 'connect_started',
      targetRef: provider,
      request,
    });

    return NextResponse.redirect(authorize.toString());
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The connection could not be started.' },
      { status: 500 },
    );
  }
}
