-- 037_mail_identity_binding.sql
--
-- Which mailbox a person is allowed to attach to their own account.
--
-- Why this exists. OAuth proves that whoever completed the consent flow controls
-- the Google or Microsoft account they signed in with. It does NOT prove that
-- account belongs to the employee. Once the app is published, any BKM login can
-- attach any mailbox it can complete a consent for — including someone else's
-- Gmail. That is the one hole publishing opens, and it is a policy hole rather
-- than a technical one, so it is closed by policy: a mailbox is attachable only
-- when it is the address on the person's own BKM profile, or when an
-- administrator has explicitly authorised that specific address for that
-- person.
--
-- The second clause is not a nicety. Six of BKM's staff sign in with an
-- @benkimassociates.co.ke address and mail from a personal @gmail.com. A strict
-- "must equal the login" rule would permanently lock those six out of their own
-- mailbox. An explicit, auditable exception is safer than a rule people work
-- around by sharing accounts.

begin;

create table if not exists public.mail_authorised_addresses (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  -- Stored lower-cased; email local parts are case-insensitive on every
  -- provider this system talks to, and a case difference must not be a bypass.
  email_address text not null,
  provider text not null default 'any' check (provider in ('google', 'microsoft', 'any')),
  authorised_by uuid references public.profiles(id) on delete set null,
  reason text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint mail_authorised_addresses_email_lower check (email_address = lower(email_address))
);

-- One live authorisation per person/address. Partial so a revoked row does not
-- block a later re-authorisation of the same address.
create unique index if not exists mail_authorised_addresses_live_idx
  on public.mail_authorised_addresses (profile_id, email_address)
  where revoked_at is null;

create index if not exists mail_authorised_addresses_profile_idx
  on public.mail_authorised_addresses (profile_id) where revoked_at is null;

alter table public.mail_authorised_addresses enable row level security;

-- A person may read their own authorisations (so the UI can say "you may also
-- connect X"). Only administrators may write, and only with an explicit policy
-- rather than a blanket grant.
drop policy if exists "see own mail authorisations" on public.mail_authorised_addresses;
create policy "see own mail authorisations" on public.mail_authorised_addresses
  for select using (profile_id = auth.uid());

drop policy if exists "administrators manage mail authorisations" on public.mail_authorised_addresses;
create policy "administrators manage mail authorisations" on public.mail_authorised_addresses
  for all using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_admin = true
    )
  ) with check (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_admin = true
    )
  );

-- The check itself, in SQL, so the API and any future caller share one rule.
-- SECURITY DEFINER because it reads another table on the caller's behalf and
-- must not depend on the caller's row visibility.
create or replace function public.mail_address_allowed(target_profile uuid, candidate_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    -- the address on their own BKM profile
    exists (
      select 1 from public.profiles p
      where p.id = target_profile
        and lower(p.email) = lower(candidate_email)
    )
    or
    -- an address an administrator authorised for them, not revoked
    exists (
      select 1 from public.mail_authorised_addresses a
      where a.profile_id = target_profile
        and a.email_address = lower(candidate_email)
        and a.revoked_at is null
    );
$$;

revoke all on function public.mail_address_allowed(uuid, text) from public;
grant execute on function public.mail_address_allowed(uuid, text) to service_role;

comment on table public.mail_authorised_addresses is
  'Mailbox addresses an administrator has authorised a specific person to attach, beyond the address on their own profile.';
comment on function public.mail_address_allowed(uuid, text) is
  'True when the candidate mailbox address may be attached to this profile: it is their profile address, or an admin-authorised address.';

commit;
