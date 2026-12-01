-- 029: repair the recursion 028 introduced.
--
-- `directory_read_scope` queried public.profiles from inside a policy on
-- public.profiles. Postgres refuses to evaluate that: every read re-enters the
-- policy and the query dies with 42P17. The subquery has to move into a
-- SECURITY DEFINER function, which runs with the definer's rights and
-- therefore does not trigger RLS on the table it inspects.
--
-- Caught by testing as a real non-admin user rather than with the service key,
-- which bypasses RLS entirely and would never have shown it.

create or replace function public.current_user_manager_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select reports_to from public.profiles where id = auth.uid();
$$;

create or replace function public.current_user_department_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select department_id from public.profiles where id = auth.uid();
$$;

revoke all on function public.current_user_manager_id() from public;
revoke all on function public.current_user_department_id() from public;
grant execute on function public.current_user_manager_id() to authenticated;
grant execute on function public.current_user_department_id() to authenticated;

-- Now the policy can stay in the same shape and stop recursing.
drop policy if exists directory_read_scope on public.profiles;
create policy directory_read_scope on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or public.current_user_is_admin()
    or public.current_user_has_permission('view_staff_profiles')
    or reports_to = auth.uid()
    or id = public.current_user_manager_id()
  );

drop policy if exists departments_read on public.departments;
create policy departments_read on public.departments
  for select to authenticated
  using (
    public.current_user_is_admin()
    or public.current_user_has_permission('view_staff_profiles')
    or manager_id = auth.uid()
    or id = public.current_user_department_id()
  );
