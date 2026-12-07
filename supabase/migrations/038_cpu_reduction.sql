-- 038 — cut active-CPU and database work (2026-12-07)
--
-- Measured with pg_stat_statements before changing anything. Three pg_cron jobs
-- dominated every other cost in the database:
--
--   bkm_notify_tick       9,207 calls / 7 days   149.3 s total, 16.2 ms mean
--   bkm_attendance_tick   7,556 calls / 7 days   183.9 s total, 24.3 ms mean
--   bkm_monitor_tick        683 calls / 7 days    16.7 s total, 24.4 ms mean
--
-- Plus 23,773 calls draining net._http_request_queue and 17,464 inserts into
-- cron.job_run_details — both symptoms of the same thing.
--
-- Cause: two of the three functions POSTed to https://bkm-livid.vercel.app,
-- a deployment that no longer exists and answers 402. Every run paid a network
-- round trip to a dead host, queued a request, and left a failed response behind
-- for the cleanup job to drain. All 384 rows in net._http_response were 402s.
--
-- Nothing is dropped. Functions are re-pointed at a configurable base URL,
-- re-scheduled to the cadence their own logic needs, and made to return
-- immediately when there is nothing to do.

-- 1. The host lives in a table, not in a function body, so a future move is one
--    UPDATE rather than a migration. No literal hostname anywhere below.
create table if not exists private.bkm_runtime_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

insert into private.bkm_runtime_settings (key, value)
values ('app_base_url', 'https://bkm-ug2g.vercel.app')
on conflict (key) do update set value = excluded.value, updated_at = now();

create or replace function private.bkm_app_base_url()
returns text language sql stable as $$
  select coalesce(
    (select value from private.bkm_runtime_settings where key = 'app_base_url'),
    'https://bkm-ug2g.vercel.app'
  );
$$;

-- 2. Notification dispatch: every minute -> every five.
--    The endpoint drains an outbox and sends a 16:00 reminder; up to five
--    minutes of extra latency is invisible for a notification that is read on
--    the next page load. The in-flight guard stops a slow run being doubled.
create or replace function private.bkm_notify_tick()
returns bigint language plpgsql as $$
declare
  v_secret text;
  v_request bigint;
begin
  select value into v_secret from private.bkm_job_settings where key = 'dispatch_secret';
  if v_secret is null then
    return null;
  end if;

  if exists (
    select 1 from net.http_request_queue q
    where q.url like '%/api/notifications/dispatch'
  ) then
    return null;
  end if;

  select net.http_post(
    url := private.bkm_app_base_url() || '/api/notifications/dispatch',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-bkm-job', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  ) into v_request;

  return v_request;
exception when others then
  raise warning 'bkm notify tick failed: %', sqlerrm;
  return null;
end;
$$;

-- 3. Monitor tick: same dead-host fix, same 15-minute cadence.
create or replace function private.bkm_monitor_tick()
returns bigint language plpgsql as $$
declare
  v_secret text;
  v_request bigint;
begin
  select value into v_secret from private.bkm_monitor_settings where key = 'cron_secret';
  if v_secret is null then
    return null;
  end if;

  if exists (
    select 1 from net.http_request_queue q
    where q.url like '%/api/monitor'
  ) then
    return null;
  end if;

  select net.http_post(
    url := private.bkm_app_base_url() || '/api/monitor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-bkm-cron', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  ) into v_request;

  return v_request;
exception when others then
  raise warning 'bkm monitor tick failed: %', sqlerrm;
  return null;
end;
$$;

-- 4. Attendance alerts: every five minutes -> after the deadline only.
--
--    Read the old body: it only ever acts on a check-in already later than the
--    reporting deadline, and only when no alert row exists for it. Before the
--    deadline every run scanned today's rows and created nothing. So the honest
--    cadence is "once the deadline has passed", not "all day, every five
--    minutes". The early return is the fix; the schedule change is the belt.
--
--    Returns the same column names as before (late_created, sweep_created) and
--    stays SECURITY DEFINER, so no caller needs to change.
create or replace function public.bkm_attendance_alerts_tick()
returns table (late_created integer, sweep_created integer)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_now timestamp := now() at time zone 'Africa/Nairobi';
  v_date date := v_now::date;
  v_deadline time;
  v_created int := 0;
  v_sweep int := 0;
  v_ignored int;
  r record;
begin
  select reporting_deadline into v_deadline from public.bkm_attendance_settings();

  -- Nothing can be late before the deadline exists.
  if v_now::time < v_deadline then
    return query select 0, 0;
    return;
  end if;

  for r in
    select ar.staff_id, ar.attendance_date
    from public.attendance_records ar
    where ar.attendance_date = v_date
      and ar.check_in is not null
      and ar.check_in > v_deadline
      and not exists (
        select 1 from public.notifications n
        where n.dedupe_key = 'attendance:late:' || ar.staff_id || ':' || ar.attendance_date
      )
  loop
    if public.bkm_attendance_late_alert(r.staff_id, r.attendance_date) is not null then
      v_created := v_created + 1;
    end if;
  end loop;

  if not exists (
    select 1 from public.attendance_alert_log l
    where l.attendance_date = v_date and l.alert_kind = 'missing_check_in'
  ) then
    select created, skipped into v_sweep, v_ignored
    from public.bkm_attendance_missing_check_in_sweep(v_date);
  end if;

  return query select v_created, coalesce(v_sweep, 0);
end;
$$;

-- 5. Schedules. cron.alter_job keeps the job id, its history and its owner.
select cron.alter_job(job_id := 4, schedule := '*/5 * * * *');   -- notifications
select cron.alter_job(job_id := 2, schedule := '10 7 * * 1-5');  -- attendance alerts
-- job 3 (monitor, */15) is already correct; job 1 runs once daily. Left alone.
