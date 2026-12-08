import { mapWithConcurrency } from "./concurrency.ts";

/**
 * Link-shortener URLs in the GitHub feeds, and turning them back into the job page they stand for.
 *
 * Since about 2026-10-25 the vanshb03 feed ships every job's `url` as an opaque
 * `https://go.vansh.nyc/<code>`, which answers with one `302` to the real posting. Duplicate removal
 * (`dedupePostings`) and the already-applied filter (`applicationMatchesPosting`) both identify a
 * job by `jobIdentityKey(url)`, and a shortlink shares a key with nothing, so on 2026-12-07 a fifth
 * of the active feed was shortlink rows, most of them a second copy of a job already on it, and an
 * application logged against one copy did not hide the other. Ingestion now resolves the link and
 * stores where it lands as `url`, while `external_id` stays the shortlink, so an existing row keeps
 * its identity and its `first_seen_at`.
 *
 * Pure and free of `server-only`, so `node --test` can reach it (invariant 12): the fetch is
 * injected. The database half, which reuses answers already stored on a row, is
 * `feed-shortlinks.ts`; `scripts/backfill-shortlinks.ts` uses this half directly.
 */

/** Hosts whose links are redirects to a job page rather than job pages themselves. */
export const SHORTLINK_HOSTS: ReadonlySet<string> = new Set(["go.vansh.nyc"]);

export function isShortlink(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return SHORTLINK_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ResolveOptions {
  fetchImpl?: FetchLike;
  /** Per request. The shortener answers in well under a second; one that does not is down. */
  timeoutMs?: number;
}

/** Redirects followed while the destination is still a shortlink. One hop is all go.vansh.nyc
 * has ever used; a chain longer than this is a loop. */
const MAX_HOPS = 3;
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Where a shortlink redirects to, or null when it does not say.
 *
 * Only the shortener itself is asked: redirects are read with `redirect: "manual"` and never
 * followed onto the employer's site, so resolving a thousand links costs the employers nothing.
 * Null covers a dead code (the shortener answers `404`), a timeout and a network error alike; the
 * caller keeps the shortlink as the URL in every one of those cases, because a posting whose link
 * could not be resolved is still a posting (invariant 3).
 */
export async function resolveShortlink(url: string, options: ResolveOptions = {}): Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let current = url;
  try {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const res = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      // The body is a few hundred bytes of "Redirecting..."; release the socket rather than read it.
      await res.body?.cancel().catch(() => undefined);
      if (res.status < 300 || res.status >= 400) return null;
      const location = res.headers.get("location");
      if (!location) return null;
      const next = new URL(location, current).toString();
      if (!isShortlink(next)) return next;
      current = next;
    }
  } catch {
    return null;
  }
  return null;
}

export interface ResolveManyOptions extends ResolveOptions {
  concurrency: number;
  /** Epoch ms after which no new request is started. Links not reached are reported in `skipped`
   * and keep their shortlink until a later run. */
  deadline?: number;
}

export interface ResolveManyResult {
  /** Shortlink -> destination, for every link that resolved. */
  resolved: Map<string, string>;
  /** Links the shortener answered without a destination, or did not answer. */
  failed: string[];
  /** Links never asked about because the deadline passed first. */
  skipped: string[];
}

/** Resolves each distinct link once, at most `concurrency` at a time. */
export async function resolveShortlinks(urls: readonly string[], options: ResolveManyOptions): Promise<ResolveManyResult> {
  const result: ResolveManyResult = { resolved: new Map(), failed: [], skipped: [] };
  await mapWithConcurrency([...new Set(urls)], options.concurrency, async (url) => {
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      result.skipped.push(url);
      return;
    }
    const destination = await resolveShortlink(url, options);
    if (destination) result.resolved.set(url, destination);
    else result.failed.push(url);
  });
  return result;
}

/** A stored row for a feed posting, as far as shortlink resolution cares. */
export interface StoredFeedRow {
  company: string;
  external_id: string;
  url: string;
}

/**
 * What resolving a batch of feed postings needs to ask the network about, given the rows already
 * stored for them.
 *
 * A row that already holds a resolved URL answers for its shortlink, whichever company it was filed
 * under — where a link lands is a property of the link — so the full sync asks only about links no
 * row has resolved yet, instead of re-resolving the whole feed every four hours.
 *
 * `skipStoredRows` is the feed poll's mode. Its write is `ON CONFLICT DO NOTHING`, so the URL it
 * sends for a row that already exists is discarded unread, and resolving that link would be a
 * request spent on nothing. The full sync leaves it off: its upsert does write `url`, so it resolves
 * a stored row that still holds the shortlink.
 */
export function planShortlinkResolution(
  postings: readonly { company: string; external_id: string; url: string }[],
  stored: readonly StoredFeedRow[],
  skipStoredRows: boolean
): { known: Map<string, string>; toResolve: string[] } {
  const known = new Map<string, string>();
  const storedKeys = new Set<string>();
  for (const row of stored) {
    storedKeys.add(conflictKey(row));
    if (row.url && !isShortlink(row.url)) known.set(row.external_id, row.url);
  }

  const toResolve = new Set<string>();
  for (const posting of postings) {
    if (!isShortlink(posting.url) || known.has(posting.external_id)) continue;
    if (skipStoredRows && storedKeys.has(conflictKey(posting))) continue;
    toResolve.add(posting.url);
  }
  return { known, toResolve: [...toResolve] };
}

/** Swaps each shortlink `url` for its destination, from a stored row first and a fresh resolution
 * second. `external_id` is never touched: it is the row's identity, and re-keying it would
 * deactivate the row and re-insert it with a new `first_seen_at`. A link with no answer keeps the
 * shortlink. */
export function applyResolvedUrls<T extends { external_id: string; url: string }>(
  postings: readonly T[],
  known: ReadonlyMap<string, string>,
  resolved: ReadonlyMap<string, string>
): T[] {
  return postings.map((posting) => {
    if (!isShortlink(posting.url)) return posting;
    const destination = known.get(posting.external_id) ?? resolved.get(posting.url);
    return destination ? { ...posting, url: destination } : posting;
  });
}

function conflictKey(row: { company: string; external_id: string }): string {
  return `${row.company}::${row.external_id}`;
}
