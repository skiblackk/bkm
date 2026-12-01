-- 028: the employee record the brief describes, as data rather than free text.
--
-- The directory already exists on `profiles` (name, email, phone, role,
-- active). What it lacks is the organisational context: a staff number, a
-- department, a job title and a reporting line. Those are added here, and
-- `departments` gets its own table so the client can create their own rather
-- than choosing from a list we invented.
--
-- Deliberately NOT changed: the task status and priority vocabularies. The
-- application already uses six statuses and four priorities, and renaming
-- them here would break every screen and row that exists before the code
-- change ships. That swap is code and SQL together, as one deploy.

create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  manager_id uuid references public.profiles(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists departments_manager_idx on public.departments (manager_id);

-- The employee record.
alter table public.profiles
  add column if not exists employee_number text,
  add column if not exists job_title text,
  add column if not exists department_id uuid references public.departments(id) on delete set null,
  add column if not exists reports_to uuid references public.profiles(id) on delete set null,
  add column if not exists employment_status text not null default 'Active',
  add column if not exists photo_url text,
  add column if not exists joined_on date;

-- Employment status is a closed set: anything else is a typo that would make
-- the directory filter lie.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_employment_status_check') then
    alter table public.profiles
      add constraint profiles_employment_status_check
      check (employment_status in ('Active', 'On Leave', 'Probation', 'Suspended', 'Terminated'));
  end if;
end $$;

-- Two people cannot share a staff number.
create unique index if not exists profiles_employee_number_key
  on public.profiles (lower(employee_number))
  where employee_number is not null;

create index if not exists profiles_department_idx on public.profiles (department_id);
create index if not exists profiles_reports_to_idx on public.profiles (reports_to);

-- A reporting line must not point at itself; longer cycles are stopped by the
-- application when it writes, which is where the chain is walked.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_reports_to_not_self') then
    alter table public.profiles
      add constraint profiles_reports_to_not_self check (reports_to is null or reports_to <> id);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Row Level Security
--
-- Read: an administrator sees the whole directory. Otherwise you may see
-- yourself, the person you report to, and the people who report to you — the
-- smallest set that makes "reporting manager" and "my team" work without
-- handing every employee the salary-grade facts of the whole company.
--
-- Write: administrators only, or an update to your own row which the existing
-- profiles_privilege_guard() still polices for role, admin status, approval
-- status and active status.
-- ---------------------------------------------------------------------------
alter table public.departments enable row level security;

do $$
begin
  drop policy if exists departments_read on public.departments;
  create policy departments_read on public.departments
    for select to authenticated
    using (
      public.current_user_is_admin()
      or public.current_user_has_permission('view_staff_profiles')
      or manager_id = auth.uid()
      or exists (
        select 1 from public.profiles me
        where me.id = auth.uid() and me.department_id = departments.id
      )
    );

  drop policy if exists departments_manage on public.departments;
  create policy departments_manage on public.departments
    for all to authenticated
    using (public.current_user_is_admin() or public.current_user_has_permission('manage_staff_profiles'))
    with check (public.current_user_is_admin() or public.current_user_has_permission('manage_staff_profiles'));
end $$;

do $$
begin
  drop policy if exists directory_read_scope on public.profiles;
  create policy directory_read_scope on public.profiles
    for select to authenticated
    using (
      id = auth.uid()
      or public.current_user_is_admin()
      or public.current_user_has_permission('view_staff_profiles')
      or reports_to = auth.uid()
      or id in (select p.reports_to from public.profiles p where p.id = auth.uid())
    );
end $$;

-- The employee number is assigned once and is the client's record of a person,
-- not something an employee may edit. Administrators keep the override.
create or replace function public.profiles_employee_number_guard()
returns trigger
language plpgsql
security definer
set search_path to public
as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if NEW.employee_number is distinct from OLD.employee_number
     and not public.current_user_is_admin()
     and not public.current_user_has_permission('manage_staff_profiles') then
    raise exception 'An employee number is assigned by an administrator and cannot be changed';
  end if;
  return NEW;
end;
$$;

drop trigger if exists profiles_employee_number_guard on public.profiles;
create trigger profiles_employee_number_guard
  before update on public.profiles
  for each row execute function public.profiles_employee_number_guard();

-- Departments the brief lists, plus room for their own.
insert into public.departments (name, description) values
  ('Human Resources', 'People, hiring and staff welfare'),
  ('Finance', 'Accounting, tax and financial control'),
  ('Operations', 'Service delivery and audit operations'),
  ('Sales', 'Business development and client relationships'),
  ('Marketing', 'Brand and communications'),
  ('IT', 'Systems, access and support')
on conflict (name) do nothing;
