-- Eligibility, as three signals about the posting rather than one verdict about a candidate.
--
-- `is_eligible` (migration 0003) is global storage answering a per-person question. It was written
-- by running one candidate's rules over the description at sync time: no active security clearance,
-- currently an undergraduate, looking for an internship rather than a new-grad role. Every one of
-- those is a fact about that person, not about the posting, and the moment the tracker has to serve
-- a second person — a graduate student, or a US citizen willing to be sponsored for a clearance —
-- the stored boolean is simply wrong for them, with no way to tell which of the three rules fired.
--
-- These columns record what the description actually *said*, and each profile decides which of them
-- disqualify it. `src/lib/eligibility.ts` already returned a named reason for every exclusion, so
-- this is a change of storage rather than of detection.
--
-- Nullable on purpose: null means "not determined", which is the correct state both for rows that
-- predate this migration and for postings whose description could never be fetched. It is NOT the
-- same as false, and the display layer must keep treating unverifiable as eligible — the whole
-- module is deliberately biased toward letting a borderline posting through.
--
-- `is_eligible` is deliberately left in place rather than dropped. It stays as the verdict for the
-- default profile, which keeps `scripts/backfill-eligibility.ts`, the partial index from 0005 and
-- any ad-hoc `scripts/db.sh` query working unchanged. The Postings query no longer filters on it;
-- `src/lib/visible-postings.ts` now reads the signals against the profile instead.

alter table postings add column if not exists requires_clearance boolean;
alter table postings add column if not exists graduate_only boolean;
alter table postings add column if not exists new_grad_only boolean;

comment on column postings.requires_clearance is
  'Description states an active US security clearance is a precondition. Null = not determined.';
comment on column postings.graduate_only is
  'Description restricts the role to graduate students. Null = not determined.';
comment on column postings.new_grad_only is
  'Description is for a post-graduation / new-grad role rather than an internship. Null = not determined.';

-- Backfills the one signal the old boolean can be read backwards into: a row already marked
-- eligible tripped none of the three rules, so all three are false. A row marked ineligible tripped
-- exactly one, but which one was never stored — those are left null so the next
-- `scripts/backfill-eligibility.ts --apply` re-reads them from the cached description.
update postings
   set requires_clearance = false,
       graduate_only      = false,
       new_grad_only      = false
 where is_eligible = true
   and eligibility_checked_at is not null
   and requires_clearance is null;
