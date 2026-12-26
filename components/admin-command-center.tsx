'use client';
import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, BookOpen, Check, CheckCircle2, ClipboardCheck, Clock3, LayoutDashboard, Mail, MessageCircle, MessageSquare, Phone, ShieldCheck, UserCheck, UsersRound, UserMinus, UserCog, X, BrainCircuit, Pencil, ThumbsDown, ThumbsUp } from 'lucide-react';
import type React from 'react';
import type { DemoSnapshot } from '@/lib/types';
import type { AccountingSnapshot, AttendanceRecord, DocumentExtraction } from '@/lib/extended-types';
import { AdminLoading } from './loading-states';
import AdminAiHub from './admin-ai-hub';
import AdminUserControls from './admin-user-controls';
import AccessPermissionsWorkspace from './access-permissions-workspace';
import AccessRequestConsole, { usePendingAccessRequests } from './access-request-console';
import AccessRequestToasts from './access-request-toasts';
import StaffActivityBoard from './staff-activity-board';
import { AdminHeader, AdminRail as QuietRail, Section, Stat as QuietStat } from './admin-shell';
import BridgeWorkspace from './bridge-workspace';
import { resolveAdminTab, resolveOperationsView, type AdminTabId } from '@/lib/admin-tabs';
import AttendanceCompliancePanel from './attendance-compliance-panel';
import AttendanceAlertToasts, { AttendanceAlertBell } from './attendance-alert-toasts';
import DesktopAlertsCard from './desktop-alerts-card';
import AdminSeatPanel from './admin-seat-panel';
import { AdminIdleLock, useAdminLock } from './admin-lock';
import EmployeeDirectory from './employee-directory';
import EmployeeProfile from './employee-profile';
import DepartmentPanel from './department-panel';
import LeaveQueuePanel, { type LeaveQueue } from './leave-queue-panel';
import { ApprovalToasts, PendingSignupsCard, useUserDirectory } from './approval-flow';
import BuilderCredit from './builder-credit';

type AdminPayload = { integrations?: { mail: { connected: boolean; count: number; google: number; microsoft: number; label: string; detail: string }; respondIo: { connected: boolean; label: string; detail: string; gmailChannelConfigured?: boolean } }; leave?: LeaveQueue; snapshot: DemoSnapshot; attendance: { settings: { expectedCheckIn: string; graceMinutes: number }; records: AttendanceRecord[] }; missing: string[]; accounting: AccountingSnapshot; document: DocumentExtraction; users: Array<{ account: string; name: string; email?: string; role: string; permissions: string[]; isAdmin: boolean; active: boolean }>; audit: Array<{ id: string; actorName: string; actorRole: string; action: string; targetType: string; detail: string; timestamp: string; severity: string }>;  webhooks: Array<{ channel: string; label: string; mode: string; configured: boolean; endpoint: string }>; communicationAlerts: Array<{ id: string; channel: string; senderName: string; body: string; createdAt: string; subject?: string }>; environment: { mode: string; today: string }; compliance?: { date: string; reportingDeadline: string; expected: number; onTime: number; late: number; notCheckedIn: number; onLeave: number; notScheduled: number; compliancePercentage: number; deadlinePassed: boolean; alertsSent: number; rows: Array<{ staffId: string; name: string; role: string; status: 'On time' | 'Late' | 'Not checked in by 9:30 AM' | 'On approved leave' | 'Not scheduled'; checkIn: string | null; checkOut: string | null; reportingDeadline: string; note: string | null; recordId: string | null; alerted: boolean }> } | null; attendanceAlerts?: Array<{ id: string; kind: 'missing_check_in' | 'late_arrival'; staffId: string | null; date: string; status: 'created' | 'skipped' | 'failed'; reason: string | null; createdAt: string }>; aiTriage: Array<{ id: string; alertId: string; channel: string; senderName: string; subject?: string; message: string; priority: 'Urgent' | 'High' | 'Normal' | 'Low'; summary: string; reasoning: string; suggestedReply: string; status: 'Needs approval' | 'Approved' | 'Rejected'; demo: boolean; createdAt: string }> };
type Tone = 'teal' | 'amber' | 'danger' | 'neutral';
// Status reads as an engraved label, not a pastel pill: a hairline, a small
// caps label and one dot of colour. A screen with six cards can then show ten
// statuses without turning into a bag of sweets.
function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: Tone }) {
  const dot = { teal: 'bg-teal-600', amber: 'bg-amber-600', danger: 'bg-danger', neutral: 'bg-slate-300' }[tone];
  const text = { teal: 'text-teal-700', amber: 'text-amber-700', danger: 'text-danger', neutral: 'text-slate-500' }[tone];
  return <span className={`inline-flex items-center gap-1.5 border border-line bg-white px-2 py-[3px] text-[9.5px] font-semibold uppercase tracking-[0.1em] ${text} shadow-[0_1px_0_rgba(20,35,59,.03)]`}><span className={`h-1 w-1 rounded-full ${dot}`} />{children}</span>;
}
// Every card in the command centre is the same object as the shell's Section:
// white paper, one hairline, one gold identity line, one soft shadow. One
// definition means the finish cannot drift card by card.
function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) { return <Section title="" className={className} chrome={false}>{children}</Section>; }
// Cards inside a Card re-set their heading smaller than the page's sections, so
// there is a clear hierarchy: page section, then card, then row.
function SectionTitle({ eyebrow, title, detail, action }: { eyebrow: string; title: string; detail?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="font-display text-[11px] italic tracking-[0.02em] text-gold">{eyebrow}</div>
        <h2 className="mt-1.5 font-display text-[19px] leading-tight tracking-[-0.01em] text-navy">{title}</h2>
        {detail && <p className="mt-1.5 max-w-2xl text-[11.5px] leading-[1.6] text-slate-500">{detail}</p>}
      </div>
      {action}
    </div>
  );
}
// The four figures at the top of Overview. The number is the hero — set in the
// display serif, large, tabular — with the icon demoted to a hairline glyph and
// the tone carried by a single coloured rule rather than a tinted chip.
function Kpi({ label, value, detail, icon: Icon, tone }: { label: string; value: number | string; detail: string; icon: typeof BookOpen; tone: Tone }) {
  const rule = { teal: 'bg-teal-600/70', amber: 'bg-amber-600/70', danger: 'bg-danger/70', neutral: 'bg-line-strong' }[tone];
  const iconColour = { teal: 'text-teal-700', amber: 'text-amber-700', danger: 'text-danger', neutral: 'text-slate-400' }[tone];
  return (
    <div className="group relative overflow-hidden border border-line bg-panel px-5 pb-5 pt-6 shadow-[var(--lift-1)] transition duration-300 hover:-translate-y-[2px] hover:shadow-[var(--lift-2)]">
      <span className={`absolute left-0 top-0 h-[2px] w-full ${rule} transition-all duration-300 group-hover:h-[3px]`} />
      <div className="flex items-start justify-between">
        <div className="text-[9.5px] font-semibold uppercase tracking-[0.17em] text-slate-400">{label}</div>
        <Icon size={14} className={`${iconColour} opacity-70`} strokeWidth={1.5} />
      </div>
      <div className="mt-3 font-display text-[34px] font-normal leading-none tracking-[-0.02em] tabular text-navy">{value}</div>
      <div className="mt-3 border-t border-line pt-2.5 text-[10.5px] leading-4 text-slate-500">{detail}</div>
    </div>
  );
}
type TabId = AdminTabId;
function greetingWord() { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }

/**
 * Module E — partner and manager dashboard cards. Each count links to the
 * filtered list it summarises, so the card is a shortcut, not a dead number.
 */
function PartnerDashboardCards() {
  const [cards, setCards] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/dashboard/summary');
        const payload = await response.json();
        if (!cancelled && payload.cards) setCards(payload.cards as Record<string, number>);
      } catch { /* the cards are optional; the command centre still renders */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const items: Array<{ label: string; value: number | string; detail: string; href: string; tone: Tone; icon: typeof BookOpen }> = cards
    ? [
        { label: 'Deadlines this week', value: cards.deadlinesDueThisWeek ?? 0, detail: 'Compliance filings due', href: '/compliance', tone: (cards.overdueDeadlines ?? 0) ? 'amber' : 'teal', icon: ClipboardCheck },
        { label: 'Overdue deadlines', value: cards.overdueDeadlines ?? 0, detail: 'Past their due date', href: '/compliance', tone: (cards.overdueDeadlines ?? 0) ? 'danger' : 'teal', icon: AlertTriangle },
        { label: 'Engagements active', value: cards.engagementsInReview ?? 0, detail: 'In progress now', href: '/engagements', tone: 'teal', icon: LayoutDashboard },
        { label: 'Awaiting sign-off', value: cards.waitingForSignoff ?? 0, detail: 'In review or partner sign-off', href: '/engagements', tone: (cards.waitingForSignoff ?? 0) ? 'amber' : 'teal', icon: CheckCircle2 },
        { label: 'Review queue', value: cards.reviewQueueSize ?? 0, detail: 'Documents needing a decision', href: '/review', tone: (cards.reviewQueueSize ?? 0) ? 'amber' : 'teal', icon: BookOpen },
        { label: 'Outstanding documents', value: cards.outstandingDocuments ?? 0, detail: 'Evidence not yet received', href: '/engagements', tone: (cards.outstandingDocuments ?? 0) ? 'amber' : 'teal', icon: ClipboardCheck },
        { label: 'Emails near/past SLA', value: (cards.mailNearBreach ?? 0) + (cards.mailBreached ?? 0), detail: `${cards.mailAwaitingReply ?? 0} awaiting reply`, href: '/admin/communications', tone: (cards.mailBreached ?? 0) ? 'danger' : 'amber', icon: Mail },
        { label: 'New leads', value: cards.newLeads ?? 0, detail: 'Enquiries to work', href: '/leads', tone: (cards.newLeads ?? 0) ? 'amber' : 'teal', icon: UsersRound },
      ]
    : [];

  return (
    <Card>
      <SectionTitle eyebrow="Partner dashboard" title="Operational signal" detail="Live counts across the firm, each linking to its filtered list." />
      {cards ? (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <a key={item.label} href={item.href} className="group flex flex-col gap-1 rounded-xl border border-line bg-canvas/50 p-4 transition hover:border-gold hover:bg-white">
                <div className="flex items-center justify-between">
                  <Icon size={14} className="text-navy" />
                  <ArrowRight size={13} className="text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-gold" />
                </div>
                <div className="mt-2 font-display text-2xl leading-none tabular text-navy">{item.value}</div>
                <div className="text-[11px] font-semibold text-navy">{item.label}</div>
                <div className="text-[10px] text-slate-400">{item.detail}</div>
              </a>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => <div key={index} className="h-24 rounded-xl border border-line bg-canvas/50" />)}
        </div>
      )}
    </Card>
  );
}
function AdminRail(props: { tab: TabId; setTab: (tab: TabId) => void; pendingCount: number; permissions?: string[] }) {
  return <QuietRail {...props} />;
}

export function AiTriagePanel({ items, onAction }: { items: AdminPayload['aiTriage']; onAction: (body: Record<string, string>) => Promise<void> }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const priorityTone = (priority: AdminPayload['aiTriage'][number]['priority']): Tone => priority === 'Urgent' ? 'danger' : priority === 'High' ? 'amber' : priority === 'Normal' ? 'teal' : 'neutral';
  return <Card><SectionTitle eyebrow="Message review" title="Message desk" detail="Incoming messages and replies" action={<Badge tone="teal"><BrainCircuit size={12} className="mr-1 inline" /> Message review</Badge>} /><div className="space-y-4">{items.map((item) => <article key={item.id} className="rounded-xl border border-line bg-canvas/50 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold text-navy">{item.subject || `New ${item.channel} message`}</h3><Badge tone={priorityTone(item.priority)}>{item.priority} priority</Badge><Badge tone={item.status === 'Approved' ? 'teal' : item.status === 'Rejected' ? 'danger' : 'amber'}>{item.status === 'Needs approval' ? 'Review pending' : item.status}</Badge></div><p className="mt-1 text-[11px] text-slate-500">From {item.senderName} · {item.channel.toUpperCase()} · {item.createdAt}</p></div></div><div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr] lg:items-start"><div className="rounded-lg border border-line bg-white p-3"><div className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Message summary</div><p className="mt-1 text-xs leading-5 text-slate-700">{item.summary}</p><div className="mt-3 text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">Why the assistant classified it this way</div><p className="mt-1 text-xs leading-5 text-slate-600">{item.reasoning}</p></div><div className="rounded-lg border border-gold/30 bg-gold/10 p-3"><div className="flex items-center justify-between gap-2"><div className="text-[10px] font-bold uppercase tracking-[0.1em] text-navy">Suggested reply</div><Pencil size={13} className="text-gold" /></div><textarea disabled={item.status !== 'Needs approval'} value={drafts[item.id] ?? item.suggestedReply} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} className="mt-2 min-h-20 w-full resize-y rounded-lg border border-gold/30 bg-white p-2 text-xs leading-5 text-slate-700 outline-none focus:border-gold" /><div className="mt-3 flex flex-wrap gap-2">{item.status === 'Needs approval' ? <><button type="button" onClick={() => void onAction({ action: 'approve-ai-triage', triageId: item.id, suggestedReply: drafts[item.id] ?? item.suggestedReply })} className="inline-flex items-center gap-1.5 rounded-lg bg-navy px-3 py-2 text-[10px] font-bold text-white"><ThumbsUp size={13} /> Approve draft</button><button type="button" onClick={() => void onAction({ action: 'reject-ai-triage', triageId: item.id })} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-[10px] font-bold text-red-700"><ThumbsDown size={13} /> Reject</button></> : <span className="text-[10px] font-semibold text-slate-500">{item.status === 'Approved' ? 'Approved for the next controlled send step.' : 'Rejected; no external message was sent.'}</span>}</div></div></div></article>)}</div></Card>;
}
const permissionOptions = [
  ['view_dashboard', 'View dashboard'], ['manage_clients', 'Manage clients'], ['manage_tasks', 'Manage tasks'], ['view_finance', 'View finance'], ['use_assistant', 'Use work assistant'], ['send_messages', 'Send messages'], ['manage_documents', 'Manage documents'],
] as const;

export default function AdminCommandCenter() {
  const [payload, setPayload] = useState<AdminPayload | null>(null); const [busy, setBusy] = useState<string | null>(null); const [message, setMessage] = useState(''); const [forbidden, setForbidden] = useState(false); const [tab, setTab] = useState<TabId>(() => {
    // A notification deep-link ("/admin?tab=access&view=requests") lands on the
    // screen it was written for rather than the default overview.
    if (typeof window === 'undefined') return 'people';
    const requested = new URLSearchParams(window.location.search).get('tab');
    return resolveAdminTab(requested);
  }); const { pending } = useUserDirectory(45000);
  const pendingAccess = usePendingAccessRequests(30000);
  // Finance and communications are one section now; the address decides which
  // half shows first, so an old deep link still opens the right screen.
  const [opsView, setOpsView] = useState<'finance' | 'comms'>(() =>
    typeof window === 'undefined' ? 'finance' : resolveOperationsView(window.location.search));
  const goTab = (next: string) => {
    const resolved = resolveAdminTab(next);
    if (resolved === 'operations') setOpsView(next === 'communications' ? 'comms' : 'finance');
    setTab(resolved);
  };
  const [self, setSelf] = useState<{ name: string; email?: string; account: string; isAdmin: boolean; permissions?: string[] } | null>(null);
  // A profile is opened from the directory and closed by going back; it is a
  // panel rather than a route so the console keeps its place and no reload
  // interrupts the lock timer.
  const [openEmployeeId, setOpenEmployeeId] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/auth/session', { cache: 'no-store' });
        if (response.ok) setSelf((await response.json())?.session ?? null);
      } catch { /* the lock simply waits for an identity */ }
    })();
  }, []);
  const load = async () => { const response = await fetch('/api/admin', { cache: 'no-store' }); if (response.ok) setPayload(await response.json()); else if (response.status === 401 || response.status === 403) setForbidden(true); }; useEffect(() => { void load(); }, []);
  const act = async (body: Record<string, string>) => { setBusy(body.action); const response = await fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok) setMessage(result.error); else { setMessage(result.message ?? (body.action === 'approve-document' ? 'Document approved for the next controlled accounting step.' : body.action === 'broadcast' ? 'Broadcast sent to the whole team.' : body.action === 'message-user' ? 'Message sent.' : body.action === 'run-attendance-sweep' ? 'Attendance sweep complete.' : 'Attendance record updated.')); await load(); } setBusy(null); };
  const showConnection = (service: string) => {
    if (service === 'Gmail') setMessage(payload?.integrations?.mail?.connected ? `${payload.integrations.mail.count} mailbox(es) connected through BKM Mail — ${payload.integrations.mail.google} Google, ${payload.integrations.mail.microsoft} Microsoft 365. Each employee connects their own account; no administrator can read it.` : 'No mailbox is connected. Employees connect their own Google or Microsoft 365 account from BKM Mail — BKM never sees or stores a password, and each mailbox stays private to the person who connected it.');
  };
  const integrations = payload?.integrations;
  if (forbidden) return <div className="flex min-h-screen items-center justify-center bg-canvas px-5"><div className="max-w-md rounded-2xl border border-line bg-white p-8 text-center shadow-panel"><ShieldCheck className="mx-auto text-navy" size={28} /><h1 className="mt-4 text-xl font-semibold text-navy">Administrator access required</h1><p className="mt-2 text-sm leading-6 text-slate-500">Sign in with an administrator account to use this command center.</p><a href="/" className="mt-5 inline-flex rounded-lg bg-navy px-4 py-2 text-xs font-bold text-white">Return to sign in</a></div></div>;
  if (!payload) return <AdminLoading />;
  const todayKey = payload.environment.today; const today = payload.attendance.records.filter((record) => record.date === todayKey); const checkedIn = today.filter((record) => record.checkIn); const late = today.filter((record) => record.status === 'Late'); const missingCheckout = today.filter((record) => record.checkIn && !record.checkOut && record.status !== 'Approved Leave'); const overdue = payload.snapshot.tasks.filter((task) => task.status !== 'Completed' && new Date(task.dueDate).getTime() < new Date(todayKey).getTime()).length; const accounting = payload.accounting; const hasExtraction = payload.document.id !== 'none' && Boolean(payload.document.filename); // payload.environment.today is already a Nairobi calendar date (YYYY-MM-DD);
  // appending +03:00 and reading it back shifted it a day in UTC builds.
  const displayDate = new Date(`${payload.environment.today}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (!self) return <AdminLoading />;
  return <AdminIdleLock session={self}><div className="min-h-screen bg-canvas"><AttendanceAlertToasts /><AccessRequestToasts /><AdminRail tab={tab} setTab={goTab} pendingCount={pending.length + pendingAccess} permissions={self?.permissions ?? []} /><div className="lg:pl-[236px]"><AdminHeader tab={tab} setTab={goTab} date={displayDate} pendingCount={pending.length + pendingAccess} /><main className="animate-page-in mx-auto max-w-[1240px] space-y-6 px-4 py-7 md:px-9 md:py-10">{message && <div className="flex items-start gap-2 rounded-xl border border-gold/30 bg-gold/10 px-4 py-3 text-xs font-semibold text-navy"><CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-700" />{message}<button type="button" onClick={() => setMessage('')} className="ml-auto text-slate-400"><X size={14} /></button></div>}<PartnerDashboardCards />{tab === 'people' && (openEmployeeId
        ? <EmployeeProfile userId={openEmployeeId} onBack={() => setOpenEmployeeId(null)} />
        : <div className="space-y-6">
            <EmployeeDirectory onOpenProfile={(id) => setOpenEmployeeId(id)} />
            <DepartmentPanel />
          </div>)}
      {tab === 'people' && <><StaffActivityBoard /><DesktopAlertsCard compact /><LeaveQueuePanel queue={payload.leave ?? { requests: [], canDecide: false }} busy={busy === 'decide-leave'} onDecide={async (id, decision, note) => { await act({ action: 'decide-leave', id, decision, note }); }} />{payload.compliance && <AttendanceCompliancePanel summary={payload.compliance} alerts={payload.attendanceAlerts ?? []} busy={busy === 'run-attendance-sweep'} onSweep={async () => { await act({ action: 'run-attendance-sweep' }); }} />}<div className="grid grid-cols-2 gap-3 xl:grid-cols-4"><Kpi label="Checked in" value={`${checkedIn.length}/${payload.snapshot.staff.length}`} detail="Physical check-ins today" icon={UserCheck} tone={missingCheckout.length ? 'amber' : 'teal'} /><Kpi label="Late arrivals" value={late.length} detail="After the grace period" icon={Clock3} tone={late.length ? 'amber' : 'teal'} /><Kpi label="Checkout pending" value={missingCheckout.length} detail="Still on the register" icon={ClipboardCheck} tone={missingCheckout.length ? 'amber' : 'teal'} /><Kpi label="Missing check-in" value={payload.missing.length} detail="Not yet seen today" icon={AlertTriangle} tone={payload.missing.length ? 'danger' : 'teal'} /></div><Card><SectionTitle eyebrow="People operations" title="Today’s attendance" detail={`Expected check-in ${payload.attendance.settings.expectedCheckIn} · grace period ${payload.attendance.settings.graceMinutes} minutes`} /><div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left"><thead className="border-b border-line text-[10px] uppercase tracking-[0.12em] text-slate-400"><tr><th className="py-3">Staff member</th><th className="py-3">Status</th><th className="py-3">Check-in</th><th className="py-3">Check-out</th><th className="py-3" /></tr></thead><tbody className="divide-y divide-line">{payload.snapshot.staff.map((member) => {
                const record = today.find((item) => item.staffId === member.id);
                // Only a stored check-in time counts as evidence of attendance.
                // A missing row is shown as missing, never as a status.
                const checkedIn = Boolean(record?.checkIn);
                const status = checkedIn ? (record?.status ?? 'Present') : null;
                return <tr key={member.id}><td className="py-3 text-xs font-semibold text-navy">{member.name}<span className="ml-2 text-[10px] font-normal text-slate-400">{member.role}</span></td><td className="py-3">{status ? <Badge tone={status === 'Present' || status === 'Remote Work' ? 'teal' : status === 'Approved Leave' ? 'neutral' : status === 'Late' ? 'amber' : 'danger'}>{status}</Badge> : <span className="text-[10px] font-semibold text-slate-400">No check-in today</span>}</td><td className="py-3 text-xs tabular text-slate-600">{record?.checkIn ?? '—'}</td><td className="py-3 text-xs tabular text-slate-600">{record?.checkOut ?? '—'}</td><td className="py-3 text-right">{!checkedIn ? <button disabled={busy === 'attendance'} onClick={() => act({ action: 'attendance', mode: 'check-in', staffId: member.id, note: 'Checked in from admin dashboard' })} className="rounded-lg bg-navy px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-navy/90">Record check-in</button> : record?.checkOut ? <span className="text-[10px] text-slate-400">{record.note ?? `Closed at ${record.checkOut}`}</span> : status !== 'Approved Leave' ? <button disabled={busy === 'attendance'} onClick={() => act({ action: 'attendance', mode: 'check-out', staffId: member.id })} className="rounded-lg border border-line px-2.5 py-1.5 text-[10px] font-bold text-slate-600 hover:border-gold">Check out</button> : <span className="text-[10px] text-slate-400">On leave</span>}</td></tr>;
              })}</tbody></table></div></Card><Card><div className="flex flex-wrap items-center justify-between gap-4"><div><div className="eyebrow">Full workspace</div><h3 className="mt-1 text-sm font-semibold text-navy">People and attendance desk</h3><p className="mt-1 text-xs text-slate-500">The complete staff directory, capacity view and daily attendance register.</p></div><a href="/admin/people" className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-[11px] font-bold text-white transition hover:bg-navy/90">Open people workspace <ArrowRight size={13} /></a></div></Card></>}{tab === 'operations' && opsView === 'comms' && <div className="space-y-6">{/* WhatsApp was removed on instruction: the firm's notifications now arrive on the
              phone through the app itself, so a second channel with its own provider,
              numbers and verification was carrying no weight. */}
<BroadcastMessagesPanel payload={payload} onAction={act} /><Card><div className="flex flex-wrap items-center justify-between gap-4"><div><div className="eyebrow">Full workspace</div><h3 className="mt-1 text-sm font-semibold text-navy">Communications desk</h3><p className="mt-1 text-xs text-slate-500">Private conversations, company announcements and the full message history.</p></div><a href="/admin/communications" className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-[11px] font-bold text-white transition hover:bg-navy/90">Open communications workspace <ArrowRight size={13} /></a></div></Card></div>}{tab === 'ai' && <AdminAiHub payload={payload} onAction={act} />}{tab === 'operations' && (
        <div className="mb-2 flex w-fit items-stretch border border-line-strong bg-white shadow-[var(--lift-1)]">
          {([['finance', 'Finance'], ['comms', 'Communications']] as Array<['finance' | 'comms', string]>).map(([id, label], index) => (
            <button
              key={id}
              type="button"
              onClick={() => setOpsView(id)}
              className={`relative px-5 py-2 text-[10.5px] font-semibold uppercase tracking-[0.13em] transition-colors duration-150 ${index ? 'border-l border-line-strong' : ''} ${opsView === id ? 'bg-navy text-white' : 'text-slate-500 hover:bg-canvas hover:text-navy'}`}
            >
              {label}
              {opsView === id && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-gold" />}
            </button>
          ))}
        </div>
      )}
      {tab === 'operations' && opsView === 'finance' && <div className="space-y-6"><div className="grid grid-cols-1 gap-6 xl:grid-cols-[0.9fr_1.1fr]"><Card><SectionTitle eyebrow="Financial overview" title="Can we trust the numbers?" detail="A quick view for decision-makers—not an accounting system screen." action={<Badge tone={accounting.balanceSheet.balanced ? 'teal' : 'danger'}>{accounting.balanceSheet.balanced ? 'Balanced' : 'Review needed'}</Badge>} /><div className="grid grid-cols-2 gap-4 sm:grid-cols-4"><Stat label="Revenue" value={accounting.incomeStatement.revenue} /><Stat label="Expenses" value={accounting.incomeStatement.expenses} /><Stat label="Net profit" value={accounting.incomeStatement.netProfit} /><Stat label="Assets" value={accounting.balanceSheet.assets} /></div><div className="mt-5 rounded-xl bg-canvas p-4 text-xs leading-5 text-slate-600">The trial balance check is <span className="font-bold text-emerald-700">{accounting.balanceSheet.balanced ? 'passing' : 'not passing'}</span>. Open the main workspace for account-by-account detail.</div></Card><Card><SectionTitle eyebrow="Document review" title={hasExtraction ? 'Review extracted bank statement' : 'No evidence awaiting review'} detail={hasExtraction ? 'Approve only after a person checks the source document.' : 'Upload a client document in the work assistant and its extraction appears here for approval.'} action={<Badge tone={!hasExtraction ? 'neutral' : payload.document.status === 'Approved' ? 'teal' : 'amber'}>{hasExtraction ? (payload.document.status === 'Approved' ? 'Approved' : `${payload.document.status} · awaiting approval`) : 'Nothing queued'}</Badge>} /><p className="text-sm leading-6 text-slate-600">{payload.document.summary}</p>{hasExtraction ? <><div className="mt-4 rounded-xl border border-line bg-canvas p-4 text-xs leading-5 text-slate-600">{payload.document.unusualItems[0] ?? 'No unusual items were flagged during extraction.'}</div><div className="mt-4 flex items-center justify-end border-t border-line pt-4">{payload.document.status !== 'Approved' && <button onClick={() => act({ action: 'approve-document' })} className="flex items-center gap-1.5 rounded-lg bg-navy px-3 py-2 text-xs font-bold text-white"><Check size={13} /> Approve extraction</button>}</div></> : <a href="/" className="mt-4 flex items-center justify-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs font-bold text-navy transition hover:border-gold">Open the work assistant <ArrowRight size={13} /></a>}</Card></div><Card><div className="flex flex-wrap items-center justify-between gap-4"><div><div className="eyebrow">Full workspace</div><h3 className="mt-1 text-sm font-semibold text-navy">Financial control desk</h3><p className="mt-1 text-xs text-slate-500">Account-by-account general ledger, period exports and the complete financial record.</p></div><a href="/admin/finance" className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-[11px] font-bold text-white transition hover:bg-navy/90">Open financial workspace <ArrowRight size={13} /></a></div></Card></div>}{tab === 'bridge' && ((self?.permissions ?? []).includes('manage_system_bridge')
        ? <BridgeWorkspace />
        : <Card>
            <SectionTitle
              eyebrow="Restricted"
              title="The system bridge is not open to this account"
              detail="It holds the key that lets the partner system take a copy of this database, so it is granted to named people rather than to administrators generally. Ask the Managing Partner to grant it in Team & access if you need it."
            />
          </Card>)}{tab === 'team' && <><AccessPermissionsWorkspace />
      <AdminUserControls embedded /></>}{tab === 'team' && <div className="space-y-6"><AdminSeatPanel /><AccessRequestConsole /><UserManagementPanel payload={payload} onAction={act} /><MailStatusPanel /><AuditTrailPanel payload={payload} /><AdminControlPanel payload={payload} onAction={act} /></div>}</main></div><ApprovalToasts /></div></AdminIdleLock>;
}


function broadcastStamp(value?: string) { if (!value) return ''; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
function BroadcastMessagesPanel({ payload, onAction }: { payload: AdminPayload; onAction: (body: Record<string, string>) => Promise<void> }) {
  const [audience, setAudience] = useState('all'); const [body, setBody] = useState(''); const [sending, setSending] = useState(false); const [notice, setNotice] = useState(''); const [error, setError] = useState(''); const [history, setHistory] = useState<Array<{ id: string; senderName: string; body: string; createdAt: string }>>([]);
  const load = async () => { try { const response = await fetch('/api/messages', { cache: 'no-store' }); if (!response.ok) return; const data = await response.json() as { broadcasts?: Array<{ id: string; senderName: string; body: string; createdAt: string }>; messages?: Array<{ id: string; senderName: string; recipientId?: string; body: string; createdAt: string }> }; const own = (data.messages ?? []).filter((message) => message.recipientId === 'all').map((message) => ({ id: message.id, senderName: message.senderName, body: message.body, createdAt: message.createdAt })); const seen = new Set<string>(); const merged = [...(data.broadcasts ?? []), ...own].filter((item) => { if (seen.has(item.id)) return false; seen.add(item.id); return true; }); setHistory(merged.slice(0, 6)); } catch { /* keep the last known list */ } };
  useEffect(() => { void load(); }, []);
  const send = async () => { if (!body.trim()) return; setSending(true); try { const response = await fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: audience === 'all' ? 'broadcast' : 'message-user', recipientId: audience, body }) }); const result = await response.json(); if (!response.ok) { setNotice(''); setError(String(result.error ?? 'The message could not be sent.')); } else { setError(''); setBody(''); setNotice(audience === 'all' ? "Broadcast sent. It pops up on everyone's workspace now." : 'Message sent.'); } } catch { setNotice(''); setError('Unable to reach the server. Please try again.'); } setSending(false); void load(); };
  return <Card><SectionTitle eyebrow="Company announcements" title="Broadcast messages" detail="Send one message to the whole team — it appears as a pop-up on every workspace within moments." action={<Badge tone="teal">Live delivery</Badge>} /><div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.1fr_0.9fr]"><div><div className="flex flex-wrap items-center gap-2"><select value={audience} onChange={(event) => setAudience(event.target.value)} className="h-9 rounded-md border border-line bg-white px-3 text-xs outline-none focus:border-gold"><option value="all">All users · everyone in the workspace</option>{payload.users.filter((user) => user.active).map((user) => <option key={user.account} value={user.account}>{user.name} · {user.role}</option>)}</select><span className="text-[10px] text-slate-400">Broadcast to everyone or speak privately with one user</span></div><textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write the announcement the team should see…" className="mt-3 min-h-[110px] w-full rounded-md border border-line p-3 text-xs leading-5 outline-none focus:border-gold" /><div className="mt-3 flex items-center gap-3"><button type="button" disabled={sending || !body.trim()} onClick={() => void send()} className="flex items-center gap-2 rounded-lg bg-navy px-4 py-2.5 text-[11px] font-bold text-white transition hover:bg-navy/90 disabled:opacity-50"><Pencil size={13} /> {audience === 'all' ? 'Send broadcast' : 'Send message'}</button>{notice && <span className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700"><CheckCircle2 size={13} /> {notice}</span>}{error && <span className="text-[11px] font-semibold text-red-700">{error}</span>}</div></div><div><div className="text-[10px] font-bold uppercase tracking-[0.13em] text-slate-400">Recent broadcasts</div><div className="mt-3 space-y-2">{history.length ? history.map((item) => <div key={item.id} className="rounded-lg border border-line bg-canvas/60 px-3 py-2.5"><div className="flex items-center justify-between gap-2 text-[10px] font-bold text-navy"><span>{item.senderName}</span><span className="text-slate-400">{broadcastStamp(item.createdAt)}</span></div><div className="mt-1 text-[11px] leading-4 text-slate-600">{item.body}</div></div>) : <div className="rounded-lg bg-canvas p-4 text-[11px] leading-5 text-slate-500">No broadcasts yet. Sent broadcasts stay here and pop up on everyone's workspace through the company broadcast panel.</div>}</div></div></div></Card>;
}

function UserManagementPanel({ payload, onAction }: { payload: AdminPayload; onAction: (body: Record<string, string>) => Promise<void> }) {
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [role, setRole] = useState('Audit Associate'); const [permissions, setPermissions] = useState<string[]>(['view_dashboard', 'manage_tasks', 'use_assistant', 'send_messages', 'manage_documents']);
  const toggle = (id: string) => setPermissions((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const create = async () => { if (!name.trim() || !email.trim()) return; await onAction({ action: 'create-user', name, email, role, permissions: JSON.stringify(permissions) }); setName(''); setEmail(''); };
  return <Card><SectionTitle eyebrow="People and access" title="Add a user and choose what they can do" detail="Only administrators can create accounts or change permissions. Start with the minimum access each person needs." action={<div className="flex flex-wrap items-center gap-2"><a href="/admin/users" className="rounded-lg border border-navy/15 px-3 py-2 text-[11px] font-bold text-navy transition hover:border-gold hover:bg-gold/10">Passwords &amp; ownership transfer</a><Badge tone="teal">Admin only</Badge></div>} /><div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr_180px_auto]"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" className="h-10 rounded-lg border border-line px-3 text-xs outline-none focus:border-gold" /><input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Work email" type="email" className="h-10 rounded-lg border border-line px-3 text-xs outline-none focus:border-gold" /><select value={role} onChange={(e) => setRole(e.target.value)} className="h-10 rounded-lg border border-line bg-white px-3 text-xs text-navy"><option>Audit Manager</option><option>Senior Auditor</option><option>Audit Associate</option><option>Finance Lead</option><option>Viewer</option></select><button type="button" onClick={() => void create()} className="h-10 rounded-lg bg-navy px-4 text-xs font-bold text-white hover:bg-navy/90">Add user</button></div><div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">{permissionOptions.map(([id, label]) => <label key={id} className="flex items-center gap-2 rounded-lg border border-line bg-canvas/60 px-3 py-2 text-[11px] font-semibold text-slate-600"><input type="checkbox" checked={permissions.includes(id)} onChange={() => toggle(id)} className="accent-[#111743]" />{label}</label>)}</div><div className="mt-5 overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs"><thead className="border-b border-line text-[10px] uppercase tracking-[0.1em] text-slate-400"><tr><th className="py-2">User</th><th className="py-2">Role</th><th className="py-2">Access granted</th><th className="py-2">Status</th></tr></thead><tbody className="divide-y divide-line">{payload.users.map((user) => <tr key={user.account}><td className="py-3 font-semibold text-navy">{user.name}<span className="ml-2 font-normal text-slate-400">{user.email}</span></td><td className="py-3 text-slate-600">{user.role}</td><td className="py-3 text-slate-600">{user.isAdmin ? 'All permissions' : user.permissions.length ? `${user.permissions.length} permissions` : 'Role-based access'}</td><td className="py-3"><Badge tone={user.active ? 'teal' : 'danger'}>{user.active ? 'Active' : 'Disabled'}</Badge></td></tr>)}</tbody></table></div></Card>;
}
function MailStatusPanel() {
  const [data, setData] = useState<{ staff: Array<{ staffId: string; name: string; role: string; status: 'none' | 'connected' | 'error' | 'revoked'; providers: string[]; lastError: string | null }>; summary: { staff: number; connected: number; needsReconnect: number; notConnected: number }; visibility: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/admin/mail-status', { cache: 'no-store' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) { if (!cancelled) setError(payload.error ?? 'Mail status could not be loaded.'); return; }
        if (!cancelled) setData(payload);
      } catch {
        if (!cancelled) setError('Mail status could not be loaded.');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const tone = (status: string) => status === 'connected' ? 'teal' : status === 'error' ? 'amber' : 'neutral';
  const label = (status: string) => status === 'connected' ? 'Connected' : status === 'error' ? 'Needs reconnect' : status === 'revoked' ? 'Disconnected' : 'Not connected';

  return <Card><SectionTitle eyebrow="Communication" title="Staff mailboxes" detail="Whether each person has connected their own Gmail or Microsoft 365 mailbox. Status only — an administrator cannot read anyone's address, mail or attachments from here." action={data ? <div className="flex flex-wrap items-center gap-2"><Badge tone="teal">{data.summary.connected} connected</Badge>{data.summary.needsReconnect > 0 && <Badge tone="amber">{data.summary.needsReconnect} need reconnect</Badge>}<Badge tone="neutral">{data.summary.notConnected} not connected</Badge></div> : null} />
    {error ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div> : !data ? <div className="rounded-lg bg-canvas p-4 text-xs text-slate-500">Loading mailbox status…</div> : <>
      <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-xs"><thead className="border-b border-line text-[10px] uppercase tracking-[0.1em] text-slate-400"><tr><th className="py-2">Employee</th><th className="py-2">Role</th><th className="py-2">Mailbox</th><th className="py-2">Status</th></tr></thead><tbody className="divide-y divide-line">
        {data.staff.map((row) => <tr key={row.staffId}>
          <td className="py-3 font-semibold text-navy">{row.name}</td>
          <td className="py-3 text-slate-600">{row.role}</td>
          <td className="py-3 text-slate-600">{row.providers.length ? row.providers.map((provider) => provider === 'google' ? 'Google' : 'Microsoft 365').join(', ') : <span className="text-slate-400">—</span>}</td>
          <td className="py-3"><Badge tone={tone(row.status)}>{label(row.status)}</Badge></td>
        </tr>)}
      </tbody></table></div>
      <p className="mt-4 rounded-lg border border-line bg-canvas/60 p-3 text-[11px] leading-5 text-slate-500">{data.visibility} An employee reconnects from their own Mail screen in a few seconds; nothing here lets an administrator act on their behalf.</p>
    </>}
  </Card>;
}

function AuditTrailPanel({ payload }: { payload: AdminPayload }) { return <Card><SectionTitle eyebrow="Governance" title="Role-based audit trail" detail="Every important sign-in, attendance action, assignment, message and access change is recorded with the actor’s role." action={<Badge tone="neutral">{payload.audit.length} events</Badge>} /><div className="max-h-[360px] space-y-2 overflow-y-auto pr-1">{payload.audit.length ? payload.audit.map((event) => <div key={event.id} className="flex gap-3 rounded-lg border border-line bg-canvas/50 p-3"><span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${event.severity === 'security' ? 'bg-red-500' : event.severity === 'change' ? 'bg-gold' : 'bg-emerald-500'}`} /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2 text-[10px]"><span className="font-bold text-navy">{event.actorName} · {event.actorRole}</span><span className="text-slate-400">{new Date(event.timestamp).toLocaleTimeString()}</span></div><div className="mt-1 text-xs text-slate-600"><span className="font-semibold">{event.action.replaceAll('_', ' ')}</span> · {event.detail}</div></div></div>) : <div className="rounded-lg bg-canvas p-4 text-xs text-slate-500">No events have been recorded in this session yet.</div>}</div></Card>; }

function AdminControlPanel({ payload, onAction }: { payload: AdminPayload; onAction: (body: Record<string, string>) => Promise<void> }) {
  const [staffId, setStaffId] = useState(payload.snapshot.staff[0]?.id ?? ''); const [taskId, setTaskId] = useState(payload.snapshot.tasks[0]?.id ?? ''); const [recipientId, setRecipientId] = useState('all'); const [body, setBody] = useState(''); const [notice, setNotice] = useState('');
  const send = async () => { if (!body.trim()) return; await onAction({ action: recipientId === 'all' ? 'broadcast' : 'message-user', recipientId, body }); setBody(''); setNotice('Alert sent to the selected audience.'); };
  return <Card><SectionTitle eyebrow="Administrator controls" title="Run the team from one place" detail="The administrator can remove access, assign work and send alerts. Every action is recorded in the audit trail." action={<Badge tone="danger">Admin only</Badge>} /><div className="grid grid-cols-1 gap-4 xl:grid-cols-3"><div className="rounded-xl border border-line bg-canvas/60 p-4"><div className="flex items-center gap-2 text-sm font-semibold text-navy"><UserMinus size={16} /> User access</div><p className="mt-2 text-xs leading-5 text-slate-500">Remove a user from the workspace. Their open tasks become unassigned for reassignment.</p><select value={staffId} onChange={(event) => setStaffId(event.target.value)} className="mt-4 h-10 w-full border border-line bg-white px-3 text-xs"><option value="">Choose a user</option>{payload.snapshot.staff.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}</select><button disabled={!staffId} onClick={() => { if (window.confirm('Remove this user from the workspace?')) void onAction({ action: 'remove-user', staffId }); }} className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-40"><UserMinus size={13} /> Remove user</button></div><div className="rounded-xl border border-line bg-canvas/60 p-4"><div className="flex items-center gap-2 text-sm font-semibold text-navy"><ClipboardCheck size={16} /> Send a task</div><p className="mt-2 text-xs leading-5 text-slate-500">Reassign an existing work item to any active user.</p><select value={taskId} onChange={(event) => setTaskId(event.target.value)} className="mt-4 h-10 w-full border border-line bg-white px-3 text-xs"><option value="">Choose a task</option>{payload.snapshot.tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}</select><select value={staffId} onChange={(event) => setStaffId(event.target.value)} className="mt-2 h-10 w-full border border-line bg-white px-3 text-xs"><option value="">Assign to…</option>{payload.snapshot.staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select><button disabled={!taskId || !staffId} onClick={async () => { await onAction({ action: 'assign-task', taskId, staffId }); setNotice('Task assigned to the selected user.'); }} className="mt-2 w-full rounded-lg bg-navy px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Assign task</button></div><div className="rounded-xl border border-line bg-canvas/60 p-4"><div className="flex items-center gap-2 text-sm font-semibold text-navy"><MessageSquare size={16} /> Send an alert</div><p className="mt-2 text-xs leading-5 text-slate-500">Broadcast to everyone or speak privately with one user.</p><select value={recipientId} onChange={(event) => setRecipientId(event.target.value)} className="mt-4 h-10 w-full border border-line bg-white px-3 text-xs"><option value="all">All users</option>{payload.snapshot.staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select><textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write an internal alert…" className="mt-2 min-h-20 w-full resize-none border border-line bg-white p-3 text-xs outline-none focus:border-gold" /><button disabled={!body.trim()} onClick={() => void send()} className="mt-2 w-full rounded-lg bg-gold px-3 py-2 text-xs font-bold text-navy disabled:opacity-40">Send message</button>{notice && <div className="mt-2 text-[10px] font-semibold text-emerald-700">{notice}</div>}</div></div></Card>;
}

// Figures in the finance card: same engraved treatment as the KPI row, one
// size down, so the four numbers read as a statement rather than a dashboard.
function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="border-t border-line-strong/70 pt-3">
      <div className="text-[9.5px] font-semibold uppercase tracking-[0.16em] text-slate-400">{label}</div>
      <div className="mt-2 font-display text-[26px] font-normal leading-none tracking-[-0.02em] tabular text-navy">{value.toLocaleString('en-KE')}</div>
    </div>
  );
}
// A line in the morning brief. The icon is a hairline glyph on the paper, and
// the state is carried by a coloured rule on the left edge — the same rule
// language as the KPI cards, at a different weight.
function Issue({ icon: Icon, title, detail, tone }: { icon: typeof UsersRound; title: string; detail: string; tone: 'teal' | 'amber' | 'danger' }) {
  const rule = { teal: 'bg-teal-600/60', amber: 'bg-amber-600/60', danger: 'bg-danger/60' }[tone];
  const ink = { teal: 'text-teal-700', amber: 'text-amber-700', danger: 'text-danger' }[tone];
  return (
    <div className="flex gap-3.5 border-b border-line pb-4 last:border-0 last:pb-0">
      <span className={`mt-1 h-[calc(100%-0.5rem)] w-[2px] shrink-0 self-stretch ${rule}`} aria-hidden />
      <Icon size={15} strokeWidth={1.5} className={`mt-[3px] shrink-0 ${ink} opacity-80`} />
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-navy">{title}</div>
        <div className="mt-1 text-[11.5px] leading-[1.6] text-slate-500">{detail}</div>
      </div>
    </div>
  );
}
