import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { canAttachAddress, recordMailActivity, safeEqual, MailConfigError, saveConnection } from '@/lib/mail/connections';
import {
  PROVIDERS, baseUrl, exchangeCode, fetchProviderProfile, isMailProvider, redirectUri,
} from '@/lib/mail/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mail/oauth/[provider]/callback
 *
 * Completes the flow. A connection row is written **only** when all of the
 * following are true, in this order:
 *
 *   1. the `state` matches the cookie set at the start of this flow;
 *   2. the provider accepts the code and returns a token;
 *   3. the provider confirms the account identity from that token;
 *   4. a refresh token was actually issued.
 *
 * Any failure redirects back to /mail with a readable reason and writes nothing.
 * There is no path through this handler that stores an assumed mailbox.
 */
export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  const url = new URL(request.url);
  const fail = (code: string, message: string) =>
    NextResponse.redirect(new URL(`/mail?error=${encodeURIComponent(code)}&detail=${encodeURIComponent(message.slice(0, 300))}`, url.origin));

  try {
    if (!hasSupabaseConfiguration) return fail('config', 'The production repository is not configured.');
    if (!isMailProvider(provider)) return fail('provider', 'Unknown mail provider.');

    const session = await requirePermission('connect_mail_account');
    if (!session.staffId) return fail('nostaff', 'This account has no staff record.');

    // The provider sends its own error when the employee declines.
    const providerError = url.searchParams.get('error');
    if (providerError) {
      await recordMailActivity({
        profileId: session.staffId, action: 'connect_denied', targetRef: provider,
        outcome: 'denied', detail: url.searchParams.get('error_description') ?? providerError, request,
      });
      return fail('denied', 'You cancelled the connection, or the provider declined it. Nothing was connected.');
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const cookieStore = await cookies();
    const expectedState = cookieStore.get(`mail_oauth_state_${provider}`)?.value;
    const verifier = cookieStore.get(`mail_oauth_verifier_${provider}`)?.value;

    // Clear the handshake cookies whatever happens next: they are single-use.
    cookieStore.delete(`mail_oauth_state_${provider}`);
    cookieStore.delete(`mail_oauth_verifier_${provider}`);

    if (!code) return fail('nocode', 'The provider did not return an authorisation code.');
    if (!state || !expectedState || !safeEqual(state, expectedState)) {
      await recordMailActivity({
        profileId: session.staffId, action: 'connect_rejected', targetRef: provider,
        outcome: 'denied', detail: 'OAuth state mismatch.', request,
      });
      return fail('state', 'The security check on this connection failed. Start the connection again.');
    }
    if (!verifier) return fail('verifier', 'The connection expired before it finished. Try again.');

    const tokens = await exchangeCode({
      provider,
      code,
      codeVerifier: verifier,
      redirectUri: redirectUri(provider, baseUrl(request)),
    });

    const profile = await fetchProviderProfile(provider, tokens.access_token);

    if (!tokens.refresh_token) {
      return fail(
        'norefresh',
        'The provider did not issue a refresh token, so the connection would expire within the hour. Remove BKM from your account permissions and connect again.',
      );
    }

    // Which slot this connection is for, read from the cookie set at the start
    // of the flow. Never from the callback URL: that is attacker-editable.
    const slot = cookieStore.get(`mail_oauth_slot_${provider}`)?.value === 'official' ? 'official' : 'personal';
    cookieStore.delete(`mail_oauth_slot_${provider}`);

    // OAuth proves the employee controls this account, not that the account is
    // theirs. Refuse before anything is written: no credential is sealed, no
    // connection row is created, and the attempt is recorded as denied.
    //
    // The official slot is the exception, and it is not a hole: the address is
    // by definition not the connecting admin's own, so the identity rule cannot
    // apply. What replaces it is a different check — the admin must hold an
    // explicit grant (checked when the flow started) and the connection is
    // recorded as shared from the first write, so every message read through it
    // is attributable to the firm rather than to one person.
    const allowed = slot === 'official' ? session.isAdmin : await canAttachAddress(session.staffId, profile.email);
    if (slot === 'official' && !session.isAdmin) {
      return fail('identity', 'Only an administrator can connect the firm mailbox.');
    }
    if (!allowed) {
      await recordMailActivity({
        profileId: session.staffId,
        action: 'connect_refused_identity',
        targetRef: profile.email,
        outcome: 'denied',
        detail: 'The mailbox address is neither on this profile nor authorised by an administrator.',
        request,
      }).catch(() => undefined);
      /* The old message told the person to "ask an administrator to authorise
       * this mailbox" — and when that person WAS the administrator, it sent them
       * looking for a setting that would not have helped. A second Gmail account
       * cannot simply be added to a personal slot: the personal slot holds the
       * address on your profile, one mailbox to one person. The place for a
       * second, shared address is the official slot, which exists for exactly
       * this and appears at the top of the Mail screen.
       *
       * So the message now names the route that actually works. */
      return fail(
        'identity',
        `${profile.email} cannot be added as a personal mailbox: a personal mailbox must be the address on your own BKM profile, and yours is ${session.name}'s profile address. If this is a firm or shared mailbox, close this and use "Connect official Gmail" on the Mail screen instead — that is the slot for an address that is not your own, and as an administrator you can claim it. Otherwise ask an administrator to authorise this address for you.`,
      );
    }

    /* The official slot is a shared inbox, so the account that grants it is
     * granting it to the firm. Without a row in mail_official_access the
     * connection exists but no one can read it, and the person who just
     * connected it sees an empty Mail screen and concludes it failed. */
    if (slot === 'official') {
      const admin = createSupabaseAdminClient();
      if (admin) await admin.from('mail_official_access').upsert(
        { profile_id: session.staffId, granted_at: new Date().toISOString(), revoked_at: null },
        { onConflict: 'profile_id' },
      ).then(() => undefined, () => undefined);
    }

    const connection = await saveConnection({
      profileId: session.staffId,
      provider,
      emailAddress: profile.email,
      providerAccountId: profile.accountId,
      grantedScopes: (tokens.scope ?? '').split(/[\s,]+/).filter(Boolean),
      refreshToken: tokens.refresh_token,
      // Google reports this only when the token has a deadline. Recording it is
      // what lets the employee be warned on day 5 instead of discovering on day
      // 8 that their mail stopped. See the note in lib/mail/providers.ts.
      mailboxSlot: slot,
      refreshTokenExpiresAt: tokens.refresh_token_expires_in
        ? new Date(Date.now() + tokens.refresh_token_expires_in * 1000).toISOString()
        : null,
    });

    await recordMailActivity({
      profileId: session.staffId,
      connectionId: connection.id,
      action: 'connected',
      targetRef: profile.email,
      detail: `${PROVIDERS[provider].label} mailbox connected.`,
      request,
    });

    return NextResponse.redirect(new URL(`/mail?connected=${encodeURIComponent(profile.email)}`, url.origin));
  } catch (error) {
    if (isPermissionError(error)) return fail('permission', error.message);
    if (error instanceof MailConfigError) return fail('config', error.message);
    return fail('exchange', error instanceof Error ? error.message : 'The connection could not be completed.');
  }
}
