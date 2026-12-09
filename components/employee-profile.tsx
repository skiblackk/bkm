'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Mail, Phone, Building2, Briefcase, UserRound, CalendarDays, Hash, AlertCircle, Loader2, CheckCircle2, Clock } from 'lucide-react';
import { useAdminLock } from './admin-lock';

/**
 * One person's page: who they are, who they answer to, and everything they
 * have been given. The task list is their whole history, not just open work,
 * because the question this page answers is "what has this person been doing?"
 */

type Profile = {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  employee_number: string | null;
  job_title: string | null;
  employment_status: string | null;
  photo_url: string | null;
  joined_on: string | null;
  active: boolean;
  is_admin: boolean;
  roles: { name: string } | { name: string }[] | null;
};

type TaskRow = {
  id: string;
  title: string;
  status: string;
  priority: string;
  due_date: string | null;
  start_date: string | null;
  created_at: string;
  completion_notes: string | null;
};

const statusTone: Record<string, string> = {
  'Not Started': 'bg-slate-100 text-slate-600',
  'In Progress': 'bg-sky-100 text-sky-700',
  Blocked: 'bg-rose-100 text-rose-700',
  Submitted: 'bg-amber-100 text-amber-700',
  'Under Review': 'bg-violet-100 text-violet-700',
  Completed: 'bg-emerald-100 text-emerald-700',
};

const priorityTone: Record<string, string> = {
  Low: 'text-slate-400',
  Medium: 'text-slate-600',
  High: 'text-amber-600',
  Critical: 'text-rose-600',
};

function roleName(profile: Profile): string {
  const role = profile.roles;
  if (!role) return '—';
  return Array.isArray(role) ? role[0]?.name ?? '—' : role.name;
}

export default function EmployeeProfile({ userId, onBack }: { userId: string; onBack: () => void }) {
  const { lockNow } = useAdminLock();
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [department, setDepartment] = useState<{ name: string } | null>(null);
  const [manager, setManager] = useState<{ full_name: string } | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [summary, setSummary] = useState({ total: 0, open: 0, completed: 0, overdue: 0 });
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/admin/directory?scope=profile&userId=${encodeURIComponent(userId)}`, { cache: 'no-store' });
      if (response.status === 401) { lockNow(); return; }
      if (response.status === 404) { setState('missing'); return; }
      const body = await response.json();
      if (!response.ok) { setMessage(String(body?.error ?? 'That record could not be loaded.')); setState('error'); return; }
      setProfile(body.profile);
      setDepartment(body.department ? { name: String(body.department.name) } : null);
      setManager(body.manager ? { full_name: String(body.manager.full_name) } : null);
      setTasks(body.tasks ?? []);
      setSummary(body.summary ?? { total: 0, open: 0, completed: 0, overdue: 0 });
      setState('ready');
    } catch {
      setMessage('That record could not be reached.'); setState('error');
    }
  }, [userId, lockNow]);

  useEffect(() => { setState('loading'); void load(); }, [load]);

  if (state === 'loading') {
    return <div className="flex items-center gap-3 rounded-xl border border-line bg-white p-8 text-sm text-slate-500"><Loader2 className="animate-spin" size={16} /> Loading the record…</div>;
  }
  if (state === 'missing') {
    return (
      <div className="rounded-xl border border-line bg-white p-8 text-center">
        <p className="text-sm text-slate-600">That employee record is not available to you.</p>
        <button onClick={onBack} className="mt-3 text-xs font-semibold text-navy underline">Back to the directory</button>
      </div>
    );
  }
  if (state === 'error' || !profile) {
    return <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{message}</div>;
  }

  const facts = [
    { icon: Mail, label: 'Email', value: profile.email },
    { icon: Phone, label: 'Phone', value: profile.phone ?? 'Not recorded' },
    { icon: Hash, label: 'Staff number', value: profile.employee_number ?? 'Not assigned' },
    { icon: Building2, label: 'Department', value: department?.name ?? 'No department' },
    { icon: Briefcase, label: 'Job title', value: profile.job_title ?? roleName(profile) },
    { icon: UserRound, label: 'Reports to', value: manager?.full_name ?? 'Nobody' },
    { icon: CalendarDays, label: 'Started', value: profile.joined_on ? new Date(`${profile.joined_on}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'Not recorded' },
  ];

  return (
    <div className="space-y-5">
      <button onClick={onBack} className="flex items-center gap-2 text-xs font-semibold text-slate-500 hover:text-navy"><ArrowLeft size={14} /> All employees</button>

      <div className="panel p-6">
        <div className="flex flex-wrap items-start gap-5">
          <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-navy text-lg font-bold text-white">
            {profile.photo_url
              ? <img src={profile.photo_url} alt="" className="h-full w-full object-cover" />
              : profile.full_name.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('')}
          </div>
          <div className="min-w-[200px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl text-navy">{profile.full_name}</h1>
              {profile.is_admin && <span className="rounded bg-gold/15 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-navy">Administrator</span>}
              <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${profile.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                {profile.employment_status ?? 'Active'}
              </span>
              {!profile.active && <span className="rounded-full bg-rose-50 px-2.5 py-1 text-[10px] font-semibold text-rose-700">No access</span>}
            </div>
            <p className="mt-1 text-sm text-slate-500">{profile.job_title ?? roleName(profile)}{department ? ` · ${department.name}` : ''}</p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-line pt-5 sm:grid-cols-2 lg:grid-cols-4">
          {facts.map((fact) => {
            const Icon = fact.icon;
            return (
              <div key={fact.label}>
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400"><Icon size={11} />{fact.label}</p>
                <p className="mt-1 truncate text-sm text-navy" title={fact.value}>{fact.value}</p>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        {[
          { label: 'Tasks', value: summary.total, tone: 'text-navy' },
          { label: 'Open', value: summary.open, tone: 'text-navy' },
          { label: 'Completed', value: summary.completed, tone: 'text-emerald-600' },
          { label: 'Overdue', value: summary.overdue, tone: summary.overdue > 0 ? 'text-rose-600' : 'text-slate-400' },
        ].map((card) => (
          <div key={card.label} className="panel px-5 py-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{card.label}</p>
            <p className={`mt-1 font-display text-2xl ${card.tone}`}>{card.value}</p>
          </div>
        ))}
      </div>

      <div className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-gold">Work history</p>
            <h2 className="mt-0.5 font-display text-lg text-navy">Assigned tasks</h2>
          </div>
        </div>
        <div className="divide-y divide-line">
          {tasks.map((task) => {
            const overdue = task.status !== 'Completed' && task.due_date && task.due_date < new Date().toISOString().slice(0, 10);
            return (
              <div key={task.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${statusTone[task.status] ?? 'bg-slate-100 text-slate-600'}`}>{task.status}</span>
                  <span className="min-w-[160px] flex-1 text-sm font-medium text-navy">{task.title}</span>
                  <span className={`text-[10px] font-bold uppercase tracking-wide ${priorityTone[task.priority] ?? 'text-slate-500'}`}>{task.priority}</span>
                  <span className={`flex items-center gap-1 text-[11px] ${overdue ? 'text-rose-600' : 'text-slate-400'}`}>
                    {task.status === 'Completed' ? <CheckCircle2 size={11} /> : <Clock size={11} />}
                    {task.due_date
                      ? new Date(`${task.due_date}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })
                      : 'No deadline'}
                  </span>
                </div>
                {task.completion_notes && (
                  <p className="mt-1.5 border-l-2 border-line pl-3 text-[11px] italic text-slate-500">{task.completion_notes}</p>
                )}
              </div>
            );
          })}
          {tasks.length === 0 && <div className="px-5 py-10 text-center text-sm text-slate-500">No tasks have been assigned to this person yet.</div>}
        </div>
      </div>
    </div>
  );
}
