import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';
import { sendMessage } from '@/lib/mail/gmail';
import { emailShell, sendEmail } from '@/lib/email';
import { sendViaSmtp, smtpConfigured, smtpDescription } from '@/lib/mail/smtp';

/**
 * Deliver a reset link.
 *
 * In order of preference:
 *
 *  0. The firm's own mailbox over SMTP, when configured. This is the only route
 *     that can put an address the firm actually owns in the From header — a
 *     reset link from hello@agentsplus.online, authenticated against that
 *     mailbox, instead of a personal Gmail address wearing a firm's name. It is
 *     tried first for exactly that reason.
 *
 *  1. A connected Gmail mailbox — but only when the operator has not said
 *     otherwise. If BKM_MAIL_REQUIRE_OWN_DOMAIN is set, a reset will NOT go out
 *     from a personal Gmail address at all: sending the firm's reset link from
 *     somebody's Gmail is precisely what this change exists to stop, and a
 *     silent fallback would quietly undo it while the configuration looked
 *     correct.
 *
 *  1b. A connected Gmail mailbox in the ordinary case. `gmail.modify` already implies `gmail.send`,
 *     the accounts are the firm's real correspondents so delivery is normal,
 *     and there is no per-hour ceiling worth worrying about. This is the path
 *     that actually works for a firm of thirteen.
 *  2. Resend, if somebody configures it later.
 *  3. The Supabase built-in sender, which is capped at a couple of messages an
 *     hour project-wide and often lands in spam — but is better than nothing
 *     when the mailboxes are disconnected.
 *
 * Whichever path is used, the caller is told whether it worked. A reset flow
 * that claims success over a failed send is worse than one that admits it.
 */
/**
 * The name people see in their inbox.
 *
 * It used to be hard-coded to "BKM Associates" while the address underneath was
 * whatever mailbox happened to be connected first, so the message arrived
 * looking like "BKM Associates <joshuamusumbistarboy@gmail.com>" — a personal
 * Gmail address wearing a firm's name. That reads as a spoof to anyone paying
 * attention, and it is the sort of thing a spam filter agrees with.
 *
 * The display name is now configurable and defaults to the platform the firm
 * runs on rather than a person's name. The address still belongs to whichever
 * Gmail account is connected: Gmail refuses to send as an address it has not
 * verified, so the honest choice is a professional *name* over the real,
 * deliverable address — not a fake address that bounces or lands in spam.
 *
 * To send from a firm address instead, add and verify it as a "send as" alias
 * in that Gmail account, then set BKM_MAIL_FROM_NAME / BKM_MAIL_FROM_EMAIL.
 */
export function resetSenderName(): string {
  return process.env.BKM_MAIL_FROM_NAME || process.env.BKM_NOTIFY_FROM_NAME || 'AgentPlus';
}

export async function sendResetLinkEmail(input: {
  to: string;
  fullName: string;
  link: string;
}): Promise<{ ok: true; via: string } | { ok: false; via: string; reason: string }> {
  const subject = 'Reset your BKM password';
  const greeting = input.fullName ? `Hello ${input.fullName.split(/\s+/)[0]},` : 'Hello,';
  const text = [
    greeting,
    '',
    'Someone asked to reset the password for your BKM workspace account. If that was you, open the link below and choose a new password.',
    '',
    input.link,
    '',
    'The link works once and expires in an hour. If you did not ask for this, ignore this message — your password has not changed and nobody can use the link without your inbox.',
    '',
    resetSenderName(),
  ].join('\n');

  /* 0. The firm's own address over SMTP.
   *
   * Tried first and, when it succeeds, nothing else runs: a reset that appears
   * to come from a real firm address is worth more than any of the fallbacks,
   * and sending it twice would be worse than either. A failure here falls
   * through rather than stopping, because a misconfigured SMTP password should
   * not be the reason somebody cannot get back into their account. */
  if (smtpConfigured()) {
    /* Its own variable, deliberately. BKM_MAIL_FROM_EMAIL cannot serve both
     * transports: SMTP may put any address the firm owns in the From header,
     * while Gmail may only ever use the account's own address. One shared
     * variable would mean configuring SMTP silently breaks Gmail. */
    const fromAddress = process.env.BKM_SMTP_FROM || process.env.BKM_SMTP_USER || '';
    if (!fromAddress) {
      console.error('[password-reset] smtp is configured but BKM_MAIL_FROM_EMAIL is not set; falling through');
    } else {
      const smtp = await sendViaSmtp({
        from: { name: resetSenderName(), address: fromAddress },
        to: input.to,
        subject,
        text,
        html: emailShell({ title: subject, body: text.replace(/\n/g, ' ') }),
      });
      if (smtp.ok) return { ok: true, via: `smtp:${fromAddress}` };
      console.error(`[password-reset] smtp send failed (${smtpDescription()}):`, smtp.error);
    }
  }

  /* If the firm's own address is required, stop here rather than fall back.
   * The caller is told plainly, so the person who asked for a reset is not left
   * waiting for a mail that was never sent. */
  const requireOwnDomain = String(process.env.BKM_MAIL_REQUIRE_OWN_DOMAIN ?? '').toLowerCase() === 'true';
  if (requireOwnDomain) {
    console.error('[password-reset] no firm-domain channel available; refusing to fall back to a personal mailbox');
    return {
      ok: false,
      via: 'none',
      reason: 'Password resets are set to send only from the firm address, and that channel is not configured.',
    };
  }

  /* 1. The firm's own mailbox.
   *
   * Prefer a mailbox that is NOT the recipient's own account. Gmail is
   * unreliable about a message addressed to the account that sent it — it can
   * land only in Sent, or be quietly dropped — and the person locked out would
   * then wait for a mail that will never show up in their inbox. With two
   * mailboxes connected there is always a genuine cross-account delivery
   * available, so the reset for Joshua's own account comes from the second
   * mailbox and arrives like any other message. */
  const admin = createSupabaseAdminClient();
  if (admin) {
    const { data: mailboxes } = await admin
      .from('mail_connections')
      .select('id, profile_id, email_address, status')
      .eq('status', 'connected')
      .order('connected_at', { ascending: true });

    const all = mailboxes ?? [];
    const connection = all.find((row) => String(row.email_address).toLowerCase() !== input.to.toLowerCase()) ?? all[0];

    if (connection?.id && connection.profile_id) {
      const token = await getAccessToken(String(connection.profile_id), String(connection.id));
      if (token.ok) {
        try {
          await sendMessage({
            provider: 'google',
            accessToken: token.accessToken,
            /* Always the account's own address. Gmail will not send as an
             * address it has not verified, so offering it one produces a
             * refusal or a rewrite — both worse than an honest address. */
            from: { name: resetSenderName(), address: String(connection.email_address) },
            message: {
              to: [input.to],
              subject,
              text,
              html: emailShell({ title: subject, body: text.replace(/\n/g, ' ') }),
            },
          });
          return { ok: true, via: `gmail:${connection.email_address}` };
        } catch (error) {
          /* Fall through to the next channel rather than fail outright. */
          console.error('[password-reset] gmail send failed:', error instanceof Error ? error.message : error);
        }
      } else {
        console.error('[password-reset] gmail token unavailable:', token.message);
      }
    }
  }

  /* 2. Resend, if configured. */
  const resent = await sendEmail({ to: input.to, subject, text, html: emailShell({ title: subject, body: text.replace(/\n/g, ' ') }) });
  if (resent.ok) return { ok: true, via: 'resend' };
  if (!resent.skipped) console.error('[password-reset] resend failed:', resent.error);

  /* 3. Supabase's own sender, as a last resort. */
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      /* This sends Supabase's template, not ours, so the link in it is
       * Supabase's own and carries the same destination (/reset-password).
       * The page accepts both shapes. */
      const { error } = await supabase.auth.resetPasswordForEmail(input.to, {
        redirectTo: `${process.env.BKM_PUBLIC_URL ?? ''}/reset-password`,
      });
      if (!error) return { ok: true, via: 'supabase' };
      console.error('[password-reset] supabase send failed:', error.message);
    }
  } catch (error) {
    console.error('[password-reset] supabase send threw:', error instanceof Error ? error.message : error);
  }

  return { ok: false, via: 'none', reason: resent.error ?? 'no delivery channel available' };
}
