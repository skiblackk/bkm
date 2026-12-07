/**
 * Transactional email.
 *
 * One sender, used by quotations and by the notification fallback. With no
 * RESEND_API_KEY the call reports "not configured" instead of pretending to
 * have sent something — a silent success here would be indistinguishable from
 * the delivery bug this channel exists to prevent.
 */

const DEFAULT_FROM = 'BKM Associates <quotes@bkma.co.ke>';

export function emailConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

export function emailFrom() {
  return process.env.BKM_NOTIFY_FROM_EMAIL || process.env.BKM_QUOTE_FROM_EMAIL || DEFAULT_FROM;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A quiet, branded shell — the same navy/gold as the workspace, no images. */
export function emailShell(input: { title: string; body: string; linkPath?: string | null; baseUrl?: string }) {
  // Never default to a hostname: an email that points at a retired deployment
  // is worse than one with no link at all, because nobody notices it is broken.
  const base = input.baseUrl || process.env.BKM_PUBLIC_URL || process.env.NEXT_PUBLIC_SITE_URL || '';
  const link = input.linkPath ? `${base.replace(/\/$/, '')}${input.linkPath.startsWith('/') ? '' : '/'}${input.linkPath}` : base;
  return `<!doctype html><html><body style="margin:0;background:#f6f5f1;padding:32px 16px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f1c3f">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e6e3da;border-radius:14px;overflow:hidden">
      <tr><td style="padding:22px 28px;background:#0f1c3f;color:#ffffff;font-size:13px;letter-spacing:.14em;text-transform:uppercase">BKM Associates</td></tr>
      <tr><td style="padding:28px">
        <h1 style="margin:0 0 12px;font-size:19px;line-height:1.35;font-weight:600">${escapeHtml(input.title)}</h1>
        <p style="margin:0;font-size:14px;line-height:1.65;color:#475569">${escapeHtml(input.body)}</p>
        <p style="margin:24px 0 0"><a href="${link}" style="display:inline-block;background:#0f1c3f;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;padding:11px 18px;border-radius:8px">Open BKM</a></p>
      </td></tr>
      <tr><td style="padding:16px 28px;border-top:1px solid #e6e3da;font-size:11px;color:#94a3b8">You are receiving this because BKM needs your attention. It is a system alert, not marketing.</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ ok: boolean; id: string | null; skipped?: boolean; error?: string }> {
  const to = String(input.to || '').trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, id: null, error: 'no valid email address' };
  if (!process.env.RESEND_API_KEY) return { ok: false, id: null, skipped: true, error: 'email provider is not configured' };

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: emailFrom(),
        to: [to],
        subject: input.subject,
        text: input.text,
        html: input.html || emailShell({ title: input.subject, body: input.text }),
      }),
    });
    const payload = await response.json().catch(() => ({} as Record<string, unknown>));
    if (!response.ok) {
      return { ok: false, id: null, error: (payload as { message?: string }).message ?? `provider returned ${response.status}` };
    }
    return { ok: true, id: (payload as { id?: string }).id ?? null };
  } catch (error) {
    return { ok: false, id: null, error: error instanceof Error ? error.message : 'email delivery failed' };
  }
}
