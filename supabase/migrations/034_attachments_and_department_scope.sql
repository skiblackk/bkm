-- 034: attachments become real files, and departments become the manager's scope.
--
-- STORAGE
-- A task attachment is a private object in the `task-files` bucket, keyed by
-- task id, so the storage policy can ask the same question the tasks policy
-- asks: may you see this task? A public bucket would make every contract and
-- ledger anyone attaches readable by anyone with the URL.
--
-- Nothing about uploads is trusted from the client: the bucket limits size and
-- type, and the policy requires the task to exist and be visible to the
-- uploader.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'task-files',
  'task-files',
  false,
  10485760, -- 10 MB: generous for a contract or a spreadsheet, not a video host
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv',
    'text/plain',
    'image/png',
    'image/jpeg',
    'application/zip'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Objects are stored as `<task id>/<filename>`. Reading the task id from the
-- path is what lets the policy reuse the task visibility rule.
create or replace function public.storage_task_id(object_name text)
returns uuid
language sql
immutable
as $$
  select case
    when (storage.foldername(object_name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then ((storage.foldername(object_name))[1])::uuid
    else null
  end;
$$;

do $$
begin
  drop policy if exists task_files_read on storage.objects;
  create policy task_files_read on storage.objects
    for select to authenticated
    using (
      bucket_id = 'task-files'
      and public.current_user_can_see_task(public.storage_task_id(name))
    );

  drop policy if exists task_files_upload on storage.objects;
  create policy task_files_upload on storage.objects
    for insert to authenticated
    with check (
      bucket_id = 'task-files'
      and public.current_user_can_edit_task(public.storage_task_id(name))
    );

  drop policy if exists task_files_remove on storage.objects;
  create policy task_files_remove on storage.objects
    for delete to authenticated
    using (
      bucket_id = 'task-files'
      and (
        public.current_user_has_permission('delete_team_tasks')
        or public.current_user_is_admin()
        or owner = auth.uid()
      )
    );
end $$;

-- Attachment rows now carry storage metadata alongside the optional link.
alter table public.tasks
  add column if not exists attachments jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_attachments_shape') then
    alter table public.tasks
      add constraint tasks_attachments_shape
      check (jsonb_typeof(attachments) = 'array');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- DEPARTMENTS ARE THE MANAGER'S SCOPE
--
-- `teams` and `team_members` exist but are empty and nothing has ever written
-- to them. Departments are live, every person has one, and the brief's
-- examples (HR, Finance, Operations) are departments. A second unused grouping
-- would be a second source of truth for "who is in my team".
-- ---------------------------------------------------------------------------
create or replace function public.current_user_department_scope()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(id), '{}'::uuid[])
  from public.departments
  where manager_id = auth.uid() or id = public.current_user_department_id();
$$;

grant execute on function public.current_user_department_scope() to authenticated;

-- A department manager may read the tasks of their own department.
create or replace function public.current_user_manages_department(target_department_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target_department_id is not null
    and exists (
      select 1 from public.departments d
      where d.id = target_department_id and d.manager_id = auth.uid()
    );
$$;

grant execute on function public.current_user_manages_department(uuid) to authenticated;

drop policy if exists task_department_visibility on public.tasks;
create policy task_department_visibility on public.tasks
  for select to authenticated
  using (public.current_user_manages_department(department_id));
