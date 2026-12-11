-- Password reset links.
--
-- One row per link issued. A row is "live" while used_at is null and
-- expires_at is in the future; using the link stamps used_at, which is what
-- makes it single-use. Nothing here stores the token itself — only the nonce
-- that forms part of the signed value — so the table cannot be read to mint a
-- link, and a leaked backup does not hand over anybody's account.

create table if not exists password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  nonce text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists password_reset_tokens_user_idx
  on password_reset_tokens (user_id, used_at);

-- Service role only. A signed-in user must not be able to read this table and
-- learn who has recent reset activity, still less insert a row of their own.
alter table password_reset_tokens enable row level security;
revoke all on password_reset_tokens from anon, authenticated;

comment on table password_reset_tokens is
  'Single-use password reset links. Stores a nonce, never the token itself.';
