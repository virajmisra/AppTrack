-- 0013 — two hardening fixes with no behaviour change.
--
-- Neither is urgent and neither is cosmetic, which is why they travel together rather than each
-- waiting for a migration that has something else to do.
--
-- APOSTROPHES: every apostrophe in a comment in this file is U+2019, not ASCII. The Supabase SQL
-- Editor splits a script into statements by tracking single quotes and does not skip `--`
-- comments while doing it, so one ASCII apostrophe in prose leaves it believing a string literal
-- is still open and every statement after that point is silently dropped — while it still reports
-- "Success, no rows returned". Migration 0012 hit this twice. The invariant to check before
-- pasting: no statement begins while the running single-quote count is odd.


-- ---------------------------------------------------------------------------
-- 1. Pin the search path on set_updated_at()
-- ---------------------------------------------------------------------------
--
-- Supabase security advisor: "Function has a role mutable search_path". The function is
-- SECURITY INVOKER, so it runs as the caller and cannot be used to escalate — which is why this
-- sat unfixed. What changed is the reach: migration 0012 attached three more triggers to it, so
-- it now fires on writes to applications, profiles, company_research, company_tiers and
-- tier_notes. A function whose search path is resolved at call time reads whatever the caller
-- happens to have set, and pinning it costs one line.
--
-- `set search_path =` followed by the empty string means nothing is searched at all, so every
-- reference has to be schema-qualified. `now()` lives in pg_catalog, which Postgres always
-- searches first regardless, but it is written out here so a later edit adding a second call does
-- not have to rediscover the rule.
--
-- Replacing the function does not disturb the five triggers: they reference it by oid, and
-- `create or replace` keeps the oid.

create or replace function set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;


-- ---------------------------------------------------------------------------
-- 2. Stop one signed-in user reading another’s reconcile watermark
-- ---------------------------------------------------------------------------
--
-- ROLLOUT task 6. Migration 0009 gave app_meta `for select to authenticated using (true)`, which
-- was right when the table held one global key and wrong as soon as it held a per-user one.
-- `last_application_reconcile_at:<user id>` records how far through somebody’s inbox the
-- reconciliation has read, so what leaks is a timestamp plus the fact that a given account
-- exists. Low severity, and worth closing anyway, because the policy is not buying anything.
--
-- It is not buying anything because every read of this table in the application goes through
-- `getSupabaseServerClient`, which is `getSupabaseServiceClient` — and the service role is not
-- subject to policies at all. So this policy governs only what a signed-in browser could ask for
-- directly, and nothing in the app asks. Narrowing it cannot break a code path.
--
-- Written as an allowlist rather than as a denylist of the keys that exist today. A key nobody has
-- thought of yet should be invisible until somebody decides otherwise, which is the posture
-- `invites` already takes by having no policy for `authenticated` at all. Two keys are named:
--
--   * `last_synced_at` is genuinely global. The corpus is one shared table synced by one job, so
--     when it last ran is the same fact for everybody.
--   * `last_application_reconcile_at:<uid>` is the caller’s own watermark.
--
-- Deliberately absent is the bare `last_application_reconcile_at`, with no suffix. That is the
-- single-user form, and on a deployment with accounts it is the legacy row left from before
-- accounts existed — it belongs to whoever was using the tool then, not to whoever signs in now.
-- The service role still reads it, which is the only reader that should.

drop policy if exists app_meta_read on app_meta;
create policy app_meta_read on app_meta
  for select to authenticated
  using (
    key = 'last_synced_at'
    or key = 'last_application_reconcile_at:' || auth.uid()::text
  );
