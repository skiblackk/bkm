'use client';

import { useCallback, useEffect, useState } from 'react';
import { Crown, Loader2, RefreshCcw, ShieldCheck, ShieldOff, UserPlus } from 'lucide-react';

/**
 * Administrator seats.
 *
 * The owner holds the account that cannot be demoted or switched off — the
 * safety net for the day something in the system breaks. Beside it sit a small,
 * explicit number of invited administrators, each granted and revoked in one
 * place so nobody has to hunt through a user table to answer "who can approve
 * things?".
 *
 * The panel reads the roster from the database rather than from the user list,
 * because the roster is also what the leave-notification routing uses; if the
 * two could disagree, an administrator could exist who never gets told.
 */

type Seat = {
  profileId: string;
  fullName: string;
  email: string;
  roleName: string;
  isAdmin: boolean;
  active: boolean;
  isOwner: boolean;
  grantedAt: string | null;
};

type Roster = { seats: Seat[]; limit: number; used: number; canManage: boolean; isOwner: boolean };

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
}

export default function AdminSeatPanel() {
  const [roster, setRoster] = useState<Roster | null>(null);
  const [candidates, setCandidates] = useState<Array<{ profileId: string; fullName: string; email: string }>>([]);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/admins', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) { setError(payload.error ?? 'The administrator roster could not be loaded.'); return; }
      setRoster(payload.roster);
      setCandidates(payload.candidates ?? []);
    } catch {
      setError('The administrator roster could not be loaded.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const change = async (profileId: string, enable: boolean) => {
    setBusy(profileId); setError(''); setMessage('');
    try {
      const response = await fetch('/api/admin/admins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, enable }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'That change was not made.');
      setMessage(payload.message ?? 'Administrator access updated.');
      setChoice('');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That change was not made.');
    } finally {
      setBusy('');
    }
  };

  const seats = roster?.seats ?? [];
  const invited = seats.filter((seat) => !seat.isOwner);
  const free = Math.max(0, (roster?.limit ?? 3) - invited.length);

  return (
    <section className="panel p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="eyebrow">Governance</div>
          <h2 className="mt-1.5 font-display text-[21px] leading-tight tracking-[-0.01em] text-navy">Administrator seats</h2>
          <p className="mt-1.5 max-w-xl text-xs leading-5 text-slate-500">
            One owner account is permanent — it exists so any failure in BKM can still be fixed. Beside it, up to {roster?.limit ?? 3} invited administrators can approve leave, manage attendance and receive critical alerts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${free ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
            {invited.length}/{roster?.limit ?? 3} invited · {free} free
          </span>
          <button type="button" onClick={() => void load()} className="flex h-8 items-center gap-1.5 border border-line bg-white px-2.5 text-[10.5px] font-medium text-navy shadow-[var(--lift-1)] hover:border-gold">
            <RefreshCcw size={11} /> Refresh
          </button>
        </div>
      </div>

      {error && <p className="mt-4 border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-700">{error}</p>}
      {message && <p className="mt-4 border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-800">{message}</p>}

      <div className="mt-5 divide-y divide-line border border-line bg-white">
        {!roster && <div className="flex items-center gap-2 px-4 py-6 text-[11px] text-slate-400"><Loader2 size={12} className="animate-spin" /> Loading the roster…</div>}
        {seats.map((seat) => (
          <div key={seat.profileId} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span className={`flex h-9 w-9 items-center justify-center rounded-full text-[10px] font-bold ${seat.isOwner ? 'bg-gold/20 text-navy' : 'bg-navy/5 text-navy'}`}>{initials(seat.fullName || seat.email)}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-navy">{seat.fullName || seat.email}</span>
                {seat.isOwner && <span className="flex items-center gap-1 bg-gold/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-navy"><Crown size={9} /> Owner</span>}
                {!seat.active && <span className="bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-slate-500">Inactive</span>}
              </div>
              <div className="mt-0.5 truncate text-[10.5px] text-slate-500">{seat.email} · {seat.roleName || 'Staff'}</div>
            </div>
            {seat.isOwner ? (
              <span className="flex items-center gap-1 text-[10px] font-semibold text-slate-400"><ShieldCheck size={11} className="text-gold" /> Break-glass · cannot be removed</span>
            ) : (
              <button
                type="button"
                disabled={!roster?.canManage || busy === seat.profileId}
                onClick={() => void change(seat.profileId, false)}
                title={roster?.canManage ? 'Remove administrator access' : 'Only the owner can change administrator access'}
                className="flex h-7 items-center gap-1 border border-line bg-white px-2 text-[10px] font-bold text-slate-600 hover:border-red-300 hover:text-red-700 disabled:opacity-40"
              >
                {busy === seat.profileId ? <Loader2 size={10} className="animate-spin" /> : <ShieldOff size={10} />} Remove
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="mt-5 border border-line bg-canvas/60 p-4">
        <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">Invite an administrator</div>
        {roster?.canManage ? (
          free > 0 ? (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <select value={choice} onChange={(event) => setChoice(event.target.value)} className="field flex-1">
                <option value="">Choose a staff member…</option>
                {candidates.map((person) => <option key={person.profileId} value={person.profileId}>{person.fullName} · {person.email}</option>)}
              </select>
              <button
                type="button"
                disabled={!choice || Boolean(busy)}
                onClick={() => void change(choice, true)}
                className="flex items-center justify-center gap-1.5 bg-navy px-4 py-2.5 text-[11px] font-semibold text-white shadow-[var(--lift-1)] transition hover:bg-navy-deep disabled:bg-slate-300 disabled:shadow-none"
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />} Grant administrator access
              </button>
            </div>
          ) : (
            <p className="mt-2 text-[11px] leading-5 text-slate-500">
              All {roster.limit} invited seats are in use. Remove one above before inviting another — the owner seat does not count and is never removed.
            </p>
          )
        ) : (
          <p className="mt-2 text-[11px] leading-5 text-slate-500">
            Only the owner account can grant or remove administrator access. This keeps the number of people who can approve leave, close attendance records or invite staff exactly as the owner intends.
          </p>
        )}
        <p className="mt-3 text-[10px] leading-4 text-slate-400">
          Every grant and removal is written to the audit trail with the actor, the person affected and the reason.
        </p>
      </div>
    </section>
  );
}
