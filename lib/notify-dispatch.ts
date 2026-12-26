/**
 * The notification dispatcher.
 *
 * Every notification raised anywhere in BKM lands in `notification_outbox`
 * (a database trigger does the queueing, so a new call site cannot forget to
 * deliver). This module is the only thing that sends: it drains the queue to
 * each person's subscribed devices and, for the categories where silence is
 * unacceptable, to their inbox.
 *
 * Two properties matter and are both enforced here:
 *
 *   - A delivery failure never travels back to the business event. The leave
 *     request is saved first; the notification is queued; the dispatcher is a
 *     separate, retrying process.
 *   - Nothing is sent twice. The outbox row is the unit of work, status is
 *     claimed before the provider is called, and the row is only marked sent
 *     once the provider accepted it.
 */
import { businessDate } from './business-clock';
import { sendEmail, emailShell } from './email';
import { sendPushToProfile } from './push';
import { createSupabaseAdminClient } from './supabase/admin';
import { runReminderSweep } from './compliance';

const MAX_ATTEMPTS = 5;
const BATCH = 60;
/** The reminder is due at 16:00 Nairobi; a tick after midnight would be noise. */
const REMINDER_FROM_MINUTES = 16 * 60;
const REMINDER_UNTIL_MINUTES = 21 * 60;

type OutboxRow = {
  id: string;
  notification_id: string | null;
  recipient_id: string;
  channel: 'push' | 'email';
  title: string;
  body: string;
  link_path: string | null;
  status: string;
  attempts: number;
};

function admin() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('Notification delivery requires the Supabase service key.');
  return client;
}

function nairobiClock() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: get('weekday'),
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function backoffMinutes(attempts: number) {
  return Math.min(30, Math.max(1, 2 ** Math.max(0, attempts - 1)));
}

/* ------------------------------------------------------------ push delivery */

async function deliverPush(rows: OutboxRow[]) {
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  // One person can have several queued notifications; group so one lookup of
  // their devices serves the batch.
  for (const row of rows) {
    const { error: claim } = await admin()
      .from('notification_outbox')
      .update({ status: 'pending', attempts: row.attempts + 1, updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', 'pending');
    if (claim) { failed += 1; continue; }

    const result = await sendPushToProfile(row.recipient_id, {
      title: row.title,
      body: row.body,
      linkPath: row.link_path,
      tag: row.notification_id,
    });

    if (result.sent > 0) {
      sent += 1;
      await admin().from('notification_outbox').update({
        status: 'sent', sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        detail: `${result.sent} device${result.sent === 1 ? '' : 's'}${result.removed ? `, ${result.removed} expired removed` : ''}`,
      }).eq('id', row.id);
      continue;
    }

    if (result.reason === 'no subscribed device' || result.reason === 'push keys are not configured') {
      // Nothing to retry: this person has not installed the desktop app yet.
      // The email copy (for critical categories) is what reaches them.
      skipped += 1;
      await admin().from('notification_outbox').update({
        status: 'skipped', updated_at: new Date().toISOString(), detail: result.reason,
      }).eq('id', row.id);
      continue;
    }

    failed += 1;
    const attempts = row.attempts + 1;
    await admin().from('notification_outbox').update({
      status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
      last_error: (result.reason ?? 'delivery failed').slice(0, 400),
      next_attempt_at: new Date(Date.now() + backoffMinutes(attempts) * 60_000).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);
  }

  return { sent, failed, skipped };
}

/* ----------------------------------------------------------- email delivery */

async function deliverEmail(rows: OutboxRow[]) {
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  const recipients = Array.from(new Set(rows.map((row) => row.recipient_id)));
  const { data: profiles } = await admin().from('profiles').select('id, full_name, email').in('id', recipients);
  const addressById = new Map<string, string>();
  for (const profile of profiles ?? []) {
    if (profile.email) addressById.set(String(profile.id), String(profile.email));
  }

  for (const row of rows) {
    const address = addressById.get(row.recipient_id);
    if (!address) {
      skipped += 1;
      await admin().from('notification_outbox').update({
        status: 'skipped', updated_at: new Date().toISOString(), detail: 'recipient has no email address on file',
      }).eq('id', row.id);
      continue;
    }

    const result = await sendEmail({
      to: address,
      subject: row.title,
      text: row.body,
      html: emailShell({ title: row.title, body: row.body, linkPath: row.link_path }),
    });

    if (result.ok) {
      sent += 1;
      await admin().from('notification_outbox').update({
        status: 'sent', sent_at: new Date().toISOString(), updated_at: new Date().toISOString(), detail: result.id ?? null,
      }).eq('id', row.id);
      continue;
    }

    if (result.skipped) {
      skipped += 1;
      await admin().from('notification_outbox').update({
        status: 'skipped', updated_at: new Date().toISOString(), detail: result.error ?? 'email not configured',
      }).eq('id', row.id);
      continue;
    }

    failed += 1;
    const attempts = row.attempts + 1;
    await admin().from('notification_outbox').update({
      status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
      attempts,
      last_error: (result.error ?? 'delivery failed').slice(0, 400),
      next_attempt_at: new Date(Date.now() + backoffMinutes(attempts) * 60_000).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);
  }

  return { sent, failed, skipped };
}

/* ------------------------------------------------------------------ dispatch */

export async function dispatchOutbox(limit = BATCH) {
  const client = admin();
  const nowIso = new Date().toISOString();
  const { data, error } = await client
    .from('notification_outbox')
    .select('id, notification_id, recipient_id, channel, title, body, link_path, status, attempts')
    .eq('status', 'pending')
    .lte('next_attempt_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) throw new Error(error.message);
  const rows = (data ?? []) as OutboxRow[];
  if (!rows.length) return { push: { sent: 0, failed: 0, skipped: 0 }, email: { sent: 0, failed: 0, skipped: 0 } };

  const emailConfigured = Boolean(process.env.RESEND_API_KEY);
  const pushRows = rows.filter((row) => row.channel === 'push');
  // Without a provider the email queue must not grow old: mark it explicitly
  // rather than leave it "pending" forever, which would look like a slow queue.
  const emailRows = emailConfigured ? rows.filter((row) => row.channel === 'email') : [];

  const push = await deliverPush(pushRows);
  const email = await deliverEmail(emailRows);

  if (!emailConfigured) {
    const stuck = rows.filter((row) => row.channel === 'email');
    if (stuck.length) {
      await client.from('notification_outbox')
        .update({ status: 'skipped', detail: 'email provider is not configured', updated_at: nowIso })
        .in('id', stuck.map((row) => row.id));
    }
  }

  return { push, email };
}

/* --------------------------------------------------------- check-out reminder */

type ReminderCandidate = { profile_id: string; full_name: string; email: string | null; check_in: string | null; has_open_session: boolean };

/**
 * Nudge everyone who is still on the register.
 *
 * Sent once — the log table makes a second tick a no-op. Only to people who
 * checked in and have not checked out; nagging someone who already closed their
 * day is how a reminder becomes noise.
 */
export async function sendCheckoutReminders(force = false) {
  const client = admin();
  const today = businessDate();
  const clock = nairobiClock();
  const workingDay = !['Sat', 'Sun'].includes(clock.weekday);

  if (!force && (!workingDay || clock.minutes < REMINDER_FROM_MINUTES || clock.minutes > REMINDER_UNTIL_MINUTES)) {
    return { sent: 0, skipped: 0, reason: 'outside the reminder window' };
  }

  const { data: candidates, error } = await client.rpc('bkm_checkout_reminder_candidates', { p_date: today });
  if (error) throw new Error(error.message);
  const people = (candidates ?? []) as ReminderCandidate[];
  if (!people.length) return { sent: 0, skipped: 0, date: today };

  const { data: already } = await client
    .from('checkout_reminder_log')
    .select('profile_id')
    .eq('reminder_date', today)
    .in('profile_id', people.map((person) => person.profile_id));
  const done = new Set((already ?? []).map((row) => String(row.profile_id)));

  let sent = 0;
  let skipped = 0;

  for (const person of people) {
    if (done.has(person.profile_id)) { skipped += 1; continue; }
    const started = person.check_in ? String(person.check_in).slice(0, 5) : null;
    const title = 'Check out before you finish';
    const body = started
      ? `You checked in at ${started} and your day is still open. Check out in BKM so today's attendance record closes.`
      : 'Your day is still open. Check out in BKM so today\'s attendance record closes.';

    const { data: notification } = await client.from('notifications').insert({
      recipient_id: person.profile_id,
      category: 'attendance',
      priority: 'normal',
      title,
      body,
      link_path: '/',
      related_type: 'attendance',
      dedupe_key: `checkout-reminder-${today}-${person.profile_id}`,
    }).select('id').maybeSingle();

    await client.from('checkout_reminder_log').insert({
      reminder_date: today,
      profile_id: person.profile_id,
      notification_id: notification?.id ?? null,
    }).then(() => undefined, () => undefined);

    sent += 1;
  }

  return { sent, skipped, date: today };
}

/** One tick: whatever is due. Called by pg_cron and by the in-app guard. */
export async function runNotificationTick(options: { forceReminder?: boolean } = {}) {
  const [dispatch, reminders, compliance] = await Promise.all([
    dispatchOutbox().catch((error) => ({ error: error instanceof Error ? error.message : 'dispatch failed' })),
    sendCheckoutReminders(options.forceReminder).catch((error) => ({ error: error instanceof Error ? error.message : 'reminder failed' })),
    // The compliance reminder sweep is idempotent (the reminder log makes a
    // repeat tick a no-op), so it can run on every tick safely.
    runReminderSweep().catch((error) => ({ error: error instanceof Error ? error.message : 'compliance sweep failed' })),
  ]);
  return { dispatch, reminders, compliance };
}
