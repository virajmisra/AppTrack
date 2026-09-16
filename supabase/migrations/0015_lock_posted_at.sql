-- 0015 — lock posted_at to the earliest date we have ever had for a posting.
--
-- APOSTROPHES: every apostrophe in a comment in this file is U+2019, not ASCII — see 0013’s note
-- on why an ASCII one silently truncates the script in the Supabase SQL Editor.
--
-- THE BUG. Workday reports age as relative prose — "Posted Today", "Posted 19 Days Ago" — and
-- src/lib/workday-posting.ts turns that into a timestamp by subtracting from the clock at fetch
-- time. Every sync therefore recomputes the same posting’s date against a later clock, and
-- toRow() in src/lib/sync.ts lists posted_at in an upsert that runs ON CONFLICT DO UPDATE. So a
-- Workday posting saying "Posted Today" is stamped with the moment the sync ran, every four
-- hours, forever. On the tab it reads "12 minutes ago" after one sync and "12 minutes ago" again
-- after the next, and it never ages. A real Walmart row carried posted_at 2026-09-16T03:18
-- against a first_seen_at of 2026-09-13T22:20 — the date had walked forward by more than two days
-- while the posting sat still.
--
-- Greenhouse and Lever hand over a real timestamp, so they never drifted. The rule below still
-- covers them, because it costs nothing and a source that starts reporting a different date is a
-- correction we would rather not adopt silently.
--
-- THE RULE. posted_at only ever moves earlier, never later, and it is never later than
-- first_seen_at. A posting cannot have been posted after the moment we first saw it, whatever the
-- source says now, and the first date we recorded is the one closest to the truth — every later
-- reading of relative prose is the same fact measured from a worse vantage point.
--
-- Three details are deliberate.
--
--   * least() ignores nulls in Postgres, so a source that goes quiet about the date leaves the
--     stored one alone rather than blanking it.
--   * A row whose posted_at is null on both sides stays null. Null means "age unverifiable", and
--     both src/lib/visible-postings.ts and the eligibility gate deliberately keep those rather
--     than disqualifying them; quietly filling the column from first_seen_at would pull every one
--     of those rows into the recency window, which is a different change than this one.
--   * A requisition that is genuinely re-posted under the same external id keeps its original
--     date. That is the same call dedupe already makes elsewhere — it is one job identity, and
--     treating a re-list as a new posting is how a stale role climbs back to the top of the feed.
--
-- The trigger is the right place rather than sync.ts, because the sync writes one upsert
-- statement per chunk of 500 and has no cheap way to read what each row currently holds. It is
-- the same reasoning that keeps pay_range_text out of toRow()’s payload, arrived at from the
-- other direction: there the column is simply never written by the sync, here it has to be
-- written on insert and held on update.

create or replace function postings_lock_posted_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.posted_at is not null or old.posted_at is not null then
    new.posted_at := least(new.posted_at, old.posted_at, old.first_seen_at);
  end if;
  return new;
end;
$$;

drop trigger if exists postings_lock_posted_at on postings;
create trigger postings_lock_posted_at
  before update on postings
  for each row
  execute function postings_lock_posted_at();


-- ---------------------------------------------------------------------------
-- Backfill the rows that already drifted
-- ---------------------------------------------------------------------------
--
-- The trigger only holds a date still from here on, so every Workday row already carries a
-- posted_at somewhere between its true date and the last sync. first_seen_at is the tightest
-- honest bound available: we know the posting existed then, so it was posted no later. Rows whose
-- posted_at is already at or before first_seen_at are untouched, which is all of Greenhouse and
-- Lever and every Workday row whose prose named a real number of days.

update postings
  set posted_at = first_seen_at
  where posted_at is not null
    and posted_at > first_seen_at;
