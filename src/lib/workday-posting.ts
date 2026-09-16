import type { NormalizedPosting } from "./postings";

/** The pure half of the Workday adapter — URL construction and the `postedOn` parser — split out
 * of `workday.ts` for the same reason `company-name.ts` was split out of `target-companies.ts`:
 * `workday.ts` imports `server-only`, which throws under `node --test`, so anything the tests
 * need has to live on this side of the line. */

/** One entry of the `jobPostings` array returned by the CXS search endpoint. Deliberately narrow:
 * the search response carries no description, no department and no real date — everything else
 * about a Workday posting has to come from the detail endpoint (see `workday.ts`). */
export interface WorkdayJobPosting {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

/** Stamped onto `raw` at fetch time so the enrichment pass can rebuild the detail-endpoint URL
 * for a posting it later reads back out of the database. Without it a stored Workday row is not
 * self-describing: `postings.url` is the human SPA page, which serves a JS shell rather than the
 * description, so the tenant coordinates are the only way back to the JSON. */
export interface WorkdayCoordinates {
  tenant: string;
  site: string;
  wdNum: number;
}

export interface WorkdayRaw extends WorkdayJobPosting {
  workday: WorkdayCoordinates;
}

/** One facet block from the search response's `facets` array.
 *
 * The shape is recursive because some tenants group their location facets: Procter & Gamble and
 * Caterpillar both serve a `locationMainGroup` facet whose *values* are themselves facets
 * (`locationCountry`, `locationRegionStateProvince`, `locations`) rather than selectable values.
 * A non-recursive reader sees no country facet on those boards at all. */
export interface WorkdayFacet {
  facetParameter?: string;
  descriptor?: string;
  values?: WorkdayFacetValue[];
}

export interface WorkdayFacetValue {
  id?: string;
  descriptor?: string;
  count?: number;
  /** Present when this "value" is really a nested facet — see the note on `WorkdayFacet`. */
  facetParameter?: string;
  values?: WorkdayFacetValue[];
}

/** Workday's reference id for the United States, observed identically on every tenant tried
 * (Target, General Motors, Caterpillar, Procter & Gamble) — these ids are Workday-global
 * constants rather than per-tenant values. Matched by id first, with the descriptor as a fallback
 * in case a tenant ever carries a different one. */
export const US_COUNTRY_FACET_ID = "bc33aa3152ec42d4995f4791a106ed09";

const US_COUNTRY_DESCRIPTOR = "united states of america";

/** Finds the country facet and its United States value in a search response.
 *
 * The facet *parameter name* is not stable across tenants — Procter & Gamble and Caterpillar call
 * it `locationCountry`, General Motors and Target call it `Location_Country`, and sending the
 * wrong one is a 400 rather than a silently ignored filter. So it is discovered from the response
 * instead of configured, which also means a tenant using some third spelling keeps working.
 *
 * Returns null when the board exposes no country facet at all, which is the normal case for a
 * single-country board — the caller then simply doesn't filter. */
export function findUsCountryFacet(
  facets: (WorkdayFacet | WorkdayFacetValue)[] | undefined
): { parameter: string; id: string } | null {
  for (const facet of facets ?? []) {
    const parameter = facet.facetParameter;
    const values = facet.values ?? [];

    if (parameter && /country/i.test(parameter)) {
      const value = values.find(
        (v) => v.id === US_COUNTRY_FACET_ID || v.descriptor?.trim().toLowerCase() === US_COUNTRY_DESCRIPTOR
      );
      if (value?.id) return { parameter, id: value.id };
    }

    // Recurse only into values that are themselves facets, so a board with a country named
    // "United States of America" among ordinary values can't be mistaken for a nested group.
    const nested = findUsCountryFacet(values.filter((v) => v.facetParameter || v.values));
    if (nested) return nested;
  }
  return null;
}

/** `https://{tenant}.wd{n}.myworkdayjobs.com/wday/cxs/{tenant}/{site}` — the JSON API root. Both
 * the paginated search (`POST {base}/jobs`) and the per-posting detail (`GET {base}{externalPath}`)
 * hang off it. */
export function workdayCxsBase({ tenant, site, wdNum }: WorkdayCoordinates): string {
  return `https://${tenant}.wd${wdNum}.myworkdayjobs.com/wday/cxs/${tenant}/${site}`;
}

/** The human-facing posting page, which is what gets stored as `postings.url` and what the user
 * actually clicks through to apply. Note this is *not* the CXS path: the `en-US` locale segment
 * is required, and the site token moves out of the `/wday/cxs/` prefix. */
export function workdayJobUrl(coordinates: WorkdayCoordinates, externalPath: string): string {
  const { tenant, site, wdNum } = coordinates;
  return `https://${tenant}.wd${wdNum}.myworkdayjobs.com/en-US/${site}${externalPath}`;
}

/** Workday reports age as relative English prose rather than a date — the observed vocabulary on
 * a full board walk is exactly "Posted Today", "Posted Yesterday", "Posted N Days Ago" and
 * "Posted 30+ Days Ago". Greenhouse and Lever both hand over a real timestamp, so this parser is
 * the price of the connector.
 *
 * "30+ Days Ago" resolves to 31 days rather than null on purpose. Null means "age unverifiable",
 * and `visible-postings.ts` deliberately *keeps* those (unverifiable is never treated as
 * disqualified) — which would leak every long-stale Workday posting past the recency window. The
 * bucket does tell us the posting is at least 31 days old, so saying so is more honest than
 * claiming to know nothing, even though the true date is older than what's recorded.
 *
 * Because the prose is relative, this parser reads a *different* timestamp for the same posting
 * on every sync — "Posted Today" is the moment the sync ran, whenever that was. The sync's upsert
 * would otherwise rewrite `posted_at` each run and the posting would never age: a real Walmart row
 * read "posted 12 minutes ago" four hours after it last read "posted 12 minutes ago". Holding the
 * first date still is the database's job, not this function's — migration `0015` adds a trigger
 * that only ever lets `posted_at` move earlier, and never past `first_seen_at`.
 *
 * Returns null only for genuinely unrecognized wording, where "no date" is the truthful answer. */
export function parseWorkdayPostedOn(postedOn: string | undefined | null, now: Date = new Date()): string | null {
  if (!postedOn) return null;

  const text = postedOn.trim().toLowerCase();
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

  if (/\btoday\b/.test(text)) return daysAgo(0);
  if (/\byesterday\b/.test(text)) return daysAgo(1);

  // "Posted 30+ Days Ago" — the trailing "+" is what distinguishes the open-ended bucket from a
  // literal "Posted 30 Days Ago", which Workday also emits.
  const openEnded = text.match(/(\d+)\s*\+\s*days?\s+ago/);
  if (openEnded) return daysAgo(Number(openEnded[1]) + 1);

  const exact = text.match(/(\d+)\s*days?\s+ago/);
  if (exact) return daysAgo(Number(exact[1]));

  return null;
}

/** Workday's `locationsText` is either a real address or a rollup like "5 Locations" when a
 * requisition spans sites. The rollup names no place at all, so it is stored as null rather than
 * as a literal "5 Locations" — `work-location.ts` treats an unparseable location as unverifiable
 * and keeps the posting, which is the right outcome here, but only if the field is honestly empty
 * rather than filled with a count. */
export function normalizeWorkdayLocation(locationsText: string | undefined | null): string | null {
  if (!locationsText) return null;
  const text = locationsText.trim();
  if (!text) return null;
  if (/^\d+\s+locations?$/i.test(text)) return null;
  return text;
}

/** Maps one search-response entry to the shape `sync.ts` upserts.
 *
 * `bulletFields[0]` is the requisition id (e.g. "R0000450961") and is what the board itself uses
 * to address the posting, so it is the stable external id. It falls back to `externalPath` for the
 * rare board that configures its bullet fields differently — the path also contains the req id and
 * is unique per posting, just longer. */
export function normalizeWorkdayJob(
  job: WorkdayJobPosting,
  company: string,
  coordinates: WorkdayCoordinates,
  now: Date = new Date()
): NormalizedPosting {
  const raw: WorkdayRaw = { ...job, workday: coordinates };

  return {
    source: "workday",
    company,
    external_id: job.bulletFields?.[0]?.trim() || job.externalPath,
    title: job.title,
    location: normalizeWorkdayLocation(job.locationsText),
    // The search response carries no department. Workday exposes one only as a facet on the
    // requisition, which the detail endpoint doesn't return either, so this stays null rather
    // than being guessed out of the job title.
    department: null,
    url: workdayJobUrl(coordinates, job.externalPath),
    posted_at: parseWorkdayPostedOn(job.postedOn, now),
    raw,
  };
}
