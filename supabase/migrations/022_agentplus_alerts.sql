-- 022_agentplus_alerts.sql
--
-- BKM -> AgentPlus monitoring bridge.
--
-- BKM is the system being watched. AgentPlus is the system the team already
-- reads its notifications in, so a BKM issue is delivered there through
-- `POST /api/bkm/alerts` on AgentPlus (shared secret in `x-bkm-signature`).
--
-- This migration adds only the delivery log: what was detected, when it was
-- sent, and what AgentPlus answered. Everything it records is already written
-- to public.audit_events as well, so the log here is a delivery record, not a
-- second copy of the alert.

begin;

-- What each check looks for. `last_state` is kept so a check that is failing
-- is reported once when it starts failing and once when it recovers, instead
-- of on every run.
create table if not exists public.agentplus_alert_state (
  check_key text primary key,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  last_state text not null check (last_state in ('ok', 'failing')),
  last_fingerprint text,
  last_checked_at timestamptz not null default now(),
  last_sent_at timestamptz,
  detail text not null default ''
);

comment on table public.agentplus_alert_state is
  'Latest state of every BKM health check, so only state changes are sent to AgentPlus.';

alter table public.agentplus_alert_state enable row level security;

do $$
begin
  drop policy if exists agentplus_alert_state_deny_authenticated on public.agentplus_alert_state;
  create policy agentplus_alert_state_deny_authenticated on public.agentplus_alert_state
    for all to authenticated using (false) with check (false);
end;
$$;

-- One row per attempted delivery. AgentPlus de-duplicates by fingerprint for
-- ten minutes on its side; this is the record of what was actually sent.
create table if not exists public.agentplus_alert_log (
  id uuid primary key default gen_random_uuid(),
  check_key text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  event text not null,
  title text not null,
  message text not null default '',
  fingerprint text not null,
  status text not null check (status in ('sent', 'duplicate', 'failed', 'skipped')),
  response_code integer,
  response_detail text,
  created_at timestamptz not null default now()
);

create index if not exists agentplus_alert_log_created_idx on public.agentplus_alert_log (created_at desc);
create index if not exists agentplus_alert_log_check_idx on public.agentplus_alert_log (check_key, created_at desc);

comment on table public.agentplus_alert_log is
  'Delivery record for every BKM alert handed to AgentPlus. status=failed means AgentPlus did not accept it.';

alter table public.agentplus_alert_log enable row level security;

do $$
begin
  drop policy if exists agentplus_alert_log_deny_authenticated on public.agentplus_alert_log;
  create policy agentplus_alert_log_deny_authenticated on public.agentplus_alert_log
    for all to authenticated using (false) with check (false);
end;
$$;

-- Airtight delivery record: the API writes through the service role, so these
-- two tables are never readable from a signed-in browser session.
revoke all on public.agentplus_alert_log from anon, authenticated;
revoke all on public.agentplus_alert_state from anon, authenticated;

commit;
