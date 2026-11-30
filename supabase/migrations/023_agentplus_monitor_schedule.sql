-- 023_agentplus_monitor_schedule.sql
--
-- Runs the BKM health sweep even when nobody is using BKM.
--
-- BKM already sweeps itself when a signed-in page view refreshes the session,
-- which covers a normal working day. Quiet hours — the overnight queue, a
-- weekend, the morning before anyone signs in — need a schedule, and the
-- database already runs pg_cron for the attendance alerts.
--
-- The secret is generated here rather than typed by a person, so it never
-- appears in a migration file, a chat log or a deployment log. It is read back
-- with:
--
--   select public.bkm_monitor_cron_secret();
--
-- and set on the `bkm` Vercel project as BKM_MONITOR_CRON_SECRET.
--
-- This job fails closed: until that variable exists the sweep endpoint answers
-- 401 to the cron call, and it costs one request every fifteen minutes.

begin;

create extension if not exists pg_net with schema extensions;

-- The schedule's credential. Private schema, service role only: a signed-in
-- browser session can never read it.
create schema if not exists private;

create table if not exists private.bkm_monitor_settings (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

revoke all on schema private from anon, authenticated;
revoke all on private.bkm_monitor_settings from anon, authenticated;

insert into private.bkm_monitor_settings (key, value)
values ('cron_secret', encode(gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

create or replace function public.bkm_monitor_cron_secret()
returns text
language sql
security definer
set search_path = private
as $$
  select value from private.bkm_monitor_settings where key = 'cron_secret';
$$;

revoke all on function public.bkm_monitor_cron_secret() from public, anon, authenticated;

-- Each run posts one request. pg_net is asynchronous: the function returns at
-- once and the HTTP call completes in the background, so a slow or failing
-- sweep never blocks the cron worker.
create or replace function private.bkm_monitor_tick()
returns bigint
language plpgsql
security definer
set search_path = private, extensions
as $$
declare
  v_secret text;
  v_request bigint;
begin
  select value into v_secret from private.bkm_monitor_settings where key = 'cron_secret';
  if v_secret is null then
    return null;
  end if;

  select net.http_post(
    url := 'https://bkm-livid.vercel.app/api/monitor',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-bkm-cron', v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  ) into v_request;

  return v_request;
exception when others then
  -- A monitoring schedule must never take the database's scheduler down.
  raise warning 'bkm monitor tick failed: %', sqlerrm;
  return null;
end;
$$;

revoke all on function private.bkm_monitor_tick() from public, anon, authenticated;

-- Every fifteen minutes, all week. The sweep only reports state changes, so a
-- fault that persists is still one alert.
select cron.schedule(
  'bkm-agentplus-monitor',
  '*/15 * * * *',
  $$select private.bkm_monitor_tick()$$
);

commit;
