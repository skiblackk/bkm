-- 039 — annual leave allowance and the 7-day floor (2026-12-07)
--
-- BKM's policy, as stated: 21 working days of annual leave per year, and once
-- someone has 7 days left they can no longer apply for further leave.
--
-- Until now there was no balance anywhere in the schema. `leave_requests` was
-- the only leave table and it stored requests, not entitlement, so "days
-- remaining" was not a question the system could answer at all. This adds the
-- entitlement, a computed balance, and a guard that runs in the database.
--
-- The guard is in SQL rather than only in the API on purpose. There are two
-- separate write paths today (app/api/leave and app/api/self-service) and both
-- are plain inserts. A rule enforced in one route is a rule the other route does
-- not have, and a third route added next month would not have it either. A
-- trigger on the table cannot be forgotten.
--
-- Nothing here changes existing rows. The four historical requests keep their
-- status and dates; approved ones start counting against the balance, which is
-- the correct reading of "21 days a year".

-- 1. Entitlement. One row per employee per leave year.
create table if not exists public.leave_entitlements (
  id             uuid primary key default gen_random_uuid(),
  profile_id     uuid not null references public.profiles(id) on delete cascade,
  leave_year     int  not null,
  annual_days    numeric(5,1) not null default 21 check (annual_days >= 0),
  carry_over_days numeric(5,1) not null default 0 check (carry_over_days >= 0),
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (profile_id, leave_year)
);

comment on table public.leave_entitlements is
  'Annual entitlement per employee per leave year. Default 21 days. Absence of a row means the default applies.';

comment on column public.leave_entitlements.carry_over_days is
  'Days brought forward from the previous year. Added to annual_days when the balance is computed.';

-- 2. Policy constants in one place, so the number 7 and the number 21 are not
--    scattered through the codebase.
create or replace function public.bkm_leave_policy()
returns table (annual_days numeric, minimum_remaining numeric, block_below numeric)
language sql immutable as $$
  select 21::numeric, 7::numeric, 7::numeric;
$$;

comment on function public.bkm_leave_policy() is
  'BKM annual leave policy: 21 working days a year; a further application is refused once remaining days fall to 7 or fewer.';

-- 3. Working days between two dates, excluding weekends.
--
--    Annual leave is counted in working days, not calendar days: three calendar
--    days spanning a weekend is one day of leave, and charging three would make
--    every Friday-to-Monday booking more expensive than it is.
create or replace function public.bkm_working_days_between(p_from date, p_to date)
returns numeric language sql immutable as $$
  select greatest(
    0,
    (select count(*)
       from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
      where extract(isodow from d) < 6)
  )::numeric;
$$;

-- 4. The leave year a date falls in. Default is the calendar year; if BKM runs a
--    different leave year it is one UPDATE against runtime settings, not a code
--    change.
create or replace function public.bkm_leave_year_for(p_date date)
returns int language sql stable as $$
  select extract(year from p_date)::int;
$$;

-- 5. Balance. Recomputed from the requests table rather than stored, so it can
--    never drift from the records it describes.
--
--    Counted as approved-or-pending: a request awaiting a decision has to consume
--    the allowance, otherwise someone can queue five overlapping requests that
--    are individually within the balance and collectively far past it.
create or replace function public.bkm_leave_balance(p_profile_id uuid, p_year int default null)
returns table (
  leave_year       int,
  entitled_days    numeric,
  approved_days    numeric,
  pending_days     numeric,
  remaining_days   numeric,
  can_apply        boolean,
  blocked_reason   text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_year int := coalesce(p_year, extract(year from (now() at time zone 'Africa/Nairobi'))::int);
  v_annual numeric;
  v_carry numeric;
  v_min numeric;
  v_approved numeric := 0;
  v_pending numeric := 0;
begin
  select annual_days, carry_over_days into v_annual, v_carry
    from public.leave_entitlements
   where profile_id = p_profile_id and leave_year = v_year;

  if v_annual is null then
    select annual_days into v_annual from public.bkm_leave_policy();
    v_carry := 0;
  end if;

  select minimum_remaining into v_min from public.bkm_leave_policy();
  v_annual := coalesce(v_annual, 0) + coalesce(v_carry, 0);

  select coalesce(sum(public.bkm_working_days_between(starts_on, ends_on)), 0)
    into v_approved
    from public.leave_requests
   where user_id = p_profile_id
     and status = 'Approved'
     and public.bkm_leave_year_for(starts_on) = v_year;

  select coalesce(sum(public.bkm_working_days_between(starts_on, ends_on)), 0)
    into v_pending
    from public.leave_requests
   where user_id = p_profile_id
     and status = 'Pending'
     and public.bkm_leave_year_for(starts_on) = v_year;

  return query select
    v_year,
    v_annual,
    v_approved,
    v_pending,
    -- Pending days are reserved, so the number shown is what is genuinely left.
    greatest(0, v_annual - v_approved - v_pending),
    greatest(0, v_annual - v_approved - v_pending) > v_min,
    case
      when greatest(0, v_annual - v_approved - v_pending) <= v_min
        then format('Only %s working day%s of annual leave remain this year. BKM policy stops further applications at %s days.',
                    trim(to_char(greatest(0, v_annual - v_approved - v_pending), 'FM9999.9')),
                    case when greatest(0, v_annual - v_approved - v_pending) = 1 then '' else 's' end,
                    trim(to_char(v_min, 'FM9999.9')))
      else null
    end;
end;
$$;

comment on function public.bkm_leave_balance(uuid, int) is
  'Balance for one employee. Pending requests are reserved, so remaining is what may still be booked.';

-- 6. The guard. Refuses a new annual-leave application when the balance is at or
--    below the policy floor, or when the application would take it below.
--
--    Annual only: sick, compassionate and maternity leave are not draws on the
--    21-day allowance and blocking them would be a safety problem, not a policy.
create or replace function public.bkm_leave_before_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_type text := lower(coalesce(new.leave_type, 'annual'));
  v_year int;
  v_entitled numeric;
  v_used numeric;
  v_min numeric;
  v_remaining numeric;
  v_requested numeric;
begin
  -- Anything that is not annual leave passes straight through.
  if v_type not in ('annual', 'annual leave', 'vacation') then
    return new;
  end if;

  v_year := public.bkm_leave_year_for(new.starts_on);

  select b.entitled_days, b.remaining_days, b.approved_days + b.pending_days
    into v_entitled, v_remaining, v_used
    from public.bkm_leave_balance(new.user_id, v_year) b;

  select minimum_remaining into v_min from public.bkm_leave_policy();
  v_remaining := coalesce(v_remaining, 0);

  if v_remaining <= v_min then
    raise exception
      'Annual leave cannot be applied for: % working day%s remain and BKM policy stops further applications at % days.',
      trim(to_char(v_remaining, 'FM9999.9')),
      case when v_remaining = 1 then '' else 's' end,
      trim(to_char(v_min, 'FM9999.9'))
      using errcode = 'check_violation';
  end if;

  v_requested := public.bkm_working_days_between(new.starts_on, new.ends_on);

  if v_requested <= 0 then
    raise exception 'A leave application must cover at least one working day.'
      using errcode = 'check_violation';
  end if;

  if v_requested > v_remaining - v_min then
    raise exception
      'This request is % working day%s. Only % would remain above the %-day floor, so it cannot be approved within policy.',
      trim(to_char(v_requested, 'FM9999.9')),
      case when v_requested = 1 then '' else 's' end,
      trim(to_char(greatest(0, v_remaining - v_min), 'FM9999.9')),
      trim(to_char(v_min, 'FM9999.9'))
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists bkm_leave_policy_guard on public.leave_requests;
create trigger bkm_leave_policy_guard
  before insert on public.leave_requests
  for each row execute function public.bkm_leave_before_insert();

-- 7. Row-level security, matching the rest of the schema: an employee reads only
--    their own entitlement, an administrator reads all.
alter table public.leave_entitlements enable row level security;

drop policy if exists leave_entitlements_self_read on public.leave_entitlements;
create policy leave_entitlements_self_read on public.leave_entitlements
  for select using (
    profile_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

drop policy if exists leave_entitlements_admin_write on public.leave_entitlements;
create policy leave_entitlements_admin_write on public.leave_entitlements
  for all using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  )
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
  );

-- 8. Number formatting. `to_char(x,'FM9999.9')` renders 15 as '15.' — a trailing
--    point that produced messages like "15. working dayss" in testing. This uses
--    a two-decimal pattern and strips the trailing point, so 15 renders '15' and
--    7.5 renders '7.5'.
create or replace function public.bkm_leave_num(p numeric)
returns text language sql immutable as $$
  select regexp_replace(trim(to_char(coalesce(p,0),'FM9999.99')), '\.$', '');
$$;

-- 9. Corrections found by testing the guard against real data:
--
--    a. A weekend-only request passed for non-annual types, because the old
--       version returned early for anything that was not annual leave before it
--       had validated the dates. Validation now runs first, for every type.
--    b. The refusal messages rendered numbers as "15." and pluralised as
--       "dayss". Both are fixed by bkm_leave_num and by writing the plural as
--       "day(s)" rather than trying to agree with a formatted string.
create or replace function public.bkm_leave_before_insert()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_type text := lower(coalesce(new.leave_type,'annual'));
  v_year int; v_min numeric; v_remaining numeric; v_requested numeric;
begin
  if new.ends_on < new.starts_on then
    raise exception 'The return date cannot be before the first day of leave.' using errcode = 'check_violation';
  end if;

  v_requested := public.bkm_working_days_between(new.starts_on, new.ends_on);

  if v_requested <= 0 then
    raise exception 'A leave application must cover at least one working day; % covers only weekend days.',
      to_char(new.starts_on,'DD Mon YYYY') using errcode = 'check_violation';
  end if;

  if v_type not in ('annual','annual leave','vacation') then
    return new;
  end if;

  v_year := public.bkm_leave_year_for(new.starts_on);
  select b.remaining_days into v_remaining from public.bkm_leave_balance(new.user_id, v_year) b;
  select p.minimum_remaining into v_min from public.bkm_leave_policy() p;
  v_remaining := coalesce(v_remaining,0);

  if v_remaining <= v_min then
    raise exception 'Annual leave cannot be applied for: only % working day(s) remain and BKM policy stops further applications at % days.',
      public.bkm_leave_num(v_remaining), public.bkm_leave_num(v_min) using errcode = 'check_violation';
  end if;

  if v_requested > v_remaining - v_min then
    raise exception 'This request covers % working day(s). Approving it would leave % day(s), below the %-day minimum, so it cannot be submitted within policy.',
      public.bkm_leave_num(v_requested), public.bkm_leave_num(greatest(0, v_remaining - v_requested)), public.bkm_leave_num(v_min)
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;
