begin;

-- Actor scope prevents cross-staff draft creation; optional job scope ensures
-- the immediate request processes exactly the handoff it just enqueued.
create or replace function public.bkm_claim_ai_handoff_for_actor(p_actor_id uuid, p_handoff_id uuid default null)
returns table(id uuid, document_id text, actor_id uuid, payload jsonb, attempts integer)
language plpgsql security definer set search_path = public
as $$
begin
  return query
  with candidate as (
    select q.id from public.ai_handoff_queue q
    where q.actor_id = p_actor_id
      and (p_handoff_id is null or q.id = p_handoff_id)
      and q.status in ('pending','failed')
      and q.next_attempt_at <= now()
      and q.attempts < 5
    order by q.created_at
    for update skip locked limit 1
  )
  update public.ai_handoff_queue q
  set status='processing', attempts=q.attempts+1, updated_at=now()
  from candidate c where q.id=c.id
  returning q.id, q.document_id, q.actor_id, q.payload, q.attempts;
end;
$$;
revoke all on function public.bkm_claim_ai_handoff_for_actor(uuid,uuid) from public, anon, authenticated;
grant execute on function public.bkm_claim_ai_handoff_for_actor(uuid,uuid) to service_role;
commit;
