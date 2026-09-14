-- A note on the punctuation below: every apostrophe in these comments is a typographic one
-- (U+2019), not an ASCII quote. That is not a style choice. The Supabase SQL Editor splits a
-- script into statements by tracking single quotes, and it does not skip `--` comments while doing
-- it — so one ASCII apostrophe in a sentence like "the judgements of the owner" leaves the splitter
-- believing it is inside an unterminated string literal, and every statement after that point is
-- silently swallowed. This file hit exactly that: it applied as far as the `company_research`
-- trigger, stopped at the next statement, and reported success. Keep prose apostrophes curly in
-- any migration meant to be pasted whole.

-- Interview research and top picks move out of gitignored JSON files and into the database, and
-- the research gains the one axis it was missing: the role family it actually describes.
--
-- Two things were broken in production, both for the same reason. `company-tier.ts` and
-- `load-top-picks.ts` read `company-tiers.json` and `top-picks.json` from `process.cwd()`, and
-- both files are gitignored — so the deployment has neither. Every company read `unrated`,
-- `/research` rendered the 2.4KB committed example, and no top pick ever appeared. A file on one
-- laptop cannot serve several people anyway: the `top-picks` skill writes its answer to whichever
-- machine ran it, so even a run pointed at the hosted app left the answer behind.
--
-- The schema below is not just those two files with a database in front of them. It splits what
-- the tier file conflated:
--
--   * **Research is shared.** How a company’s loop actually works is a fact about the company, so
--     every signed-in user gets it, and one person’s reading improves everybody’s view.
--   * **The tier is per user.** Ready now / Target / Reach is a judgement about one person’s
--     preparation against that loop, not a property of the company. Read the existing tier notes
--     and it is obvious: they are calibrated to one candidate’s resume and to how much of
--     NeetCode 150 they had finished.
--   * **Both are keyed by company AND role family.** A software intern and a mechanical intern at
--     Caterpillar go through materially different loops. A company-keyed record shows one
--     discipline’s process to a candidate in another and presents it as research into their
--     situation. The same person can be Ready now for one discipline’s loop at a company and
--     Reach for another’s.
--
-- `role_family` holds a `role-families.json` id (`software`, `mechanical`, `supply-chain`,
-- `business`), or the reserved value **`general`** for the company-level layer: the assessment
-- vendor, the ATS and its quirks, typical response timelines, recruiter behaviour, how offers are
-- made. Those are procurement and HR decisions and they hold across disciplines. Where no
-- role-specific record exists, `general` is the honest fallback — but the UI labels it as general
-- rather than presenting it as research into that role, the same instinct that reports an
-- unresearched company as "unrated" instead of guessing a tier from brand reputation.
--
-- `general` is therefore reserved: never add a family with that id to `role-families.json`.

-- ---------------------------------------------------------------------------
-- Shared: what a company’s interview process actually consists of
-- ---------------------------------------------------------------------------

create table if not exists company_research (
  -- `normalizeCompanyName()` output (src/lib/company-name.ts) — the same key
  -- `target-companies.json` matching already uses, so "Amazon.com, Inc." and "Amazon" are one
  -- company here too. The display spelling is kept alongside it because that is the spelling
  -- worth showing.
  company_key    text not null,
  role_family    text not null default 'general',
  company        text not null,

  -- The write-up itself: for a role family, what the rounds are and what they test; for
  -- `general`, the company-level facts. NOT NULL because a row exists only when something was
  -- actually written — a company nobody has written up has no row, which is what lets the UI say
  -- "no research for this role yet" instead of dressing a batch note up as research.
  summary        text not null,

  -- Numbers candidate reports carry: {difficulty, positivePct, medianDays}. Each is independently
  -- optional, because the research pass records what it found — a missing field means "not
  -- reported", never zero.
  evidence       jsonb,
  sources        text[] not null default '{}',
  researched_at  date,

  -- Who contributed it, once users can fill research gaps themselves (ROLLOUT task 3). Null for
  -- everything imported from the tier file, and for anything written by a Claude Code session
  -- acting with the service role. ON DELETE SET NULL: research outlives the account that wrote it,
  -- because the pool is shared and deleting a user must not delete everyone else’s view.
  contributed_by uuid references auth.users(id) on delete set null,

  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  primary key (company_key, role_family),
  constraint company_research_company_key_not_blank check (company_key <> ''),
  constraint company_research_role_family_not_blank check (role_family <> ''),
  constraint company_research_summary_not_blank      check (summary <> '')
);

comment on table company_research is
  'Shared interview research, one row per (company, role family). role_family = ''general'' is the company-level layer: vendor, ATS, timelines, recruiter behaviour.';

-- `role_family` is deliberately NOT constrained to a fixed list. It holds a `role-families.json`
-- id, that file is meant to be edited by hand as new fields are served, and a check constraint
-- here would mean a migration every time one is added.

-- The primary key indexes (company_key, role_family), which serves every lookup this table has —
-- all research for one company, or one company’s record for one family. The only other access
-- path is the cascade when a contributor’s account is deleted.
create index if not exists company_research_contributed_by_idx
  on company_research (contributed_by)
  where contributed_by is not null;

drop trigger if exists company_research_set_updated_at on company_research;
create trigger company_research_set_updated_at
  before update on company_research
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Per user: how ready this person is for that loop
-- ---------------------------------------------------------------------------

-- `user_id` is NULLABLE, and the null rows carry two meanings that deliberately coincide:
--
--   * In **single-user mode** (no NEXT_PUBLIC_SUPABASE_* configured — the local default) there is
--     exactly one person’s data in the database and `getViewer()` returns a null `userId`. These
--     are simply that person’s rows. `applications.user_id` is nullable for exactly this reason.
--   * On a **multi-user deployment** they are the shared baseline: the owner’s imported
--     judgements, which a signed-in user falls back to until they form their own. That is what
--     "seeded from the owner’s" means in practice — no copy-on-signup step to get wrong, and a
--     new user’s first view is useful rather than blank.
--
-- Resolution order in code is: this user’s row for this family, then this user’s `general` row,
-- then the baseline for this family, then the baseline’s `general` row, then unrated.
create table if not exists company_tiers (
  id          bigint generated always as identity primary key,
  user_id     uuid references auth.users(id) on delete cascade,
  company_key text not null,
  role_family text not null default 'general',
  company     text not null,

  tier        text not null check (tier in ('ready_now', 'target', 'reach')),

  -- Why this person sits at this tier for this loop. Carries the batch note each judgement was
  -- recorded under ("Added by the hourly research pass (Sep 8 2026). Each of these has one real
  -- gate beyond conversation…"), which is the only context the 198 companies rated in a batch
  -- without an individual write-up have. The UI shows it labelled as a batch note, never as
  -- research into that company.
  rationale   text,
  assessed_at date,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint company_tiers_company_key_not_blank check (company_key <> ''),
  constraint company_tiers_role_family_not_blank check (role_family <> '')
);

comment on table company_tiers is
  'Ready now / Target / Reach per (user, company, role family). user_id null = the shared baseline, and the single user''s own rows when auth is not configured.';

-- A unique index rather than a primary key, because a primary key cannot hold nulls and the null
-- user_id is load-bearing above. NULLS NOT DISTINCT (Postgres 15+; this project is on 17) makes
-- two baseline rows for the same company and family collide the way two owned rows would —
-- without it the upsert the import and the hourly check rely on would insert duplicates instead
-- of replacing, exactly the hazard migration 0011 fixed for `applications.source_ref`.
create unique index if not exists company_tiers_scope_idx
  on company_tiers (user_id, company_key, role_family)
  nulls not distinct;

-- `user_id` leads that index, so reading one viewer’s tiers and cascading an account deletion
-- both use it. No separate index needed.

drop trigger if exists company_tiers_set_updated_at on company_tiers;
create trigger company_tiers_set_updated_at
  before update on company_tiers
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Per user: what each tier means for them
-- ---------------------------------------------------------------------------

-- The standing bar, not anything about a company: "passable today with only the front half of
-- NeetCode 150 done". It belongs to the person the tiers were calibrated for, so it is keyed the
-- same way `company_tiers` is, null user_id and all. Three rows per user.
create table if not exists tier_notes (
  id         bigint generated always as identity primary key,
  user_id    uuid references auth.users(id) on delete cascade,
  tier       text not null check (tier in ('ready_now', 'target', 'reach')),
  note       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint tier_notes_note_not_blank check (note <> '')
);

create unique index if not exists tier_notes_scope_idx
  on tier_notes (user_id, tier)
  nulls not distinct;

drop trigger if exists tier_notes_set_updated_at on tier_notes;
create trigger tier_notes_set_updated_at
  before update on tier_notes
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Top picks have to work in single-user mode too
-- ---------------------------------------------------------------------------

-- `user_top_picks` (migration 0009) made `user_id` its primary key, which means NOT NULL — so
-- there is nowhere to put the picks when auth is not configured and `getViewer()` returns a null
-- `userId`. That was invisible while the picks came from a file. Now that the file is no longer
-- read, a local checkout would simply never show a purple row. Same fix, and same reasoning, as
-- `applications.user_id`.
alter table user_top_picks drop constraint if exists user_top_picks_pkey;
alter table user_top_picks alter column user_id drop not null;

create unique index if not exists user_top_picks_user_idx
  on user_top_picks (user_id)
  nulls not distinct;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table company_research enable row level security;
alter table company_tiers    enable row level security;
alter table tier_notes       enable row level security;

-- Research is shared, like `postings`: any signed-in user reads all of it. There is no write
-- policy, and that absence IS the write restriction — writes go through the service role, which
-- is not subject to policies at all.
drop policy if exists company_research_read on company_research;
create policy company_research_read on company_research
  for select to authenticated using (true);

-- Tiers: a user reads their own rows and the shared baseline, and writes only their own. The
-- baseline is readable but not writable through a user’s own connection, so nobody can edit
-- everyone else’s starting point. `(select auth.uid())` rather than a bare `auth.uid()` so the
-- function is evaluated once per query instead of once per row.
drop policy if exists company_tiers_read on company_tiers;
create policy company_tiers_read on company_tiers
  for select to authenticated
  using (user_id is null or user_id = (select auth.uid()));

drop policy if exists company_tiers_write_own on company_tiers;
create policy company_tiers_write_own on company_tiers
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists company_tiers_update_own on company_tiers;
create policy company_tiers_update_own on company_tiers
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists company_tiers_delete_own on company_tiers;
create policy company_tiers_delete_own on company_tiers
  for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists tier_notes_read on tier_notes;
create policy tier_notes_read on tier_notes
  for select to authenticated
  using (user_id is null or user_id = (select auth.uid()));

drop policy if exists tier_notes_write_own on tier_notes;
create policy tier_notes_write_own on tier_notes
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists tier_notes_update_own on tier_notes;
create policy tier_notes_update_own on tier_notes
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists tier_notes_delete_own on tier_notes;
create policy tier_notes_delete_own on tier_notes
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- `user_top_picks` keeps the strict policy migration 0009 gave it: `user_id = auth.uid()`, with no
-- fallback to the null rows. Picks are one person’s judgement about their own evening and their
-- own resume gaps, so unlike the tier baseline there is nothing here worth sharing — and a null
-- row that leaked onto a deployment would otherwise be visible to everybody.

-- ---------------------------------------------------------------------------
-- The index the Postings query has been missing since migration 0008
-- ---------------------------------------------------------------------------

-- Bundled into this migration rather than given its own file because both are run by hand in the
-- SQL Editor, and one trip is better than two. It is otherwise unrelated to the research tables
-- above: it fixes a plain performance bug that has been there for two migrations.
--
-- `loadVisiblePostings()` asks for `where is_active = true order by posted_at desc, id asc`, paged
-- 1,000 rows at a time. The only index that looks like it should serve that is
-- `postings_visible_idx` — `(is_active, is_eligible, posted_at DESC) WHERE hidden_at IS NULL` — and
-- it cannot, for two independent reasons. Migration 0008 stopped the query filtering on
-- `is_eligible`, because that column is one candidate’s verdict and a graduate student must be able
-- to see the postings it excludes; so the second key column is now a gap the planner cannot skip
-- over to reach `posted_at`. And migration 0009 moved hiding into `posting_hides`, so the query no
-- longer carries the `hidden_at IS NULL` predicate the partial index requires.
--
-- The result, measured on this database rather than guessed: every page sequentially scans all
-- 9,549 active rows and sorts them, and `pg_stat_statements` puts that statement at 274 calls with
-- a mean execution time of 1,006 ms and a maximum of 7.8 seconds. A single page load walks ten
-- pages, so the tab pays that ten times over — most of the twelve seconds it takes to open.
--
-- `id` is the third key column because the query orders by it to break `posted_at` ties. Without a
-- total order, paging can place a row on two pages or on neither (see src/lib/paginate.ts), so the
-- tie-break is not optional and the index has to cover it to stay an ordered scan.
--
-- Deliberately not CREATE INDEX CONCURRENTLY: the Supabase SQL Editor runs statements inside a
-- transaction, where CONCURRENTLY is not allowed. The table is ~57 MB, so the ordinary build takes
-- a moment and the brief write lock costs nothing here — the only writer is a sync that runs every
-- four hours.
create index if not exists postings_active_posted_idx
  on postings (is_active, posted_at desc, id);

-- `postings_visible_idx` is left in place. It is dead for the query above, but `is_eligible` is
-- still the derived verdict for the default profile and `scripts/backfill-eligibility.ts` reads it,
-- so dropping it is a separate decision with its own evidence to gather.
