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
export function gmailFolderQuery(folder: MailFolder, search?: string): { labelIds?: string[]; q?: string } {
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

async function gmailFetch<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    cache: 'no-store',
  });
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
  folder: MailFolder;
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
        return toNormalized(full, input.folder);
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
