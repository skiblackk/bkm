'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, Search, Paperclip, MessageSquare, Trash2, X, Loader2, AlertCircle,
  Download, Building2, CalendarClock, ChevronDown, Send,
} from 'lucide-react';

/**
 * The task board.
 *
 * One screen for both people in the brief: a manager sees everything they are
 * allowed to see and can assign; an employee sees their own work and can move
 * it. Which of those is true is decided by the server — this file only renders
 * what it is given and does not try to be a second opinion on permissions.
 */

type Attachment = { name: string; path: string; size: number; type: string; uploadedAt: string };
type Task = {
  id: string;
  title: string;
  description: string;
  assignedTo: string;
  createdBy: string;
  clientId: string;
  engagementId: string;
  departmentId: string;
  priority: string;
  status: string;
  dueDate: string;
  startDate: string;
  completionNotes: string;
  updatedAt: string;
  attachments: Attachment[];
  attachmentLinks: { name: string; url: string }[];
};

type Person = { id: string; name: string };
type Comment = { id: string; body: string; author_id: string; created_at: string; author: string };

const STATUSES = ['Not Started', 'In Progress', 'Blocked', 'Submitted', 'Under Review', 'Completed'] as const;
const PRIORITIES = ['Low', 'Medium', 'High', 'Critical'] as const;

const statusTone: Record<string, string> = {
  'Not Started': 'bg-slate-100 text-slate-600 ring-slate-200',
  'In Progress': 'bg-sky-50 text-sky-700 ring-sky-200',
  Blocked: 'bg-rose-50 text-rose-700 ring-rose-200',
  Submitted: 'bg-amber-50 text-amber-700 ring-amber-200',
  'Under Review': 'bg-violet-50 text-violet-700 ring-violet-200',
  Completed: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
};

const priorityTone: Record<string, string> = {
  Low: 'text-slate-400',
  Medium: 'text-slate-600',
  High: 'text-amber-600',
  Critical: 'text-rose-600',
};

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function TaskBoard({
  me, canAssign, canDeleteAny, onChanged,
}: {
  me: { id: string; name: string };
  canAssign: boolean;
  canDeleteAny: boolean;
  onChanged?: () => void;
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [engagements, setEngagements] = useState<{ id: string; clientId: string; name: string; managerId: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus] = useState('all');
  const [assignee, setAssignee] = useState('all');
  const [clientFilter, setClientFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Task | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/tasks', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'Tasks could not be loaded.')); setState('error'); return; }
      setTasks(body.tasks ?? []);
      setPeople(body.people ?? []);
      setDepartments(body.departments ?? []);
      setClients(body.clients ?? []);
      setEngagements(body.engagements ?? []);
      setState('ready');
    } catch {
      setError('Tasks could not be reached.'); setState('error');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const personName = useMemo(() => new Map(people.map((person) => [person.id, person.name])), [people]);
  const departmentName = useMemo(() => new Map(departments.map((item) => [item.id, item.name])), [departments]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tasks.filter((task) => {
      if (status !== 'all' && task.status !== status) return false;
      if (assignee !== 'all' && task.assignedTo !== assignee) return false;
      /* Work is organised by client, so the list can be read that way. A task
       * with no client of its own belongs to its engagement's client. */
      if (clientFilter !== 'all') {
        const owner = task.clientId || engagements.find((engagement) => engagement.id === task.engagementId)?.clientId || '';
        if (clientFilter === 'none' ? owner !== '' : owner !== clientFilter) return false;
      }
      if (!needle) return true;
      return `${task.title} ${task.description}`.toLowerCase().includes(needle);
    });
  }, [tasks, status, assignee, search, clientFilter, engagements]);

  const clientName = useMemo(() => new Map(clients.map((client) => [client.id, client.name])), [clients]);
  const clientsWithWork = clients.filter((client) =>
    tasks.some((task) => (task.clientId || engagements.find((engagement) => engagement.id === task.engagementId)?.clientId) === client.id));

  const counts = useMemo(() => ({
    open: tasks.filter((task) => task.status !== 'Completed').length,
    mine: tasks.filter((task) => task.assignedTo === me.id && task.status !== 'Completed').length,
    overdue: tasks.filter((task) => task.status !== 'Completed' && task.dueDate && task.dueDate !== 'null' && task.dueDate < new Date().toISOString().slice(0, 10)).length,
    done: tasks.filter((task) => task.status === 'Completed').length,
  }), [tasks, me.id]);

  const update = async (task: Task, payload: Record<string, unknown>) => {
    setBusy(task.id);
    setNotice(null);
    try {
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'updateTask', taskId: task.id, ...payload }),
      });
      const body = await response.json();
      if (!response.ok) { setNotice(String(body?.error ?? 'That change was refused.')); return false; }
      await load();
      onChanged?.();
      return true;
    } finally { setBusy(null); }
  };

  const remove = async (task: Task) => {
    setBusy(task.id);
    setNotice(null);
    try {
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteTask', taskId: task.id }),
      });
      const body = await response.json();
      if (!response.ok) { setNotice(String(body?.error ?? 'That task could not be deleted.')); return; }
      setOpen(null);
      await load();
      onChanged?.();
    } finally { setBusy(null); }
  };

  if (state === 'loading') return <div className="flex items-center gap-3 rounded-xl border border-line bg-white p-8 text-sm text-slate-500"><Loader2 className="animate-spin" size={16} /> Loading tasks…</div>;
  if (state === 'error') return <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700"><AlertCircle size={16} className="mt-0.5 shrink-0" />{error}</div>;

  return (
    <div className="space-y-5">
      {notice && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
          <AlertCircle size={14} className="mt-0.5 shrink-0" /><span className="flex-1">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-amber-600"><X size={14} /></button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        {[
          { label: 'Open', value: counts.open, tone: 'text-navy' },
          { label: 'Mine', value: counts.mine, tone: 'text-navy' },
          { label: 'Overdue', value: counts.overdue, tone: counts.overdue ? 'text-rose-600' : 'text-slate-400' },
          { label: 'Completed', value: counts.done, tone: 'text-emerald-600' },
        ].map((card) => (
          <div key={card.label} className="panel px-5 py-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">{card.label}</p>
            <p className={`mt-1 font-display text-2xl ${card.tone}`}>{card.value}</p>
          </div>
        ))}
      </div>

      <div className="panel p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tasks"
              className="w-full rounded-lg border border-line bg-white py-2.5 pl-9 pr-3 text-sm text-navy outline-none placeholder:text-slate-400 focus:border-gold" />
          </div>
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold">
            <option value="all">Any status</option>
            {STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <select value={clientFilter} onChange={(event) => setClientFilter(event.target.value)} aria-label="Filter by client" className="rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold">
            <option value="all">All clients</option>
            {clientsWithWork.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name} ({tasks.filter((task) => (task.clientId || engagements.find((engagement) => engagement.id === task.engagementId)?.clientId) === client.id).length})
              </option>
            ))}
            {tasks.some((task) => !(task.clientId || engagements.find((engagement) => engagement.id === task.engagementId)?.clientId)) && <option value="none">No client</option>}
          </select>
          <select value={assignee} onChange={(event) => setAssignee(event.target.value)} className="rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-navy outline-none focus:border-gold">
            <option value="all">Anyone</option>
            <option value={me.id}>Assigned to me</option>
            {people.filter((person) => person.id !== me.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
          <button onClick={() => setCreating(true)} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-xs font-semibold text-white hover:bg-navy/90">
            <Plus size={14} /> New task
          </button>
        </div>
        <p className="mt-3 text-[11px] text-slate-400">{filtered.length} of {tasks.length} tasks</p>
      </div>

      <div className="panel overflow-hidden">
        <div className="divide-y divide-line">
          {filtered.map((task) => {
            const overdue = task.status !== 'Completed' && task.dueDate && task.dueDate !== 'null' && task.dueDate < new Date().toISOString().slice(0, 10);
            return (
              <button key={task.id} onClick={() => setOpen(task)} className="flex w-full flex-wrap items-center gap-3 px-5 py-4 text-left transition hover:bg-slate-50/70">
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${statusTone[task.status] ?? 'bg-slate-100 text-slate-600 ring-slate-200'}`}>{task.status}</span>
                <span className="min-w-[180px] flex-1">
                  <span className="block text-sm font-medium text-navy">{task.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    {/* The client is the first thing anyone asks about a task,
                        so it sits next to the assignee rather than a click away. */}
                    {(() => {
                      const owner = task.clientId || engagements.find((engagement) => engagement.id === task.engagementId)?.clientId || '';
                      const name = owner ? clientName.get(owner) : '';
                      return name ? <span className="font-medium text-navy/60">{name}</span> : null;
                    })()}
                    <span>{personName.get(task.assignedTo) ?? 'Unassigned'}</span>
                    {task.departmentId && <span className="flex items-center gap-1"><Building2 size={10} />{departmentName.get(task.departmentId)}</span>}
                    {task.attachments?.length > 0 && <span className="flex items-center gap-1"><Paperclip size={10} />{task.attachments.length}</span>}
                  </span>
                </span>
                <span className={`text-[10px] font-bold uppercase tracking-wide ${priorityTone[task.priority] ?? 'text-slate-500'}`}>{task.priority}</span>
                <span className={`flex items-center gap-1 text-[11px] ${overdue ? 'text-rose-600' : 'text-slate-400'}`}>
                  <CalendarClock size={11} />
                  {task.dueDate && task.dueDate !== 'null'
                    ? new Date(`${task.dueDate}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })
                    : 'No deadline'}
                </span>
              </button>
            );
          })}
          {filtered.length === 0 && <div className="px-5 py-10 text-center text-sm text-slate-500">No tasks match those filters.</div>}
        </div>
      </div>

      {creating && (
        <CreateTaskDialog
          people={people}
          clients={clients}
          engagements={engagements}
          departments={departments}
          canAssign={canAssign}
          me={me}
          onClose={() => setCreating(false)}
          onCreated={async () => { setCreating(false); await load(); onChanged?.(); }}
        />
      )}

      {open && (
        <TaskDrawer
          task={open}
          me={me}
          people={people}
          personName={personName}
          busy={busy === open.id}
          canDeleteAny={canDeleteAny}
          onClose={() => setOpen(null)}
          onUpdate={async (payload) => { const ok = await update(open, payload); if (ok) setOpen(null); }}
          onDelete={() => void remove(open)}
          onReload={async () => { await load(); }}
        />
      )}
    </div>
  );
}

function CreateTaskDialog({
  people, clients, engagements, departments, canAssign, me, onClose, onCreated,
}: {
  people: Person[];
  clients: { id: string; name: string }[];
  engagements: { id: string; clientId: string; name: string; managerId: string }[];
  departments: { id: string; name: string }[];
  canAssign: boolean;
  me: { id: string; name: string };
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    title: '', description: '', assignedTo: canAssign ? '' : me.id,
    priority: 'Medium', dueDate: '', startDate: '', departmentId: '',
    clientId: clients[0]?.id ?? '', engagementId: '',
  });

  /* Client first, then everything follows from it.
   *
   * The form used to have no notion of a client at all: a task carried an
   * engagement id it never asked for and was assigned from the whole firm's
   * staff list. Work here is organised by client, so the client is the first
   * question and the next two answers are derived — this client's engagements,
   * and the people actually on them. */
  const clientEngagements = engagements.filter((engagement) => engagement.clientId === form.clientId);
  const teamForClient = (() => {
    const ids = new Set<string>();
    for (const engagement of clientEngagements) {
      if (engagement.managerId) ids.add(engagement.managerId);
      /* Server sends engagement managers; anyone else on the job appears once
       * they are staffed, so the union here is what we can know. */
    }
    return people.filter((person) => ids.has(person.id));
  })();
  const assignable = teamForClient.length ? teamForClient : people;

  const chooseClient = (clientId: string) => {
    const own = engagements.filter((engagement) => engagement.clientId === clientId);
    const only = own.length === 1 ? own[0] : null;
    setForm((current) => ({
      ...current,
      clientId,
      engagementId: only?.id ?? '',
      assignedTo: only?.managerId ?? current.assignedTo,
    }));
  };

  const chooseEngagement = (engagementId: string) => {
    const engagement = engagements.find((item) => item.id === engagementId);
    setForm((current) => ({ ...current, engagementId, assignedTo: engagement?.managerId ?? current.assignedTo }));
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'createTask',
          title: form.title,
          description: form.description || undefined,
          assignedTo: form.assignedTo || undefined,
          clientId: form.clientId || undefined,
          engagementId: form.engagementId || undefined,
          priority: form.priority,
          dueDate: form.dueDate || undefined,
          startDate: form.startDate || undefined,
          departmentId: form.departmentId || undefined,
        }),
      });
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'That task could not be created.')); return; }
      await onCreated();
    } finally { setBusy(false); }
  };

  const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-navy outline-none focus:border-gold';
  const label = 'mb-1 block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-navy/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-white p-6 shadow-deep" onClick={(event) => event.stopPropagation()}>
        <div className="mb-5 flex items-start justify-between">
          <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-gold">New record</p><h2 className="mt-1 font-display text-xl text-navy">Create a task</h2></div>
          <button onClick={onClose} className="text-slate-400 hover:text-navy"><X size={18} /></button>
        </div>
        {error && <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"><AlertCircle size={14} className="mt-0.5 shrink-0" />{error}</div>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className={label}>Title</label><input className={field} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></div>
          <div className="sm:col-span-2"><label className={label}>Description</label><textarea className={`${field} min-h-[80px] resize-y`} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div>
          <div>
            <label className={label}>Client</label>
            <select className={field} value={form.clientId} onChange={(event) => chooseClient(event.target.value)}>
              {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </select>
          </div>
          <div>
            <label className={label}>Engagement</label>
            <select className={field} value={form.engagementId} onChange={(event) => chooseEngagement(event.target.value)} disabled={!clientEngagements.length}>
              <option value="">{clientEngagements.length ? 'Whole client' : 'No engagements yet'}</option>
              {clientEngagements.map((engagement) => <option key={engagement.id} value={engagement.id}>{engagement.name}</option>)}
            </select>
          </div>
          <div className="sm:col-span-2"><label className={label}>Assign to{teamForClient.length ? ` — ${teamForClient.length} on this client` : ''}</label>
            <select className={field} value={form.assignedTo} onChange={(event) => setForm({ ...form, assignedTo: event.target.value })} disabled={!canAssign}>
              <option value="">Unassigned</option>
              {assignable.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
            {!canAssign && <p className="mt-1 text-[10px] text-slate-400">You can assign work to yourself only.</p>}
          </div>
          <div><label className={label}>Priority</label>
            <select className={field} value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}>
              {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
          <div><label className={label}>Start date</label><input className={field} type="date" value={form.startDate} onChange={(event) => setForm({ ...form, startDate: event.target.value })} /></div>
          <div><label className={label}>Due date</label><input className={field} type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} /></div>
          <div className="sm:col-span-2"><label className={label}>Department</label>
            <select className={field} value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value })}>
              <option value="">None</option>
              {departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-xs font-semibold text-slate-600 hover:border-navy">Cancel</button>
          <button onClick={() => void submit()} disabled={busy || form.title.trim().length < 2} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">
            {busy && <Loader2 size={13} className="animate-spin" />} Create task
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskDrawer({
  task, me, people, personName, busy, canDeleteAny, onClose, onUpdate, onDelete, onReload,
}: {
  task: Task;
  me: { id: string; name: string };
  people: Person[];
  personName: Map<string, string>;
  busy: boolean;
  canDeleteAny: boolean;
  onClose: () => void;
  onUpdate: (payload: Record<string, unknown>) => Promise<void>;
  onDelete: () => void;
  onReload: () => Promise<void>;
}) {
  const [status, setStatus] = useState(task.status);
  const [notes, setNotes] = useState(task.completionNotes ?? '');
  const [comments, setComments] = useState<Comment[]>([]);
  const [comment, setComment] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>(task.attachments ?? []);
  const fileInput = useRef<HTMLInputElement>(null);

  const isMine = task.assignedTo === me.id || task.createdBy === me.id;
  const canEdit = canDeleteAny || isMine;

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`/api/tasks/comments?taskId=${encodeURIComponent(task.id)}`, { cache: 'no-store' });
        if (!response.ok) return;
        const body = await response.json();
        setComments(body.comments ?? []);
      } catch { /* a quiet comments panel is better than an error banner */ }
    })();
  }, [task.id]);

  const attach = async (file: File) => {
    setUploading(true); setError(null);
    try {
      const form = new FormData();
      form.append('taskId', task.id);
      form.append('file', file);
      const response = await fetch('/api/tasks/attachments', { method: 'POST', body: form });
      const body = await response.json();
      if (!response.ok) { setError(String(body?.error ?? 'The file could not be attached.')); return; }
      setAttachments(body.attachments ?? []);
      await onReload();
    } finally { setUploading(false); }
  };

  const openAttachment = async (attachment: Attachment) => {
    setError(null);
    const response = await fetch(`/api/tasks/attachments?taskId=${encodeURIComponent(task.id)}&path=${encodeURIComponent(attachment.path)}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) { setError(String(body?.error ?? 'That file is not available.')); return; }
    window.open(String(body.url), '_blank', 'noopener');
  };

  const removeAttachment = async (attachment: Attachment) => {
    setError(null);
    const response = await fetch('/api/tasks/attachments', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: task.id, path: attachment.path }),
    });
    const body = await response.json();
    if (!response.ok) { setError(String(body?.error ?? 'That file could not be removed.')); return; }
    setAttachments(body.attachments ?? []);
    await onReload();
  };

  const send = async () => {
    if (!comment.trim()) return;
    setError(null);
    const response = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'addTaskComment', taskId: task.id, body: comment }),
    });
    const body = await response.json();
    if (!response.ok) { setError(String(body?.error ?? 'That comment was not saved.')); return; }
    setComment('');
    const refreshed = await fetch(`/api/tasks/comments?taskId=${encodeURIComponent(task.id)}`, { cache: 'no-store' });
    if (refreshed.ok) setComments((await refreshed.json()).comments ?? []);
  };

  const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-navy outline-none focus:border-gold';
  const label = 'mb-1 block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400';

  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-navy/40 backdrop-blur-sm" onClick={onClose}>
      <div className="h-full w-full max-w-xl overflow-y-auto bg-white p-6 shadow-deep" onClick={(event) => event.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ring-1 ring-inset ${statusTone[task.status] ?? 'bg-slate-100 text-slate-600'}`}>{task.status}</span>
            <h2 className="mt-2 font-display text-xl text-navy">{task.title}</h2>
            <p className="mt-1 text-[11px] text-slate-400">
              {personName.get(task.createdBy) ? `Raised by ${personName.get(task.createdBy)}` : 'Raised in the workspace'}
              {task.assignedTo ? ` · for ${personName.get(task.assignedTo) ?? 'someone'}` : ' · unassigned'}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-navy"><X size={18} /></button>
        </div>

        {task.description && <p className="mb-4 whitespace-pre-wrap text-sm leading-6 text-slate-600">{task.description}</p>}
        {error && <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"><AlertCircle size={14} className="mt-0.5 shrink-0" />{error}</div>}

        {canEdit && (
          <div className="mb-5 grid grid-cols-1 gap-3 rounded-xl border border-line bg-canvas p-4 sm:grid-cols-2">
            <div>
              <label className={label}>Status</label>
              <select className={field} value={status} onChange={(event) => setStatus(event.target.value)}>
                {STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </div>
            <div>
              <label className={label}>What was done</label>
              <input className={field} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Completion notes" />
            </div>
            <div className="sm:col-span-2 flex flex-wrap gap-2">
              <button
                onClick={() => void onUpdate({ status, completionNotes: notes })}
                disabled={busy}
                className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
              >
                {busy && <Loader2 size={13} className="animate-spin" />} Save changes
              </button>
              <button onClick={onDelete} disabled={busy} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs font-semibold text-slate-600 hover:border-rose-300 hover:text-rose-600">
                <Trash2 size={13} /> Delete
              </button>
            </div>
          </div>
        )}

        <div className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400"><Paperclip size={11} /> Attachments</p>
            {canEdit && (
              <>
                <input ref={fileInput} type="file" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void attach(file); event.target.value = ''; }} />
                <button onClick={() => fileInput.current?.click()} disabled={uploading} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] font-semibold text-navy hover:border-gold disabled:opacity-40">
                  {uploading ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Attach
                </button>
              </>
            )}
          </div>
          <div className="space-y-1.5">
            {attachments.map((attachment) => (
              <div key={attachment.path} className="flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-2">
                <Paperclip size={12} className="text-slate-400" />
                <span className="min-w-0 flex-1 truncate text-[12px] text-navy">{attachment.name}</span>
                <span className="text-[10px] text-slate-400">{humanSize(attachment.size)}</span>
                <button onClick={() => void openAttachment(attachment)} className="rounded p-1 text-slate-400 hover:text-navy" title="Open"><Download size={12} /></button>
                {canEdit && <button onClick={() => void removeAttachment(attachment)} className="rounded p-1 text-slate-400 hover:text-rose-600" title="Remove"><X size={12} /></button>}
              </div>
            ))}
            {attachments.length === 0 && <p className="text-[11px] text-slate-400">No files attached. PDF, Word, Excel, CSV, images and zips up to 10 MB.</p>}
          </div>
        </div>

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400"><MessageSquare size={11} /> Comments</p>
          <div className="space-y-2">
            {comments.map((entry) => (
              <div key={entry.id} className="rounded-lg bg-canvas px-3 py-2">
                <p className="text-[10px] font-semibold text-navy">{entry.author}
                  <span className="ml-2 font-normal text-slate-400">{new Date(entry.created_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                </p>
                <p className="mt-0.5 whitespace-pre-wrap text-[12px] text-slate-600">{entry.body}</p>
              </div>
            ))}
            {comments.length === 0 && <p className="text-[11px] text-slate-400">No comments yet.</p>}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <textarea value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment"
              className="min-h-[40px] flex-1 resize-y rounded-lg border border-line bg-white px-3 py-2 text-sm text-navy outline-none focus:border-gold" />
            <button onClick={() => void send()} disabled={!comment.trim()} className="flex items-center gap-1.5 rounded-lg bg-navy px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">
              <Send size={12} /> Send
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
