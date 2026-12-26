begin;

-- 052_compliance_calendar.sql — Module A: statutory compliance calendar.
-- Tables: obligation types, per-client obligations, and generated deadlines.
-- Additive only. RLS follows the service-role-only pattern of the AI and
-- register tables; assignee/team/all visibility is enforced in the API layer.

-- 1. Obligation types (the catalogue of statutory filings BKM tracks) --------
create table if not exists public.obligation_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text not null check (category in ('tax', 'payroll', 'statutory', 'audit', 'sector')),
  frequency text not null check (frequency in ('monthly', 'quarterly', 'annual', 'one-off')),
  default_due_day integer not null check (default_due_day between 1 and 31),
  default_due_month integer check (default_due_month between 1 and 12),
  default_due_rule text not null default '',
  requires_proof boolean not null default false,
  active boolean not null default true,
  verify_note text not null default 'verify against current regulations',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists obligation_types_category_idx on public.obligation_types(category, active);
alter table public.obligation_types enable row level security;
revoke all on public.obligation_types from anon, authenticated;

-- 2. Per-client obligations (which obligations apply to which client) -------
create table if not exists public.client_obligations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  obligation_type_id uuid not null references public.obligation_types(id) on delete cascade,
  frequency_override text check (frequency_override in ('monthly', 'quarterly', 'annual', 'one-off')),
  due_day_override integer check (due_day_override between 1 and 31),
  active boolean not null default true,
  assignee_id uuid references public.profiles(id) on delete set null,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(client_id, obligation_type_id)
);
create index if not exists client_obligations_client_idx on public.client_obligations(client_id, active);
create index if not exists client_obligations_assignee_idx on public.client_obligations(assignee_id);
alter table public.client_obligations enable row level security;
revoke all on public.client_obligations from anon, authenticated;

-- 3. Deadlines (one row per obligation per period, generated forward) --------
create table if not exists public.deadlines (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  obligation_type_id uuid not null references public.obligation_types(id) on delete cascade,
  client_obligation_id uuid references public.client_obligations(id) on delete set null,
  period_label text not null,
  due_date date not null,
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'filed', 'acknowledgement_saved', 'paid', 'overdue', 'waived')),
  assignee_id uuid references public.profiles(id) on delete set null,
  engagement_id uuid references public.engagements(id) on delete set null,
  proof_document_id uuid,
  completed_by uuid references public.profiles(id) on delete set null,
  completed_at timestamptz,
  reminder_log jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(client_id, obligation_type_id, period_label)
);
create index if not exists deadlines_due_status_idx on public.deadlines(due_date, status);
create index if not exists deadlines_client_idx on public.deadlines(client_id, due_date);
create index if not exists deadlines_assignee_idx on public.deadlines(assignee_id, status);
alter table public.deadlines enable row level security;
revoke all on public.deadlines from anon, authenticated;

-- 4. Compliance permission catalogue rows (idempotent) ----------------------
insert into public.permissions (permission_key, workspace, action, description, is_sensitive, is_legacy) values
  ('view_compliance', 'compliance', 'view', 'View assigned and permitted compliance deadlines', false, false),
  ('manage_compliance', 'compliance', 'manage', 'Manage compliance obligations and deadline status', true, false),
  ('manage_obligation_types', 'compliance', 'manage', 'Manage statutory obligation types and due rules', true, false)
on conflict (permission_key) do update set
  workspace = excluded.workspace,
  action = excluded.action,
  description = excluded.description,
  is_sensitive = excluded.is_sensitive,
  is_legacy = excluded.is_legacy;

-- 5. Grant the new permissions to the role templates (idempotent) ------------
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from ( values
  ('System Administrator', 'view_compliance'),
  ('System Administrator', 'manage_compliance'),
  ('System Administrator', 'manage_obligation_types'),
  ('Operations Manager', 'view_compliance'),
  ('Operations Manager', 'manage_compliance'),
  ('Audit Manager', 'view_compliance'),
  ('Audit Manager', 'manage_compliance'),
  ('Senior Auditor', 'view_compliance'),
  ('Audit Associate', 'view_compliance'),
  ('Finance Lead', 'view_compliance'),
  ('General Staff', 'view_compliance')
) as seed(role_name, permission_key)
join public.roles r on r.name = seed.role_name
join public.permissions p on p.permission_key = seed.permission_key
on conflict do nothing;

-- 6. Seed the statutory obligation catalogue ---------------------------------
-- Every default carries a verify note: regulations change and this catalogue
-- must never be presented as authoritative without confirmation.
insert into public.obligation_types (name, category, frequency, default_due_day, default_due_month, default_due_rule, requires_proof) values
  ('VAT Return', 'tax', 'monthly', 20, null, 'Due by the 20th of the following month', true),
  ('PAYE Return', 'payroll', 'monthly', 10, null, 'Due by the 10th of the following month', true),
  ('Withholding Tax Return', 'tax', 'monthly', 20, null, 'Due by the 20th of the following month', true),
  ('Instalment Tax', 'tax', 'quarterly', 20, null, 'Due by the 20th of the month following quarter end', true),
  ('Corporate Income Tax Return', 'tax', 'annual', 30, 6, 'Due six months after the end of the financial year', true),
  ('Individual Income Tax Return', 'tax', 'annual', 30, 6, 'Due by 30 June following the year of income', true),
  ('NSSF Contributions', 'payroll', 'monthly', 15, null, 'Due by the 15th of the following month', false),
  ('SHIF Contributions', 'payroll', 'monthly', 15, null, 'Due by the 15th of the following month', false),
  ('Housing Levy', 'payroll', 'monthly', 15, null, 'Due by the 15th of the following month', false),
  ('Annual Returns to the Registrar', 'statutory', 'annual', 30, 4, 'Due by 30 April following the financial year', true),
  ('Audit Report Due Date', 'audit', 'annual', 30, 3, 'Engagement-specific audit report deadline', true),
  ('SASRA Return', 'sector', 'annual', 30, 6, 'Sector-specific regulator return; verify current requirement', false),
  ('NGO Annual Return', 'sector', 'annual', 30, 6, 'NGO annual return; verify current requirement', true),
  ('UFAA Reporting', 'sector', 'annual', 30, 6, 'Sector-specific reporting; verify current requirement', false)
on conflict (name) do update set
  category = excluded.category,
  frequency = excluded.frequency,
  default_due_day = excluded.default_due_day,
  default_due_month = excluded.default_due_month,
  default_due_rule = excluded.default_due_rule,
  requires_proof = excluded.requires_proof,
  updated_at = now();

commit;
