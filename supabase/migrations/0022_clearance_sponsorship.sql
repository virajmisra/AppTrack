-- Split "requires a security clearance" into the two things a posting can mean by it.
--
-- `requires_clearance` (migration 0008) was one flag for two different requirements:
--
--   - the candidate must already hold an active clearance ("must currently hold an active TS/SCI"),
--     which almost no student has; and
--   - the employer sponsors the clearance ("this position will require a government security
--     clearance", "able to obtain an Interim Secret clearance by your start date"), which only
--     needs a US citizen.
--
-- Every default profile has `has_clearance = false`, so both readings hid the posting. In November
-- 2026 that was 127 active software internships, including all three Lockheed Martin Software
-- Engineer Intern postings, which is how it was noticed: one was sent over from LinkedIn and turned
-- out to have been ingested and then filtered.
--
-- After this migration `requires_clearance` means "a clearance is part of the job, either way" and
-- the new `requires_active_clearance` means "and the candidate must arrive with one".
-- `src/lib/eligibility.ts` decides each posting against two profile answers: `has_clearance`, and
-- the new `can_obtain_clearance`.

alter table postings add column if not exists requires_active_clearance boolean;

comment on column postings.requires_clearance is
  'Description makes a US security clearance part of the job, whether held already or sponsored by the employer. Null = not determined.';
comment on column postings.requires_active_clearance is
  'Description requires the candidate to already hold an active US security clearance. Implies requires_clearance. Null = not determined.';

-- Every row the old rule flagged starts out as "active", which is what the old flag was treated as,
-- so nothing appears in anybody's feed until `scripts/backfill-eligibility.ts --apply` re-reads the
-- cached description and decides. A row the old rule cleared starts out as not needing one; the
-- backfill re-reads those too.
update postings
   set requires_active_clearance = requires_clearance
 where requires_active_clearance is null
   and requires_clearance is not null;

-- Whether the candidate can be put through a clearance investigation, which in practice means
-- whether they are a US citizen. Null = never answered, and is read as yes: before this column
-- existed the feed showed "ability to obtain a clearance" postings to everybody, and reading null
-- as no would have removed them from every existing reader's feed the day it shipped.
alter table profiles add column if not exists can_obtain_clearance boolean;

comment on column profiles.can_obtain_clearance is
  'Candidate can be sponsored for a US security clearance (is a US citizen). Null = not answered, read as true.';
