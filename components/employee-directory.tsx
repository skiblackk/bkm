'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, UserPlus, Mail, Phone, Building2, Briefcase, ChevronRight, UserX, UserCheck, X, AlertCircle, Loader2 } from 'lucide-react';
import { useAdminLock } from './admin-lock';

/**
 * The employee directory.
 *
 * Search, department filter and employment-status filter are applied here
 * rather than round-tripping, because the whole list is already loaded and a
 * per-keystroke request would make the screen feel slower the larger the
 * company gets. The list itself is scoped by the database, not by this file.
 */

type Employee = {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  employee_number: string | null;
  job_title: string | null;
  department_id: string | null;
  employment_status: string | null;
  reports_to: string | null;
  photo_url: string | null;
  active: boolean;
  is_admin: boolean;
  role_id: string | null;
  joined_on: string | null;
  created_at: string;
  roles: { name: string } | { name: string }[] | null;
};

type Department = { id: string; name: string };

const STATUSES = ['Active', 'On Leave', 'Probation', 'Suspended', 'Terminated'] as const;

function roleName(employee: Employee): string {
  const role = employee.roles;
  if (!role) return '—';
  return Array.isArray(role) ? role[0]?.name ?? '—' : role.name;
}

function initials(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('');
}

const statusTone: Record<string, string> = {
  Active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  'On Leave': 'bg-amber-50 text-amber-700 ring-amber-200',
  Probation: 'bg-sky-50 text-sky-700 ring-sky-200',
  Suspended: 'bg-orange-50 text-orange-700 ring-orange-200',
  Terminated: 'bg-rose-50 text-rose-700 ring-rose-200',
};

export default function EmployeeDirectory({ onOpenProfile }: { onOpenProfile: (id: string) => void }) {
  const { lockNow } = useAdminLock();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [roles, setRoles] = useState<{ id: string; name: string }[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('all');
  const [status, setStatus] = useState('all');
  const [showInactive, setShowInactive] = useState(false);

  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/directory', { cache: 'no-store' });
      if (response.status === 401) { lockNow(); return; }
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'The directory could not be loaded.')); setState('error'); return; }
      setEmployees(body.employees ?? []);
      setDepartments(body.departments ?? []);
      setRoles(body.roles ?? []);
      setCanManage(Boolean(body.canManage));
      setState('ready');
    } catch {
      setError('The directory could not be reached.'); setState('error');
    }
  }, [lockNow]);

  useEffect(() => { void load(); }, [load]);

  const departmentName = useMemo(
    () => new Map(departments.map((item) => [item.id, item.name])),
    [departments],
  );

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return employees.filter((employee) => {
      if (!showInactive && !employee.active) return false;
      if (department !== 'all' && employee.department_id !== department) return false;
      if (status !== 'all' && (employee.employment_status ?? 'Active') !== status) return false;
      if (!needle) return true;
      return [employee.full_name, employee.email, employee.employee_number, employee.job_title]
        .some((field) => String(field ?? '').toLowerCase().includes(needle));
    });
  }, [employees, search, department, status, showInactive]);

  const setActive = async (employee: Employee) => {
    setBusy(employee.id);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'setActive', userId: employee.id, active: !employee.active }),
      });
      const body = await response.json();
      if (!response.ok) { setNotice(String(body?.error ?? 'That change was refused.')); return; }
      setNotice(String(body.message));
      await load();
    } finally { setBusy(null); }
  };

  if (state === 'loading') {
    return <div className="flex items-center gap-3 rounded-xl border border-line bg-white p-8 text-sm text-slate-500"><Loader2 className="animate-spin" size={16} /> Loading the directory…</div>;
  }
  if (state === 'error') {
    return <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{error}</div>;
  }

  return (
    <div className="space-y-5">
      {notice && (
        <div className="flex items-start gap-3 rounded-lg border border-line bg-white p-4 text-xs text-slate-600">
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-slate-400 hover:text-navy"><X size={14} /></button>
        </div>
      )}

      <div className="panel p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by name, email, staff number or title"
              className="w-full rounded-lg border border-line bg-white py-2.5 pl-9 pr-3 text-sm text-navy outline-none placeholder:text-slate-400 focus:border-gold"
            />
          </div>
          <select value={department} onChange={(event) => setDepartment(event.target.value)} className="rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold">
            <option value="all">All departments</option>
            {departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold">
            <option value="all">Any status</option>
            {STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-500">
            <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} className="accent-navy" />
            Include deactivated
          </label>
          {canManage && (
            <button onClick={() => setAdding(true)} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-xs font-semibold text-white hover:bg-navy/90">
              <UserPlus size={14} /> Add employee
            </button>
          )}
        </div>
        <p className="mt-3 text-[11px] text-slate-400">
          {filtered.length} of {employees.length} {employees.length === 1 ? 'record' : 'records'}
          {filtered.length !== employees.length ? ' match the filters' : ''}
        </p>
      </div>

      <div className="panel overflow-hidden">
        <div className="divide-y divide-line">
          {filtered.map((employee) => {
            const tone = statusTone[employee.employment_status ?? 'Active'] ?? 'bg-slate-50 text-slate-600 ring-slate-200';
            return (
              <div key={employee.id} className="flex flex-wrap items-center gap-4 px-5 py-4 transition hover:bg-slate-50/70">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-navy text-xs font-bold text-white">
                  {employee.photo_url
                    ? <img src={employee.photo_url} alt="" className="h-full w-full object-cover" />
                    : initials(employee.full_name)}
                </div>
                <div className="min-w-[180px] flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-navy">{employee.full_name}</span>
                    {employee.is_admin && <span className="rounded bg-gold/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-navy">Admin</span>}
                    {!employee.active && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-500">Deactivated</span>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                    <span className="flex items-center gap-1"><Mail size={11} />{employee.email}</span>
                    {employee.phone && <span className="flex items-center gap-1"><Phone size={11} />{employee.phone}</span>}
                    {employee.employee_number && <span className="font-mono text-[10px] text-slate-400">{employee.employee_number}</span>}
                  </div>
                </div>
                <div className="hidden min-w-[130px] text-[11px] text-slate-500 sm:block">
                  <span className="flex items-center gap-1.5"><Building2 size={11} />{departmentName.get(employee.department_id ?? '') ?? 'No department'}</span>
                  <span className="mt-1 flex items-center gap-1.5"><Briefcase size={11} />{employee.job_title ?? roleName(employee)}</span>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${tone}`}>
                  {employee.employment_status ?? 'Active'}
                </span>
                <div className="flex items-center gap-1">
                  {canManage && (
                    <button
                      onClick={() => void setActive(employee)}
                      disabled={busy === employee.id}
                      title={employee.active ? 'Deactivate' : 'Reactivate'}
                      className="rounded-md p-2 text-slate-400 transition hover:bg-slate-100 hover:text-navy disabled:opacity-40"
                    >
                      {busy === employee.id ? <Loader2 size={14} className="animate-spin" /> : employee.active ? <UserX size={14} /> : <UserCheck size={14} />}
                    </button>
                  )}
                  <button onClick={() => onOpenProfile(employee.id)} className="flex items-center gap-1 rounded-md px-2 py-2 text-[11px] font-semibold text-navy hover:bg-slate-100">
                    Profile <ChevronRight size={13} />
                  </button>
                </div>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="px-5 py-10 text-center text-sm text-slate-500">
              No one matches those filters.
            </div>
          )}
        </div>
      </div>

      {adding && (
        <AddEmployeeDialog
          departments={departments}
          roles={roles}
          employees={employees}
          onClose={() => setAdding(false)}
          onDone={(message) => { setAdding(false); setNotice(message); void load(); }}
        />
      )}
    </div>
  );
}

function AddEmployeeDialog({
  departments, roles, employees, onClose, onDone,
}: {
  departments: Department[];
  roles: { id: string; name: string }[];
  employees: Employee[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [form, setForm] = useState({
    fullName: '', email: '', phone: '', employeeNumber: '', jobTitle: '',
    departmentId: '', reportsTo: '', employmentStatus: 'Active', roleId: '', joinedOn: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/admin/directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          fullName: form.fullName,
          email: form.email,
          phone: form.phone.trim() ? form.phone.trim() : null,
          employeeNumber: form.employeeNumber.trim() || null,
          jobTitle: form.jobTitle.trim() || null,
          departmentId: form.departmentId || null,
          reportsTo: form.reportsTo || null,
          employmentStatus: form.employmentStatus,
          roleId: form.roleId || null,
          joinedOn: form.joinedOn || null,
        }),
      });
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'That employee could not be added.')); return; }
      onDone(String(body.message));
    } finally { setBusy(false); }
  };

  const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-navy outline-none focus:border-gold';
  const label = 'mb-1 block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-navy/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-white p-6 shadow-deep" onClick={(event) => event.stopPropagation()}>
        <div className="mb-5 flex items-start justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-gold">New record</p>
            <h2 className="mt-1 font-display text-xl text-navy">Add an employee</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-navy"><X size={18} /></button>
        </div>

        {error && <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"><AlertCircle size={14} className="mt-0.5 shrink-0" />{error}</div>}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className={label}>Full name</label><input className={field} value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></div>
          <div className="sm:col-span-2"><label className={label}>Work email</label><input className={field} type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></div>
          <div><label className={label}>Staff number</label><input className={field} placeholder="BKM-0013" value={form.employeeNumber} onChange={(event) => setForm({ ...form, employeeNumber: event.target.value })} /></div>
          <div><label className={label}>Phone</label><input className={field} placeholder="digits only" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></div>
          <div><label className={label}>Job title</label><input className={field} value={form.jobTitle} onChange={(event) => setForm({ ...form, jobTitle: event.target.value })} /></div>
          <div><label className={label}>Department</label>
            <select className={field} value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value })}>
              <option value="">None</option>
              {departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div><label className={label}>Reporting manager</label>
            <select className={field} value={form.reportsTo} onChange={(event) => setForm({ ...form, reportsTo: event.target.value })}>
              <option value="">Nobody</option>
              {employees.map((person) => <option key={person.id} value={person.id}>{person.full_name}</option>)}
            </select>
          </div>
          <div><label className={label}>Employment status</label>
            <select className={field} value={form.employmentStatus} onChange={(event) => setForm({ ...form, employmentStatus: event.target.value })}>
              {STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
          <div><label className={label}>Role</label>
            <select className={field} value={form.roleId} onChange={(event) => setForm({ ...form, roleId: event.target.value })}>
              <option value="">Default</option>
              {roles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div><label className={label}>Start date</label><input className={field} type="date" value={form.joinedOn} onChange={(event) => setForm({ ...form, joinedOn: event.target.value })} /></div>
        </div>

        <p className="mt-4 text-[11px] text-slate-400">
          The account is created approved and active, with no password. Send them the sign-in link from User management to set one.
        </p>

        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-slate-600 hover:border-navy">Cancel</button>
          <button onClick={() => void submit()} disabled={busy || form.fullName.trim().length < 2 || !form.email.includes('@')} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">
            {busy && <Loader2 size={13} className="animate-spin" />} Add employee
          </button>
        </div>
      </div>
    </div>
  );
}
