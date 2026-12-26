-- 055 — Leads and consultation pipeline (Module D)
--
-- A lead is a website or manual enquiry before it becomes a client. It carries
-- the contact, the message, a four-plus-stage pipeline, an owner and — once
-- converted — the client and engagement it became. A new lead triggers a Mail
-- Assistant draft reply for staff approval; converting a lead reuses the
-- existing client and engagement creation code.

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text not null default '',
  email text not null default '',
  phone text not null default '',
  source text not null default 'website',
  message text not null default '',
  stage text not null default 'new'
    check (stage in ('new', 'call_booked', 'proposal_sent', 'won', 'lost')),
  owner_id uuid references public.profiles(id) on delete set null,
  converted_client_id uuid references public.clients(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists leads_stage_idx on public.leads(stage);
create index if not exists leads_owner_idx on public.leads(owner_id);
create index if not exists leads_created_idx on public.leads(created_at desc);

-- RLS: leads are visible to engagement/client managers and admins.
alter table public.leads enable row level security;
drop policy if exists "leads read" on public.leads;
create policy "leads read" on public.leads
  for select to authenticated using (
    public.current_user_has_permission('manage_clients')
    or public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
  );
drop policy if exists "leads manage" on public.leads;
create policy "leads manage" on public.leads
  for all to authenticated using (
    public.current_user_has_permission('manage_clients')
    or public.current_user_has_permission('manage_engagements')
  ) with check (
    public.current_user_has_permission('manage_clients')
    or public.current_user_has_permission('manage_engagements')
  );
