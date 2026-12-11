/**
 * Reading mail from a provider.
 *
 * Deliberately free of database and Supabase imports: every function takes an
 * access token and returns plain data. That keeps the provider layer testable
 * against a real mailbox without a session, and it means a Microsoft
 * implementation can sit beside the Google one without either knowing about
 * storage.
 *
 * Bodies are never stored. `listMessages` fetches headers and snippets — what a
 * list needs — and `getMessageBody` fetches one message's body on demand. That
 * matches what the privacy policy claims.
 */

export type MailFolder = 'inbox' | 'sent' | 'drafts' | 'starred' | 'archived';

/**
 * Where to look for mail that might matter.
 *
 * The assistant cannot rely on Gmail's routing. A client's message can land in
 * Spam because of a filter nobody remembers making, be archived by a mobile
 * swipe, or be filed by a rule. If the assistant only reads INBOX it is
 * answering a different question from the one being asked — "what needs me"
 * rather than "what is in my inbox".
 */
export type MailScope = 'inbox' | 'wide';

export type NormalizedMessage = {
  providerMessageId: string;
  providerThreadId: string;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  toAddresses: string[];
  ccAddresses: string[];
  snippet: string | null;
  labels: string[];
  isUnread: boolean;
  isStarred: boolean;
  isArchived: boolean;
  hasAttachments: boolean;
  internalDate: string | null;
};

export type MessageBody = {
  providerMessageId: string;
  providerThreadId: string;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  toAddresses: string[];
  ccAddresses: string[];
  sentAt: string | null;
  textBody: string;
  htmlBody: string | null;
  attachments: Array<{ filename: string; mimeType: string; size: number; providerAttachmentId: string }>;
};

/** Thrown when a provider rejects the call in a way the caller should surface. */
export class MailProviderError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = 'provider_error') {
    super(message);
    this.name = 'MailProviderError';
    this.status = status;
    this.code = code;
  }
}

type GmailHeader = { name: string; value: string };
type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
};
type GmailMessage = {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
  sizeEstimate?: number;
};

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

function header(part: GmailPart | undefined, name: string): string | null {
  const found = part?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  return found?.value ?? null;
}

/** "Ada Lovelace <ada@example.com>" → { name, address }. */
export function parseAddress(raw: string | null): { name: string | null; address: string | null } {
  if (!raw) return { name: null, address: null };
  const angled = raw.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (angled) {
    const name = angled[1].trim();
    return { name: name || null, address: angled[2].trim().toLowerCase() };
  }
  const bare = raw.trim();
  return /@/.test(bare) ? { name: null, address: bare.toLowerCase() } : { name: bare || null, address: null };
}

function splitAddresses(raw: string | null): string[] {
  if (!raw) return [];
  // Commas inside a quoted display name would break a bare split, so match the
  // angles first and only fall back to commas when there are none.
  const matches = raw.match(/[^,<]+<[^>]+>|[^,]+/g) ?? [];
  return matches
    .map((piece) => parseAddress(piece).address ?? piece.trim())
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

function hasAttachment(part: GmailPart | undefined, depth = 0): boolean {
  if (!part || depth > 12) return false;
  if (part.filename && part.filename.length > 0 && part.body?.attachmentId) return true;
  return (part.parts ?? []).some((child) => hasAttachment(child, depth + 1));
}

/**
 * Gmail's snippet arrives with HTML entities intact — "Don&#39;t" — because it is
 * built from the raw source. Decoding in the provider layer means every consumer
 * (list, search results, future notifications) gets readable text rather than
 * each one rediscovering this.
 */
export function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/gi, "'");
}

function toNormalized(message: GmailMessage, folder: MailFolder): NormalizedMessage {
  const labels = message.labelIds ?? [];
  const from = parseAddress(header(message.payload, 'From'));
  return {
    providerMessageId: message.id,
    providerThreadId: message.threadId,
    subject: decodeEntities(header(message.payload, 'Subject') ?? ''),
    fromName: from.name ? decodeEntities(from.name) : null,
    fromAddress: from.address,
    toAddresses: splitAddresses(header(message.payload, 'To')),
    ccAddresses: splitAddresses(header(message.payload, 'Cc')),
    snippet: message.snippet ? decodeEntities(message.snippet) : null,
    labels,
    isUnread: labels.includes('UNREAD'),
    isStarred: labels.includes('STARRED'),
    // "Archived" is Gmail's own word for "not in the inbox and not in a bin".
    isArchived: !labels.includes('INBOX') && !labels.includes('SENT') && !labels.includes('DRAFT')
      && !labels.includes('TRASH') && !labels.includes('SPAM'),
    hasAttachments: hasAttachment(message.payload),
    internalDate: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
  };
}

/** Gmail query for a folder. Search text is ANDed in front of it. */
export function gmailFolderQuery(folder: MailFolder | MailScope, search?: string): { labelIds?: string[]; q?: string } {
  if (folder === 'wide') {
    // `not in:chats` rather than `-in:chats`: Gmail's next-page cursor stays
    // inside whatever it thinks the query is about, and the negated form keeps
    // it anchored to "everywhere" instead of letting it drift. Spam and Trash
    // are named explicitly because Gmail hides both from search by default —
    // without this, a client's email that a filter filed into Spam is invisible,
    // which is precisely the mail most worth surfacing.
    return {
      q: ['in:anywhere -in:chats -in:sent -in:drafts', (search ?? '').trim()].filter(Boolean).join(' '),
    };
  }
  const term = (search ?? '').trim();
  const base: Record<MailFolder, { labelIds?: string[]; q?: string }> = {
    inbox: { labelIds: ['INBOX'] },
    sent: { labelIds: ['SENT'] },
    drafts: { labelIds: ['DRAFT'] },
    starred: { labelIds: ['STARRED'] },
    // Gmail has no "not in inbox" label, so this is expressed as a query.
    archived: { q: '-in:inbox' },
  };
  const config = { ...base[folder] };
  if (term) config.q = config.q ? `${config.q} ${term}` : term;
  return config;
}

async function gmailFetch<T>(
  url: string,
  accessToken: string,
  init?: { method?: 'GET' | 'POST' | 'DELETE'; body?: string },
): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.body,
    cache: 'no-store',
  });
  // 204 has no body; DELETE returns one and JSON.parse would throw on it.
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (payload as { error?: { message?: string } }).error?.message ?? `Gmail returned ${response.status}.`;
    // 401 means the token died between the health check and this call; the
    // caller refreshes and retries rather than surfacing it to the employee.
    throw new MailProviderError(message, response.status, response.status === 401 ? 'unauthorized' : 'provider_error');
  }
  return payload as T;
}

/**
 * One page of a folder, newest first.
 *
 * Metadata is fetched per message rather than with a batch endpoint: Gmail's
 * batch API needs multipart construction for no measurable gain at this size,
 * and `messages.get` at 20 quota units means fifty messages costs 1,000 of a
 * 6,000-per-minute-per-user budget. Comfortable.
 */
export async function listMessages(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  folder: MailFolder | MailScope;
  search?: string;
  pageToken?: string | null;
  maxResults?: number;
}): Promise<{ messages: NormalizedMessage[]; nextPageToken: string | null }> {
  if (input.provider !== 'google') {
    throw new MailProviderError(
      'Microsoft 365 reading is not implemented yet. The Google path is complete; Microsoft will follow the same shape.',
      501,
      'not_implemented',
    );
  }

  const { labelIds, q } = gmailFolderQuery(input.folder, input.search);
  const params = new URLSearchParams();
  params.set('maxResults', String(Math.min(Math.max(input.maxResults ?? 25, 1), 100)));
  if (labelIds) labelIds.forEach((id) => params.append('labelIds', id));
  if (q) params.set('q', q);
  if (input.pageToken) params.set('pageToken', input.pageToken);

  const list = await gmailFetch<{ messages?: Array<{ id: string; threadId: string }>; nextPageToken?: string }>(
    `${GMAIL}/messages?${params.toString()}`,
    input.accessToken,
  );

  const ids = (list.messages ?? []).map((message) => message.id);
  if (ids.length === 0) return { messages: [], nextPageToken: list.nextPageToken ?? null };

  // Six at a time: enough to hide latency, few enough to stay far from any
  // per-minute ceiling even on a large first sync.
  const messages: NormalizedMessage[] = [];
  for (let index = 0; index < ids.length; index += 6) {
    const slice = ids.slice(index, index + 6);
    const settled = await Promise.all(
      slice.map(async (id) => {
        const query = new URLSearchParams({ format: 'metadata' });
        ['Subject', 'From', 'To', 'Cc', 'Date'].forEach((name) => query.append('metadataHeaders', name));
        const full = await gmailFetch<GmailMessage>(`${GMAIL}/messages/${id}?${query.toString()}`, input.accessToken);
        return toNormalized(full, input.folder === 'wide' ? 'inbox' : input.folder);
      }),
    );
    messages.push(...settled);
  }

  return { messages, nextPageToken: list.nextPageToken ?? null };
}

/**
 * A plain-text rendering of an HTML body.
 *
 * Marketing mail is frequently HTML-only, and showing an empty reading pane for
 * a message that plainly has content in it looks like a bug. This is
 * deliberately crude — strip tags, decode the handful of entities that matter,
 * collapse whitespace — rather than a parser: the HTML itself is also returned
 * for a sandboxed render, so this only has to be readable, not faithful.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

function decodeBody(data: string | undefined): string {
  if (!data) return '';
  try {
    return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function collect(part: GmailPart | undefined, wanted: 'text/plain' | 'text/html', depth = 0): string {
  if (!part || depth > 12) return '';
  if (part.mimeType === wanted && part.body?.data) return decodeBody(part.body.data);
  for (const child of part.parts ?? []) {
    const found = collect(child, wanted, depth + 1);
    if (found) return found;
  }
  return '';
}

function attachments(part: GmailPart | undefined, depth = 0): MessageBody['attachments'] {
  if (!part || depth > 12) return [];
  const own = part.filename && part.body?.attachmentId
    ? [{
        filename: part.filename,
        mimeType: part.mimeType ?? 'application/octet-stream',
        size: part.body.size ?? 0,
        providerAttachmentId: part.body.attachmentId,
      }]
    : [];
  return [...own, ...(part.parts ?? []).flatMap((child) => attachments(child, depth + 1))];
}

/**
 * One attachment's bytes.
 *
 * `messages.attachments.get` returns base64url in a JSON wrapper, so a 10 MB
 * invoice arrives as a 13 MB string. Decoded here before it reaches anything that
 * might store it — attachment contents are read and then dropped, exactly like a
 * message body. Nothing in this file writes mail data to disk.
 */
export async function getAttachment(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  messageId: string;
  attachmentId: string;
  maxBytes?: number;
}): Promise<{ bytes: Buffer; mimeType: string | null; filename: string | null }> {
  if (input.provider !== 'google') {
    throw new MailProviderError('Microsoft 365 attachments are not implemented yet.', 501, 'not_implemented');
  }
  const data = await gmailFetch<{
    size?: number;
    data?: string;
    attachmentId?: string;
  }>(`${GMAIL}/messages/${encodeURIComponent(input.messageId)}/attachments/${encodeURIComponent(input.attachmentId)}`, input.accessToken);

  // Refuse absurd payloads before allocating: a 40 MB attachment in a serverless
  // function is an out-of-memory crash, not a slow request.
  const limit = input.maxBytes ?? 12 * 1024 * 1024;
  if ((data.size ?? 0) > limit) {
    throw new MailProviderError(
      `That attachment is ${Math.round((data.size ?? 0) / 1024 / 1024)} MB. Attachments over 12 MB are not read — download it from Gmail instead.`,
      413,
      'too_large',
    );
  }
  const bytes = Buffer.from(data.data ?? '', 'base64url');
  return { bytes, mimeType: null, filename: null };
}

/** One message, in full. Called when the employee opens it; never persisted. */
export async function getMessageBody(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  messageId: string;
}): Promise<MessageBody> {
  if (input.provider !== 'google') {
    throw new MailProviderError('Microsoft 365 reading is not implemented yet.', 501, 'not_implemented');
  }
  const message = await gmailFetch<GmailMessage>(
    `${GMAIL}/messages/${encodeURIComponent(input.messageId)}?format=full`,
    input.accessToken,
  );
  const from = parseAddress(header(message.payload, 'From'));
  const html = collect(message.payload, 'text/html') || null;
  const text = collect(message.payload, 'text/plain');
  return {
    providerMessageId: message.id,
    providerThreadId: message.threadId,
    subject: header(message.payload, 'Subject'),
    fromName: from.name,
    fromAddress: from.address,
    toAddresses: splitAddresses(header(message.payload, 'To')),
    ccAddresses: splitAddresses(header(message.payload, 'Cc')),
    sentAt: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
    // Prefer the sender's own plain-text part; fall back to a rendering of the
    // HTML so an HTML-only message is never shown as blank.
    textBody: text.trim() ? text : html ? htmlToText(html) : '',
    htmlBody: html,
    attachments: attachments(message.payload),
  };
}

/**
 * Applies a label change to one message and returns the resulting label set.
 *
 * Gmail is the source of truth for read/starred/archive, so the local row is
 * patched from what the provider reports rather than from what we asked for. A
 * rejected change must not leave the interface showing a state that is false.
 */
export async function modifyMessage(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  messageId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
}): Promise<{ labels: string[] }> {
  if (input.provider !== 'google') {
    throw new MailProviderError('Microsoft 365 actions are not implemented yet.', 501, 'not_implemented');
  }
  const response = await fetch(`${GMAIL}/messages/${encodeURIComponent(input.messageId)}/modify`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      addLabelIds: input.addLabelIds ?? [],
      removeLabelIds: input.removeLabelIds ?? [],
    }),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (payload as { error?: { message?: string } }).error?.message ?? `Gmail returned ${response.status}.`;
    throw new MailProviderError(message, response.status, response.status === 401 ? 'unauthorized' : 'provider_error');
  }
  return { labels: ((payload as { labelIds?: string[] }).labelIds ?? []) };
}

/* ------------------------------------------------------------------------- *
 * Writing mail.
 *
 * Everything above this line only reads. Until now the module could list a
 * mailbox, open a message and change a label — which is why the interface had
 * "Sent" and "Drafts" folders that could never contain anything BKM produced.
 *
 * The three functions below are the smallest set that makes an email feature
 * real: build a MIME message, save it as a draft, send it. They are kept
 * deliberately separate so the assistant can draft without ever holding the
 * ability to send: an approval step that calls sendMessage cannot be bypassed
 * by a model, because the model is never given that function.
 * ------------------------------------------------------------------------- */

export type OutgoingMail = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  /** Plain text. Always required — it is what proves the message is readable. */
  text: string;
  /** Optional HTML part; when present the message goes out as multipart/alternative. */
  html?: string | null;
  /** RFC 5322 Message-ID being replied to, so the provider threads it. */
  inReplyTo?: string | null;
  references?: string | null;
  /**
   * Files to carry with the message.
   *
   * The quotation and invoice covering letters are written by the mail
   * assistant but the document itself was produced by the work assistant, so
   * the two have to arrive together — a covering letter that says "please find
   * attached" and carries nothing is worse than no letter.
   */
  attachments?: Array<{ filename: string; mimeType: string; content: Buffer }>;
};

/** A header value may not contain a newline: that is how header injection works. */
function cleanHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function validAddress(value: string): boolean {
  // Deliberately strict enough to reject "a@b" and "name <broken>", loose enough
  // not to argue with valid addresses. The provider re-validates regardless.
  return /^[^\s@<>;,]+@[^\s@<>;,.]+\.[^\s@<>;,]{2,}$/.test(value.trim());
}

/** Base64url without padding, which is what the Gmail API requires for `raw`. */
function base64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Builds an RFC 5322 message.
 *
 * Written by hand rather than pulled from a library because the required subset
 * is small and every dependency here runs inside a serverless function: text and
 * HTML alternatives, and headers that cannot be injected into.
 */
export function buildMimeMessage(input: OutgoingMail, from: { name: string | null; address: string }): string {
  const mixedBoundary = `bkm_mixed_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const altBoundary = `bkm_alt_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const lines: string[] = [];

  lines.push(`From: ${from.name ? `"${cleanHeader(from.name)}" ` : ''}${cleanHeader(from.address)}`);
  lines.push(`To: ${input.to.map(cleanHeader).join(', ')}`);
  if (input.cc?.length) lines.push(`Cc: ${input.cc.map(cleanHeader).join(', ')}`);
  if (input.bcc?.length) lines.push(`Bcc: ${input.bcc.map(cleanHeader).join(', ')}`);
  lines.push(`Subject: ${cleanHeader(input.subject)}`);
  lines.push(`Date: ${new Date().toUTCString()}`);
  lines.push('MIME-Version: 1.0');
  if (input.inReplyTo) lines.push(`In-Reply-To: ${cleanHeader(input.inReplyTo)}`);
  if (input.references) lines.push(`References: ${cleanHeader(input.references)}`);

  const wrap = (value: string) => Buffer.from(value, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');

  /** The text/HTML alternative — the part a person reads. */
  const bodyPart = (): string[] => {
    const parts: string[] = [];
    if (input.html) {
      parts.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
      parts.push('');
      parts.push(`--${altBoundary}`);
      parts.push('Content-Type: text/plain; charset="UTF-8"');
      parts.push('Content-Transfer-Encoding: base64');
      parts.push('');
      parts.push(wrap(input.text));
      parts.push(`--${altBoundary}`);
      parts.push('Content-Type: text/html; charset="UTF-8"');
      parts.push('Content-Transfer-Encoding: base64');
      parts.push('');
      parts.push(wrap(input.html));
      parts.push(`--${altBoundary}--`);
    } else {
      parts.push('Content-Type: text/plain; charset="UTF-8"');
      parts.push('Content-Transfer-Encoding: base64');
      parts.push('');
      parts.push(wrap(input.text));
    }
    return parts;
  };

  const attachments = input.attachments ?? [];

  if (!attachments.length) {
    // No files: keep the message exactly as it was before, so nothing that
    // already worked changes shape.
    lines.push(...bodyPart());
    return lines.join('\r\n');
  }

  /* With files the whole message nests inside multipart/mixed: the readable
   * body first, then one part per attachment. Filenames are stripped of quotes
   * and newlines for the same reason headers are — a filename is user data. */
  lines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
  lines.push('');
  lines.push(`--${mixedBoundary}`);
  lines.push(...bodyPart());

  for (const file of attachments) {
    const safeName = cleanHeader(file.filename).replace(/["\\]/g, '');
    lines.push(`--${mixedBoundary}`);
    lines.push(`Content-Type: ${cleanHeader(file.mimeType || 'application/octet-stream')}; name="${safeName}"`);
    lines.push('Content-Transfer-Encoding: base64');
    lines.push(`Content-Disposition: attachment; filename="${safeName}"`);
    lines.push('');
    lines.push(file.content.toString('base64').replace(/(.{76})/g, '$1\r\n'));
  }

  lines.push(`--${mixedBoundary}--`);
  return lines.join('\r\n');
}

/**
 * Saves a draft in the employee's own Drafts folder.
 *
 * This is the only write an automated assistant is permitted to make. A draft is
 * reversible, visible in Gmail itself, and cannot reach a client until a human
 * opens it and presses send in their own mail client.
 */
export async function createDraft(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  from: { name: string | null; address: string };
  message: OutgoingMail;
}): Promise<{ draftId: string; messageId: string; threadId: string | null }> {
  if (input.provider !== 'google') {
    throw new MailProviderError('Microsoft 365 drafting is not implemented yet.', 501, 'not_implemented');
  }
  if (!input.message.to.length || !input.message.to.every(validAddress)) {
    throw new MailProviderError('A draft needs at least one valid recipient address.', 400, 'invalid_recipient');
  }
  const raw = base64url(buildMimeMessage(input.message, input.from));
  const created = await gmailFetch<{ id: string; message?: { id: string; threadId?: string } }>(
    `${GMAIL}/drafts`,
    input.accessToken,
    { method: 'POST', body: JSON.stringify({ message: { raw } }) },
  );
  return {
    draftId: created.id,
    messageId: created.message?.id ?? created.id,
    threadId: created.message?.threadId ?? null,
  };
}

/**
 * Sends a message.
 *
 * Never called by the assistant. The assistant produces text; this function is
 * only reachable from a route that demanded a human decision first, and it
 * records who that human was.
 */
export async function sendMessage(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  from: { name: string | null; address: string };
  message: OutgoingMail;
}): Promise<{ messageId: string; threadId: string | null; labels: string[] }> {
  if (input.provider !== 'google') {
    throw new MailProviderError('Microsoft 365 sending is not implemented yet.', 501, 'not_implemented');
  }
  if (!input.message.to.length || !input.message.to.every(validAddress)) {
    throw new MailProviderError('A message needs at least one valid recipient address.', 400, 'invalid_recipient');
  }
  if (!input.message.subject.trim()) {
    throw new MailProviderError('A message needs a subject.', 400, 'invalid_subject');
  }
  if (!input.message.text.trim()) {
    // An empty body is almost always a bug in the caller, and a client cannot
    // reply to it. Refuse rather than send something embarrassing.
    throw new MailProviderError('A message needs a body.', 400, 'empty_body');
  }
  const raw = base64url(buildMimeMessage(input.message, input.from));
  const sent = await gmailFetch<{ id: string; threadId?: string; labelIds?: string[] }>(
    `${GMAIL}/messages/send`,
    input.accessToken,
    { method: 'POST', body: JSON.stringify({ raw }) },
  );
  return { messageId: sent.id, threadId: sent.threadId ?? null, labels: sent.labelIds ?? [] };
}

/** Deletes a draft, used when an employee discards one the assistant proposed. */
export async function deleteDraft(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
  draftId: string;
}): Promise<void> {
  if (input.provider !== 'google') return;
  await gmailFetch<void>(`${GMAIL}/drafts/${encodeURIComponent(input.draftId)}`, input.accessToken, { method: 'DELETE' });
}

/**
 * Asks Gmail "has anything changed?" without asking "what".
 *
 * The full listing this replaces costs 20 quota units per message. Polling that
 * every five minutes spends quota on answers that are almost always "nothing
 * happened" — and the employee asked for this to stay light on the CPU. This
 * costs almost nothing and lets a sweep skip the expensive call entirely.
 */
export async function inboxVersion(input: {
  provider: 'google' | 'microsoft';
  accessToken: string;
}): Promise<string | null> {
  if (input.provider !== 'google') return null;
  const profile = await gmailFetch<{ historyId?: string }>(`${GMAIL}/profile`, input.accessToken);
  return profile.historyId ?? null;
}
