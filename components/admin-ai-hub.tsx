'use client';

import { useState } from 'react';
import { ArrowUpRight, BrainCircuit, FileText, Mail, Sparkles, Radar, ShieldCheck } from 'lucide-react';
import AdminAiCopilot from './admin-ai-copilot';
import { AiTriagePanel } from './admin-command-center';

/**
 * The AI section of the administrator's console.
 *
 * The firm runs four different assistants — the console copilot, the inbound
 * mail reader, the work assistant and the AgentPlus link — and until now each
 * one lived somewhere different: the copilot and triage buried halfway down the
 * Communications tab, the other two only reachable by leaving the console
 * entirely. Finding them depended on remembering where they were.
 *
 * This is one place with its own sidebar. The rail lists every assistant by
 * what it does, not by its internal name, and each row states plainly whether
 * it answers here or opens the full workspace. Nothing new was built behind
 * these rows — every one of them already worked; they simply had no front door.
 */

type HubId = 'copilot' | 'triage' | 'mail' | 'writer' | 'agent';

type HubEntry = {
  id: HubId;
  label: string;
  blurb: string;
  icon: React.ComponentType<{ size?: number | string; className?: string }>;
  /** Where the "open the full workspace" action goes, if this one lives elsewhere. */
  href?: string;
  hrefLabel?: string;
};

const ENTRIES: HubEntry[] = [
  {
    id: 'copilot',
    label: 'Console copilot',
    blurb: 'Ask about attendance, approvals, tasks and system health',
    icon: BrainCircuit,
  },
  {
    id: 'triage',
    label: 'Message triage',
    blurb: 'Inbound alerts read, ranked and drafted for your approval',
    icon: ShieldCheck,
  },
  {
    id: 'mail',
    label: 'Mail assistant',
    blurb: 'Reads the shared inbox, summarises and drafts replies',
    icon: Mail,
    href: '/mail',
    hrefLabel: 'Open mail workspace',
  },
  {
    id: 'writer',
    label: 'Work assistant',
    blurb: 'Proposals, quotations and invoices with a client brief',
    icon: FileText,
    href: '/assistant',
    hrefLabel: 'Open work assistant',
  },
  {
    id: 'agent',
    label: 'AgentPlus link',
    blurb: 'The monitoring agent that reports into this console',
    icon: Radar,
    href: '/agent',
    hrefLabel: 'Open agent workspace',
  },
];

export default function AdminAiHub({
  payload,
  onAction,
}: {
  payload: { aiTriage: Array<{ id: string; alertId: string; channel: string; senderName: string; subject?: string; message: string; priority: 'Urgent' | 'High' | 'Normal' | 'Low'; summary: string; reasoning: string; suggestedReply: string; status: 'Needs approval' | 'Approved' | 'Rejected'; demo: boolean; createdAt: string }> };
  onAction: (body: Record<string, string>) => Promise<void>;
}) {
  const [active, setActive] = useState<HubId>('copilot');
  const current = ENTRIES.find((entry) => entry.id === active) ?? ENTRIES[0];
  const waiting = payload.aiTriage.filter((item) => item.status === 'Needs approval').length;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[212px_minmax(0,1fr)] lg:gap-8">
      {/* The section's own rail: flat rows, hairline separated, gold marker on
          the active one. It scrolls sideways on a phone rather than stacking
          into five full-width blocks. */}
      <nav
        aria-label="AI assistants"
        className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-2 lg:mx-0 lg:flex-col lg:gap-0 lg:overflow-visible lg:px-0 lg:pb-0"
      >
        <div className="hidden px-3 pb-2 text-[9.5px] font-semibold uppercase tracking-[0.2em] text-slate-400 lg:block">
          Assistants
        </div>
        {ENTRIES.map((entry) => {
          const isActive = entry.id === active;
          const Icon = entry.icon;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => setActive(entry.id)}
              aria-current={isActive ? 'true' : undefined}
              className={`relative flex shrink-0 items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-left transition-colors duration-150 lg:w-full ${
                isActive
                  ? 'bg-white text-navy shadow-[var(--lift-1)] lg:border lg:border-line'
                  : 'text-slate-500 hover:bg-white/70 hover:text-navy'
              }`}
            >
              <span
                className={`absolute left-0 top-1/2 hidden h-4 w-[2px] -translate-y-1/2 rounded-r bg-gold transition-opacity lg:block ${
                  isActive ? 'opacity-100' : 'opacity-0'
                }`}
              />
              <Icon size={14} className={isActive ? 'text-navy' : 'text-slate-400'} />
              <span className="flex-1 whitespace-nowrap text-[12.5px] font-medium lg:whitespace-normal">{entry.label}</span>
              {entry.id === 'triage' && waiting > 0 && (
                <span className="flex min-w-[18px] items-center justify-center rounded-full bg-gold px-1.5 py-[1px] text-[10px] font-semibold tabular text-navy-deep">
                  {waiting > 9 ? '9+' : waiting}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[9.5px] font-semibold uppercase tracking-[0.2em] text-gold">
              <Sparkles size={11} /> AI assistant
            </div>
            <h2 className="mt-1.5 font-display text-[21px] leading-[1.15] tracking-[-0.01em] text-navy">{current.label}</h2>
            <p className="mt-1 max-w-[62ch] text-[12px] leading-5 text-slate-500">{current.blurb}</p>
          </div>
          {current.href && (
            <a
              href={current.href}
              className="flex items-center gap-1.5 border border-navy bg-navy px-3.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-navy-deep"
            >
              {current.hrefLabel} <ArrowUpRight size={12} />
            </a>
          )}
        </div>

        <div className="pt-5">
          {active === 'copilot' && <AdminAiCopilot />}
          {active === 'triage' && <AiTriagePanel items={payload.aiTriage} onAction={onAction} />}
          {(active === 'mail' || active === 'writer' || active === 'agent') && (
            <div className="border border-line bg-canvas/50 p-6">
              <p className="max-w-[64ch] text-[12.5px] leading-6 text-slate-600">
                {current.id === 'mail'
                  ? 'The mail assistant reads every message that lands in the shared inbox, works out who wrote in and what they want, and drafts the reply. It never sends on its own — a draft only leaves the building once a person confirms it.'
                  : current.id === 'writer'
                    ? 'The work assistant reads your brief and produces the proposal, quotation or invoice, then hands it to the mail assistant so it can be sent with the document attached.'
                    : 'The AgentPlus agent watches the bridge between this system and the accounting platform, and reports anything that stops moving.'}
              </p>
              <a
                href={current.href ?? '/'}
                className="mt-5 inline-flex items-center gap-2 border border-navy/15 bg-white px-4 py-2 text-[11.5px] font-semibold text-navy transition hover:border-gold hover:bg-gold/10"
              >
                {current.hrefLabel} <ArrowUpRight size={13} />
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
