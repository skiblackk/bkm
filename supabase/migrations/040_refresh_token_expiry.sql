-- Track when a provider will invalidate a mailbox credential.
--
-- Google caps the life of a Gmail refresh token at seven days whenever its
-- OAuth app is still in "Testing" publishing status. The token response says so
-- in `refresh_token_expires_in`, and until now nothing read it: the first sign
-- of trouble was mail silently stopping a week after a successful connect.
--
-- Recording the deadline lets the screen warn while the connection still works,
-- which is the difference between a reminder and a fault report.

alter table public.mail_connections
  add column if not exists refresh_token_expires_at timestamptz;

comment on column public.mail_connections.refresh_token_expires_at is
  'When the provider will invalidate this connection''s refresh token. NULL means no time limit. Set from refresh_token_expires_in in the token response; Google returns it only while the OAuth app is in Testing publishing status, in which case it is seven days.';

create or replace view public.mail_connections_expiring as
select c.id, c.profile_id, c.email_address, c.provider, c.status,
       c.refresh_token_expires_at,
       c.refresh_token_expires_at - now() as time_left
  from public.mail_connections c
 where c.refresh_token_expires_at is not null
   and c.status = 'connected';
