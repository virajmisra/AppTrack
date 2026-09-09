-- How far through a company's interview process an application actually got.
--
-- `status` ('applied' | 'oa' | 'interview' | 'offer' | 'rejected') is too coarse to answer the
-- question that matters when deciding what to prepare for: *which round are you in, and what did
-- you already clear?* <COMPANY_9> is the case that forced this. Five separate emails recorded a real
-- progression — the application received, then "your application is being reviewed, as a next
-- step complete the <ASSESSMENT_NAME> Profile", then "<ASSESSMENT_NAME> Received", then "we're still interested
-- in you as a candidate" — and every one of them landed the row on a flat 'applied'. <COMPANY_7>'s
-- mail said outright "you have made it to the next step in the application process" and also read
-- as 'applied'. Clearing a resume screen is real progress and the enum threw it away.
--
--   stage_rank       - ordinal 0-6 on the generic scale in src/lib/application-stage.ts, so two
--                      companies that name their rounds differently still compare. It is a
--                      HIGH-WATER MARK: a rejection never lowers it, because "died at the final
--                      round" and "died at the resume screen" are different outcomes and only
--                      the furthest stage reached distinguishes them.
--   stage_label      - the company's own name for that stage ("<ASSESSMENT_NAME> Profile submitted"),
--                      because the generic rank alone loses what actually happened.
--   stage_total      - how many rounds the loop has, when known — usually from the research in
--                      company-tiers.json rather than the mail. NULL = unknown, which renders as
--                      "Round 3" rather than a made-up "Round 3 of 5".
--   stage_reached_at - when the stage was reached, for "cleared 6 days ago".
--   stage_source_ref - the Gmail message id that evidenced it, mirroring `source_ref` and
--                      `action_source_ref`, so a re-read of the same window is idempotent.
--
-- Deliberately additive and nullable: every existing row keeps working, and a row nobody has read
-- mail for reads as "submitted, nothing beyond that" rather than as a false claim of progress.

alter table applications
  add column stage_rank smallint,
  add column stage_label text,
  add column stage_total smallint,
  add column stage_reached_at timestamptz,
  add column stage_source_ref text;

-- The rank is meaningless without a name for what was reached and when.
alter table applications
  add constraint applications_stage_coherent
  check (
    (stage_rank is null and stage_label is null and stage_reached_at is null)
    or (stage_rank is not null and stage_label is not null and stage_reached_at is not null)
  );

alter table applications
  add constraint applications_stage_rank_range
  check (stage_rank is null or (stage_rank between 0 and 6));

-- A total of zero rounds is nonsense, and a total below the stage already reached means one of
-- the two is wrong; reject both rather than rendering "Round 4 of 2".
alter table applications
  add constraint applications_stage_total_sane
  check (
    stage_total is null
    or (stage_total > 0 and (stage_rank is null or stage_total >= 1))
  );

-- The Applications page sorts live rows by how far they got, so the partial index matches the
-- rows actually scanned: everything still in play.
create index applications_stage_idx
  on applications (stage_rank desc nulls last, stage_reached_at desc)
  where status <> 'rejected';

-- Advancing a stage is an event worth keeping, the same way a status change is. The 0001 events
-- table is constrained to the status enum, so stage history rides alongside it here rather than
-- forcing that check open.
alter table application_status_events
  add column stage_rank smallint,
  add column stage_label text;
