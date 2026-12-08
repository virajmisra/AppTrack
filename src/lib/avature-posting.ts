import type { NormalizedPosting } from "./postings";

/** The pure half of the Avature adapter — URL construction, the date parser and the description
 * extractor — split out of `avature.ts` for the same reason `workday-posting.ts` was split out of
 * `workday.ts`: `avature.ts` imports `server-only`, which throws under `node --test`, so anything
 * the tests need has to live on this side of the line. */

/** One entry of the array returned by a portal's `SearchJobsAJAXJSON` endpoint.
 *
 * `value` and `label` always carry the same string — the endpoint doubles as the search box's
 * typeahead datasource, which wants both — so only `label` is read. There is no description here
 * and no second listing field that carries one, which is why `fetchAvatureDescription` in
 * `avature.ts` has to go to the detail page. */
export interface AvatureJobPosting {
  id: number;
  label: string;
  value?: string;
  category?: string;
  location?: string;
  postedDate?: string;
}

/** Where the portal lives: `https://{host}/{portalPath}/…`, e.g.
 * `careers.loreal.com` + `en_US/jobs`. Stamped onto `raw` at fetch time for the same reason
 * Workday's tenant coordinates are — the enrichment pass reads a row back out of the database and
 * has to rebuild the detail URL from it, and a stored row that cannot say which portal it came
 * from is not self-describing. */
export interface AvatureCoordinates {
  host: string;
  portalPath: string;
}

export interface AvatureRaw extends AvatureJobPosting {
  avature: AvatureCoordinates;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** Avature builds a posting's URL slug by replacing every run of non-alphanumeric characters with
 * a single hyphen and trimming the ends: "(Jr.) Product Manager, H.R." becomes
 * "Jr-Product-Manager-H-R", and "Médecin du travail" becomes "M-decin-du-travail" — the accented
 * letter falls out with the punctuation because the rule is ASCII-only. Checked against ten real
 * posting URLs read off a portal's own share links; all ten match.
 *
 * The slug is cosmetic to the portal, which resolves `/JobDetail/totally-wrong-slug/252767` to the
 * same posting as the correct spelling. It still has to be derived rather than omitted, because the
 * alternative `/JobDetail?jobId=252767` form puts the only identifying part of the URL in the query
 * string. `jobIdentityKey` used to strip query strings outright, which would have collapsed every
 * posting on the board into a single identity key; it now keeps an allowlist of job-id params,
 * `jobId` among them, but the path form depends on no such list. */
export function avatureJobSlug(title: string): string {
  return title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** The human-facing posting page, which is what gets stored as `postings.url`, what the user clicks
 * through to apply, and — unlike Workday's SPA page — also what the description is read from. */
export function avatureJobUrl(
  coordinates: AvatureCoordinates,
  job: Pick<AvatureJobPosting, "id" | "label">
): string {
  const { host, portalPath } = coordinates;
  return `https://${host}/${portalPath}/JobDetail/${avatureJobSlug(job.label)}/${job.id}`;
}

/** The portal's JSON listing endpoint.
 *
 * `search` is a server-side full-text query that behaves exactly like Workday's `searchText`: it is
 * fuzzy and matches well beyond the title, so a search for "intern" also returns every posting
 * whose description says "international" or "internal". It only narrows how many pages have to be
 * walked — `titleMatchesFilters` still does the real screening.
 *
 * `filters` is passed through verbatim because a portal's facet parameters are opaque internal ids
 * (`3_110_3=18076` is one portal's "country is the United States") that, unlike Workday's, are not
 * discoverable from the response — this endpoint returns a bare array with no facet block to read
 * them out of. So they are configured per source, copied off the portal's own filtered URL. */
export function avatureSearchUrl(
  coordinates: AvatureCoordinates,
  options: { searchText: string; filters?: Record<string, string>; jobOffset: number }
): string {
  const params = new URLSearchParams({ search: options.searchText });
  for (const [key, value] of Object.entries(options.filters ?? {})) {
    params.set(key, value);
  }
  params.set("jobOffset", String(options.jobOffset));

  return `https://${coordinates.host}/${coordinates.portalPath}/SearchJobsAJAXJSON?${params}`;
}

/** Avature reports a real calendar date — "14-Aug-2026" — rather than the relative prose Workday
 * serves, so this is a straight parse rather than an arithmetic reconstruction against the clock,
 * and it reads the same value on every sync. All 228 postings of one full board walk carried this
 * exact shape.
 *
 * The portal names no time of day and no zone, so the date is anchored at UTC midnight. That can
 * sit up to a day away from the posting's own local midnight, which is immaterial to the only thing
 * `posted_at` feeds — the 30-day recency window in `visible-postings.ts`.
 *
 * Returns null for anything that doesn't parse, which the display layer reads as "age
 * unverifiable" and deliberately keeps. */
export function parseAvaturePostedDate(postedDate: string | undefined | null): string | null {
  if (!postedDate) return null;

  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(postedDate.trim());
  if (!match) return null;

  const month = MONTHS[match[2].toLowerCase()];
  if (month === undefined) return null;

  const day = Number(match[1]);
  const date = new Date(Date.UTC(Number(match[3]), month, day));

  // `Date.UTC` rolls an out-of-range day silently forward — "31-Feb-2026" would otherwise be
  // recorded as 3 March. This is somebody else's field, so it is checked rather than trusted.
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;

  return date.toISOString();
}

/** The portal renders location as "{city} - {region}", and the region half is empty on every row
 * observed: of one board's 228 US postings, 219 came back as "Clearwater, FL - " and the other
 * nine as "". So the trailing separator is a template artifact rather than data, and it is stripped
 * — `work-location.ts` has to read a real place name out of this, and "Clearwater, FL -" is not
 * one. An empty field becomes null, which is honest: unverifiable is never disqualified. */
export function normalizeAvatureLocation(location: string | undefined | null): string | null {
  if (!location) return null;
  const text = location.replace(/\s*-\s*$/, "").trim();
  return text.length > 0 ? text : null;
}

/** Pulls the posting body out of a detail page, anchored on the `itemprop="description"` container
 * that the portal template wraps it in.
 *
 * The generic whole-page strip that `fetchDescriptionText` applies to GitHub-feed postings is
 * specifically wrong here, which is why this exists. A portal's chrome carries its employer's whole
 * navigation menu, and that menu names every discipline the employer hires for — "IT & Systems",
 * "Digital", "Finance", "Marketing", "Research & Innovation", "Supply Chain". Feeding that to
 * `matchingRoleFamilyIds` would match nearly every family in the taxonomy, on every posting on the
 * board, and `role_family_ids` is what the display layer narrows each viewer's feed by. Anchoring
 * on the description container takes the page from 9,708 characters of mostly chrome to 6,841 of
 * posting.
 *
 * Returns null when the anchor is absent, which the eligibility pass reads as "unverifiable" and
 * never as "ineligible". */
export function extractAvatureDescriptionHtml(html: string): string | null {
  const open = /<div\b[^>]*\bitemprop="description"[^>]*>/i.exec(html);
  if (!open) return null;

  const start = open.index + open[0].length;
  const tags = /<(\/?)div\b[^>]*>/gi;
  tags.lastIndex = start;

  // The description is rich text full of nested divs, so the closing tag has to be found by
  // balancing rather than by taking the next `</div>`.
  let depth = 1;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, tag.index);
  }

  return null;
}

/** Maps one listing entry to the shape `sync.ts` upserts.
 *
 * The portal's own numeric `id` is the external id: it is stable, it is what the posting URL is
 * addressed by, and it survives the title edits that would otherwise re-key a row and reset its
 * `first_seen_at`. */
export function normalizeAvatureJob(
  job: AvatureJobPosting,
  company: string,
  coordinates: AvatureCoordinates
): NormalizedPosting {
  const raw: AvatureRaw = { ...job, avature: coordinates };

  return {
    source: "avature",
    company,
    external_id: String(job.id),
    title: job.label,
    location: normalizeAvatureLocation(job.location),
    department: job.category?.trim() || null,
    url: avatureJobUrl(coordinates, job),
    posted_at: parseAvaturePostedDate(job.postedDate),
    raw,
  };
}
