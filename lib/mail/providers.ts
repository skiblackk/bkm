/**
 * Provider definitions for Google and Microsoft mailbox connections.
 *
 * Both are ordinary OAuth 2.0 authorisation-code flows with PKCE; the difference
 * is four URLs and a scope string. Keeping them as data rather than as separate
 * code paths means a connection is validated the same way whichever provider
 * issued it, and adding a third provider is a new entry in this table.
 *
 * Scope choices, and why they are what they are:
 *
 *  Google — `gmail.modify`. It is the narrowest single scope that covers the
 *  whole brief: it includes gmail.readonly, gmail.compose and gmail.send, and
 *  it *excludes* permanent deletion. https://mail.google.com/ is never
 *  requested, and neither is IMAP/SMTP, because Google's minimum-scope policy
 *  requires the full-access scope for those protocols.
 *
 *  Microsoft — `Mail.ReadWrite` + `Mail.Send` + `offline_access`. Graph has no
 *  combined scope, so both are required; `offline_access` is what makes a
 *  refresh token be issued at all. Delegated permissions only — never the
 *  application permissions, which would grant access to every mailbox in a
 *  tenant.
 */

import type { MailProvider } from './connections';

export type { MailProvider };

export type ProviderConfig = {
  id: MailProvider;
  label: string;
  /** Human name for the consent button. */
  connectLabel: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Google wants the client secret in the body even with PKCE; Graph accepts either. */
  usePkce: boolean;
  /** Where to read the account identity from after the exchange. */
  profileUrl: string;
  /** Reported to the employee on the consent screen — keep in step with scopes. */
  scopeSummary: string;
};

export const PROVIDERS: Record<MailProvider, ProviderConfig> = {
  google: {
    id: 'google',
    label: 'Google',
    connectLabel: 'Connect Google Mail',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [
      'openid',
      'email',
      'profile',
      'https://www.googleapis.com/auth/gmail.modify',
    ],
    usePkce: true,
    profileUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    scopeSummary:
      'Read, label, draft and send mail in your own Gmail. BKM cannot permanently delete anything, and no one at BKM can read your mailbox.',
  },
  microsoft: {
    id: 'microsoft',
    label: 'Microsoft 365',
    connectLabel: 'Connect Microsoft 365 Mail',
    // `common` covers work/school accounts and personal Microsoft accounts.
    // `organizations` would exclude outlook.com, which a small firm may well use.
    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: [
      'openid',
      'profile',
      'email',
      'offline_access',
      'https://graph.microsoft.com/Mail.ReadWrite',
      'https://graph.microsoft.com/Mail.Send',
    ],
    usePkce: true,
    profileUrl: 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName,displayName',
    scopeSummary:
      'Read, organise, draft and send mail in your own Microsoft mailbox. BKM cannot delete your account, and no one at BKM can read your mailbox.',
  },
};

export type ProviderCredentials = { clientId: string; clientSecret: string };

/**
 * Reads the client credentials for a provider. Each provider has its own pair —
 * they are separate Google Cloud and Entra registrations and must never share.
 */
export function providerCredentials(provider: MailProvider): ProviderCredentials | null {
  const clientId = provider === 'google'
    ? process.env.GOOGLE_OAUTH_CLIENT_ID
    : process.env.MICROSOFT_OAUTH_CLIENT_ID;
  const clientSecret = provider === 'google'
    ? process.env.GOOGLE_OAUTH_CLIENT_SECRET
    : process.env.MICROSOFT_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/** True when this provider could actually complete a connection right now. */
export function providerConfigured(provider: MailProvider): boolean {
  return providerCredentials(provider) !== null;
}

export function isMailProvider(value: string): value is MailProvider {
  return value === 'google' || value === 'microsoft';
}

/** The redirect URI must match the registration exactly, per provider. */
export function redirectUri(provider: MailProvider, baseUrl: string): string {
  const configured = provider === 'google'
    ? process.env.GOOGLE_OAUTH_REDIRECT_URI
    : process.env.MICROSOFT_OAUTH_REDIRECT_URI;
  return configured || `${baseUrl.replace(/\/$/, '')}/api/mail/oauth/${provider}/callback`;
}

/** Absolute base URL of this deployment, used to build the redirect URI. */
export function baseUrl(request: Request): string {
  const configured = process.env.BKM_PUBLIC_URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (configured) return configured.replace(/\/$/, '');
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
  id_token?: string;
  /**
   * Google-only. Present when the refresh token has a limited life, which it
   * does whenever the OAuth app is still in "Testing" publishing status: Google
   * then expires every Gmail refresh token after seven days. The field is
   * absent (or 0) for a token with no time limit.
   *
   * We read it rather than assume, because the difference is the difference
   * between a mailbox that works and one that silently dies next Tuesday.
   */
  refresh_token_expires_in?: number;
};

/**
 * Exchanges an authorisation code for tokens. PKCE verifier is sent when the
 * provider supports it; Google additionally requires the client secret here.
 */
export async function exchangeCode(input: {
  provider: MailProvider;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<TokenResponse> {
  const config = PROVIDERS[input.provider];
  const credentials = providerCredentials(input.provider);
  if (!credentials) throw new Error(`${config.label} is not configured on this deployment.`);

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
  });
  if (config.usePkce) body.set('code_verifier', input.codeVerifier);

  const response = await fetch(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = (payload as { error_description?: string; error?: string }).error_description
      ?? (payload as { error?: string }).error
      ?? `HTTP ${response.status}`;
    throw new Error(`${config.label} rejected the authorisation code: ${detail}`);
  }
  return payload as TokenResponse;
}

/**
 * Uses a refresh token to obtain a fresh access token. A returned refresh_token
 * (Microsoft rotates them) replaces the stored one.
 */
export async function refreshAccessToken(input: {
  provider: MailProvider;
  refreshToken: string;
}): Promise<TokenResponse> {
  const config = PROVIDERS[input.provider];
  const credentials = providerCredentials(input.provider);
  if (!credentials) throw new Error(`${config.label} is not configured on this deployment.`);

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
  });

  const response = await fetch(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = (payload as { error?: string }).error ?? `HTTP ${response.status}`;
    // invalid_grant means the employee revoked access or the token expired.
    // Callers must translate this into "reconnect required", never retry.
    throw Object.assign(new Error(`Token refresh failed: ${error}`), { code: error });
  }
  return payload as TokenResponse;
}

/** The mailbox identity as the provider reports it. Never typed by the employee. */
export async function fetchProviderProfile(
  provider: MailProvider,
  accessToken: string,
): Promise<{ accountId: string; email: string; name: string | null }> {
  const config = PROVIDERS[provider];
  const response = await fetch(config.profileUrl, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${config.label} would not confirm the account (HTTP ${response.status}).`);

  if (provider === 'google') {
    const data = payload as { sub?: string; email?: string; name?: string };
    if (!data.sub || !data.email) throw new Error('Google did not return an account identity.');
    return { accountId: data.sub, email: data.email, name: data.name ?? null };
  }

  const data = payload as { id?: string; mail?: string; userPrincipalName?: string; displayName?: string };
  const email = data.mail || data.userPrincipalName;
  if (!data.id || !email) throw new Error('Microsoft did not return an account identity.');
  return { accountId: data.id, email, name: data.displayName ?? null };
}

/** Revokes a token at the provider, so "disconnect" means disconnected. */
export async function revokeToken(provider: MailProvider, token: string): Promise<boolean> {
  try {
    if (provider === 'google') {
      const response = await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        cache: 'no-store',
      });
      return response.ok;
    }
    // Microsoft has no public revocation endpoint for user tokens; revoking in
    // the Microsoft account is the user's own action. Deleting our stored copy
    // is the strongest thing this application can do, and it is mandatory.
    return true;
  } catch {
    return false;
  }
}
