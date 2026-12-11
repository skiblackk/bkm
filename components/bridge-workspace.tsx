'use client';

import { useCallback, useEffect, useState } from 'react';
import { SectionHeader } from '@/components/ui';
import {
  AlertTriangle, ArrowDownToLine, CheckCircle2, Copy, KeyRound, Loader2, Plug,
  RefreshCw, ShieldCheck, Sparkles, TriangleAlert, X,
} from 'lucide-react';

/**
 * System bridge.
 *
 * Administrator-only screen. Two things live here that are easy to get wrong, so
 * the screen says them out loud rather than in a tooltip:
 *
 *  - The key is shown once. It is stored as a hash, so there is nothing to "look
 *    up later" — the page says so before you generate one.
 *  - A backup lists what it could not capture. A green "backup complete" over a
 *    bundle that silently skipped storage objects is the failure mode worth
 *    designing against, so `incomplete` is rendered at the same weight as success.
 */

type BridgeKey = {
  id: string; label: string; keyPrefix: string; scopes: string[];
  createdAt: string; lastUsedAt: string | null; revokedAt: string | null;
};

type Backup = {
  id: string; created_at: string; reason: string | null; table_count: number;
  row_count: number; byte_size: number; sha256: string; incomplete: string[] | null;
  storage_path: string | null; downloaded_at: string | null;
};

type Issue = {
  title: string; severity: string; area: string; occurrences: number; lastSeen: string; detail: string;
  /** How long ago the partner last reported it, in days. */
  ageDays?: number;
  /** Re-reported inside the last 48 hours. */
  stillLive?: boolean;
  /** Older than a week — history until the partner says otherwise. */
  stale?: boolean;
};
type Summary = { windowDays: number; reports: number; lastReportAt: string | null; counts: Record<string, number>; tackleFirst: Issue[]; issues: Issue[] };

const AGENTPLUS_URL = 'https://agentplussystem.vercel.app';
const ORIGIN = typeof window === 'undefined' ? '' : window.location.origin;

function bytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

function when(value: string | null) {
  if (!value) return 'never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

const severityTone: Record<string, string> = {
  critical: 'bg-rose-100 text-rose-700',
  high: 'bg-amber-100 text-amber-900',
  medium: 'bg-gold/15 text-navy',
  low: 'bg-slate-100 text-slate-600',
};

type MailIdentity = { email: string; aliases?: Array<{ address: string; name: string | null; verified: boolean; isDefault: boolean }>; error?: string };

/**
 * How system mail leaves the building.
 *
 * The reset email was arriving as "BKM Associates <someone@gmail.com>" — a
 * firm's name over a personal address — and the only way to find out what was
 * actually available was to query Gmail by hand. This panel answers the
 * question on screen: which mailboxes are connected, which addresses each may
 * send as, and whether those addresses are verified.
 */
function MailSenderPanel() {
  const [identities, setIdentities] = useState<MailIdentity[] | null>(null);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/admin/mail-identities', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`provider returned ${response.status}`);
        const payload = await response.json() as { connections?: MailIdentity[] };
        if (!cancelled) setIdentities(payload.connections ?? []);
      })
      .catch((error: Error) => { if (!cancelled) setFailed(error.message); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="panel p-5">
      <SectionHeader eyebrow="Outbound mail" title="Who system email comes from" />
      <p className="mt-2 text-xs leading-5 text-slate-500">
        Password resets and other system mail are sent from a connected mailbox under the name
        <strong className="text-navy"> AgentPlus</strong>. The address underneath is the mailbox&apos;s own, because Gmail
        will only send as an address it has verified — so a firm address shows here only once it is added as a send-as
        alias in that Gmail account and confirmed.
      </p>
      {failed && <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">Could not read the sending identities ({failed}).</div>}
      {!identities && !failed && <div className="mt-3 text-[11px] text-slate-400">Checking the connected mailboxes…</div>}
      <div className="mt-3 space-y-2">
        {(identities ?? []).map((identity) => (
          <div key={identity.email} className="rounded-md border border-line bg-slate-50/60 px-3 py-2.5">
            <div className="text-xs font-semibold text-navy">{identity.email}</div>
            {identity.error && <div className="mt-1 text-[10px] text-red-700">{identity.error}</div>}
            {(identity.aliases ?? []).map((alias) => (
              <div key={alias.address} className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                <span className={`inline-block h-1.5 w-1.5 rounded-full ${alias.verified ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                <span className="font-medium">{alias.address}</span>
                <span className="text-slate-400">{alias.verified ? 'verified' : 'not verified'}</span>
                {alias.isDefault && <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">default</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {(identities?.length ?? 0) > 0 && (
        <p className="mt-3 text-[10px] leading-4 text-slate-400">
          To send from a firm address: open that Gmail account → Settings → Accounts → &ldquo;Send mail as&rdquo; → add and verify the
          address, then set <code className="rounded bg-slate-100 px-1">BKM_MAIL_FROM_EMAIL</code>.
        </p>
      )}
    </div>
  );
}

export default function BridgeWorkspace() {
  const [keys, setKeys] = useState<BridgeKey[]>([]);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [freshKey, setFreshKey] = useState('');
  const [label, setLabel] = useState('AgentPlus production');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [lastBackup, setLastBackup] = useState<{ tables: number; rows: number; bytes: number; incomplete: string[] } | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const [keyRes, backupRes, summaryRes] = await Promise.all([
        fetch('/api/bridge/keys', { cache: 'no-store' }),
        fetch('/api/bridge/backups', { cache: 'no-store' }),
        fetch('/api/bridge/summary?days=7', { cache: 'no-store' }),
      ]);
      if (keyRes.ok) setKeys(((await keyRes.json()) as { keys: BridgeKey[] }).keys ?? []);
      if (backupRes.ok) setBackups(((await backupRes.json()) as { backups: Backup[] }).backups ?? []);
      if (summaryRes.ok) setSummary((await summaryRes.json()) as Summary);
    } catch {
      setError('The bridge could not be reached.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const createKey = async () => {
    setBusy('key'); setError(''); setNotice(''); setFreshKey('');
    try {
      const response = await fetch('/api/bridge/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      });
      const payload = await response.json();
      if (!response.ok) { setError(payload.error ?? 'The key could not be created.'); return; }
      setFreshKey(payload.key);
      setNotice(payload.notice ?? 'Copy the key now.');
      await load();
    } catch { setError('The key could not be created.'); }
    finally { setBusy(''); }
  };

  const revoke = async (id: string) => {
    setBusy(`revoke-${id}`);
    await fetch(`/api/bridge/keys?id=${id}`, { method: 'DELETE' }).catch(() => undefined);
    setBusy('');
    await load();
  };

  const takeBackup = async () => {
    setBusy('backup'); setError(''); setNotice(''); setLastBackup(null);
    try {
      const response = await fetch('/api/bridge/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Taken from the bridge screen' }),
      });
      const payload = await response.json();
      if (!response.ok) { setError(payload.error ?? 'The backup could not be taken.'); return; }
      setLastBackup({ tables: payload.tables, rows: payload.rows, bytes: payload.bytes, incomplete: payload.incomplete ?? [] });
      setNotice(payload.notice ?? 'Bundle written.');
      await load();
    } catch { setError('The backup could not be taken.'); }
    finally { setBusy(''); }
  };

  const download = async (id: string) => {
    setBusy(`dl-${id}`);
    try {
      const response = await fetch(`/api/bridge/backups?id=${id}`, { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) { setError(payload.error ?? 'The download link could not be made.'); return; }
      window.location.assign(payload.url);
      setNotice('The link expires in five minutes.');
      await load();
    } finally { setBusy(''); }
  };

  /**
   * Forget the reports.
   *
   * On 9 December this list showed six issues, three "critical", and all six
   * were false — two named modules that do not exist here, two already fixed,
   * the rest load-test and verification traffic. None of them could be removed,
   * so every reader was shown them as current work. Clearing is recorded in the
   * audit trail; the list is not the record.
   */
  const clearReports = async () => {
    setBusy('clear');
    setError('');
    try {
      const response = await fetch('/api/bridge/diagnostics', { method: 'DELETE' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) setError(result.error ?? 'The reports could not be cleared.');
      else { setNotice(result.message ?? 'Cleared.'); await load(); }
    } catch {
      setError('The reports could not be cleared.');
    }
    setBusy('');
  };

  const copyKey = async () => {
    try { await navigator.clipboard.writeText(freshKey); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* clipboard blocked */ }
  };

  const activeKeys = keys.filter((key) => !key.revokedAt);
  const latest = backups[0];

  return <div className="space-y-6">
    <div className="panel p-6">
      <div className="eyebrow">Granted access only</div>
      <h2 className="mt-1 text-lg font-semibold tracking-[-0.02em] text-navy">System bridge</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        The connection between this system and <span className="font-semibold text-navy">AgentPlus</span>. It carries
        error reports in one direction and a restorable copy of this system in the other. No client account can see
        this page, its keys, or anything it holds — and neither can an administrator by default. Access is the
        <span className="font-semibold text-navy"> manage_system_bridge</span> permission, granted to named people,
        because this holds the key that can copy the whole database.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
        <span className="flex items-center gap-1.5 rounded-full bg-canvas px-2.5 py-1 font-semibold text-navy"><Plug size={12} /> {AGENTPLUS_URL}</span>
        <span className="flex items-center gap-1.5 rounded-full bg-canvas px-2.5 py-1"><ShieldCheck size={12} className="text-emerald-600" /> Service role only · RLS on, no client policy</span>
      </div>
    </div>

    {error && <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{error}</div>}
    {notice && <div className="flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50/60 p-4 text-xs font-semibold text-teal-800"><CheckCircle2 size={14} className="mt-0.5 shrink-0" />{notice}</div>}

    {/* ---- the key ---- */}
    <MailSenderPanel />
    <div className="panel p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-navy">Connection key</h3>
          <p className="mt-1 text-[11px] leading-5 text-slate-500">
            AgentPlus sends this as <code className="rounded bg-canvas px-1">Authorization: Bearer …</code>. It is stored
            as a SHA-256 hash — <span className="font-semibold text-navy">it is shown once, here, and never again.</span>{' '}
            Losing it means replacing it.
          </p>
        </div>
        <div className="flex items-end gap-2">
          <label className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">
            Label
            <input value={label} onChange={(event) => setLabel(event.target.value)} className="mt-1 block w-48 rounded-md border border-line px-2 py-1.5 text-[11px] font-normal normal-case tracking-normal text-navy outline-none focus:border-gold" />
          </label>
          <button type="button" onClick={() => void createKey()} disabled={busy === 'key'} className="flex items-center gap-1.5 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white disabled:opacity-50">
            {busy === 'key' ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />} Issue key
          </button>
        </div>
      </div>

      {freshKey && <div className="mt-4 rounded-xl border border-gold/50 bg-gold/10 p-4">
        <div className="flex items-center gap-2 text-[11px] font-bold text-navy"><Sparkles size={13} className="text-gold" /> Copy this now. It cannot be shown again.</div>
        <div className="mt-2 flex items-center gap-2">
          <code className="min-w-0 flex-1 overflow-x-auto rounded-md bg-white px-3 py-2 text-[11px] text-navy">{freshKey}</code>
          <button type="button" onClick={() => void copyKey()} className="flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-2 text-[10px] font-bold text-navy hover:border-gold">
            <Copy size={11} /> {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>}

      <div className="mt-4 space-y-2">
        {activeKeys.length === 0 && <p className="text-[11px] text-slate-500">No active key. AgentPlus cannot reach this system until one is issued.</p>}
        {keys.map((key) => <div key={key.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-bold text-navy">
              {key.label}
              {key.revokedAt && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-500">revoked</span>}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">
              <code className="rounded bg-canvas px-1">{key.keyPrefix}…</code> · issued {when(key.createdAt)} · last used {when(key.lastUsedAt)}
            </div>
          </div>
          {!key.revokedAt && <button type="button" onClick={() => void revoke(key.id)} disabled={busy === `revoke-${key.id}`} className="rounded-md border border-rose-200 px-2.5 py-1.5 text-[10px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Revoke</button>}
        </div>)}
      </div>

      <div className="mt-4 rounded-xl border border-line bg-canvas/70 p-4">
        <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">What AgentPlus sends</div>
        <pre className="mt-2 overflow-x-auto text-[10px] leading-4 text-slate-600">{`curl -X POST ${ORIGIN}/api/bridge/diagnostics \\
  -H "Authorization: Bearer bkm_brg_..." \\
  -H "Content-Type: application/json" \\
  -d '{"source":"agentplus","issues":[{"severity":"high","area":"invoices","title":"PDF export failed","count":12}]}\n\ncurl "${ORIGIN}/api/bridge/summary?days=7" \\
  -H "Authorization: Bearer bkm_brg_..."`}</pre>
      </div>
    </div>

    {/* ---- diagnostics ---- */}
    <div className="panel p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-navy">What to tackle first</h3>
          <p className="mt-1 text-[11px] leading-5 text-slate-500">
            {summary?.reports
              ? `${summary.reports} report${summary.reports === 1 ? '' : 's'} in the last ${summary.windowDays} days · last ${when(summary.lastReportAt)}`
              : 'Nothing has been reported yet. AgentPlus pushes issues here once its key is in place.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-600 hover:border-gold">
            <RefreshCw size={11} /> Refresh
          </button>
          {(summary?.reports ?? 0) > 0 && <button type="button" onClick={() => void clearReports()} disabled={busy === 'clear'} className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-600 hover:border-rose-300 hover:text-rose-700 disabled:opacity-50">
            {busy === 'clear' ? <Loader2 size={11} className="animate-spin" /> : <X size={11} />} Clear list
          </button>}
        </div>
      </div>

      {summary && summary.reports > 0 && <div className="mt-3 flex flex-wrap gap-2">
        {(['critical', 'high', 'medium', 'low'] as const).map((level) => <span key={level} className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${severityTone[level]}`}>{summary.counts[level] ?? 0} {level}</span>)}
      </div>}

      <div className="mt-4 space-y-2">
        {(summary?.issues ?? []).length === 0
          ? <p className="text-[11px] text-slate-500">No issues recorded.</p>
          : (summary?.issues ?? []).map((issue) => <div key={`${issue.title}-${issue.area}`} className="rounded-lg border border-line bg-white px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${severityTone[issue.severity] ?? severityTone.medium}`}>{issue.severity}</span>
              <span className="text-[11px] font-bold text-navy">{issue.title}</span>
              <span className="text-[10px] text-slate-400">{issue.area}</span>
              <span className="ml-auto text-[10px] text-slate-500">×{issue.occurrences} · {when(issue.lastSeen)}</span>
            </div>
            {issue.detail && <p className="mt-1 text-[10px] leading-4 text-slate-500">{issue.detail.slice(0, 220)}</p>}
            {/* The partner's claim, not a verified fact. Saying so is the point. */}
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${issue.stale ? 'bg-slate-100 text-slate-500' : issue.stillLive ? 'bg-amber-100 text-amber-900' : 'bg-canvas text-slate-500'}`}>
                {issue.stale ? 'not seen for over a week' : issue.stillLive ? 'reported in the last 48h' : `last seen ${issue.ageDays ?? '?'}d ago`}
              </span>
              <span className="rounded bg-canvas px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-400">reported by the partner · unverified</span>
            </div>
          </div>)}
      </div>
    </div>

    {/* ---- backups ---- */}
    <div className="panel p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-navy">Backups</h3>
          <p className="mt-1 text-[11px] leading-5 text-slate-500">
            Every public table, every function, and a manifest of what could not be captured. Files live in a private
            bucket and leave through a link that expires in five minutes.
          </p>
        </div>
        <button type="button" onClick={() => void takeBackup()} disabled={busy === 'backup'} className="flex items-center gap-1.5 rounded-md bg-navy px-3 py-2 text-[11px] font-bold text-white disabled:opacity-50">
          {busy === 'backup' ? <Loader2 size={12} className="animate-spin" /> : <ArrowDownToLine size={12} />} Take a backup now
        </button>
      </div>

      {lastBackup && <div className={`mt-4 rounded-xl border p-4 ${lastBackup.incomplete.length ? 'border-amber-300 bg-amber-50/70' : 'border-teal-200 bg-teal-50/60'}`}>
        <div className="flex items-center gap-2 text-[11px] font-bold text-navy">
          {lastBackup.incomplete.length ? <TriangleAlert size={13} className="text-amber-700" /> : <CheckCircle2 size={13} className="text-emerald-600" />}
          {lastBackup.tables} tables · {lastBackup.rows.toLocaleString()} rows · {bytes(lastBackup.bytes)}
        </div>
        {lastBackup.incomplete.length > 0 && <ul className="mt-2 space-y-1 text-[10px] leading-4 text-amber-900">
          {lastBackup.incomplete.map((line) => <li key={line}>• {line}</li>)}
        </ul>}
      </div>}

      <div className="mt-4 space-y-2">
        {backups.length === 0
          ? <p className="text-[11px] text-slate-500">No bundles yet.</p>
          : backups.map((backup) => <div key={backup.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-navy">{when(backup.created_at)}</div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {backup.table_count} tables · {Number(backup.row_count).toLocaleString()} rows · {bytes(backup.byte_size)} · <code className="rounded bg-canvas px-1">{String(backup.sha256).slice(0, 12)}…</code>
                {backup.downloaded_at ? ` · last downloaded ${when(backup.downloaded_at)}` : ''}
              </div>
              {(backup.incomplete ?? []).length > 0 && <div className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-amber-800"><TriangleAlert size={10} /> {(backup.incomplete ?? []).length} item(s) incomplete</div>}
            </div>
            <button type="button" onClick={() => void download(backup.id)} disabled={busy === `dl-${backup.id}`} className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-[10px] font-bold text-navy hover:border-gold disabled:opacity-50">
              {busy === `dl-${backup.id}` ? <Loader2 size={11} className="animate-spin" /> : <ArrowDownToLine size={11} />} Download
            </button>
          </div>)}
      </div>

      {latest && <p className="mt-3 text-[10px] leading-4 text-slate-400">
        A bundle holds what a restore needs to rebuild this system — rows and function source. File bytes in storage
        are listed, not included, and the bundle says so in its own manifest rather than claiming completeness.
      </p>}
    </div>
  </div>;
}
