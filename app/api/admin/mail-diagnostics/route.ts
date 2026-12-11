import { NextResponse } from 'next/server';
import { getDemoSession } from '@/lib/auth';
import { smtpConfigured, smtpDescription, sendViaSmtp } from '@/lib/mail/smtp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/mail-diagnostics
 * GET /api/admin/mail-diagnostics?send=you@example.com
 *
 * Answers, without guessing, which channel a reset email would use and whether
 * it can actually deliver. The optional `send` parameter performs a real send
 * so a configuration can be proved rather than assumed — a reset link that
 * silently fails is the exact failure this whole flow exists to avoid.
 *
 * Reports whether credentials are present, never their values.
 */
export async function GET(request: Request) {
  const session = await getDemoSession();
  if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });
  if (!session.isAdmin) return NextResponse.json({ error: 'Only an administrator can inspect mail delivery.' }, { status: 403 });

  const url = new URL(request.url);
  const to = url.searchParams.get('send');

  const channels = [
    {
      name: 'smtp',
      configured: smtpConfigured(),
      detail: smtpDescription(),
      from: process.env.BKM_SMTP_FROM ?? null,
      note: smtpConfigured()
        ? 'Tried first. Can send as any address the firm owns.'
        : 'Not configured. To send as hello@agentsplus.online, set BKM_SMTP_HOST/PORT/USER/PASSWORD and BKM_SMTP_FROM.',
    },
    {
      name: 'resend',
      configured: Boolean(process.env.RESEND_API_KEY),
      detail: process.env.RESEND_API_KEY ? 'key present' : 'RESEND_API_KEY is not set',
      from: process.env.BKM_NOTIFY_FROM_EMAIL ?? process.env.BKM_QUOTE_FROM_EMAIL ?? 'BKM Associates <quotes@bkma.co.ke>',
      note: 'Requires a domain verified in Resend. Its free tier limits the number of messages it will send per day.',
    },
    {
      name: 'gmail',
      configured: true,
      detail: 'uses the connected mailbox token',
      from: process.env.BKM_MAIL_FROM_EMAIL ?? '(the connected account’s own address)',
      note: 'Can only ever send as the connected account’s own address — Gmail refuses anything unverified.',
    },
  ];

  const firstUsable = channels.find((channel) => channel.configured)?.name ?? 'none';

  let sendResult: Record<string, unknown> | null = null;
  if (to) {
    const sender = process.env.BKM_SMTP_FROM || process.env.BKM_SMTP_USER || '';
    if (!smtpConfigured()) {
      sendResult = { attempted: false, reason: 'SMTP is not configured, so there is nothing to test on that channel.' };
    } else if (!sender) {
      sendResult = { attempted: false, reason: 'BKM_SMTP_FROM (or BKM_SMTP_USER) is not set, so there is no From address.' };
    } else {
      const started = Date.now();
      const outcome = await sendViaSmtp({
        from: { name: process.env.BKM_MAIL_FROM_NAME || 'AgentPlus', address: sender },
        to,
        subject: 'BKM mail test — this is not a password reset',
        text: `This is a delivery test from the BKM workspace.\n\nIf you can read this, mail from ${sender} is working and password reset links will send from the same address.\n\nNo action is needed.`,
        html: `<p>This is a delivery test from the BKM workspace.</p><p>If you can read this, mail from <strong>${sender}</strong> is working and password reset links will send from the same address.</p><p>No action is needed.</p>`,
      });
      sendResult = { attempted: true, to, from: sender, ok: outcome.ok, error: outcome.error ?? null, messageId: outcome.id, tookMs: Date.now() - started };
    }
  }

  return NextResponse.json({
    firstChannelUsed: firstUsable,
    displayName: process.env.BKM_MAIL_FROM_NAME ?? 'AgentPlus',
    channels,
    sendResult,
  });
}
