import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessToken } from '@/lib/mail/tokens';
import { sendMessage } from '@/lib/mail/gmail';
import { emailShell, sendEmail } from '@/lib/email';

/**
 * Deliver a reset link.
 *
 * In order of preference:
 *
 *  1. A connected Gmail mailbox. `gmail.modify` already implies `gmail.send`,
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
    'BKM Associates',
  ].join('\n');

  /* 1. The firm's own mailbox. */
  const admin = createSupabaseAdminClient();
  if (admin) {
    const { data: connection } = await admin
      .from('mail_connections')
      .select('id, profile_id, email_address, status')
      .eq('status', 'connected')
      .order('connected_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (connection?.id && connection.profile_id) {
      const token = await getAccessToken(String(connection.profile_id), String(connection.id));
      if (token.ok) {
        try {
          await sendMessage({
            provider: 'google',
            accessToken: token.accessToken,
            from: { name: 'BKM Associates', address: String(connection.email_address) },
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
