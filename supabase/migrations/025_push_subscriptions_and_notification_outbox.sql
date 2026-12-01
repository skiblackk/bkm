-- 025_push_subscriptions_and_notification_outbox.sql
--
-- Reaching people who are not in BKM.
--
-- A bell inside the application only works while the application is open. The
-- fix is not a louder bell: it is a channel that lives on the laptop itself.
-- Every notification written to `notifications` is now queued for delivery to
-- the recipient's devices (Web Push), and — for the categories where silence is
-- unacceptable — mirrored to email as a fallback so a person with no subscribed
-- device is still told.
--
-- Delivery is a queue, not a request path. A failed push never fails the leave
-- request that caused it, and a provider that is down for a minute is retried
-- rather than dropped.

begin;

/* ---------------------------------------------------------- push credentials */

insert into private.bkm_push_settings (key, value) values
  ('vapid_public',  'BNAInMdAXcP_ZpmwkhiHS7K6oFn96MD1MrpfXIhtbDHEOpZb3mKXNsPa7fNiiKAWHfrLK5OMcozNm1tVIRVq36g'),
  ('vapid_private', 'txZD6JaR9Qh2elHB7cTyeEqn-GpKImY4MJQGeF1L-pk'),
  ('vapid_subject', 'mailto:quotes@bkma.co.ke')
on conflict (key) do nothing;

create or replace function public.bkm_push_public_key()
returns text
language sql
security definer
set search_path = private
as $$
  select value from private.bkm_push_settings where key = 'vapid_public';
$$;

-- The public half is what the browser needs to subscribe; the private half is
-- never exposed by a function that a signed-in session can call.
revoke all on function public.bkm_push_public_key() from public;
grant execute on function public.bkm_push_public_key() to anon, authenticated;

/* ------------------------------------------------------------- destinations */

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  failed_at timestamptz,
  failure_reason text
);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

create index if not exists push_subscriptions_profile_idx on public.push_subscriptions (profile_id);

/* ------------------------------------------------------------------ outbox */

create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid references public.notifications(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  channel text not null check (channel in ('push', 'email')),
  title text not null,
  body text not null,
  link_path text,
  dedupe_key text not null unique,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  detail text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notification_outbox_pending_idx
  on public.notification_outbox (next_attempt_at)
  where status = 'pending';

alter table public.notification_outbox enable row level security;
revoke all on public.notification_outbox from anon, authenticated;

/**
 * Which notifications are too important to leave to chance.
 *
 * These are mirrored to email as well as push. Everything else relies on push,
 * because an inbox that receives a mail per routine event stops being read.
 */
create or replace function public.bkm_notification_is_critical(p_category text)
returns boolean
language sql
immutable
as $$
  select lower(coalesce(p_category, '')) in ('leave', 'access', 'attendance', 'approval', 'security');
$$;

/**
 * Queue every new notification for delivery.
 *
 * The insert is swallowed on failure on purpose: a delivery problem must never
 * roll back the business event that raised the notification.
 */
create or replace function public.bkm_queue_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.recipient_id is null then
    return new;
  end if;

  begin
    insert into public.notification_outbox (notification_id, recipient_id, channel, title, body, link_path, dedupe_key)
    values (new.id, new.recipient_id, 'push', new.title, new.body, new.link_path,
            'push:' || new.id::text)
    on conflict (dedupe_key) do nothing;

    if public.bkm_notification_is_critical(new.category) then
      insert into public.notification_outbox (notification_id, recipient_id, channel, title, body, link_path, dedupe_key)
      values (new.id, new.recipient_id, 'email', new.title, new.body, new.link_path,
              'email:' || new.id::text)
      on conflict (dedupe_key) do nothing;
    end if;
  exception when others then
    raise warning 'bkm notification queue failed: %', sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists bkm_queue_notification on public.notifications;
create trigger bkm_queue_notification
  after insert on public.notifications
  for each row execute function public.bkm_queue_notification();

/* --------------------------------------------------- check-out reminder log */

create table if not exists public.checkout_reminder_log (
  id uuid primary key default gen_random_uuid(),
  reminder_date date not null,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  notification_id uuid references public.notifications(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (reminder_date, profile_id)
);

alter table public.checkout_reminder_log enable row level security;
revoke all on public.checkout_reminder_log from anon, authenticated;

/* --------------------------------------------------------------- scheduler */

create schema if not exists private;
create table if not exists private.bkm_job_settings (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

revoke all on private.bkm_job_settings from anon, authenticated;

insert into private.bkm_job_settings (key, value)
values ('dispatch_secret', encode(gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

create or replace function public.bkm_job_secret()
returns text
language sql
security definer
set search_path = private
as $$
  select value from private.bkm_job_settings where key = 'dispatch_secret';
$$;

revoke all on function public.bkm_job_secret() from public, anon, authenticated;

/**
 * One tick per minute. The endpoint delivers queued notifications and, after
 * 16:00 Nairobi on a working day, sends the check-out reminder — both are
 * idempotent, so a missed or doubled tick changes nothing.
 */
create or replace function private.bkm_notify_tick()
returns bigint
language plpgsql
security definer
set search_path = private, extensions
as $$
declare
  v_secret text;
  v_request bigint;
begin
  select value into v_secret from private.bkm_job_settings where key = 'dispatch_secret';
  if v_secret is null then
    return null;
  end if;

  select net.http_post(
    url := 'https://bkm-livid.vercel.app/api/notifications/dispatch',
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

revoke all on function private.bkm_notify_tick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'bkm-notification-dispatch') then
    perform cron.unschedule('bkm-notification-dispatch');
  end if;
  perform cron.schedule('bkm-notification-dispatch', '* * * * *', 'select private.bkm_notify_tick()');
end;
$$;

/* ------------------------------------------------- one-time register tidying */

-- Presence carried over from an earlier day is not presence today. The new
-- bkm_open_session retires these per person on their next arrival; this clears
-- the ones already stranded so the board is honest immediately.
update public.staff_sessions
set signed_out_at = now(),
    sign_out_kind = 'retired',
    sign_out_note = 'Closed automatically — not carried into a new working day'
where signed_out_at is null
  and day < (now() at time zone 'Africa/Nairobi')::date;

commit;
