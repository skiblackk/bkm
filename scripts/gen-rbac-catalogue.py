#!/usr/bin/env python3
"""Single source of truth for the BKMOPS permission catalogue and role templates.

Generates:
  supabase/migrations/009_rbac_core.sql   (catalogue seed + RBAC schema + helpers + RLS)
  supabase/migrations/010_role_templates.sql (role template seed)
  lib/permission-catalogue.ts             (TypeScript mirror for UI + API validation)

Re-run after editing CATALOGUE / ROLE_TEMPLATES:  python3 scripts/gen-rbac-catalogue.py
"""
import os, textwrap

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# (permission_key, workspace, action, description, is_sensitive)
CATALOGUE = [
    # 3.1 Dashboard and reporting
    ("view_dashboard", "dashboard", "view", "View the general company dashboard", False),
    ("view_personal_dashboard", "dashboard", "view", "View a personal dashboard with own work", False),
    ("view_team_dashboard", "dashboard", "view", "View team-level dashboards and workload", False),
    ("view_executive_dashboard", "dashboard", "view", "View the executive business-intelligence dashboard", False),
    ("create_reports", "dashboard", "create", "Create operational and analytical reports", False),
    ("view_reports", "dashboard", "view", "View reports the employee is permitted to see", False),
    ("export_reports", "dashboard", "export", "Export reports to files", True),
    ("approve_reports", "dashboard", "approve", "Approve reports for release", True),
    # 3.2 Tasks and workflow
    ("view_tasks", "tasks", "view", "View tasks assigned to the employee and permitted team tasks", False),
    ("create_tasks", "tasks", "create", "Create new tasks", False),
    ("edit_own_tasks", "tasks", "edit", "Edit tasks the employee created or is assigned", False),
    ("edit_team_tasks", "tasks", "edit", "Edit any permitted team or project task", False),
    ("assign_tasks", "tasks", "assign", "Assign tasks to colleagues", False),
    ("reassign_tasks", "tasks", "assign", "Move tasks between assignees", False),
    ("comment_on_tasks", "tasks", "comment", "Comment on tasks", False),
    ("delete_own_tasks", "tasks", "delete", "Delete tasks the employee created", False),
    ("delete_team_tasks", "tasks", "delete", "Delete team or project tasks", True),
    ("approve_task_completion", "tasks", "approve", "Approve task completion and close review stages", False),
    ("create_projects", "projects", "create", "Create personal and permitted team projects", False),
    ("manage_projects", "projects", "manage", "Manage project settings, milestones and archiving", False),
    ("manage_project_members", "projects", "manage", "Add or remove project members", False),
    ("manage_calendars", "tasks", "manage", "Manage company calendars and shared schedules", False),
    # 3.3 Documents and records
    ("view_documents", "documents", "view", "View permitted documents", False),
    ("upload_documents", "documents", "create", "Upload documents and workpapers", False),
    ("edit_own_documents", "documents", "edit", "Edit documents the employee uploaded", False),
    ("edit_team_documents", "documents", "edit", "Edit permitted team or project documents", False),
    ("download_documents", "documents", "download", "Download permitted documents", False),
    ("share_documents", "documents", "share", "Share documents with colleagues inside the company", False),
    ("manage_document_permissions", "documents", "manage", "Change who can access a document", True),
    ("approve_documents", "documents", "approve", "Approve documents and extracted records", True),
    ("archive_documents", "documents", "archive", "Archive documents", False),
    ("delete_documents", "documents", "delete", "Delete documents", True),
    ("view_confidential_documents", "documents", "view", "View documents marked confidential", True),
    # 3.4 Finance and accounting
    ("view_finance", "finance", "view", "View the finance workspace", False),
    ("view_financial_reports", "finance", "view", "View financial statements and reports", False),
    ("create_journal_entries", "finance", "create", "Prepare draft journal entries", False),
    ("edit_draft_journal_entries", "finance", "edit", "Edit draft journal entries", False),
    ("submit_journal_entries", "finance", "submit", "Submit journal entries for approval", False),
    ("approve_journal_entries", "finance", "approve", "Approve journal entries", True),
    ("post_journal_entries", "finance", "post", "Post approved journal entries to the ledger", True),
    ("reverse_journal_entries", "finance", "reverse", "Reverse posted journal entries", True),
    ("manage_accounts", "finance", "manage", "Manage the chart of accounts", True),
    ("manage_accounting_periods", "finance", "manage", "Manage accounting periods", True),
    ("close_accounting_periods", "finance", "close", "Close accounting periods", True),
    ("export_financial_data", "finance", "export", "Export financial data", True),
    ("manage_reconciliations", "finance", "manage", "Prepare and manage reconciliations", False),
    ("approve_reconciliations", "finance", "approve", "Approve reconciliations", True),
    ("view_payroll", "finance", "view", "View payroll records", True),
    # The system bridge: the AgentPlus connection, its keys, the error feed the
    # partner pushes, and whole-database backups. Put behind a grant of its own
    # rather than behind `is_admin`, because an administrator in this firm means
    # "can run the workspace", not "may hold a key to the whole database off-site".
    ("manage_system_bridge", "integrations", "manage", "Manage the partner bridge, its keys and database backups", True),
    # 3.5 People and attendance
    ("view_staff_directory", "people", "view", "View the staff directory", False),
    ("view_own_profile", "people", "view", "View own profile", False),
    ("edit_own_profile", "people", "edit", "Edit permitted personal fields of own profile", False),
    ("view_staff_profiles", "people", "view", "View employee profiles", True),
    ("manage_staff_profiles", "people", "manage", "Create and maintain employee records", True),
    ("view_own_attendance", "people", "view", "View own attendance records", False),
    ("record_own_attendance", "people", "record", "Record own check-in and check-out", False),
    ("view_team_attendance", "people", "view", "View attendance for authorised teams", False),
    ("manage_attendance", "people", "manage", "Correct and manage attendance records", True),
    ("request_leave", "people", "request", "Request leave", False),
    ("approve_leave", "people", "approve", "Approve or decline leave requests", True),
    ("manage_leave", "people", "manage", "Manage leave policy and records", True),
    ("view_hr_reports", "people", "view", "View HR and staff reports", False),
    # 3.6 Communications
    ("send_messages", "communications", "send", "Send internal messages", False),
    ("create_group_conversations", "communications", "create", "Create group conversations", False),
    ("manage_group_conversations", "communications", "manage", "Manage group conversation membership", False),
    ("create_team_channels", "communications", "create", "Create team channels", False),
    ("manage_team_channels", "communications", "manage", "Manage team channels", False),
    ("post_announcements", "communications", "post", "Post company announcements and broadcasts", True),
    ("manage_announcements", "communications", "manage", "Edit or remove company announcements", True),
    ("share_attachments", "communications", "share", "Share attachments in messages", False),
    ("manage_communication_settings", "communications", "manage", "Manage messaging and integration settings", True),
    # 3.7 AI capabilities
    ("use_assistant", "ai", "use", "Use the AI assistant", False),
    ("summarise_documents", "ai", "summarise", "Ask the AI to summarise permitted documents", False),
    ("analyse_documents", "ai", "analyse", "Ask the AI to analyse permitted documents", False),
    ("create_document_drafts", "ai", "draft", "Ask the AI to draft documents from permitted sources", False),
    ("generate_reports", "ai", "generate", "Ask the AI to generate reports from permitted data", False),
    ("analyse_financial_data", "ai", "analyse", "Ask the AI to analyse financial data", True),
    ("analyse_team_data", "ai", "analyse", "Ask the AI to analyse team and workload data", False),
    ("use_approved_integrations", "ai", "integrate", "Use approved external integrations through the AI", False),
    ("execute_approved_ai_actions", "ai", "execute", "Execute AI-prepared actions after human confirmation", True),
    # 3.8 Administration and security
    ("view_user_directory", "administration", "view", "View the user account directory", False),
    ("invite_users", "administration", "invite", "Invite employees to the platform", True),
    ("suspend_users", "administration", "suspend", "Suspend or reactivate user accounts", True),
    ("manage_roles", "administration", "manage", "Create and edit role templates", True),
    ("assign_permissions", "administration", "assign", "Assign roles and permissions to employees", True),
    ("revoke_permissions", "administration", "revoke", "Revoke roles and permissions", True),
    ("view_audit_logs", "administration", "view", "View system audit logs", True),
    ("view_security_logs", "administration", "view", "View security and access logs", True),
    ("manage_workspace_settings", "administration", "manage", "Configure workspace settings", True),
    ("manage_integrations", "administration", "manage", "Manage integrations and webhooks", True),
    ("manage_security_settings", "administration", "manage", "Manage security configuration", True),
    ("manage_retention_settings", "administration", "manage", "Manage data-retention configuration", True),
    # Engagements (internal audit, accounting and advisory work — not a sales pipeline)
    ("view_engagements", "engagements", "view", "View permitted audit and advisory engagements", False),
    ("manage_engagements", "engagements", "manage", "Create and manage assigned engagements", False),
    ("manage_engagement_members", "engagements", "manage", "Assign team members to engagements", False),
    ("prepare_workpapers", "engagements", "prepare", "Prepare engagement workpapers", False),
    ("review_workpapers", "engagements", "review", "Review engagement workpapers", False),
    ("approve_engagement_stages", "engagements", "approve", "Approve engagement review stages", True),
    # Teams
    ("create_teams", "teams", "create", "Create teams", False),
    ("manage_teams", "teams", "manage", "Manage team settings and membership", False),
    # Legacy keys kept for backward compatibility with existing grants and checks
    ("manage_clients", "engagements", "manage", "Legacy: manage clients and engagements", False),
    ("manage_tasks", "tasks", "manage", "Legacy: create and update tasks", False),
    ("manage_documents", "documents", "manage", "Legacy: upload and review documents", False),
    # 3.9 Email (BKM Mail)
    ("connect_mail_account", "mail", "connect", "Connect a personal Google or Microsoft mailbox to BKM Mail", False),
    ("read_own_mail", "mail", "view", "Read and search the employee's own connected mailbox", True),
    ("send_own_mail", "mail", "send", "Send, reply and forward from the employee's own connected mailbox", True),
    ("manage_own_mail_drafts", "mail", "create", "Create, edit and discard drafts in the employee's own mailbox", False),
    ("use_mail_assistant", "mail", "use", "Ask the AI assistant to summarise, explain or draft email content", True),
    ("disconnect_mail_account", "mail", "delete", "Disconnect a mailbox and revoke the stored credentials", False),
]

LEGACY_KEYS = {"manage_clients", "manage_tasks", "manage_documents", "view_dashboard", "use_assistant", "send_messages", "view_finance"}

def keys(*groups, exclude=()):
    out = []
    for g in groups:
        out.extend(g if isinstance(g, list) else [g])
    return [k for k in out if k not in exclude]

def pick(workspace=None, k=None, exclude=()):
    return [c[0] for c in CATALOGUE if (workspace is None or c[1] == workspace) and (k is None or c[0] in k) and c[0] not in exclude]

DASH = pick(workspace="dashboard")
TASKS = pick(workspace="tasks")
PROJECTS = pick(workspace="projects")
DOCS = pick(workspace="documents")
FIN = pick(workspace="finance")
PEOPLE = pick(workspace="people")
COMMS = pick(workspace="communications")
AI = pick(workspace="ai")
ADMIN = pick(workspace="administration")
ENGAGE = pick(workspace="engagements")
TEAMS = pick(workspace="teams")
ALL_KEYS = [c[0] for c in CATALOGUE]

# Role templates exactly per the specification brief, extended only where the
# brief's own duties require it. System Administrator does NOT receive
# view_payroll or view_confidential_documents automatically.
ROLE_TEMPLATES = {
    "CEO / Managing Partner": (
        "Full authorised access across company workspaces, executive reporting, "
        "financial oversight, user oversight and system governance.", True,
        sorted(ALL_KEYS)),
    "System Administrator": (
        "User accounts, invitations, suspensions, role and permission management, "
        "workspace configuration, security and audit logs, integrations.", True,
        sorted(keys(ADMIN, ["view_dashboard", "view_reports", "export_reports", "manage_communication_settings",
                            "post_announcements", "manage_announcements", "view_staff_directory", "view_tasks",
                            "view_documents", "download_documents", "use_assistant", "use_approved_integrations",
                            "view_engagements", "view_own_profile", "edit_own_profile", "view_own_attendance",
                            "record_own_attendance", "request_leave", "send_messages", "create_reports"]))),
    "Operations Manager": (
        "Operational workflows, teams, calendars, attendance monitoring, work "
        "assignment, operational reports and internal document coordination.", False,
        sorted(keys(TASKS, PROJECTS, TEAMS, ["view_dashboard", "view_personal_dashboard", "view_team_dashboard",
                                             "create_reports", "view_reports", "export_reports", "approve_reports"],
                    exclude=["delete_team_tasks"]))),
    "Audit Manager": (
        "Manages assigned audit engagements, engagement tasks, workpaper review, "
        "documents, review stages and engagement reporting.", False,
        sorted(keys(ENGAGE, ["view_dashboard", "view_personal_dashboard", "view_team_dashboard", "create_reports",
                             "view_reports", "export_reports", "approve_reports",
                             "view_tasks", "create_tasks", "edit_own_tasks", "edit_team_tasks", "assign_tasks",
                             "reassign_tasks", "comment_on_tasks", "delete_own_tasks", "approve_task_completion",
                             "view_documents", "upload_documents", "edit_own_documents", "edit_team_documents",
                             "download_documents", "share_documents", "approve_documents", "manage_document_permissions",
                             "archive_documents", "send_messages", "create_group_conversations",
                             "manage_group_conversations", "share_attachments", "use_assistant", "summarise_documents",
                             "analyse_documents", "create_document_drafts", "generate_reports",
                             "view_staff_directory", "view_own_profile", "edit_own_profile", "view_own_attendance",
                             "record_own_attendance", "request_leave", "view_team_attendance"]))),
    "Senior Auditor": (
        "Works on assigned engagements, prepares and reviews workpapers, manages "
        "tasks and documents, and submits work for manager review.", False,
        sorted(keys(["view_engagements", "prepare_workpapers", "review_workpapers"],
                    ["view_dashboard", "view_personal_dashboard", "view_team_dashboard", "create_reports", "view_reports",
                     "view_tasks", "create_tasks", "edit_own_tasks", "comment_on_tasks", "delete_own_tasks",
                     "view_documents", "upload_documents", "edit_own_documents", "download_documents", "share_documents",
                     "send_messages", "create_group_conversations", "share_attachments", "use_assistant",
                     "summarise_documents", "analyse_documents", "create_document_drafts", "view_staff_directory",
                     "view_own_profile", "edit_own_profile", "view_own_attendance", "record_own_attendance", "request_leave"]))),
    "Audit Associate": (
        "Access to assigned engagements and tasks, personal task management, "
        "workpaper upload, comments, authorised document search and the AI assistant.", False,
        sorted(keys(["view_engagements", "prepare_workpapers", "view_dashboard", "view_personal_dashboard",
                     "view_reports", "view_tasks", "create_tasks", "edit_own_tasks", "comment_on_tasks",
                     "delete_own_tasks", "view_documents", "upload_documents", "edit_own_documents",
                     "download_documents", "send_messages", "create_group_conversations", "use_assistant",
                     "summarise_documents", "view_staff_directory", "view_own_profile", "edit_own_profile",
                     "view_own_attendance", "record_own_attendance", "request_leave"]))),
    "Finance Lead": (
        "Accounting workspaces, journal preparation, reconciliations, periods, "
        "financial reporting and delegated approval and posting.", False,
        sorted(keys(FIN, ["view_dashboard", "view_personal_dashboard", "view_team_dashboard", "create_reports",
                          "view_reports", "export_reports", "view_documents", "upload_documents", "edit_own_documents",
                          "download_documents", "use_assistant", "analyse_financial_data", "generate_reports",
                          "send_messages", "view_staff_directory", "view_own_profile", "edit_own_profile",
                          "view_engagements", "manage_reconciliations"]))),
    "HR / Administration": (
        "Employee profiles, attendance, leave processing, staff records, onboarding "
        "and offboarding and authorised staff reports.", False,
        sorted(keys(PEOPLE, ["view_dashboard", "view_personal_dashboard", "view_team_dashboard", "create_reports",
                             "view_reports", "export_reports", "post_announcements", "manage_announcements",
                             "send_messages", "create_group_conversations", "view_tasks", "view_documents",
                             "upload_documents", "edit_own_documents", "download_documents", "use_assistant",
                             "generate_reports"]))),
    "General Staff": (
        "Personal workspace, tasks, calendar, messaging, announcements, permitted "
        "documents, attendance and leave, the AI assistant and team collaboration.", False,
        sorted(keys(["view_dashboard", "view_personal_dashboard", "view_reports",
                     "view_tasks", "create_tasks", "edit_own_tasks", "comment_on_tasks", "delete_own_tasks",
                     "create_projects", "create_teams", "view_documents", "upload_documents", "edit_own_documents",
                     "download_documents", "share_documents", "send_messages", "create_group_conversations",
                     "share_attachments", "view_staff_directory", "view_own_profile", "edit_own_profile",
                     "view_own_attendance", "record_own_attendance", "request_leave", "use_assistant",
                     "summarise_documents"]))),
}

ADMIN_BYPASS_EXCLUSIONS = ["view_payroll", "view_confidential_documents",
                           "read_own_mail", "send_own_mail", "use_mail_assistant",
                           "manage_system_bridge"]
RESOURCE_TYPE_ALLOWLIST = ["engagement", "project", "document", "report", "journal_entry", "team"]
ACCESS_LEVELS = ["view", "contribute", "edit", "manage"]


def sql_seed():
    rows = []
    for key, ws, action, desc, sens in CATALOGUE:
        legacy = "true" if key in LEGACY_KEYS else "false"
        desc_sql = desc.replace("'", "''")
        rows.append(f"  ('{key}', '{ws}', '{action}', '{desc_sql}', {str(sens).lower()}, {legacy})")
    return ",\n".join(rows)


def role_seed():
    rows, grants = [], []
    for name, (desc, system, perms) in ROLE_TEMPLATES.items():
        desc_sql = desc.replace("'", "''")
        rows.append(f"  ('{name}', '{desc_sql}', {str(system).lower()})")
        for p in perms:
            grants.append(f"  ('{name}', '{p}')")
    return ",\n".join(rows), ",\n".join(grants)


M009_HEAD = """-- 009_rbac_core.sql — granular database-driven RBAC core.
-- Generated by scripts/gen-rbac-catalogue.py — edit that file and regenerate
-- rather than editing the catalogue rows below by hand.
-- Additive only: no destructive changes to existing tables or records.

create extension if not exists pgcrypto;

-- 1. Permissions catalogue ---------------------------------------------------
create table if not exists public.permissions (
  id uuid primary key default gen_random_uuid(),
  permission_key text not null unique,
  workspace text not null,
  action text not null,
  description text not null,
  is_sensitive boolean not null default false,
  is_legacy boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.permissions (permission_key, workspace, action, description, is_sensitive, is_legacy) values
@@CATALOGUE_ROWS@@
on conflict (permission_key) do update set
  workspace = excluded.workspace,
  action = excluded.action,
  description = excluded.description,
  is_sensitive = excluded.is_sensitive,
  is_legacy = excluded.is_legacy;

-- 2. Roles extension ---------------------------------------------------------
alter table public.roles add column if not exists is_system_role boolean not null default false;
alter table public.roles add column if not exists is_active boolean not null default true;
alter table public.roles add column if not exists created_by uuid;
alter table public.roles add column if not exists updated_at timestamptz not null default now();

-- 3. Role permissions --------------------------------------------------------
create table if not exists public.role_permissions (
  id uuid primary key default gen_random_uuid(),
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_id uuid not null references public.permissions(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (role_id, permission_id)
);
create index if not exists role_permissions_role_idx on public.role_permissions (role_id);

-- 4. User permissions v2 -----------------------------------------------------
alter table public.user_permissions add column if not exists effect text not null default 'allow';
alter table public.user_permissions drop constraint if exists user_permissions_effect_check;
alter table public.user_permissions add constraint user_permissions_effect_check check (effect in ('allow', 'deny'));
alter table public.user_permissions add column if not exists reason text;
alter table public.user_permissions add column if not exists starts_at timestamptz;
alter table public.user_permissions add column if not exists expires_at timestamptz;
alter table public.user_permissions add column if not exists permission_id uuid references public.permissions(id) on delete set null;
alter table public.user_permissions alter column granted_by drop not null;

-- 5. Teams -------------------------------------------------------------------
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  created_by uuid references public.profiles(id) on delete set null,
  visibility text not null default 'team' check (visibility in ('private', 'team', 'organisation')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  team_role text not null default 'team_member' check (team_role in ('team_owner', 'team_manager', 'team_member')),
  joined_at timestamptz not null default now(),
  unique (team_id, user_id)
);
create index if not exists team_members_user_idx on public.team_members (user_id);

-- 6. Projects ----------------------------------------------------------------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  owner_id uuid references public.profiles(id) on delete set null,
  team_id uuid references public.teams(id) on delete set null,
  visibility text not null default 'team' check (visibility in ('private', 'team', 'organisation')),
  status text not null default 'active' check (status in ('active', 'archived', 'completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  project_role text not null default 'member' check (project_role in ('owner', 'manager', 'member')),
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (project_id, user_id)
);
create index if not exists project_members_user_idx on public.project_members (user_id);

-- 7. Resource access ---------------------------------------------------------
create table if not exists public.resource_access (
  id uuid primary key default gen_random_uuid(),
  resource_type text not null check (resource_type in ('engagement', 'project', 'document', 'report', 'journal_entry', 'team')),
  resource_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  access_level text not null check (access_level in ('view', 'contribute', 'edit', 'manage')),
  granted_by uuid references public.profiles(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (resource_type, resource_id, user_id)
);
create index if not exists resource_access_user_idx on public.resource_access (user_id);
create index if not exists resource_access_resource_idx on public.resource_access (resource_type, resource_id);

-- 8. Approval requests -------------------------------------------------------
create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  request_type text not null,
  resource_type text not null,
  resource_id uuid,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  assigned_approver uuid references public.profiles(id) on delete set null,
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Rejected', 'Cancelled')),
  reason text not null default '',
  decision_note text,
  payload jsonb not null default '{}'::jsonb,
  expires_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists approval_requests_approver_idx on public.approval_requests (assigned_approver, status);
create index if not exists approval_requests_requester_idx on public.approval_requests (requested_by, status);

-- 9. Leave requests (employee self-service) ----------------------------------
create table if not exists public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  leave_type text not null default 'annual',
  starts_on date not null,
  ends_on date not null,
  reason text not null default '',
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Rejected', 'Cancelled')),
  decided_by uuid references public.profiles(id) on delete set null,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index if not exists leave_requests_user_idx on public.leave_requests (user_id, status);

-- 10. Audit events extension -------------------------------------------------
alter table public.audit_events add column if not exists previous_state jsonb;
alter table public.audit_events add column if not exists new_state jsonb;
alter table public.audit_events add column if not exists request_id text;
alter table public.audit_events add column if not exists source text;
alter table public.audit_events add column if not exists reason text;
alter table public.audit_events add column if not exists actor_role_title text;

-- 11. Helper functions -------------------------------------------------------
-- All helpers are SECURITY DEFINER with a pinned search_path and fully
-- qualified references. They evaluate effective permissions from the
-- catalogue: active deny beats everything; then admin bypass except for the
-- explicitly restricted keys; then explicit allow; then role grants.

create or replace function public.current_user_is_active()
returns boolean language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.approval_status = 'approved'
  );
$$;

create or replace function public.current_user_is_admin()
returns boolean language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.profiles p
    left join public.roles r on r.id = p.role_id
    where p.id = auth.uid() and p.active
      and (p.is_admin or coalesce(r.name, '') in ('CEO', 'CEO / Managing Partner', 'Managing Partner', 'Administrator', 'System Administrator'))
  );
$$;

create or replace function public.current_user_has_permission(permission_key text)
returns boolean language sql security definer set search_path = public stable
as $$
  select public.current_user_is_active()
    and not exists (
      select 1 from public.user_permissions up
      where up.user_id = auth.uid()
        and up.permission_key = current_user_has_permission.permission_key
        and up.effect = 'deny'
        and (up.starts_at is null or up.starts_at <= now())
        and (up.expires_at is null or up.expires_at > now())
    )
    and (
      exists (
        select 1 from public.user_permissions up
        where up.user_id = auth.uid()
          and up.permission_key = current_user_has_permission.permission_key
          and up.effect = 'allow'
          and (up.starts_at is null or up.starts_at <= now())
          and (up.expires_at is null or up.expires_at > now())
      )
      or exists (
        select 1
        from public.profiles p
        join public.role_permissions rp on rp.role_id = p.role_id
        join public.permissions perm on perm.id = rp.permission_id
        join public.roles r on r.id = p.role_id
        where p.id = auth.uid() and p.active and r.is_active
          and perm.permission_key = current_user_has_permission.permission_key
      )
      or (public.current_user_is_admin()
          and not (current_user_has_permission.permission_key = any (array['view_payroll', 'view_confidential_documents'])))
    );
$$;

create or replace function public.current_user_effective_permissions()
returns setof text language sql security definer set search_path = public stable
as $$
  with deny as (
    select up.permission_key from public.user_permissions up
    where up.user_id = auth.uid() and up.effect = 'deny'
      and (up.starts_at is null or up.starts_at <= now())
      and (up.expires_at is null or up.expires_at > now())
  ), granted as (
    select up.permission_key from public.user_permissions up
    where up.user_id = auth.uid() and up.effect = 'allow'
      and (up.starts_at is null or up.starts_at <= now())
      and (up.expires_at is null or up.expires_at > now())
    union
    select perm.permission_key
    from public.profiles p
    join public.role_permissions rp on rp.role_id = p.role_id
    join public.permissions perm on perm.id = rp.permission_id
    join public.roles r on r.id = p.role_id
    where p.id = auth.uid() and p.active and r.is_active
    union
    select perm.permission_key from public.permissions perm
    where public.current_user_is_admin()
      and perm.permission_key <> all (array['view_payroll', 'view_confidential_documents'])
  )
  select g.permission_key from granted g where not exists (select 1 from deny d where d.permission_key = g.permission_key)
  union select perm.permission_key from public.permissions perm where perm.permission_key = 'view_dashboard' and public.current_user_is_admin();
$$;

create or replace function public.current_user_is_team_member(target_team_id uuid)
returns boolean language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.team_members tm where tm.team_id = target_team_id and tm.user_id = auth.uid()
  ) or public.current_user_is_admin();
$$;

create or replace function public.current_user_can_access_project(target_project_id uuid)
returns boolean language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.projects pr
    left join public.team_members tm on tm.team_id = pr.team_id and tm.user_id = auth.uid()
    where pr.id = target_project_id
      and (
        pr.owner_id = auth.uid()
        or exists (select 1 from public.project_members pm where pm.project_id = pr.id and pm.user_id = auth.uid())
        or tm.user_id is not null
        or (pr.visibility = 'organisation' and public.current_user_is_active())
      )
  ) or public.current_user_is_admin();
$$;

create or replace function public.current_user_can_access_resource(target_type text, target_id uuid, required_level text)
returns boolean language plpgsql security definer set search_path = public stable
as $$
declare
  levels constant text[] := array['view', 'contribute', 'edit', 'manage'];
  need int;
  have int;
begin
  if not (target_type = any (array['engagement', 'project', 'document', 'report', 'journal_entry', 'team'])) then
    raise exception 'Unknown resource type %', target_type;
  end if;
  if not (required_level = any (levels)) then
    raise exception 'Unknown access level %', required_level;
  end if;
  need := array_position(levels, required_level);
  if public.current_user_is_admin() then
    return true;
  end if;
  select max(array_position(levels, ra.access_level)) into have
  from public.resource_access ra
  where ra.resource_type = target_type and ra.resource_id = target_id and ra.user_id = auth.uid()
    and (ra.expires_at is null or ra.expires_at > now());
  return coalesce(have, 0) >= need;
end;
$$;

-- Legacy helper kept for the 005 policies until migration 011 re-keys them.
create or replace function public.current_profile_has_permission(permission_key text)
returns boolean language sql security definer set search_path = public stable
as $$
  select public.current_user_has_permission(current_profile_has_permission.permission_key);
$$;

create or replace function public.current_profile_is_admin()
returns boolean language sql security definer set search_path = public stable
as $$
  select public.current_user_is_admin();
$$;

-- 12. Guard triggers ---------------------------------------------------------
create or replace function public.rbac_catalogue_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.permissions p where p.permission_key = NEW.permission_key) then
    raise exception 'Unknown permission key % — it is not in the permission catalogue', NEW.permission_key;
  end if;
  select p.id into NEW.permission_id from public.permissions p where p.permission_key = NEW.permission_key;
  if TG_OP = 'UPDATE' and OLD.permission_key <> NEW.permission_key then
    raise exception 'Permission keys cannot be changed — revoke and re-grant instead';
  end if;
  return NEW;
end;
$$;
drop trigger if exists user_permissions_catalogue_guard on public.user_permissions;
create trigger user_permissions_catalogue_guard before insert or update on public.user_permissions
  for each row execute function public.rbac_catalogue_guard();

create or replace function public.profiles_privilege_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if (NEW.role_id is distinct from OLD.role_id) or (NEW.is_admin is distinct from OLD.is_admin)
     or (NEW.approval_status is distinct from OLD.approval_status) or (NEW.active is distinct from OLD.active) then
    if not public.current_user_is_admin() then
      raise exception 'Role, administrator status, approval status and active status can only be changed by an administrator';
    end if;
  end if;
  return NEW;
end;
$$;
drop trigger if exists profiles_privilege_guard on public.profiles;
create trigger profiles_privilege_guard before update on public.profiles
  for each row execute function public.profiles_privilege_guard();

create or replace function public.audit_events_append_only()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    raise exception 'Audit log entries are append-only';
  end if;
  return NEW;
end;
$$;
drop trigger if exists audit_events_append_only on public.audit_events;
create trigger audit_events_append_only before update or delete on public.audit_events
  for each row execute function public.audit_events_append_only();

create or replace function public.journal_entries_sod_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if TG_OP = 'INSERT' then
    if NEW.status in ('Posted', 'Reversed') and NEW.created_by = auth.uid() and not public.current_user_is_admin() then
      raise exception 'Segregation of duties: you cannot post a journal entry you created';
    end if;
    return NEW;
  end if;
  if NEW.status is distinct from OLD.status and NEW.status in ('Approved', 'Posted', 'Reversed') then
    if auth.uid() = OLD.created_by and not public.current_user_is_admin() then
      raise exception 'Segregation of duties: you cannot approve, post or reverse a journal entry you created';
    end if;
  end if;
  return NEW;
end;
$$;
drop trigger if exists journal_entries_sod_guard on public.journal_entries;
create trigger journal_entries_sod_guard before insert or update on public.journal_entries
  for each row execute function public.journal_entries_sod_guard();

-- Status-transition guards: a requester may cancel their own request but can
-- never approve it. Team and project owners cannot mint elevated team roles.
create or replace function public.approval_requests_status_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if NEW.status is distinct from OLD.status then
    if NEW.status in ('Approved', 'Rejected') and not (NEW.assigned_approver = auth.uid() or public.current_user_has_permission('assign_permissions') or public.current_user_is_admin()) then
      raise exception 'Only the assigned approver or an authorised administrator can decide this request';
    end if;
    if NEW.status = 'Cancelled' and OLD.requested_by <> auth.uid() and not public.current_user_is_admin() then
      raise exception 'Only the requester can cancel this request';
    end if;
  end if;
  return NEW;
end;
$$;
drop trigger if exists approval_requests_status_guard on public.approval_requests;
create trigger approval_requests_status_guard before update on public.approval_requests
  for each row execute function public.approval_requests_status_guard();

create or replace function public.leave_requests_status_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if NEW.status is distinct from OLD.status then
    if NEW.status in ('Approved', 'Rejected') and not (public.current_user_has_permission('approve_leave') or public.current_user_has_permission('manage_leave') or public.current_user_is_admin()) then
      raise exception 'Leave decisions require the approve-leave permission';
    end if;
    if NEW.status = 'Cancelled' and OLD.user_id <> auth.uid() and not public.current_user_is_admin() then
      raise exception 'Only the requester can cancel a leave request';
    end if;
  end if;
  return NEW;
end;
$$;
drop trigger if exists leave_requests_status_guard on public.leave_requests;
create trigger leave_requests_status_guard before update on public.leave_requests
  for each row execute function public.leave_requests_status_guard();

create or replace function public.membership_role_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return NEW;
  end if;
  if TG_TABLE_NAME = 'team_members' and NEW.team_role in ('team_owner', 'team_manager')
     and not (public.current_user_has_permission('manage_teams') or public.current_user_is_admin()) then
    raise exception 'Elevated team roles require the manage-teams permission';
  end if;
  if TG_TABLE_NAME = 'project_members' and NEW.project_role in ('owner', 'manager')
     and not (public.current_user_has_permission('manage_project_members') or public.current_user_is_admin()) then
    raise exception 'Elevated project roles require the manage-project-members permission';
  end if;
  return NEW;
end;
$$;
drop trigger if exists team_members_role_guard on public.team_members;
create trigger team_members_role_guard before insert or update on public.team_members
  for each row execute function public.membership_role_guard();
drop trigger if exists project_members_role_guard on public.project_members;
create trigger project_members_role_guard before insert or update on public.project_members
  for each row execute function public.membership_role_guard();

-- 13. Grants -----------------------------------------------------------------
revoke all on function public.current_user_is_active() from public;
revoke all on function public.current_user_is_admin() from public;
revoke all on function public.current_user_has_permission(text) from public;
revoke all on function public.current_user_effective_permissions() from public;
revoke all on function public.current_user_is_team_member(uuid) from public;
revoke all on function public.current_user_can_access_project(uuid) from public;
revoke all on function public.current_user_can_access_resource(text, uuid, text) from public;
grant execute on function public.current_user_is_active() to authenticated, service_role;
grant execute on function public.current_user_is_admin() to authenticated, service_role;
grant execute on function public.current_user_has_permission(text) to authenticated, service_role;
grant execute on function public.current_user_effective_permissions() to authenticated, service_role;
grant execute on function public.current_user_is_team_member(uuid) to authenticated, service_role;
grant execute on function public.current_user_can_access_project(uuid) to authenticated, service_role;
grant execute on function public.current_user_can_access_resource(text, uuid, text) to authenticated, service_role;

-- 14. RLS for the new tables -------------------------------------------------
alter table public.permissions enable row level security;
alter table public.role_permissions enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.resource_access enable row level security;
alter table public.approval_requests enable row level security;
alter table public.leave_requests enable row level security;

drop policy if exists "catalogue is readable by authenticated users" on public.permissions;
create policy "catalogue is readable by authenticated users" on public.permissions
  for select to authenticated using (true);

drop policy if exists "role permissions are readable by authenticated users" on public.role_permissions;
create policy "role permissions are readable by authenticated users" on public.role_permissions
  for select to authenticated using (true);

drop policy if exists "administrators manage role permissions" on public.role_permissions;
create policy "administrators manage role permissions" on public.role_permissions
  for all to authenticated using (public.current_user_has_permission('manage_roles'))
  with check (public.current_user_has_permission('manage_roles'));

drop policy if exists "administrators manage the catalogue" on public.permissions;
create policy "administrators manage the catalogue" on public.permissions
  for all to authenticated using (public.current_user_has_permission('manage_roles'))
  with check (public.current_user_has_permission('manage_roles'));

drop policy if exists "members and admins read teams" on public.teams;
create policy "members and admins read teams" on public.teams
  for select to authenticated using (
    visibility = 'organisation'
    or exists (select 1 from public.team_members tm where tm.team_id = teams.id and tm.user_id = auth.uid())
    or public.current_user_is_admin()
  );

drop policy if exists "team creation" on public.teams;
create policy "team creation" on public.teams
  for insert to authenticated with check (
    public.current_user_has_permission('create_teams') and created_by = auth.uid()
  );

drop policy if exists "team owners and managers update teams" on public.teams;
create policy "team owners and managers update teams" on public.teams
  for update to authenticated using (
    exists (select 1 from public.team_members tm where tm.team_id = teams.id and tm.user_id = auth.uid() and tm.team_role in ('team_owner', 'team_manager'))
    or public.current_user_has_permission('manage_teams')
  );

drop policy if exists "team members read membership" on public.team_members;
create policy "team members read membership" on public.team_members
  for select to authenticated using (
    exists (select 1 from public.team_members tm where tm.team_id = team_members.team_id and tm.user_id = auth.uid())
    or public.current_user_is_admin()
  );

drop policy if exists "team owners manage membership" on public.team_members;
create policy "team owners manage membership" on public.team_members
  for all to authenticated using (
    exists (select 1 from public.team_members tm where tm.team_id = team_members.team_id and tm.user_id = auth.uid() and tm.team_role in ('team_owner', 'team_manager'))
    or public.current_user_has_permission('manage_teams')
  ) with check (
    exists (select 1 from public.team_members tm where tm.team_id = team_members.team_id and tm.user_id = auth.uid() and tm.team_role in ('team_owner', 'team_manager'))
    or public.current_user_has_permission('manage_teams')
  );

drop policy if exists "authorised readers read projects" on public.projects;
create policy "authorised readers read projects" on public.projects
  for select to authenticated using (
    owner_id = auth.uid()
    or exists (select 1 from public.project_members pm where pm.project_id = projects.id and pm.user_id = auth.uid())
    or (visibility = 'organisation' and public.current_user_is_active())
    or (visibility = 'team' and team_id is not null and public.current_user_is_team_member(team_id))
    or public.current_user_is_admin()
  );

drop policy if exists "project creation" on public.projects;
create policy "project creation" on public.projects
  for insert to authenticated with check (
    owner_id = auth.uid()
    and (
      visibility = 'private'
      or (visibility = 'team' and public.current_user_has_permission('create_projects'))
      or (visibility = 'organisation' and public.current_user_has_permission('manage_projects'))
    )
  );

drop policy if exists "project owners update projects" on public.projects;
create policy "project owners update projects" on public.projects
  for update to authenticated using (
    owner_id = auth.uid()
    or exists (select 1 from public.project_members pm where pm.project_id = projects.id and pm.user_id = auth.uid() and pm.project_role in ('owner', 'manager'))
    or public.current_user_has_permission('manage_projects')
  );

drop policy if exists "project readers read members" on public.project_members;
create policy "project readers read members" on public.project_members
  for select to authenticated using (public.current_user_can_access_project(project_id));

drop policy if exists "project owners manage members" on public.project_members;
create policy "project owners manage members" on public.project_members
  for all to authenticated using (
    exists (select 1 from public.projects pr where pr.id = project_members.project_id and pr.owner_id = auth.uid())
    or exists (select 1 from public.project_members pm where pm.project_id = project_members.project_id and pm.user_id = auth.uid() and pm.project_role in ('owner', 'manager'))
    or public.current_user_has_permission('manage_project_members')
  ) with check (
    exists (select 1 from public.projects pr where pr.id = project_members.project_id and pr.owner_id = auth.uid())
    or exists (select 1 from public.project_members pm where pm.project_id = project_members.project_id and pm.user_id = auth.uid() and pm.project_role in ('owner', 'manager'))
    or public.current_user_has_permission('manage_project_members')
  );

drop policy if exists "users read own resource access" on public.resource_access;
create policy "users read own resource access" on public.resource_access
  for select to authenticated using (user_id = auth.uid() or public.current_user_is_admin());

drop policy if exists "authorised staff manage resource access" on public.resource_access;
create policy "authorised staff manage resource access" on public.resource_access
  for all to authenticated using (
    public.current_user_has_permission('manage_document_permissions') or public.current_user_is_admin()
  ) with check (
    public.current_user_has_permission('manage_document_permissions') or public.current_user_is_admin()
  );

drop policy if exists "approval visibility" on public.approval_requests;
create policy "approval visibility" on public.approval_requests
  for select to authenticated using (
    requested_by = auth.uid()
    or assigned_approver = auth.uid()
    or public.current_user_has_permission('assign_permissions')
    or public.current_user_has_permission('approve_reports')
  );

drop policy if exists "approval creation" on public.approval_requests;
create policy "approval creation" on public.approval_requests
  for insert to authenticated with check (requested_by = auth.uid());

drop policy if exists "approver decisions" on public.approval_requests;
create policy "approver decisions" on public.approval_requests
  for update to authenticated using (
    assigned_approver = auth.uid()
    or public.current_user_has_permission('assign_permissions')
    or requested_by = auth.uid()
  );

drop policy if exists "leave visibility" on public.leave_requests;
create policy "leave visibility" on public.leave_requests
  for select to authenticated using (
    user_id = auth.uid()
    or public.current_user_has_permission('approve_leave')
    or public.current_user_has_permission('manage_leave')
    or public.current_user_has_permission('view_team_attendance')
  );

drop policy if exists "leave creation" on public.leave_requests;
create policy "leave creation" on public.leave_requests
  for insert to authenticated with check (user_id = auth.uid() and public.current_user_has_permission('request_leave'));

drop policy if exists "leave decisions" on public.leave_requests;
create policy "leave decisions" on public.leave_requests
  for update to authenticated using (
    public.current_user_has_permission('approve_leave') or public.current_user_has_permission('manage_leave') or user_id = auth.uid()
  );
"""

M010_TEMPLATE = """-- 010_role_templates.sql — the nine initial role templates and their grants.
-- Generated by scripts/gen-rbac-catalogue.py. Administrators can create further
-- templates and edit these; system-role deletion is blocked below.

insert into public.roles (name, description, is_system_role) values
@@ROLE_ROWS@@
on conflict (name) do update set
  description = excluded.description,
  is_system_role = roles.is_system_role or excluded.is_system_role;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from (values
@@GRANT_ROWS@@
) as seed(role_name, permission_key)
join public.roles r on r.name = seed.role_name
join public.permissions p on p.permission_key = seed.permission_key
on conflict do nothing;

-- Protect system-critical roles from accidental deletion or deactivation.
create or replace function public.roles_system_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if TG_OP = 'DELETE' then
    if OLD.is_system_role then
      raise exception 'System role % cannot be deleted', OLD.name;
    end if;
    return OLD;
  end if;
  if TG_OP = 'UPDATE' and OLD.is_system_role and NEW.is_system_role = false then
    raise exception 'System role % cannot be demoted', OLD.name;
  end if;
  return NEW;
end;
$$;
drop trigger if exists roles_system_guard on public.roles;
create trigger roles_system_guard before update or delete on public.roles
  for each row execute function public.roles_system_guard();
"""


def main():
    rows = sql_seed()
    roles_rows, grants_rows = role_seed()
    m009 = M009_HEAD.replace('@@CATALOGUE_ROWS@@', rows)
    m010 = M010_TEMPLATE.replace('@@ROLE_ROWS@@', roles_rows).replace('@@GRANT_ROWS@@', grants_rows)
    with open(os.path.join(ROOT, 'supabase/migrations/009_rbac_core.sql'), 'w') as f:
        f.write(m009)
    with open(os.path.join(ROOT, 'supabase/migrations/010_role_templates.sql'), 'w') as f:
        f.write(m010)

    ts = []
    ts.append('// Generated by scripts/gen-rbac-catalogue.py — do not edit by hand.')
    ts.append('export interface PermissionEntry { key: string; workspace: string; action: string; description: string; sensitive: boolean; legacy: boolean; }')
    ts.append('')
    ts.append('export const PERMISSION_CATALOGUE: readonly PermissionEntry[] = [')
    for key, ws, action, desc, sens in CATALOGUE:
        legacy = 'true' if key in LEGACY_KEYS else 'false'
        ts.append(f"  {{ key: '{key}', workspace: '{ws}', action: '{action}', description: '{desc.replace(chr(39), chr(92)+chr(39))}', sensitive: {str(sens).lower()}, legacy: {legacy} }},")
    ts.append('];')
    ts.append('')
    ts.append('export type PermissionKey = (typeof PERMISSION_CATALOGUE)[number][\'key\'];')
    ts.append('export const PERMISSION_KEYS: ReadonlySet<string> = new Set(PERMISSION_CATALOGUE.map((entry) => entry.key));')
    ts.append('export const WORKSPACES = [\'dashboard\', \'tasks\', \'projects\', \'documents\', \'finance\', \'people\', \'communications\', \'ai\', \'administration\', \'engagements\', \'teams\'] as const;')
    ts.append('export const RESOURCE_TYPES = ' + repr(RESOURCE_TYPE_ALLOWLIST).replace("'", "'") + ' as const;')
    ts.append('export const ACCESS_LEVELS = ' + repr(ACCESS_LEVELS).replace("'", "'") + ' as const;')
    ts.append('export const ADMIN_BYPASS_EXCLUSIONS: readonly string[] = ' + repr(ADMIN_BYPASS_EXCLUSIONS).replace("'", "'") + ';')
    ts.append('')
    ts.append('export const ROLE_TEMPLATES: Record<string, { description: string; systemRole: boolean; permissions: string[] }> = {')
    for name, (desc, system, perms) in ROLE_TEMPLATES.items():
        ts.append(f"  '{name}': {{ description: '{desc.replace(chr(39), chr(92)+chr(39))}', systemRole: {str(system).lower()}, permissions: [")
        for p in perms:
            ts.append(f"    '{p}',")
        ts.append('  ] },')
    ts.append('};')
    ts.append('')
    ts.append('export function isPermissionKey(value: string): value is PermissionKey { return PERMISSION_KEYS.has(value); }')
    ts.append('export function validatePermissionKeys(values: unknown): string[] {')
    ts.append('  if (!Array.isArray(values)) return [];')
    ts.append('  return values.filter((value): value is string => typeof value === \'string\' && PERMISSION_KEYS.has(value));')
    ts.append('}')
    with open(os.path.join(ROOT, 'lib/permission-catalogue.ts'), 'w') as f:
        f.write('\n'.join(ts) + '\n')
    print('catalogue keys:', len(CATALOGUE))
    print('role templates:', len(ROLE_TEMPLATES))
    for name, (desc, system, perms) in ROLE_TEMPLATES.items():
        unknown = [p for p in perms if p not in [c[0] for c in CATALOGUE]]
        if unknown:
            print('UNKNOWN KEYS in', name, unknown)
    print('written: 009_rbac_core.sql, 010_role_templates.sql, lib/permission-catalogue.ts')


if __name__ == '__main__':
    main()
