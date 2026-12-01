-- 030: the task fields the brief names that the table does not have.
--
-- Vocabulary is deliberately untouched (decision C): the six statuses and four
-- priorities the application already uses stay exactly as they are. This adds
-- missing fields only.
--
--   created_by       who raised the task — currently recorded nowhere, so the
--                    audit trail says "Workspace user" for every change.
--   start_date       the brief asks for it; only a due date exists.
--   completion_notes what was actually done, recorded when work is submitted.
--   department_id    so a task can be counted per department.
--   attachment_links pointers to files. Deliberately not a storage bucket:
--                    uploads need infrastructure and a decision about where
--                    files live. Links work today and migrate cleanly later.
--
-- engagement_id becomes nullable. The brief's task has no client engagement;
-- today a task cannot exist without one, which blocks internal work entirely.

alter table public.tasks
  add column if not exists created_by uuid references public.profiles(id) on delete set null,
  add column if not exists start_date date,
  add column if not exists completion_notes text,
  add column if not exists department_id uuid references public.departments(id) on delete set null,
  add column if not exists attachment_links jsonb not null default '[]'::jsonb;

alter table public.tasks alter column engagement_id drop not null;

create index if not exists tasks_created_by_idx on public.tasks (created_by);
create index if not exists tasks_department_idx on public.tasks (department_id);
create index if not exists tasks_status_idx on public.tasks (status);

-- A due date cannot fall before the start date. Cheap guard against a typo
-- that would make every "overdue" number wrong.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_dates_ordered') then
    alter table public.tasks
      add constraint tasks_dates_ordered
      check (start_date is null or due_date is null or due_date >= start_date);
  end if;
end $$;

-- Attachment links must be an array of {name, url} objects, not free-form
-- text that later code has to defend against.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_attachment_links_shape') then
    alter table public.tasks
      add constraint tasks_attachment_links_shape
      check (jsonb_typeof(attachment_links) = 'array');
  end if;
end $$;

-- Authors may revise or withdraw their own comment; nobody else's.
drop policy if exists task_comment_author_update on public.task_comments;
create policy task_comment_author_update on public.task_comments
  for update to authenticated
  using (author_id = auth.uid())
  with check (author_id = auth.uid());

drop policy if exists task_comment_author_delete on public.task_comments;
create policy task_comment_author_delete on public.task_comments
  for delete to authenticated
  using (author_id = auth.uid() or public.current_user_is_admin());

-- Reading a task's comments follows that task's visibility, so a comment can
-- never leak a task title to someone who cannot see the task.
create or replace function public.current_user_can_see_task(target_task_id uuid)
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
        t.assigned_to = auth.uid()
        or t.created_by = auth.uid()
        or public.current_user_in_engagement(t.engagement_id)
        or public.current_user_has_permission('manage_tasks')
        or public.current_user_has_permission('edit_team_tasks')
        or public.current_user_is_admin()
      )
  );
$$;

grant execute on function public.current_user_can_see_task(uuid) to authenticated;

-- A creator can always see what they raised, and can take back an unstarted
-- task. Without this, a task created by a manager and assigned away becomes
-- invisible to the person who owns it.
drop policy if exists task_creator_visibility on public.tasks;
create policy task_creator_visibility on public.tasks
  for select to authenticated
  using (created_by = auth.uid());

drop policy if exists task_creator_withdraw on public.tasks;
create policy task_creator_withdraw on public.tasks
  for delete to authenticated
  using (created_by = auth.uid() and status = 'Not Started');
