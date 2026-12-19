begin;
create table if not exists public.ai_memories (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  assistant text not null check (assistant in ('shared','work','mail','register','copilot')),
  label text not null,
  content text not null check (length(content) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(profile_id, assistant, label)
);
create index if not exists ai_memories_profile_assistant_idx on public.ai_memories(profile_id, assistant, updated_at desc);
alter table public.ai_memories enable row level security;
revoke all on public.ai_memories from anon, authenticated;
commit;
