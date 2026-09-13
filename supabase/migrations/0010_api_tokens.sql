-- Per-user API tokens, so a Claude Code session can reach the hosted app as its owner.
--
-- The whole "the app does the lookups, a Claude session does the reading" design depends on
-- something outside the browser being able to call `/api/shortlist` and
-- `/api/applications/reconcile`. Locally that worked because there was no auth at all and the
-- skills curled `http://localhost:3000`. Hosted and multi-user, a caller has to say who it is, and
-- it has no cookie jar — so a bearer token is the mechanism.
--
-- Only the SHA-256 of the token is stored. A leaked database dump then yields nothing usable, and
-- the token is shown to the user exactly once, at creation. There is no recovery path by design:
-- a lost token is revoked and replaced, not recovered.

create table if not exists api_tokens (
  -- The hash IS the identifier: looking a token up is a primary-key probe on the value the caller
  -- supplied, with no separate id to correlate.
  token_hash   text primary key,
  user_id      uuid not null references auth.users(id) on delete cascade,
  -- What the user called it ("laptop", "hourly check"), so revoking the right one is possible.
  name         text not null default 'api token',
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

create index if not exists api_tokens_user_idx on api_tokens (user_id) where revoked_at is null;

alter table api_tokens enable row level security;

-- A user may list and revoke their own tokens. No insert policy: tokens are minted server-side
-- with the service role, because the plaintext must never round-trip through the browser's own
-- database connection. Note the policy cannot expose a usable token either way — only hashes are
-- stored.
drop policy if exists api_tokens_own on api_tokens;
create policy api_tokens_own on api_tokens
  for select to authenticated using (user_id = auth.uid());

drop policy if exists api_tokens_revoke_own on api_tokens;
create policy api_tokens_revoke_own on api_tokens
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
