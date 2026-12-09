/**
 * Mail connection storage.
 *
 * What this module guarantees, and why each guarantee is written the way it is:
 *
 *  - A connection only exists because a provider returned a token. Nothing here
 *    invents one, and there is no seeded or default connection.
 *  - Refresh tokens are encrypted with AES-256-GCM in this process. The key is
 *    read from the environment at call time and never written to the database,
 *    a query string, or a log line. `pgcrypto` is available but deliberately not
 *    used: encrypting in SQL would put the key into every statement, and
 *    therefore into any query log that outlives the request.
 *  - Google and Microsoft share one shape. A provider is a row value, not a
 *    branch through the application.
 *  - Reads of `mail_credentials` go through the service key only. The table
 *    denies every authenticated role at the database level.
 */

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { createSupabaseAdminClient } from '../supabase/admin';

export type MailProvider = 'google' | 'microsoft';

export const MAIL_PROVIDERS: readonly MailProvider[] = ['google', 'microsoft'] as const;

export type MailConnection = {
  id: string;
  profileId: string;
  provider: MailProvider;
  emailAddress: string;
  providerAccountId: string;
  status: 'connected' | 'error' | 'revoked' | 'revoked_by_user';
  grantedScopes: string[];
  lastError: string | null;
  lastSyncedAt: string | null;
  connectedAt: string;
  /** Null when the credential has no time limit. */
  refreshTokenExpiresAt: string | null;
  /**
   * 'personal' is the employee's own mailbox, isolated to them. 'official' is
   * the firm's shared inbox, readable by every granted administrator. These are
   * never merged: a shared message has, by definition, been seen by colleagues,
   * and presenting it as private would be a lie the interface cannot take back.
   */
  mailboxSlot: 'personal' | 'official';
};

/** Thrown when the deployment has no encryption key configured. */
export class MailConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailConfigError';
  }
}

/**
 * The key is a base64-encoded 32-byte value. It is required — there is no
 * fallback, because a fallback key is the same as no encryption.
 */
function tokenKey(): Buffer {
  const raw = process.env.MAIL_TOKEN_KEY;
  if (!raw) {
    throw new MailConfigError(
      'MAIL_TOKEN_KEY is not configured, so mailbox credentials cannot be stored. Set a base64 32-byte key before connecting a mailbox.',
    );
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new MailConfigError('MAIL_TOKEN_KEY must decode to exactly 32 bytes.');
  }
  return key;
}

export type SealedSecret = { ciphertext: string; iv: string; authTag: string; keyVersion: number };

/** AES-256-GCM. A fresh IV per seal; GCM's auth tag makes tampering detectable. */
export function sealSecret(plaintext: string): SealedSecret {
  const key = tokenKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion: 1,
  };
}

export function openSecret(sealed: SealedSecret): string {
  const key = tokenKey();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

/** Constant-time comparison, used for the OAuth `state` check. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function db() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('The production repository is not configured.');
  return client;
}

type ConnectionRow = {
  id: string;
  profile_id: string;
  provider: string;
  email_address: string;
  provider_account_id: string;
  status: string;
  granted_scopes: string[] | null;
  last_error: string | null;
  last_synced_at: string | null;
  connected_at: string;
  refresh_token_expires_at: string | null;
  mailbox_slot: string;
};

function toConnection(row: ConnectionRow): MailConnection {
  return {
    id: row.id,
    profileId: row.profile_id,
    provider: row.provider as MailProvider,
    emailAddress: row.email_address,
    providerAccountId: row.provider_account_id,
    status: row.status as MailConnection['status'],
    grantedScopes: row.granted_scopes ?? [],
    lastError: row.last_error,
    lastSyncedAt: row.last_synced_at,
    connectedAt: row.connected_at,
    refreshTokenExpiresAt: (row.refresh_token_expires_at as string | null) ?? null,
    mailboxSlot: (row.mailbox_slot as 'personal' | 'official') ?? 'personal',
  };
}

const COLUMNS = 'id, profile_id, provider, email_address, provider_account_id, status, granted_scopes, last_error, last_synced_at, connected_at, refresh_token_expires_at, mailbox_slot';


/**
 * Whether this person may attach this mailbox address.
 *
 * OAuth proves control of an account, not ownership of it: a signed-in employee
 * can complete a consent for any Google account they can log into. Without this
 * check, publishing the OAuth app would let anyone attach anyone's mailbox.
 *
 * Checked in the database rather than here so one rule governs every caller:
 * the address must be on the person's own profile, or an administrator must
 * have authorised that exact address for them.
 */
export async function canAttachAddress(profileId: string, emailAddress: string): Promise<boolean> {
  const { data, error } = await db().rpc('mail_address_allowed', {
    target_profile: profileId,
    candidate_email: emailAddress,
  });
  if (error) {
    // Refuse on error. An identity check that fails open is not an identity check.
    console.error('mail_address_allowed failed:', error.message);
    return false;
  }
  return data === true;
}

/**
 * The mailboxes one person may see.
 *
 * Two sources, and the distinction is the whole design:
 *
 *   * Their **own** connections, filtered by profile id. This is the promise
 *     "only you can read it", and it is enforced here rather than in the UI.
 *   * The **official** connection, but only when that person holds an explicit
 *     grant. Not "when they are an admin": admin is a role that can change for
 *     reasons unrelated to mail, and the firm's inbox should not widen silently
 *     when someone is made an administrator.
 *
 * Nothing else is returned. There is no query here that can reach another
 * employee's personal mailbox, which is the failure this function exists to make
 * impossible rather than unlikely.
 */
export async function listConnections(profileId: string): Promise<MailConnection[]> {
  const client = db();
  const [{ data: own, error }, { data: canReadOfficial }] = await Promise.all([
    client.from('mail_connections').select(COLUMNS).eq('profile_id', profileId).order('connected_at', { ascending: false }),
    client.rpc('bkm_has_official_mail', { p_profile_id: profileId }),
  ]);
  if (error) throw new Error(`Mail connections could not be read: ${error.message}`);

  const rows = (own ?? []).map((row: ConnectionRow) => toConnection(row));

  if (canReadOfficial === true && !rows.some((connection) => connection.mailboxSlot === 'official')) {
    const { data: official } = await client
      .from('mail_connections')
      .select(COLUMNS)
      .eq('mailbox_slot', 'official')
      .order('connected_at', { ascending: false })
      .limit(1);
    for (const row of official ?? []) rows.push(toConnection(row as ConnectionRow));
  }

  // Own mailbox first: it is the one the screen is usually about.
  return rows.sort((a, b) => (a.mailboxSlot === b.mailboxSlot ? 0 : a.mailboxSlot === 'personal' ? -1 : 1));
}

/**
 * Resolves a connection the caller is allowed to act on.
 *
 * Kept as one function rather than two so that every route — read, label, draft,
 * send — performs the same check. When the shared slot was added, the risk was
 * not that the check would be wrong, but that a new route would forget it.
 */
export async function getConnection(profileId: string, connectionId: string): Promise<MailConnection | null> {
  const own = await db()
    .from('mail_connections')
    .select(COLUMNS)
    .eq('id', connectionId)
    .eq('profile_id', profileId)
    .maybeSingle();
  if (own.data) return toConnection(own.data as ConnectionRow);

  // Not theirs. The only other case that may resolve is the firm's shared inbox,
  // and only for a granted profile. A connection id belonging to a colleague
  // still resolves to nothing, because the slot filter excludes it.
  const shared = await db()
    .from('mail_connections')
    .select(COLUMNS)
    .eq('id', connectionId)
    .eq('mailbox_slot', 'official')
    .maybeSingle();
  if (!shared.data) return null;

  const { data: allowed } = await db().rpc('bkm_has_official_mail', { p_profile_id: profileId });
  return allowed === true ? toConnection(shared.data as ConnectionRow) : null;
}

export type NewConnection = {
  profileId: string;
  provider: MailProvider;
  emailAddress: string;
  providerAccountId: string;
  grantedScopes: string[];
  refreshToken: string;
  /**
   * When the provider will kill this refresh token, or null for no time limit.
   * Google sets a seven-day limit whenever its OAuth app is still in Testing
   * publishing status, and says so in the token response — so we record what it
   * told us instead of discovering it when the mailbox stops.
   */
  refreshTokenExpiresAt?: string | null;
  /** Defaults to 'personal' when absent, which is the safe direction. */
  mailboxSlot?: 'personal' | 'official';
};

/**
 * Writes the connection and its sealed credential together.
 *
 * The connection row is written first because the credential row references it;
 * if sealing then fails, the connection is removed again rather than left
 * dangling as a "connected" mailbox with no way to authenticate.
 */
export async function saveConnection(input: NewConnection): Promise<MailConnection> {
  const client = db();
  const sealed = sealSecret(input.refreshToken); // throws before any write if the key is missing

  const { data, error } = await client
    .from('mail_connections')
    .upsert(
      {
        profile_id: input.profileId,
        provider: input.provider,
        email_address: input.emailAddress,
        provider_account_id: input.providerAccountId,
        status: 'connected',
        granted_scopes: input.grantedScopes,
        last_error: null,
        // Cleared on every connect: a reconnect under a published app issues a
        // token with no expiry, and leaving the old countdown in place would
        // nag about a problem that no longer exists.
        refresh_token_expires_at: input.refreshTokenExpiresAt ?? null,
        mailbox_slot: input.mailboxSlot ?? 'personal',
      },
      { onConflict: 'provider,provider_account_id' },
    )
    .select(COLUMNS)
    .single();
  if (error || !data) throw new Error(`The mailbox connection could not be saved: ${error?.message ?? 'unknown error'}`);

  const connection = toConnection(data as ConnectionRow);

  const { error: credentialError } = await client.from('mail_credentials').upsert(
    {
      connection_id: connection.id,
      refresh_token_ciphertext: sealed.ciphertext,
      iv: sealed.iv,
      auth_tag: sealed.authTag,
      key_version: sealed.keyVersion,
      rotated_at: new Date().toISOString(),
    },
    { onConflict: 'connection_id' },
  );

  if (credentialError) {
    await client.from('mail_connections').delete().eq('id', connection.id);
    throw new Error(`The mailbox credential could not be stored: ${credentialError.message}`);
  }

  await client.from('mail_sync_state').upsert(
    { connection_id: connection.id, cursor_kind: input.provider === 'google' ? 'gmail_history' : 'graph_delta' },
    { onConflict: 'connection_id' },
  );

  return connection;
}

/** Reads and decrypts the stored refresh token. Server-only, never returned over HTTP. */
export async function readRefreshToken(connectionId: string): Promise<string | null> {
  const { data } = await db()
    .from('mail_credentials')
    .select('refresh_token_ciphertext, iv, auth_tag, key_version')
    .eq('connection_id', connectionId)
    .maybeSingle();
  if (!data) return null;
  return openSecret({
    ciphertext: String(data.refresh_token_ciphertext),
    iv: String(data.iv),
    authTag: String(data.auth_tag),
    keyVersion: Number(data.key_version ?? 1),
  });
}

/**
 * Marks a connection unusable without deleting the history behind it. Used when
 * a provider rejects the refresh token: the employee is asked to reconnect, and
 * the reason is recorded rather than the row silently vanishing.
 */
export async function markConnectionStatus(
  connectionId: string,
  status: MailConnection['status'],
  lastError: string | null,
): Promise<void> {
  await db()
    .from('mail_connections')
    .update({ status, last_error: lastError })
    .eq('id', connectionId);
}

/**
 * Disconnect: the credential is destroyed first, then the connection is marked
 * revoked. Deleting the credential before anything else means a half-finished
 * disconnect can never leave a working token pointing at a mailbox the employee
 * believes they have disconnected.
 */
export async function forgetConnection(profileId: string, connectionId: string): Promise<boolean> {
  const client = db();
  const connection = await getConnection(profileId, connectionId);
  if (!connection) return false;

  await client.from('mail_credentials').delete().eq('connection_id', connectionId);
  await client
    .from('mail_connections')
    .update({ status: 'revoked_by_user', last_error: null, granted_scopes: [] })
    .eq('id', connectionId);
  return true;
}

/** Audit entry. Written from the server so an employee cannot forge one. */
export async function recordMailActivity(input: {
  profileId: string;
  connectionId?: string | null;
  action: string;
  targetRef?: string | null;
  outcome?: 'ok' | 'denied' | 'error';
  detail?: string | null;
  request?: Request;
}): Promise<void> {
  const headers = input.request?.headers;
  await db().from('mail_activity').insert({
    profile_id: input.profileId,
    connection_id: input.connectionId ?? null,
    action: input.action,
    target_ref: input.targetRef ?? null,
    outcome: input.outcome ?? 'ok',
    detail: input.detail ?? null,
    ip: headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
    user_agent: headers?.get('user-agent')?.slice(0, 400) ?? null,
  });
}

/**
 * Record that a mailbox was just read successfully.
 *
 * Best effort and deliberately not awaited by the caller's outcome: a sync that
 * worked should not fail because a bookkeeping column could not be updated. The
 * column existed from the first migration and was written by nothing, so the
 * connection row could not distinguish "read a minute ago" from "never read" —
 * which is exactly the question a person asks when mail seems to have stopped.
 */
export async function touchConnectionSynced(connectionId: string): Promise<void> {
  const client = db();
  if (!client) return;
  const { error } = await client
    .from('mail_connections')
    .update({ last_synced_at: new Date().toISOString(), last_error: null })
    .eq('id', connectionId);
  if (error) throw new Error(`Could not record the sync time: ${error.message}`);
}
