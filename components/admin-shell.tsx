'use client';

import type React from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { ADMIN_TABS, type AdminTabId } from '@/lib/admin-tabs';
import NotificationCenter from './notification-center';

/**
 * The frame the administrator works inside.
 *
 * The brief moved twice. The first shell opened with a full-width navy slab —
 * accurate, and far too loud. The second was quiet but flat: system fonts,
 * pastel icon chips, white on white. This one is the third position, and the
 * one worth keeping: calm in structure, premium in finish.
 *
 * What makes it read premium without raising its voice:
 *   - a deep sea-navy rail against a warm paper canvas, so the frame has a
 *     tonal anchor and the content reads as printed pages laid on a desk
 *   - a serif masthead (Newsreader) over an Inter working face: the pairing is
 *     most of the difference between "internal tool" and "considered product"
 *   - one gold hairline as the only ornament, used as a marker rather than a fill
 *   - elevation built from a hairline plus a long, soft shadow, not a single blur
 *   - figures set in tabular numerals with tight tracking, so numbers scan
 *
 * Structure is unchanged: four sections, everything that needs acting on
 * appears in the page body rather than the frame.
 */
export function AdminRail({ tab, setTab, pendingCount, permissions = [] }: {
  tab: AdminTabId;
  setTab: (tab: AdminTabId) => void;
  pendingCount: number;
  /**
   * What this person holds. Used to keep sections they cannot enter out of the
   * rail entirely — a section that opens onto "ask your manager" is a worse
   * answer than one that was never offered. Defaults to empty, which hides the
   * restricted sections rather than showing them.
   */
  permissions?: string[];
}) {
  const visibleTabs = ADMIN_TABS.filter((item) => item.id !== 'bridge' || permissions.includes('manage_system_bridge'));
  return (
    <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-[236px] lg:flex-col bg-navy-deep text-white">
      {/* The brand sits on its own paper block, the way a letterhead does. */}
      <div className="flex h-[80px] items-center bg-white px-5">
        <img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="h-auto w-[132px]" />
      </div>
      <div className="h-px w-full bg-gradient-to-r from-gold/80 via-gold/30 to-transparent" />

      <div className="px-6 pb-3 pt-7">
        <div className="text-[9.5px] font-semibold uppercase tracking-[0.22em] text-white/35">Administrator</div>
      </div>

      <nav className="flex-1 space-y-1 px-3">
        {visibleTabs.map((item) => {
          const active = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`group relative flex w-full items-center gap-3 rounded-[7px] px-3.5 py-2.5 text-left text-[12.5px] transition-colors duration-150 ${
                active ? 'bg-white/[0.07] font-medium text-white' : 'text-white/55 hover:bg-white/[0.04] hover:text-white/85'
              }`}
            >
              {/* The active marker is a gold rule on the rail's edge, not a filled pill. */}
              <span
                className={`absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r bg-gold transition-opacity duration-150 ${
                  active ? 'opacity-100' : 'opacity-0'
                }`}
              />
              <span className="flex-1">{item.label}</span>
              {item.id === 'team' && pendingCount > 0 && (
                <span className="flex min-w-[19px] items-center justify-center rounded-full bg-gold px-1.5 py-[1px] text-[10px] font-semibold tabular text-navy-deep">
                  {pendingCount > 9 ? '9+' : pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/[0.08] p-4">
        <a
          href="/"
          className="flex items-center gap-2 rounded-[7px] px-3 py-2 text-[11.5px] text-white/50 transition-colors hover:bg-white/[0.04] hover:text-white/80"
        >
          <ArrowRight size={13} /> Back to workspace
        </a>
        <div className="mt-3 px-3 text-[9.5px] uppercase leading-4 tracking-[0.16em] text-white/25">
          BKM Associates<br />Internal records
        </div>
      </div>
    </aside>
  );
}

/**
 * The masthead: one line of identity, one line of context, one action.
 * No greeting paragraph, no KPI strip, no colour flood — the page tells the story.
 */
export function AdminHeader({ tab, setTab, date, pendingCount }: {
  tab: AdminTabId;
  setTab: (tab: AdminTabId) => void;
  date: string;
  pendingCount: number;
}) {
  const current = ADMIN_TABS.find((item) => item.id === tab) ?? ADMIN_TABS[0];
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-canvas/85 backdrop-blur-md supports-[backdrop-filter]:bg-canvas/70">
      <div className="mx-auto max-w-[1240px] px-5 md:px-9">
        <div className="flex h-[80px] items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <a href="/" className="lg:hidden"><img src="/brand/bkm-logo.png" alt="BKM" className="h-auto w-[104px]" /></a>
            <div>
              <h1 className="font-display text-[26px] font-normal leading-none tracking-[-0.015em] text-navy">{current.label}</h1>
              <p className="mt-1.5 hidden text-[11px] tracking-[0.01em] text-slate-500 sm:block">
                {current.blurb}<span className="mx-2 text-line-strong">/</span>{date}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => setTab('team')}
                className="hidden items-center gap-1.5 border border-line-strong bg-white px-3 py-1.5 text-[11px] font-medium text-navy shadow-[var(--lift-1)] transition hover:border-gold sm:flex"
              >
                <ShieldCheck size={12} className="text-gold" /> {pendingCount} awaiting you
              </button>
            )}
            <NotificationCenter />
            <span className="hidden items-center gap-1.5 text-[10.5px] uppercase tracking-[0.14em] text-slate-400 md:flex">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-600" />
              </span>
              Live
            </span>
            <a
              href="/"
              className="border border-navy bg-navy px-3.5 py-1.5 text-[11px] font-medium text-white shadow-[var(--lift-1)] transition hover:bg-navy-deep"
            >
              Workspace
            </a>
          </div>
        </div>
      </div>
      {/* The tab strip only appears where the rail is hidden. */}
      <div className="border-t border-line lg:hidden">
        <div className="mx-auto flex max-w-[1240px] gap-1 overflow-x-auto px-3 py-2">
          {ADMIN_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`shrink-0 px-3 py-1.5 text-[11.5px] font-medium transition ${
                item.id === tab ? 'bg-navy text-white' : 'text-slate-500'
              }`}
            >
              {item.label}
              {item.id === 'team' && pendingCount > 0 && <span className="ml-1.5 text-gold">{pendingCount}</span>}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

/**
 * A titled block.
 *
 * White paper, a hairline border, one soft shadow beneath, and a gold rule that
 * draws itself along the top edge. That rule is the only decoration: it gives
 * every card a shared "identity line" without tinting anything, which is what
 * keeps a page of six cards from looking like six boxes.
 */
export function Section({ eyebrow, title, detail, action, children, className = '', chrome = true }: {
  eyebrow?: string;
  title: string;
  detail?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** `false` gives the paper without a heading block — for cards that bring
   *  their own title, so a title is never drawn twice. */
  chrome?: boolean;
}) {
  return (
    <section className={`group relative overflow-hidden border border-line bg-panel shadow-[var(--lift-1)] transition-shadow duration-300 hover:shadow-[var(--lift-2)] ${className}`}>
      <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-gold via-gold/45 to-transparent opacity-70 transition-opacity duration-300 group-hover:opacity-100" />
      <div className={chrome ? 'p-6 md:p-7' : 'p-5'}>
        {chrome && <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            {eyebrow && <div className="font-display text-[11px] italic tracking-[0.02em] text-gold">{eyebrow}</div>}
            <h2 className="mt-1.5 font-display text-[21px] leading-[1.15] tracking-[-0.01em] text-navy">{title}</h2>
            {detail && <p className="mt-2 max-w-2xl text-[12px] leading-[1.65] text-slate-500">{detail}</p>}
          </div>
          {action}
        </div>}
        {children}
      </div>
    </section>
  );
}

/**
 * A single figure, stated plainly — set like a printed figure: a hairline rule,
 * a label in small caps, then the number in tabular numerals. `hint` carries the
 * quiet comparison that makes a number mean something.
 */
export function Stat({ label, value, note, tone, hint }: {
  label: string;
  value: string | number;
  note?: string;
  tone?: 'default' | 'warn' | 'good';
  hint?: React.ReactNode;
}) {
  const colour = tone === 'warn' ? 'text-amber-700' : tone === 'good' ? 'text-teal-700' : 'text-navy';
  return (
    <div className="border-t border-line-strong/70 pt-3">
      <div className="text-[9.5px] font-semibold uppercase tracking-[0.16em] text-slate-400">{label}</div>
      <div className={`mt-2 font-display text-[30px] font-normal leading-none tracking-[-0.02em] tabular ${colour}`}>{value}</div>
      {(note || hint) && (
        <div className="mt-2 flex items-baseline gap-1.5 text-[11px] leading-4 text-slate-500">
          {note}{hint}
        </div>
      )}
    </div>
  );
}

/** The display serif, exposed for pages that want to set their own heading. */
export function Display({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <span className={`font-display tracking-[-0.01em] ${className}`}>{children}</span>;
}
