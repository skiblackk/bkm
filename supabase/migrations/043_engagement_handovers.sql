-- 043: handover log for engagements.
--
-- When one member of staff stops work on a client and another picks it up,
-- everything about where the job stands otherwise lives in someone's head.
-- Each row here is one deliberate statement of position. Append-only: a
-- handover records what someone knew at a point in time, so it is never
-- edited after the fact — corrections are new entries.

create table if not exists public.engagement_handovers (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.engagements(id) on delete cascade,
  from_staff_id uuid references public.profiles(id) on delete set null,
  from_name text not null,
  to_staff_id uuid references public.profiles(id) on delete set null,
  to_name text,
  work_done text not null,
  work_remaining text not null default '',
  waiting_on text not null default '',
  progress_at_note integer not null default 0 check (progress_at_note between 0 and 100),
  status_at_note text not null default 'In progress',
  created_at timestamptz not null default now()
);

create index if not exists engagement_handovers_engagement_idx
  on public.engagement_handovers (engagement_id, created_at desc);

alter table public.engagement_handovers enable row level security;

drop policy if exists engagement_handovers_read on public.engagement_handovers;
create policy engagement_handovers_read on public.engagement_handovers
  for select to authenticated using (true);
