'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Archive, CheckCircle2, ChevronLeft, FileText, Inbox, Loader2, Mail,
  PenLine, Plug, RefreshCw, Search, Send, ShieldCheck, Star, Trash2, Unplug,
} from 'lucide-react';
import { PageTitle } from './ui';

/**
 * BKM Mail.
 *
 * Two states, and the difference between them is the whole point of the module:
 *
 *   - **Disconnected**: no mailbox exists for this employee. The screen says so
 *     plainly and offers a connect button per provider. It does not render an
 *     empty inbox pretending to be one, because an empty inbox is what a person
 *     sees when their mail has been deleted.
 *
 *   - **Connected**: the folders, list and reading pane appear. Until a message
 *     has actually been fetched from the provider, the reading pane says the
 *     body is not loaded rather than inventing a placeholder body.
 *
 * Folders and the reading pane are driven entirely by what the API returns. When
 * the API returns nothing, nothing is shown.
 */

/**
 * Google blocks non-approved accounts on its own page, before returning here,
 * so the app never gets the chance to explain why. This turns that dead end
 * into instructions the employee can act on.
 */
type Guidance = { title: string; body: string; steps: string[]; after: string };

type ProviderOption = {
  id: 'google' | 'microsoft';
  label: string;
  connectLabel: string;
  scopeSummary: string;
  available: boolean;
  unavailableReason: string | null;
};

type MailConnectionView = {
  id: string;
  provider: 'google' | 'microsoft';
  providerLabel: string;
  emailAddress: string;
  status: 'connected' | 'error' | 'revoked' | 'revoked_by_user';
  grantedScopes: string[];
  lastSyncedAt: string | null;
  connectedAt: string;
  lastError: string | null;
  needsReconnect?: boolean;
};

type MailState = {
  connections: MailConnectionView[];
  providers: ProviderOption[];
  connected: boolean;
};

type Folder = 'inbox' | 'sent' | 'drafts' | 'starred' | 'archived';

const FOLDERS: Array<{ id: Folder; label: string; icon: typeof Inbox }> = [
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'starred', label: 'Starred', icon: Star },
  { id: 'sent', label: 'Sent', icon: Send },
  { id: 'drafts', label: 'Drafts', icon: FileText },
  { id: 'archived', label: 'Archived', icon: Archive },
];

function ProviderMark({ provider }: { provider: 'google' | 'microsoft' }) {
  const letter = provider === 'google' ? 'G' : 'M';
  const tone = provider === 'google' ? 'bg-red-50 text-red-600' : 'bg-sky-50 text-sky-600';
  return (
    <span className={`grid h-6 w-6 place-items-center rounded text-[11px] font-bold ${tone}`} aria-hidden="true">
      {letter}
    </span>
  );
}

function Disconnected({ state, onConnect, connecting, guidance }: {
  state: MailState;
  onConnect: (provider: 'google' | 'microsoft') => void;
  connecting: string | null;
  guidance: Guidance | null;
}) {
  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-line bg-white p-8 shadow-panel">
        <div className="mx-auto max-w-2xl text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-canvas-sunk text-navy">
            <Mail size={22} />
          </div>
          <h2 className="mt-4 text-lg font-semibold tracking-[-0.02em] text-navy">No mailbox is connected</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Connect your own Google or Microsoft 365 account to read and send mail inside BKM. Only you can see
            what is in your mailbox — not other employees, and not BKM administrators.
          </p>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-5 text-slate-400">
            BKM never asks for, sees, or stores your email password. The connection happens on your provider&rsquo;s
            own sign-in page.
          </p>
        </div>

        {guidance && (
          <div className="mx-auto mt-6 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 p-4 text-left">
            <p className="text-xs font-bold text-amber-900">{guidance.title}</p>
            <p className="mt-1 text-[11px] leading-5 text-amber-800">{guidance.body}</p>
            <ol className="mt-2 space-y-1 text-[11px] leading-5 text-amber-800">
              {guidance.steps.map((step, index) => (
                <li key={step} className="flex gap-2">
                  <span className="font-bold">{index + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-2 text-[11px] leading-5 text-amber-800">{guidance.after}</p>
          </div>
        )}

        <div className="mx-auto mt-7 grid max-w-3xl gap-3 sm:grid-cols-2">
          {state.providers.map((provider) => (
            <div key={provider.id} className="flex flex-col rounded-lg border border-line bg-canvas/40 p-4">
              <div className="flex items-center gap-2">
                <ProviderMark provider={provider.id} />
                <span className="text-sm font-semibold text-navy">{provider.label}</span>
              </div>
              <p className="mt-2 flex-1 text-xs leading-5 text-slate-500">{provider.scopeSummary}</p>
              <button
                type="button"
                onClick={() => onConnect(provider.id)}
                disabled={!provider.available || connecting !== null}
                className="mt-3 flex items-center justify-center gap-2 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {connecting === provider.id ? <Loader2 size={13} className="animate-spin" /> : <Plug size={13} />}
                {provider.available ? provider.connectLabel : 'Not configured'}
              </button>
              {!provider.available && (
                <p className="mt-2 text-[10px] leading-4 text-amber-700">{provider.unavailableReason}</p>
              )}
            </div>
          ))}
        </div>

        <div className="mx-auto mt-7 flex max-w-3xl items-start gap-2 rounded-lg border border-line bg-white p-3">
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-teal-700" />
          <p className="text-[11px] leading-5 text-slate-500">
            Access is limited to your own mailbox and can be withdrawn at any time from this screen or from your
            provider&rsquo;s account settings. Disconnecting destroys the stored credential.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function MailWorkspace() {
  const [state, setState] = useState<MailState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [connecting, setConnecting] = useState<string | null>(null);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [folder, setFolder] = useState<Folder>('inbox');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/mail', { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(payload.error ?? 'Your mailbox state could not be read.');
      return;
    }
    setError('');
    setState(payload as MailState);
  }, []);

  useEffect(() => { void load(); }, [load]);

  // If an attempt was started and the employee is back here with no mailbox,
  // the provider never sent us a callback. Explain the most likely cause
  // instead of leaving a button that appears to do nothing.
  useEffect(() => {
    if (!state) return;
    let attempted: string | null = null;
    try {
      attempted = window.sessionStorage.getItem('bkm-mail-attempt');
      window.sessionStorage.removeItem('bkm-mail-attempt');
    } catch {
      attempted = null;
    }
    if (!attempted) return;
    const hasConnection = state.connections.some((connection) => connection.status === 'connected');
    if (hasConnection) return;
    if (attempted === 'google') {
      setGuidance({
        title: 'Google refused the sign-in, before it reached BKM',
        body:
          'The Gmail address you used is not on this app\'s list of approved testers, so Google stopped at its own gate. This is a setting in the BKM Google Cloud project, not a problem with your account or with BKM Mail.',
        steps: [
          'Open console.cloud.google.com and pick the project bkm-mail.',
          'Go to APIs & Services, then OAuth consent screen, then Audience (older console: Test users).',
          'Add the exact Gmail address you want to connect, and save.',
          'Come back here and press Connect Google Mail again, signing in as that same address.',
        ],
        after:
          'If that address is already listed, check it for a typo, and confirm the app has not been moved out of Testing with the tester list discarded.',
      });
    } else {
      setGuidance({
        title: 'The sign-in did not complete',
        body: 'Microsoft returned you here without a mailbox. Check that the redirect URI in the app registration matches this deployment exactly, then try again.',
        steps: ['Confirm the app registration is single-tenant or multi-tenant as intended.', 'Confirm the client secret has not expired.'],
        after: 'Nothing was connected, and no credential was stored.',
      });
    }
  }, [state]);

  // The OAuth callback redirects back here with a result.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const failure = params.get('error');
    if (connected) setNotice(`${connected} is connected.`);
    if (failure) setError(params.get('detail') ?? `The connection failed (${failure}).`);
    if (connected || failure) window.history.replaceState({}, '', '/mail');
  }, []);

  const connect = (provider: 'google' | 'microsoft') => {
    setConnecting(provider);
    setNotice('');
    setGuidance(null);
    // Remember that we handed control to the provider. Google can refuse an
    // account on its own page without ever calling us back, and in that case
    // the only evidence we get is that the employee returned to this screen
    // with no connection — so the marker is what lets us explain it.
    try {
      window.sessionStorage.setItem('bkm-mail-attempt', provider);
    } catch {
      // sessionStorage can be blocked; the guidance is a nicety, not a gate.
    }
    // A full navigation, not fetch: the provider must show its own consent page.
    window.location.href = `/api/mail/oauth/${provider}/start`;
  };

  const disconnect = async (connection: MailConnectionView) => {
    setBusy(connection.id);
    try {
      const response = await fetch('/api/mail/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: connection.id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { setError(payload.error ?? 'The mailbox could not be disconnected.'); return; }
      setNotice(payload.message ?? 'Disconnected.');
      await load();
    } finally {
      setBusy(null);
    }
  };

  const active = useMemo(
    () => state?.connections.filter((connection) => connection.status === 'connected') ?? [],
    [state],
  );

  if (!state) {
    return (
      <div className="space-y-5">
        <PageTitle eyebrow="Communication" title="BKM Mail" description="Your own mailbox, inside the workspace." />
        {error ? (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" /> <span>{error}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2 p-4 text-xs text-slate-400"><Loader2 size={14} className="animate-spin" /> Checking your mailboxes&hellip;</div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Communication"
        title="BKM Mail"
        description={active.length
          ? 'Your own mailbox, inside the workspace. Only you can read it.'
          : 'Connect your own Google or Microsoft 365 mailbox. Only you can read it.'}
        action={(
          <button
            type="button"
            onClick={() => void load()}
            className="flex items-center gap-1.5 rounded-md border border-line bg-white px-3 py-2 text-[11px] font-bold text-slate-600 hover:border-slate-300"
          >
            <RefreshCw size={12} /> Refresh
          </button>
        )}
      />

      {notice && (
        <div className="flex items-start gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-800">
          <CheckCircle2 size={14} className="mt-0.5 shrink-0" /> <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" /> <span>{error}</span>
        </div>
      )}

      {/* A mailbox whose token stopped working gets one action, not a broken
          inbox. Reconnecting is the only fix and it takes two clicks. */}
      {state.connections.filter((connection) => connection.needsReconnect).map((connection) => (
        <div
          key={`reconnect-${connection.id}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-700" />
            <div>
              <p className="text-xs font-semibold text-amber-900">
                {connection.emailAddress} needs to be reconnected
              </p>
              <p className="mt-0.5 text-[11px] leading-5 text-amber-800">
                {connection.lastError ??
                  'The provider stopped accepting the stored permission. Reconnecting restores access.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => connect(connection.provider)}
            disabled={connecting !== null}
            className="flex items-center gap-2 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-40"
          >
            {connecting === connection.provider ? <Loader2 size={13} className="animate-spin" /> : <Plug size={13} />}
            Reconnect {connection.providerLabel}
          </button>
        </div>
      ))}

      {active.length === 0 ? (
        <Disconnected state={state} onConnect={connect} connecting={connecting} guidance={guidance} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[190px_minmax(0,1fr)]">
          {/* Left navigation */}
          <aside className="space-y-3">
            <div className="rounded-xl border border-line bg-white p-2 shadow-panel">
              <button
                type="button"
                disabled
                title="Compose arrives with the sending phase"
                className="flex w-full items-center justify-center gap-2 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white opacity-60"
              >
                <PenLine size={13} /> Compose
              </button>
              <nav className="mt-2 space-y-0.5">
                {FOLDERS.map((item) => {
                  const Icon = item.icon;
                  const current = folder === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => { setFolder(item.id); setSelected(null); }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] font-semibold transition-colors ${current ? 'bg-canvas-sunk text-navy' : 'text-slate-500 hover:bg-canvas hover:text-navy'}`}
                    >
                      <Icon size={13} /> {item.label}
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="rounded-xl border border-line bg-white p-3 shadow-panel">
              <div className="eyebrow mb-2">Connected</div>
              {active.map((connection) => (
                <div key={connection.id} className="mb-2 last:mb-0">
                  <div className="flex items-center gap-2">
                    <ProviderMark provider={connection.provider} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11px] font-semibold text-navy" title={connection.emailAddress}>{connection.emailAddress}</p>
                      <p className="text-[10px] text-slate-400">{connection.providerLabel}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void disconnect(connection)}
                    disabled={busy !== null}
                    className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded border border-line px-2 py-1 text-[10px] font-semibold text-slate-500 hover:border-red-200 hover:text-red-600 disabled:opacity-50"
                  >
                    {busy === connection.id ? <Loader2 size={10} className="animate-spin" /> : <Unplug size={10} />} Disconnect
                  </button>
                </div>
              ))}
            </div>

            {state.providers.some((provider) => provider.available && !active.some((connection) => connection.provider === provider.id)) && (
              <div className="rounded-xl border border-line bg-white p-2 shadow-panel">
                <div className="eyebrow mb-1 px-1">Add another</div>
                {state.providers
                  .filter((provider) => provider.available && !active.some((connection) => connection.provider === provider.id))
                  .map((provider) => (
                    <button
                      key={provider.id}
                      type="button"
                      onClick={() => connect(provider.id)}
                      disabled={connecting !== null}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-semibold text-slate-600 hover:bg-canvas"
                    >
                      <ProviderMark provider={provider.id} /> {provider.label}
                    </button>
                  ))}
              </div>
            )}
          </aside>

          {/* List and reading pane */}
          <section className="min-h-[520px] rounded-xl border border-line bg-white shadow-panel">
            <div className="flex items-center gap-2 border-b border-line p-3">
              <div className="relative flex-1">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search mail"
                  className="h-8 w-full rounded-md border border-line pl-8 pr-2 text-xs outline-none focus:border-slate-300"
                />
              </div>
            </div>

            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <div className="grid h-12 w-12 place-items-center rounded-full bg-canvas-sunk text-slate-400">
                <Inbox size={18} />
              </div>
              <p className="mt-3 text-sm font-semibold text-navy">Your mailbox is connected</p>
              <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
                Message retrieval is not enabled on this deployment yet, so no messages are shown. Nothing is being
                displayed from a simulated inbox &mdash; when syncing is switched on, this list will hold what your
                provider actually returns.
              </p>
              <p className="mt-3 rounded border border-line bg-canvas px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">
                Sync pending &middot; {folder}
              </p>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
