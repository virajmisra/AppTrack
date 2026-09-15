-- 0014 — a per-user default for how far back the Postings tab looks.
--
-- APOSTROPHES: every apostrophe in a comment in this file is U+2019, not ASCII — see 0013’s note
-- on why an ASCII one silently truncates the script in the Supabase SQL Editor.
--
-- Every load of the Postings tab was reading every active posting — 9,965 rows at the time this
-- was written — across several paginated round trips to Supabase, then re-deriving the existing
-- 30-day recency window (MAX_POSTING_AGE_MS in src/lib/visible-postings.ts) in JavaScript after
-- the fact. That window was already discarding most of what it fetched: of the 9,965 active rows,
-- only 7,416 were within 30 days, and a typical viewer only cares about the last week or two of
-- those. Pushing the cutoff into the query instead of applying it after the fetch cuts the volume
-- read on every load, and letting each person set their own default cuts it further for whoever
-- does not want to scroll a month of postings every time they open the tab.
--
-- This column narrows the existing 30-day window; it does not widen it. A candidate can set it as
-- high as 30, which shows everything the recency window already allows, but never further — the
-- 30-day cutoff itself stays a constant in code, deliberately not stored here, for the same reason
-- src/lib/candidate-profile.ts already keeps it out of CandidateProfile: making the outer bound
-- itself adjustable would invite widening it, which is the opposite of what it is for.
--
-- Defaults to 7 rather than to the full 30, because a week is what most of the people this tracker
-- serves actually want to see by default — the Postings tab already carries a per-load "show all"
-- toggle (a query-string override, not a stored preference) for the times a wider look is wanted.

alter table profiles
  add column if not exists default_posting_window_days smallint not null default 7
    check (default_posting_window_days between 1 and 30);

comment on column profiles.default_posting_window_days is
  'How many days back the Postings tab shows by default, 1-30. Narrows the fixed 30-day recency window; never widens it. The tab''s "show all" link overrides this per-load without changing it.';
