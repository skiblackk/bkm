-- 027: the idle lock belongs to the person, not to an open workday.
--
-- 026 could only lock a session that already existed. Opening the
-- administrator console straight from a fresh sign-in — no check-in, just
-- the registry — left nothing to hold, so POST {action:'lock'} answered
-- lockedAt: null and a refresh walked straight back in. That is precisely
-- the account type most worth protecting: the console can approve leave,
-- close attendance records and grant access.
--
-- A small table keyed by user keeps the lock independent of whether a
-- workday is open, and it survives sign-out and the next sign-in, so a
-- copied or refreshed cookie still meets the lock.
create table if not exists public.staff_locks (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  locked_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.staff_locks enable row level security;

-- Service role only, exactly like staff_sessions: no browser may read or
-- clear a lock directly.
do $$
begin
  drop policy if exists staff_locks_deny_authenticated on public.staff_locks;
  create policy staff_locks_deny_authenticated on public.staff_locks
    for all to authenticated using (false) with check (false);
end $$;

create or replace function public.bkm_lock_session(p_user_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_locked timestamptz;
begin
  if p_user_id is null then
    return null;
  end if;

  insert into public.staff_locks (user_id, locked_at, updated_at)
  values (p_user_id, now(), now())
  on conflict (user_id) do update
    set locked_at = excluded.locked_at,
        updated_at = excluded.updated_at
  returning locked_at into v_locked;

  -- Keep staff_sessions.idle_since in step where a workday is open: the two
  -- records must never disagree about whether the screen is locked.
  update public.staff_sessions
  set idle_since = v_locked
  where user_id = p_user_id and signed_out_at is null;

  return v_locked;
end;
$$;

create or replace function public.bkm_unlock_session(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then
    return false;
  end if;
  delete from public.staff_locks where user_id = p_user_id;
  update public.staff_sessions
  set idle_since = null, last_seen_at = now()
  where user_id = p_user_id and signed_out_at is null;
  return true;
end;
$$;

create or replace function public.bkm_session_lock_state(p_user_id uuid)
returns timestamptz
language sql
security definer
set search_path = public
as $$
  select locked_at from public.staff_locks where user_id = p_user_id;
$$;

revoke all on function public.bkm_lock_session(uuid) from public;
revoke all on function public.bkm_unlock_session(uuid) from public;
revoke all on function public.bkm_session_lock_state(uuid) from public;
