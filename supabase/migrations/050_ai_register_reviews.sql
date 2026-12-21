begin;

create table if not exists public.ai_register_reviews (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  finding_key text not null,
  source_id text,
  record jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','flagged','reclassified')),
  final_classification text,
  review_note text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(profile_id, finding_key)
);
create index if not exists ai_register_reviews_profile_status_idx on public.ai_register_reviews(profile_id,status,updated_at desc);
alter table public.ai_register_reviews enable row level security;
revoke all on public.ai_register_reviews from anon, authenticated;

create table if not exists public.ai_register_review_events (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.ai_register_reviews(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null check (action in ('approved','flagged','reclassified')),
  previous_classification text,
  final_classification text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists ai_register_review_events_review_idx on public.ai_register_review_events(review_id,created_at desc);
alter table public.ai_register_review_events enable row level security;
revoke all on public.ai_register_review_events from anon, authenticated;

commit;
