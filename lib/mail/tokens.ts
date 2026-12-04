/**
 * Mail token health.
 *
 * A refresh token is the only thing standing between an employee and their
 * mailbox, and it fails in ways that are invisible until someone tries to read
 * mail and gets an error instead. Three things can go wrong:
 *
 *  - It expired. Google issues 7-day refresh tokens to apps in Testing mode.
 *  - It was revoked. The employee changed their password, or pulled access from
 *    their Google account page, or a Workspace admin blocked the app.
 *  - It was never issued. The provider returned no refresh_token because the
 *    consent was already granted and `prompt=consent` was not sent.
 *
 * All three surface from the provider as `invalid_grant`, which is permanent.
 * Retrying it is pointless and hammering it is worse: Google counts failed
 * refreshes against the app. So `invalid_grant` marks the connection `error`
 * once, and everything downstream reads that status instead of calling the
 * provider again.
 *
 * The rest are transient — a 5xx, a timeout, a rate limit — and are retried
 * with a bounded backoff. A transient failure must never mark a healthy
 * connection as broken, because the fix for "marked error" is a human
 * reconnecting, which is exactly the friction this module exists to remove.
 *
 * Access tokens live in memory only, per server process, and are never written
 * to the database. They last an hour; a cold start simply fetches a new one.
 */

import { refreshAccessToken, PROVIDERS, type MailProvider } from './providers';
import {
  getConnection,
  markConnectionStatus,
  readRefreshToken,
  recordMailActivity,
  type MailConnection,
} from './connections';

/** Provider errors that mean "this token is dead, a human must reconnect". */
const PERMANENT_CODES = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client']);

/** Refresh this long before the access token actually expires. */
const EARLY_EXPIRY_MS = 5 * 60 * 1000;

/** Transient retry schedule. Four attempts, ~1.5s worst case. */
const RETRY_DELAYS_MS = [250, 500, 1000];

type CachedToken = { accessToken: string; expiresAt: number };

/**
 * In-memory access token cache, keyed by connection.
 *
 * Deliberately not a database table: an access token is a bearer credential
 * that lasts an hour, and persisting it would widen the blast radius of a
 * database compromise for no gain. The cost of a cold start is one refresh.
 */
const cache = new Map<string, CachedToken>();

export type AccessTokenResult =
  | { ok: true; accessToken: string; connection: MailConnection }
  | { ok: false; reason: 'not_found' | 'reconnect_required' | 'transient'; message: string };

function isPermanent(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return typeof code === 'string' && PERMANENT_CODES.has(code);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Returns a usable access token for one connection, refreshing when needed.
 *
 * Every failure path resolves; none throw. Callers get an explicit reason so a
 * route can answer 409 "reconnect" rather than 500 "something broke", which is
 * the difference between an employee who knows what to do and one who files a
 * support ticket.
 */
export async function getAccessToken(
  profileId: string,
  connectionId: string,
  options: { request?: Request } = {},
): Promise<AccessTokenResult> {
  const connection = await getConnection(profileId, connectionId);
  if (!connection) {
    return { ok: false, reason: 'not_found', message: 'That mailbox is not connected to your account.' };
  }

  if (connection.status !== 'connected') {
    return {
      ok: false,
      reason: 'reconnect_required',
      message:
        connection.status === 'error'
          ? 'This mailbox needs to be reconnected before it can be used again.'
          : 'This mailbox has been disconnected.',
    };
  }

  const cached = cache.get(connectionId);
  if (cached && cached.expiresAt - EARLY_EXPIRY_MS > Date.now()) {
    return { ok: true, accessToken: cached.accessToken, connection };
  }

  const refreshToken = await readRefreshToken(connectionId);
  if (!refreshToken) {
    // The connection row exists but the credential does not. This should be
    // impossible — disconnect deletes the credential and revokes the row — so
    // treat it as broken rather than retrying something that cannot succeed.
    await markConnectionStatus(
      connectionId,
      'error',
      'The stored credential is missing. Reconnect this mailbox.',
    );
    await recordMailActivity({
      profileId,
      connectionId,
      action: 'refresh_missing_credential',
      outcome: 'error',
      targetRef: connection.provider,
      request: options.request,
    }).catch(() => undefined);
    return {
      ok: false,
      reason: 'reconnect_required',
      message: 'The stored credential is missing. Reconnect this mailbox.',
    };
  }

  let lastTransient = '';
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const token = await refreshAccessToken({
        provider: connection.provider as MailProvider,
        refreshToken,
      });
      cache.set(connectionId, {
        accessToken: token.access_token,
        expiresAt: Date.now() + Math.max(0, (token.expires_in ?? 3600)) * 1000,
      });
      return { ok: true, accessToken: token.access_token, connection };
    } catch (error) {
      if (isPermanent(error)) {
        const message = 'Access to this mailbox has expired or was revoked. Reconnect it to continue.';
        cache.delete(connectionId);
        await markConnectionStatus(connectionId, 'error', message);
        await recordMailActivity({
          profileId,
          connectionId,
          action: 'refresh_rejected',
          outcome: 'denied',
          targetRef: connection.provider,
          detail: error instanceof Error ? error.message.slice(0, 300) : null,
          request: options.request,
        }).catch(() => undefined);
        return { ok: false, reason: 'reconnect_required', message };
      }

      lastTransient = error instanceof Error ? error.message : 'The provider did not answer.';
      if (attempt < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }

  // Out of retries. Do NOT mark the connection broken: the token is probably
  // fine and the provider is having a bad minute.
  await recordMailActivity({
    profileId,
    connectionId,
    action: 'refresh_transient_failure',
    outcome: 'error',
    targetRef: connection.provider,
    detail: lastTransient.slice(0, 300),
    request: options.request,
  }).catch(() => undefined);
  return {
    ok: false,
    reason: 'transient',
    message: 'Your mail provider is not responding right now. Try again in a moment.',
  };
}

/** Drops a cached access token. Called on disconnect so nothing survives it. */
export function forgetCachedToken(connectionId: string): void {
  cache.delete(connectionId);
}

export type ConnectionHealth = {
  connectionId: string;
  provider: MailProvider;
  status: MailConnection['status'];
  /** True when the employee can just retry; false when only reconnecting helps. */
  needsReconnect: boolean;
};

/** Cheap, token-free health read used by the staff list and the mail screen. */
export function describeHealth(connection: MailConnection): ConnectionHealth {
  return {
    connectionId: connection.id,
    provider: connection.provider as MailProvider,
    status: connection.status,
    needsReconnect: connection.status === 'error',
  };
}

/** Human label for a provider, for admin-facing copy. */
export function providerLabel(provider: string): string {
  const known = PROVIDERS[provider as MailProvider];
  return known ? known.label : provider;
}
