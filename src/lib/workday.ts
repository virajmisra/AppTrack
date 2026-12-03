import "server-only";
import type { WorkdaySource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { stripHtml } from "./greenhouse";
import { mapWithConcurrency } from "./concurrency";
import { normalizeWorkdayJob, workdayCxsBase, type WorkdayCoordinates, type WorkdayRaw } from "./workday-posting";
import {
  retryDelayMs,
  walkBoards,
  type FetchPage,
  type WorkdayBoardResult,
  type WorkdayBoardSearch,
  type WorkdayPage,
} from "../../supabase/functions/workday-proxy/walk.ts";

export type { WorkdayBoardResult, WorkdayBoardSearch };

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

interface WorkdayDetailResponse {
  jobPostingInfo?: {
    jobDescription?: string;
  };
}

/** Bounds a full-sync board walk at 800 postings. A `searchText` narrow enough to be worth
 * configuring puts every board tried so far well inside this (Target, the largest, needs 18 pages);
 * the cap is here so a mis-configured source can't turn one sync into hundreds of requests. */
export const SYNC_MAX_PAGES = 40;

/** How many pages one watch check walks per search year. The year search is narrow (most watched
 * boards answer in one page), and results come back by relevance rather than date, so the cap only
 * bounds the few boards where a full walk every ten minutes would be the full sync's load all over
 * again. Measured 2026-12-02: six pages (120 results) completes RTX (95), GlobalFoundries (92),
 * Nissan (91) and McKesson (84), which four did not; Target (604), Walmart (231) and Merck (208)
 * stay truncated, so their checks never count as evidence (`complete`). */
export const WATCH_MAX_PAGES = 6;

/** Boards per Edge Function call, and calls in flight at once. 20 x 2 calls x 8 boards walked
 * concurrently inside each call is 16 boards at a time — the width `docs/performance.md` measured
 * as the most Workday's edge takes from one caller without a 429. */
const BOARDS_PER_CALL = 20;
const CALLS_IN_FLIGHT = 2;
/** Above the slowest 20-board call measured (55 s), below the 150-second Edge Function wall clock,
 * and short enough that a stuck call cannot push the full sync past its 300-second ceiling. */
const CALL_TIMEOUT_MS = 100_000;

const DETAIL_TIMEOUT_MS = 6_000;
const MAX_TEXT_LENGTH = 20_000;

function coordinatesOf(source: WorkdaySource): WorkdayCoordinates {
  return { tenant: source.tenant, site: source.site, wdNum: source.wdNum };
}

/** Stable id for a Workday board, shared with the watch state in `app_meta`. */
export function workdayBoardKey(source: Pick<WorkdaySource, "tenant" | "site">): string {
  return `workday:${source.tenant}/${source.site}`;
}

/** The search a board is walked with. The full sync searches the board's own `searchText`
 * ("intern" by default) up to `SYNC_MAX_PAGES`; the watch passes its own texts and options. */
export function workdaySearchFor(
  source: WorkdaySource,
  options: Partial<Pick<WorkdayBoardSearch, "searchTexts" | "usFacet" | "maxPages" | "recentOnly">> = {}
): WorkdayBoardSearch {
  return {
    key: workdayBoardKey(source),
    tenant: source.tenant,
    site: source.site,
    wdNum: source.wdNum,
    searchTexts: options.searchTexts ?? [source.searchText ?? "intern"],
    usOnly: source.usOnly !== false,
    ...(options.usFacet !== undefined ? { usFacet: options.usFacet } : {}),
    maxPages: options.maxPages ?? SYNC_MAX_PAGES,
    requireAllGroups: source.requireAllGroups,
    excludeAny: source.excludeAny,
    recentOnly: options.recentOnly ?? false,
  };
}

/** A walk result as the rows the sync and the watch store. Throws for a failed walk, which is how
 * `syncBoard` and the watch record a board as failed rather than empty. */
export function workdayPostingsFrom(
  source: WorkdaySource,
  result: WorkdayBoardResult | undefined,
  now: Date = new Date()
): NormalizedPosting[] {
  if (!result) throw new Error(`Workday board "${source.tenant}"/"${source.site}" (${source.name}) was not walked`);
  if (!result.ok) {
    throw new Error(
      `Workday fetch failed for tenant "${source.tenant}"/"${source.site}" (${source.name}): ${result.status ?? ""} ${result.error}`.trim()
    );
  }
  return result.jobs.map((job) => normalizeWorkdayJob(job, source.name, coordinatesOf(source), now));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The direct `fetchPage` for `walkBoards`, used only when the Edge Function cannot be reached —
 * from Vercel, Workday answers almost everything with 429 (see `workdayFetch`). */
const directFetchPage: FetchPage = async (url, body) => {
  const attempt = () => workdayDirect(url, body, AbortSignal.timeout(15_000));
  let res = await attempt();
  const delay = retryDelayMs(res.status, res.headers.get("retry-after"));
  if (delay !== null) {
    await sleep(delay);
    res = await attempt();
  }
  if (!res.ok) return { status: res.status, page: null };
  return { status: res.status, page: (await res.json()) as WorkdayPage };
};

function proxyCredentials(): { url: string; key: string } | null {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return supabaseUrl && serviceKey ? { url: `${supabaseUrl}/functions/v1/workday-proxy`, key: serviceKey } : null;
}

/** Set once the proxy has answered as "not deployed", so the rest of this process goes direct. */
let proxyUnavailable = false;

/** One Edge Function call for up to `BOARDS_PER_CALL` boards. Returns null when the function is not
 * deployed, so the caller can walk those boards directly instead. */
async function searchViaProxy(boards: WorkdayBoardSearch[]): Promise<WorkdayBoardResult[] | null> {
  const proxy = proxyCredentials();
  if (!proxy || proxyUnavailable) return null;

  let res: Response;
  try {
    res = await fetch(proxy.url, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${proxy.key}` },
      body: JSON.stringify({ op: "search", boards }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return boards.map((board) => ({ key: board.key, ok: false, status: null, error: `workday-proxy call failed: ${message}`, requests: 0 }));
  }

  if (!res.headers.get("x-workday-proxy")) {
    if (res.status === 404) {
      proxyUnavailable = true;
      return null;
    }
    const error = `workday-proxy answered ${res.status} ${res.statusText}`;
    return boards.map((board) => ({ key: board.key, ok: false, status: res.status, error, requests: 0 }));
  }
  if (!res.ok) {
    const error = `workday-proxy answered ${res.status}: ${(await res.text()).slice(0, 120)}`;
    return boards.map((board) => ({ key: board.key, ok: false, status: res.status, error, requests: 0 }));
  }
  return ((await res.json()) as { results: WorkdayBoardResult[] }).results;
}

/**
 * Walks many Workday boards and returns each one's result by key: through the `workday-proxy`
 * Edge Function in batches when it is deployed, directly otherwise. Never throws; a board that
 * could not be walked comes back `ok: false`.
 */
export async function searchWorkdayBoards(
  searches: readonly WorkdayBoardSearch[],
  options: { deadline?: number; rotate?: number } = {}
): Promise<Map<string, WorkdayBoardResult>> {
  const batches: WorkdayBoardSearch[][] = [];
  for (let i = 0; i < searches.length; i += BOARDS_PER_CALL) batches.push(searches.slice(i, i + BOARDS_PER_CALL));

  // A run that cannot reach every batch before its deadline starts somewhere different next time,
  // so no board is left behind on every run.
  const offset = batches.length > 0 ? (options.rotate ?? 0) % batches.length : 0;
  const ordered = [...batches.slice(offset), ...batches.slice(0, offset)];

  const results = (
    await mapWithConcurrency(ordered, CALLS_IN_FLIGHT, async (batch) => {
      if (options.deadline !== undefined && Date.now() > options.deadline) {
        return batch.map((board) => ({
          key: board.key,
          ok: false as const,
          status: null,
          error: "Not walked: the run's Workday time budget was spent; it goes first next run",
          requests: 0,
        }));
      }
      return (await searchViaProxy(batch)) ?? walkBoards(batch, directFetchPage);
    })
  ).flat();
  return new Map(results.map((result) => [result.key, result]));
}

/** A direct request to Workday. */
function workdayDirect(url: string, body: unknown | null, signal?: AbortSignal): Promise<Response> {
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

/**
 * One Workday request — used for the per-posting detail endpoint, where there is one request per
 * new row and nothing to batch. Through the `workday-proxy` Edge Function when it is deployed,
 * directly otherwise.
 *
 * From 2026-11-14 Workday's edge answered 429 to almost every request from Vercel — the full sync
 * on 2026-12-03 04:17 UTC lost 243 of 248 Workday boards that way — while the same request from
 * Supabase's network answered 200. Vercel's egress addresses are shared with every other tenant, so
 * the limit is not one this app can stay under from there. The function's source and its security
 * notes are in `supabase/functions/workday-proxy/index.ts`.
 *
 * A proxied answer carries `x-workday-proxy`. One without it (the platform's 404 for a function
 * that is not deployed, or a gateway error) means the proxy is unavailable, and the request is made
 * directly — so deploying or removing the function never needs a code change.
 */
async function workdayFetch(url: string, body: unknown | null, signal?: AbortSignal): Promise<Response> {
  const proxy = proxyCredentials();
  if (proxy && !proxyUnavailable) {
    try {
      const res = await fetch(proxy.url, {
        method: "POST",
        cache: "no-store",
        signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${proxy.key}` },
        body: JSON.stringify({ url, method: body === null ? "GET" : "POST", body }),
      });
      if (res.headers.get("x-workday-proxy")) return res;
      if (res.status === 404) proxyUnavailable = true;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return workdayDirect(url, body, signal);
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
