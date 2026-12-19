/**
 * Mail metadata storage.
 *
 * The table holds headers and snippets, never bodies. That is not a shortcut —
 * it is the privacy promise on /privacy, and it keeps a database compromise
 * from being a mailbox compromise: an attacker gets subjects and senders, not
 * the correspondence.
 *
 * Every function here takes an already-authorised connection. Ownership is
 * established by the caller (the connection was fetched by profile id), never
 * re-derived from a request parameter.
 */

import { createSupabaseAdminClient } from '../supabase/admin';
import type { NormalizedMessage, MailFolder } from './gmail';

function db() {
  const client = createSupabaseAdminClient();
  if (!client) throw new Error('The production repository is not configured.');
  return client;
}

export type StoredMessage = {
  id: string;
  connectionId: string;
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

type Row = {
  id: string;
  connection_id: string;
  provider_message_id: string;
  provider_thread_id: string;
  subject: string | null;
  from_name: string | null;
  from_address: string | null;
  to_addresses: string[] | null;
  cc_addresses: string[] | null;
  snippet: string | null;
  labels: string[] | null;
  is_unread: boolean;
  is_starred: boolean;
  is_archived: boolean;
  has_attachments: boolean;
  internal_date: string | null;
};

function toStored(row: Row): StoredMessage {
  return {
    id: row.id,
    connectionId: row.connection_id,
    providerMessageId: row.provider_message_id,
    providerThreadId: row.provider_thread_id,
    subject: row.subject,
    fromName: row.from_name,
    fromAddress: row.from_address,
    toAddresses: row.to_addresses ?? [],
    ccAddresses: row.cc_addresses ?? [],
    snippet: row.snippet,
    labels: row.labels ?? [],
    isUnread: row.is_unread,
    isStarred: row.is_starred,
    isArchived: row.is_archived,
    hasAttachments: row.has_attachments,
    internalDate: row.internal_date,
  };
}

const COLUMNS =
  'id, connection_id, provider_message_id, provider_thread_id, subject, from_name, from_address, to_addresses, cc_addresses, snippet, labels, is_unread, is_starred, is_archived, has_attachments, internal_date';

/** Upsert one page of a listing. Re-syncing the same page is idempotent. */
export async function saveMessages(connectionId: string, messages: NormalizedMessage[]): Promise<number> {
  if (messages.length === 0) return 0;
  const rows = messages.map((message) => ({
    connection_id: connectionId,
    provider_message_id: message.providerMessageId,
    provider_thread_id: message.providerThreadId,
    subject: message.subject,
    from_name: message.fromName,
    from_address: message.fromAddress,
    to_addresses: message.toAddresses,
    cc_addresses: message.ccAddresses,
    snippet: message.snippet,
    labels: message.labels,
    is_unread: message.isUnread,
    is_starred: message.isStarred,
    is_archived: message.isArchived,
    has_attachments: message.hasAttachments,
    internal_date: message.internalDate,
    synced_at: new Date().toISOString(),
  }));

  const { error, count } = await db()
    .from('mail_messages')
    .upsert(rows, { onConflict: 'connection_id,provider_message_id', count: 'exact' });
  if (error) throw new Error(`Could not store messages: ${error.message}`);
  return count ?? rows.length;
}

/**
 * A page of stored messages for one folder.
 *
 * Folder membership is decided from Gmail's labels, which is why a message can
 * legitimately appear in both Starred and Inbox. `archived` is the only one
 * that needs a query rather than a label.
 */
export async function listStored(input: {
  connectionId: string;
  folder: MailFolder;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ messages: StoredMessage[]; total: number }> {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);

  let query = db()
    .from('mail_messages')
    .select(COLUMNS, { count: 'exact' })
    .eq('connection_id', input.connectionId);

  switch (input.folder) {
    case 'inbox':
      query = query.contains('labels', ['INBOX']).eq('is_archived', false);
      break;
    case 'sent':
      query = query.contains('labels', ['SENT']);
      break;
    case 'drafts':
      query = query.contains('labels', ['DRAFT']);
      break;
    case 'starred':
      query = query.eq('is_starred', true);
      break;
    case 'archived':
      query = query.eq('is_archived', true);
      break;
  }

  const term = (input.search ?? '').trim();
  if (term) {
    const escaped = term.replace(/[%,()]/g, ' ');
    query = query.or(
      `subject.ilike.%${escaped}%,from_address.ilike.%${escaped}%,from_name.ilike.%${escaped}%,snippet.ilike.%${escaped}%`,
    );
  }

  const { data, error, count } = await query
    .order('internal_date', { ascending: false, nullsFirst: false })
    .range(offset, offset + limit - 1);

  if (error) throw new Error(`Could not read messages: ${error.message}`);
  return { messages: (data ?? []).map(toStored), total: count ?? 0 };
}

/**
 * Mail the assistant judged as needing a reply.
 *
 * The inbox is a folder; this is a question. The supplier invoice the sweep
 * rescued from Spam is not in the inbox, so a person reading only the inbox
 * would never learn the assistant had found it — the notification would arrive
 * and then lead nowhere.
 */
export async function listNeedsReply(input: { connectionId: string; limit?: number }): Promise<StoredMessage[]> {
  const client = db();
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const { data, error } = await client
    .from('mail_triage')
    .select('provider_message_id, priority, created_at, draft_id')
    .eq('connection_id', input.connectionId)
    .eq('needs_reply', true)
    .is('dismissed_at', null)
    // Once a reply draft exists, keep this message out of the "Needs reply"
    // queue. The draft remains in the mailbox Drafts folder for the person to
    // review and send; the AI must not keep presenting the same work as pending.
    .is('draft_id', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read the assistant's verdicts: ${error.message}`);
  const ids = (data ?? []).map((row) => String(row.provider_message_id));
  if (!ids.length) return [];

  const { data: rows, error: rowsError } = await client
    .from('mail_messages')
    .select(COLUMNS)
    .eq('connection_id', input.connectionId)
    .in('provider_message_id', ids);
  if (rowsError) throw new Error(`Could not read messages: ${rowsError.message}`);

  const order = new Map(ids.map((id, index) => [id, index]));
  return (rows ?? [])
    .map((row) => toStored(row as Row))
    .sort((a, b) => (order.get(a.providerMessageId) ?? 0) - (order.get(b.providerMessageId) ?? 0));
}

/** One stored message by its provider id, scoped to the connection. */
export async function findStored(connectionId: string, providerMessageId: string): Promise<StoredMessage | null> {
  const { data, error } = await db()
    .from('mail_messages')
    .select(COLUMNS)
    .eq('connection_id', connectionId)
    .eq('provider_message_id', providerMessageId)
    .maybeSingle();
  if (error) return null;
  return data ? toStored(data as Row) : null;
}

/**
 * Overlay live label state onto a stored row after the employee acts on it.
 *
 * Gmail owns the truth; this only keeps the local copy honest between syncs so
 * the list does not flicker back to "unread" the moment it is re-read.
 */
export async function patchStoredLabels(
  connectionId: string,
  providerMessageId: string,
  labels: string[],
): Promise<void> {
  const isArchived = !labels.includes('INBOX') && !labels.includes('SENT') && !labels.includes('DRAFT')
    && !labels.includes('TRASH') && !labels.includes('SPAM');
  await db()
    .from('mail_messages')
    .update({
      labels,
      is_unread: labels.includes('UNREAD'),
      is_starred: labels.includes('STARRED'),
      is_archived: isArchived,
      synced_at: new Date().toISOString(),
    })
    .eq('connection_id', connectionId)
    .eq('provider_message_id', providerMessageId);
}

export type SyncState = {
  cursor: string | null;
  backfillComplete: boolean;
  lastFullSyncAt: string | null;
  lastIncrementalSyncAt: string | null;
};

export async function readSyncState(connectionId: string): Promise<SyncState> {
  const { data } = await db()
    .from('mail_sync_state')
    .select('cursor, backfill_complete, last_full_sync_at, last_incremental_sync_at')
    .eq('connection_id', connectionId)
    .maybeSingle();
  return {
    cursor: (data?.cursor as string | null) ?? null,
    backfillComplete: Boolean(data?.backfill_complete),
    lastFullSyncAt: (data?.last_full_sync_at as string | null) ?? null,
    lastIncrementalSyncAt: (data?.last_incremental_sync_at as string | null) ?? null,
  };
}

export async function writeSyncState(input: {
  connectionId: string;
  cursor?: string | null;
  backfillComplete?: boolean;
  full?: boolean;
  incremental?: boolean;
}): Promise<void> {
  const now = new Date().toISOString();
  const row: Record<string, unknown> = {
    connection_id: input.connectionId,
    updated_at: now,
  };
  if (input.cursor !== undefined) row.cursor = input.cursor;
  if (input.backfillComplete !== undefined) row.backfill_complete = input.backfillComplete;
  if (input.full) row.last_full_sync_at = now;
  if (input.incremental) row.last_incremental_sync_at = now;

  const { error } = await db().from('mail_sync_state').upsert(row, { onConflict: 'connection_id' });
  if (error) throw new Error(`Could not record sync state: ${error.message}`);
}

/** Message counts per folder, for the sidebar beside each folder name. */
export async function folderCounts(connectionId: string): Promise<Record<MailFolder, number>> {
  const client = db();
  const base = () => client.from('mail_messages').select('id', { count: 'exact', head: true }).eq('connection_id', connectionId);

  const [inbox, sent, drafts, starred, archived, unread] = await Promise.all([
    base().contains('labels', ['INBOX']).eq('is_archived', false),
    base().contains('labels', ['SENT']),
    base().contains('labels', ['DRAFT']),
    base().eq('is_starred', true),
    base().eq('is_archived', true),
    base().contains('labels', ['INBOX']).eq('is_unread', true),
  ]);

  return {
    inbox: inbox.count ?? 0,
    sent: sent.count ?? 0,
    drafts: drafts.count ?? 0,
    starred: starred.count ?? 0,
    archived: archived.count ?? 0,
    // `unread` is not a folder; the UI shows it as the inbox's badge.
    unread: unread.count ?? 0,
  } as Record<MailFolder, number>;
}
