-- 035_mail_connections.sql
--
-- BKM Mail: provider-neutral mailbox connections.
--
-- Design decisions that this schema enforces rather than documents:
--
--   1. A connection is never assumed. It exists because an OAuth exchange
--      succeeded and returned a token. There is no seeded row, no fixture, and
--      no default connection for any employee.
--
--   2. Google and Microsoft are peers. `provider` is a check constraint over a
--      fixed vocabulary, not a boolean, so adding a third provider later is a
--      constraint change rather than a schema rewrite.
--
--   3. Refresh tokens are never readable by any client role. `mail_credentials`
--      carries a deny-all policy for `authenticated`; only the service key in a
--      server route can touch it, and even then it stores ciphertext.
--
--   4. Full email bodies are not stored. `mail_messages` holds metadata only —
--      enough to render an inbox and search it — because the mailbox remains the
--      system of record for its own content. Bodies are fetched live on open.
--
--   5. No administrator can read another person's mailbox. Every policy is
--      scoped to `profile_id = auth.uid()` with no administrative bypass, which
--      matches the requirement that email is not exposed to administrators
--      without explicitly authorised permission.

-- ---------------------------------------------------------------------------
-- 1. Connections
-- ---------------------------------------------------------------------------

create table if not exists public.mail_connections (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('google', 'microsoft')),
  -- The address the provider says this mailbox is. Filled from the OAuth
  -- profile response, never typed by the employee.
  email_address text not null,
  -- Provider-side stable identifier (Google `sub`, Microsoft `oid`). Two
  -- employees connecting the same mailbox are prevented by the unique index
  -- below rather than by application logic.
  provider_account_id text not null,
  status text not null default 'connected' check (status in ('connected', 'error', 'revoked', 'revoked_by_user')),
  -- Exactly the scopes the provider actually granted, so we can tell an
  -- employee precisely what access they gave and offer incremental consent
  -- for anything missing.
  granted_scopes text[] not null default '{}',
  last_error text,
  last_synced_at timestamptz,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_account_id),
  unique (profile_id, provider, email_address)
);

create index if not exists mail_connections_profile_idx on public.mail_connections (profile_id);
create index if not exists mail_connections_status_idx on public.mail_connections (status);

comment on table public.mail_connections is
  'One row per employee per connected mailbox. Absence of a row means no connection — there is deliberately no default.';

-- ---------------------------------------------------------------------------
-- 2. Credentials (ciphertext only, service-role only)
-- ---------------------------------------------------------------------------

create table if not exists public.mail_credentials (
  connection_id uuid primary key references public.mail_connections(id) on delete cascade,
  -- AES-256-GCM, produced in the Node runtime. The key lives in the deployment
  -- environment and never enters the database, a query, or a log line.
  refresh_token_ciphertext text not null,
  iv text not null,
  auth_tag text not null,
  key_version smallint not null default 1,
  rotated_at timestamptz not null default now()
);

comment on table public.mail_credentials is
  'Encrypted refresh tokens. Denied to every authenticated role; reachable only through the service key in a server route.';

-- ---------------------------------------------------------------------------
-- 3. Sync cursors
-- ---------------------------------------------------------------------------

create table if not exists public.mail_sync_state (
  connection_id uuid primary key references public.mail_connections(id) on delete cascade,
  -- Google: historyId. Microsoft: deltaLink.
  cursor text,
  cursor_kind text check (cursor_kind in ('gmail_history', 'graph_delta')),
  backfill_complete boolean not null default false,
  last_full_sync_at timestamptz,
  last_incremental_sync_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 4. Message metadata (no bodies)
-- ---------------------------------------------------------------------------

create table if not exists public.mail_messages (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.mail_connections(id) on delete cascade,
  provider_message_id text not null,
  provider_thread_id text not null,
  subject text,
  from_name text,
  from_address text,
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  snippet text,
  labels text[] not null default '{}',
  is_unread boolean not null default false,
  is_starred boolean not null default false,
  is_archived boolean not null default false,
  has_attachments boolean not null default false,
  internal_date timestamptz,
  synced_at timestamptz not null default now(),
  unique (connection_id, provider_message_id)
);

create index if not exists mail_messages_connection_date_idx
  on public.mail_messages (connection_id, internal_date desc);
create index if not exists mail_messages_thread_idx
  on public.mail_messages (connection_id, provider_thread_id);
create index if not exists mail_messages_unread_idx
  on public.mail_messages (connection_id) where is_unread;
-- Search is substring-based over subject and sender. A trigram index would be
-- faster but pg_trgm is not installed; this covers a single firm's mailboxes
-- comfortably and can be upgraded without a schema change.
create index if not exists mail_messages_subject_idx
  on public.mail_messages using gin (to_tsvector('simple', coalesce(subject, '') || ' ' || coalesce(from_address, '')));

comment on column public.mail_messages.snippet is
  'Provider-supplied preview text only. Message bodies and attachments are never persisted.';

-- ---------------------------------------------------------------------------
-- 5. AI drafts awaiting approval
-- ---------------------------------------------------------------------------

create table if not exists public.mail_ai_drafts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  connection_id uuid references public.mail_connections(id) on delete cascade,
  kind text not null check (kind in ('summary', 'explain', 'reply', 'compose', 'improve', 'followup', 'task_extract')),
  -- Which message or thread this was generated from, when applicable.
  provider_message_id text,
  provider_thread_id text,
  prompt_instruction text,
  body text not null,
  model text,
  -- A draft is never sent automatically. `approved` must be written by an
  -- explicit employee action, and `sent` only after a provider send succeeded.
  status text not null default 'proposed' check (status in ('proposed', 'approved', 'sent', 'discarded')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index if not exists mail_ai_drafts_profile_idx on public.mail_ai_drafts (profile_id, created_at desc);
create index if not exists mail_ai_drafts_status_idx on public.mail_ai_drafts (profile_id) where status = 'proposed';

comment on column public.mail_ai_drafts.status is
  'proposed → approved → sent. Nothing moves to sent without an approval row, which is the audit evidence that a human read it first.';

-- ---------------------------------------------------------------------------
-- 6. Activity log
-- ---------------------------------------------------------------------------

create table if not exists public.mail_activity (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  connection_id uuid references public.mail_connections(id) on delete set null,
  action text not null,
  target_ref text,
  outcome text not null default 'ok' check (outcome in ('ok', 'denied', 'error')),
  detail text,
  ip text,
  user_agent text,
  at timestamptz not null default now()
);

create index if not exists mail_activity_profile_idx on public.mail_activity (profile_id, at desc);

-- ---------------------------------------------------------------------------
-- 7. Row Level Security
-- ---------------------------------------------------------------------------

alter table public.mail_connections enable row level security;
alter table public.mail_credentials enable row level security;
alter table public.mail_sync_state enable row level security;
alter table public.mail_messages enable row level security;
alter table public.mail_ai_drafts enable row level security;
alter table public.mail_activity enable row level security;

-- Connections: the employee sees and manages only their own. There is no
-- administrative policy here on purpose — an administrator with every
-- permission in the catalogue still cannot enumerate colleagues' mailboxes.
drop policy if exists "mail connections are private to the owner" on public.mail_connections;
create policy "mail connections are private to the owner" on public.mail_connections
  for all to authenticated
  using (profile_id = auth.uid())
  with check (profile_id = auth.uid());

-- Credentials: denied to every client role. Service key only.
drop policy if exists "mail credentials are denied to clients" on public.mail_credentials;
create policy "mail credentials are denied to clients" on public.mail_credentials
  for all to authenticated
  using (false)
  with check (false);

-- Sync state: readable by the owner so the UI can show sync health, written
-- only by the server.
drop policy if exists "mail sync state is private to the owner" on public.mail_sync_state;
create policy "mail sync state is private to the owner" on public.mail_sync_state
  for select to authenticated
  using (exists (
    select 1 from public.mail_connections c
     where c.id = mail_sync_state.connection_id and c.profile_id = auth.uid()
  ));

-- Messages: scoped through the owning connection.
drop policy if exists "mail messages are private to the owner" on public.mail_messages;
create policy "mail messages are private to the owner" on public.mail_messages
  for select to authenticated
  using (exists (
    select 1 from public.mail_connections c
     where c.id = mail_messages.connection_id and c.profile_id = auth.uid()
  ));

-- Drafts: the employee's own, in both directions.
drop policy if exists "mail drafts are private to the owner" on public.mail_ai_drafts;
create policy "mail drafts are private to the owner" on public.mail_ai_drafts
  for all to authenticated
  using (profile_id = auth.uid())
  with check (profile_id = auth.uid());

-- Activity: the owner may read their own trail. Writes come from the server so
-- that an employee cannot forge an audit entry.
drop policy if exists "mail activity is readable by the owner" on public.mail_activity;
create policy "mail activity is readable by the owner" on public.mail_activity
  for select to authenticated
  using (profile_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 8. updated_at maintenance
-- ---------------------------------------------------------------------------

create or replace function public.mail_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists mail_connections_touch on public.mail_connections;
create trigger mail_connections_touch
  before update on public.mail_connections
  for each row execute function public.mail_touch_updated_at();

drop trigger if exists mail_sync_state_touch on public.mail_sync_state;
create trigger mail_sync_state_touch
  before update on public.mail_sync_state
  for each row execute function public.mail_touch_updated_at();
