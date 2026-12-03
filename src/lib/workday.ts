import "server-only";
import type { WorkdaySource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { titleMatchesFilters } from "./keyword-filter";
import { stripHtml } from "./greenhouse";
import {
  findUsCountryFacet,
  normalizeWorkdayJob,
  workdayCxsBase,
  type WorkdayCoordinates,
  type WorkdayFacet,
  type WorkdayJobPosting,
  type WorkdayRaw,
} from "./workday-posting";
import { isRecentWorkdayPostedOn } from "./watch-evidence";

/** Workday is the third ATS adapter, and it exists because Greenhouse and Lever both skew
 * tech-startup — between them they reach almost none of the manufacturing, retail, logistics and
 * consumer employers that a mechanical-engineering or supply-chain candidate actually applies to.
 * Workday is where those companies post.
 *
 * It differs from the other two adapters in three ways that shape this file:
 *   1. The listing endpoint is a POST search, not a GET of the whole board, and it is hard-capped
 *      at 20 results per request (`limit: 50` is rejected outright with a 400), so a board has to
 *      be walked page by page.
 *   2. `searchText` is fuzzy, not a title filter — a search for "intern" on Target's board returns
 *      345 postings of which only 134 have "intern" in the title. The real screening is still
 *      `titleMatchesFilters`, exactly as in `greenhouse.ts` and `lever.ts`.
 *   3. The search response carries no description, so unlike Greenhouse and Lever there is nothing
 *      in `raw` for the eligibility pass to read. `fetchWorkdayDescription` below fetches it from
 *      the per-posting detail endpoint instead.
 *   4. It asks the board for US postings only, which is the one place this adapter departs from
 *      the project's "ingestion widens, display narrows" rule. The reason is that the narrowing
 *      cannot be deferred here: these are global employers, and the only location Workday returns
 *      in a search result is a bare site code — "MADRID GENERAL OFFICE", "Suzhou, Jiangsu",
 *      "IRAPUATO PLANT", "TORONTO GO". `isNonUsOnlyLocation` reads ~50 of those as unverifiable
 *      and keeps them, and it is right to: extending its city list to cover them would mean
 *      adding Paris, Rome, Moscow and St Petersburg, every one of which is also a US city, and
 *      that rule deliberately refuses ambiguous names because a collision silently deletes real
 *      postings. So the choice is between storing rows nothing downstream can correctly filter
 *      and asking the board not to send them. Set `usOnly: false` on a source to opt out.
 */

interface WorkdaySearchResponse {
  total?: number;
  jobPostings?: WorkdayJobPosting[];
  facets?: WorkdayFacet[];
}

interface WorkdayDetailResponse {
  jobPostingInfo?: {
    jobDescription?: string;
  };
}

/** Workday rejects anything above 20 with a 400. */
const PAGE_SIZE = 20;

/** Bounds a board walk at 800 postings. A `searchText` narrow enough to be worth configuring puts
 * every board tried so far well inside this (Target, the largest, needs 18 pages); the cap is here
 * so a mis-configured source can't turn one sync into hundreds of sequential requests. */
const MAX_PAGES = 40;

const DETAIL_TIMEOUT_MS = 6_000;
const MAX_TEXT_LENGTH = 20_000;

function coordinatesOf(source: WorkdaySource): WorkdayCoordinates {
  return { tenant: source.tenant, site: source.site, wdNum: source.wdNum };
}

/** Workday answers a 500 now and then under a full sync — Truist returns 200 to the same request
 * from curl moments later — so a single retry is the difference between a board contributing and
 * a board being skipped for the run. 5xx and 429 are retried; a 400, 404 or 422 means the
 * coordinates are wrong and asking again will not change that.
 *
 * 429 is here because Workday's CXS edge rate-limits by caller rather than by tenant: probing a
 * few dozen *different* boards at once reliably produces `429 Too Many Requests` from tenants that
 * answer fine on their own. Boards are now walked concurrently (see `BOARD_CONCURRENCY` in
 * sync.ts), so without this a busy sync would silently drop whichever boards happened to collide. */
const RETRY_DELAY_MS = 1_500;
const RATE_LIMIT_DELAY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long to wait before retrying. A `Retry-After` header is honoured when the server sends one,
 * bounded so a hostile or mistaken value cannot stall the whole sync past its 300-second budget. */
function retryDelayMs(res: Response): number {
  const header = res.headers.get("retry-after");
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, MAX_RETRY_DELAY_MS);
  }
  return res.status === 429 ? RATE_LIMIT_DELAY_MS : RETRY_DELAY_MS;
}

async function fetchPage(
  source: WorkdaySource,
  offset: number,
  appliedFacets: Record<string, string[]> = {},
  signal?: AbortSignal
): Promise<WorkdaySearchResponse> {
  const res = await requestPage(source, offset, appliedFacets, signal);

  if (res.status >= 500 || res.status === 429) {
    await sleep(retryDelayMs(res));
    const retry = await requestPage(source, offset, appliedFacets, signal);
    if (!retry.ok) {
      throw new Error(
        `Workday fetch failed for tenant "${source.tenant}"/"${source.site}" (${source.name}) after one retry: ${retry.status} ${retry.statusText}`
      );
    }
    return (await retry.json()) as WorkdaySearchResponse;
  }

  if (!res.ok) {
    throw new Error(
      `Workday fetch failed for tenant "${source.tenant}"/"${source.site}" (${source.name}): ${res.status} ${res.statusText}`
    );
  }

  return (await res.json()) as WorkdaySearchResponse;
}

async function requestPage(
  source: WorkdaySource,
  offset: number,
  appliedFacets: Record<string, string[]>,
  signal?: AbortSignal
): Promise<Response> {
  return workdayFetch(
    `${workdayCxsBase(coordinatesOf(source))}/jobs`,
    { appliedFacets, limit: PAGE_SIZE, offset, searchText: source.searchText ?? "intern" },
    signal
  );
}

/** Set once the proxy has answered as "not deployed", so the rest of this process goes direct. */
let proxyUnavailable = false;

/**
 * Every Workday CXS request goes through here: via the `workday-proxy` Supabase Edge Function when
 * it is deployed, directly otherwise.
 *
 * From 2026-11-14 Workday's edge answered 429 to almost every request from Vercel — the full sync
 * on 2026-12-03 04:17 UTC lost 243 of 248 Workday boards that way — while the same request from
 * Supabase's network answered 200. Vercel's egress addresses are shared with every other tenant,
 * so the limit is not one this app can stay under from there. The proxy's own source and its
 * security notes are in `supabase/functions/workday-proxy/index.ts`.
 *
 * A proxied answer carries `x-workday-proxy`. One without it (the platform's 404 for a function
 * that is not deployed, or a gateway error) means the proxy is unavailable, and the request is
 * retried directly — so deploying or removing the function never needs a code change.
 */
async function workdayFetch(url: string, body: unknown | null, signal?: AbortSignal): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (supabaseUrl && serviceKey && !proxyUnavailable) {
    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/workday-proxy`, {
        method: "POST",
        cache: "no-store",
        signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ url, method: body === null ? "GET" : "POST", body }),
      });
      if (res.headers.get("x-workday-proxy")) return res;
      if (res.status === 404) proxyUnavailable = true;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }

  return fetch(url, {
    method: body === null ? "GET" : "POST",
    cache: "no-store",
    signal,
    headers: {
      Accept: "application/json",
      // Workday's CXS endpoint 403s requests without a browser-shaped User-Agent.
      "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)",
      ...(body === null ? {} : { "Content-Type": "application/json" }),
    },
    body: body === null ? undefined : JSON.stringify(body),
  });
}

export async function fetchWorkdayPostings(source: WorkdaySource): Promise<NormalizedPosting[]> {
  const now = new Date();
  const collected: WorkdayJobPosting[] = [];

  // The first request is also the facet probe: the response advertises what the board can filter
  // on, so the country parameter is read from it rather than configured per source.
  let first = await fetchPage(source, 0);
  let appliedFacets: Record<string, string[]> = {};

  if (source.usOnly !== false) {
    const us = findUsCountryFacet(first.facets);
    if (us) {
      appliedFacets = { [us.parameter]: [us.id] };
      first = await fetchPage(source, 0, appliedFacets);
    }
  }

  collected.push(...(first.jobPostings ?? []));

  const total = first.total ?? collected.length;
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), MAX_PAGES);

  // Sequential rather than concurrent: these are somebody else's careers site, one company's board
  // is at most a few dozen requests, and a sync walks every configured board anyway.
  for (let page = 1; page < pages; page++) {
    const next = await fetchPage(source, page * PAGE_SIZE, appliedFacets);
    const postings = next.jobPostings ?? [];
    if (postings.length === 0) break;
    collected.push(...postings);
  }

  return collected
    .filter((job) => titleMatchesFilters(job.title, source.requireAllGroups, source.excludeAny))
    .map((job) => normalizeWorkdayJob(job, source.name, coordinatesOf(source), now));
}

/** How many pages one watch check walks per search year. The year search is narrow (most watched
 * boards answer in one page), and results come back by relevance rather than date, so the cap only
 * bounds the few boards where a full walk every ten minutes would be the full sync's load all over
 * again. Measured 2026-12-02: six pages (120 results) completes RTX (95), GlobalFoundries (92),
 * Nissan (91) and McKesson (84), which four did not; Target (604), Walmart (231) and Merck (208)
 * stay truncated, so their checks never count as evidence (`complete`). */
const WATCH_MAX_PAGES = 6;

export interface WorkdayWatchResult {
  /** Title-screened postings the board itself dates today or yesterday. */
  postings: NormalizedPosting[];
  /** The board's US country facet, discovered on the first check and cached by the caller so later
   * checks are one request rather than two. Null when the board has none. */
  usFacet: { parameter: string; id: string } | null;
  /** False when a search had more results than the page cap let this check read. Results come by
   * relevance, so a truncated check proves nothing about what was absent, and the caller must not
   * use it as the "it was not there yet" half of a Workday sighting. */
  complete: boolean;
}

/**
 * One watch-poll check of a Workday board (`watch-poll.ts`): search for the recruiting year rather
 * than "intern", and keep only what the board dates today or yesterday.
 *
 * `usFacet` undefined means "not discovered yet": the first response doubles as the facet probe,
 * exactly as in `fetchWorkdayPostings`. Honors `source.usOnly`.
 */
export async function fetchWorkdayWatch(
  source: WorkdaySource,
  years: readonly string[],
  usFacet: { parameter: string; id: string } | null | undefined,
  signal?: AbortSignal
): Promise<WorkdayWatchResult> {
  const now = new Date();
  const collected: WorkdayJobPosting[] = [];
  let facet = usFacet;
  let complete = true;

  for (const year of years) {
    const searched: WorkdaySource = { ...source, searchText: year };
    const applied = () => (source.usOnly !== false && facet ? { [facet.parameter]: [facet.id] } : {});

    let first = await fetchPage(searched, 0, applied(), signal);
    if (facet === undefined) {
      facet = source.usOnly !== false ? findUsCountryFacet(first.facets) : null;
      if (facet) first = await fetchPage(searched, 0, applied(), signal);
    }
    collected.push(...(first.jobPostings ?? []));

    const totalPages = Math.ceil((first.total ?? 0) / PAGE_SIZE);
    if (totalPages > WATCH_MAX_PAGES) complete = false;
    const pages = Math.min(totalPages, WATCH_MAX_PAGES);
    for (let page = 1; page < pages; page++) {
      const next = await fetchPage(searched, page * PAGE_SIZE, applied(), signal);
      const postings = next.jobPostings ?? [];
      if (postings.length === 0) break;
      collected.push(...postings);
    }
  }

  return {
    postings: collected
      .filter((job) => isRecentWorkdayPostedOn(job.postedOn))
      .filter((job) => titleMatchesFilters(job.title, source.requireAllGroups, source.excludeAny))
      .map((job) => normalizeWorkdayJob(job, source.name, coordinatesOf(source), now)),
    usFacet: facet ?? null,
    complete,
  };
}

/** Reads a stored Workday posting's description from the detail endpoint.
 *
 * This is the Workday equivalent of `extractDescriptionFromRawContent` — but it has to be a fetch
 * rather than a pure read, because the search response never carried a description in the first
 * place. It deliberately does *not* go through `fetchDescriptionText(posting.url)`: that URL is
 * the SPA page, which serves a JavaScript shell whose HTML contains no description at all, so the
 * generic path would silently record "unverifiable" for every Workday row.
 *
 * Returns null on any failure, matching the contract the eligibility pass depends on: null means
 * unverifiable, never ineligible. */
export async function fetchWorkdayDescription(raw: unknown): Promise<string | null> {
  if (!raw || typeof raw !== "object") return null;
  const stored = raw as Partial<WorkdayRaw>;
  const coordinates = stored.workday;
  if (!coordinates?.tenant || !coordinates.site || !coordinates.wdNum) return null;
  if (!stored.externalPath) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DETAIL_TIMEOUT_MS);

  try {
    const res = await workdayFetch(`${workdayCxsBase(coordinates)}${stored.externalPath}`, null, controller.signal);
    if (!res.ok) return null;

    const data = (await res.json()) as WorkdayDetailResponse;
    const html = data.jobPostingInfo?.jobDescription;
    if (typeof html !== "string" || !html.trim()) return null;

    const text = stripHtml(html);
    return text.length > 0 ? text.slice(0, MAX_TEXT_LENGTH) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
