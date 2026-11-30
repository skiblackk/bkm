'use client';

import type React from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { ADMIN_TABS, type AdminTabId } from '@/lib/admin-tabs';

/**
 * The frame the administrator works inside.
 *
 * The previous shell opened with a full-width navy slab: a 36px greeting, a
 * paragraph, a reporting-date card, a live badge and six equally weighted tabs.
 * It was accurate and it was loud. This one says the same things quietly:
 *
 *   - one line of identity (who you are, which day it is)
 *   - one line of navigation, four sections instead of six
 *   - everything that needs acting on appears in the page body, not the frame
 *
 * The white rail stays: it keeps the brand mark and gives the page a fixed
 * edge, which is what makes a dense screen feel calm.
 */
export function AdminRail({ tab, setTab, pendingCount }: {
  tab: AdminTabId;
  setTab: (tab: AdminTabId) => void;
  pendingCount: number;
}) {
  const current = ADMIN_TABS.find((item) => item.id === tab) ?? ADMIN_TABS[0];
  return (
    <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-[228px] lg:flex-col lg:border-r lg:border-line lg:bg-white">
      <div className="flex h-[76px] items-center border-b border-line px-5">
        <img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="h-auto w-[136px]" />
      </div>

      <div className="px-5 pb-2 pt-5">
        <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Administrator</div>
      </div>

      <nav className="flex-1 space-y-0.5 px-3">
        {ADMIN_TABS.map((item) => {
          const active = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[12.5px] font-medium transition ${
                active ? 'bg-navy/[0.04] font-semibold text-navy' : 'text-slate-500 hover:bg-slate-50 hover:text-navy'
              }`}
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'bg-gold' : 'bg-transparent'}`} />
              <span className="flex-1">{item.label}</span>
              {item.id === 'team' && pendingCount > 0 && (
                <span className="flex min-w-[18px] items-center justify-center rounded-full bg-gold/15 px-1.5 py-0.5 text-[10px] font-bold text-navy">
                  {pendingCount > 9 ? '9+' : pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-line p-4">
        <a href="/" className="flex items-center gap-2 rounded-lg px-3 py-2 text-[11.5px] font-medium text-slate-500 transition hover:bg-slate-50 hover:text-navy">
          <ArrowRight size={13} /> Back to workspace
        </a>
        <div className="mt-2 px-3 text-[10px] leading-4 text-slate-400">BKM Associates<br />Internal records</div>
      </div>
    </aside>
  );
}

/**
 * The header: one line of identity, one line of navigation. No greeting
 * paragraph, no KPI strip, no colour flood — the page tells the story.
 */
export function AdminHeader({ tab, setTab, date, pendingCount }: {
  tab: AdminTabId;
  setTab: (tab: AdminTabId) => void;
  date: string;
  pendingCount: number;
}) {
  const current = ADMIN_TABS.find((item) => item.id === tab) ?? ADMIN_TABS[0];
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-white/95 backdrop-blur">
      <div className="mx-auto max-w-[1240px] px-5 md:px-8">
        <div className="flex h-[76px] items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <a href="/" className="lg:hidden"><img src="/brand/bkm-logo.png" alt="BKM" className="h-auto w-[104px]" /></a>
            <div>
              <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-navy">{current.label}</h1>
              <p className="mt-0.5 hidden text-[11.5px] text-slate-500 sm:block">{current.blurb} · {date}</p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => setTab('team')}
                className="hidden items-center gap-1.5 rounded-full bg-gold/15 px-3 py-1.5 text-[11px] font-semibold text-navy sm:flex"
              >
                <ShieldCheck size={12} /> {pendingCount} awaiting you
              </button>
            )}
            <span className="hidden items-center gap-1.5 text-[11px] text-slate-400 md:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Live
            </span>
            <a href="/" className="rounded-lg border border-line px-3 py-1.5 text-[11.5px] font-medium text-navy transition hover:border-gold">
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
              className={`shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-semibold transition ${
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

/** A titled block with generous air and no decorative border tricks. */
export function Section({ eyebrow, title, detail, action, children }: {
  eyebrow?: string;
  title: string;
  detail?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-white p-5 md:p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          {eyebrow && <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">{eyebrow}</div>}
          <h2 className="mt-1 text-[15px] font-semibold tracking-[-0.01em] text-navy">{title}</h2>
          {detail && <p className="mt-1 max-w-2xl text-[12px] leading-5 text-slate-500">{detail}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A single figure, stated plainly. Four of these, never twelve. */
export function Stat({ label, value, note, tone }: {
  label: string;
  value: string | number;
  note?: string;
  tone?: 'default' | 'warn' | 'good';
}) {
  const colour = tone === 'warn' ? 'text-amber-700' : tone === 'good' ? 'text-emerald-700' : 'text-navy';
  return (
    <div className="rounded-lg border border-line/70 bg-canvas/40 px-4 py-3">
      <div className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-slate-400">{label}</div>
      <div className={`mt-1.5 text-[22px] font-semibold leading-none tracking-[-0.02em] tabular ${colour}`}>{value}</div>
      {note && <div className="mt-1.5 text-[11px] leading-4 text-slate-500">{note}</div>}
    </div>
  );
}
