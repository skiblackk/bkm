-- 036_mail_permissions.sql
--
-- Registers the BKM Mail permission keys.
--
-- These six keys are added additively rather than by regenerating 009/010: those
-- migrations are already applied in production, and rewriting an applied
-- migration makes the schema a function of git history rather than of what the
-- database actually ran. `scripts/gen-rbac-catalogue.py` remains the source of
-- truth for the catalogue, and this migration is the forward-only delta that
-- carries the mail keys into an environment that already exists.
--
-- Two of these keys are deliberately listed in ADMIN_BYPASS_EXCLUSIONS in
-- lib/permission-catalogue.ts (read_own_mail, send_own_mail, use_mail_assistant).
-- An administrator holding every permission in the catalogue must still not be
-- able to read a colleague's mailbox. The database-side guarantee is the RLS
-- policy on public.mail_connections in 035, not the permission key.

-- ---------------------------------------------------------------------------
-- 1. Catalogue rows
-- ---------------------------------------------------------------------------

insert into public.permissions (permission_key, workspace, action, description, is_sensitive, is_legacy) values
  ('connect_mail_account',   'mail', 'connect', 'Connect a personal Google or Microsoft mailbox to BKM Mail',             false, false),
  ('read_own_mail',          'mail', 'view',    'Read and search the employee''s own connected mailbox',                  true,  false),
  ('send_own_mail',          'mail', 'send',    'Send, reply and forward from the employee''s own connected mailbox',     true,  false),
  ('manage_own_mail_drafts', 'mail', 'create',  'Create, edit and discard drafts in the employee''s own mailbox',         false, false),
  ('use_mail_assistant',     'mail', 'use',     'Ask the AI assistant to summarise, explain or draft email content',      true,  false),
  ('disconnect_mail_account','mail', 'delete',  'Disconnect a mailbox and revoke the stored credentials',                  false, false)
on conflict (permission_key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Baseline role grants
-- ---------------------------------------------------------------------------
-- Mail is an every-employee capability, so it is granted to working roles and
-- withheld from nothing except an unapproved account. It is NOT granted to
-- administrators through the bypass path (see above); these are ordinary role
-- grants, identical in kind to the ones for tasks or documents.

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
  from public.roles r
  cross join public.permissions p
 where p.permission_key in (
         'connect_mail_account', 'read_own_mail', 'send_own_mail',
         'manage_own_mail_drafts', 'use_mail_assistant', 'disconnect_mail_account'
       )
   and r.name in (
         'Audit Associate', 'Auditor', 'Senior Auditor', 'Audit Manager',
         'Finance Lead', 'Tax Consultant', 'Operations Manager',
         'HR / Administration', 'CEO / Managing Partner',
         'System Administrator', 'Team Member', 'General Staff'
       )
on conflict (role_id, permission_id) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Safety: no administrative read of a colleague's mailbox
-- ---------------------------------------------------------------------------
-- A defence-in-depth check. Even if an administrator is granted read_own_mail
-- explicitly, the RLS policy on mail_connections is scoped to
-- profile_id = auth.uid() with no bypass, so the grant only ever exposes their
-- own mailbox. Recorded here so the intent is greppable from the database side.

comment on policy "mail connections are private to the owner" on public.mail_connections is
  'Owner-only, with no administrative bypass. An administrator holding read_own_mail still sees only their own mailbox; colleague mail requires a separate, explicitly authorised grant and a schema change.';
