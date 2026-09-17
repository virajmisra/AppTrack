-- 0016 — cache which role families each posting matches, so the display path stops reading
-- description_text.
--
-- APOSTROPHES: every apostrophe in a comment in this file is U+2019, not ASCII — see 0013’s note
-- on why an ASCII one silently truncates the script in the Supabase SQL Editor.
--
-- THE COST. loadVisiblePostings() selects thirteen columns, and one of them is the whole job
-- description. Measured as the real HTTP response and not as stored column sizes: one page of
-- 1,000 rows is 7,826 kB of JSON, 3,105 kB of it after gzip, and the same page without
-- description_text is 518 kB and 101 kB. At the default 7-day window that is 6.5 MB gzipped per
-- page load against 213 kB — 97% of every read, for a fallback only an ambiguous title reaches.
-- The edge logs show roughly 60 to 100 real page loads a day across three users, which puts that
-- at 12-20 GB a month against a 5 GB allowance. Every Postings render and every /api/shortlist
-- call paid it, which is what put the project over that allowance.
--
-- WHY THE COLUMN WAS THERE. Exactly one consumer: the role-family match in role-families.ts is
-- title-first with a description fallback, so a bare "Engineering Intern" needs the prose to be
-- assigned to a discipline. Every other row fetched several kilobytes that nothing read.
--
-- THE RULE. role_family_ids records which families in role-families.json a posting matched, in
-- taxonomy order, computed once at sync time from the title and the description together. The
-- display path then intersects that array with the viewer’s own families, which is a set lookup
-- and needs no prose. This is the same shape as pay_range_text and the eligibility signals:
-- compute at the moment the description is written, cache the answer, never revisit the row.
--
-- NULL MEANS NOT YET COMPUTED, and is deliberately distinct from '{}', which means the taxonomy
-- was run and claimed nothing. A reader that finds null falls back to matching the title alone —
-- honest, because a row with no cached answer has usually not had its description fetched either.
-- The same distinction posted_at, stage_rank and the eligibility signals all keep: "we have not
-- looked" is not "we looked and found nothing".
--
-- THE CATCH, and it is the same one backfill-pay.ts and backfill-eligibility.ts exist for: a row
-- whose description is already cached is never re-enriched, so editing role-families.json changes
-- nothing on its own. Run scripts/backfill-role-families.ts after any edit to that file.
--
-- No index. Nothing filters or sorts on this column; it is read back on rows the query already
-- selected by (is_active, posted_at, id), which postings_active_posted_idx from 0012 covers.

alter table postings add column if not exists role_family_ids text[];

comment on column postings.role_family_ids is
  'Which role-families.json families this posting matched, computed at sync time from title + description. NULL = not yet computed (readers fall back to a title-only match); ''{}'' = computed and matched nothing. Re-run scripts/backfill-role-families.ts after editing role-families.json.';
