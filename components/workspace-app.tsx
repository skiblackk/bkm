'use client';

import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  BriefcaseBusiness,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ClipboardCheck,
  Clock3,
  FileCheck2,
  FileText,
  Home,
  LayoutList,
  Loader2,
  CheckCircle,
  FileSpreadsheet,
  ListChecks,
  LogOut,
  Menu,
  MessageSquareText,
  Plus,
  Route,
  Search,
  Send,
  ScanLine,
  ShieldCheck,
  UserRound,
  UserPlus,
  UsersRound,
  X,
  UserCog,
  Pencil,
  Archive,
  ArchiveRestore,
  Trash2,
  PauseCircle,
  PlayCircle,
  Sparkles,
  Users,
} from 'lucide-react';
import { ArrivalGate, CheckOutDialog, SessionBlocked, useStaffSession } from './staff-session';
import { IdleLock, IdleWarning, useIdleLock } from './idle-lock';
import DesktopAlertsCard from './desktop-alerts-card';
import { useEffect, useMemo, useState } from 'react';
import { getMetrics } from '@/lib/repository-metrics';
import type { Client, DashboardMetrics, DemoSnapshot, Engagement, QuotationItem, Task, TaskStatus } from '@/lib/types';
import type { PermissionId } from '@/lib/access-control';
import type { AccountingSnapshot } from '@/lib/extended-types';
import ClientDocumentUpload from './client-document-upload';
import ClientBillingPanel from './client-billing-panel';
import DocumentLibrary from './document-library';
import ClientAgent from './client-agent';
import { Bot, Mail } from 'lucide-react';
import QuotationWorkspace from './quotation-workspace';
import MailWorkspace from './mail-workspace';
import AssistantPanel from './assistant-panel';
import WelcomeBack from './welcome-back';
import { AfricaCoverage, AfricaTaxTable, FinancePulse, FinancialStatementsPanel, TrialBalancePanel } from './finance-overview';
import { africaTaxRates } from '@/lib/africa-tax-data';
import { WorkspaceLoading, Skeleton } from './loading-states';
import { businessDate } from '@/lib/business-clock';
import { ENGAGEMENT_STAGES, daysInStage } from '@/lib/engagement-templates';
import NotificationCenter from './notification-center';
import PrivateMessages from './private-messages';
import ExecutiveBrief from './executive-brief';
import BuilderCredit from './builder-credit';
import BroadcastBubble from './broadcast-bubble';
import AttendanceAlertToasts from './attendance-alert-toasts';
import EmployeeSelfService from './employee-self-service';
import TaskBoard from './task-board';
import { ApprovalToasts, PendingSignupsCard } from './approval-flow';
import AiAnswer from './ai-answer';

type View = 'dashboard' | 'selfservice' | 'clients' | 'engagements' | 'tasks' | 'staff' | 'quotations' | 'reports' | 'assistant' | 'messages' | 'documents' | 'agent' | 'mail' | 'compliance' | 'review' | 'leads' | 'roadmap';
type Session = { account: string; name: string; role: string; initials: string; isAdmin: boolean; staffId: string | null; permissions: PermissionId[] } | null;

type DataResponse = { snapshot: DemoSnapshot; metrics: DashboardMetrics; accounting: AccountingSnapshot | null; attendance: { settings: { expectedCheckIn: string; graceMinutes: number }; checkIn: { status: string; checkIn: string | null; checkOut: string | null } | null }; source: string };

type NavItem = { id: View | 'admin'; label: string; icon: typeof Home; permission?: PermissionId; hint?: string };

/**
 * The flat list, kept in one place.
 *
 * Every item still lives here so routing, permission checks and the mobile bar
 * keep working off a single source; only the presentation is grouped, below.
 */
/**
 * The five destinations that live in the phone quick bar.
 *
 * There is room for five and no more at 390px, so they are chosen rather than
 * sliced: Mail was missing entirely from a bar that promised "the dashboard",
 * which meant the phone could not reach the one feature people check on a phone.
 * Engagements — the most table-shaped screen in the product — gives up its place.
 * Everything else stays one tap away behind the menu button.
 */
const PHONE_BAR: Array<View | 'admin'> = ['clients', 'selfservice', 'mail', 'tasks', 'admin'];

/** The word each quick-bar tab shows. Long names ellipsised into "My worksp…"
 *  at 390px, which reads as a rendering fault rather than a destination. */
const PHONE_LABEL: Partial<Record<View | 'admin', string>> = {
  clients: 'Clients',
  selfservice: 'My work',
  mail: 'Mail',
  tasks: 'Tasks',
  admin: 'Admin',
};

const navItems: NavItem[] = [
  { id: 'selfservice', label: 'My workspace', icon: UserCog },
  { id: 'admin', label: 'Admin command center', icon: ShieldCheck },
  { id: 'clients', label: 'Clients', icon: BriefcaseBusiness, permission: 'manage_clients' },
  { id: 'engagements', label: 'Engagements', icon: ClipboardCheck, permission: 'manage_clients' },
  { id: 'tasks', label: 'Tasks', icon: LayoutList, permission: 'manage_tasks' },
  { id: 'staff', label: 'Staff', icon: UsersRound, permission: 'manage_tasks' },
  { id: 'quotations', label: 'Quotations', icon: FileText, permission: 'manage_clients' },
  { id: 'documents', label: 'Documents', icon: FileText, permission: 'manage_documents' },
  { id: 'compliance', label: 'Compliance calendar', icon: CalendarClock, permission: 'view_compliance', hint: 'Filing deadlines and reminders' },
  { id: 'review', label: 'Review queue', icon: FileCheck2, permission: 'manage_documents', hint: 'Documents awaiting a decision' },
  { id: 'leads', label: 'Leads', icon: UserPlus, permission: 'manage_clients', hint: 'Enquiries and consultation pipeline' },
  { id: 'roadmap', label: 'Roadmap', icon: Route, hint: 'The firm’s Phase 2 plan' },
  { id: 'assistant', label: 'Work assistant', icon: MessageSquareText, permission: 'use_assistant', hint: 'Ask about the firm\u2019s work' },
  { id: 'agent', label: 'Register agent', icon: Bot, permission: 'manage_clients', hint: 'Files clients and suppliers' },
  { id: 'mail', label: 'Mail', icon: Mail, permission: 'read_own_mail', hint: 'Assistant, drafts, out-of-office' },
  { id: 'messages', label: 'Team messages', icon: MessageSquareText, permission: 'send_messages' },
];

/**
 * How the sidebar is arranged.
 *
 * Fourteen flat rows is a list, not a navigation. The groups below follow what a
 * person is trying to do, and everything the assistant powers now sits together:
 * Mail, Work assistant and Register agent are the same promise — the firm's
 * records read and written by a model — and scattering them through the list
 * made them look unrelated.
 *
 * Delivery and Clients start open because that is where the work happens; the
 * others remember whether they were open, so the sidebar settles into the shape
 * each person actually uses.
 */
const navGroups: { id: string; label: string; icon: typeof Home; items: Array<View | 'admin'>; defaultOpen?: boolean }[] = [
  // Five groups became four, and each one is now a question somebody asks.
  // "Reports" was a generator for a draft preview nobody could find a use for —
  // it has been removed outright, from the rail and from the router below.
  { id: 'delivery', label: 'Work', icon: LayoutList, items: ['tasks', 'engagements'], defaultOpen: true },
  { id: 'clients', label: 'Clients', icon: BriefcaseBusiness, items: ['clients', 'leads'], defaultOpen: true },
  // Quotations and Documents were stranded in Delivery and Clients. Both are
  // the firm's money and its paperwork, which is one place: Finance.
  { id: 'finance', label: 'Finance', icon: FileCheck2, items: ['quotations', 'documents', 'compliance', 'review'], defaultOpen: true },
  { id: 'ai', label: 'AI workspace', icon: Sparkles, items: ['mail', 'assistant', 'agent'], defaultOpen: true },
  { id: 'people', label: 'People', icon: Users, items: ['staff', 'messages'] },
  { id: 'plan', label: 'Plan', icon: Route, items: ['roadmap'] },
];

const taskStatuses: TaskStatus[] = ['Not Started', 'In Progress', 'Blocked', 'Submitted', 'Under Review', 'Completed'];

/**
 * The sidebar, grouped.
 *
 * Open groups are remembered per browser. That is a small thing, but a nav that
 * forgets which section you were working in every morning is a nav you re-arrange
 * every morning.
 */
function WorkspaceSidebar({
  view,
  navigate,
  canAccess,
  isAdmin,
}: {
  view: View;
  navigate: (item: View | 'admin') => void;
  canAccess: (item: NavItem) => boolean;
  isAdmin: boolean;
}) {
  const OPEN_KEY = 'bkm-nav-open-groups';

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') {
      return Object.fromEntries(navGroups.map((group) => [group.id, group.defaultOpen === true]));
    }
    try {
      const stored = window.localStorage.getItem(OPEN_KEY);
      if (stored) return { ...Object.fromEntries(navGroups.map((group) => [group.id, group.defaultOpen === true])), ...(JSON.parse(stored) as Record<string, boolean>) };
    } catch {
      /* a corrupt value is not worth an error screen; fall back to the defaults */
    }
    return Object.fromEntries(navGroups.map((group) => [group.id, group.defaultOpen === true]));
  });

  const toggle = (id: string) => {
    setOpenGroups((current) => {
      const next = { ...current, [id]: !current[id] };
      try {
        window.localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: the group still opens, it just will not persist */
      }
      return next;
    });
  };

  const byId = (id: View | 'admin') => navItems.find((item) => item.id === id);
  const itemAllowed = (id: View | 'admin') => {
    const item = byId(id);
    if (!item) return false;
    if (id === 'admin') return isAdmin;
    return canAccess(item);
  };

  // My workspace and the admin console are single destinations, not sections.
  // The old Overview/dashboard is intentionally not a navigation destination.

  return (
    <nav className="mt-5 flex-1 overflow-y-auto px-3 pb-4">
      {(['selfservice', 'admin'] as const).filter(itemAllowed).map((id) => {
        const item = byId(id);
        if (!item) return null;
        const Icon = item.icon;
        const active = view === id;
        return (
          <button
            key={id}
            onClick={() => navigate(id)}
            className={`group flex w-full items-center gap-3 border-l-2 px-3 py-2.5 text-left text-xs font-semibold transition ${
              active ? 'border-gold bg-white/10 text-white' : 'border-transparent text-white/55 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Icon size={16} className={active ? 'text-gold' : 'text-white/45'} />
            {item.label}
          </button>
        );
      })}

      {navGroups.map((group) => {
        const allowed = group.items.filter(itemAllowed);
        if (!allowed.length) return null;
        const open = openGroups[group.id] ?? false;
        // A group is "active" when the current page is inside it, which is what
        // keeps the sidebar telling you where you are even when it is collapsed.
        const holdsCurrent = group.items.includes(view as View);
        const GroupIcon = group.icon;

        return (
          <div key={group.id} className="mt-1">
            <button
              type="button"
              onClick={() => toggle(group.id)}
              aria-expanded={open}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-[10px] font-bold uppercase tracking-[0.12em] transition ${
                holdsCurrent ? 'text-gold' : 'text-white/40 hover:text-white/70'
              }`}
            >
              <GroupIcon size={13} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              <ChevronDown size={13} className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
            </button>

            {open && (
              <div className="mb-1 ml-3 border-l border-white/10 pl-2">
                {allowed.map((id) => {
                  const item = byId(id);
                  if (!item) return null;
                  const Icon = item.icon;
                  const active = view === id;
                  return (
                    <button
                      key={id}
                      onClick={() => navigate(id)}
                      className={`group flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-semibold transition ${
                        active ? 'bg-white/10 text-white' : 'text-white/55 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon size={14} className={active ? 'text-gold' : 'text-white/40'} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.label}</span>
                        {/* The hint is what makes "AI workspace" more than a label:
                            it says which of the three does what. Shown only for
                            the group that is actually open. */}
                        {item.hint && <span className="mt-0.5 block truncate text-[9px] font-normal leading-3 text-white/30">{item.hint}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

function viewFromPath(pathname: string): View {
  const value = pathname.split('/')[1] as View;
  return navItems.some((item) => item.id === value) ? value : 'dashboard';
}

function formatMoney(value: number) {
  return new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', maximumFractionDigits: 0 }).format(value);
}

function initialsFromName(name: string) {
  return name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase();
}

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'teal' | 'amber' | 'danger' | 'purple' }) {
  const tones = {
    neutral: 'bg-slate-100 text-slate-600',
    teal: 'bg-teal-50 text-teal-700',
    amber: 'bg-amber-50 text-amber-700',
    danger: 'bg-red-50 text-red-700',
    purple: 'bg-violet-50 text-violet-700',
  };
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${tones[tone]}`}>{children}</span>;
}

function Avatar({ initials, color = '#248f82', size = 'md' }: { initials: string; color?: string; size?: 'sm' | 'md' | 'lg' }) {
  const sizes = { sm: 'h-7 w-7 text-[10px]', md: 'h-8 w-8 text-[11px]', lg: 'h-11 w-11 text-xs' };
  return <span className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${sizes[size]}`} style={{ backgroundColor: color }}>{initials}</span>;
}

function SectionHeader({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: React.ReactNode }) {
  return <div className="mb-4 flex items-end justify-between gap-4"><div>{eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}<h2 className="section-title">{title}</h2></div>{action}</div>;
}

function MetricCard({ label, value, note, icon: Icon, tone = 'teal', onClick }: { label: string; value: number | string; note: string; icon: typeof Home; tone?: 'teal' | 'amber' | 'danger' | 'purple'; onClick?: () => void }) {
  const colors = { teal: 'bg-teal-50 text-teal-700', amber: 'bg-amber-50 text-amber-700', danger: 'bg-red-50 text-red-700', purple: 'bg-violet-50 text-violet-700' };
  return <button onClick={onClick} className="panel panel-3d group w-full p-4 text-left transition hover:-translate-y-0.5 hover:border-teal-200 focus:outline-none focus:ring-2 focus:ring-teal-200"><div className="flex items-start justify-between"><span className={`flex h-9 w-9 items-center justify-center rounded-lg ${colors[tone]}`}><Icon size={17} /></span><ChevronRight size={16} className="text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-teal-600" /></div><div className="mt-4 text-[26px] font-semibold tracking-[-0.04em] tabular">{value}</div><div className="mt-1 text-xs font-semibold text-slate-600">{label}</div><div className="mt-2 text-[11px] text-slate-400">{note}</div></button>;
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="border border-dashed border-line px-6 py-12 text-center"><div className="bkm-placeholder mx-auto flex h-12 w-12 items-center justify-center rounded-2xl p-1.5"><img src="/brand/bkm-logo.png" alt="BKM" className="h-full w-full rounded-lg object-contain" /></div><div className="mt-4 text-sm font-semibold text-slate-600">{title}</div><div className="mt-1 text-xs text-slate-400">{detail}</div></div>;
}

function LoginView({ onCredentialLogin, onSignUp }: { onCredentialLogin: (email: string, password: string) => Promise<string | null>; onSignUp: (fullName: string, email: string, password: string, role: string) => Promise<string | null> }) {
const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [loading, setLoading] = useState(false); const [credentialError, setCredentialError] = useState(''); const [mode, setMode] = useState<'signin' | 'signup'>('signin'); const [fullName, setFullName] = useState(''); const [role, setRole] = useState('Team Member'); const [roleOptions, setRoleOptions] = useState<string[]>(['Team Member']);
  /* Password recovery. The API route to request a reset had existed all along
   * with no way for a person to reach it — a forgotten password meant a phone
   * call to the administrator. */
  const [resetMode, setResetMode] = useState(false); const [resetSent, setResetSent] = useState(false); const [resetBusy, setResetBusy] = useState(false);
  useEffect(() => { fetch('/api/auth/roles').then((response) => response.json()).then((payload) => { const names: string[] = payload.roles ?? []; if (names.length) { setRoleOptions(names); setRole((current) => (names.includes(current) ? current : (names.includes('Team Member') ? 'Team Member' : names[0]))); } }).catch(() => undefined); }, []);
  const submit = async () => { setLoading(true); setCredentialError(''); if (mode === 'signup') { if (!fullName.trim() || !email.trim() || password.length < 8) { setCredentialError('Enter your full name, work email and a password of at least 8 characters.'); setLoading(false); return; } const error = await onSignUp(fullName.trim(), email.trim(), password, role); if (error) setCredentialError(error); setLoading(false); return; } if (email.trim() || password) { if (!email.trim() || !password) { setCredentialError('Enter both your work email and password.'); setLoading(false); return; } const error = await onCredentialLogin(email.trim(), password); if (error) setCredentialError(error); } else setCredentialError('Enter your work email and password.'); setLoading(false); };
  return <main className="flex min-h-screen items-center justify-center bg-canvas px-5 py-10"><div className="grid grid-cols-1 w-full max-w-[980px] overflow-hidden animate-page-in rounded-[18px] border border-line bg-white shadow-deep md:grid-cols-[1.05fr_0.95fr]"><div className="relative overflow-hidden bg-navy p-8 text-white md:p-12"><div className="absolute -right-24 -top-24 h-72 w-72 rounded-full border border-gold/20" /><div className="absolute -bottom-28 -left-28 h-80 w-80 rounded-full border border-gold/10" /><div className="relative flex h-full flex-col"><img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="w-[180px] rounded bg-white p-2" /><div className="mt-auto pt-20"><div className="mb-3 inline-flex items-center gap-2 rounded-full border border-gold/30 bg-gold/10 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-navy">Internal workspace</div><h1 className="max-w-sm text-3xl font-semibold leading-tight tracking-[-0.04em]">A sharper view of the work behind every engagement.</h1><p className="mt-4 max-w-sm text-sm leading-6 text-white/65">Secure internal operations for BenKim Associates — audit, tax, accounting and advisory delivery in one control room.</p></div></div></div><div className="p-8 md:p-12"><div className="eyebrow text-navy/60">Authorised access</div><h2 className="mt-2 text-2xl font-semibold tracking-[-0.04em]">{mode === 'signup' ? 'Create your workspace account' : 'Sign in to the workspace'}</h2><p className="mt-2 text-sm leading-6 text-slate-500">{mode === 'signup' ? 'Choose your work email, password and role in the company. The BKM administrator reviews every new account before access is granted.' : 'Use the work email and password issued through the administrator-controlled account process.'}</p><div className="mt-6 space-y-3">{mode === 'signup' && <input className="field" autoComplete="name" placeholder="Full name" value={fullName} onChange={(event) => setFullName(event.target.value)} />}{mode === 'signup' && <select className="field" value={role} onChange={(event) => setRole(event.target.value)} aria-label="Your role in the company">{roleOptions.map((name) => <option key={name} value={name}>{name}</option>)}</select>}<input className="field" type="email" autoComplete="email" placeholder="Work email" value={email} onChange={(event) => setEmail(event.target.value)} /><input className="field" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder="Password" value={password} onChange={(event) => setPassword(event.target.value)} />{mode === 'signup' && <p className="mt-1.5 text-[11px] text-slate-400">Use at least 8 characters.</p>}</div>{credentialError ? <div className="mt-5 border border-red-200 bg-red-50 px-3 py-3 text-xs leading-5 text-red-800">{credentialError}</div> : null}<button disabled={loading} onClick={() => void submit()} className="mt-7 flex w-full items-center justify-center gap-2 btn-3d rounded-md bg-navy px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#1b255d] disabled:opacity-60">{loading && <Loader2 size={15} className="animate-spin" />} {mode === 'signup' ? 'Create account' : 'Sign in'} <ChevronRight size={16} /></button>{mode === 'signin' && (resetMode ? (
          <div className="mt-5 rounded-lg border border-line bg-slate-50 p-4">
            {resetSent ? (
              <p className="text-xs leading-5 text-slate-600">
                <strong className="text-navy">Check your inbox.</strong> If that address has an account here, a reset link is on its way. It can be used once, and the link expires — if it does, request another.
              </p>
            ) : (
              <>
                <div className="text-xs font-bold text-navy">Reset your password</div>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">Enter your work email and we will send a link to set a new password.</p>
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={async () => {
                    if (!email.trim()) { setCredentialError('Enter your work email first.'); return; }
                    setResetBusy(true); setCredentialError('');
                    try {
                      const response = await fetch('/api/auth/password-reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.trim() }) });
                      if (!response.ok) { const payload = await response.json().catch(() => ({})); throw new Error(payload.error ?? 'Password reset is not currently available.'); }
                      setResetSent(true);
                    } catch (caught) { setCredentialError(caught instanceof Error ? caught.message : 'Password reset is not currently available.'); }
                    finally { setResetBusy(false); }
                  }}
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-md bg-navy px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-60"
                >
                  {resetBusy && <Loader2 size={14} className="animate-spin" />} Send reset link
                </button>
              </>
            )}
            <button type="button" onClick={() => { setResetMode(false); setResetSent(false); }} className="mt-3 block w-full text-center text-[11px] font-semibold text-slate-500 hover:text-navy">Back to sign in</button>
          </div>
        ) : (
          <button type="button" onClick={() => setResetMode(true)} className="mt-3 block w-full text-center text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-navy">Forgot your password?</button>
        ))}
        <button type="button" onClick={() => setMode(mode === 'signup' ? 'signin' : 'signup')} className="mt-4 block w-full text-center text-xs font-semibold text-navy underline-offset-2 hover:underline">{mode === 'signup' ? 'Already have an account? Sign in' : 'New to the workspace? Create an account'}</button><p className="mt-5 text-center text-[11px] leading-5 text-slate-400">Internal access only. Access is logged and limited by server-side permissions.</p><div className="mt-4 flex justify-center"><BuilderCredit /></div></div></div></main>;
}

function CheckInGate({ session, onCheckIn }: { session: NonNullable<Session>; onCheckIn: () => Promise<void> }) { const [busy, setBusy] = useState(false); return <main className="flex min-h-screen items-center justify-center bg-canvas px-5 py-10"><div className="w-full max-w-lg rounded-2xl border border-line bg-white p-8 text-center shadow-deep"><div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gold/15 text-navy"><Clock3 size={25} /></div><div className="eyebrow mt-5">Daily attendance</div><h1 className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-navy">Check in before you start work</h1><p className="mt-3 text-sm leading-6 text-slate-500">Hi {session.name}. Your check-in keeps the team informed and lets the administrator see who is available today.</p><button disabled={busy} onClick={async () => { setBusy(true); await onCheckIn(); setBusy(false); }} className="mt-7 flex w-full items-center justify-center gap-2 btn-3d rounded-lg bg-navy px-4 py-3 text-sm font-bold text-white disabled:opacity-60">{busy && <Loader2 size={15} className="animate-spin" />} Check in for today <ChevronRight size={16} /></button><p className="mt-4 text-[11px] text-slate-400">Expected check-in: 08:00 · grace period: 15 minutes</p></div></main>; }


function MessagesView({ session }: { session: NonNullable<Session> }) { return <PrivateMessages session={session} />; }
function DashboardView({ data, metrics, accounting, onNavigate }: { data: DemoSnapshot; metrics: DashboardMetrics; accounting: AccountingSnapshot | null; onNavigate: (view: View) => void }) {
  const overdue = data.tasks.filter((task) => task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(`${businessDate()}T00:00:00+03:00`).getTime()).slice(0, 5);
  const deadlines = [...data.engagements].filter((engagement) => engagement.status !== 'Completed').sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime()).slice(0, 5);
  const client = (id: string) => data.clients.find((item) => item.id === id);
  const completionRate = Math.round((data.tasks.filter((task) => task.status === 'Completed').length / Math.max(1, data.tasks.length)) * 100);
  return <div className="space-y-6"><ExecutiveBrief data={data} metrics={metrics} accounting={accounting} onNavigate={(view) => onNavigate(view)} /><PendingSignupsCard compact />{accounting && <div className="animate-rise"><FinancePulse accounting={accounting} /></div>}<section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"><MetricCard label="Active client portfolio" value={metrics.activeClients} note="Organizations under care" icon={BriefcaseBusiness} onClick={() => onNavigate('clients')} /><MetricCard label="Delivery in progress" value={metrics.activeEngagements} note="Live engagements" icon={ClipboardCheck} onClick={() => onNavigate('engagements')} tone="purple" /><MetricCard label="Open control points" value={metrics.overdueTasks} note="Tasks past their due date" icon={AlertCircle} onClick={() => onNavigate('tasks')} tone="danger" /><MetricCard label="Completion rate" value={`${completionRate}%`} note={`${metrics.pendingReviews} reviews still open`} icon={FileCheck2} onClick={() => onNavigate('tasks')} tone="amber" /></section><section className="grid grid-cols-1 gap-5 xl:grid-cols-[1.25fr_0.75fr]"><div className="panel overflow-hidden"><div className="flex items-end justify-between border-b border-line px-5 py-5"><div><div className="eyebrow text-navy/60">Management attention</div><h2 className="mt-1 text-lg font-semibold tracking-[-0.02em]">Exceptions requiring action</h2></div><button onClick={() => onNavigate('tasks')} className="text-xs font-bold text-navy hover:text-navy">Open task register <ChevronRight size={13} className="ml-1 inline" /></button></div>{overdue.length ? <div className="divide-y divide-line">{overdue.map((task, index) => <button key={task.id} onClick={() => onNavigate('tasks')} className="group flex w-full items-center gap-4 px-5 py-4 text-left transition hover:bg-gold/5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gold/40 bg-gold/10 text-xs font-bold text-navy">{String(index + 1).padStart(2, '0')}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-navy">{task.title}</span><span className="mt-1 block truncate text-xs text-slate-500">{client(task.clientId)?.name} · due {task.dueDate} · {task.status}</span></span><Badge tone={task.priority === 'Critical' ? 'danger' : 'amber'}>{task.priority}</Badge><ChevronRight size={15} className="text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-gold" /></button>)}</div> : <div className="p-5"><EmptyState title="No exceptions" detail="The current control queue is clear." /></div>}</div><div className="panel bg-navy p-5 text-white"><div className="flex items-start justify-between"><div><div className="eyebrow text-gold/80">Decision support</div><h2 className="mt-1 text-lg font-semibold">Portfolio signal</h2></div></div><div className="mt-6 space-y-4"><div className="border-l-2 border-gold bg-white/5 px-4 py-3"><div className="text-sm font-semibold">{metrics.upcomingDeadlines} deadlines in the next review window.</div><div className="mt-1 text-xs leading-5 text-white/60">Prioritise evidence collection before the next manager review.</div></div><div className="border-l-2 border-white/30 bg-white/5 px-4 py-3"><div className="text-sm font-semibold">{metrics.pendingReviews} items await senior review.</div><div className="mt-1 text-xs leading-5 text-white/60">Keep audit trail quality high by clearing review queues daily.</div></div><button onClick={() => onNavigate('assistant')} className="flex items-center gap-2 pt-1 text-xs font-bold text-navy">Ask BKM Assistant <ChevronRight size={13} /></button></div></div></section>{accounting && <section className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_1fr]"><TrialBalancePanel accounting={accounting} /><FinancialStatementsPanel accounting={accounting} /></section>}<AfricaCoverage countries={africaTaxRates} /><AfricaTaxTable countries={africaTaxRates} /><section className="grid grid-cols-1 gap-5 xl:grid-cols-[0.9fr_1.1fr]"><div className="panel p-5"><div className="flex items-end justify-between"><div><div className="eyebrow">Forward calendar</div><h2 className="mt-1 text-lg font-semibold">Upcoming deadlines</h2></div><button onClick={() => onNavigate('engagements')} className="text-xs font-bold text-navy">View engagements <ChevronRight size={13} className="ml-1 inline" /></button></div><div className="mt-5 space-y-3">{deadlines.map((engagement) => <button key={engagement.id} onClick={() => onNavigate('engagements')} className="flex w-full items-center gap-3 border-b border-line pb-3 text-left last:border-0 last:pb-0"><span className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-sm bg-gold text-navy"><span className="text-[9px] font-bold uppercase">{engagement.deadline.split(' ')[1] ?? ''}</span><span className="text-base font-bold leading-none">{engagement.deadline.split(' ')[0]}</span></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{client(engagement.clientId)?.name}</span><span className="mt-1 block truncate text-xs text-slate-500">{engagement.name}</span></span><span className="text-xs font-bold text-navy">{engagement.progress}%</span></button>)}</div></div><div className="panel p-5"><div className="flex items-end justify-between"><div><div className="eyebrow">People and capacity</div><h2 className="mt-1 text-lg font-semibold">Team workload</h2></div><button onClick={() => onNavigate('staff')} className="text-xs font-bold text-navy">Open staff register <ChevronRight size={13} className="ml-1 inline" /></button></div><div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">{data.staff.slice(0, 4).map((member) => <div key={member.id} className="rounded-lg border border-line p-3"><div className="flex items-center gap-2"><Avatar initials={member.initials} color={member.color} size="sm" /><span className="min-w-0 flex-1 truncate text-xs font-semibold">{member.name}</span><span className={`text-[10px] font-bold ${member.overdueTasks ? 'text-red-600' : 'text-navy'}`}>{member.overdueTasks ? `${member.overdueTasks} overdue` : 'On track'}</span></div><div className="mt-3 flex items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-gold" style={{ width: `${Math.min(100, member.assignedTasks * 12 + 15)}%` }} /></div><span className="text-[10px] font-semibold text-slate-500">{member.assignedTasks}</span></div></div>)}</div></div></section><section className="panel p-5"><div className="flex items-end justify-between"><div><div className="eyebrow">Traceability</div><h2 className="mt-1 text-lg font-semibold">Recent activity</h2></div><span className="flex items-center gap-2 text-[11px] font-semibold text-slate-500"><span className="status-dot bg-emerald-500" /> Live repository feed</span></div><div className="mt-4 grid grid-cols-1 gap-0 divide-y divide-line md:grid-cols-2 md:divide-x md:divide-y-0">{data.activities.slice(0, 6).map((activity, index) => <div key={activity.id} className={`flex gap-3 py-3 md:px-4 ${index < 2 ? 'md:pt-0' : ''}`}><span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-navy/5 text-navy"><Check size={13} /></span><span className="min-w-0"><span className="block text-xs font-semibold leading-5">{activity.description}</span><span className="mt-0.5 block text-[11px] text-slate-400">{activity.actor} · {activity.timestamp}</span></span></div>)}</div></section></div>;
}
function ClientsView({ data, onNavigate, refresh }: { data: DemoSnapshot; onNavigate: (view: View) => void; refresh: (snapshot: DemoSnapshot, metrics?: DashboardMetrics) => void }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('All statuses');
  const [showArchived, setShowArchived] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState({ name: '', industry: '', location: '', contactName: '', contactEmail: '', contactPhone: '', description: '' });

  const archivedCount = data.clients.filter((client) => client.status === 'Archived').length;
  const pool = showArchived ? data.clients : data.clients.filter((client) => client.status !== 'Archived');
  const clients = pool.filter((client) => (status === 'All statuses' || client.status === status) && `${client.name} ${client.industry}`.toLowerCase().includes(query.toLowerCase()));
  const selected = clients.find((client) => client.id === selectedId) ?? clients[0];
  const engagements = data.engagements.filter((item) => selected?.engagementIds.includes(item.id));

  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const emptyForm = { name: '', industry: '', location: '', contactName: '', contactEmail: '', contactPhone: '', description: '' };

  // Duplicate guard. It queries as the name is typed, because the moment to
  // stop a duplicate is before the record is written — after that the history
  // is already split across two clients and someone has to merge them by hand.
  const [duplicates, setDuplicates] = useState<Array<{ id: string; name: string; status: string; contactEmail: string; reason: string; score: number; removedAt?: string }>>([]);
  const [dismissedDuplicates, setDismissedDuplicates] = useState(false);
  const [duplicateTotal, setDuplicateTotal] = useState(0);
  const [duplicateHidden, setDuplicateHidden] = useState(0);
  useEffect(() => {
    const name = form.name.trim();
    if (!adding || dismissedDuplicates || name.length < 3) { setDuplicates([]); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/actions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'checkDuplicateClient', name, contactEmail: form.contactEmail.trim() }),
        });
        const result = await response.json();
        if (!cancelled && response.ok) {
          setDuplicates(result.duplicates ?? []);
          setDuplicateTotal(Number(result.total ?? (result.duplicates ?? []).length));
          setDuplicateHidden(Number(result.hidden ?? 0));
        }
      } catch { /* the check is advisory; a failed lookup must not block a legitimate create */ }
    }, 450);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [form.name, form.contactEmail, adding, dismissedDuplicates]);

  // Cancel must actually discard the draft. Previously it only hid the panel,
  // so reopening it silently restored the previous (possibly stale) values.
  const closeForm = () => { setAdding(false); setError(''); setFieldErrors({}); setForm(emptyForm); };
  const openForm = () => { setAdding(true); setError(''); setFieldErrors({}); setForm(emptyForm); setNotice(''); setDuplicates([]); setDismissedDuplicates(false); };

  const submit = async () => {
    setSaving(true); setError(''); setFieldErrors({}); setNotice('');
    try {
      const response = await fetch('/api/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'createClient', ...form }) });
      const payload = await response.json();
      if (!response.ok) {
        if (payload.fields) setFieldErrors(payload.fields);
        throw new Error(payload.error || 'Unable to add client.');
      }
      const created = payload.snapshot.clients.find((client: Client) => client.name.toLowerCase() === form.name.trim().toLowerCase());
      refresh(payload.snapshot);
      setSelectedId(created?.id ?? payload.snapshot.clients[0]?.id ?? '');
      setForm(emptyForm);
      setAdding(false);
      setNotice(payload.message || 'Client added to the portfolio.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to add client.');
    } finally { setSaving(false); }
  };

  const applyServerResult = (payload: { snapshot?: DemoSnapshot; message?: string; error?: string }, fallbackError: string) => {
    if (payload.snapshot) { refresh(payload.snapshot); setNotice(payload.message ?? ''); setError(''); return true; }
    setError(payload.error ?? fallbackError);
    return false;
  };

  return <div className="space-y-5">
    <PageTitle eyebrow="Portfolio" title="Clients" description="Manage the organisations BKM works with." action={<button onClick={openForm} className="flex items-center gap-2 btn-3d rounded-md bg-teal-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-teal-600"><Plus size={14} /> Add client</button>} />
    {adding && <div className="panel border-teal-200 p-5">
      <div className="flex items-center justify-between"><SectionHeader eyebrow="New record" title="Add client" /><button onClick={closeForm} className="text-xs text-slate-500">Cancel</button></div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div><input id="new-client-name" className="field" placeholder="Organisation name *" value={form.name} onChange={(e) => update('name', e.target.value)} />{fieldErrors.name && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.name}</p>}</div>
        <div><input id="new-client-industry" className="field" placeholder="Industry *" value={form.industry} onChange={(e) => update('industry', e.target.value)} />{fieldErrors.industry && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.industry}</p>}</div>
        <div><input id="new-client-location" className="field" placeholder="Location *" value={form.location} onChange={(e) => update('location', e.target.value)} />{fieldErrors.location && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.location}</p>}</div>
        <div><input id="new-client-contact" className="field" placeholder="Primary contact *" value={form.contactName} onChange={(e) => update('contactName', e.target.value)} />{fieldErrors.contactName && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.contactName}</p>}</div>
        <div><input id="new-client-email" className="field" type="email" placeholder="Contact email *" value={form.contactEmail} onChange={(e) => update('contactEmail', e.target.value)} />{fieldErrors.contactEmail && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.contactEmail}</p>}</div>
        <input className="field" placeholder="Phone number" value={form.contactPhone} onChange={(e) => update('contactPhone', e.target.value)} />
        <textarea className="field md:col-span-2 min-h-[72px]" placeholder="Short description" value={form.description} onChange={(e) => update('description', e.target.value)} />
      </div>
      {duplicates.length > 0 && !dismissedDuplicates && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <div className="flex items-start gap-2">
            <AlertCircle size={15} className="mt-0.5 shrink-0 text-amber-700" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-amber-900">
                {duplicateTotal <= 1 ? 'This client may already be on file' : `This client may already be on file ${duplicateTotal} times`}
              </div>
              <p className="mt-1 text-[11px] leading-5 text-amber-900/80">
                {duplicates.some((duplicate) => duplicate.removedAt)
                  ? 'One or more of these matches was removed from the register. Adding a new record will not bring that history back — the removed record still holds it. Ask for the record to be restored instead.'
                  : 'Adding a second record splits the client’s history, documents and engagements across two files. Open the existing record instead if it is the same organisation.'}
              </p>
              <ul className="mt-2 space-y-1.5">
                {duplicates.map((duplicate) => (
                  <li key={duplicate.id} className="rounded-md border border-amber-200 bg-white px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-navy">{duplicate.name}</span>
                      <Badge tone="neutral">{duplicate.status}</Badge>
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500">{duplicate.reason}{duplicate.contactEmail ? ` · ${duplicate.contactEmail}` : ''}</div>
                  </li>
                ))}
              </ul>
              {duplicateHidden > 0 && (
                <p className="mt-2 text-[11px] leading-5 font-semibold text-amber-900">
                  {duplicateHidden} more match{duplicateHidden === 1 ? '' : 'es'} not listed above. Sort those out first — at this point a new record almost certainly is not what you want.
                </p>
              )}
              <button
                type="button"
                disabled={duplicateHidden > 0}
                onClick={() => setDismissedDuplicates(true)}
                className="mt-3 text-[11px] font-semibold text-amber-900 underline underline-offset-2 disabled:opacity-40 disabled:no-underline"
              >
                These are different organisations — create a new record anyway
              </button>
            </div>
          </div>
        </div>
      )}
      {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      <button disabled={saving} onClick={() => void submit()} className="mt-4 rounded-lg bg-navy px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save client'}</button>
    </div>}
    {notice && !adding && <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"><CheckCircle2 size={14} />{notice}</div>}
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[0.92fr_1.08fr]">
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
          <div className="relative flex-1"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search clients or industries" className="h-9 w-full border border-line bg-slate-50 pl-9 pr-3 text-xs outline-none placeholder:text-slate-400 focus:border-teal-400" /></div>
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="h-9 border border-line bg-white px-3 text-xs text-slate-600 outline-none"><option>All statuses</option><option>Active</option><option>On hold</option>{showArchived && <option>Archived</option>}</select>
        </div>
        {archivedCount > 0 && <div className="border-b border-line bg-slate-50/70 px-4 py-2"><button onClick={() => setShowArchived((current) => !current)} className="flex items-center gap-2 text-[11px] font-semibold text-slate-600 hover:text-navy"><Archive size={12} />{showArchived ? `Hide archived (${archivedCount})` : `Show archived (${archivedCount})`}</button></div>}
        <div className="divide-y divide-line">{clients.map((client) => <button key={client.id} onClick={() => setSelectedId(client.id)} className={`flex w-full items-center gap-3 p-4 text-left transition hover:bg-slate-50 ${selected?.id === client.id ? 'border-l-2 border-teal-500 bg-teal-50/40' : ''}`}>
          <span className={`flex h-9 w-9 items-center justify-center rounded-lg text-xs font-bold ${client.status === 'Archived' ? 'bg-slate-100 text-slate-500' : 'bg-teal-50 text-teal-700'}`}>{client.name.split(' ').map((word) => word[0]).slice(0, 2).join('')}</span>
          <span className="min-w-0 flex-1"><span className={`block truncate text-sm font-semibold ${client.status === 'Archived' ? 'text-slate-500' : ''}`}>{client.name}</span><span className="mt-1 block truncate text-xs text-slate-500">{client.industry} · {client.location}</span>{client.relationship === 'vendor' && <span className="mt-1 inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">Paid by BKM</span>}</span>
          <span className="hidden text-right sm:block"><Badge tone={client.status === 'Active' ? 'teal' : client.status === 'Archived' ? 'neutral' : 'amber'}>{client.status}</Badge><span className="mt-1 block text-[10px] text-slate-400">{client.lastActivity}</span></span>
          <ChevronRight size={15} className="text-slate-300" />
        </button>)}{!clients.length && <EmptyState title={archivedCount && !showArchived ? 'No active clients match' : 'No clients match'} detail={archivedCount && !showArchived ? 'Archived clients are hidden — use "Show archived" to see them.' : 'Try a different name, industry or status.'} />}</div>
      </div>
      {selected ? <ClientDetail client={selected} engagements={engagements} data={data} onNavigate={onNavigate} onResult={applyServerResult} /> : <EmptyState title="Select a client" detail="Choose a record to see its detail." />}
    </div>
  </div>;
}

function ClientDetail({ client, engagements, data, onNavigate, onResult }: { client: Client; engagements: Engagement[]; data: DemoSnapshot; onNavigate: (view: View) => void; onResult: (payload: { snapshot?: DemoSnapshot; message?: string; error?: string }, fallback: string) => boolean }) {
  const manager = data.staff.find((member) => member.id === client.primaryManagerId);
  const documents = data.documents.filter((document) => document.clientId === client.id);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ name: client.name, industry: client.industry, location: client.location, description: client.description, contactName: client.contactName, contactEmail: client.contactEmail, contactPhone: client.contactPhone });

  // Re-seed the edit form whenever a different client is selected.
  useEffect(() => {
    setForm({ name: client.name, industry: client.industry, location: client.location, description: client.description, contactName: client.contactName, contactEmail: client.contactEmail, contactPhone: client.contactPhone });
    setEditing(false); setError(''); setFieldErrors({});
  }, [client.id]);

  const call = async (body: Record<string, unknown>, fallback: string, key: string) => {
    setBusy(key); setError('');
    try {
      const response = await fetch('/api/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const payload = await response.json();
      if (!response.ok) {
        if (payload.fields) setFieldErrors(payload.fields);
        setError(payload.error ?? fallback);
        return false;
      }
      onResult(payload, fallback);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : fallback);
      return false;
    } finally { setBusy(''); }
  };

  const save = async () => {
    const ok = await call({ action: 'updateClient', clientId: client.id, ...form }, 'Unable to update this client.', 'save');
    if (ok) setEditing(false);
  };
  const setStatus = (status: 'Active' | 'On hold' | 'Archived') => void call({ action: 'setClientStatus', clientId: client.id, status }, 'Unable to change the client status.', status);
  /* Deletion is permanent now, so it gets a second step that states what will
   * be destroyed. A one-click irreversible action on a client record is how
   * nine of them disappeared in one afternoon. */
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  /* Set when the server says "this holds money — say so again". Until it is
   * ticked the delete is refused, so the financial records can never go by
   * accident, only by a second, informed decision. */
  const [acknowledgeFinancial, setAcknowledgeFinancial] = useState(false);
  const [needsAck, setNeedsAck] = useState(false);
  const removeClient = async () => {
    setDeleteBusy(true); setDeleteError('');
    try {
      const response = await fetch('/api/actions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'deleteClientPermanently', clientId: client.id, confirmFinancial: acknowledgeFinancial }),
      });
      const payload = await response.json();
      if (response.status === 428) { setNeedsAck(true); throw new Error(payload.error ?? 'This needs confirming.'); }
      if (!response.ok) throw new Error(payload.error ?? 'The client could not be removed.');
      if (payload.snapshot) onResult(payload, 'The client was deleted.');
      else onNavigate('clients');
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : 'The client could not be removed.');
    } finally { setDeleteBusy(false); }
  };

  const archived = client.status === 'Archived';
  return <div className="space-y-5">
    <div className="panel p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {client.logoUrl
            ? <img src={client.logoUrl} alt={`${client.name} logo`} className="h-12 w-12 rounded-xl border border-line bg-white object-contain p-1" />
            : <span className={`flex h-12 w-12 items-center justify-center rounded-xl text-sm font-bold ${archived ? 'bg-slate-100 text-slate-500' : 'bg-teal-50 text-teal-700'}`}>{client.name.split(' ').map((word) => word[0]).slice(0, 2).join('')}</span>}
          <div><div className="eyebrow">Client record</div><h2 className="mt-1 text-xl font-semibold tracking-[-0.03em]">{client.name}</h2><div className="mt-1 text-xs text-slate-500">{client.industry} · {client.location}</div></div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Badge tone={client.status === 'Active' ? 'teal' : archived ? 'neutral' : 'amber'}>{client.status}</Badge>
          {!editing && <button onClick={() => { setEditing(true); setError(''); setFieldErrors({}); }} className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-navy hover:border-teal-300 hover:text-teal-700"><Pencil size={12} /> Edit details</button>}
        </div>
      </div>

      {editing ? <div className="mt-5 border-t border-line pt-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Organisation name</label><input id="edit-client-name" className="field mt-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />{fieldErrors.name && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.name}</p>}</div>
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Industry</label><input id="edit-client-industry" className="field mt-1" value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} />{fieldErrors.industry && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.industry}</p>}</div>
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Location</label><input id="edit-client-location" className="field mt-1" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />{fieldErrors.location && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.location}</p>}</div>
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Primary contact</label><input id="edit-client-contact" className="field mt-1" value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />{fieldErrors.contactName && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.contactName}</p>}</div>
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Contact email</label><input id="edit-client-email" className="field mt-1" type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} />{fieldErrors.contactEmail && <p className="mt-1 text-[11px] font-semibold text-red-600">{fieldErrors.contactEmail}</p>}</div>
          <div><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Phone</label><input className="field mt-1" value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} /></div>
          <div className="md:col-span-2"><label className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Description</label><textarea className="field mt-1 min-h-[72px]" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        </div>
        {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="mt-4 flex items-center gap-2">
          <button disabled={busy === 'save'} onClick={() => void save()} className="rounded-lg bg-navy px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
          <button onClick={() => { setEditing(false); setError(''); setFieldErrors({}); }} className="rounded-lg border border-line px-4 py-2.5 text-xs font-semibold text-slate-600">Cancel</button>
        </div>
      </div> : <>
        <p className="mt-5 text-sm leading-6 text-slate-600">{client.description}</p>
        {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4 sm:grid-cols-4">
          <InfoStat label="Documents" value={client.documentCount} />
          <InfoStat label="Open requests" value={client.outstandingRequests} tone={client.outstandingRequests ? 'amber' : 'default'} />
          <InfoStat label="Engagements" value={engagements.length} />
          <div><div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Manager</div><div className="mt-1 flex items-center gap-2 text-xs font-semibold"><Avatar initials={manager?.initials ?? '—'} color={manager?.color} size="sm" />{manager?.name ?? 'Unassigned'}</div></div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Status</span>
          {!archived && client.status !== 'Active' && <button disabled={!!busy} onClick={() => setStatus('Active')} className="flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:border-emerald-400 disabled:opacity-50"><PlayCircle size={12} />{busy === 'Active' ? 'Reactivating…' : 'Reactivate'}</button>}
          {!archived && client.status !== 'On hold' && <button disabled={!!busy} onClick={() => setStatus('On hold')} className="flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 hover:border-amber-400 disabled:opacity-50"><PauseCircle size={12} />{busy === 'On hold' ? 'Updating…' : 'Put on hold'}</button>}
          <button disabled={!!busy} onClick={() => setStatus(archived ? 'Active' : 'Archived')} className="flex items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-slate-400 disabled:opacity-50">
            {archived ? <><ArchiveRestore size={12} />{busy === 'Active' ? 'Restoring…' : 'Restore from archive'}</> : <><Archive size={12} />{busy === 'Archived' ? 'Archiving…' : 'Archive client'}</>}
          </button>
          <button disabled={!!busy || deleteBusy} onClick={() => setConfirmDelete(true)} className="flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-semibold text-red-700 hover:border-red-400 disabled:opacity-50"><Trash2 size={12} />Delete…</button>
        </div>
        {confirmDelete && (
          <div className="mt-4 rounded-lg border border-red-300 bg-red-50 p-4">
            <div className="text-xs font-bold text-red-900">Delete {client.name} permanently?</div>
            <p className="mt-1.5 text-[11px] leading-5 text-red-900/85">
              This removes the client from the database for good — the row itself, every engagement, task, document,
              quotation, invoice and report filed under it, and its contact details. There is no undo and no restore.
              {client.documentCount + engagements.length > 0 && <> What is about to go: <strong>{engagements.length} engagement(s), {client.documentCount} document(s)</strong>{client.documentCount + engagements.length > 0 ? ' and everything attached to them' : ''}.</>}
            </p>
            {needsAck && (
              <label className="mt-2 flex items-start gap-2 rounded border border-red-300 bg-white px-3 py-2 text-[11px] leading-5 text-red-900">
                <input type="checkbox" checked={acknowledgeFinancial} onChange={(event) => setAcknowledgeFinancial(event.target.checked)} className="mt-0.5" />
                <span>I understand this deletes the client&apos;s quotations and invoices as well — the record that fees were agreed and charged.</span>
              </label>
            )}
            {deleteError && <div className="mt-2 rounded border border-red-300 bg-white px-3 py-2 text-[11px] leading-5 text-red-800">{deleteError}</div>}
            <div className="mt-3 flex items-center gap-2">
              <button disabled={deleteBusy || (needsAck && !acknowledgeFinancial)} onClick={() => void removeClient()} className="rounded-md bg-red-700 px-3 py-2 text-[11px] font-bold text-white disabled:opacity-60">{deleteBusy ? 'Deleting…' : 'Yes, delete permanently'}</button>
              <button disabled={deleteBusy} onClick={() => { setConfirmDelete(false); setDeleteError(''); }} className="rounded-md border border-line bg-white px-3 py-2 text-[11px] font-semibold text-slate-600">Keep the client</button>
            </div>
          </div>
        )}
      </>}
    </div>

    <div className="panel p-5">
      <SectionHeader eyebrow="Current work" title="Engagements" action={<button onClick={() => onNavigate('engagements')} className="text-xs font-semibold text-teal-700">Open module <ChevronRight size={13} className="ml-1 inline" /></button>} />
      {engagements.length ? engagements.map((engagement) => <div key={engagement.id} className="border-t border-line py-4 first:border-t-0 first:pt-0">
        <div className="flex items-start justify-between gap-3"><div><div className="text-sm font-semibold">{engagement.name}</div><div className="mt-1 text-xs text-slate-500">{engagement.type} · deadline {engagement.deadline}</div></div><Badge tone={engagement.status === 'Under Review' ? 'purple' : 'teal'}>{engagement.status}</Badge></div>
        <div className="mt-4 flex items-center gap-3"><div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-teal-500" style={{ width: `${engagement.progress}%` }} /></div><span className="text-xs font-semibold tabular">{engagement.progress}%</span></div>
        <div className="mt-2 text-[11px] text-slate-500">{engagement.taskIds.length} tasks · {engagement.documentCount} documents · {engagement.outstandingDocuments} outstanding requests</div>
      </div>) : <p className="text-xs text-slate-500">No engagements are linked to this client yet.</p>}
    </div>

    <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
      <div className="panel p-5">
        <SectionHeader eyebrow="Contacts" title="Primary contact" />
        <div className="flex items-center gap-3"><Avatar initials={initialsFromName(client.contactName)} color="#6c547f" size="lg" /><div><div className="text-sm font-semibold">{client.contactName}</div><div className="mt-1 text-xs text-slate-500">{client.contactEmail}</div><div className="mt-1 text-xs text-slate-500">{client.contactPhone || '—'}</div></div></div>
        <div className="mt-5 flex flex-wrap gap-2">{client.services.map((service) => <Badge key={service} tone="neutral">{service}</Badge>)}</div>
      </div>
      <div className="panel p-5">
        <SectionHeader eyebrow="Evidence" title="Recent documents" />
        <div className="space-y-3">{documents.map((document) => <div key={document.id} className="flex items-center gap-3"><FileText size={16} className="text-slate-400" /><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{document.name}</span><span className="block text-[11px] text-slate-400">{document.uploadedAt}</span></span><Badge tone={document.status === 'Requested' ? 'amber' : 'teal'}>{document.status}</Badge></div>)}{!documents.length && <p className="text-xs text-slate-500">No documents on file. Upload one below.</p>}</div>
      </div>
    </div>
    <ClientBillingPanel client={client} onSnapshot={(snapshot, message) => onResult({ snapshot: snapshot as DemoSnapshot, message }, '')} />
    <ClientDocumentUpload clientId={client.id} clientName={client.name} />
  </div>;
}

function InfoStat({ label, value, tone = 'default' }: { label: string; value: number | string; tone?: 'default' | 'amber' }) { return <div><div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">{label}</div><div className={`mt-1 text-xl font-semibold tabular ${tone === 'amber' ? 'text-amber-700' : ''}`}>{value}</div></div>; }

function PageTitle({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) { return <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end"><div><div className="eyebrow mb-2">{eyebrow}</div><h1 className="text-[28px] font-semibold tracking-[-0.045em]">{title}</h1><p className="mt-2 text-sm text-slate-500">{description}</p></div>{action}</div>; }

/* ---------------------------------------- engagement stage + checklist (M-B) *
 * The stage pipeline and the evidence checklist for one engagement. The
 * checklist's percent complete is the source of truth (it replaces the manual
 * outstanding-documents counter); the stage stepper shows where the job sits,
 * how long it has been there, and who moved it last.
 */
function EngagementStageChecklist({ engagementId, canManage }: { engagementId: string; canManage: boolean }) {
  type Checklist = {
    items: Array<{ id: string; description: string; required: boolean; received: boolean; linked_document_id: string | null }>;
    total: number; received: number; required: number; requiredReceived: number; percent: number;
    stage: string; stageEnteredAt: string | null; plannedHours: number; restricted: boolean;
    stageHistory: Array<{ stage: string; actor_id: string | null; note: string; created_at: string }>;
  };
  const [data, setData] = useState<Checklist | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const response = await fetch(`/api/engagements/${engagementId}/checklist`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The checklist could not be loaded.');
      setData(payload as Checklist);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The checklist could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [engagementId]);

  const changeStage = async (stage: string) => {
    setBusy(stage);
    try {
      const response = await fetch(`/api/engagements/${engagementId}/stage`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The stage could not be changed.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The stage could not be changed.');
    } finally {
      setBusy(null);
    }
  };

  const markReceived = async (itemId: string) => {
    setBusy(itemId);
    try {
      const response = await fetch(`/api/engagements/${engagementId}/checklist`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The item could not be marked received.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The item could not be marked received.');
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <div className="panel p-5"><div className="text-xs text-slate-500">Reading the stage and checklist…</div></div>;
  if (error && !data) return <div className="panel p-5"><EmptyState title="Could not load" detail={error} /></div>;
  if (!data) return null;

  const stageIndex = ENGAGEMENT_STAGES.indexOf(data.stage as never);

  return (
    <div className="panel p-5">
      <SectionHeader eyebrow="Stage and evidence" title="Progress pipeline" />
      <div className="mt-4 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {ENGAGEMENT_STAGES.map((stage, index) => (
            <div key={stage} className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => canManage && void changeStage(stage)}
                disabled={!canManage || busy === stage}
                className={`rounded-md px-2.5 py-1.5 text-[11px] font-bold capitalize transition ${index === stageIndex ? 'bg-teal-700 text-white' : index < stageIndex ? 'bg-teal-50 text-teal-700' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'} ${canManage ? 'cursor-pointer' : 'cursor-default'}`}
              >
                {stage.replace('_', ' ')}
              </button>
              {index < ENGAGEMENT_STAGES.length - 1 && <span className="text-slate-300">›</span>}
            </div>
          ))}
        </div>
        <div className="text-right text-[11px] text-slate-500">
          {data.stageEnteredAt && `${daysInStage(data.stageEnteredAt)}d in current stage`}
          {data.plannedHours > 0 && <><br />{data.plannedHours}h planned</>}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[1.2fr_1fr]">
        <div>
          <div className="flex items-center justify-between">
            <div className="text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-400">Evidence checklist</div>
            <div className="text-xs font-bold tabular text-navy">{data.percent}% · {data.received}/{data.total} received</div>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gold transition-all" style={{ width: `${data.percent}%` }} />
          </div>
          <div className="mt-3 divide-y divide-line">
            {data.items.length === 0 && <p className="py-3 text-xs text-slate-500">No evidence items yet. The template checklist is created when the engagement is opened.</p>}
            {data.items.map((item) => (
              <div key={item.id} className="flex items-center gap-3 py-3">
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${item.received ? 'border-teal-500 bg-teal-500 text-white' : 'border-line bg-white text-slate-400'}`}>
                  {item.received ? <Check size={12} /> : <span className="text-[10px]">•</span>}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-navy">{item.description}</span>
                  <span className="block text-[11px] text-slate-400">{item.required ? 'Required' : 'Optional'} {item.linked_document_id && '· document linked'}</span>
                </span>
                {canManage && !item.received && (
                  <button onClick={() => void markReceived(item.id)} disabled={busy === item.id} className="rounded-md bg-teal-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-teal-600 disabled:opacity-50">
                    {busy === item.id ? '…' : 'Received'}
                  </button>
                )}
                {item.received && <Badge tone="teal">Received</Badge>}
              </div>
            ))}
          </div>
          {error && <div className="mt-3 rounded-md border border-red-200 bg-red-50/60 p-2 text-[11px] font-semibold text-red-700">{error}</div>}
        </div>

        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-400">Stage history</div>
          {data.stageHistory.length === 0 ? (
            <p className="mt-2 text-xs leading-5 text-slate-500">No stage changes recorded yet.</p>
          ) : (
            <ol className="mt-3 space-y-3">
              {data.stageHistory.map((entry, index) => (
                <li key={index} className="relative border-l-2 border-line pl-4">
                  <span className="absolute -left-[5px] top-1 h-2 w-2 rounded-full bg-gold" />
                  <div className="text-xs font-semibold capitalize text-navy">{entry.stage.replace('_', ' ')}</div>
                  <div className="text-[11px] text-slate-400">{new Date(entry.created_at).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', dateStyle: 'short', timeStyle: 'short' })}</div>
                  {entry.note && <p className="mt-0.5 text-xs leading-5 text-slate-600">{entry.note}</p>}
                </li>
              ))}
            </ol>
          )}
          {data.restricted && <div className="mt-4 rounded-md border border-amber-200 bg-amber-50/60 p-2 text-[11px] font-semibold text-amber-800">Restricted engagement — visible only to assigned members and partners.</div>}
        </div>
      </div>
    </div>
  );
}

function LeadsView({ data }: { data: DemoSnapshot }) {
  type Lead = { id: string; name: string; company: string; email: string; phone: string; source: string; message: string; stage: string; created_at: string };
  const [leads, setLeads] = useState<Lead[]>([]);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; service_type: string }>>([]);
  const [filter, setFilter] = useState('new');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [converting, setConverting] = useState<Lead | null>(null);

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const [leadsRes, templatesRes] = await Promise.all([
        fetch('/api/leads'),
        fetch('/api/engagement-templates'),
      ]);
      const leadsPayload = await leadsRes.json();
      const templatesPayload = await templatesRes.json();
      if (!leadsRes.ok) throw new Error(leadsPayload.error ?? 'Leads could not be loaded.');
      setLeads(leadsPayload.leads ?? []);
      setTemplates(templatesPayload.templates ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Leads could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const moveStage = async (id: string, stage: string) => {
    setBusy(id);
    try {
      const response = await fetch(`/api/leads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The stage could not be changed.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The stage could not be changed.');
    } finally {
      setBusy(null);
    }
  };

  const stageTone = (stage: string): 'neutral' | 'teal' | 'amber' | 'danger' | 'purple' => {
    if (stage === 'won') return 'teal';
    if (stage === 'lost') return 'danger';
    if (stage === 'proposal_sent') return 'purple';
    if (stage === 'call_booked') return 'amber';
    return 'neutral';
  };

  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Consultation pipeline"
        title="Leads"
        description="Website and manual enquiries before they become clients. A new lead triggers a Mail Assistant draft reply for approval; converting a lead opens a client and an engagement together."
        action={<button onClick={() => void load()} className="rounded-md border border-line bg-white px-3 py-2 text-xs font-semibold text-navy hover:border-gold">Refresh</button>}
      />

      <div className="flex items-center gap-2">
        {['new', 'call_booked', 'proposal_sent', 'won', 'lost'].map((stage) => (
          <button key={stage} onClick={() => setFilter(stage)} className={`rounded-md border px-2.5 py-1.5 text-[11px] font-semibold capitalize transition ${filter === stage ? 'border-gold bg-gold/10 text-navy' : 'border-line bg-white text-slate-500 hover:text-navy'}`}>
            {stage.replace('_', ' ')}
          </button>
        ))}
      </div>

      <div className="panel overflow-hidden">
        {loading ? (
          <div className="p-8"><EmptyState title="Loading" detail="Reading the pipeline." /></div>
        ) : error ? (
          <div className="p-8"><EmptyState title="Could not load" detail={error} /><button onClick={() => void load()} className="mt-4 rounded-md bg-navy px-4 py-2 text-xs font-semibold text-white hover:bg-[#1b255d]">Try again</button></div>
        ) : leads.length === 0 ? (
          <div className="p-8"><EmptyState title="No leads here" detail="Website enquiries and manual entries will appear here, staged and ready to work." /></div>
        ) : (
          <div className="divide-y divide-line">
            {leads.map((lead) => (
              <div key={lead.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="block truncate text-sm font-semibold text-navy">{lead.name}{lead.company ? ` · ${lead.company}` : ''}</span>
                    <Badge tone={stageTone(lead.stage)}>{lead.stage.replace('_', ' ')}</Badge>
                  </div>
                  <div className="mt-1 truncate text-xs text-slate-500">{lead.email || lead.phone || 'no contact'} · from {lead.source}</div>
                  {lead.message && <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">{lead.message}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <select className="field w-auto" value={lead.stage} onChange={(event) => void moveStage(lead.id, event.target.value)} disabled={busy === lead.id}>
                    {['new', 'call_booked', 'proposal_sent', 'won', 'lost'].map((stage) => <option key={stage} value={stage}>{stage.replace('_', ' ')}</option>)}
                  </select>
                  {lead.stage !== 'won' && lead.stage !== 'lost' && (
                    <button onClick={() => setConverting(lead)} className="rounded-md bg-teal-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-600">Convert</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {converting && (
        <ConvertLeadDialog
          lead={converting}
          templates={templates}
          staff={data.staff}
          onClose={() => setConverting(null)}
          onConverted={() => { setConverting(null); void load(); }}
        />
      )}
      {error && <div className="rounded-md border border-red-200 bg-red-50/60 p-3 text-xs font-semibold text-red-700">{error}</div>}
    </div>
  );
}

function ConvertLeadDialog({ lead, templates, staff, onClose, onConverted }: {
  lead: { id: string; name: string; company: string };
  templates: Array<{ id: string; name: string; service_type: string }>;
  staff: DemoSnapshot['staff'];
  onClose: () => void;
  onConverted: () => void;
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [engagementName, setEngagementName] = useState(`${lead.company || lead.name} engagement`);
  const [deadline, setDeadline] = useState(businessDate());
  const [managerId, setManagerId] = useState(staff[0]?.id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setSaving(true); setError('');
    try {
      const response = await fetch(`/api/leads/${lead.id}/convert`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId, engagementName, engagementDeadline: deadline, managerId: managerId || null }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The lead could not be converted.');
      onConverted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The lead could not be converted.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/40 p-4" onClick={onClose}>
      <div className="panel w-full max-w-lg p-6" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between">
          <SectionHeader eyebrow="Convert lead" title={`${lead.name} → client + engagement`} />
          <button onClick={onClose} className="text-xs text-slate-500 hover:text-navy">Cancel</button>
        </div>
        <div className="mt-4 space-y-3">
          <Field label="Template">
            <select className="field" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
              {templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.service_type})</option>)}
            </select>
          </Field>
          <Field label="Engagement name">
            <input className="field" value={engagementName} onChange={(event) => setEngagementName(event.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Deadline"><input type="date" className="field" value={deadline} onChange={(event) => setDeadline(event.target.value)} /></Field>
            <Field label="Held by"><select className="field" value={managerId} onChange={(event) => setManagerId(event.target.value)}>{staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
          </div>
          {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        </div>
        <button onClick={() => void submit()} disabled={saving || !templateId || engagementName.trim().length < 3} className="mt-5 w-full rounded-lg bg-teal-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-teal-600 disabled:opacity-50">
          {saving ? 'Converting…' : 'Convert to client and engagement'}
        </button>
      </div>
    </div>
  );
}

function EngagementsView({ data, refresh, onNavigate, canManage }: { data: DemoSnapshot; refresh: (snapshot: DemoSnapshot) => void; onNavigate: (view: View) => void; canManage: boolean }) {
  const [selectedId, setSelectedId] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [handovers, setHandovers] = useState<HandoverNote[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [writingNote, setWritingNote] = useState(false);

  const selected = data.engagements.find((item) => item.id === selectedId) ?? data.engagements[0] ?? null;

  const loadNotes = async (engagementId: string) => {
    setLoadingNotes(true);
    try {
      const response = await fetch(`/api/engagements/handovers?engagementId=${encodeURIComponent(engagementId)}`);
      const result = await response.json();
      if (response.ok) setHandovers(result.handovers ?? []);
    } catch { /* the log is read-only context; failing to load it must not break the register */ }
    setLoadingNotes(false);
  };

  useEffect(() => {
    if (selected?.id) void loadNotes(selected.id);
    else setHandovers([]);
  }, [selected?.id]);

  const latest = handovers[0];

  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Delivery"
        title="Engagements"
        description="Every live job, where it has reached, and who is holding it. The handover note is what the next person reads before they open the file."
        action={<button type="button" onClick={() => setCreating(true)} className="flex items-center gap-2 rounded-md bg-navy px-3.5 py-2.5 text-xs font-semibold text-white transition hover:bg-navy-deep"><Plus size={14} /> New engagement</button>}
      />

      {/* An engagement belongs to a client (client_id is NOT NULL), so with an
          empty register this form can never be submitted. It used to open
          anyway: an empty client dropdown, every field fillable, and a disabled
          button with no explanation. Say what is missing and offer the fix. */}
      {creating && !data.clients.length && (
        <div className="panel border-amber-300 bg-amber-50/60 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <SectionHeader eyebrow="New record" title="An engagement needs a client first" />
              <p className="mt-2 max-w-xl text-xs leading-5 text-amber-900">
                Every engagement belongs to a client record — it is what the client&apos;s file, documents and progress hang from.
                There are no live clients right now, so there is nothing to open an engagement against.
                Add the client in <strong>Clients</strong>, then come back here.
              </p>
            </div>
            <button type="button" onClick={() => setCreating(false)} className="text-xs text-slate-500 hover:text-navy">Close</button>
          </div>
          <button type="button" onClick={() => onNavigate('clients')} className="mt-4 flex items-center gap-2 rounded-md bg-navy px-3.5 py-2.5 text-xs font-semibold text-white transition hover:bg-navy-deep">
            <Plus size={14} /> Go to Clients
          </button>
        </div>
      )}
      {creating && data.clients.length > 0 && (
        <CreateEngagementForm
          data={data}
          refresh={refresh}
          onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); setSelectedId(id); }}
        />
      )}

      {!data.engagements.length ? (
        <EmptyState
          title="No engagements yet"
          detail={data.clients.length
            ? 'An engagement is a job for a client. Open one here — its progress is what the client sees as completion.'
            : 'An engagement is a job for a client, and there are no live clients in the register right now. Add a client first, then open the engagement against it.'}
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[0.85fr_1.15fr]">
          <div className="panel divide-y divide-line overflow-hidden">
            {data.engagements.map((engagement) => {
              const itemClient = data.clients.find((item) => item.id === engagement.clientId);
              const isSelected = selected?.id === engagement.id;
              return (
                <button
                  key={engagement.id}
                  type="button"
                  onClick={() => setSelectedId(engagement.id)}
                  className={`w-full p-4 text-left transition hover:bg-slate-50 ${isSelected ? 'border-l-2 border-gold bg-gold/[0.06]' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-navy">{itemClient?.name ?? 'Client removed'}</div>
                      <div className="mt-1 truncate text-xs text-slate-500">{engagement.name}</div>
                    </div>
                    <Badge tone={engagement.status === 'Under Review' ? 'purple' : engagement.status === 'Completed' ? 'teal' : 'amber'}>{engagement.status}</Badge>
                  </div>
                  <div className="mt-4 flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-gold transition-all" style={{ width: `${engagement.progress}%` }} />
                    </div>
                    <span className="text-[11px] font-semibold tabular text-navy">{engagement.progress}%</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Due {engagement.deadline}</span>
                    <span>{data.tasks.filter((task) => task.engagementId === engagement.id).length} tasks</span>
                  </div>
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="space-y-5">
              <div className="panel p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="eyebrow">Where this job stands</div>
                    <h2 className="mt-1 font-display text-xl tracking-[-0.02em] text-navy">{data.clients.find((item) => item.id === selected.clientId)?.name ?? 'Client'}</h2>
                    <div className="mt-1 text-sm text-slate-500">{selected.name} · {selected.type}</div>
                  </div>
                  <Badge tone={selected.status === 'Completed' ? 'teal' : 'amber'}>{selected.status}</Badge>
                </div>

                {/* Completion is the number the client asks about, so it is stated
                    once, large, with the record it came from underneath it. */}
                <div className="mt-6 border-y border-line py-5">
                  <div className="flex items-end justify-between">
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-400">Completion</div>
                      <div className="mt-1 font-display text-4xl leading-none tabular text-navy">{selected.progress}%</div>
                    </div>
                    <div className="text-right text-[11px] leading-5 text-slate-500">
                      Due {selected.deadline}<br />
                      {selected.outstandingDocuments} documents outstanding
                    </div>
                  </div>
                  <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-gold transition-all" style={{ width: `${selected.progress}%` }} />
                  </div>
                </div>

                <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
                  <InfoStat label="Tasks" value={data.tasks.filter((task) => task.engagementId === selected.id).length} />
                  <InfoStat label="Documents" value={selected.documentCount} />
                  <InfoStat label="Handover notes" value={loadingNotes ? '—' : handovers.length} />
                </div>

                <div className="mt-5">
                  <EngagementStageChecklist engagementId={selected.id} canManage={canManage} />
                </div>

                {latest ? (
                  <div className="mt-5 rounded-lg border border-gold/30 bg-gold/[0.07] p-4">
                    <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-[0.12em] text-navy">
                      <span>Last position recorded</span>
                      <span className="font-medium normal-case tracking-normal text-slate-500">{handoverStamp(latest.createdAt)}</span>
                    </div>
                    <div className="mt-2 text-xs leading-5 text-slate-700">
                      <span className="font-semibold text-navy">{latest.fromName}</span> reached {latest.progress}%.
                      {latest.toName && <> Now with <span className="font-semibold text-navy">{latest.toName}</span>.</>}
                    </div>
                    <p className="mt-2 whitespace-pre-line text-xs leading-5 text-slate-600">{latest.workDone}</p>
                  </div>
                ) : (
                  <div className="mt-5 rounded-lg border border-dashed border-line bg-canvas/50 p-4 text-xs leading-5 text-slate-500">
                    No handover note yet. If someone else picks this file up, write down what has been done first — otherwise they start by re-reading everything you already read.
                  </div>
                )}

                <button type="button" onClick={() => setWritingNote(true)} className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-[11px] font-bold text-white transition hover:bg-navy-deep">
                  <ClipboardCheck size={14} /> Record where this job has reached
                </button>
              </div>

              {writingNote && (
                <HandoverForm
                  engagement={selected}
                  staff={data.staff}
                  onClose={() => setWritingNote(false)}
                  onSaved={(snapshot) => { refresh(snapshot); setWritingNote(false); void loadNotes(selected.id); }}
                />
              )}

              <div className="panel p-5">
                <SectionHeader eyebrow="Handover log" title="What each person left for the next" />
                {loadingNotes ? (
                  <div className="mt-4 text-xs text-slate-500">Reading the log…</div>
                ) : handovers.length ? (
                  <ol className="mt-4 space-y-4">
                    {handovers.map((note, index) => (
                      <li key={note.id} className="relative border-l-2 border-line pl-4 last:border-gold">
                        <span className="absolute -left-[5px] top-1 h-2 w-2 rounded-full bg-gold" />
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="text-xs font-semibold text-navy">
                            {note.fromName}
                            {note.toName && <span className="font-normal text-slate-500"> → handed to {note.toName}</span>}
                          </div>
                          <div className="text-[10px] tabular text-slate-400">
                            {handoverStamp(note.createdAt)} · {note.progress}% · {note.status}
                          </div>
                        </div>
                        <p className="mt-1.5 whitespace-pre-line text-xs leading-5 text-slate-600">{note.workDone}</p>
                        {note.workRemaining && (
                          <p className="mt-1.5 text-xs leading-5 text-slate-600"><span className="font-semibold text-navy">Still open:</span> {note.workRemaining}</p>
                        )}
                        {note.waitingOn && (
                          <p className="mt-1 text-xs leading-5 text-amber-800"><span className="font-semibold">Waiting on:</span> {note.waitingOn}</p>
                        )}
                        {index === 0 && <div className="mt-1 text-[10px] font-bold uppercase tracking-[0.1em] text-gold">Current position</div>}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="mt-3 text-xs leading-5 text-slate-500">Nothing recorded yet. The first note usually takes two minutes and saves the next person an afternoon.</p>
                )}
              </div>

              {data.tasks.filter((task) => task.engagementId === selected.id).length > 0 && (
                <div className="panel p-5">
                  <SectionHeader eyebrow="Work queue" title="Engagement tasks" />
                  <div className="divide-y divide-line">
                    {data.tasks.filter((task) => task.engagementId === selected.id).map((task) => (
                      <div key={task.id} className="flex items-center gap-3 py-3 first:pt-0">
                        <span className={`h-2 w-2 rounded-full ${task.status === 'Completed' ? 'bg-teal-500' : task.status === 'Blocked' ? 'bg-red-500' : 'bg-amber-500'}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold">{task.title}</span>
                          <span className="block text-[11px] text-slate-400">Due {task.dueDate}</span>
                        </span>
                        <Badge tone={task.status === 'Completed' ? 'teal' : task.status === 'Blocked' ? 'danger' : 'neutral'}>{task.status}</Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type HandoverNote = {
  id: string; engagementId: string; fromName: string; toName: string | null;
  workDone: string; workRemaining: string; waitingOn: string;
  progress: number; status: string; createdAt: string;
};

function handoverStamp(value: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function HandoverForm({ engagement, staff, onClose, onSaved }: {
  engagement: DemoSnapshot['engagements'][number];
  staff: DemoSnapshot['staff'];
  onClose: () => void;
  onSaved: (snapshot: DemoSnapshot) => void;
}) {
  const [form, setForm] = useState({
    workDone: '',
    workRemaining: '',
    waitingOn: '',
    progress: String(engagement.progress),
    status: engagement.status,
    toStaffId: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'addEngagementHandover',
          engagementId: engagement.id,
          toStaffId: form.toStaffId || null,
          workDone: form.workDone,
          workRemaining: form.workRemaining,
          waitingOn: form.waitingOn,
          progress: Number(form.progress),
          status: form.status,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The note could not be saved.');
      if (payload.snapshot) onSaved(payload.snapshot);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The note could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panel border-gold/40 p-5">
      <div className="flex items-start justify-between">
        <SectionHeader eyebrow="Handover" title="Record where this job has reached" />
        <button type="button" onClick={onClose} className="text-xs text-slate-500 hover:text-navy">Cancel</button>
      </div>
      <div className="mt-4 space-y-3">
        <Field label="What has been done *">
          <textarea
            className="field min-h-[90px]"
            placeholder="e.g. Fieldwork complete for the cash and receivables sections. Bank confirmations received and agreed to the ledger."
            value={form.workDone}
            onChange={(event) => update('workDone', event.target.value)}
          />
        </Field>
        <Field label="What is still open">
          <textarea
            className="field min-h-[70px]"
            placeholder="e.g. Inventory count still to be attended; three supplier statements outstanding."
            value={form.workRemaining}
            onChange={(event) => update('workRemaining', event.target.value)}
          />
        </Field>
        <Field label="Waiting on (client, third party, or internal)">
          <input
            className="field"
            placeholder="e.g. Client finance officer to send the December bank statement"
            value={form.waitingOn}
            onChange={(event) => update('waitingOn', event.target.value)}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Completion now">
            <div className="flex items-center gap-2">
              <input type="range" min={0} max={100} step={5} value={form.progress} onChange={(event) => update('progress', event.target.value)} className="w-full accent-[#b8912f]" />
              <span className="w-10 text-right text-xs font-semibold tabular text-navy">{form.progress}%</span>
            </div>
          </Field>
          <Field label="Status">
            <select className="field" value={form.status} onChange={(event) => update('status', event.target.value)}>
              {['In progress', 'Under Review', 'Awaiting client', 'On hold', 'Completed'].map((option) => <option key={option}>{option}</option>)}
            </select>
          </Field>
          <Field label="Hand over to (optional)">
            <select className="field" value={form.toStaffId} onChange={(event) => update('toStaffId', event.target.value)}>
              <option value="">Keep with me</option>
              {staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </Field>
        </div>
      </div>
      {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      <button type="button" disabled={saving || form.workDone.trim().length < 3} onClick={() => void submit()} className="mt-4 rounded-lg bg-navy px-4 py-2.5 text-xs font-bold text-white transition hover:bg-navy-deep disabled:opacity-50">
        {saving ? 'Saving…' : form.toStaffId ? 'Record handover' : 'Save position'}
      </button>
    </div>
  );
}

function CreateEngagementForm({ data, refresh, onClose, onCreated }: {
  data: DemoSnapshot;
  refresh: (snapshot: DemoSnapshot) => void;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [form, setForm] = useState({
    clientId: data.clients[0]?.id ?? '',
    templateId: '',
    name: '',
    serviceType: 'Audit',
    periodLabel: '',
    deadline: businessDate(),
    managerId: data.staff[0]?.id ?? '',
  });
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; service_type: string; default_planned_hours: number; default_tasks: string[] }>>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/engagement-templates');
        const payload = await response.json();
        if (!cancelled) setTemplates(payload.templates ?? []);
      } catch {
        /* templates are optional scaffolding; the form still works without them */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const selectedTemplate = templates.find((template) => template.id === form.templateId) ?? null;

  const submit = async () => {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'openEngagementFromTemplate',
          clientId: form.clientId,
          templateId: form.templateId,
          name: form.name,
          periodLabel: form.periodLabel,
          managerId: form.managerId || null,
          deadline: form.deadline,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The engagement could not be opened.');
      if (payload.snapshot) {
        refresh(payload.snapshot);
        const created = (payload.snapshot as DemoSnapshot).engagements.find((item) => item.clientId === form.clientId && item.name === form.name.trim());
        if (created) onCreated(created.id);
        else onClose();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The engagement could not be opened.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panel border-navy/20 p-5">
      <div className="flex items-start justify-between">
        <SectionHeader eyebrow="New record" title="Open an engagement" />
        <button type="button" onClick={onClose} className="text-xs text-slate-500 hover:text-navy">Cancel</button>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Client">
          <select className="field" value={form.clientId} onChange={(event) => update('clientId', event.target.value)}>
            {data.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
        </Field>
        <Field label="Template">
          <select
            className="field"
            value={form.templateId}
            onChange={(event) => {
              const template = templates.find((item) => item.id === event.target.value);
              setForm((current) => ({ ...current, templateId: event.target.value, serviceType: template?.service_type ?? current.serviceType }));
            }}
          >
            <option value="">— Choose a template —</option>
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.service_type})</option>)}
          </select>
        </Field>
        <Field label="Engagement name *">
          <input className="field" placeholder="e.g. Statutory audit 2026" value={form.name} onChange={(event) => update('name', event.target.value)} />
        </Field>
        <Field label="Period">
          <input className="field" placeholder="e.g. Year ended 31 Dec 2026" value={form.periodLabel} onChange={(event) => update('periodLabel', event.target.value)} />
        </Field>
        <Field label="Deadline">
          <input type="date" className="field" value={form.deadline} onChange={(event) => update('deadline', event.target.value)} />
        </Field>
        <Field label="Held by">
          <select className="field" value={form.managerId} onChange={(event) => update('managerId', event.target.value)}>
            {data.staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </Field>
      </div>
      {selectedTemplate && (
        <div className="mt-3 rounded-md border border-line bg-slate-50 px-3 py-2 text-xs text-slate-600">
          {selectedTemplate.name} brings {selectedTemplate.default_tasks.length} default task{selectedTemplate.default_tasks.length === 1 ? '' : 's'} and {selectedTemplate.default_planned_hours} planned hour{selectedTemplate.default_planned_hours === 1 ? '' : 's'}. Tasks, the evidence checklist and the client's deadlines are created together.
        </div>
      )}
      {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      <button type="button" disabled={saving || form.name.trim().length < 3 || !form.clientId || !form.templateId} onClick={() => void submit()} className="mt-4 rounded-lg bg-navy px-4 py-2.5 text-xs font-bold text-white transition hover:bg-navy-deep disabled:opacity-50">
        {saving ? 'Opening…' : 'Open engagement'}
      </button>
    </div>
  );
}

/**
 * Creating a task, client first.
 *
 * The form used to open with two independent dropdowns — every engagement in
 * the firm, and every member of staff — with no relationship between them. The
 * result was that a task for a client could be raised against another client's
 * engagement, and assigned to someone who is not on that job at all, and
 * nothing anywhere said so. Client is therefore chosen first, and everything
 * after it is filtered by that choice:
 *
 *   Client → its engagements, and the people actually working on them
 *          → the engagement's manager is pre-selected, because most tasks on an
 *            engagement belong to whoever is running it
 *
 * The assignee list also marks who is already carrying work, so "John has four
 * open tasks" is visible at the moment of choosing rather than discovered on the
 * staff screen afterwards.
 */
function CreateTaskForm({ data, refresh, onClose }: { data: DemoSnapshot; refresh: (snapshot: DemoSnapshot) => void; onClose: () => void }) {
  const firstClient = data.clients[0]?.id ?? '';
  const [form, setForm] = useState({ title: '', description: '', clientId: firstClient, engagementId: '', assignedTo: '', priority: 'Medium', dueDate: businessDate() });
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  /* Everything the chosen client implies. */
  const clientEngagements = useMemo(
    () => data.engagements.filter((engagement) => engagement.clientId === form.clientId),
    [data.engagements, form.clientId],
  );

  /* The people on this client's work: engagement managers plus their teams. */
  const teamForClient = useMemo(() => {
    const ids = new Set<string>();
    for (const engagement of clientEngagements) {
      if (engagement.managerId) ids.add(engagement.managerId);
      for (const id of engagement.teamIds) ids.add(id);
    }
    return data.staff.filter((member) => ids.has(member.id));
  }, [clientEngagements, data.staff]);

  const chosenEngagement = clientEngagements.find((engagement) => engagement.id === form.engagementId);

  /* The assignee options: the client's team when it has one, otherwise the whole
   * firm — a task raised before anyone is staffed should not be impossible. */
  const assignable = teamForClient.length ? teamForClient : data.staff;

  const openTaskCount = (staffId: string) =>
    data.tasks.filter((task) => task.assignedTo === staffId && task.status !== 'Completed').length;

  const chooseClient = (clientId: string) => {
    const engagements = data.engagements.filter((engagement) => engagement.clientId === clientId);
    /* Default to the client's only engagement, or to none of them — never to
     * another client's, which is what the old form did. */
    const engagement = engagements.length === 1 ? engagements[0] : null;
    setForm((current) => ({
      ...current,
      clientId,
      engagementId: engagement?.id ?? '',
      assignedTo: engagement?.managerId ?? (current.assignedTo && data.staff.some((m) => m.id === current.assignedTo) ? current.assignedTo : ''),
      title: current.title,
    }));
  };

  const chooseEngagement = (engagementId: string) => {
    const engagement = data.engagements.find((item) => item.id === engagementId);
    setForm((current) => ({
      ...current,
      engagementId,
      /* Follow the engagement's manager unless the person has deliberately
       * picked somebody else. */
      assignedTo: engagement?.managerId ?? current.assignedTo,
    }));
  };

  const submit = async () => {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/actions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'createTask', ...form, engagementId: form.engagementId || undefined, assignedTo: form.assignedTo || undefined, clientId: form.clientId || undefined }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Task could not be created.');
      refresh(payload.snapshot); onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Task could not be created.');
    } finally { setSaving(false); }
  };

  return <div className="panel border-teal-200 p-5">
    <div className="flex items-center justify-between"><SectionHeader eyebrow="New record" title="Create task" /><button type="button" onClick={onClose} className="text-xs text-slate-500">Cancel</button></div>
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <input className="field md:col-span-2" placeholder="Task title *" value={form.title} onChange={(event) => update('title', event.target.value)} />
      <textarea className="field md:col-span-2 min-h-[70px]" placeholder="Description" value={form.description} onChange={(event) => update('description', event.target.value)} />

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">Client *</span>
        <select className="field" value={form.clientId} onChange={(event) => chooseClient(event.target.value)}>
          {data.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select>
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">Engagement</span>
        <select className="field" value={form.engagementId} onChange={(event) => chooseEngagement(event.target.value)} disabled={!clientEngagements.length}>
          <option value="">{clientEngagements.length ? 'No engagement' : 'This client has no engagements yet'}</option>
          {clientEngagements.map((engagement) => <option key={engagement.id} value={engagement.id}>{engagement.name} · {engagement.type}</option>)}
        </select>
      </label>

      <label className="block md:col-span-2">
        <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">
          Assign to {teamForClient.length > 0 && <span className="normal-case tracking-normal text-slate-400">— {teamForClient.length} on this client&apos;s work</span>}
        </span>
        <select className="field" value={form.assignedTo} onChange={(event) => update('assignedTo', event.target.value)}>
          <option value="">Unassigned</option>
          {assignable.map((member) => {
            const open = openTaskCount(member.id);
            return <option key={member.id} value={member.id}>
              {member.name} · {member.role}{open ? ` — ${open} open` : ' — free'}
              {chosenEngagement?.managerId === member.id ? ' (engagement manager)' : ''}
            </option>;
          })}
        </select>
        {teamForClient.length > 0 && <p className="mt-1 text-[10px] leading-4 text-slate-400">Only people already on {data.clients.find((client) => client.id === form.clientId)?.name}&apos;s engagements are listed. Leave unassigned to keep it in the client queue.</p>}
      </label>

      <select className="field" value={form.priority} onChange={(event) => update('priority', event.target.value)}><option>Low</option><option>Medium</option><option>High</option><option>Critical</option></select>
      <label className="text-xs font-semibold text-slate-500">Due date<input type="date" className="mt-1 field" value={form.dueDate} onChange={(event) => update('dueDate', event.target.value)} /></label>
    </div>
    {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
    <button type="button" disabled={saving || !form.title.trim() || !form.clientId} onClick={() => void submit()} className="mt-4 rounded-lg bg-navy px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save task'}</button>
  </div>;
}
function TasksView({ data, refresh }: { data: DemoSnapshot; refresh: (snapshot: DemoSnapshot) => void }) {
  const [filter, setFilter] = useState<'All' | 'Overdue' | TaskStatus>('All');
  const [clientFilter, setClientFilter] = useState('All');
  const [updating, setUpdating] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /* Work is organised by client, so the list can be read that way. A task
   * carries a client id directly, and where it has none it inherits the one
   * from its engagement — otherwise tasks generated by an engagement would
   * vanish from every client view. */
  const clientOf = (task: (typeof data.tasks)[number]) =>
    task.clientId || data.engagements.find((engagement) => engagement.id === task.engagementId)?.clientId || '';
  const tasks = data.tasks
    .filter((task) => clientFilter === 'All' || clientOf(task) === clientFilter)
    .filter((task) => filter === 'All' || (filter === 'Overdue' ? task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(`${businessDate()}T00:00:00+03:00`).getTime() : task.status === filter));
  const clientsWithTasks = data.clients.filter((client) => data.tasks.some((task) => clientOf(task) === client.id));
  const clientName = (id: string) => data.clients.find((client) => client.id === id)?.name;
  const update = async (taskId: string, status: TaskStatus) => { setUpdating(taskId); const response = await fetch('/api/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'updateTask', taskId, status }) }); const payload = await response.json(); if (payload.snapshot) refresh(payload.snapshot); setUpdating(null); };
  return <div className="space-y-5"><PageTitle eyebrow="Execution" title="Tasks" description="Assign, prioritize and move work through the engagement workflow." action={<button type="button" onClick={() => setAdding(true)} className="flex items-center gap-2 btn-3d rounded-md bg-teal-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-teal-600"><Plus size={14} /> Create task</button>} />{adding && <CreateTaskForm data={data} refresh={refresh} onClose={() => setAdding(false)} />}<div className="panel overflow-hidden"><div className="flex flex-wrap items-center gap-2 border-b border-line px-4 pb-2 pt-3">
          <select value={clientFilter} onChange={(event) => setClientFilter(event.target.value)} className="rounded-md border border-line bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:border-teal-400" aria-label="Filter tasks by client">
            <option value="All">All clients ({data.tasks.length})</option>
            {clientsWithTasks.map((client) => (
              <option key={client.id} value={client.id}>{client.name} ({data.tasks.filter((task) => clientOf(task) === client.id).length})</option>
            ))}
            {data.tasks.some((task) => !clientOf(task)) && <option value="none">No client ({data.tasks.filter((task) => !clientOf(task)).length})</option>}
          </select>
          {clientFilter !== 'All' && <button type="button" onClick={() => setClientFilter('All')} className="text-[11px] font-semibold text-teal-700">Show all clients</button>}
        </div>
        <div className="flex gap-1 overflow-x-auto border-b border-line px-4 pt-3">{(['All', 'Overdue', ...taskStatuses] as const).map((item) => <button key={item} onClick={() => setFilter(item)} className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-semibold ${filter === item ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500 hover:text-ink'}`}>{item}{item === 'Overdue' && <span className="ml-1.5 rounded-full bg-red-50 px-1.5 py-0.5 text-[10px] text-red-700">{data.tasks.filter((task) => task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(`${businessDate()}T00:00:00+03:00`).getTime()).length}</span>}</button>)}</div><div className="space-y-3 p-3 md:hidden">{tasks.map((task) => { const assignee = data.staff.find((member) => member.id === task.assignedTo); const overdue = task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(`${businessDate()}T00:00:00+03:00`).getTime(); return <article key={task.id} className="rounded-xl border border-line bg-white p-3 shadow-sm"><div className="flex items-start gap-3"><div className="min-w-0 flex-1"><h3 className="break-words text-sm font-semibold leading-5 text-ink">{task.title}</h3><p className="mt-1 break-words text-[11px] leading-4 text-slate-500">{task.description}</p></div><Badge tone={task.priority === 'Critical' ? 'danger' : task.priority === 'High' ? 'amber' : 'neutral'}>{task.priority}</Badge></div><div className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3 text-[11px]"><div><div className="text-slate-400">Assignee</div><div className="mt-1 flex min-w-0 items-center gap-1.5 font-semibold text-slate-700"><Avatar initials={assignee?.initials ?? '—'} color={assignee?.color} size="sm" /><span className="min-w-0 break-words">{assignee?.name ?? 'Unassigned'}</span></div></div><div><div className="text-slate-400">Due</div><div className={`mt-1 font-semibold ${overdue ? 'text-red-700' : 'text-slate-700'}`}>{task.dueDate}</div></div></div><label className="mt-3 block text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">Status<select disabled={updating === task.id} value={task.status} onChange={(event) => update(task.id, event.target.value as TaskStatus)} className="mt-1 w-full rounded-lg border border-line bg-white px-2 py-2 text-xs font-semibold normal-case tracking-normal text-slate-700 outline-none focus:border-teal-400">{taskStatuses.map((status) => <option key={status}>{status}</option>)}</select></label></article>; })}</div>{!tasks.length && <div className="p-4"><EmptyState title="No tasks here" detail={filter === 'All' ? 'Nothing is assigned yet. Create the first task, or let an engagement generate them.' : `Nothing matches "${filter}". Switch back to All to see everything.`} /></div>}
            <div className="hidden overflow-x-auto md:block"><table className="task-table w-full min-w-[980px] text-left"><thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400"><tr><th className="w-[29%] whitespace-nowrap px-5 py-3">Task</th><th className="task-mobile-hide w-[16%] whitespace-nowrap px-3 py-3">Client</th><th className="task-assignee w-[18%] whitespace-nowrap px-3 py-3">Assignee</th><th className="task-mobile-hide w-[11%] whitespace-nowrap px-3 py-3">Due</th><th className="w-[11%] whitespace-nowrap px-3 py-3">Priority</th><th className="task-status w-[15%] whitespace-nowrap px-3 py-3">Status</th><th className="task-mobile-hide px-5 py-3" /></tr></thead><tbody className="divide-y divide-line">{tasks.map((task) => { const assignee = data.staff.find((member) => member.id === task.assignedTo); return <tr key={task.id} className="group hover:bg-slate-50"><td className="px-5 py-4"><div className="task-title max-w-[280px] text-xs font-semibold leading-5">{task.title}</div><div className="task-title mt-1 max-w-[280px] text-[11px] leading-4 text-slate-400">{task.description}</div></td><td className="task-mobile-hide px-3 py-4 align-top text-xs leading-5 text-slate-600"><span className="block break-words">{clientName(task.clientId)}</span></td><td className="task-assignee px-3 py-4"><div className="flex min-w-0 items-center gap-2"><Avatar initials={assignee?.initials ?? '—'} color={assignee?.color} size="sm" /><span className="min-w-0 break-words text-xs font-semibold leading-4">{assignee?.name}</span></div></td><td className={`task-mobile-hide px-3 py-4 text-xs tabular ${task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(`${businessDate()}T00:00:00+03:00`).getTime() ? 'font-semibold text-red-700' : 'text-slate-600'}`}>{task.dueDate}</td><td className="px-3 py-4"><Badge tone={task.priority === 'Critical' ? 'danger' : task.priority === 'High' ? 'amber' : 'neutral'}>{task.priority}</Badge></td><td className="task-status px-3 py-4"><select disabled={updating === task.id} value={task.status} onChange={(event) => update(task.id, event.target.value as TaskStatus)} className="border border-line bg-white px-2 py-1.5 text-[11px] font-semibold outline-none focus:border-teal-400">{taskStatuses.map((status) => <option key={status}>{status}</option>)}</select></td><td className="task-mobile-hide px-5 py-4 text-right text-[10px] text-slate-400">Use Status to update</td></tr>; })}</tbody></table>{!tasks.length && <EmptyState title="No matching tasks" detail="Try a different status filter." />}</div></div></div>;
}

function StaffView({ data }: { data: DemoSnapshot }) { const [selectedId, setSelectedId] = useState(data.staff[0]?.id); const selected = data.staff.find((member) => member.id === selectedId) ?? data.staff[0]; return <div className="space-y-5"><PageTitle eyebrow="People and capacity" title="Staff" description="See workload, engagement ownership and overdue work across the team." /><div className="grid grid-cols-1 gap-5 xl:grid-cols-[0.95fr_1.05fr]"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{data.staff.map((member) => <button key={member.id} onClick={() => setSelectedId(member.id)} className={`panel p-4 text-left transition hover:-translate-y-0.5 ${selected?.id === member.id ? 'border-teal-400 ring-1 ring-teal-100' : ''}`}><div className="flex items-start justify-between"><Avatar initials={member.initials} color={member.color} size="lg" /><Badge tone={member.overdueTasks ? 'danger' : 'teal'}>{member.overdueTasks ? `${member.overdueTasks} overdue` : 'On track'}</Badge></div><div className="mt-4 text-sm font-semibold">{member.name}</div><div className="mt-1 text-xs text-slate-500">{member.role}</div><div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3"><InfoStat label="Engagements" value={member.activeEngagements} /><InfoStat label="Assigned" value={member.assignedTasks} /><InfoStat label="Done" value={member.completedTasks} /></div></button>)}</div>{selected && <div className="panel p-5"><div className="flex items-center gap-3"><Avatar initials={selected.initials} color={selected.color} size="lg" /><div><div className="eyebrow">Staff detail</div><h2 className="mt-1 text-xl font-semibold tracking-[-0.03em]">{selected.name}</h2><div className="mt-1 text-sm text-slate-500">{selected.role} · {selected.email}</div></div></div><div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4"><InfoStat label="Active engagements" value={selected.activeEngagements} /><InfoStat label="Assigned tasks" value={selected.assignedTasks} /><InfoStat label="Completed" value={selected.completedTasks} /><InfoStat label="Overdue" value={selected.overdueTasks} tone={selected.overdueTasks ? 'amber' : 'default'} /></div><div className="mt-6 border-t border-line pt-5"><SectionHeader eyebrow="Current assignments" title="Workload" /><div className="space-y-4">{data.engagements.filter((engagement) => engagement.managerId === selected.id || engagement.teamIds.includes(selected.id)).map((engagement) => { const client = data.clients.find((item) => item.id === engagement.clientId); return <div key={engagement.id}><div className="flex items-center gap-2 text-xs"><span className="min-w-0 flex-1 truncate font-semibold">{client?.name} · {engagement.name}</span><span className="tabular text-slate-500">{engagement.progress}%</span></div><div className="mt-2 h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full bg-teal-500" style={{ width: `${engagement.progress}%` }} /></div></div>; })}</div></div></div>}</div></div>; }

function QuotationsView({ data }: { data: DemoSnapshot }) {
  const clients = data.clients.map((client) => ({ id: client.id, name: client.name, contactName: '', contactEmail: '', contactPhone: '' }));
  return <QuotationWorkspace clients={clients} />;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="block"><span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">{label}</span>{children}</label>; }

/* ------------------------------------------------- compliance calendar (M-A) *
 * The firm's filing calendar. Deadlines are generated from each client's
 * obligations, statuses move as they are filed or acknowledged, and overdue
 * items are flagged and nudged. Managers and staff see only their own
 * assignments; the summary card row is the at-a-glance health check.
 */
type ComplianceDeadline = {
  id: string;
  client_id: string;
  obligation: string;
  category: string;
  period_label: string;
  due_date: string;
  status: string;
  requires_proof: boolean;
  proof: string | null;
  reminder_log: unknown[];
  completed_by: string | null;
  completed_at: string | null;
};
type ComplianceSummary = {
  total: number;
  dueThisMonth: number;
  overdue: number;
  dueIn7Days: number;
  dueIn30Days: number;
};

function todayKey() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return parts; // YYYY-MM-DD in en-CA
}

function daysUntil(dueDate: string) {
  const today = todayKey();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = dueDate.split('-').map(Number);
  const a = Date.UTC(ty, tm - 1, td);
  const b = Date.UTC(dy, dm - 1, dd);
  return Math.round((b - a) / 86_400_000);
}

const statusTone = (status: string): 'neutral' | 'teal' | 'amber' | 'danger' | 'purple' => {
  switch (status) {
    case 'filed':
    case 'paid':
      return 'teal';
    case 'acknowledgement_saved':
    case 'in_progress':
      return 'purple';
    case 'overdue':
      return 'danger';
    default:
      return 'neutral';
  }
};

function ComplianceView({
  session,
  clients,
  onChanged,
}: {
  session: NonNullable<Session>;
  clients: Array<{ id: string; name: string }>;
  onChanged: () => void;
}) {
  const canManage = session.isAdmin || session.permissions.includes('manage_compliance');
  const [deadlines, setDeadlines] = useState<ComplianceDeadline[]>([]);
  const [summary, setSummary] = useState<ComplianceSummary | null>(null);
  const [scope, setScope] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>('all');
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/compliance', { headers: { Accept: 'application/json' } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Compliance records could not be loaded.');
      setDeadlines((payload.deadlines ?? []) as ComplianceDeadline[]);
      setSummary((payload.summary ?? null) as ComplianceSummary | null);
      setScope(payload.scope ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Compliance records could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const clientName = (id: string) => clients.find((client) => client.id === id)?.name ?? '—';

  const generate = async () => {
    setBusy('generate');
    try {
      const response = await fetch('/api/compliance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate' }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Deadlines could not be generated.');
      onChanged();
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deadlines could not be generated.');
    } finally {
      setBusy(null);
    }
  };

  const sweep = async () => {
    setBusy('sweep');
    try {
      const response = await fetch('/api/compliance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sweep' }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The reminder sweep could not run.');
      onChanged();
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The reminder sweep could not run.');
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (id: string, status: string) => {
    setBusy(id);
    try {
      const response = await fetch(`/api/compliance/deadlines/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The deadline could not be updated.');
      onChanged();
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The deadline could not be updated.');
    } finally {
      setBusy(null);
    }
  };

  const filtered = [...deadlines]
    .filter((deadline) => filter === 'all' || deadline.status === filter)
    .sort((a, b) => a.due_date.localeCompare(b.due_date));

  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Filing calendar"
        title="Compliance calendar"
        description={scope === 'all clients'
          ? 'Every filing deadline across the firm, generated from each client’s obligations.'
          : 'Your filing deadlines, generated from the obligations on your assigned clients.'}
        action={canManage && <div className="flex gap-2">
          <button onClick={() => void sweep()} disabled={busy === 'sweep'} className="rounded-md border border-line bg-white px-3 py-2 text-xs font-semibold text-navy hover:border-gold disabled:opacity-50">
            {busy === 'sweep' ? 'Running…' : 'Run reminder sweep'}
          </button>
          <button onClick={() => void generate()} disabled={busy === 'generate'} className="rounded-md bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-600 disabled:opacity-50">
            {busy === 'generate' ? 'Generating…' : 'Generate deadlines'}
          </button>
        </div>}
      />

      {summary && (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="panel p-4"><InfoStat label="Total deadlines" value={summary.total} /></div>
          <div className="panel p-4"><InfoStat label="Due this month" value={summary.dueThisMonth} tone="amber" /></div>
          <div className="panel p-4"><InfoStat label="Due in 7 days" value={summary.dueIn7Days} tone="amber" /></div>
          <div className="panel p-4"><InfoStat label="Due in 30 days" value={summary.dueIn30Days} /></div>
          <div className="panel p-4"><InfoStat label="Overdue" value={summary.overdue} tone="amber" /></div>
        </section>
      )}

      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="eyebrow">Deadlines</div>
            <div className="mt-1 text-sm font-semibold">{filtered.length} of {deadlines.length} shown</div>
          </div>
          <div className="flex items-center gap-2">
            {['all', 'pending', 'in_progress', 'filed', 'overdue'].map((option) => (
              <button
                key={option}
                onClick={() => setFilter(option)}
                className={`rounded-md border px-2.5 py-1.5 text-[11px] font-semibold capitalize transition ${filter === option ? 'border-gold bg-gold/10 text-navy' : 'border-line bg-white text-slate-500 hover:text-navy'}`}
              >
                {option.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-8"><EmptyState title="Loading deadlines" detail="Reading the filing calendar." /></div>
        ) : error ? (
          <div className="p-8">
            <EmptyState title="Could not load the calendar" detail={error} />
            <button onClick={() => void load()} className="mt-4 rounded-md bg-navy px-4 py-2 text-xs font-semibold text-white hover:bg-[#1b255d]">Try again</button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8"><EmptyState title="No deadlines yet" detail="Generate deadlines from each client's obligations, or adjust the filter." /></div>
        ) : (
          <div className="divide-y divide-line">
            {filtered.map((deadline) => {
              const days = daysUntil(deadline.due_date);
              const isOverdue = deadline.status === 'overdue' || (deadline.status !== 'filed' && deadline.status !== 'paid' && deadline.status !== 'waived' && days < 0);
              const urgency = isOverdue ? 'danger' : days <= 7 ? 'amber' : 'neutral';
              return (
                <div key={deadline.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="block truncate text-sm font-semibold text-navy">{deadline.obligation}</span>
                      <Badge tone={statusTone(deadline.status)}>{deadline.status.replace('_', ' ')}</Badge>
                    </div>
                    <div className="mt-1 truncate text-xs text-slate-500">
                      {clientName(deadline.client_id)} · {deadline.category} · {deadline.period_label}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 sm:w-44">
                    <div>
                      <div className="text-xs font-semibold tabular text-navy">{deadline.due_date}</div>
                      <div className={`text-[11px] font-semibold ${urgency === 'danger' ? 'text-red-600' : urgency === 'amber' ? 'text-amber-700' : 'text-slate-400'}`}>
                        {deadline.status === 'filed' || deadline.status === 'paid' ? 'Completed' : days === 0 ? 'Due today' : days < 0 ? `${Math.abs(days)}d overdue` : `in ${days}d`}
                      </div>
                    </div>
                    {canManage && deadline.status !== 'filed' && deadline.status !== 'paid' && deadline.status !== 'waived' && (
                      <button
                        onClick={() => void setStatus(deadline.id, 'filed')}
                        disabled={busy === deadline.id}
                        className="rounded-md bg-teal-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-600 disabled:opacity-50"
                      >
                        {busy === deadline.id ? '…' : 'File it'}
                      </button>
                    )}
                    {canManage && deadline.status === 'filed' && (
                      <span className="text-[11px] font-semibold text-teal-700">{deadline.proof ? 'Filed w/ proof' : 'Filed'}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50/60 p-3 text-xs font-semibold text-red-700">
          {error}
        </div>
      )}
    </div>
  );
}

function DocumentReviewQueue() {
  type ReviewDoc = {
    id: string; filename: string; documentType: string | null; classification: string | null;
    clientMatch: string | null; period: string | null; confidence: number | null;
    reviewStatus: string; issues: string[]; checksum: string; createdAt: string;
  };
  const [docs, setDocs] = useState<ReviewDoc[]>([]);
  const [summary, setSummary] = useState({ filed: 0, needsReview: 0, broken: 0 });
  const [filter, setFilter] = useState('needs_review');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const response = await fetch(`/api/documents/review-queue?status=${filter}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The review queue could not be loaded.');
      setDocs(payload.documents ?? []);
      setSummary(payload.summary ?? { filed: 0, needsReview: 0, broken: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The review queue could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [filter]);

  const act = async (id: string, action: 'approve' | 'flag') => {
    setBusy(id);
    try {
      const response = await fetch(`/api/documents/${id}/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'The action could not be applied.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The action could not be applied.');
    } finally {
      setBusy(null);
    }
  };

  const tone = (status: string): 'neutral' | 'teal' | 'amber' | 'danger' => status === 'filed' ? 'teal' : status === 'broken' ? 'danger' : 'amber';

  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Document register"
        title="Review queue"
        description="Uploads are classified automatically. Anything below the confidence threshold, or carrying an issue, waits here for a staff decision — approve, reclassify or flag."
        action={<button onClick={() => void load()} className="rounded-md border border-line bg-white px-3 py-2 text-xs font-semibold text-navy hover:border-gold">Refresh</button>}
      />

      <section className="grid grid-cols-3 gap-3">
        <div className="panel p-4"><InfoStat label="Filed" value={summary.filed} /></div>
        <div className="panel p-4"><InfoStat label="Needs review" value={summary.needsReview} tone="amber" /></div>
        <div className="panel p-4"><InfoStat label="Broken" value={summary.broken} tone="amber" /></div>
      </section>

      <div className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="text-sm font-semibold">{filter === 'all' ? 'All non-filed' : filter === 'broken' ? 'Broken' : 'Needs review'} · {docs.length}</div>
          <div className="flex items-center gap-2">
            {['needs_review', 'broken', 'all'].map((option) => (
              <button key={option} onClick={() => setFilter(option)} className={`rounded-md border px-2.5 py-1.5 text-[11px] font-semibold capitalize transition ${filter === option ? 'border-gold bg-gold/10 text-navy' : 'border-line bg-white text-slate-500 hover:text-navy'}`}>
                {option.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-8"><EmptyState title="Loading" detail="Reading the register." /></div>
        ) : error ? (
          <div className="p-8"><EmptyState title="Could not load" detail={error} /><button onClick={() => void load()} className="mt-4 rounded-md bg-navy px-4 py-2 text-xs font-semibold text-white hover:bg-[#1b255d]">Try again</button></div>
        ) : docs.length === 0 ? (
          <div className="p-8"><EmptyState title="Nothing waiting" detail="The review queue is clear — every classified document has been approved or flagged." /></div>
        ) : (
          <div className="divide-y divide-line">
            {docs.map((doc) => (
              <div key={doc.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="block truncate text-sm font-semibold text-navy">{doc.filename}</span>
                    <Badge tone={tone(doc.reviewStatus)}>{doc.reviewStatus.replace('_', ' ')}</Badge>
                  </div>
                  <div className="mt-1 truncate text-xs text-slate-500">
                    {doc.documentType ?? 'Unclassified'} · {doc.classification ?? '—'} {doc.period ? `· ${doc.period}` : ''}
                  </div>
                  {doc.issues.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {doc.issues.map((issue) => <Badge key={issue} tone="danger">{issue.replace('_', ' ')}</Badge>)}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-4 sm:w-52">
                  <div className="text-right">
                    <div className="text-xs font-semibold tabular text-navy">{doc.confidence != null ? `${Math.round(doc.confidence * 100)}%` : '—'}</div>
                    <div className="text-[10px] text-slate-400">confidence</div>
                  </div>
                  <button onClick={() => void act(doc.id, 'approve')} disabled={busy === doc.id} className="rounded-md bg-teal-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-600 disabled:opacity-50">Approve</button>
                  <button onClick={() => void act(doc.id, 'flag')} disabled={busy === doc.id} className="rounded-md border border-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-navy hover:border-gold disabled:opacity-50">Flag</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {error && <div className="rounded-md border border-red-200 bg-red-50/60 p-3 text-xs font-semibold text-red-700">{error}</div>}
    </div>
  );
}

/**
 * Module I — Roadmap. The firm's Phase 2 plan, each item priced and scheduled
 * separately. Everything here is Coming Soon, so the client sees the direction
 * of travel without mistaking a plan for a delivered feature.
 */
const ROADMAP_PHASES: Array<{ id: string; title: string; blurb: string; items: Array<{ title: string; detail: string }> }> = [
  {
    id: 'time-billing',
    title: 'Time, billing and budgets',
    blurb: 'Track hours against budget and bill by engagement effort.',
    items: [
      { title: 'Time sheets', detail: 'Staff time capture against engagements and tasks.' },
      { title: 'Budget versus actual hours', detail: 'Live comparison of planned effort against recorded time.' },
      { title: 'Billing by engagement hours', detail: 'Turn approved time into an invoice draft.' },
    ],
  },
  {
    id: 'audit-papers',
    title: 'Audit working papers',
    blurb: 'The audit file, built and locked as evidence accumulates.',
    items: [
      { title: 'Trial balance import', detail: 'Ingest a client trial balance into working papers.' },
      { title: 'Lead schedules and sampling', detail: 'Compose schedules and select samples with a trail.' },
      { title: 'Management letter generator', detail: 'Draft the management letter from findings.' },
      { title: 'File archiving and locking', detail: 'Archive a completed file and lock it against edits.' },
    ],
  },
  {
    id: 'payroll-bank',
    title: 'Payroll and reconciliation',
    blurb: 'Pay runs and bank reconciliation brought into the same workspace.',
    items: [
      { title: 'Payroll run tracking and payslips', detail: 'Run pay, track status and issue payslips.' },
      { title: 'Bank and M-Pesa reconciliation', detail: 'Match statement lines to the ledger.' },
    ],
  },
  {
    id: 'sector-packs',
    title: 'Sector compliance packs',
    blurb: 'Ready-made templates for the sectors BKM serves.',
    items: [
      { title: 'SACCO, NGO and public sector packs', detail: 'Sector-specific templates and obligations.' },
    ],
  },
  {
    id: 'knowledge',
    title: 'Knowledge base and query assistant',
    blurb: 'Answers drawn from stored documents, with references.',
    items: [
      { title: 'Query Assistant', detail: 'Answers questions from stored documents and cites them.' },
    ],
  },
  {
    id: 'client-portal',
    title: 'Client portal and secure uploads',
    blurb: 'A client-facing channel for documents and secure links.',
    items: [
      { title: 'Client portal', detail: 'A dedicated client login for uploads and status.' },
      { title: 'Secure upload links', detail: 'Expiring, authenticated links for one-off deliveries.' },
    ],
  },
];

function RoadmapView() {
  return (
    <div className="space-y-5">
      <PageTitle
        eyebrow="Plan"
        title="Roadmap"
        description="Where BKM Operations Hub is headed next. Each phase is scoped and priced separately — nothing here is built yet."
        action={<Badge tone="amber">Coming soon</Badge>}
      />
      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4 text-xs leading-6 text-amber-900">
        The modules on this roadmap are planned for future phases. They are listed so the plan is visible and each one can be
        scheduled and priced on its own merits. Nothing on this page is a delivered feature yet.
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {ROADMAP_PHASES.map((phase) => (
          <section key={phase.id} className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-line bg-slate-50 px-5 py-4">
              <div>
                <div className="eyebrow text-navy/60">{phase.id}</div>
                <h2 className="mt-1 text-lg font-semibold tracking-[-0.02em]">{phase.title}</h2>
                <p className="mt-1 text-xs text-slate-500">{phase.blurb}</p>
              </div>
              <Badge tone="neutral">Coming soon</Badge>
            </div>
            <ul className="divide-y divide-line">
              {phase.items.map((item) => (
                <li key={item.title} className="flex items-start gap-3 px-5 py-4">
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400">
                    <Clock3 size={13} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-navy">{item.title}</div>
                    <div className="mt-0.5 text-xs text-slate-500">{item.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function ReportsView({ data, refresh }: { data: DemoSnapshot; refresh: (snapshot: DemoSnapshot) => void }) { const [clientId, setClientId] = useState(data.clients[0]?.id ?? ''); const engagements = data.engagements.filter((engagement) => engagement.clientId === clientId); const [engagementId, setEngagementId] = useState(engagements[0]?.id ?? ''); const [reportType, setReportType] = useState('Engagement status summary'); const [generated, setGenerated] = useState(false); useEffect(() => { if (!engagements.some((engagement) => engagement.id === engagementId)) setEngagementId(engagements[0]?.id ?? ''); }, [clientId]); const selectedClient = data.clients.find((client) => client.id === clientId); const selectedEngagement = data.engagements.find((engagement) => engagement.id === engagementId); const generate = async () => { const response = await fetch('/api/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'createReport', clientId, engagementId, reportType }) }); const payload = await response.json(); if (payload.snapshot) { refresh(payload.snapshot); setGenerated(true); } }; return <div className="space-y-5"><PageTitle eyebrow="Reporting workflow" title="Reports" description="Generate a structured draft preview from current engagement records; this is not an official audit opinion." action={<Badge tone="amber">DRAFT</Badge>} /><div className="grid grid-cols-1 gap-5 xl:grid-cols-[0.82fr_1.18fr]"><div className="panel p-5"><SectionHeader eyebrow="Generator" title="New report preview" /><div className="space-y-4"><Field label="Client"><select value={clientId} onChange={(event) => setClientId(event.target.value)} className="field">{data.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></Field><Field label="Engagement"><select value={engagementId} onChange={(event) => setEngagementId(event.target.value)} className="field">{engagements.map((engagement) => <option key={engagement.id} value={engagement.id}>{engagement.name}</option>)}</select></Field><Field label="Report type"><select value={reportType} onChange={(event) => setReportType(event.target.value)} className="field"><option>Engagement status summary</option><option>Outstanding evidence report</option><option>Management review brief</option></select></Field><div className="rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs leading-5 text-amber-900">Generated documents are clearly marked as drafts and do not represent an official audit opinion or client deliverable.</div><button onClick={generate} className="flex w-full items-center justify-center gap-2 rounded-md bg-teal-700 px-4 py-3 text-xs font-semibold text-white hover:bg-teal-600"><FileCheck2 size={14} /> Generate draft preview</button>{generated && <div className="flex items-center gap-2 text-xs font-semibold text-teal-700"><Check size={14} /> Report draft saved to the engagement record.</div>}</div></div><div className="panel overflow-hidden"><div className="border-b border-line bg-slate-50 px-6 py-4"><div className="flex items-center justify-between"><div><div className="eyebrow">Preview document</div><div className="mt-1 text-sm font-semibold">{reportType}</div></div><Badge tone="amber">DRAFT</Badge></div></div><div className="p-7"><div className="flex items-start justify-between border-b border-line pb-5"><div><div className="text-lg font-semibold tracking-[-0.03em]">BKM Associates</div><div className="mt-1 text-xs text-slate-500">Internal engagement report</div></div><div className="text-right text-xs text-slate-500">Reference: DRAFT-{selectedEngagement?.id?.toUpperCase()?.slice(0, 6)}</div></div><div className="py-6"><div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Prepared for</div><h3 className="mt-2 text-xl font-semibold tracking-[-0.03em]">{selectedClient?.name}</h3><div className="mt-1 text-sm text-slate-500">{selectedEngagement?.name} · {selectedEngagement?.type}</div></div><div className="grid grid-cols-3 gap-4 border-y border-line py-5"><InfoStat label="Status" value={selectedEngagement?.status ?? '—'} /><InfoStat label="Progress" value={`${selectedEngagement?.progress ?? 0}%`} /><InfoStat label="Deadline" value={selectedEngagement?.deadline ?? '—'} /></div><div className="mt-6 space-y-4"><div><div className="eyebrow">Executive summary</div><p className="mt-2 text-sm leading-6 text-slate-600">The engagement is currently {selectedEngagement?.status?.toLowerCase()} at {selectedEngagement?.progress}% completion. The current work queue contains {data.tasks.filter((task) => task.engagementId === engagementId && task.status !== 'Completed').length} open tasks and {selectedEngagement?.outstandingDocuments ?? 0} outstanding evidence requests.</p></div><div><div className="eyebrow">Management attention</div><div className="mt-2 border-l-2 border-amber-500 bg-amber-50/60 p-4 text-sm leading-6 text-amber-900">{selectedEngagement?.reviewNote ?? 'Select an engagement to see current context.'}</div></div></div><div className="mt-7 border-t border-line pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-700">DRAFT — not an official audit opinion</div></div></div></div></div>; }

export default function WorkspaceApp({ initialView = 'dashboard' }: { initialView?: View } = {}) {
  const [session, setSession] = useState<Session>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [data, setData] = useState<DataResponse | null>(null);
  const [dataError, setDataError] = useState('');
  const [view, setView] = useState<View>(initialView);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Shown once per sign-in. sessionStorage survives navigation inside the app but
  // not a new sign-in, so the greeting belongs to arriving, not to clicking.
  const [greeting, setGreeting] = useState<{ name: string } | null>(null);

  const loadData = async () => { setDataError(''); const response = await fetch('/api/data', { cache: 'no-store' }); if (response.ok) { setData(await response.json()); return; } const payload = await response.json().catch(() => ({})); setDataError(payload.error ?? 'Workspace data could not be loaded.'); };
  useEffect(() => { setView(viewFromPath(window.location.pathname)); const boot = async () => { const response = await fetch('/api/auth/session', { cache: 'no-store' }); if (response.ok) { const payload = await response.json(); setSession(payload.session); } setLoadingSession(false); }; void boot(); }, []);
  useEffect(() => { if (session) void loadData(); }, [session]);
  useEffect(() => {
    if (!session) return;
    try {
      if (window.sessionStorage.getItem('bkm-welcomed') === '1') return;
      window.sessionStorage.setItem('bkm-welcomed', '1');
    } catch { /* private mode: greet them anyway */ }
    setGreeting({ name: session.name ?? '' });
  }, [session]);
  useEffect(() => { const onPop = () => setView(viewFromPath(window.location.pathname)); window.addEventListener('popstate', onPop); return () => window.removeEventListener('popstate', onPop); }, []);

  const navigate = (next: View | 'admin') => { if (next === 'admin') { window.location.assign('/admin'); return; } setView(next); window.history.pushState({}, '', next === 'dashboard' ? '/' : `/${next}`); setSidebarOpen(false); };
  const openNotificationPath = (path: string) => {
    if (view === 'mail') { window.location.assign(path); return; }
    const target = new URL(path, window.location.origin);
    if (target.pathname !== '/mail') { window.location.assign(path); return; }
    // Keep notification navigation inside the already-running workspace instead
    // of forcing a costly server render of the full app shell on the Worker.
    window.history.pushState({}, '', `${target.pathname}${target.search}${target.hash}`);
    setView('mail');
    setSidebarOpen(false);
  };
  const credentialLogin = async (email: string, password: string) => { const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }); const payload = await response.json().catch(() => ({})); if (!response.ok) return payload.error ?? 'Unable to sign in.'; setSession(payload.session); await loadData(); return null; };
  const signUp = async (fullName: string, email: string, password: string, role: string) => {
    const response = await fetch('/api/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fullName, email, password, role }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return payload.error ?? 'Unable to create the account.';
    if (payload.status === 'pending') return payload.message;
    return credentialLogin(email, password);
  };
  // Signing out is the last step of checking out, never a way around it.
  const staffDay = useStaffSession(Boolean(session));
  // Five minutes of stillness locks the screen; the working day stays open.
  // The lock is reported to the server when it happens, and the server's own
  // verdict is read back on load — so a refresh, a new tab or a restarted
  // browser lands on the lock screen rather than the workspace.
  const idle = useIdleLock(Boolean(session) && staffDay.state === 'ready', {
    onIdle: () => { void staffDay.lock(); },
    serverLocked: staffDay.serverLocked,
  });
  // The moment the screen is covered, presence stops: no ping, no activity
  // write, nothing that could make a locked session look attended.
  useEffect(() => { staffDay.pause(idle.locked); }, [idle.locked, staffDay]);
  const [checkOutOpen, setCheckOutOpen] = useState(false);
  const [checkOutBusy, setCheckOutBusy] = useState(false);
  const [checkOutError, setCheckOutError] = useState<string | null>(null);
  const endSession = async () => { await fetch('/api/auth/logout', { method: 'POST' }); setSession(null); setData(null); };
  const closeAndSignOut = async (note: string) => {
    setCheckOutBusy(true);
    setCheckOutError(null);
    try {
      await staffDay.checkOut(note);
      await endSession();
    } catch (error) {
      setCheckOutError(error instanceof Error ? error.message : 'Check-out could not be recorded.');
    } finally {
      setCheckOutBusy(false);
    }
  };
  // Anything that would end the session must close the working day first.
  const requestSignOut = () => {
    if (staffDay.state === 'ready') { setCheckOutError(null); setCheckOutOpen(true); return; }
    void closeAndSignOut('');
  };

  if (loadingSession) return <WorkspaceLoading label="Checking your secure workspace session" />;
  if (!session) return <LoginView onCredentialLogin={credentialLogin} onSignUp={signUp} />;
  if (!data) return dataError ? <main className="flex min-h-screen items-center justify-center bg-canvas px-6"><div className="panel max-w-md p-8 text-center"><div className="eyebrow">Workspace data</div><h2 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-navy">We could not load your records</h2><p className="mt-3 text-sm leading-6 text-slate-500">{dataError}</p><button onClick={() => void loadData()} className="mt-6 rounded-md bg-navy px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1b255d]">Try again</button></div></main> : <WorkspaceLoading label="Loading your latest clients, tasks and financial records" />;
  const arrival = async () => {
    // One call, one record. The server writes the attendance row for today and
    // the presence session together, and does nothing at all on a repeat — so a
    // person cannot be checked in twice however many times they sign in.
    await staffDay.open();
    await loadData();
  };
  if (staffDay.state === 'loading') return <WorkspaceLoading label="Opening your working day" />;
  if (staffDay.state === 'blocked') return <SessionBlocked error={staffDay.error ?? 'Your session could not be opened.'} onSignOut={() => void endSession()} />;
  if (staffDay.state !== 'ready') return <ArrivalGate session={session} busy={false} error={staffDay.error} onArrive={() => void arrival()} />;

  const canAccess = (item: (typeof navItems)[number]) => session.isAdmin || !item.permission || session.permissions.includes(item.permission); const renderView = () => { const requested = navItems.find((item) => item.id === view); if (requested && !canAccess(requested)) return <DashboardView data={data.snapshot} metrics={data.metrics} accounting={data.accounting} onNavigate={navigate} />; switch (view) { case 'selfservice': return <div className="space-y-5"><EmployeeSelfService /><DesktopAlertsCard /></div>; case 'clients': return <ClientsView data={data.snapshot} onNavigate={navigate} refresh={(snapshot) => setData({ ...data, snapshot, metrics: getMetrics(snapshot), source: data.source })} />; case 'engagements': return <EngagementsView data={data.snapshot} onNavigate={navigate} canManage={session.isAdmin || session.permissions.includes('manage_engagements') || session.permissions.includes('manage_clients')} refresh={(snapshot) => setData({ ...data, snapshot, metrics: getMetrics(snapshot), source: data.source })} />; case 'tasks': return <div className="space-y-5"><PageTitle eyebrow="Delivery" title="Tasks" description="Everything assigned to you, and everything you are accountable for across the firm." /><TaskBoard me={{ id: session.staffId ?? session.account, name: session.name }} canAssign={session.isAdmin || session.permissions.includes('assign_tasks') || session.permissions.includes('manage_tasks')} canDeleteAny={session.isAdmin || session.permissions.includes('delete_team_tasks')} onChanged={() => void loadData()} /></div>; case 'staff': return <StaffView data={data.snapshot} />; case 'quotations': return <QuotationsView data={data.snapshot} />; case 'assistant': return <AssistantPanel clients={data.snapshot.clients.map((client) => ({ id: client.id, name: client.name }))} counts={{ engagements: data.snapshot.engagements.length, tasks: data.snapshot.tasks.length, activities: data.snapshot.activities.length }} />; case 'agent': return <div className="space-y-5"><PageTitle eyebrow="Automation" title="Register agent" description="File clients and suppliers by conversation. It works out whether BKM services or pays them, and can find broken records." /><ClientAgent onChanged={() => void loadData()} /></div>;
      case 'documents': return <div className="space-y-5"><PageTitle eyebrow="Evidence" title="Documents" description="Every upload in the register, including files that were never attached to a client record." /><DocumentLibrary clients={data.snapshot.clients.map((client) => ({ id: client.id, name: client.name }))} isAdmin={session.isAdmin} /></div>;
      case 'compliance': return <ComplianceView session={session} clients={data.snapshot.clients.map((client) => ({ id: client.id, name: client.name }))} onChanged={() => void loadData()} />;
      case 'review': return <DocumentReviewQueue />;
      case 'leads': return <LeadsView data={data.snapshot} />;
      case 'roadmap': return <RoadmapView />;
      case 'mail': return <MailWorkspace />;
      case 'messages': return <MessagesView session={session} />; default: return <DashboardView data={data.snapshot} metrics={data.metrics} accounting={data.accounting} onNavigate={navigate} />; } };
  return <div className="min-h-screen bg-canvas">{idle.warning && <IdleWarning />}{idle.locked && session && <IdleLock session={session} onUnlock={async (password) => { await staffDay.unlock(password); idle.unlock(); }} onSignOut={() => void endSession()} />}<CheckOutDialog open={checkOutOpen} session={staffDay.record} busy={checkOutBusy} error={checkOutError} onCancel={() => setCheckOutOpen(false)} onConfirm={(note) => { setCheckOutOpen(false); void closeAndSignOut(note).then(() => undefined); }} />{greeting && <WelcomeBack name={greeting.name} onDone={() => setGreeting(null)} />}<BroadcastBubble />{session?.isAdmin && <AttendanceAlertToasts />}<div className={`fixed inset-0 z-30 bg-navy/40 transition md:hidden ${sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`} onClick={() => setSidebarOpen(false)} /><aside className={`fixed inset-y-0 left-0 z-40 flex w-[268px] max-w-[86vw] flex-col bg-navy text-white shadow-deep transition-transform md:w-[260px] md:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}><div className="flex h-[86px] items-center border-b border-white/10 bg-white px-5"><img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="h-auto w-[150px]" /><button onClick={() => setSidebarOpen(false)} className="ml-auto text-slate-400 md:hidden"><X size={18} /></button></div>{/* This read "Internal control room" in navy text on a dark navy sidebar: a
            white-ish box with nothing legible in it. It is the one line that tells you
            what this whole rail is, so it is worth being readable. */}
        <div className="mx-4 mt-5 rounded-md border border-gold/25 bg-white/[0.04] px-3 py-2">
          <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-gold">BKM Operations Tab</div>
          <div className="mt-0.5 text-[9px] leading-3 text-white/35">BenKim Associates · internal</div>
        </div><WorkspaceSidebar view={view} navigate={navigate} canAccess={canAccess} isAdmin={session.isAdmin} /><div className="border-t border-white/10 p-4"><div className="flex w-full items-center gap-3 rounded-md p-2"><Avatar initials={session.initials} color="#f4b41b" size="sm" /><span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold text-white">{session.name}</span><span className="block truncate text-[10px] text-white/50">{session.role}</span></span></div><div className="mt-3 flex justify-center border-t border-white/10 pt-3"><BuilderCredit tone="dark" /></div></div></aside><div className="md:pl-[260px]"><header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-line bg-white/95 px-4 backdrop-blur md:h-[78px] md:px-8"><div className="flex items-center gap-3"><button onClick={() => setSidebarOpen(true)} className="text-navy md:hidden"><Menu size={20} /></button><div className="hidden items-center gap-2 text-xs text-slate-400 sm:flex"><span className="font-bold uppercase tracking-[0.12em] text-navy">BKM Associates</span><ChevronRight size={13} /><span>{navItems.find((item) => item.id === view)?.label}</span></div></div><div className="flex items-center gap-3"><div className="hidden items-center gap-2 text-[11px] text-slate-400 sm:flex"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Live workspace</div><NotificationCenter onNavigatePath={openNotificationPath} />{session?.isAdmin && <ApprovalToasts />}<button onClick={requestSignOut} className="flex h-9 items-center gap-2 rounded-md border border-line bg-white px-3 text-xs font-semibold text-navy hover:border-gold"><LogOut size={14} /><span className="hidden sm:inline">Sign out</span></button></div></header><main className="animate-page-in mx-auto max-w-[1520px] px-4 pb-5 pt-5 md:px-8 md:py-9 md:pb-9" >{renderView()}</main></div></div>;
}
