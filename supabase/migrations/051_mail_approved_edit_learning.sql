begin;

create table if not exists public.mail_style_learning (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  approved_edit_count integer not null default 0 check (approved_edit_count >= 0),
  total_original_words bigint not null default 0 check (total_original_words >= 0),
  total_final_words bigint not null default 0 check (total_final_words >= 0),
  last_approved_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.mail_style_learning enable row level security;
revoke all on public.mail_style_learning from anon, authenticated;

create or replace function public.record_mail_style_feedback(
  p_profile_id uuid,
  p_original_words integer,
  p_final_words integer
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_profile_id is null or p_original_words < 0 or p_final_words < 0
    or p_original_words > 3000 or p_final_words > 3000 then
    raise exception 'Invalid mail style feedback';
  end if;
  insert into public.mail_style_learning(profile_id, approved_edit_count, total_original_words, total_final_words, last_approved_at, updated_at)
  values (p_profile_id, 1, p_original_words, p_final_words, now(), now())
  on conflict (profile_id) do update set
    approved_edit_count = public.mail_style_learning.approved_edit_count + 1,
    total_original_words = public.mail_style_learning.total_original_words + excluded.total_original_words,
    total_final_words = public.mail_style_learning.total_final_words + excluded.total_final_words,
    last_approved_at = now(),
    updated_at = now();
end;
$$;
revoke all on function public.record_mail_style_feedback(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.record_mail_style_feedback(uuid, integer, integer) to service_role;

commit;
