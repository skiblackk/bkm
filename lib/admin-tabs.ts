/**
 * The command centre's sections, in one place.
 *
 * Four sections rather than six. The old bar had Overview, People, Communications,
 * Finance, User management and Access side by side, which read as six equally
 * urgent things. Nothing was removed — users and access now sit together under
 * Team & access, because they are one question ("who is here and what may they
 * do?"), and the six old addresses still resolve.
 */
export type AdminTabId = 'people' | 'operations' | 'ai' | 'team' | 'bridge';

export type AdminTab = {
  id: AdminTabId;
  label: string;
  blurb: string;
  /** Older URLs that should still land on this section. */
  aliases: string[];
};

export const ADMIN_TABS: readonly AdminTab[] = [
  // No Overview. It repeated four numbers that People, Operations and Team each
  // already show in more useful form, and it was the busiest screen in the
  // console while being the one nobody needed. `/admin` now opens on People,
  // which is what an administrator actually comes here to do.
  { id: 'people', label: 'People', blurb: 'Attendance and the team', aliases: ['overview', 'home'] },
  { id: 'operations', label: 'Operations', blurb: 'Finance and communications', aliases: ['finance', 'communications'] },
  { id: 'ai', label: 'AI assistants', blurb: 'Every assistant, one place', aliases: ['ai', 'copilot', 'assistant', 'automation'] },
  { id: 'team', label: 'Team & access', blurb: 'Accounts, permissions, audit', aliases: ['users', 'access'] },
  // Administrator-only, and named for what it is rather than euphemised: this is
  // the thing that connects the two systems and holds a copy of this one.
  { id: 'bridge', label: 'System bridge', blurb: 'AgentPlus link, backups, diagnostics', aliases: ['agentplus', 'backup', 'bridge'] },
];

const BY_ID = new Map(ADMIN_TABS.map((tab) => [tab.id, tab]));
const BY_ALIAS = new Map<string, AdminTabId>(
  ADMIN_TABS.flatMap((tab) => tab.aliases.map((alias) => [alias, tab.id] as [string, AdminTabId])),
);

/** Resolve anything a URL might carry — current id, old id, or junk. */
export function resolveAdminTab(value: string | null | undefined): AdminTabId {
  if (value && BY_ID.has(value as AdminTabId)) return value as AdminTabId;
  if (value && BY_ALIAS.has(value)) return BY_ALIAS.get(value) as AdminTabId;
  return 'people';
}

/** Which sub-view inside a section a deep link asks for. */
export type OperationsView = 'finance' | 'comms';
export function resolveOperationsView(search: string): OperationsView {
  const params = new URLSearchParams(search);
  const wanted = params.get('tab');
  if (wanted === 'communications') return 'comms';
  if (params.get('view') === 'comms') return 'comms';
  return 'finance';
}
