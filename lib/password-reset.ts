import crypto from 'crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

/**
 * Password-reset links that this application can actually deliver.
 *
 * Supabase's own reset mail was the obvious route and it does not work here:
 * this project has no SMTP host configured, so every reset goes out through the
 * shared built-in sender, which is capped at a couple of messages an hour and
 * is routinely filtered. A firm of thirteen would exhaust it before lunch, and
 * the person locked out would be told "check your inbox" about a mail that
 * never arrived.
 *
 * BKM already has a working mail channel: the connected Gmail accounts hold the
 * `gmail.modify` scope, which permits sending, and they deliver normally
 * because they are the firm's real correspondents. So the link is built here
 * and sent from the firm's own mailbox.
 *
 * The link is a signed token, not a raw user id — a reset URL that anybody can
 * forge by guessing an address is worse than no reset at all. Details:
 *
 *  - HMAC-SHA256 over the user id and an expiry, keyed with a server secret.
 *    Nobody who cannot read the secret can mint a link.
 *  - Single use. Every token carries a nonce that is recorded when the link is
 *    issued and struck out when the password is changed, so a link lifted out
 *    of an inbox after it has been used is inert.
 *  - One hour. Long enough for someone to walk to their mail, short enough that
 *    an old message in a shared inbox is not a standing key.
 *  - The response never says whether the address exists. Otherwise the sign-in
 *    screen becomes a way to ask which of your colleagues work here.
 */

const TOKEN_TTL_MS = 60 * 60 * 1000;

function secret(): string | null {
  /* Reuse the existing mail-token key rather than introduce a second secret to
   * configure and rotate; both are "sign something the firm sends out". */
  return process.env.MAIL_TOKEN_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || null;
}

function sign(payload: string): string | null {
  const key = secret();
  if (!key) return null;
  return crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

export type ResetToken = { token: string; expiresAt: number };

/** Mint a link token for one user. Recorded as spent-on-use in `password_reset_tokens`. */
export async function issueResetToken(userId: string): Promise<ResetToken | null> {
  const admin = createSupabaseAdminClient();
  if (!admin) return null;
  const nonce = crypto.randomBytes(18).toString('base64url');
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const payload = `${userId}.${expiresAt}.${nonce}`;
  const mac = sign(payload);
  if (!mac) return null;

  /* Supabase's tables, not a bespoke migration: a small append-only row is all
   * this needs, and `password_reset_tokens` keeps the audit trail next to the
   * auth records it belongs with. */
  const { error } = await admin.from('password_reset_tokens').insert({
    user_id: userId,
    nonce,
    expires_at: new Date(expiresAt).toISOString(),
  });
  if (error) {
    console.error('[password-reset] could not record token:', error.message);
    return null;
  }
  return { token: `${payload}.${mac}`, expiresAt };
}

export type TokenCheck =
  | { ok: true; userId: string }
  | { ok: false; reason: 'malformed' | 'expired' | 'spent' | 'unknown_user' };

/** Verify a token from a reset link without spending it. */
export async function verifyResetToken(token: string): Promise<TokenCheck> {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return { ok: false, reason: 'malformed' };
  const [userId, expiresRaw, nonce, mac] = parts;
  const expected = sign(`${userId}.${expiresRaw}.${nonce}`);
  if (!expected || !mac) return { ok: false, reason: 'malformed' };

  /* Constant-time compare. A timing oracle on a reset signature is a slow way
   * to lose every account in the firm. */
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'malformed' };

  const expiresAt = Number(expiresRaw);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return { ok: false, reason: 'expired' };

  const admin = createSupabaseAdminClient();
  if (!admin) return { ok: false, reason: 'unknown_user' };

  const { data: row } = await admin
    .from('password_reset_tokens')
    .select('id, used_at, expires_at')
    .eq('user_id', userId)
    .eq('nonce', nonce)
    .maybeSingle();
  if (!row) return { ok: false, reason: 'malformed' };
  if (row.used_at) return { ok: false, reason: 'spent' };
  if (row.expires_at && Date.parse(String(row.expires_at)) < Date.now()) return { ok: false, reason: 'expired' };

  return { ok: true, userId };
}

/**
 * Set the password and spend every outstanding token for that user.
 *
 * Spending all of them, not just the one presented: if an administrator issued
 * a reset and the person also requested one, whichever is used should close the
 * other. A link that still works after the password has been changed is the
 * thing this whole file exists to prevent.
 */
export async function spendTokenAndSetPassword(
  userId: string,
  nonce: string,
  password: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const admin = createSupabaseAdminClient();
  if (!admin) return { ok: false, message: 'Authentication is not configured.' };

  const { error: updateError } = await admin.auth.admin.updateUserById(userId, { password });
  if (updateError) {
    console.error('[password-reset] password update failed:', updateError.message);
    return { ok: false, message: 'The password could not be changed. Ask the administrator for a new link.' };
  }

  const now = new Date().toISOString();
  await admin.from('password_reset_tokens').update({ used_at: now }).eq('user_id', userId).is('used_at', null);
  await admin.from('password_reset_tokens').update({ used_at: now }).eq('user_id', userId).eq('nonce', nonce);

  /* Sign out every existing session. A reset exists precisely because someone
   * else may know the old password; leaving their sessions alive would defeat
   * it. Supabase deletes sessions for the user when asked. */
  await admin.auth.admin.signOut(userId).catch(() => undefined);

  return { ok: true };
}
