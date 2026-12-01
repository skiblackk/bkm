/**
 * Desktop notifications (Web Push).
 *
 * The bell inside BKM only rings while BKM is open, which is exactly when it is
 * least needed. A push subscription belongs to the device, so the operating
 * system raises the alert even when the browser is shut — that is the only way
 * "tell me when I am not in the system" can be true.
 *
 * The VAPID key pair lives in the database (private schema) rather than in a
 * deployment variable, so a redeploy cannot quietly break every subscribed
 * laptop, and the private half is never readable from a signed-in session.
 */
import crypto from 'node:crypto';
import { createSupabaseAdminClient } from './supabase/admin';
import { encryptPushPayload, generateVapidKeys, vapidAuthorization } from './web-push-crypto';

export type PushResult = { sent: number; removed: number; failed: number; reason: string | null };

type Keys = { publicKey: string; privateKey: string; subject: string };

let cached: { keys: Keys | null; at: number } = { keys: null, at: 0 };

/** Keys from the database, with the environment as a last-resort fallback. */
export async function pushKeys(): Promise<Keys | null> {
  if (cached.keys && Date.now() - cached.at < 10 * 60 * 1000) return cached.keys;

  let keys: Keys | null = null;
  const admin = createSupabaseAdminClient();
  if (admin) {
    const { data } = await admin.rpc('bkm_push_keys');
    const record = (data ?? null) as Record<string, string> | null;
    if (record?.vapid_public && record?.vapid_private) {
      keys = {
        publicKey: record.vapid_public,
        privateKey: record.vapid_private,
        subject: record.vapid_subject || 'mailto:quotes@bkma.co.ke',
      };
    }
  }

  if (!keys && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
      subject: process.env.VAPID_SUBJECT || 'mailto:quotes@bkma.co.ke',
    };
  }

  cached = { keys, at: Date.now() };
  return keys;
}

export async function getVapidPublicKey(): Promise<string | null> {
  const keys = await pushKeys();
  return keys?.publicKey ?? null;
}

export type PushPayload = {
  title: string;
  body: string;
  linkPath?: string | null;
  tag?: string | null;
  category?: string | null;
};

/**
 * Send one notification to every device a person has subscribed.
 *
 * Dead subscriptions (the browser was reinstalled, the profile wiped) answer
 * 404/410 and are removed, so the table does not fill with endpoints that can
 * never deliver. Anything else is recorded and retried by the dispatcher.
 */
export async function sendPushToProfile(profileId: string, payload: PushPayload): Promise<PushResult> {
  const keys = await pushKeys();
  if (!keys) return { sent: 0, removed: 0, failed: 0, reason: 'push keys are not configured' };

  const admin = createSupabaseAdminClient();
  if (!admin) return { sent: 0, removed: 0, failed: 0, reason: 'database is not configured' };

  const { data: subscriptions } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('profile_id', profileId);

  if (!subscriptions?.length) return { sent: 0, removed: 0, failed: 0, reason: 'no subscribed device' };

  const body = JSON.stringify({
    title: payload.title,
    body: payload.body,
    linkPath: payload.linkPath ?? '/',
    tag: payload.tag ?? null,
    category: payload.category ?? null,
  });

  let sent = 0;
  let removed = 0;
  let failed = 0;
  let lastReason: string | null = null;

  await Promise.all(subscriptions.map(async (row) => {
    try {
      const subscription = { endpoint: String(row.endpoint), keys: { p256dh: String(row.p256dh), auth: String(row.auth) } };
      const response = await fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: String(24 * 60 * 60),
          Urgency: payload.category === 'leave' || payload.category === 'access' ? 'high' : 'normal',
          Authorization: vapidAuthorization(subscription.endpoint, keys),
        },
        body: new Uint8Array(encryptPushPayload(Buffer.from(body, 'utf8'), subscription)),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const failure = new Error(`push service ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`) as Error & { statusCode?: number };
        failure.statusCode = response.status;
        throw failure;
      }
      sent += 1;
      await admin.from('push_subscriptions')
        .update({ last_used_at: new Date().toISOString(), failed_at: null, failure_reason: null })
        .eq('id', row.id);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        removed += 1;
        await admin.from('push_subscriptions').delete().eq('id', row.id);
        return;
      }
      failed += 1;
      lastReason = error instanceof Error ? error.message : 'push delivery failed';
      await admin.from('push_subscriptions')
        .update({ failed_at: new Date().toISOString(), failure_reason: lastReason.slice(0, 300) })
        .eq('id', row.id);
    }
  }));

  return { sent, removed, failed, reason: lastReason };
}
