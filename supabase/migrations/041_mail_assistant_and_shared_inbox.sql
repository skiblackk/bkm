-- Two features that had to be built together.
--
-- 1. An assistant that can summarise a message and write a reply into the
--    employee's own Drafts folder, and CANNOT send.
-- 2. A shared official BKM mailbox, readable by granted administrators.
--
-- They are one migration because they share a failure: both let something read
-- mail it was not the direct owner of. The assistant reads a message on the
-- employee's behalf; the shared inbox reads one mailbox on the firm's behalf.
-- Both had to be built such that neither can reach another employee's personal
-- mail, and that property is checked by the same function.

alter table public.mail_connections
  add column if not exists mailbox_slot text not null default 'personal';

alter table public.mail_connections
  drop constraint if exists mail_connections_mailbox_slot_check;

alter table public.mail_connections
  add constraint mail_connections_mailbox_slot_check
  check (mailbox_slot in ('personal','official'));

create table if not exists public.mail_official_access (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  granted_by uuid references public.profiles(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (profile_id)
);

alter table public.mail_official_access enable row level security;

create or replace function public.bkm_has_official_mail(p_profile_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.mail_official_access a
     where a.profile_id = p_profile_id and a.revoked_at is null
  );
$$;

create or replace function public.bkm_grant_official_mail_to_admins()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare granted integer := 0;
begin
  insert into public.mail_official_access (profile_id, granted_by)
  select p.id, null from public.profiles p
   where coalesce(p.is_admin, false) = true
  on conflict (profile_id) do update set revoked_at = null
  where public.mail_official_access.revoked_at is not null;
  get diagnostics granted = row_count;
  return granted;
end;
$$;

create unique index if not exists mail_connections_one_official_per_provider
  on public.mail_connections (provider)
  where mailbox_slot = 'official';
