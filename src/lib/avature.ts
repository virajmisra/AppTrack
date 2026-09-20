import "server-only";
import type { AvatureSource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { titleMatchesFilters } from "./keyword-filter";
import { stripHtml } from "./greenhouse";
import {
  avatureJobUrl,
  avatureSearchUrl,
  extractAvatureDescriptionHtml,
  normalizeAvatureJob,
  type AvatureCoordinates,
  type AvatureJobPosting,
  type AvatureRaw,
} from "./avature-posting";

/** Avature is the fourth ATS adapter. It exists because a whole class of large consumer and retail
 * employers is on it and reachable by none of the other three — the employer that prompted it was
 * found only after a real internship it had posted came and went without the tracker ever seeing
 * it, because the company was on no board this repo could read.
 *
 * It differs from the other adapters in four ways that shape this file:
 *   1. A portal is addressed by a careers hostname and a portal path rather than by a board token,
 *      because there is no central Avature registry — each employer serves its own portal from its
 *      own domain.
 *   2. The listing endpoint reports no total and no page count. It answers a bare JSON array, so
 *      the end of a board is inferred from a short page rather than read off a counter.
 *   3. Its country facet cannot be discovered the way Workday's can. The response has no facet
 *      block, so the filter is configured per source from the portal's own URL — see `filters` on
 *      `AvatureSource`.
 *   4. A portal that has this endpoint turned off still answers 200, with a landing page rather
 *      than an error. `fetchPage` below is strict about that on purpose.
 *
 * Unlike Workday, the description does live on the human posting page, so `postings.url` is both
 * what the user clicks and what the enrichment pass reads — it just has to be read out of the right
 * container. See `extractAvatureDescriptionHtml`.
 *
 * **These portals sit behind Cloudflare Bot Management, and that shapes the walk.** A request that
 * carries no cookies is scored on its own and is challenged perhaps one time in three: the edge
 * answers `403` with `cf-mitigated: challenge` and a "Just a moment..." interstitial. Measured cold,
 * three of twelve sequential page requests were challenged; carrying the `__cf_bm` cookie the first
 * response sets, which is exactly what that cookie is for, a twelve-page walk completed cleanly
 * every time. So a walk keeps a cookie jar, which is ordinary HTTP client behaviour rather than
 * anything clever, and retries a challenge once in case it is served one anyway.
 *
 * A challenge that outlives the retry fails the board, deliberately and visibly. The interstitial is
 * a JavaScript proof-of-work and nothing here tries to satisfy it — `syncBoard` records the failure,
 * skips the board, and leaves its existing rows active, so a challenged sync costs a refresh rather
 * than an employer's postings. */

/** The portal's own `searchJobsPaginationAmount`, which is what its pagination control sends. */
const PAGE_SIZE = 20;

/** Bounds a board walk at 800 postings, matching the Workday adapter. A `searchText` narrow enough
 * to be worth configuring puts a board well inside this — the one that prompted this adapter needs
 * 12 pages — and the cap is here so a mis-configured source cannot turn one sync into hundreds of
 * sequential requests. */
const MAX_PAGES = 40;

const DETAIL_TIMEOUT_MS = 6_000;
const MAX_TEXT_LENGTH = 20_000;

const RETRY_DELAY_MS = 1_500;
const CHALLENGE_DELAY_MS = 5_000;

function coordinatesOf(source: AvatureSource): AvatureCoordinates {
  return { host: source.host, portalPath: source.portalPath };
}

function portalLabel(source: AvatureSource): string {
  return `"${source.host}/${source.portalPath}" (${source.name})`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One board walk's cookies, by name. Node's fetch keeps no jar of its own, so without this every
 * page request arrives cold and is scored by Cloudflare on its own — see the note at the top of the
 * file for what that costs. Scoped to a single walk rather than shared across boards: these are
 * different employers on different hosts, and a cookie belongs to the host that set it. */
type CookieJar = Map<string, string>;

function rememberCookies(jar: CookieJar, res: Response): void {
  for (const header of res.headers.getSetCookie()) {
    const pair = header.split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

/** Cloudflare's own header for "this request was mitigated", which is a far steadier signal than
 * matching the interstitial's title. */
function wasChallenged(res: Response): boolean {
  return res.headers.get("cf-mitigated") === "challenge";
}

function requestPage(source: AvatureSource, jobOffset: number, jar: CookieJar): Promise<Response> {
  const url = avatureSearchUrl(coordinatesOf(source), {
    searchText: source.searchText ?? "intern",
    filters: source.filters,
    jobOffset,
  });

  const cookies = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  return fetch(url, {
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)",
      ...(cookies ? { Cookie: cookies } : {}),
    },
  });
}

async function fetchPage(source: AvatureSource, jobOffset: number, jar: CookieJar): Promise<AvatureJobPosting[]> {
  let res = await requestPage(source, jobOffset, jar);
  rememberCookies(jar, res);

  // A challenge, a rate limit and a 5xx are all worth exactly one more try — and the retry is
  // meaningfully different from the first attempt, because the response just banked whatever cookie
  // the edge handed back. A 404 means the portal path is wrong and asking again will not fix it.
  if (wasChallenged(res) || res.status === 429 || res.status >= 500) {
    await sleep(wasChallenged(res) ? CHALLENGE_DELAY_MS : RETRY_DELAY_MS);
    res = await requestPage(source, jobOffset, jar);
    rememberCookies(jar, res);

    if (wasChallenged(res)) {
      throw new Error(
        `Avature fetch for portal ${portalLabel(source)} was challenged by Cloudflare twice (offset ${jobOffset}) — skipping this board for this sync`
      );
    }
  }

  if (!res.ok) {
    throw new Error(`Avature fetch failed for portal ${portalLabel(source)}: ${res.status} ${res.statusText}`);
  }

  // The endpoint serves its array behind a few hundred bytes of the portal template's leading
  // whitespace, so the body is trimmed before parsing.
  //
  // It is then parsed *whole*, rather than from the first "[" onwards, and that is the point of
  // doing this by hand instead of calling `res.json()`. A portal that does not expose this endpoint
  // answers 200 with an ordinary landing page whose inline script happens to open `var EU = [];` —
  // so a first-bracket heuristic parses `[]` and reports a healthy board with no matching postings.
  // That is indistinguishable from the real thing, and it is exactly the silent-zero failure the
  // repo's "null, empty and a value mean three different things" rule exists to prevent. Parsing
  // the whole body turns it into the error it is, which `syncBoard` records as a failed board.
  const body = (await res.text()).trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(
      `Avature fetch for portal ${portalLabel(source)} answered ${res.status} but not JSON — the portal probably does not serve SearchJobsAJAXJSON`
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`Avature fetch for portal ${portalLabel(source)} returned ${typeof parsed}, expected an array`);
  }

  return parsed as AvatureJobPosting[];
}

export async function fetchAvaturePostings(source: AvatureSource): Promise<NormalizedPosting[]> {
  const coordinates = coordinatesOf(source);
  const collected = new Map<number, AvatureJobPosting>();
  const jar: CookieJar = new Map();

  // Sequential rather than concurrent, matching `workday.ts`: this is somebody else's careers site,
  // one board is at most a few dozen requests, and a sync walks every configured board anyway.
  // Here it is also what makes the cookie jar work — page one banks the cookie the rest reuse.
  for (let page = 0; page < MAX_PAGES; page++) {
    const jobs = await fetchPage(source, page * PAGE_SIZE, jar);
    if (jobs.length === 0) break;

    const before = collected.size;
    for (const job of jobs) collected.set(job.id, job);

    // The endpoint reports no total, so a short page is the only positive signal that the result
    // set has ended. The second check covers the other shape of ending: a portal that ignores
    // `jobOffset` answers page one forty times over, and without it the walk would spend the whole
    // page budget re-reading the same twenty postings.
    if (jobs.length < PAGE_SIZE || collected.size === before) break;
  }

  return [...collected.values()]
    .filter((job) => titleMatchesFilters(job.label, source.requireAllGroups, source.excludeAny))
    .map((job) => normalizeAvatureJob(job, source.name, coordinates));
}

type DetailAttempt = { challenged: true } | { challenged: false; html: string | null };

/** One attempt at a detail page, owning its own timeout for the whole read. The body is consumed
 * inside the timeout rather than after it: these are full HTML pages, and a response whose headers
 * arrive promptly can still stall mid-body, which would hold an enrichment-pool slot open with
 * nothing bounding it.
 *
 * **Deliberately cookie-less, which is the opposite of what the board walk does.** The two
 * endpoints turn out to sit behind different Cloudflare rules, and the difference is large enough
 * to be worth the inconsistency. Measured by running twelve requests four times each, interleaved
 * so the time of the run could not explain the result: on the JSON listing endpoint, carrying the
 * jar was challenged 1 time in 48 against 11 cold, while on these HTML pages it was challenged 25
 * times in 48 against 5 cold. Reusing one `__cf_bm` session across many page loads appears to be
 * exactly the pattern their bot management scores against, so each detail read is left to stand on
 * its own.
 *
 * `html: null` means the page was reached and had nothing to give; `challenged` means it was not
 * really reached at all. The caller treats those two very differently. */
async function fetchDetailPage(url: string): Promise<DetailAttempt> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DETAIL_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)" },
    });

    if (wasChallenged(res)) return { challenged: true };
    if (!res.ok) return { challenged: false, html: null };

    return { challenged: false, html: await res.text() };
  } finally {
    clearTimeout(timeout);
  }
}

/** Reads a stored Avature posting's description from its detail page.
 *
 * Like `fetchWorkdayDescription` this is a fetch rather than a pure read, because the listing
 * response never carried a description. Unlike Workday's, the page it fetches is the same URL the
 * row already stores — the portal server-renders the posting body, so there is no separate JSON
 * endpoint to address. What it cannot do is use the generic `fetchDescriptionText`, which would
 * strip the whole page including the employer's navigation menu; see
 * `extractAvatureDescriptionHtml` for what that costs.
 *
 * Returns null when the page genuinely has no description to give, which the eligibility pass reads
 * as "unverifiable" and never as "ineligible".
 *
 * It **throws** on a Cloudflare challenge instead, and the distinction matters. Each row here is
 * fetched cold from the enrichment pool, so unlike a board walk there is no jar to amortise — and a
 * challenge answered with null would be written to the row as a settled "this posting has no
 * description", costing it its pay, its eligibility signals and its role families permanently,
 * because an enriched row is never revisited. Throwing lands in `enrichEligibility`'s catch, which
 * leaves `eligibility_checked_at` unset so the row is simply tried again next sync. */
export async function fetchAvatureDescription(raw: unknown): Promise<string | null> {
  if (!raw || typeof raw !== "object") return null;
  const stored = raw as Partial<AvatureRaw>;
  const coordinates = stored.avature;
  if (!coordinates?.host || !coordinates.portalPath) return null;
  if (typeof stored.id !== "number" || typeof stored.label !== "string") return null;

  const url = avatureJobUrl(coordinates, { id: stored.id, label: stored.label });

  let attempt: DetailAttempt;
  try {
    attempt = await fetchDetailPage(url);

    if (attempt.challenged) {
      // Retried just as cold as the first attempt, for the reason in `fetchDetailPage`. At a base
      // rate of roughly one challenge in ten, two independent attempts leave about one row in a
      // hundred to come back next sync.
      await sleep(CHALLENGE_DELAY_MS);
      attempt = await fetchDetailPage(url);
    }
  } catch {
    // A timeout or a transport error is the same kind of "our side failed" as a challenge, so it
    // gets the same try-again-next-sync treatment rather than being recorded as an empty
    // description on a row that will never be revisited.
    throw new Error(`Avature detail fetch failed for ${url}`);
  }

  if (attempt.challenged) {
    throw new Error(`Avature detail fetch for ${url} was challenged by Cloudflare twice`);
  }
  if (!attempt.html) return null;

  const description = extractAvatureDescriptionHtml(attempt.html);
  if (!description) return null;

  const text = stripHtml(description);
  return text.length > 0 ? text.slice(0, MAX_TEXT_LENGTH) : null;
}
