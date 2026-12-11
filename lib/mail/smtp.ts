import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Sending as a real firm address, over SMTP.
 *
 * Until now there was no way to send *as* an address the firm owns. The Gmail
 * path can only send as the connected account's own address, because Gmail
 * refuses anything it has not verified — which is why system mail arrived
 * labelled "AgentPlus" but underneath was a personal Gmail. Resend would work
 * but has never been configured. Supabase's built-in sender is capped at a
 * couple of messages an hour.
 *
 * SMTP is the missing route. A mailbox on the firm's own domain, reached with
 * the credentials its provider issued, can put any address it owns in the From
 * header and deliver it properly. Zoho — where hello@agentsplus.online lives —
 * is reached as smtp.zoho.com on 465 (implicit TLS) or 587 (STARTTLS).
 *
 * Configuration, all optional, in this order of preference:
 *
 *   BKM_SMTP_URL        a single connection string; if present it wins, because
 *                       it is the least ambiguous way to say what to connect to.
 *                       smtps://user:pass@smtp.zoho.com:465
 *   BKM_SMTP_HOST       hostname, e.g. smtp.zoho.com
 *   BKM_SMTP_PORT       defaults to 465 when secure, 587 otherwise
 *   BKM_SMTP_USER       the mailbox that authenticates
 *   BKM_SMTP_PASSWORD   its password or app-specific password
 *   BKM_SMTP_SECURE     'true' / 'false'; inferred from the port when absent
 *
 * The From address is separately controlled by BKM_MAIL_FROM_EMAIL, so the
 * sending identity is not tied to whichever mailbox happens to authenticate.
 *
 * A short-lived transporter is cached per process: reconnecting on every reset
 * would add a TLS handshake to a flow the user is already waiting on, but
 * keeping one alive for ever would leak sockets across deploys.
 */

let cached: { transporter: Transporter; key: string } | null = null;

export function smtpConfigured(): boolean {
  return Boolean((process.env.BKM_SMTP_URL && process.env.BKM_SMTP_URL.trim()) || (process.env.BKM_SMTP_HOST && process.env.BKM_SMTP_HOST.trim()));
}

/** A description of the connection for diagnostics — never the password. */
export function smtpDescription(): string {
  if (process.env.BKM_SMTP_URL) {
    try {
      const url = new URL(process.env.BKM_SMTP_URL);
      return `${url.hostname}:${url.port || (url.protocol === 'smtps:' ? '465' : '587')} as ${url.username || '(no user)'}`;
    } catch {
      return 'BKM_SMTP_URL is not a valid URL';
    }
  }
  if (process.env.BKM_SMTP_HOST) {
    const port = process.env.BKM_SMTP_PORT || (process.env.BKM_SMTP_SECURE === 'true' ? '465' : '587');
    return `${process.env.BKM_SMTP_HOST}:${port} as ${process.env.BKM_SMTP_USER || '(no user)'}`;
  }
  return 'not configured';
}

function buildTransporter(): Transporter {
  const url = process.env.BKM_SMTP_URL?.trim();

  /* An explicit connection string is the whole configuration. Nodemailer reads
   * the protocol, host, port and credentials from it. */
  if (url) {
    return nodemailer.createTransport(url);
  }

  const host = process.env.BKM_SMTP_HOST?.trim();
  if (!host) throw new Error('SMTP is not configured.');

  const port = Number(process.env.BKM_SMTP_PORT ?? (process.env.BKM_SMTP_SECURE === 'true' ? 465 : 587));
  /* 465 is implicit TLS; every other port here is STARTTLS. Getting this
   * backwards produces a hang rather than an error, so it is inferred rather
   * than left to a default that is right half the time. */
  const secure = process.env.BKM_SMTP_SECURE ? process.env.BKM_SMTP_SECURE === 'true' : port === 465;

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: process.env.BKM_SMTP_USER
      ? { user: process.env.BKM_SMTP_USER, pass: process.env.BKM_SMTP_PASSWORD ?? '' }
      : undefined,
    /* A provider that starts refusing connections should surface as a failed
     * send within the time a person will wait, not as a request that times out
     * on the platform. */
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

function transporterFor(key: string): Transporter {
  if (cached && cached.key === key) return cached.transporter;
  const transporter = buildTransporter();
  cached = { transporter, key };
  return transporter;
}

export type SmtpResult = { ok: boolean; id: string | null; skipped?: boolean; error?: string };

export async function sendViaSmtp(input: {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}): Promise<SmtpResult> {
  if (!smtpConfigured()) return { ok: false, id: null, skipped: true, error: 'SMTP is not configured.' };

  try {
    /* Keyed on the connection settings so a changed password or host builds a
     * fresh transporter rather than reusing a channel that is now invalid. */
    const key = [process.env.BKM_SMTP_URL, process.env.BKM_SMTP_HOST, process.env.BKM_SMTP_PORT, process.env.BKM_SMTP_USER, process.env.BKM_SMTP_SECURE].join('|');
    const transporter = transporterFor(key);

    const info = await transporter.sendMail({
      from: { name: input.from.name, address: input.from.address },
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      replyTo: input.replyTo,
      /* Providers rewrite headers if these are absent, and a reset email that
       * arrives with the provider's own envelopes is one more thing that looks
       * like phishing. */
      headers: { 'X-Entity-Ref-ID': `${Date.now()}-${Math.random().toString(36).slice(2, 10)}` },
    });

    return { ok: true, id: info.messageId ?? null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    /* Wrong credentials and refused connections are configuration faults, not
     * delivery faults. Saying which of the two it was is the difference between
     * a five-minute fix and a support thread. */
    cached = null;
    return { ok: false, id: null, error: message };
  }
}
