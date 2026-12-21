'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Archive, CheckCircle2, ChevronLeft, Clock, FileText, Inbox, Loader2, Mail,
  PenLine, Plug, RefreshCw, Search, Send, ShieldCheck, Sparkles, Star, Trash2, Unplug,
} from 'lucide-react';
import { PageTitle } from './ui';
import MailInbox from './mail-inbox';
import AssistantMemories from './assistant-memories';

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
  refreshTokenExpiresAt?: string | null;
  mailboxSlot?: 'personal' | 'official';
};

type MailState = {
  canConnectOfficial?: boolean;
  staffId?: string | null;
  canAuthoriseOwnMailbox?: boolean;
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

function Disconnected({ state, onConnect, connecting, guidance, onChanged }: {
  state: MailState;
  onConnect: (provider: 'google' | 'microsoft') => void;
  connecting: string | null;
  guidance: Guidance | null;
  onChanged: () => void;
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

        {state.staffId && state.canAuthoriseOwnMailbox && (
          <div className="mx-auto mt-6 max-w-3xl">
            <OwnMailboxPanel staffId={state.staffId} reload={onChanged} />
          </div>
        )}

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

        <div className="mx-auto mt-7 grid grid-cols-1 max-w-3xl gap-3 sm:grid-cols-2">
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

/**
 * A second mailbox of your own.
 *
 * The rule that refused agentplusstoreai@gmail.com was doing its job — a
 * personal slot may not hold an address that is not yours — but it left a real
 * person stuck. Joshua has two mailboxes and both are his, and the only two
 * outcomes the screen offered were "connect the address on your profile" and
 * "connect the firm's shared inbox", neither of which is the mailbox he wanted.
 *
 * The server has always had the missing third answer: an administrator may
 * authorise an extra address for a named person, because BKM staff sign in with
 * one address and mail from another. What was missing was any way to reach it.
 * This panel is that way, and it says plainly what it is doing — "this is mine,
 * let me connect it" — rather than asking someone to know that they are
 * authorising themselves.
 */
function OwnMailboxPanel({ staffId, reload }: { staffId: string; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const allow = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/mail-authorisations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staffId,
          emailAddress: address.trim(),
          provider: 'google',
          reason: 'Owned by this person; connected as their own personal mailbox.',
        }),
      });
      const payload = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(payload.error ?? `the server returned ${response.status}`);
      setNotice(payload.message ?? 'That address may now be connected.');
      setAddress('');
      setOpen(false);
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That address could not be authorised.');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="rounded-lg border border-line bg-slate-50/70 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-navy">Using another mailbox of your own?</p>
            <p className="mt-0.5 text-[11px] leading-5 text-slate-500">
              A personal mailbox must be an address that is yours. If you have a second one, add it here first and
              it can then be connected like any other.
            </p>
          </div>
          <button type="button" onClick={() => { setOpen(true); setNotice(''); }} className="shrink-0 rounded-md border border-line bg-white px-3 py-2 text-[11px] font-bold text-navy hover:bg-slate-50">
            Add one of mine
          </button>
        </div>
        {notice && <p className="mt-2 text-[11px] font-semibold text-emerald-700">{notice}</p>}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-line bg-slate-50/70 px-3 py-3">
      <p className="text-xs font-semibold text-navy">Add another mailbox that is yours</p>
      <p className="mt-0.5 text-[11px] leading-5 text-slate-500">
        Enter the address, then connect it with the Google button below. You will still sign in to Google as that
        account — this only tells BKM the address belongs to you.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          className="field min-w-[240px] flex-1"
          type="email"
          placeholder="your.other.address@gmail.com"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void allow(); }}
        />
        <button type="button" onClick={() => void allow()} disabled={busy || !address.trim()} className="rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white hover:bg-[#1b255d] disabled:opacity-40">
          {busy ? <Loader2 size={12} className="animate-spin" /> : 'Allow this address'}
        </button>
        <button type="button" onClick={() => { setOpen(false); setError(''); }} className="rounded-md border border-line bg-white px-3 py-2 text-[11px] font-bold text-slate-600">
          Cancel
        </button>
      </div>
      {error && <p className="mt-2 text-[11px] font-semibold text-red-700">{error}</p>}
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
  // Which mailbox the confirmation dialog is about, or null when it is closed.
  const [confirmDisconnect, setConfirmDisconnect] = useState<MailConnectionView | null>(null);
  // The assistant's settings. Loaded lazily when the card is opened: most visits
  // to this screen are about reading mail, and a panel nobody opened does not
  // need four settings fetched for it.
  /* Remembered, and remembered for the session.
   *
   * This was plain component state, so "Hide" survived exactly as long as the
   * component did — every remount, every navigation, every refresh brought the
   * panel back and made the person hide it again. It was reported as "always
   * acting up", which is exactly what a control that forgets is.
   *
   * sessionStorage rather than localStorage on purpose: the brief is that it
   * disappears "until the next time the user checks in", and a session ends when
   * the tab does. A setting that outlives every future visit would be the
   * opposite problem — a panel nobody can ever find again.
   */
  const SETTINGS_OPEN_KEY = 'bkm-mail-assistant-open';
  const SETTINGS_DISMISSED_KEY = 'bkm-mail-assistant-dismissed';
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return window.localStorage.getItem(SETTINGS_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [settingsOpen, setSettingsOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return window.localStorage.getItem(SETTINGS_OPEN_KEY) === '1'; } catch { return false; }
  });
  const setSettingsOpenPersisted = (open: boolean) => {
    setSettingsOpen(open);
    try { window.localStorage.setItem(SETTINGS_OPEN_KEY, open ? '1' : '0'); } catch { /* UI still works without storage */ }
  };
  const dismissAssistantSetup = () => {
    setDismissed(true); setSettingsOpenPersisted(false);
    try { window.localStorage.setItem(SETTINGS_DISMISSED_KEY, '1'); } catch { /* best effort */ }
  };
  const checkInAssistantSetup = () => {
    setDismissed(false); setSettingsOpenPersisted(true);
    try { window.localStorage.removeItem(SETTINGS_DISMISSED_KEY); } catch { /* best effort */ }
    void loadSettings();
  };
  const [assistantSettings, setAssistantSettings] = useState<{
    notify_needs_reply: boolean; notify_all_mail: boolean; auto_draft: boolean;
    out_of_office_enabled: boolean; out_of_office_message: string | null;
  } | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState('');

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

  const connect = (provider: 'google' | 'microsoft', slot: 'personal' | 'official' = 'personal') => {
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
    // The slot is carried in the query only to reach the start route, which
    // re-checks it and moves it into an httpOnly cookie. Nothing downstream
    // trusts this URL.
    window.location.href = `/api/mail/oauth/${provider}/start${slot === 'official' ? '?slot=official' : ''}`;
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

  const loadSettings = useCallback(async () => {
    setSettingsOpen(true);
    if (assistantSettings) return;
    try {
      const response = await fetch('/api/mail/settings', { cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (payload.settings) setAssistantSettings(payload.settings);
    } catch {
      // A settings panel that fails to load should show defaults, not block mail.
    }
  }, [assistantSettings]);

  const saveSettings = useCallback(async (patch: Partial<NonNullable<typeof assistantSettings>>) => {
    if (!assistantSettings) return;
    const next = { ...assistantSettings, ...patch };
    setAssistantSettings(next);
    setSettingsBusy(true);
    setSettingsSaved('');
    try {
      const response = await fetch('/api/mail/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        // Put the switch back rather than leaving the screen claiming a setting
        // that the server refused — a lie about a notification switch is how
        // somebody stops receiving mail alerts without knowing.
        setAssistantSettings(assistantSettings);
        setSettingsSaved('That setting could not be saved.');
        return;
      }
      setSettingsSaved('Saved.');
      setTimeout(() => setSettingsSaved(''), 2500);
    } catch {
      setAssistantSettings(assistantSettings);
      setSettingsSaved('That setting could not be saved.');
    } finally {
      setSettingsBusy(false);
    }
  }, [assistantSettings]);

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
      <AssistantMemories assistant="mail" />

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

      {/* The credential is on a countdown but still works. This is the whole
          reason the expiry is recorded: Google caps these at seven days while
          the OAuth app is unpublished, and without this the first sign of
          trouble is mail silently stopping. Warning while it still works turns
          a fault into a reminder. Suppressed in the last day, where the
          reconnect-required banner below takes over. */}
      {state.connections
        .filter((connection) => {
          if (!connection.refreshTokenExpiresAt || connection.needsReconnect) return false;
          const ms = new Date(connection.refreshTokenExpiresAt).getTime() - Date.now();
          return ms > 0 && ms < 3 * 24 * 60 * 60 * 1000;
        })
        .map((connection) => {
          const hours = Math.max(1, Math.round((new Date(connection.refreshTokenExpiresAt as string).getTime() - Date.now()) / 3600000));
          return (
            <div
              key={`expiring-${connection.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3"
            >
              <div className="flex items-start gap-2">
                <Clock size={14} className="mt-0.5 shrink-0 text-amber-700" />
                <div>
                  <p className="text-xs font-semibold text-amber-900">
                    {connection.emailAddress} will need reconnecting in about {hours} hour{hours === 1 ? '' : 's'}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-5 text-amber-800">
                    The provider issued this connection a short-lived permission. Reconnecting now renews it; once
                    it lapses the mailbox stops syncing until you do. If this keeps happening, the BKM Google app
                    has not been published yet.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => connect(connection.provider)}
                disabled={connecting !== null || busy !== null}
                className="flex items-center gap-2 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-40"
              >
                {connecting === connection.provider ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                Renew now
              </button>
            </div>
          );
        })}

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

      {/* Every connected mailbox gets its own controls, whether there is one of
          them or two. Until now the disconnect call existed in this file and no
          button ever invoked it, so an employee had no way out of a connection
          that had started behaving badly — which is precisely when someone needs
          one. Reconnect is offered alongside it: a mailbox that is merely broken
          should not require disconnecting first, and a mailbox that is genuinely
          finished should not require reconnecting to find that out. */}
      {/* The firm's own inbox. Offered separately from "connect your mailbox"
          because it is a different kind of thing: not this person's mail, but
          the firm's, readable by every administrator. Shown only to an
          administrator; the OAuth start route enforces the same rule, so hiding
          this button is a courtesy rather than the control. */}
      {/* The assistant's behaviour. Collapsed by default because it is
          configured once and then forgotten, and an always-open settings panel
          on a mail screen is clutter. */}
      {active.length > 0 && (
        <div className="rounded-lg border border-line bg-white">
          {dismissed ? (
            <button type="button" onClick={checkInAssistantSetup} className="px-3 py-2.5 text-[11px] font-bold text-navy hover:text-teal-700">Check in with Email Assistant setup</button>
          ) : <><button
            type="button"
            onClick={() => { const next = !settingsOpen; setSettingsOpenPersisted(next); if (next) void loadSettings(); }}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
          >
            <span className="flex items-center gap-1.5">
              <Sparkles size={12} className="text-navy" />
              <span className="text-[11px] font-bold text-navy">Email assistant</span>
              <span className="text-[10px] text-slate-400">notifications, drafts, out-of-office</span>
            </span>
            <span className="text-[10px] font-bold text-slate-400">{settingsOpen ? 'Hide' : 'Set up'}</span>
          </button>

          {settingsOpen && (
            <div className="border-t border-line px-3 py-3">
              {!assistantSettings ? (
                <p className="text-[11px] text-slate-400">Loading&hellip;</p>
              ) : (
                <div className="space-y-3">
                  {/* Each switch states its consequence, not its name. */}
                  <label className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={assistantSettings.notify_needs_reply}
                      disabled={settingsBusy}
                      onChange={(e) => void saveSettings({ notify_needs_reply: e.target.checked })}
                      className="mt-0.5 h-3.5 w-3.5 accent-navy"
                    />
                    <span>
                      <span className="block text-[11px] font-semibold text-navy">Tell me when an email needs a reply</span>
                      <span className="block text-[10px] leading-4 text-slate-500">
                        A desktop notification arrives within minutes of the email, with the assistant&rsquo;s summary.
                        Muted marketing and notifications never trigger it.
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={assistantSettings.notify_all_mail}
                      disabled={settingsBusy}
                      onChange={(e) => void saveSettings({ notify_all_mail: e.target.checked })}
                      className="mt-0.5 h-3.5 w-3.5 accent-navy"
                    />
                    <span>
                      <span className="block text-[11px] font-semibold text-navy">Tell me about every email</span>
                      <span className="block text-[10px] leading-4 text-slate-500">
                        Including the ones that need nothing. Useful at first; most people turn it off once the novelty
                        wears off, because a phone that buzzes for newsletters gets muted and then the real one is missed.
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={assistantSettings.auto_draft}
                      disabled={settingsBusy}
                      onChange={(e) => void saveSettings({ auto_draft: e.target.checked })}
                      className="mt-0.5 h-3.5 w-3.5 accent-navy"
                    />
                    <span>
                      <span className="block text-[11px] font-semibold text-navy">Automatically prepare drafts</span>
                      <span className="block text-[10px] leading-4 text-slate-500">
                        Off by default: you are notified first and choose whether to draft a reply. If enabled, a reply is
                        placed in Drafts for mail that needs one. Nothing is sent — you read it, change it if you want,
                        and send it yourself. Separately, edits in drafts you approve for sending can inform a tentative
                        writing-length preference; only aggregate word counts are kept, never message text or client facts.
                      </span>
                    </span>
                  </label>

                  <div className="rounded-md border border-amber-200 bg-amber-50/60 p-2.5">
                    <label className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={assistantSettings.out_of_office_enabled}
                        disabled={settingsBusy}
                        onChange={(e) => void saveSettings({ out_of_office_enabled: e.target.checked })}
                        className="mt-0.5 h-3.5 w-3.5 accent-amber-700"
                      />
                      <span>
                        <span className="block text-[11px] font-semibold text-amber-900">
                          Reply automatically while I am on approved leave
                        </span>
                        <span className="block text-[10px] leading-4 text-amber-800">
                          When an email arrives that needs an answer and you are on approved leave, a short reply is
                          sent telling the sender when you are back. Each correspondent is told once — a client who
                          writes three times does not get three identical replies. This is the only setting that
                          sends mail without you, which is why it is off.
                        </span>
                      </span>
                    </label>

                    {assistantSettings.out_of_office_enabled && (
                      <div className="mt-2">
                        <textarea
                          value={assistantSettings.out_of_office_message ?? ''}
                          onChange={(e) => setAssistantSettings({ ...assistantSettings, out_of_office_message: e.target.value })}
                          onBlur={(e) => void saveSettings({ out_of_office_message: e.target.value })}
                          placeholder="Optional. Leave empty to use the firm's standard wording. {{return_date}} and {{name}} are filled in for you."
                          className="min-h-20 w-full rounded-md border border-amber-200 bg-white px-2 py-1.5 text-[11px] leading-5 outline-none focus:border-amber-400"
                        />
                      </div>
                    )}
                  </div>

                  {settingsSaved && <p className="text-[10px] font-semibold text-teal-700">{settingsSaved}</p>}
                  <button type="button" onClick={dismissAssistantSetup} className="text-[10px] font-semibold text-slate-500 underline">Dismiss setup until I check in again</button>
                </div>
              )}
            </div>
          )}</>}
        </div>
      )}

      {state.canConnectOfficial && !state.connections.some((c) => c.mailboxSlot === 'official') && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-amber-900">Connect the official BKM mailbox</p>
              <p className="mt-0.5 text-[11px] leading-5 text-amber-800">
                A shared inbox: every administrator will be able to read it and reply from it. Messages sent from
                it are recorded against the name of the administrator who sent them.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => connect('google', 'official')}
                disabled={connecting !== null}
                className="flex items-center gap-1.5 rounded-md bg-amber-700 px-3 py-2 text-[11px] font-bold text-white hover:bg-amber-800 disabled:opacity-40"
              >
                {connecting === 'google' ? <Loader2 size={12} className="animate-spin" /> : <Plug size={12} />}
                Connect official Gmail
              </button>
            </div>
          </div>
        </div>
      )}

      {active.length > 0 && (
        <div className="space-y-2">
          {active.map((connection) => (
            <div
              key={`manage-${connection.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white px-3 py-2.5"
            >
              <div className="flex items-center gap-2">
                <ProviderMark provider={connection.provider} />
                <div>
                  <p className="text-[11px] font-bold text-navy">
                    {connection.emailAddress}
                    {connection.mailboxSlot === 'official' && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-800">
                        Shared
                      </span>
                    )}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {connection.mailboxSlot === 'official'
                      ? `Official BKM mailbox · every administrator can read this · messages you send are recorded against your name`
                      : `Connected ${connection.providerLabel} mailbox · only you can read it`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => connect(connection.provider)}
                  disabled={connecting !== null || busy !== null}
                  className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-600 hover:border-slate-300 disabled:opacity-40"
                >
                  {connecting === connection.provider
                    ? <Loader2 size={11} className="animate-spin" />
                    : <RefreshCw size={11} />}
                  Reconnect
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(connection)}
                  disabled={busy !== null}
                  className="flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[10px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                >
                  {busy === connection.id
                    ? <Loader2 size={11} className="animate-spin" />
                    : <Unplug size={11} />}
                  Disconnect
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Disconnecting is destructive and irreversible from this screen, so it
          asks once, in a dialog that names the mailbox. It is not a confirm()
          because a browser dialog cannot say which account is about to go. */}
      {confirmDisconnect && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/40 p-4">
          <div className="w-full max-w-md rounded-xl border border-line bg-white p-5 shadow-xl">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-700">
                <Unplug size={16} />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-navy">Disconnect this mailbox?</h2>
                <p className="mt-1.5 text-xs leading-5 text-slate-500">
                  <span className="font-semibold text-navy">{confirmDisconnect.emailAddress}</span> will be
                  removed from BKM Mail and the stored permission will be destroyed. Messages already
                  saved to the workspace stay where they are. You can reconnect at any time.
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDisconnect(null)}
                className="rounded-md border border-line bg-white px-3 py-2 text-[11px] font-bold text-slate-600 hover:border-slate-300"
              >
                Keep it connected
              </button>
              <button
                type="button"
                onClick={() => void disconnect(confirmDisconnect).then(() => setConfirmDisconnect(null))}
                className="rounded-md bg-rose-600 px-3 py-2 text-[11px] font-bold text-white hover:bg-rose-700"
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      )}

      {active.length === 0 ? (
        <Disconnected state={state} onConnect={connect} connecting={connecting} guidance={guidance} onChanged={() => { void load(); }} />
      ) : active.length === 1 ? (
        <MailInbox connectionId={active[0].id} onNeedsReconnect={() => void load()} />
      ) : (
        <div className="space-y-4">
          {active.map((connection) => (
            <section key={connection.id}>
              <div className="mb-2 flex items-center gap-2">
                <ProviderMark provider={connection.provider} />
                <span className="text-[11px] font-bold text-navy">{connection.emailAddress}</span>
              </div>
              <MailInbox connectionId={connection.id} onNeedsReconnect={() => void load()} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
