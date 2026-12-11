-- 044: two changes that belong together, because both are about a screen
-- promising something the system no longer does.
--
-- 1. PRESENCE NO LONGER DEPENDS ON THE WORKDAY.
--    bkm_session_ping was an UPDATE against staff_sessions. If no open row
--    existed the ping did nothing, returned nothing, and the server went on
--    believing the browser had been silent since the last real heartbeat — so
--    an administrator working in the console was locked out after the
--    (formerly two-minute) abandon window. It now upserts presence without
--    opening a workday or touching attendance.
--
-- 2. THE WHATSAPP PERMISSIONS ARE RETIRED.
--    The broadcast sender, the personal-number panel, the share panel and the
--    webhook channel are gone. Neither key was ever granted to anyone.

create or replace function public.bkm_session_ping(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then
    return;
  end if;

  update public.staff_sessions
     set last_seen_at = now()
   where user_id = p_user_id
     and signed_out_at is null;

  if found then
    return;
  end if;

  insert into public.staff_sessions (user_id, user_name, user_role, signed_in_at, last_seen_at, day)
  select p.id,
         coalesce(p.full_name, p.email, 'Workspace user'),
         coalesce(r.name, 'Staff'),
         now(),
         now(),
         (now() at time zone 'Africa/Nairobi')::date
    from public.profiles p
    left join public.roles r on r.id = p.role_id
   where p.id = p_user_id;
end;
$$;

comment on function public.bkm_session_ping(uuid) is
  'Records that a browser is present. Creates an open session if none exists, so presence never depends on the workday clock.';

delete from public.user_permissions
 where permission_key in ('broadcast_whatsapp', 'edit_whatsapp_contact');

delete from public.role_permissions
 where permission_id in (
   select id from public.permissions
    where permission_key in ('broadcast_whatsapp', 'edit_whatsapp_contact')
 );

delete from public.permissions
 where permission_key in ('broadcast_whatsapp', 'edit_whatsapp_contact');
