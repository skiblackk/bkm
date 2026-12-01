-- 026_session_lock.sql
--
-- A lock that a refresh walks past is not a lock.
--
-- The two-minute lock used to live only in the browser. Closing the laptop for
-- an hour and reloading the page brought the workspace straight back, because
-- nothing on the server knew the session had gone idle — the only bound was the
-- Supabase token, which refreshes itself indefinitely.
--
-- This records the idle state on the session row. The server then decides:
-- a session with no sign of life for longer than the policy is locked whether
-- or not the page said so, and only a fresh password verification clears it.

begin;

alter table public.staff_sessions
  add column if not exists idle_since timestamptz;

comment on column public.staff_sessions.idle_since is
  'Set when the session was locked after inactivity. Cleared only by a successful re-authentication.';

-- A retired or closed session is not locked, it is over.
update public.staff_sessions
set idle_since = null
where signed_out_at is not null and idle_since is not null;

commit;
