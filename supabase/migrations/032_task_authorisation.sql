-- 032: close two authorisation holes found by testing as a real employee.
--
-- 1. EDITING SOMEONE ELSE'S TASK
--    The application checked "do you hold edit_own_tasks", then updated by id
--    with no ownership condition. An employee with that permission marked a
--    manager's unassigned task as Completed — an approval a manager never gave.
--
--    The per-action permission in the API is necessary but not sufficient: the
--    API runs with the service key, so the row-level question ("is this yours
--    to change?") has to be answered in the database or it is not answered at
--    all.
--
-- 2. A COMPLETED TASK WAS DELETED ANYWAY
--    The application refused the delete, then the repository deleted by id
--    with no status condition, so the refusal was decorative. Deletion is now
--    also conditioned in SQL.

create or replace function public.current_user_can_edit_task(target_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.tasks t
    where t.id = target_task_id
      and (
        public.current_user_is_admin()
        or public.current_user_has_permission('manage_tasks')
        or public.current_user_has_permission('edit_team_tasks')
        or (
          public.current_user_has_permission('edit_own_tasks')
          and (t.assigned_to = auth.uid() or t.created_by = auth.uid())
        )
      )
  );
$$;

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
      -- Completed work is a record of what happened; nobody deletes it.
      and t.status <> 'Completed'
      and (
        public.current_user_is_admin()
        or public.current_user_has_permission('delete_team_tasks')
        or (t.created_by = auth.uid())
        or (
          public.current_user_has_permission('delete_own_tasks')
          and t.assigned_to = auth.uid()
          and t.status = 'Not Started'
        )
      )
  );
$$;

grant execute on function public.current_user_can_edit_task(uuid) to authenticated;
grant execute on function public.current_user_can_delete_task(uuid) to authenticated;

-- Tighten the table policies to the same rules, so anything that reaches the
-- database directly (a replayed token, a future client, a script) meets them.
drop policy if exists "task updates" on public.tasks;
create policy "task updates" on public.tasks
  for update to authenticated
  using (public.current_user_can_edit_task(id))
  with check (public.current_user_can_edit_task(id));

drop policy if exists "task deletion" on public.tasks;
create policy "task deletion" on public.tasks
  for delete to authenticated
  using (public.current_user_can_delete_task(id));
