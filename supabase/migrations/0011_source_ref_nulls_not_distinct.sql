-- Restores the "one application row per Gmail message" guarantee for rows with no owner.
--
-- Migration 0009 replaced the global unique index on `applications.source_ref` with a per-user one
-- on `(user_id, source_ref)`. That change was right — two people can each receive their own
-- confirmation email from the same employer, and a global unique index made the second one to
-- reconcile silently lose their row.
--
-- But it quietly dropped the guarantee for every row that has no owner yet. Postgres treats NULLs
-- in a unique index as distinct from one another by default, so with `user_id IS NULL` — which is
-- every one of the 183 rows that pre-date accounts, and every row written while the app runs in
-- single-user mode — `(NULL, 'gmail-msg-123')` could be inserted twice without complaint. The
-- reconcile pipeline does dedupe in code before inserting, so nothing has actually gone wrong; but
-- that index was the backstop under the code, and for a pipeline whose whole idempotency story is
-- "re-running the hourly check is safe", losing it matters.
--
-- NULLS NOT DISTINCT (Postgres 15+; this project is on 17) makes two NULL user_ids collide the way
-- two equal ids would, which restores the old behaviour for unowned rows while keeping the
-- per-user scoping for owned ones.

drop index if exists applications_user_source_ref_idx;

create unique index applications_user_source_ref_idx
  on applications (user_id, source_ref)
  nulls not distinct
  where source_ref is not null;
