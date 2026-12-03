import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  RATE_LIMIT_TRIP,
  retryDelayMs,
  searchUrl,
  walkBoard,
  walkBoards,
  type FetchPage,
  type WorkdayBoardSearch,
  type WorkdayJob,
  type WorkdayPage,
} from "../../supabase/functions/workday-proxy/walk.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// The walk runs inside the `workday-proxy` Edge Function on Deno; it is pure, so the same file is
// tested here against a fake board.

const US = { parameter: "Location_Country", id: "bc33aa3152ec42d4995f4791a106ed09" };
const FACETS = [{ facetParameter: "Location_Country", values: [{ id: US.id, descriptor: "United States of America" }] }];

function board(overrides: Partial<WorkdayBoardSearch> = {}): WorkdayBoardSearch {
  return {
    key: "workday:acme/External",
    tenant: "acme",
    site: "External",
    wdNum: 1,
    searchTexts: ["2027"],
    usOnly: true,
    maxPages: 6,
    requireAllGroups: [["intern", "internship"]],
    excludeAny: ["senior"],
    recentOnly: false,
    ...overrides,
  };
}

function job(n: number, postedOn = "Posted 3 Days Ago", title = `Software Engineering Intern ${n}`): WorkdayJob {
  return { title, externalPath: `/job/x/${n}`, postedOn, bulletFields: [`REQ${n}`], locationsText: "Austin, TX" };
}

/** A fake board holding `jobs`, which records every request it serves. */
function fakeBoard(jobs: WorkdayJob[], status = 200) {
  const calls: Record<string, unknown>[] = [];
  const fetchPage: FetchPage = async (_url, body) => {
    calls.push(body);
    if (status !== 200) return { status, page: null };
    const offset = Number(body.offset);
    const page: WorkdayPage = { total: jobs.length, jobPostings: jobs.slice(offset, offset + 20), facets: FACETS };
    return { status, page };
  };
  return { calls, fetchPage };
}

test("the first walk discovers the US facet and then searches with it", async () => {
  const { calls, fetchPage } = fakeBoard([job(1)]);
  const result = await walkBoard(board(), fetchPage);
  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.usFacet, US);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].appliedFacets, { [US.parameter]: [US.id] });
});

test("a known facet costs no probe", async () => {
  const { calls, fetchPage } = fakeBoard([job(1)]);
  await walkBoard(board({ usFacet: US }), fetchPage);
  assert.equal(calls.length, 1);
});

test("every page is walked up to the cap, and a truncated walk says so", async () => {
  const jobs = Array.from({ length: 130 }, (_, i) => job(i));
  const full = await walkBoard(board({ usFacet: null, maxPages: 7 }), fakeBoard(jobs).fetchPage);
  assert.equal(full.ok && full.complete, true);
  assert.equal(full.ok && full.jobs.length, 130);

  const capped = await walkBoard(board({ usFacet: null, maxPages: 6 }), fakeBoard(jobs).fetchPage);
  assert.equal(capped.ok && capped.complete, false);
  assert.equal(capped.ok && capped.jobs.length, 120);
});

test("titles are screened, and the watch keeps only today and yesterday", async () => {
  const jobs = [job(1, "Posted Today"), job(2, "Posted Yesterday"), job(3), job(4, "Posted Today", "Senior Engineer Intern")];
  const all = await walkBoard(board({ usFacet: null }), fakeBoard(jobs).fetchPage);
  assert.deepEqual(all.ok && all.jobs.map((j) => j.externalPath), ["/job/x/1", "/job/x/2", "/job/x/3"]);

  const recent = await walkBoard(board({ usFacet: null, recentOnly: true }), fakeBoard(jobs).fetchPage);
  assert.deepEqual(recent.ok && recent.jobs.map((j) => j.externalPath), ["/job/x/1", "/job/x/2"]);
});

test("only the fields the app reads are returned", async () => {
  const noisy = { ...job(1), extraField: "x".repeat(1000) } as WorkdayJob;
  const result = await walkBoard(board({ usFacet: null }), fakeBoard([noisy]).fetchPage);
  assert.deepEqual(Object.keys(result.ok ? result.jobs[0] : {}).sort(), [
    "bulletFields",
    "externalPath",
    "locationsText",
    "postedOn",
    "title",
  ]);
});

test("a failed request fails the board with Workday's status", async () => {
  const result = await walkBoard(board(), fakeBoard([], 422).fetchPage);
  assert.deepEqual(result.ok ? null : [result.status, result.requests], [422, 1]);
});

test("coordinates that could address another host are refused", () => {
  assert.equal(searchUrl({ tenant: "evil.com/x", site: "a", wdNum: 1 }), null);
  assert.equal(searchUrl({ tenant: "acme", site: "../x", wdNum: 1 }), null);
  assert.equal(searchUrl({ tenant: "acme", site: "External", wdNum: 1.5 }), null);
  assert.equal(searchUrl({ tenant: "acme", site: "External", wdNum: 5 }), "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs");
  // Real data centres go past 99: Walmart is wd504, Expedia wd108.
  assert.equal(searchUrl({ tenant: "walmart", site: "WalmartExternal", wdNum: 504 })?.startsWith("https://walmart.wd504."), true);
});

test("after repeated 429s the remaining boards are skipped, not walked", async () => {
  const { calls, fetchPage } = fakeBoard([], 429);
  const boards = Array.from({ length: 10 }, (_, i) => board({ key: `b${i}` }));
  const results = await walkBoards(boards, fetchPage, 1);
  assert.equal(calls.length, RATE_LIMIT_TRIP);
  assert.equal(results.length, 10);
  assert.ok(results.every((r) => !r.ok && r.status === 429));
});

test("retries wait for 429s and 5xx only, honouring a bounded Retry-After", () => {
  assert.equal(retryDelayMs(422, null), null);
  assert.equal(retryDelayMs(500, null), 1_500);
  assert.equal(retryDelayMs(429, null), 5_000);
  assert.equal(retryDelayMs(429, "2"), 2_000);
  assert.equal(retryDelayMs(429, "600"), 5_000);
});

// The Edge Function cannot import from src/, so it carries copies of two pure helpers.
test("the Edge Function's copies of shared helpers match the originals", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const keywordFilter = read("./keyword-filter.ts");
  assert.ok(read("../../supabase/functions/workday-proxy/keyword-filter.ts").endsWith(keywordFilter), "keyword-filter.ts drifted");

  const posting = read("./workday-posting.ts");
  const start = posting.indexOf("/** One facet block from the search response");
  const fnStart = posting.indexOf("export function findUsCountryFacet(");
  const block = posting.slice(start, posting.indexOf("\n}\n", fnStart) + 3);
  assert.ok(start >= 0 && block.length > 500);
  assert.ok(read("../../supabase/functions/workday-proxy/us-facet.ts").endsWith(block), "us-facet.ts drifted");
});
