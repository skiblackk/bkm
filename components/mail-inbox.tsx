'use client';

/**
 * The mailbox itself: folders, a list, and a reading pane.
 *
 * Three rules shape everything here.
 *
 *  1. Nothing is shown that the provider did not return. There is no placeholder
 *     row, no sample subject, no "demo" mode. An empty inbox says it is empty.
 *  2. The list is served from our stored metadata, so switching folders is
 *     instant and costs no quota. Only Refresh touches Google.
 *  3. A body is fetched when a message is opened and never persisted, which is
 *     what the privacy policy promises.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronLeft,
  ChevronRight,
  FileText,
  Inbox,
  Loader2,
  Paperclip,
  PenLine,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Star,
  X,
  ArrowDownToLine,
} from 'lucide-react';

export // 'needs-reply' is the assistant's shortlist, not a Gmail folder: it answers
// "what should I deal with", which is a different question from "what is in
// this label".
type Folder = 'inbox' | 'sent' | 'drafts' | 'starred' | 'archived' | 'needs-reply';

type TriageVerdictView = {
  needsReply: boolean;
  category: string;
  priority: string;
  summary: string | null;
};

type MessageBox = {
  id: string;
  threadId: string;
  /** The assistant's verdict, null until the sweep has reached this message. */
  triage?: TriageVerdictView | null;
  subject: string | null;
  from: string | null;
  fromAddress: string | null;
  to: string[];
  snippet: string | null;
  isUnread: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  date: string | null;
  /** Gmail labels, so the row can say when mail was found outside the inbox. */
  labels?: string[];
};

type Counts = { inbox: number; sent: number; drafts: number; starred: number; archived: number; unread: number };

type FullMessage = {
  id: string;
  threadId: string;
  subject: string | null;
  from: string | null;
  fromAddress: string | null;
  to: string[];
  cc: string[];
  sentAt: string | null;
  textBody: string;
  htmlBody: string | null;
  attachments: Array<{ filename: string; mimeType: string; size: number; providerAttachmentId: string }>;
  labels: string[];
  isUnread: boolean;
  isStarred: boolean;
};

const FOLDERS: Array<{ id: Folder; label: string; icon: typeof Inbox }> = [
  { id: 'needs-reply', label: 'Needs reply', icon: Sparkles },
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'starred', label: 'Starred', icon: Star },
  { id: 'sent', label: 'Sent', icon: Send },
  { id: 'drafts', label: 'Drafts', icon: FileText },
  { id: 'archived', label: 'Archived', icon: Archive },
];

function relativeDate(value: string | null): string {
  if (!value) return '';
  const then = new Date(value);
  if (Number.isNaN(then.getTime())) return '';
  const now = new Date();
  const sameDay = then.toDateString() === now.toDateString();
  if (sameDay) return then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const days = (now.getTime() - then.getTime()) / 86_400_000;
  if (days < 365) return then.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  return then.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function initialsOf(from: string | null): string {
  const clean = (from ?? '?').replace(/<[^>]+>/g, '').trim();
  const parts = clean.split(/[\s.]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase().slice(0, 2);
}

export default function MailInbox({
  connectionId,
  onNeedsReconnect,
}: {
  connectionId: string;
  onNeedsReconnect: () => void;
}) {
  const [folder, setFolder] = useState<Folder>('inbox');
  const [messages, setMessages] = useState<MessageBox[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const [catchingUp, setCatchingUp] = useState(false);
  const [catchUpMessage, setCatchUpMessage] = useState('');
  /* Whether the assistant is actually reading this mailbox, as opposed to
     whether the mailbox is connected. Two different questions, and only the
     first one decides whether you are told about a client's email. */
  const [triageHealth, setTriageHealth] = useState<{ lastTriagedAt: string | null; awaitingTriage: number; stale: boolean } | null>(null);
  const [lastSynced, setLastSynced] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The assistant's output for the open message. Kept per-message and cleared
  // when a different message is opened, so a summary of one email can never be
  // read as if it belonged to another.
  const [brief, setBrief] = useState<{ summary: string; requestedAction: string | null; keyFacts: string[]; priority: string; model: string } | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  /* "Let the assistant read attachments" — on by default, because an invoice's
   * substance is in the file, not the covering line. Off is honoured: it is a
   * permission, and a permission that cannot be withdrawn is not one. */
  const [readAttachments, setReadAttachments] = useState(true);
  const [briefAttachments, setBriefAttachments] = useState<{
    opened: Array<{ filename: string; kind: string; note: string }>;
    unreadable: Array<{ filename: string; note: string }>;
    skipped: string[];
  } | null>(null);
  const [briefError, setBriefError] = useState('');
  const [draftGoal, setDraftGoal] = useState('');
  const [draftBusy, setDraftBusy] = useState(false);
  type Readback = {
    theyWant: string; establishedFacts: string[]; mustAddress: string[];
    tone: string; dontGuess: string[]; isRoutine: boolean; discrepancies: string[];
  };
  const [drafted, setDrafted] = useState<{
    subject: string; text: string; recipient: string; model: string; canSend: boolean;
    readback: Readback | null; groundedIn: string[]; qualityNotes: string[];
  } | null>(null);
  /* What kind of document to write. A reply answers the message; a quotation or
     an invoice is presented BY a covering email, and its figures come from the
     register, never from the model. */
  const [draftKind, setDraftKind] = useState<'reply' | 'quotation' | 'invoice'>('reply');
  const [scopeNotes, setScopeNotes] = useState('');
  /* The document this covering letter presents. Chosen, not guessed: the letter
     quotes a figure the firm has already agreed, or it does not go out. */
  const [documents, setDocuments] = useState<Array<{ number: string; label: string; clientName: string }>>([]);
  const [documentNumber, setDocumentNumber] = useState('');
  /* The reply box is the last thing in a long panel. Without this the draft
   * rendered just below the fold and the button appeared to do nothing, which is
   * indistinguishable from a failure. */
  const draftResultRef = useRef<HTMLDivElement | null>(null);
  // The send confirmation. Editing is allowed here precisely because a model
  // wrote the first version: the last human to touch the text is the one whose
  // name is on it, and that should be true all the way to the outbox.
  const [sendOpen, setSendOpen] = useState(false);
  const [sendTo, setSendTo] = useState('');
  const [sendSubject, setSendSubject] = useState('');
  const [sendText, setSendText] = useState('');
  const [sendOriginalDraft, setSendOriginalDraft] = useState<string | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sentOk, setSentOk] = useState('');
  const [open, setOpen] = useState<FullMessage | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const [readOnly, setReadOnly] = useState(false);

  /* A message opened from a link that is not in the folder being shown.
   *
   * The inbox fetch and the deep-link fetch race: whichever resolves last wins
   * the list. Pinning the linked message means the reading pane, the highlighted
   * row and the list agree no matter which order they arrive in — and it stays
   * visible while the reader scrolls the inbox, because it is the thing they
   * came for.
   */
  const [pinned, setPinned] = useState<MessageBox | null>(null);

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLoadedOnce = useRef(false);

  const fetchPage = useCallback(
    async (options: { sync?: boolean; folder?: Folder; page?: number; search?: string } = {}) => {
      const targetFolder = options.folder ?? folder;
      const targetPage = options.page ?? page;
      const targetSearch = options.search ?? searchTerm;
      const sync = options.sync ?? false;

      if (sync) setSyncing(true);
      else if (!hasLoadedOnce.current) setLoading(true);
      setError('');

      try {
        const params = new URLSearchParams({
          connectionId,
          folder: targetFolder,
          page: String(targetPage),
        });
        if (targetSearch) params.set('search', targetSearch);
        if (sync) params.set('sync', '1');

        const response = await fetch(`/api/mail/messages?${params.toString()}`, { cache: 'no-store' });
        const payload = await response.json().catch(() => ({}));

        if (response.status === 409 && payload.needsReconnect) {
          onNeedsReconnect();
          return;
        }
        if (!response.ok) {
          setError(payload.error ?? 'Mail could not be loaded.');
          return;
        }

        setMessages(payload.messages ?? []);
        setCounts(payload.counts ?? null);
        setTotal(payload.total ?? 0);
        setLastSynced(payload.sync?.lastFullSyncAt ?? payload.sync?.lastIncrementalSyncAt ?? null);
        setSyncError(payload.syncError ?? '');
        setTriageHealth(payload.triageHealth ?? null);
        hasLoadedOnce.current = true;
      } catch {
        setError('The workspace could not be reached.');
      } finally {
        setSyncing(false);
        setLoading(false);
      }
    },
    [connectionId, folder, page, searchTerm, onNeedsReconnect],
  );

  /* A notification, a pop-up or a push all lead here with ?message=<gmail id>.
   *
   * Without this the alert was only half an alert: it named a message and then
   * dropped the reader on a folder list to find it themselves. The id is read
   * once on mount and kept in a ref so re-renders cannot re-trigger the open. */
  const deepLinkMessage = useRef<string | null>(
    typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('message'),
  );

  // First paint pulls what is already stored, without spending provider quota.
  useEffect(() => {
    void fetchPage({ folder: 'inbox', page: 0, search: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  /* Open the message a notification pointed at.
   *
   * Fetched by name rather than looked up in the list, because the message is
   * often somewhere the inbox view is not showing — it was found in Spam, or it
   * was archived. Runs once; the ref is cleared before the work starts so a
   * refresh cannot reopen what the reader has since closed.
   */
  useEffect(() => {
    const wanted = deepLinkMessage.current;
    if (!wanted) return;
    deepLinkMessage.current = null;

    void (async () => {
      try {
        const params = new URLSearchParams({ connectionId, folder: 'inbox', message: wanted });
        const response = await fetch(`/api/mail/messages?${params.toString()}`, { cache: 'no-store' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          setOpenError(payload.error ?? 'That message could not be opened.');
          return;
        }
        const target = (payload.messages ?? [])[0] as MessageBox | undefined;
        if (target) {
          setPinned(target);
          void openMessage(target);
        }
      } catch {
        setOpenError('The workspace could not be reached.');
      }
    })();
    // One shot per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  const chooseFolder = (next: Folder) => {
    setFolder(next);
    setPage(0);
    setSelectedId(null);
    setOpen(null);
    void fetchPage({ folder: next, page: 0 });
  };

  // Refreshing while the shortlist is open should not pull a Gmail page: the
  // shortlist is built from what the sweep already judged, and asking Google for
  // a folder nobody is looking at would spend quota to change nothing on screen.
  const refreshCurrent = () => {
    setPage(0);
    void fetchPage({ sync: folder !== 'needs-reply', page: 0 });
  };

  const syncNow = refreshCurrent;

  const onSearchChange = (value: string) => {
    setQuery(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setSearchTerm(value);
      setPage(0);
      setSelectedId(null);
      setOpen(null);
      void fetchPage({ folder, page: 0, search: value });
    }, 350);
  };

  /**
   * Ask the assistant to summarise the open message.
   *
   * Nothing is written by this call — it reads the message through the employee's
   * own connection and returns text. That is why it needs no confirmation step.
   */
  const summarise = async () => {
    if (!selectedId) return;
    setBriefBusy(true); setBriefError('');
    try {
      const response = await fetch('/api/mail/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The switch in the assistant panel decides whether its attachments are
        // opened. Sending the flag explicitly means the reader's choice survives a
        // reload rather than depending on a server default that might change.
        body: JSON.stringify({ action: 'summarise', connectionId, messageId: selectedId, withAttachments: readAttachments }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409 && payload.needsReconnect) { onNeedsReconnect(); return; }
      if (!response.ok) { setBriefError(payload.error ?? 'The assistant could not summarise this message.'); return; }
      setBrief(payload.brief);
      setBriefAttachments(payload.attachments ?? null);
    } catch {
      setBriefError('The assistant could not be reached.');
    } finally {
      setBriefBusy(false);
    }
  };

  /**
   * Ask the assistant to draft. The reply is saved into the employee's own
   * Gmail Drafts — never sent. The button below says so, because a button
   * labelled "Draft" that silently emails a client would be the worst kind of
   * mislabelling.
   */
  useEffect(() => {
    if (draftKind === 'reply') { setDocuments([]); setDocumentNumber(''); return; }
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/mail/assistant?kind=${draftKind}`, { cache: 'no-store' });
        const payload = await response.json().catch(() => ({}));
        if (cancelled) return;
        const list = payload.documents ?? [];
        setDocuments(list);
        setDocumentNumber(list[0]?.number ?? '');
      } catch {
        if (!cancelled) setDocuments([]);
      }
    })();
    return () => { cancelled = true; };
  }, [draftKind]);

  /**
   * Read this mailbox immediately.
   *
   * The scheduled sweep is what notices mail. When it is behind — a bad deploy, a
   * paused job, a closed schedule window — there was previously nothing a person
   * could do from the screen, and silence looked exactly like an empty inbox.
   */
  const catchUpNow = async () => {
    if (!connectionId) return;
    setCatchingUp(true);
    setSyncError('');
    setCatchUpMessage('');
    try {
      const response = await fetch('/api/mail/triage/catch-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) setSyncError(payload.error ?? 'The mailbox could not be read.');
      else setCatchUpMessage(payload.message ?? 'Mailbox read.');
      await refreshCurrent();
    } catch {
      setSyncError('The mailbox could not be read.');
    }
    setCatchingUp(false);
  };

  const draftReplyToOpen = async () => {
    if (!selectedId || !draftGoal.trim()) return;
    setDraftBusy(true); setBriefError(''); setDrafted(null);
    try {
      const response = await fetch('/api/mail/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'draft', connectionId, messageId: selectedId,
          goal: draftGoal.trim(),
          kind: draftKind,
          scopeNotes: scopeNotes.trim() || undefined,
          documentNumber: draftKind === 'reply' ? undefined : documentNumber || undefined,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409 && payload.needsReconnect) { onNeedsReconnect(); return; }
      if (!response.ok) { setBriefError(payload.error ?? 'The assistant could not write a draft.'); return; }
      // Wait for React to paint the card, then bring it into view.
      window.setTimeout(() => draftResultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
      /* `sendAllowed` was returned by the route on every response and read by
      * nothing, so the panel could not tell a person who may send from one who
      * may not — and the way to send was a small secondary button under a
      * paragraph of text. */
      setDrafted({
        subject: payload.draft.subject,
        text: payload.draft.text,
        recipient: payload.recipient ?? '',
        model: payload.draft.model,
        canSend: payload.sendAllowed === true,
        readback: payload.readback ?? null,
        groundedIn: payload.groundedIn ?? [],
        qualityNotes: payload.qualityNotes ?? [],
      });
    } catch {
      setBriefError('The assistant could not be reached.');
    } finally {
      setDraftBusy(false);
    }
  };

  const openMessage = async (message: MessageBox) => {
    setSelectedId(message.id);
    setOpen(null);
    setOpenError('');
    setOpening(true);
    setReadOnly(false);
    // A brief belongs to the message it was written about. Carrying it across an
    // open would show one client's summary above another client's email.
    setBrief(null);
    setBriefError('');
    setDrafted(null);
    setDraftGoal('');
    setScopeNotes('');
    setDraftKind('reply');

    // Optimistic local read marker: the list should not keep showing bold while
    // the body loads, but the truth still comes from the provider below.
    if (message.isUnread) {
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, isUnread: false } : item)));
    }

    try {
      const response = await fetch(
        `/api/mail/messages/${encodeURIComponent(message.id)}?connectionId=${encodeURIComponent(connectionId)}`,
        { cache: 'no-store' },
      );
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409 && payload.needsReconnect) {
        onNeedsReconnect();
        return;
      }
      if (!response.ok) {
        setOpenError(payload.error ?? 'This message could not be opened.');
        return;
      }
      setOpen(payload as FullMessage);

      if (message.isUnread) {
        void fetch(`/api/mail/messages/${encodeURIComponent(message.id)}/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ connectionId, action: 'read' }),
        }).then(async (res) => {
          if (!res.ok) {
            // Marking read failed; put the bold back rather than lie about it.
            setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, isUnread: true } : item)));
            return;
          }
          setCounts((current) => (current ? { ...current, unread: Math.max(0, current.unread - 1) } : current));
        });
      }
    } catch {
      setOpenError('The message could not be opened.');
    } finally {
      setOpening(false);
    }
  };

  const toggleStar = async (message: MessageBox) => {
    const action = message.isStarred ? 'unstar' : 'star';
    setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, isStarred: !item.isStarred } : item)));
    try {
      const response = await fetch(`/api/mail/messages/${encodeURIComponent(message.id)}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId, action }),
      });
      if (!response.ok) {
        setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, isStarred: message.isStarred } : item)));
        if (response.status === 409) onNeedsReconnect();
      }
    } catch {
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, isStarred: message.isStarred } : item)));
    }
  };

  const archive = async (message: MessageBox) => {
    const response = await fetch(`/api/mail/messages/${encodeURIComponent(message.id)}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionId, action: 'archive' }),
    });
    if (response.ok) {
      setMessages((current) => current.filter((item) => item.id !== message.id));
      if (selectedId === message.id) {
        setSelectedId(null);
        setOpen(null);
      }
      void fetchPage({ page });
    } else if (response.status === 409) {
      onNeedsReconnect();
    }
  };

  const pageCount = Math.max(1, Math.ceil(total / 25));
  const activeFolderLabel = FOLDERS.find((item) => item.id === folder)?.label ?? 'Inbox';

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[178px_minmax(0,1fr)]">
      {/* Folders */}
      <aside className="space-y-3">
        <div className="rounded-xl border border-line bg-white p-2 shadow-panel">
          {FOLDERS.map((item) => {
            const Icon = item.icon;
            const current = folder === item.id;
            const badge = item.id === 'inbox' && counts?.unread ? counts.unread : null;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => chooseFolder(item.id)}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] font-semibold transition-colors ${
                  current ? 'bg-canvas-sunk text-navy' : 'text-slate-500 hover:bg-canvas hover:text-navy'
                }`}
              >
                <Icon size={13} />
                <span className="flex-1">{item.label}</span>
                {badge ? (
                  <span className="rounded-full bg-navy px-1.5 py-0.5 text-[9px] font-bold text-white">{badge}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={syncNow}
          disabled={syncing}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-[11px] font-bold text-navy shadow-panel transition hover:border-gold hover:bg-gold/10 disabled:opacity-50"
        >
          {syncing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          {syncing ? 'Checking mail…' : 'Check for new mail'}
        </button>

        {lastSynced && (
          <p className="px-1 text-[10px] leading-4 text-slate-400">
            Last checked {new Date(lastSynced).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </p>
        )}

        {/* The failure that hid on 9 December: mail arrives, nothing reads it,
            and the screen says nothing because it was never asked. Say it. */}
        {triageHealth?.stale && (
          <div className="rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5">
            <p className="text-[10px] font-bold text-rose-800">
              {triageHealth.awaitingTriage} unread message{triageHealth.awaitingTriage === 1 ? '' : 's'} — the assistant has not read this mailbox recently
            </p>
            <p className="mt-0.5 text-[9px] leading-3.5 text-rose-700">
              You will not be notified about new mail until it does.
            </p>
            <button
              type="button"
              disabled={catchingUp}
              onClick={() => void catchUpNow()}
              className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded border border-rose-400 bg-white px-2 py-1 text-[10px] font-bold text-rose-800 transition hover:bg-rose-100 disabled:opacity-60"
            >
              {catchingUp ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
              {catchingUp ? 'Reading the mailbox…' : 'Catch up now'}
            </button>
          </div>
        )}
        {triageHealth && !triageHealth.stale && triageHealth.lastTriagedAt && (
          <p className="px-1 text-[10px] leading-4 text-slate-400">
            Assistant last read this mailbox {new Date(triageHealth.lastTriagedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </p>
        )}

        {catchUpMessage && (
          <p className="rounded-md border border-teal-200 bg-teal-50 px-2 py-1.5 text-[10px] font-semibold leading-4 text-teal-800">
            {catchUpMessage}
          </p>
        )}

        {syncError && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[10px] leading-4 text-amber-800">
            {syncError}
          </p>
        )}
      </aside>

      {/* List + reading pane */}
      <section className="overflow-hidden rounded-xl border border-line bg-white shadow-panel">
        <div className="flex items-center gap-2 border-b border-line p-3">
          <div className="relative flex-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={`Search ${activeFolderLabel.toLowerCase()}`}
              className="h-8 w-full rounded-md border border-line pl-8 pr-2 text-xs outline-none focus:border-gold"
            />
          </div>
          {opening || loading ? <Loader2 size={13} className="animate-spin text-slate-400" /> : null}
        </div>

        {error && (
          <div className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-800">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" /> <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 min-h-[440px] md:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          {/* Message list */}
          <div className={`border-line md:border-r ${selectedId ? 'hidden md:block' : ''}`}>
            {loading ? (
              <div className="flex items-center gap-2 p-6 text-xs text-slate-400">
                <Loader2 size={13} className="animate-spin" /> Loading mail…
              </div>
            ) : messages.length === 0 ? (
              <div className="px-5 py-14 text-center">
                <div className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-canvas-sunk text-slate-400">
                  <Inbox size={17} />
                </div>
                <p className="mt-3 text-xs font-semibold text-navy">
                  {searchTerm ? 'Nothing matches that search' : `${activeFolderLabel} is empty`}
                </p>
                <p className="mx-auto mt-1 max-w-[240px] text-[11px] leading-5 text-slate-500">
                  {searchTerm
                    ? 'Try a different word, or clear the search to see everything in this folder.'
                    : folder === 'needs-reply'
                      // The honesty matters: an empty shortlist means the sweep
                      // found nothing needing a reply, not that it has not run.
                      ? 'The assistant has found nothing that needs a reply yet. It reads newly arrived mail every few minutes and will list what it finds here — including anything sitting in Spam or Trash.'
                      : folder === 'inbox'
                        ? 'Press “Check for new mail” to fetch what your provider has.'
                        : 'Messages appear here once your provider has been checked.'}
                </p>
              </div>
            ) : (
              <ul className="max-h-[70vh] divide-y divide-line overflow-y-auto">
                {(pinned && !messages.some((item) => item.id === pinned.id) ? [pinned, ...messages] : messages).map((message) => (
                  <li key={message.id}>
                    <button
                      type="button"
                      onClick={() => void openMessage(message)}
                      className={`flex w-full gap-2.5 p-3 text-left transition-colors hover:bg-canvas/70 ${
                        selectedId === message.id ? 'bg-canvas-sunk/60' : ''
                      }`}
                    >
                      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-navy/8 text-[9px] font-bold text-navy">
                        {initialsOf(message.from)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className={`min-w-0 flex-1 truncate text-[11.5px] ${message.isUnread ? 'font-bold text-navy' : 'font-semibold text-slate-700'}`}>
                            {message.from ?? message.fromAddress ?? 'Unknown sender'}
                          </span>
                          {message.triage?.needsReply && (
                            /* The one badge that matters in a list: this will go
                               unanswered if you do nothing. Coloured by priority
                               so an urgent client question is distinguishable
                               from a routine one at a glance. */
                            <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              message.triage.priority === 'Urgent' ? 'bg-rose-100 text-rose-700'
                              : message.triage.priority === 'High' ? 'bg-amber-100 text-amber-800'
                              : 'bg-navy/10 text-navy'}`}>
                              Reply
                            </span>
                          )}
                          {(() => {
                            // Say where it was found. An email that needed a
                            // reply and was sitting in Spam is the single most
                            // useful thing this assistant does, and the person
                            // reading the row should know why they had not seen
                            // it before rather than assuming it had just arrived.
                            const labels = message.labels ?? [];
                            const bin = labels.includes('SPAM') ? 'Spam' : labels.includes('TRASH') ? 'Trash' : null;
                            return bin ? (
                              <span className="shrink-0 rounded bg-rose-50 px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-700">
                                found in {bin}
                              </span>
                            ) : null;
                          })()}
                          <span className="shrink-0 text-[9.5px] text-slate-400">{relativeDate(message.date)}</span>
                        </span>
                        <span className={`mt-0.5 block truncate text-[11.5px] ${message.isUnread ? 'font-semibold text-navy' : 'text-slate-600'}`}>
                          {message.subject || '(no subject)'}
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5">
                          <span className="min-w-0 flex-1 truncate text-[10.5px] leading-4 text-slate-400">{message.snippet}</span>
                          {message.hasAttachments && <Paperclip size={10} className="shrink-0 text-slate-400" />}
                          {message.isStarred && <Star size={10} className="shrink-0 fill-gold text-gold" />}
                          {message.isUnread && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-navy" />}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {/* Shown when a link opened a message that lives in another folder:
                without this the row above the inbox looks like it belongs there. */}
            {pinned && !messages.some((item) => item.id === pinned.id) && (
              <div className="flex items-center justify-between border-t border-line bg-canvas-sunk/60 px-3 py-2 text-[10px] text-slate-500">
                <span>
                  Opened from an alert{pinned.labels?.includes('SPAM') ? ' — this one was found in Spam' : ''}
                </span>
                <button type="button" onClick={() => { setPinned(null); setSelectedId(null); setOpen(null); }} className="font-semibold text-navy hover:text-gold">
                  Back to {activeFolderLabel.toLowerCase()}
                </button>
              </div>
            )}

            {total > 25 && (
              <div className="flex items-center justify-between border-t border-line px-3 py-2 text-[10px] text-slate-500">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => { const next = page - 1; setPage(next); void fetchPage({ page: next }); }}
                  className="flex items-center gap-1 rounded px-1.5 py-1 font-semibold disabled:opacity-30"
                >
                  <ChevronLeft size={11} /> Newer
                </button>
                <span>{page + 1} of {pageCount}</span>
                <button
                  type="button"
                  disabled={page + 1 >= pageCount}
                  onClick={() => { const next = page + 1; setPage(next); void fetchPage({ page: next }); }}
                  className="flex items-center gap-1 rounded px-1.5 py-1 font-semibold disabled:opacity-30"
                >
                  Older <ChevronRight size={11} />
                </button>
              </div>
            )}
          </div>

          {/* Reading pane */}
          <div className={`min-w-0 ${selectedId ? '' : 'hidden md:block'}`}>
            {!selectedId ? (
              <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center">
                <div className="grid h-12 w-12 place-items-center rounded-full bg-canvas-sunk text-slate-400">
                  <Inbox size={18} />
                </div>
                <p className="mt-3 text-xs font-semibold text-navy">Nothing selected</p>
                <p className="mt-1 max-w-[260px] text-[11px] leading-5 text-slate-500">
                  Choose a message to read it. Message bodies are fetched when you open them and are never stored.
                </p>
              </div>
            ) : opening ? (
              <div className="flex items-center gap-2 p-6 text-xs text-slate-400">
                <Loader2 size={13} className="animate-spin" /> Opening…
              </div>
            ) : openError ? (
              <div className="p-4">
                <button type="button" onClick={() => { setSelectedId(null); setOpen(null); }} className="mb-3 flex items-center gap-1 text-[11px] font-semibold text-slate-500 md:hidden">
                  <ChevronLeft size={12} /> Back
                </button>
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-800">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" /> <span>{openError}</span>
                </div>
              </div>
            ) : open ? (
              <div className="flex h-full flex-col">
                <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => { setSelectedId(null); setOpen(null); }}
                    className="mr-1 flex items-center gap-0.5 text-[11px] font-semibold text-slate-500 md:hidden"
                  >
                    <ChevronLeft size={13} /> Back
                  </button>
                  <div className="flex-1" />
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => { if (open) void toggleStar({ ...open, snippet: '', to: open.to, hasAttachments: open.attachments.length > 0, date: open.sentAt, from: open.from, fromAddress: open.fromAddress } as MessageBox); }}
                    className="rounded p-1.5 text-slate-400 transition hover:bg-canvas hover:text-gold"
                    title={open.isStarred ? 'Remove star' : 'Star'}
                  >
                    <Star size={14} className={open.isStarred ? 'fill-gold text-gold' : ''} />
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => { if (open) void archive({ ...open, snippet: '', to: open.to, hasAttachments: open.attachments.length > 0, date: open.sentAt, from: open.from, fromAddress: open.fromAddress } as MessageBox); }}
                    className="rounded p-1.5 text-slate-400 transition hover:bg-canvas hover:text-navy"
                    title="Archive"
                  >
                    <Archive size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => { setSelectedId(null); setOpen(null); }}
                    className="hidden rounded p-1.5 text-slate-400 transition hover:bg-canvas md:block"
                    title="Close"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4" style={{ maxHeight: '62vh' }}>
                  <h2 className="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-navy">
                    {open.subject || '(no subject)'}
                  </h2>
                  <div className="mt-2.5 flex items-start gap-2.5">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-navy/8 text-[10px] font-bold text-navy">
                      {initialsOf(open.from)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11.5px] font-semibold text-navy">{open.from ?? open.fromAddress ?? 'Unknown sender'}</p>
                      <p className="truncate text-[10.5px] text-slate-400">
                        {open.fromAddress}
                        {open.sentAt ? ` · ${new Date(open.sentAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
                      </p>
                      {open.to.length > 0 && (
                        <p className="mt-0.5 truncate text-[10px] text-slate-400">to {open.to.join(', ')}</p>
                      )}
                    </div>
                  </div>

                  {open.attachments.length > 0 && (
                    <div className="mt-4 space-y-1.5">
                      {open.attachments.map((file) => {
                        /* A paperclip that does nothing is a promise the app does
                         * not keep. Each row downloads, through a route that scopes
                         * the request to this person's own connection. */
                        const href = `/api/mail/messages/${encodeURIComponent(open.id)}/attachments/${encodeURIComponent(file.providerAttachmentId)}?connectionId=${encodeURIComponent(connectionId)}&name=${encodeURIComponent(file.filename)}`;
                        const readable = /^(pdf|csv|txt|tsv|md|xlsx|xls|xlsm|docx)$/i.test(file.filename.split('.').pop() ?? '');
                        return (
                          <a
                            key={file.providerAttachmentId}
                            href={href}
                            className="flex items-center gap-2 rounded-md border border-line bg-canvas/60 px-2.5 py-1.5 transition hover:border-gold hover:bg-gold/10"
                          >
                            <Paperclip size={11} className="shrink-0 text-slate-400" />
                            <span className="min-w-0 flex-1 truncate text-[10.5px] font-semibold text-slate-600">{file.filename}</span>
                            {readable && (
                              <span className="shrink-0 rounded bg-navy/8 px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide text-navy">
                                the assistant can read this
                              </span>
                            )}
                            <span className="shrink-0 text-[9.5px] text-slate-400">{Math.max(1, Math.round(file.size / 1024))} KB</span>
                            <ArrowDownToLine size={11} className="shrink-0 text-slate-400" />
                          </a>
                        );
                      })}
                    </div>
                  )}

                  <div className="mt-4 whitespace-pre-wrap break-words border-t border-line pt-4 text-[12px] leading-6 text-slate-700">
                    {open.textBody || <span className="text-slate-400">This message has no readable text body.</span>}
                  </div>

                  {/* ---- The assistant -------------------------------------
                      Two abilities, both reversible: explain this message, and
                      write a reply into your Drafts. It cannot send. The button
                      says "Save draft", not "Send", because that is what it does,
                      and the note under it says where the draft goes. */}
                  <div className="mt-5 rounded-lg border border-line bg-canvas/50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles size={12} className="text-navy" />
                        <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">Assistant</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void summarise()}
                        disabled={briefBusy}
                        className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-700 hover:border-slate-300 disabled:opacity-40"
                      >
                        {briefBusy ? <Loader2 size={11} className="animate-spin" /> : <FileText size={11} />}
                        {briefBusy ? 'Reading…' : brief ? 'Summarise again' : 'Summarise this email'}
                      </button>
                    </div>

                    {/* The permission itself, next to the button it governs. */}
                    <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-md bg-canvas/70 px-2 py-1.5">
                      <input
                        type="checkbox"
                        checked={readAttachments}
                        onChange={(event) => { setReadAttachments(event.target.checked); setBriefAttachments(null); }}
                        className="mt-0.5 h-3 w-3 accent-[#0f1f4b]"
                      />
                      <span className="text-[10px] leading-4 text-slate-600">
                        Let the assistant read this email&apos;s attachments
                        {open.attachments.length > 0 && <span className="text-slate-400"> · {open.attachments.length} file{open.attachments.length === 1 ? '' : 's'}</span>}
                        <span className="block text-[9.5px] text-slate-400">Files are read to summarise and then discarded. Nothing is stored.</span>
                      </span>
                    </label>

                    {briefError && (
                      <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[10.5px] leading-4 text-amber-800">
                        {briefError}
                      </p>
                    )}

                    {brief && (
                      <div className="mt-2.5 rounded-md border border-line bg-white p-2.5">
                        <div className="flex items-center gap-2">
                          <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                            brief.priority === 'Urgent' ? 'bg-rose-100 text-rose-700'
                            : brief.priority === 'High' ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-600'}`}>{brief.priority}</span>
                          <span className="text-[9.5px] text-slate-400">written by {brief.model}</span>
                        </div>
                        <p className="mt-1.5 text-[11.5px] leading-5 text-slate-700">{brief.summary}</p>
                        {brief.requestedAction && (
                          <p className="mt-1.5 text-[11px] leading-5 text-navy">
                            <span className="font-bold">Needs from you: </span>{brief.requestedAction}
                          </p>
                        )}
                        {brief.keyFacts.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5">
                            {brief.keyFacts.map((fact) => (
                              <li key={fact} className="text-[10.5px] leading-4 text-slate-500">— {fact}</li>
                            ))}
                          </ul>
                        )}
                        {/* What was actually read, said plainly. An assistant
                            that silently ignores an attachment and then summarises
                            the covering note is worse than one that admits it. */}
                        {briefAttachments && (briefAttachments.opened.length > 0 || briefAttachments.unreadable.length > 0 || briefAttachments.skipped.length > 0) && (
                          <div className="mt-2 space-y-1 border-t border-line pt-1.5">
                            {briefAttachments.opened.map((file) => (
                              <p key={file.filename} className="flex items-start gap-1.5 text-[9.5px] leading-4 text-teal-800">
                                <Paperclip size={9} className="mt-0.5 shrink-0" /> Read <span className="font-semibold">{file.filename}</span> ({file.note})
                              </p>
                            ))}
                            {briefAttachments.unreadable.map((file) => (
                              <p key={file.filename} className="flex items-start gap-1.5 text-[9.5px] leading-4 text-amber-800">
                                <Paperclip size={9} className="mt-0.5 shrink-0" /> Could not read <span className="font-semibold">{file.filename}</span> — {file.note}
                              </p>
                            ))}
                            {briefAttachments.skipped.map((line) => (
                              <p key={line} className="flex items-start gap-1.5 text-[9.5px] leading-4 text-slate-500">
                                <Paperclip size={9} className="mt-0.5 shrink-0" /> Not opened: {line}
                              </p>
                            ))}
                          </div>
                        )}
                        <p className="mt-2 border-t border-line pt-1.5 text-[9.5px] leading-4 text-slate-400">
                          Read from the message{readAttachments ? ' and its readable attachments' : ' text only'}. Check anything you will act on.
                        </p>
                      </div>
                    )}

                    <div className="mt-3 border-t border-line pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">
                          {draftKind === 'reply' ? 'Write a reply' : draftKind === 'quotation' ? 'Write a quotation' : 'Write an invoice'}
                        </label>
                        {/* What is being written. A reply answers this message; the
                            other two present a document the register already holds,
                            so their figures are quoted, never generated. */}
                        <div className="flex gap-1" role="group" aria-label="Document type">
                          {([['reply', 'Reply'], ['quotation', 'Quotation'], ['invoice', 'Invoice']] as const).map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              onClick={() => setDraftKind(value)}
                              aria-pressed={draftKind === value}
                              className={`rounded px-2 py-1 text-[9.5px] font-bold uppercase tracking-wide transition ${
                                draftKind === value ? 'bg-navy text-white' : 'border border-line bg-white text-slate-500 hover:border-gold'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <textarea
                        value={draftGoal}
                        onChange={(event) => setDraftGoal(event.target.value)}
                        placeholder={draftKind === 'reply'
                          ? 'What should it say? e.g. ask for the missing bank statements by Friday'
                          : draftKind === 'quotation'
                            ? 'What is the work? e.g. annual audit for FY2026, field work in March'
                            : 'What needs saying? e.g. send the invoice and note the payment date'}
                        className="mt-1.5 min-h-14 w-full rounded-md border border-line px-2 py-1.5 text-[11px] leading-5 outline-none focus:border-navy/40"
                      />
                      {draftKind !== 'reply' && (
                        <div className="mt-1.5">
                          {documents.length > 0 ? (
                            <label className="block">
                              <span className="text-[9px] font-bold uppercase tracking-[0.08em] text-slate-400">
                                Which {draftKind} is this for
                              </span>
                              <select
                                value={documentNumber}
                                onChange={(event) => setDocumentNumber(event.target.value)}
                                className="mt-0.5 w-full rounded-md border border-line bg-white px-2 py-1.5 text-[10.5px] text-navy outline-none focus:border-navy/40"
                              >
                                {documents.map((doc) => (
                                  <option key={doc.number} value={doc.number}>{doc.label}</option>
                                ))}
                              </select>
                              <span className="mt-0.5 block text-[9px] leading-3.5 text-slate-400">
                                The letter quotes this document's own figures. Nothing is recalculated.
                              </span>
                            </label>
                          ) : (
                            <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[10px] leading-4 text-amber-900">
                              No {draftKind} on file this account can see. Create one in {draftKind === 'quotation' ? 'Quotations' : 'Finance'} first — the covering letter must quote a real figure.
                            </p>
                          )}
                        </div>
                      )}
                      {draftKind !== 'reply' && (
                        <textarea
                          value={scopeNotes}
                          onChange={(event) => setScopeNotes(event.target.value)}
                          placeholder="Scope notes (optional) — what the work covers, in your words. The figures come from the register, not from here."
                          className="mt-1.5 min-h-12 w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-[10.5px] leading-5 outline-none focus:border-navy/40"
                        />
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[9.5px] leading-4 text-slate-400">
                          Saves to your own Gmail <span className="font-semibold">Drafts</span>. Nothing is sent.
                        </p>
                        <button
                          type="button"
                          onClick={() => void draftReplyToOpen()}
                          disabled={draftBusy || !draftGoal.trim() || (draftKind !== 'reply' && !documentNumber)}
                          className="flex items-center gap-1.5 rounded-md bg-navy px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-40"
                        >
                          {draftBusy ? <Loader2 size={11} className="animate-spin" /> : <PenLine size={11} />}
                          {draftBusy ? 'Writing…' : 'Save draft'}
                        </button>
                      </div>

                      {drafted && (
                        <div ref={draftResultRef} className="mt-2 scroll-mt-4 rounded-md border border-teal-300 bg-teal-50 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-teal-800">Draft ready — not sent</p>
                              <p className="mt-0.5 truncate text-[10.5px] font-semibold text-teal-900">
                                {drafted.recipient ? `To ${drafted.recipient}` : 'No recipient found'}
                              </p>
                            </div>
                            <span className="shrink-0 rounded bg-white px-1.5 py-0.5 text-[9px] font-bold text-teal-700">SAVED TO DRAFTS</span>
                          </div>
                          {/* What it understood comes BEFORE the draft.
                              A fluent reply to a misread question is the failure
                              worth catching, and it can only be caught here. */}
                          {drafted.readback && (
                            <div className="mt-2 rounded border border-slate-300 bg-white p-2">
                              <p className="text-[9px] font-bold uppercase tracking-[0.1em] text-slate-500">It read the message as</p>
                              <p className="mt-1 text-[10.5px] font-semibold leading-4 text-navy">{drafted.readback.theyWant}</p>

                              {drafted.readback.mustAddress.length > 0 && (
                                <div className="mt-1.5">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-slate-400">The reply covers</p>
                                  <ul className="mt-0.5 space-y-0.5">
                                    {drafted.readback.mustAddress.map((line, index) => (
                                      <li key={index} className="flex gap-1 text-[10px] leading-4 text-slate-600">
                                        <span className="text-teal-600">✓</span><span>{line}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {drafted.readback.establishedFacts.length > 0 && (
                                <div className="mt-1.5">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-slate-400">Facts it took from the message</p>
                                  <p className="mt-0.5 text-[10px] leading-4 text-slate-600">{drafted.readback.establishedFacts.join(' · ')}</p>
                                </div>
                              )}

                              {(drafted.readback.discrepancies?.length ?? 0) > 0 && (
                                <div className="mt-1.5 rounded border border-rose-300 bg-rose-50 px-1.5 py-1">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-rose-700">It noticed something that does not add up</p>
                                  <ul className="mt-0.5 space-y-0.5">
                                    {(drafted.readback.discrepancies ?? []).map((line, index) => (
                                      <li key={index} className="text-[10px] leading-4 text-rose-900">· {line}</li>
                                    ))}
                                  </ul>
                                  <p className="mt-0.5 text-[9px] leading-3.5 text-rose-700">Check the draft raises it before you send.</p>
                                </div>
                              )}

                              {drafted.readback.dontGuess.length > 0 && (
                                <div className="mt-1.5 rounded bg-amber-50 px-1.5 py-1">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-amber-700">Not stated — it did not invent these</p>
                                  <p className="mt-0.5 text-[10px] leading-4 text-amber-900">{drafted.readback.dontGuess.join(' · ')}</p>
                                </div>
                              )}

                              <p className="mt-1.5 text-[9px] leading-4 text-slate-400">
                                Tone: {drafted.readback.tone}{drafted.readback.isRoutine ? ' · treated as routine, so kept short' : ''}
                                {drafted.groundedIn.length ? ` · used ${drafted.groundedIn.length} firm record${drafted.groundedIn.length === 1 ? '' : 's'}` : ' · no prior client records matched'}
                              </p>
                            </div>
                          )}

                          <p className="mt-1.5 text-[11px] font-semibold text-teal-900">{drafted.subject}</p>
                          <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-teal-200 bg-white/70 p-2 text-[10.5px] leading-5 text-teal-900">{drafted.text}</p>

                          {drafted.qualityNotes.length > 0 && (
                            <div className="mt-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5">
                              <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-amber-800">Check before sending</p>
                              <ul className="mt-0.5 space-y-0.5">
                                {drafted.qualityNotes.map((note, index) => (
                                  <li key={index} className="text-[10px] leading-4 text-amber-900">· {note}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {drafted.canSend ? (
                            <div className="mt-2.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSendTo(drafted.recipient);
                                  setSendSubject(drafted.subject);
                                  setSendText(drafted.text);
                                  setSendOriginalDraft(drafted.text);
                                  setSendError('');
                                  setSentOk('');
                                  setSendOpen(true);
                                }}
                                className="flex w-full items-center justify-center gap-1.5 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white transition hover:bg-navy-deep"
                              >
                                <Send size={13} /> Send this email
                              </button>
                              <p className="mt-1 text-center text-[9.5px] leading-4 text-teal-700">
                                Opens it for you to read and change. Nothing leaves until you confirm there.
                              </p>
                            </div>
                          ) : (
                            <p className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[9.5px] leading-4 text-amber-900">
                              Your account is not permitted to send from BKM Mail. The draft is in your own Gmail Drafts and you can send it there.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* ---- Review before sending ----------------------------------------
          Deliberately a full modal with editable fields rather than a "Send"
          button on the draft card. A confirmation you can click without reading
          is not a confirmation; this one puts the message in front of you and
          makes the recipient an explicit field you can see. */}
      {sendOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/40 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-line bg-white p-5 shadow-xl">
            <h2 className="text-sm font-semibold text-navy">Send this message?</h2>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              This leaves your mailbox as you, and cannot be recalled. Read it first.
            </p>

            <div className="mt-3 space-y-2">
              <label className="block text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">
                To
                <input
                  value={sendTo}
                  onChange={(event) => setSendTo(event.target.value)}
                  className="mt-1 w-full rounded-md border border-line px-2 py-1.5 text-[11px] font-normal normal-case tracking-normal text-slate-700 outline-none focus:border-navy/40"
                />
              </label>
              <label className="block text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">
                Subject
                <input
                  value={sendSubject}
                  onChange={(event) => setSendSubject(event.target.value)}
                  className="mt-1 w-full rounded-md border border-line px-2 py-1.5 text-[11px] font-normal normal-case tracking-normal text-slate-700 outline-none focus:border-navy/40"
                />
              </label>
              <label className="block text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500">
                Message
                <textarea
                  value={sendText}
                  onChange={(event) => setSendText(event.target.value)}
                  className="mt-1 min-h-52 w-full rounded-md border border-line px-2 py-2 text-[11.5px] font-normal normal-case leading-5 tracking-normal text-slate-700 outline-none focus:border-navy/40"
                />
              </label>
            </div>

            {sendError && (
              <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[10.5px] leading-4 text-rose-700">{sendError}</p>
            )}
            {sentOk && (
              <p className="mt-2 rounded-md border border-teal-200 bg-teal-50 px-2 py-1.5 text-[10.5px] leading-4 text-teal-800">{sentOk}</p>
            )}

            <div className="mt-4 flex items-center justify-between gap-2">
              <p className="text-[9.5px] leading-4 text-slate-400">
                Recorded in the audit trail against your name.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => { setSendOpen(false); setSendError(''); }}
                  disabled={sendBusy}
                  className="rounded-md border border-line bg-white px-3 py-2 text-[11px] font-bold text-slate-600 hover:border-slate-300 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={sendBusy || !sendTo.trim() || !sendText.trim()}
                  onClick={async () => {
                    setSendBusy(true); setSendError(''); setSentOk('');
                    try {
                      const response = await fetch('/api/mail/send', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          connectionId, to: sendTo.trim(), subject: sendSubject, text: sendText,
                          sourceMessageId: selectedId,
                          ...(sendOriginalDraft ? { assistantDraftOriginal: sendOriginalDraft } : {}),
                        }),
                      });
                      const payload = await response.json().catch(() => ({}));
                      if (response.status === 409 && payload.needsReconnect) { onNeedsReconnect(); return; }
                      if (!response.ok) { setSendError(payload.error ?? 'The message was not sent.'); return; }
                      /* Say where it went and what happens next, rather than
                       * shutting the dialog 1.2 seconds later. "The box
                       * disappeared" is not a confirmation; a sentence naming
                       * the recipient and the audit trail is. */
                      setSentOk(`Sent to ${sendTo.trim()}. It is in your Gmail Sent folder and recorded in the audit trail against your name.`);
                      setDrafted(null);
                      setSendOriginalDraft(null);
                      setDraftGoal('');
                      setSendText('');
                      setSendBusy(false);
                      // Refresh counts so Sent and Drafts stop looking stale.
                      window.setTimeout(() => { setSendOpen(false); setSentOk(''); refreshCurrent(); }, 4200);
                      return;
                    } catch {
                      setSendError('The message was not sent — the request could not be completed.');
                    } finally {
                      setSendBusy(false);
                    }
                  }}
                  className="rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white disabled:opacity-40"
                >
                  {sendBusy ? 'Sending…' : 'Send now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
