/** Probes candidate ATS boards the way a real sync would, and reports what each would contribute.
 *
 * `.claude/skills/add-source` says to verify a board before adding it, because `sync.ts` throws on
 * a non-OK response and one dead token aborts the whole sync. Doing that by hand is fine for one
 * board and unworkable for a hundred, so this script runs the same request the adapter runs —
 * same endpoint, same headers, the same US country facet for Workday, and the same
 * `titleMatchesFilters` screening — and prints the count of postings that would actually be
 * ingested. A board this script reports as `ok` with a non-zero yield is a board the sync can
 * walk.
 *
 * It deliberately re-uses `workday-posting.ts` and `keyword-filter.ts` rather than reimplementing
 * them, so the probe cannot drift from the adapter. It cannot import `workday.ts` itself, which
 * pulls in `server-only` and throws under `node --experimental-strip-types`.
 *
 * Usage:
 *   node --experimental-strip-types scripts/probe-sources.ts candidates.json [verdicts.json]
 *
 * Each candidate is one of:
 *   { "name": "Target",   "provider": "workday", "tenant": "target", "site": "targetcareers", "wdNum": 5 }
 *   { "name": "Stripe",   "provider": "greenhouse", "boardToken": "stripe" }
 *   { "name": "Palantir", "provider": "lever", "boardToken": "palantir" }
 */
import { readFileSync, writeFileSync } from "node:fs";
import { titleMatchesFilters } from "../src/lib/keyword-filter.ts";
import {
  findUsCountryFacet,
  workdayCxsBase,
  type WorkdayFacet,
  type WorkdayJobPosting,
} from "../src/lib/workday-posting.ts";

/** The term-only screening every entry in `sources.json` uses. Role filtering is a display-layer
 * concern — see the note on `requireAllGroups` in `sources.ts`. */
const REQUIRE_ALL_GROUPS = [["intern", "internship", "co-op", "coop"]];
const EXCLUDE_ANY = ["senior", "staff", "principal", "lead", "phd", "mba"];

const PAGE_SIZE = 20; // Workday rejects anything above 20 with a 400.
const MAX_PAGES = 40; // Matches `workday.ts`, so the probe walks exactly what a sync would.
/** Deliberately modest. Workday's CXS edge rate-limits by caller rather than by tenant, so
 * probing many different boards at once produces 429s from tenants that answer fine alone. */
const CONCURRENCY = 4;
const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = 6_000;

interface Candidate {
  name: string;
  provider: "workday" | "greenhouse" | "lever";
  tenant?: string;
  site?: string;
  wdNum?: number;
  boardToken?: string;
  searchText?: string;
  usOnly?: boolean;
}

interface Verdict extends Candidate {
  /** `ok` means the board answered and can be walked. `empty` means it answered with nothing at
   * all, which usually means the coordinates are wrong rather than that the board is quiet. */
  status: "ok" | "empty" | "error";
  /** What the board reports before any title screening. Fuzzy for Workday. */
  total?: number;
  /** What `titleMatchesFilters` would keep — the number that decides whether it is worth adding. */
  yield?: number;
  usFacetApplied?: boolean;
  sampleTitles?: string[];
  sampleLocations?: string[];
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retries 429 and 5xx with a growing wait, honouring `Retry-After`. Mirrors what `workday.ts`
 * does during a sync, so a board this script reports as unreachable is one a sync would also fail
 * to reach, rather than one this script simply asked for too quickly. */
async function request(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await rawRequest(url, init);
    if (res.status !== 429 && res.status < 500) return res;
    if (attempt >= MAX_ATTEMPTS) return res;
    const header = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(header) && header >= 0 ? Math.min(header * 1_000, 30_000) : BACKOFF_MS * attempt;
    await sleep(wait);
  }
}

async function rawRequest(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      Accept: "application/json",
      // Workday's CXS endpoint 403s requests without a browser-shaped User-Agent.
      "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)",
      ...(init?.headers ?? {}),
    },
  });
}

interface WorkdaySearchResponse {
  total?: number;
  jobPostings?: WorkdayJobPosting[];
  facets?: WorkdayFacet[];
}

async function workdayPage(
  c: Candidate,
  offset: number,
  appliedFacets: Record<string, string[]>
): Promise<WorkdaySearchResponse> {
  const base = workdayCxsBase({ tenant: c.tenant!, site: c.site!, wdNum: c.wdNum! });
  const res = await request(`${base}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      appliedFacets,
      limit: PAGE_SIZE,
      offset,
      searchText: c.searchText ?? "intern",
    }),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as WorkdaySearchResponse;
}

async function probeWorkday(c: Candidate): Promise<Verdict> {
  let first = await workdayPage(c, 0, {});
  let appliedFacets: Record<string, string[]> = {};
  let usFacetApplied = false;

  if (c.usOnly !== false) {
    const us = findUsCountryFacet(first.facets);
    if (us) {
      appliedFacets = { [us.parameter]: [us.id] };
      first = await workdayPage(c, 0, appliedFacets);
      usFacetApplied = true;
    }
  }

  const collected: WorkdayJobPosting[] = [...(first.jobPostings ?? [])];
  const total = first.total ?? collected.length;
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), MAX_PAGES);
  for (let page = 1; page < pages; page++) {
    const next = await workdayPage(c, page * PAGE_SIZE, appliedFacets);
    const postings = next.jobPostings ?? [];
    if (postings.length === 0) break;
    collected.push(...postings);
  }

  const kept = collected.filter((job) => titleMatchesFilters(job.title, REQUIRE_ALL_GROUPS, EXCLUDE_ANY));
  return {
    ...c,
    status: collected.length === 0 ? "empty" : "ok",
    total,
    yield: kept.length,
    usFacetApplied,
    sampleTitles: kept.slice(0, 5).map((j) => j.title),
    sampleLocations: [...new Set(kept.map((j) => j.locationsText ?? "").filter(Boolean))].slice(0, 5),
  };
}

async function probeGreenhouse(c: Candidate): Promise<Verdict> {
  const res = await request(`https://boards-api.greenhouse.io/v1/boards/${c.boardToken}/jobs`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const body = (await res.json()) as { jobs?: { title: string; location?: { name?: string } }[] };
  const jobs = body.jobs ?? [];
  const kept = jobs.filter((j) => titleMatchesFilters(j.title, REQUIRE_ALL_GROUPS, EXCLUDE_ANY));
  return {
    ...c,
    status: jobs.length === 0 ? "empty" : "ok",
    total: jobs.length,
    yield: kept.length,
    sampleTitles: kept.slice(0, 5).map((j) => j.title),
    sampleLocations: [...new Set(kept.map((j) => j.location?.name ?? "").filter(Boolean))].slice(0, 5),
  };
}

async function probeLever(c: Candidate): Promise<Verdict> {
  const res = await request(`https://api.lever.co/v0/postings/${c.boardToken}?mode=json`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const body = (await res.json()) as unknown;
  // A board without the public v0 API answers `{"ok":false,"error":"Document not found"}` — a 200
  // carrying an object rather than an array, so the shape is the check, not the status code.
  if (!Array.isArray(body)) throw new Error(`public API not enabled: ${JSON.stringify(body).slice(0, 120)}`);
  const jobs = body as { text: string; categories?: { location?: string } }[];
  const kept = jobs.filter((j) => titleMatchesFilters(j.text, REQUIRE_ALL_GROUPS, EXCLUDE_ANY));
  return {
    ...c,
    status: jobs.length === 0 ? "empty" : "ok",
    total: jobs.length,
    yield: kept.length,
    sampleTitles: kept.slice(0, 5).map((j) => j.text),
    sampleLocations: [...new Set(kept.map((j) => j.categories?.location ?? "").filter(Boolean))].slice(0, 5),
  };
}

async function probe(c: Candidate): Promise<Verdict> {
  try {
    if (c.provider === "workday") return await probeWorkday(c);
    if (c.provider === "greenhouse") return await probeGreenhouse(c);
    return await probeLever(c);
  } catch (error) {
    return { ...c, status: "error", error: error instanceof Error ? error.message : String(error) };
  }
}

const candidates = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf-8")) as Candidate[];
const verdicts: Verdict[] = new Array(candidates.length);

let next = 0;
async function worker(): Promise<void> {
  while (next < candidates.length) {
    const index = next++;
    verdicts[index] = await probe(candidates[index]);
    const v = verdicts[index];
    const mark = v.status === "ok" ? (v.yield ? "ok  " : "0   ") : v.status === "empty" ? "----" : "FAIL";
    console.log(
      `${mark} ${v.name.padEnd(30)} ${v.provider.padEnd(11)}` +
        `${v.status === "error" ? v.error : `total ${v.total}, yield ${v.yield}${v.usFacetApplied ? ", US facet" : ""}`}`
    );
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker));

const ok = verdicts.filter((v) => v.status === "ok");
const yielding = ok.filter((v) => (v.yield ?? 0) > 0);
console.log(
  `\n${verdicts.length} probed: ${ok.length} answered, ${yielding.length} with a non-zero yield, ` +
    `${verdicts.filter((v) => v.status === "error").length} failed, ` +
    `${verdicts.filter((v) => v.status === "empty").length} empty`
);
console.log(`postings a sync would ingest from the yielding boards: ${yielding.reduce((n, v) => n + (v.yield ?? 0), 0)}`);

if (process.argv[3]) {
  writeFileSync(process.argv[3], JSON.stringify(verdicts, null, 2) + "\n");
  console.log(`verdicts written to ${process.argv[3]}`);
}
