begin;

create table if not exists public.ai_activity (
  id uuid primary key default gen_random_uuid(),
  assistant text not null check (assistant in ('work','mail','register')),
  action text not null,
  actor_id uuid references public.profiles(id) on delete set null,
  input_ref jsonb not null default '{}'::jsonb,
  output jsonb,
  original_output jsonb,
  final_output jsonb,
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  edited boolean not null default false,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists ai_activity_actor_created_idx on public.ai_activity(actor_id, created_at desc);
create index if not exists ai_activity_assistant_created_idx on public.ai_activity(assistant, created_at desc);
create index if not exists ai_activity_input_ref_idx on public.ai_activity using gin(input_ref);
alter table public.ai_activity enable row level security;
revoke all on public.ai_activity from anon, authenticated;

create table if not exists public.ai_handoff_queue (
  id uuid primary key default gen_random_uuid(),
  document_id text not null,
  actor_id uuid references public.profiles(id) on delete set null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','processing','completed','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  mail_draft_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_handoff_pending_idx on public.ai_handoff_queue(next_attempt_at, created_at) where status in ('pending','failed');
alter table public.ai_handoff_queue enable row level security;
revoke all on public.ai_handoff_queue from anon, authenticated;

create or replace function public.bkm_claim_ai_handoff()
returns table(id uuid, document_id text, actor_id uuid, payload jsonb, attempts integer)
language plpgsql security definer set search_path = public
as $$
begin
  return query
  with candidate as (
    select q.id from public.ai_handoff_queue q
    where q.status in ('pending','failed') and q.next_attempt_at <= now() and q.attempts < 5
    order by q.created_at
    for update skip locked limit 1
  )
  update public.ai_handoff_queue q
  set status='processing', attempts=q.attempts+1, updated_at=now()
  from candidate c where q.id=c.id
  returning q.id, q.document_id, q.actor_id, q.payload, q.attempts;
end;
$$;
revoke all on function public.bkm_claim_ai_handoff() from public, anon, authenticated;
grant execute on function public.bkm_claim_ai_handoff() to service_role;

commit;
