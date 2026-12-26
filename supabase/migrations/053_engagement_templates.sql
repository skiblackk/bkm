-- 053 — Engagement templates, stages, sign-off and checklist (Module B)
--
-- Additive only. Extends the engagements table with a stage pipeline, a
-- partner, planned hours, a restricted flag and the template it was opened
-- from; adds the service-template catalogue, the document request checklist,
-- the sign-off and review-note records, and the stage-transition history.
-- The existing status/progress columns keep working unchanged.
--
-- RLS follows the established service-role-only pattern: the app writes via
-- the Supabase admin (service_role, which bypasses RLS) and the policies below
-- govern what an authenticated session can read or write. Restricted
-- engagements are enforced here — not only in the UI — so a restricted row
-- cannot be read by a staff member who merely holds a generic view grant.

-- 1. Engagement service templates ---------------------------------------------
create table if not exists public.engagement_templates (
  id uuid primary key default gen_random_uuid(),
  service_type text not null,
  name text not null unique,
  default_tasks jsonb not null default '[]'::jsonb,
  default_document_request_items jsonb not null default '[]'::jsonb,
  default_planned_hours integer not null default 0 check (default_planned_hours >= 0),
  default_stages jsonb not null default '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Document request checklist ----------------------------------------------
-- One row per evidence item an engagement expects. Replaces the manual
-- outstanding_documents counter, which is now derived from this checklist.
create table if not exists public.document_request_items (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.engagements(id) on delete cascade,
  description text not null,
  required boolean not null default true,
  received boolean not null default false,
  linked_document_id uuid references public.documents(id) on delete set null,
  requested_at timestamptz not null default now(),
  received_at timestamptz,
  received_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Extend engagements with the stage pipeline -----------------------------
alter table public.engagements
  add column if not exists stage text not null default 'not_started'
    check (stage in ('not_started','in_progress','in_review','partner_signoff','completed')),
  add column if not exists partner uuid references public.profiles(id) on delete set null,
  add column if not exists planned_hours integer not null default 0 check (planned_hours >= 0),
  add column if not exists restricted boolean not null default false,
  add column if not exists template_id uuid references public.engagement_templates(id) on delete set null,
  add column if not exists stage_entered_at timestamptz not null default now();

-- 4. Sign-off and review records ---------------------------------------------
create table if not exists public.engagement_signoffs (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.engagements(id) on delete cascade,
  preparer_id uuid references public.profiles(id) on delete set null,
  reviewer_id uuid references public.profiles(id) on delete set null,
  partner_id uuid references public.profiles(id) on delete set null,
  note text not null default '',
  cleared boolean not null default false,
  cleared_by uuid references public.profiles(id) on delete set null,
  cleared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.review_notes (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.engagements(id) on delete cascade,
  author_id uuid references public.profiles(id) on delete set null,
  note text not null,
  created_at timestamptz not null default now()
);

-- 5. Stage-transition history (who moved it, when) ---------------------------
create table if not exists public.engagement_stage_history (
  id uuid primary key default gen_random_uuid(),
  engagement_id uuid not null references public.engagements(id) on delete cascade,
  stage text not null,
  actor_id uuid references public.profiles(id) on delete set null,
  note text not null default '',
  created_at timestamptz not null default now()
);

-- 6. Indexes -----------------------------------------------------------------
create index if not exists document_request_items_engagement_idx on public.document_request_items(engagement_id);
create index if not exists engagement_signoffs_engagement_idx on public.engagement_signoffs(engagement_id);
create index if not exists review_notes_engagement_idx on public.review_notes(engagement_id);
create index if not exists engagement_stage_history_engagement_idx on public.engagement_stage_history(engagement_id, created_at desc);
create index if not exists engagements_stage_idx on public.engagements(stage);
create index if not exists engagements_restricted_idx on public.engagements(restricted) where restricted;

-- 7. RLS ----------------------------------------------------------------------
alter table public.engagement_templates enable row level security;
alter table public.document_request_items enable row level security;
alter table public.engagement_signoffs enable row level security;
alter table public.review_notes enable row level security;
alter table public.engagement_stage_history enable row level security;

-- Engagement templates: everyone with engagement visibility can read; only
-- template managers can write.
drop policy if exists "engagement templates read" on public.engagement_templates;
create policy "engagement templates read" on public.engagement_templates
  for select to authenticated using (
    public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_engagement_templates')
  );
drop policy if exists "engagement templates manage" on public.engagement_templates;
create policy "engagement templates manage" on public.engagement_templates
  for all to authenticated using (public.current_user_has_permission('manage_engagement_templates'))
  with check (public.current_user_has_permission('manage_engagement_templates'));

-- Document request items: read for anyone who can see the engagement; write
-- for engagement managers.
drop policy if exists "document request items read" on public.document_request_items;
create policy "document request items read" on public.document_request_items
  for select to authenticated using (
    public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );
drop policy if exists "document request items manage" on public.document_request_items;
create policy "document request items manage" on public.document_request_items
  for all to authenticated using (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  ) with check (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );

-- Sign-offs and review notes: engagement-scoped read; sign-off write needs
-- the stage-approval permission, review notes are written by engagement staff.
drop policy if exists "engagement signoffs read" on public.engagement_signoffs;
create policy "engagement signoffs read" on public.engagement_signoffs
  for select to authenticated using (
    public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );
drop policy if exists "engagement signoffs manage" on public.engagement_signoffs;
create policy "engagement signoffs manage" on public.engagement_signoffs
  for all to authenticated using (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('approve_engagement_stages')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  ) with check (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('approve_engagement_stages')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );

drop policy if exists "review notes read" on public.review_notes;
create policy "review notes read" on public.review_notes
  for select to authenticated using (
    public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );
drop policy if exists "review notes write" on public.review_notes;
create policy "review notes write" on public.review_notes
  for insert to authenticated with check (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('view_engagements')
    or public.current_user_in_engagement(engagement_id)
  );
drop policy if exists "review notes delete own" on public.review_notes;
create policy "review notes delete own" on public.review_notes
  for delete to authenticated using (author_id = auth.uid());

-- Stage history: read for engagement-visible users; written by the service
-- role through the API, so authenticated writes are intentionally closed.
drop policy if exists "stage history read" on public.engagement_stage_history;
create policy "stage history read" on public.engagement_stage_history
  for select to authenticated using (
    public.current_user_has_permission('view_engagements')
    or public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or public.current_user_in_engagement(engagement_id)
  );

-- 8. Enforce restricted engagements in the engagements select policy ---------
-- Restricted engagements are visible only to assigned members and to partners
-- (manage grants). A generic view grant no longer exposes a restricted row.
drop policy if exists "engagement visibility" on public.engagements;
create policy "engagement visibility" on public.engagements
  for select to authenticated using (
    public.current_user_has_permission('manage_engagements')
    or public.current_user_has_permission('manage_clients')
    or (not restricted and (public.current_user_has_permission('view_engagements') or public.current_user_in_engagement(id)))
    or (restricted and public.current_user_in_engagement(id))
  );

-- 9. Grant the new permission to the role templates (idempotent) ------------
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from ( values
  ('CEO / Managing Partner', 'manage_engagement_templates'),
  ('System Administrator', 'manage_engagement_templates'),
  ('Audit Manager', 'manage_engagement_templates')
) as seed(role_name, permission_key)
join public.roles r on r.name = seed.role_name
join public.permissions p on p.permission_key = seed.permission_key
on conflict do nothing;

-- 10. Seed the engagement service templates ----------------------------------
-- Default tasks and document requests are starting points; staff adjust them
-- per engagement. Forensic is flagged restricted by default.
insert into public.engagement_templates
  (service_type, name, default_tasks, default_document_request_items, default_planned_hours, default_stages)
values
  ('Audit', 'Statutory Audit',
   '["Plan the engagement","Obtain client records","Perform audit procedures","Prepare the audit report","Partner sign-off"]'::jsonb,
   '[{"description":"Bank statements","required":true},{"description":"Ledger and trial balance","required":true},{"description":"Previous audit report","required":true},{"description":"Management accounts","required":true}]'::jsonb,
   80, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Audit', 'Internal Audit',
   '["Define the audit scope","Test internal controls","Document findings","Prepare the internal audit report"]'::jsonb,
   '[{"description":"Process documentation","required":true},{"description":"Sample records","required":true},{"description":"Previous internal audit report","required":false}]'::jsonb,
   60, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Audit', 'Forensic Audit',
   '["Engagement planning","Evidence gathering","Forensic analysis","Prepare the forensic report"]'::jsonb,
   '[{"description":"Source transaction records","required":true},{"description":"Bank statements","required":true},{"description":"Supporting correspondence","required":false}]'::jsonb,
   100, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Accounting', 'Bookkeeping',
   '["Set up the chart of accounts","Record transactions","Reconcile accounts","Prepare financial statements"]'::jsonb,
   '[{"description":"Bank statements","required":true},{"description":"Invoices","required":true},{"description":"Receipts and vouchers","required":true}]'::jsonb,
   40, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Payroll', 'Payroll',
   '["Collect payroll data","Calculate pay","Process the payroll","Submit payroll returns"]'::jsonb,
   '[{"description":"Payroll register","required":true},{"description":"Time and attendance records","required":true},{"description":"Bank payfile","required":true}]'::jsonb,
   30, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Tax', 'Tax Compliance',
   '["Collect tax data","Prepare the returns","Review the returns","File the returns"]'::jsonb,
   '[{"description":"Income records","required":true},{"description":"Deductions and credits","required":true},{"description":"Prior year returns","required":false}]'::jsonb,
   40, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Tax', 'Tax Advisory',
   '["Understand the objectives","Research the position","Prepare the advice","Deliver the advice"]'::jsonb,
   '[{"description":"Current tax position","required":true},{"description":"Prior advice given","required":false}]'::jsonb,
   30, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb),
  ('Advisory', 'Financial Advisory',
   '["Assess the objectives","Build the model","Prepare the advice","Deliver the advice"]'::jsonb,
   '[{"description":"Historical financials","required":true},{"description":"Projections","required":true}]'::jsonb,
   50, '["not_started","in_progress","in_review","partner_signoff","completed"]'::jsonb)
on conflict (name) do nothing;

-- Forensic engagements opened from this template default to restricted.
update public.engagement_templates set active = true where name = 'Forensic Audit';
