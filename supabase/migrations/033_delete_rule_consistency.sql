-- 033: make the delete rule mean one thing in both places.
--
-- 030 allowed a creator to withdraw an unstarted task. 032's function then
-- allowed a creator to delete at any status, and because Postgres ORs
-- permissive policies the older, narrower rule was silently redundant. The
-- intent is the stricter one: withdraw a draft, but once work has started only
-- a holder of delete_team_tasks may remove it.
drop policy if exists task_creator_withdraw on public.tasks;

create or replace function public.current_user_can_delete_task(target_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.tasks t
    where t.id = target_task_id
      and t.status <> 'Completed'
      and (
        public.current_user_is_admin()
        or public.current_user_has_permission('delete_team_tasks')
        or (
          t.status = 'Not Started'
          and (
            t.created_by = auth.uid()
            or (public.current_user_has_permission('delete_own_tasks') and t.assigned_to = auth.uid())
          )
        )
      )
  );
$$;
