/** The date the employer itself says it published a posting, read from the schema.org
 * `JobPosting` structured data its own job page carries.
 *
 * This exists for the GitHub feeds. Their `date_posted` is when the feed's maintainers added the
 * listing to their repository, not when the company posted it, and for most rows the two agree to
 * the day. For the rest the feed can be weeks late: Guardian Life's AI & ML internship was posted
 * on 2026-09-14 and entered the feed on 2026-11-03, so it read as brand new, sat inside the 30-day
 * recency window, and was picked as a fresh opening. 154 active rows were more than a month late.
 *
 * The company's page is fetched anyway during enrichment, and Workday, iCIMS, SmartRecruiters and
 * similar boards embed `"datePosted"` in it. One reading per page, observed in three shapes:
 * `2026-11-02`, `2026-10-29 00:00:00` and `2026-09-11T18:38:27`. The time is ignored and the date
 * is taken as midnight UTC, because the feeds that name a time never name a zone.
 *
 * The caller only ever offers this date to the database. Migration `0015`'s trigger keeps the
 * earliest `posted_at` a row has had, so a later `datePosted` (a requisition re-published under
 * the same id) never moves a posting forward — the same call that trigger already makes for
 * Workday's prose dates.
 *
 * Kept free of `server-only` so `node --test` and the backfill script can import it. */
export function extractCompanyPostedAt(descriptionText: string | null | undefined, now: Date = new Date()): string | null {
  if (!descriptionText) return null;

  const match = descriptionText.match(/"datePosted"\s*:\s*"(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;

  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  // Reject anything that isn't a real calendar date (2026-02-31 rolls over to March in Date.UTC).
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;

  // A posting cannot have been published in the future. A page that says otherwise is wrong
  // about something, so it gets no say over the date. One day of slack covers time zones.
  if (date.getTime() > now.getTime() + 24 * 60 * 60 * 1000) return null;

  return date.toISOString();
}
