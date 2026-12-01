-- 024_working_day_push_reminders_and_owner.sql
--
-- Four corrections, all of them about the same thing: the register must say
-- what actually happened, and the people who need to know must be told.
--
--   1. A working day is opened once. Checking in is a property of the calendar
--      day (Nairobi), not of a browser session, so signing out and back in can
--      never ask for a second check-in.
--   2. Attendance is written by one idempotent routine. Nothing else may write
--      the register, so the administrator's view can only show real rows.
--   3. The 16:00 check-out reminder has a single source of truth for "who is
--      still in", and it is the register — not the presence heartbeat.
--   4. Administrator access is granted by the owner, capped, and the owner's
--      own account is break-glass: it cannot be demoted or deactivated by any
--      code path short of a deliberate SQL override.

begin;

/* ------------------------------------------------------------------ schema */

-- Web Push credentials. They live here rather than in a deployment variable so
-- a redeploy cannot silently disable every laptop notification, and so the
-- private half is never readable from a browser session.
create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table if not exists private.bkm_push_settings (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

/* ------------------------------------------------------- owner of the system */

-- The break-glass account is the oldest administrator profile: whoever created
-- BKM. Recorded once, so a later promotion can never take the flag.
create table if not exists private.bkm_owner_settings (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

insert into private.bkm_owner_settings (key, value)
select 'break_glass_user_id', p.id::text
from public.profiles p
where p.is_admin
order by p.created_at asc
limit 1
on conflict (key) do nothing;

create or replace function public.bkm_break_glass_user_id()
returns uuid
language sql
security definer
set search_path = private
as $$
  select value::uuid from private.bkm_owner_settings where key = 'break_glass_user_id';
$$;

revoke all on function public.bkm_break_glass_user_id() from public, anon, authenticated;

-- How many ordinary administrators may exist beside the owner.
create or replace function public.bkm_admin_seat_limit()
returns integer
language sql
immutable
as $$ select 3 $$;

/* ------------------------------------------------------------- day semantics */

-- One open session per person, ever. The old table allowed a second row when a
-- session was opened on a different day without closing the first, which is how
-- twelve people stayed "on duty" from 27 November.
update public.staff_sessions s
set signed_out_at = now(),
    sign_out_kind = 'retired',
    sign_out_note = 'Closed automatically — one open session per person'
where s.signed_out_at is null
  and exists (
    select 1 from public.staff_sessions other
    where other.user_id = s.user_id
      and other.signed_out_at is null
      and (other.signed_in_at > s.signed_in_at
           or (other.signed_in_at = s.signed_in_at and other.id > s.id))
  );

create unique index if not exists staff_sessions_one_open_per_user
  on public.staff_sessions (user_id)
  where signed_out_at is null;

-- Replaces the day-blind version: an open session from a previous day is
-- retired first, so "on duty today" means today.
create or replace function public.bkm_open_session(
  p_user_id uuid,
  p_user_name text default '',
  p_user_role text default '',
  p_user_agent text default null
)
returns public.staff_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.staff_sessions;
  v_day date := (now() at time zone 'Africa/Nairobi')::date;
begin
  -- Yesterday's leftover is not today's presence.
  update public.staff_sessions
  set signed_out_at = now(),
      sign_out_kind = 'retired',
      sign_out_note = 'Closed automatically at the start of a new working day'
  where user_id = p_user_id and signed_out_at is null and day < v_day;

  select * into s from public.staff_sessions
  where user_id = p_user_id and signed_out_at is null
  limit 1;

  if s.id is not null then
    update public.staff_sessions
    set last_seen_at = now(),
        user_name = coalesce(nullif(p_user_name, ''), user_name),
        user_role = coalesce(nullif(p_user_role, ''), user_role)
    where id = s.id
    returning * into s;
    return s;
  end if;

  insert into public.staff_sessions (user_id, user_name, user_role, user_agent, day)
  values (p_user_id, coalesce(p_user_name, ''), coalesce(p_user_role, ''), p_user_agent, v_day)
  returning * into s;
  return s;
end;
$$;

/**
 * Open the working day for one person. Safe to call any number of times.
 *
 * The register row for the day is the record of "this person started work
 * today"; it is created once and never rewritten, so a second sign-in after a
 * sign-out returns the original check-in time instead of duplicating it.
 */
create or replace function public.bkm_open_day(
  p_user_id uuid,
  p_day date,
  p_note text default null,
  p_user_name text default '',
  p_user_role text default '',
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.attendance_records;
  s public.staff_sessions;
  v_now_time time := (now() at time zone 'Africa/Nairobi')::time;
  v_expected time;
  v_grace integer;
  v_status text;
  v_created boolean := false;
begin
  if p_user_id is null then
    raise exception 'A staff profile is required to open a working day.';
  end if;

  select * into a from public.attendance_records
  where staff_id = p_user_id and attendance_date = p_day;

  if a.id is null then
    select expected_check_in, coalesce(grace_minutes, 0)
      into v_expected, v_grace
    from public.attendance_settings
    limit 1;

    v_status := case
      when v_now_time > coalesce(v_expected, time '08:00') + make_interval(mins => coalesce(v_grace, 0)) then 'Late'
      else 'Present'
    end;

    insert into public.attendance_records (staff_id, attendance_date, status, check_in, note)
    values (p_user_id, p_day, v_status, v_now_time, p_note)
    on conflict (staff_id, attendance_date) do nothing
    returning * into a;

    if a.id is null then
      -- Someone else won the race; their row is the record.
      select * into a from public.attendance_records
      where staff_id = p_user_id and attendance_date = p_day;
    else
      v_created := true;
    end if;
  end if;

  select * into s from public.staff_sessions
  where user_id = p_user_id and signed_out_at is null
  limit 1;

  if s.id is null then
    insert into public.staff_sessions (user_id, user_name, user_role, user_agent, day)
    values (p_user_id, coalesce(p_user_name, ''), coalesce(p_user_role, ''), p_user_agent, p_day)
    on conflict do nothing
    returning * into s;

    if s.id is null then
      select * into s from public.staff_sessions
      where user_id = p_user_id and signed_out_at is null limit 1;
    end if;
  else
    update public.staff_sessions set last_seen_at = now() where id = s.id returning * into s;
  end if;

  return jsonb_build_object(
    'attendance', to_jsonb(a),
    'session', to_jsonb(s),
    'created', v_created
  );
end;
$$;

/** Close the register and the session together: one check-out, one record. */
create or replace function public.bkm_close_day(
  p_user_id uuid,
  p_note text default null,
  p_kind text default 'checked_out'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.attendance_records;
  s public.staff_sessions;
  v_day date := (now() at time zone 'Africa/Nairobi')::date;
  v_time time := (now() at time zone 'Africa/Nairobi')::time;
begin
  update public.attendance_records
  set check_out = v_time,
      duration_minutes = greatest(0, (extract(epoch from (v_time - check_in)) / 60)::int),
      note = coalesce(p_note, note)
  where staff_id = p_user_id
    and attendance_date = v_day
    and check_in is not null
    and check_out is null
  returning * into a;

  update public.staff_sessions
  set signed_out_at = now(),
      sign_out_kind = coalesce(p_kind, 'checked_out'),
      sign_out_note = p_note,
      last_seen_at = now()
  where user_id = p_user_id and signed_out_at is null
  returning * into s;

  return jsonb_build_object('attendance', to_jsonb(a), 'session', to_jsonb(s));
end;
$$;

/**
 * The register is written only by the routines above.
 *
 * Every application write already goes through the service role, so removing
 * the browser roles' write privilege costs nothing and makes a fabricated
 * check-in impossible from a signed-in session.
 */
revoke insert, update, delete on public.attendance_records from anon, authenticated;
revoke insert, update, delete on public.staff_sessions from anon, authenticated;

/**
 * A manual check-in recorded from the administrator console should also open
 * that person's day, otherwise the register and the presence board disagree.
 */
create or replace function public.bkm_attendance_open_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
begin
  if new.check_in is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.check_in is not null then
    return new;
  end if;
  if exists (
    select 1 from public.staff_sessions
    where user_id = new.staff_id and signed_out_at is null
  ) then
    return new;
  end if;

  select pr.full_name, r.name as role into p
  from public.profiles pr
  left join public.roles r on r.id = pr.role_id
  where pr.id = new.staff_id;

  insert into public.staff_sessions (user_id, user_name, user_role, day)
  values (
    new.staff_id,
    coalesce(p.full_name, ''),
    coalesce(p.role, ''),
    new.attendance_date
  )
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists attendance_open_session on public.attendance_records;
create trigger attendance_open_session
  after insert or update of check_in on public.attendance_records
  for each row execute function public.bkm_attendance_open_session();

/* ------------------------------------------------------- check-out reminder */

/**
 * Everyone still on the register for a date: they are in, and the day is not
 * closed. This is deliberately not the presence heartbeat — a closed laptop is
 * not a check-out, and the reminder exists precisely for the people who forgot.
 */
create or replace function public.bkm_checkout_reminder_candidates(p_date date)
returns table (
  profile_id uuid,
  full_name text,
  email text,
  check_in time,
  has_open_session boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select a.staff_id,
         coalesce(p.full_name, 'Staff member'),
         p.email,
         a.check_in,
         exists (
           select 1 from public.staff_sessions s
           where s.user_id = a.staff_id and s.signed_out_at is null
         )
  from public.attendance_records a
  join public.profiles p on p.id = a.staff_id
  where a.attendance_date = p_date
    and a.check_in is not null
    and a.check_out is null
    and coalesce(p.active, true)
  order by p.full_name;
$$;

/* ------------------------------------------------------- administrator seats */

create or replace function public.bkm_admin_roster()
returns table (
  profile_id uuid,
  full_name text,
  email text,
  role_name text,
  is_admin boolean,
  active boolean,
  is_owner boolean,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select p.id,
         p.full_name,
         p.email,
         (r.name)::text,
         p.is_admin,
         p.active,
         p.id = public.bkm_break_glass_user_id(),
         p.created_at
  from public.profiles p
  left join public.roles r on r.id = p.role_id
  where p.is_admin or p.id = public.bkm_break_glass_user_id()
  order by (p.id = public.bkm_break_glass_user_id()) desc, p.created_at;
$$;

/**
 * Grant or remove administrator access.
 *
 * Only the owner decides — which is what "I invite the other admins" means in
 * practice, and it is why an ordinary administrator cannot quietly create a
 * fourth. The owner's own account is never the target of a removal.
 */
create or replace function public.bkm_set_admin_access(
  p_actor uuid,
  p_target uuid,
  p_enable boolean,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := public.bkm_break_glass_user_id();
  v_limit integer := public.bkm_admin_seat_limit();
  v_other_admins integer;
  v_target record;
begin
  if v_owner is null then
    raise exception 'The system owner has not been recorded yet.';
  end if;
  if p_actor is distinct from v_owner then
    raise exception 'Only the system owner can grant or remove administrator access.';
  end if;
  if p_target = v_owner and p_enable is not true then
    raise exception 'The owner account is the permanent safety net and cannot be demoted or deactivated.';
  end if;

  select id, full_name, is_admin into v_target from public.profiles where id = p_target;
  if v_target.id is null then
    raise exception 'That person does not have a BKM profile.';
  end if;

  if p_enable then
    select count(*) into v_other_admins
    from public.profiles
    where is_admin and id <> v_owner;

    if not v_target.is_admin and v_other_admins >= v_limit then
      raise exception 'All administrator seats are taken. Remove one before adding another (owner + % invited).', v_limit;
    end if;
  end if;

  update public.profiles
  set is_admin = p_enable,
      role_id = case
        when p_enable then coalesce((select id from public.roles where name = 'System Administrator' limit 1), role_id)
        when p_target <> v_owner then coalesce((select id from public.roles where name = 'Team Member' limit 1), role_id)
        else role_id
      end
  where id = p_target;

  insert into public.audit_events (actor_id, actor_name, actor_role, action, target_type, target_id, detail, severity)
  values (
    p_actor,
    coalesce((select full_name from public.profiles where id = p_actor), 'System owner'),
    'System owner',
    case when p_enable then 'admin_access_granted' else 'admin_access_removed' end,
    'Profile',
    p_target::text,
    format('%s administrator access for %s%s',
      case when p_enable then 'Granted' else 'Removed' end,
      coalesce(v_target.full_name, p_target::text),
      case when coalesce(p_reason, '') <> '' then ' — ' || p_reason else '' end),
    'security'
  );

  return jsonb_build_object(
    'ok', true,
    'profileId', p_target,
    'isAdmin', p_enable,
    'seatsUsed', (select count(*) from public.profiles where is_admin and id <> v_owner),
    'seatLimit', v_limit
  );
end;
$$;

revoke all on function public.bkm_set_admin_access(uuid, uuid, boolean, text) from public, anon, authenticated;

/**
 * The break-glass guard.
 *
 * A signed-in administrator editing a profile already goes through
 * current_user_is_admin(); this adds the one rule that must hold even for the
 * service role — the owner keeps administrator access and stays active. A
 * deliberate override is still possible for a planned migration:
 *
 *   select set_config('bkm.allow_owner_change', 'on', true);
 */
create or replace function public.bkm_owner_guard()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_owner uuid := public.bkm_break_glass_user_id();
  v_override text := current_setting('bkm.allow_owner_change', true);
begin
  if v_owner is not null and old.id = v_owner and coalesce(v_override, 'off') <> 'on' then
    if new.is_admin is distinct from true then
      raise exception 'The owner account is the permanent safety net and cannot lose administrator access.';
    end if;
    if new.active is distinct from true then
      raise exception 'The owner account is the permanent safety net and cannot be deactivated.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists bkm_owner_guard on public.profiles;
create trigger bkm_owner_guard
  before update on public.profiles
  for each row execute function public.bkm_owner_guard();

/* ------------------------------------------------------------- push helpers */

create or replace function public.bkm_push_keys()
returns jsonb
language sql
security definer
set search_path = private
as $$
  select jsonb_object_agg(key, value) from private.bkm_push_settings;
$$;

revoke all on function public.bkm_push_keys() from public, anon, authenticated;

commit;
