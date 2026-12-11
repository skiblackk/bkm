import { NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { getConnection, recordMailActivity } from '@/lib/mail/connections';
import { getAccessToken } from '@/lib/mail/tokens';
import { listMessages, MailProviderError, type MailFolder } from '@/lib/mail/gmail';
import { touchConnectionSynced } from '@/lib/mail/connections';
import { findStored, folderCounts, listNeedsReply, listStored, readSyncState, saveMessages, writeSyncState, type StoredMessage } from '@/lib/mail/store';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FOLDERS: MailFolder[] = ['inbox', 'sent', 'drafts', 'starred', 'archived'];
/** Not a Gmail folder: an answer to "what did the assistant think I should deal with". */
const NEEDS_REPLY = 'needs-reply';

type Verdict = { needsReply: boolean; category: string; priority: string; summary: string | null };

/**
 * The assistant's verdicts for a set of messages.
 *
 * One query for the whole page, because a badge that arrives after the list is a
 * badge nobody waits for.
 */
async function loadVerdicts(connectionId: string, ids: string[]): Promise<Map<string, Verdict>> {
  const map = new Map<string, Verdict>();
  if (!ids.length) return map;
  const admin = createSupabaseAdminClient();
  if (!admin) return map;
  const { data } = await admin
    .from('mail_triage')
    .select('provider_message_id, needs_reply, category, priority, summary')
    .eq('connection_id', connectionId)
    .in('provider_message_id', ids);
  for (const row of data ?? []) {
    map.set(String(row.provider_message_id), {
      needsReply: row.needs_reply === true,
      category: String(row.category ?? 'other'),
      priority: String(row.priority ?? 'Normal'),
      summary: (row.summary as string | null) ?? null,
    });
  }
  return map;
}

/**
 * The one shape the mail screen receives.
 *
 * It exists because two branches of this route disagreed about what `id` meant —
 * one sent the Gmail message id, the other sent the database row uuid, and the
 * screen could not tell them apart. It asked the provider to open a uuid and got
 * "Invalid id value". A single mapping function is a dull thing to be grateful
 * for, right up until the day two copies drift.
 */
function toApiMessage(message: StoredMessage, verdicts: Map<string, Verdict>) {
  return {
    id: message.providerMessageId,
    triage: verdicts.get(message.providerMessageId) ?? null,
    threadId: message.providerThreadId,
    subject: message.subject,
    from: message.fromName ?? message.fromAddress,
    fromAddress: message.fromAddress,
    /* The provider's display name, kept separate from the address.
     *
     * It was stored (mail_messages.from_name has held "John at Taskade",
     * "Kilifi Salt Works" and every other sender name since the table was
     * created) and then dropped here, so the assistant had only
     * "updates@taskade.com" to work from and addressed the reply to the
     * capitalised domain. A letter that opens "Dear Taskade" is what that looks
     * like from the client's side. */
    fromName: message.fromName,
    to: message.toAddresses,
    snippet: message.snippet,
    isUnread: message.isUnread,
    isStarred: message.isStarred,
    hasAttachments: message.hasAttachments,
    date: message.internalDate,
    // Included so a row can say "found in Spam" rather than silently listing a
    // message that is not where the person would look for it.
    labels: message.labels,
  };
}


function isFolder(value: string | null): value is MailFolder {
  return value !== null && (FOLDERS as string[]).includes(value);
}

/**
 * GET /api/mail/messages
 *
 *   ?connectionId=&folder=&search=&page=        → stored page
 *   &sync=1                                       → pull a fresh page from the provider first
 *
 * Reading is always from our own table, never straight from the provider. That
 * is what makes a folder switch instant and what keeps the API quota flat no
 * matter how often a list is reopened. `sync=1` is the only path that touches
 * Google, and it is only sent by an explicit Refresh.
 */
export async function GET(request: Request) {
  try {
    const session = await requirePermission('read_own_mail');
    if (!session.staffId) {
      return NextResponse.json({ error: 'This account has no staff record.' }, { status: 409 });
    }

    const url = new URL(request.url);
    const connectionId = url.searchParams.get('connectionId') ?? '';
    const folderParam = url.searchParams.get('folder');
    const wantsNeedsReply = folderParam === NEEDS_REPLY;
    const folder: MailFolder = isFolder(folderParam) ? folderParam : 'inbox';
    const search = url.searchParams.get('search') ?? '';
    const page = Math.max(Number(url.searchParams.get('page') ?? '0') || 0, 0);
    const wantsSync = url.searchParams.get('sync') === '1';

    // Ownership first: getConnection filters by profile id, so another person's
    // connection id simply does not resolve.
    const connection = await getConnection(session.staffId, connectionId);
    if (!connection) {
      return NextResponse.json({ error: 'That mailbox is not connected to your account.' }, { status: 404 });
    }
    if (connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'This mailbox needs to be reconnected before mail can be read.', needsReconnect: true },
        { status: 409 },
      );
    }

    let syncError: string | null = null;

    if (wantsSync) {
      const token = await getAccessToken(session.staffId, connection.id, { request });
      if (!token.ok) {
        return NextResponse.json(
          { error: token.message, needsReconnect: token.reason === 'reconnect_required' },
          { status: token.reason === 'transient' ? 503 : 409 },
        );
      }

      try {
        // Page tokens are per-folder listings, so a fresh folder starts at page
        // one rather than resuming a cursor that belongs to another query.
        const pageToken = folder === 'inbox' && page > 0
          ? (await readSyncState(connection.id)).cursor
          : null;
        const listing = await listMessages({
          provider: connection.provider,
          accessToken: token.accessToken,
          folder,
          search,
          pageToken,
          maxResults: 25,
        });
        await saveMessages(connection.id, listing.messages);
        /* Say when this mailbox was last actually read.
         *
         * `last_synced_at` exists for exactly this and nothing ever wrote it, so
         * the connection list could not answer "when did we last look" — it said
         * "never" for a mailbox being read every day. The screen now has a fact
         * to show instead of a promise to make.
         */
        await touchConnectionSynced(connection.id).catch(() => undefined);
        await writeSyncState({
          connectionId: connection.id,
          cursor: listing.nextPageToken,
          backfillComplete: !listing.nextPageToken,
          full: page === 0,
          incremental: page > 0,
        });
      } catch (error) {
        if (error instanceof MailProviderError && error.code === 'not_implemented') {
          return NextResponse.json({ error: error.message, unsupported: true }, { status: 501 });
        }
        if (error instanceof MailProviderError && error.code === 'unauthorized') {
          return NextResponse.json({ error: 'The provider rejected the access token. Refresh again.', needsReconnect: true }, { status: 409 });
        }
        // A provider outage must not hide mail already stored locally.
        syncError = error instanceof Error ? error.message : 'The provider could not be reached.';
        await recordMailActivity({
          profileId: session.staffId,
          connectionId: connection.id,
          action: 'sync_failed',
          targetRef: folder,
          outcome: 'error',
          detail: syncError.slice(0, 300),
          request,
        }).catch(() => undefined);
      }
    }

    /* One message, by its provider id.
     *
     * A notification links straight to the email it is about, and that email is
     * often not in the folder being viewed — it was found in Spam, or it was
     * archived. Rather than hoping it appears in whatever list happens to load,
     * the screen asks for it by name. Returns the same shape the list uses, so
     * the client can drop it in and open it.
     */
    const oneMessage = url.searchParams.get('message');
    if (oneMessage) {
      const found = await findStored(connection.id, oneMessage);
      if (!found) {
        return NextResponse.json(
          // An explicit, actionable message: the old code let a malformed id
          // travel to Postgres and surfaced "Invalid id value", which tells the
          // reader nothing about what to do next.
          { error: 'That message is no longer in this mailbox. It may have been deleted in Gmail. Open the folder it was in, or refresh.', missing: true },
          { status: 404 },
        );
      }
      const verdicts = await loadVerdicts(connection.id, [oneMessage]);
      return NextResponse.json({
        folder: folderParam ?? 'inbox',
        messages: [toApiMessage(found, verdicts)],
        total: 1,
        counts: await folderCounts(connection.id),
        page: 0,
        sync: null,
      });
    }

    /* The assistant's shortlist. Deliberately before the folder read: it is a
     * different question from "what is in this folder", and it is the one the
     * notification promised to answer. */
    if (wantsNeedsReply) {
      const [needs, counts] = await Promise.all([
        listNeedsReply({ connectionId: connection.id }),
        folderCounts(connection.id),
      ]);
      /* These are store records, not client payloads.
       *
       * Returning them as-is put a row uuid in `id`, and the panel then asked for
       * that uuid as if it were a Gmail message id — the provider refused, the
       * route reported "Invalid id value", and the Needs reply list could not open
       * a single one of its own rows. Every other branch already spoke the client
       * shape; this one now does too, through the same helper.
       */
      const verdicts = await loadVerdicts(connection.id, needs.map((item) => item.providerMessageId));
      return NextResponse.json({
        folder: NEEDS_REPLY,
        messages: needs.map((item) => toApiMessage(item, verdicts)),
        total: needs.length,
        counts,
        page: 0,
        sync: null,
      });
    }

    const limit = 25;
    const [{ messages, total }, counts] = await Promise.all([
      listStored({ connectionId: connection.id, folder, search, limit, offset: page * limit }),
      folderCounts(connection.id),
    ]);

    const sync = await readSyncState(connection.id);
    const admin = createSupabaseAdminClient();

    /* Has the assistant actually seen this mailbox lately?
     *
     * On 9 December a work email arrived at 22:32 and nothing read it. The
     * listener was fine; the triage job's schedule stopped at 19:55 and there
     * was no way for the screen to know. The person found out by looking at
     * Gmail and wondering why BKM was quiet, which is the worst possible way to
     * learn that monitoring has stopped.
     *
     * Two facts make that visible: when the newest message was triaged, and how
     * many stored messages have no verdict at all. Both are cheap to compute and
     * neither can lie about a job that is not running.
     */
    let triageHealth: { lastTriagedAt: string | null; awaitingTriage: number; stale: boolean } = {
      lastTriagedAt: null, awaitingTriage: 0, stale: false,
    };
    if (admin) {
      const newer = new Date(Date.now() - 86_400_000).toISOString();
      const [{ data: newestTriage }, { count: awaiting }] = await Promise.all([
        admin.from('mail_triage').select('created_at').eq('connection_id', connection.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle(),
        admin.from('mail_messages').select('id', { count: 'exact', head: true })
          .eq('connection_id', connection.id).eq('is_unread', true).gte('internal_date', newer),
      ]);
      const lastTriagedAt = (newestTriage?.created_at as string | null) ?? null;
      // Stale means: unread mail has arrived and nothing has been classified
      // since. That is the exact condition that hid on the 9th.
      const stale = Boolean(awaiting && awaiting > 0 && (!lastTriagedAt || new Date(lastTriagedAt).getTime() < Date.now() - 30 * 60_000));
      triageHealth = { lastTriagedAt, awaitingTriage: awaiting ?? 0, stale };
    }

    // The assistant's verdicts for these messages, if the sweep has reached them.
    // Attached here rather than fetched separately so the list can show "reply
    // needed" without a second round trip — a badge that arrives two seconds
    // after the list is a badge nobody waits for.
    const verdicts = new Map<string, { needsReply: boolean; category: string; priority: string; summary: string | null }>();
    if (admin && messages.length) {
      const { data } = await admin
        .from('mail_triage')
        .select('provider_message_id, needs_reply, category, priority, summary')
        .eq('connection_id', connection.id)
        .in('provider_message_id', messages.map((message) => message.providerMessageId));
      for (const row of data ?? []) {
        verdicts.set(row.provider_message_id as string, {
          needsReply: row.needs_reply === true,
          category: String(row.category ?? 'other'),
          priority: String(row.priority ?? 'Normal'),
          summary: (row.summary as string | null) ?? null,
        });
      }
    }

    return NextResponse.json({
      folder,
      page,
      total,
      pageSize: limit,
      messages: messages.map((message) => toApiMessage(message, verdicts)),
      counts,
      sync: {
        lastFullSyncAt: sync.lastFullSyncAt,
        lastIncrementalSyncAt: sync.lastIncrementalSyncAt,
        backfillComplete: sync.backfillComplete,
      },
      syncError,
      triageHealth,
      source: 'provider',
    });
  } catch (error) {
    if (isPermissionError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Mail could not be read.' },
      { status: 500 },
    );
  }
}
