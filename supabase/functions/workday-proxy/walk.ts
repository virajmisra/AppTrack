// The Workday board walk, shared by the Edge Function (which runs it on Supabase's network) and the
// app (which runs it directly when the function is not reachable, and in its tests). Pure: the
// network is the `fetchPage` the caller passes in, so the same code runs on Deno and on Node.
//
// WHY A BATCH. Proxying one request per Edge Function call cost ~1.2 million calls a month for the
// ten-minute watch plus the four-hourly sync, against the free plan's 500,000, and passed every
// Workday response back whole (facets included, tens of kilobytes a page) against a 5 GB egress
// quota. Walking whole boards inside one call, many boards per call, and returning only the fields
// the app reads, brings both down by two orders of magnitude.

import { titleMatchesFilters } from "./keyword-filter.ts";
import { findUsCountryFacet, type WorkdayFacet } from "./us-facet.ts";

/** Workday rejects anything above 20 with a 400. */
export const PAGE_SIZE = 20;

/** After this many boards answer 429 in one batch, the rest are skipped: Workday rate-limits by
 * caller, so a limit hit on three tenants will be hit on all of them. */
export const RATE_LIMIT_TRIP = 3;

export interface UsFacet {
  parameter: string;
  id: string;
}

export interface WorkdayBoardSearch {
  /** Caller's id for the board, echoed back. */
  key: string;
  tenant: string;
  site: string;
  wdNum: number;
  /** One search per entry, results combined. The full sync sends `["intern"]` (or the board's own
   * `searchText`); the watch sends the recruiting years. */
  searchTexts: string[];
  /** Ask the board for US postings only, via its country facet. */
  usOnly: boolean;
  /** The board's US facet when already known; `null` when known to have none; absent to discover
   * it from the first response, which costs one extra request. */
  usFacet?: UsFacet | null;
  maxPages: number;
  requireAllGroups: string[][];
  excludeAny: string[];
  /** Keep only postings the board dates today or yesterday. */
  recentOnly: boolean;
}

/** The fields of a search result the app reads; everything else is dropped before it is sent. */
export interface WorkdayJob {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

export type WorkdayBoardResult =
  | {
      key: string;
      ok: true;
      usFacet: UsFacet | null;
      /** False when a search had more results than `maxPages` let the walk read. */
      complete: boolean;
      jobs: WorkdayJob[];
      requests: number;
    }
  | { key: string; ok: false; status: number | null; error: string; requests: number };

export interface WorkdayPage {
  total?: number;
  jobPostings?: WorkdayJob[];
  facets?: WorkdayFacet[];
}

/** One search request. Resolves with the HTTP status and, on success, the parsed body. Retries,
 * if any, are the implementation's business. */
export type FetchPage = (url: string, body: Record<string, unknown>) => Promise<{ status: number; page: WorkdayPage | null }>;

const NAME = /^[A-Za-z0-9_.-]+$/;

/** The board's search endpoint, or null when the coordinates could address anything but a Workday
 * tenant — the Edge Function must never be steerable to another host. */
export function searchUrl(board: Pick<WorkdayBoardSearch, "tenant" | "site" | "wdNum">): string | null {
  if (!NAME.test(board.tenant) || !NAME.test(board.site)) return null;
  if (!Number.isInteger(board.wdNum) || board.wdNum < 1 || board.wdNum > 999) return null;
  return `https://${board.tenant}.wd${board.wdNum}.myworkdayjobs.com/wday/cxs/${board.tenant}/${board.site}/jobs`;
}

// No constructor parameter property: Node's --experimental-strip-types cannot erase one.
class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`Workday answered ${status}`);
    this.status = status;
  }
}

export async function walkBoard(board: WorkdayBoardSearch, fetchPage: FetchPage): Promise<WorkdayBoardResult> {
  let requests = 0;
  const url = searchUrl(board);
  if (!url) return { key: board.key, ok: false, status: null, error: "Invalid Workday coordinates", requests };

  const get = async (searchText: string, offset: number, appliedFacets: Record<string, string[]>) => {
    requests++;
    const { status, page } = await fetchPage(url, { appliedFacets, limit: PAGE_SIZE, offset, searchText });
    if (status < 200 || status >= 300 || !page) throw new HttpError(status);
    return page;
  };

  try {
    let facet = board.usFacet;
    let complete = true;
    const collected: WorkdayJob[] = [];

    for (const searchText of board.searchTexts) {
      const applied = (): Record<string, string[]> => (board.usOnly && facet ? { [facet.parameter]: [facet.id] } : {});

      // The first request doubles as the facet probe: the response advertises what the board can
      // filter on, so the country parameter is read from it rather than configured per source.
      let first = await get(searchText, 0, applied());
      if (facet === undefined) {
        facet = board.usOnly ? findUsCountryFacet(first.facets) : null;
        if (facet) first = await get(searchText, 0, applied());
      }
      collected.push(...(first.jobPostings ?? []));

      const totalPages = Math.ceil((first.total ?? 0) / PAGE_SIZE);
      if (totalPages > board.maxPages) complete = false;
      for (let page = 1; page < Math.min(totalPages, board.maxPages); page++) {
        const next = await get(searchText, page * PAGE_SIZE, applied());
        const postings = next.jobPostings ?? [];
        if (postings.length === 0) break;
        collected.push(...postings);
      }
    }

    const jobs = collected
      .filter((job) => typeof job?.title === "string" && typeof job.externalPath === "string")
      .filter((job) => !board.recentOnly || /\b(today|yesterday)\b/i.test(job.postedOn ?? ""))
      .filter((job) => titleMatchesFilters(job.title, board.requireAllGroups, board.excludeAny))
      .map(({ title, externalPath, locationsText, postedOn, bulletFields }) => ({
        title,
        externalPath,
        locationsText,
        postedOn,
        bulletFields,
      }));

    return { key: board.key, ok: true, usFacet: facet ?? null, complete, jobs, requests };
  } catch (error) {
    return {
      key: board.key,
      ok: false,
      status: error instanceof HttpError ? error.status : null,
      error: error instanceof Error ? error.message : String(error),
      requests,
    };
  }
}

/** Walks many boards, `concurrency` at a time, in input order. Once `RATE_LIMIT_TRIP` boards have
 * answered 429, the boards not yet started are skipped with status 429 rather than walked. */
export async function walkBoards(
  boards: readonly WorkdayBoardSearch[],
  fetchPage: FetchPage,
  concurrency = 8
): Promise<WorkdayBoardResult[]> {
  const results = new Array<WorkdayBoardResult>(boards.length);
  let next = 0;
  let rateLimited = 0;

  async function worker(): Promise<void> {
    while (next < boards.length) {
      const index = next++;
      const board = boards[index];
      if (rateLimited >= RATE_LIMIT_TRIP) {
        results[index] = { key: board.key, ok: false, status: 429, error: "Skipped after repeated 429s", requests: 0 };
        continue;
      }
      const result = await walkBoard(board, fetchPage);
      if (!result.ok && result.status === 429) rateLimited++;
      results[index] = result;
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, boards.length) }, () => worker()));
  return results;
}

/** Workday answers a 500 now and then under load, and a 429 when the caller is over its limit, so
 * one retry is the difference between a board contributing and being skipped. A `Retry-After` is
 * honoured up to `maxDelayMs`. Shared by both runtimes' `fetchPage`. */
export function retryDelayMs(status: number, retryAfter: string | null, maxDelayMs = 5_000): number | null {
  if (status !== 429 && status < 500) return null;
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, maxDelayMs);
  return status === 429 ? maxDelayMs : 1_500;
}
