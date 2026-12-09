'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, Plus, Users, ListChecks, AlertTriangle, CheckCircle2, X, Loader2, AlertCircle, Pencil, Crown } from 'lucide-react';
import { useAdminLock } from './admin-lock';

/**
 * Departments: create, rename, assign a manager, and see what each is carrying.
 *
 * The statistics are computed on the server from the same rows the rest of the
 * console uses, so a department's numbers cannot disagree with the task list.
 */

type DepartmentRow = {
  id: string;
  name: string;
  description: string | null;
  manager_id: string | null;
  manager: string | null;
  is_active: boolean;
  memberCount: number;
  stats: { tasks: number; open: number; completed: number; overdue: number; urgent: number; completionRate: number | null };
};

export default function DepartmentPanel() {
  const { lockNow } = useAdminLock();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [rows, setRows] = useState<DepartmentRow[]>([]);
  const [managers, setManagers] = useState<{ id: string; name: string }[]>([]);
  const [unassigned, setUnassigned] = useState(0);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<DepartmentRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/departments', { cache: 'no-store' });
      if (response.status === 401) { lockNow(); return; }
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'Departments could not be loaded.')); setState('error'); return; }
      setRows(body.departments ?? []);
      setManagers(body.managers ?? []);
      setUnassigned(Number(body.unassigned ?? 0));
      setCanManage(Boolean(body.canManage));
      setState('ready');
    } catch {
      setError('Departments could not be reached.'); setState('error');
    }
  }, [lockNow]);

  useEffect(() => { void load(); }, [load]);

  const totals = useMemo(() => rows.reduce(
    (sum, row) => ({
      people: sum.people + row.memberCount,
      open: sum.open + row.stats.open,
      overdue: sum.overdue + row.stats.overdue,
    }),
    { people: 0, open: 0, overdue: 0 },
  ), [rows]);

  const submit = async (payload: Record<string, unknown>, done: (message: string) => void) => {
    setBusy(true); setNotice(null);
    try {
      const response = await fetch('/api/admin/departments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) { setNotice(String(body?.error ?? 'That change was refused.')); return; }
      done(String(body.message));
      await load();
    } finally { setBusy(false); }
  };

  if (state === 'loading') return <div className="flex items-center gap-3 rounded-xl border border-line bg-white p-8 text-sm text-slate-500"><Loader2 className="animate-spin" size={16} /> Loading departments…</div>;
  if (state === 'error') return <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{error}</div>;

  return (
    <div className="space-y-5">
      {notice && (
        <div className="flex items-start gap-3 rounded-lg border border-line bg-white p-4 text-xs text-slate-600">
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-slate-400 hover:text-navy"><X size={14} /></button>
        </div>
      )}

      <div className="panel flex flex-wrap items-center justify-between gap-3 p-5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-gold">Organisation</p>
          <h2 className="mt-0.5 font-display text-lg text-navy">Departments</h2>
          <p className="mt-1 text-[11px] text-slate-500">
            {rows.length} departments · {totals.people} people placed · {totals.open} open tasks
            {unassigned > 0 && ` · ${unassigned} ${unassigned === 1 ? 'person has' : 'people have'} no department`}
          </p>
        </div>
        {canManage && (
          <button onClick={() => setCreating(true)} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-xs font-semibold text-white hover:bg-navy/90">
            <Plus size={14} /> New department
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((row) => (
          <div key={row.id} className="panel relative p-5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy/5 text-navy"><Building2 size={16} /></span>
                <div>
                  <h3 className="text-sm font-semibold text-navy">{row.name}</h3>
                  <p className="text-[11px] text-slate-400">{row.description ?? 'No description'}</p>
                </div>
              </div>
              {canManage && (
                <button onClick={() => setEditing(row)} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-navy" title="Edit"><Pencil size={13} /></button>
              )}
            </div>

            <div className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-[11px] text-slate-500">
              <Crown size={12} className={row.manager ? 'text-gold' : 'text-slate-300'} />
              {row.manager ?? 'No manager assigned'}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <Stat icon={Users} label="People" value={row.memberCount} />
              <Stat icon={ListChecks} label="Open tasks" value={row.stats.open} />
              <Stat icon={AlertTriangle} label="Overdue" value={row.stats.overdue} tone={row.stats.overdue > 0 ? 'text-rose-600' : undefined} />
              <Stat icon={CheckCircle2} label="Completed" value={row.stats.completed} tone="text-emerald-600" />
            </div>

            <div className="mt-3">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>Completion</span>
                <span>{row.stats.completionRate === null ? 'no tasks yet' : `${row.stats.completionRate}%`}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-gold transition-all" style={{ width: `${row.stats.completionRate ?? 0}%` }} />
              </div>
            </div>
          </div>
        ))}
      </div>

      {creating && (
        <DepartmentDialog
          title="New department"
          managers={managers}
          busy={busy}
          onClose={() => setCreating(false)}
          onSubmit={(payload) => void submit({ action: 'create', ...payload }, (message) => { setCreating(false); setNotice(message); })}
        />
      )}

      {editing && (
        <DepartmentDialog
          title={editing.name}
          initial={{ name: editing.name, description: editing.description ?? '', managerId: editing.manager_id ?? '' }}
          managers={managers}
          busy={busy}
          onClose={() => setEditing(null)}
          onSubmit={(payload) => void submit({ action: 'update', departmentId: editing.id, ...payload }, (message) => { setEditing(null); setNotice(message); })}
        />
      )}
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone }: { icon: typeof Users; label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2.5 py-2">
      <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-slate-400"><Icon size={10} />{label}</p>
      <p className={`mt-0.5 text-sm font-semibold ${tone ?? 'text-navy'}`}>{value}</p>
    </div>
  );
}

function DepartmentDialog({
  title, initial, managers, busy, onClose, onSubmit,
}: {
  title: string;
  initial?: { name: string; description: string; managerId: string };
  managers: { id: string; name: string }[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: { name: string; description: string | null; managerId: string | null }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [managerId, setManagerId] = useState(initial?.managerId ?? '');

  const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-navy outline-none focus:border-gold';
  const label = 'mb-1 block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-navy/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl border border-line bg-white p-6 shadow-deep" onClick={(event) => event.stopPropagation()}>
        <div className="mb-5 flex items-start justify-between">
          <h2 className="font-display text-lg text-navy">{title}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-navy"><X size={18} /></button>
        </div>
        <div className="space-y-4">
          <div><label className={label}>Name</label><input className={field} value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div><label className={label}>Description</label><input className={field} value={description} onChange={(event) => setDescription(event.target.value)} /></div>
          <div>
            <label className={label}>Department manager</label>
            <select className={field} value={managerId} onChange={(event) => setManagerId(event.target.value)}>
              <option value="">Nobody</option>
              {managers.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-slate-600 hover:border-navy">Cancel</button>
          <button
            onClick={() => onSubmit({ name, description: description.trim() || null, managerId: managerId || null })}
            disabled={busy || name.trim().length < 2}
            className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
          >
            {busy && <Loader2 size={13} className="animate-spin" />} Save
          </button>
        </div>
      </div>
    </div>
  );
}
