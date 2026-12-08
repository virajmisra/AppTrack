import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyResolvedUrls,
  isShortlink,
  planShortlinkResolution,
  resolveShortlink,
  resolveShortlinks,
  type FetchLike,
} from "./shortlinks.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// The links and destinations are real: go.vansh.nyc/1TX and 1Rm are two Shure postings, each of
// which was also on the feed under its real iCIMS URL.

const SHURE_AI = "https://careersus-shure.icims.com/jobs/4966/artificial-intelligence-%28ai%29-engineering-intern/job";
const SHURE_DATA = "https://careersus-shure.icims.com/jobs/4982/data-engineering-intern/job";

/** A fake shortener: each link redirects where `routes` says, or answers 404. */
function shortener(routes: Record<string, string>, calls: { url: string; init: RequestInit }[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ url, init });
    const location = routes[url];
    return location
      ? new Response("Redirecting...", { status: 302, headers: { location } })
      : new Response("Not found", { status: 404 });
  };
}

test("isShortlink recognises the vanshb03 shortener and nothing else", () => {
  assert.equal(isShortlink("https://go.vansh.nyc/1TX"), true);
  assert.equal(isShortlink("https://GO.VANSH.NYC/1TX"), true);
  assert.equal(isShortlink(SHURE_AI), false);
  assert.equal(isShortlink("https://vansh.nyc/1TX"), false);
  assert.equal(isShortlink("not a url"), false);
  assert.equal(isShortlink(null), false);
});

test("resolveShortlink reads the redirect without following it onto the employer's site", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const destination = await resolveShortlink("https://go.vansh.nyc/1TX", {
    fetchImpl: shortener({ "https://go.vansh.nyc/1TX": SHURE_AI }, calls),
  });
  assert.equal(destination, SHURE_AI);
  assert.equal(calls.length, 1, "the employer's page is never requested");
  assert.equal(calls[0].init.redirect, "manual");
});

test("resolveShortlink follows a chain only while it stays on the shortener", async () => {
  const destination = await resolveShortlink("https://go.vansh.nyc/a", {
    fetchImpl: shortener({ "https://go.vansh.nyc/a": "/b", "https://go.vansh.nyc/b": SHURE_DATA }),
  });
  assert.equal(destination, SHURE_DATA, "a relative Location is read against the link it came from");

  const loop = await resolveShortlink("https://go.vansh.nyc/a", {
    fetchImpl: shortener({ "https://go.vansh.nyc/a": "https://go.vansh.nyc/b", "https://go.vansh.nyc/b": "https://go.vansh.nyc/a" }),
  });
  assert.equal(loop, null);
});

test("resolveShortlink answers null rather than throwing when the shortener does not say", async () => {
  // A dead code: the real shortener answers 404 with an HTML page.
  assert.equal(await resolveShortlink("https://go.vansh.nyc/zzzzzzzzzz", { fetchImpl: shortener({}) }), null);
  // A 200, a redirect with no Location, and a network failure.
  assert.equal(await resolveShortlink("https://go.vansh.nyc/x", { fetchImpl: async () => new Response("ok") }), null);
  assert.equal(
    await resolveShortlink("https://go.vansh.nyc/x", { fetchImpl: async () => new Response(null, { status: 302 }) }),
    null
  );
  assert.equal(
    await resolveShortlink("https://go.vansh.nyc/x", {
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
    null
  );
});

test("resolveShortlinks asks about each link once, a bounded number at a time", async () => {
  let inFlight = 0;
  let peak = 0;
  const routes: Record<string, string> = {};
  for (let i = 0; i < 20; i++) routes[`https://go.vansh.nyc/${i}`] = `https://jobs.lever.co/acme/${i}`;
  const base = shortener(routes);
  const counted: FetchLike = async (url, init) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 2));
    inFlight--;
    return base(url, init);
  };

  const links = [...Object.keys(routes), "https://go.vansh.nyc/0", "https://go.vansh.nyc/dead"];
  const result = await resolveShortlinks(links, { concurrency: 4, fetchImpl: counted });
  assert.equal(result.resolved.size, 20);
  assert.deepEqual(result.failed, ["https://go.vansh.nyc/dead"]);
  assert.equal(result.skipped.length, 0);
  assert.ok(peak <= 4, `peak concurrency was ${peak}`);
});

test("resolveShortlinks starts nothing once its deadline has passed", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const result = await resolveShortlinks(["https://go.vansh.nyc/1TX", "https://go.vansh.nyc/1Rm"], {
    concurrency: 2,
    deadline: Date.now() - 1,
    fetchImpl: shortener({}, calls),
  });
  assert.equal(calls.length, 0);
  assert.equal(result.skipped.length, 2);
});

const feedPosting = (code: string, company = "Shure") => ({
  company,
  external_id: `https://go.vansh.nyc/${code}`,
  url: `https://go.vansh.nyc/${code}`,
});

test("a stored row's destination answers for its link, so a sync asks only about new links", () => {
  const { known, toResolve } = planShortlinkResolution(
    [feedPosting("1TX"), feedPosting("1Rm"), feedPosting("new")],
    [
      { company: "Shure", external_id: "https://go.vansh.nyc/1TX", url: SHURE_AI },
      // Filed under another company spelling: the link still lands in the same place.
      { company: "Shure Incorporated", external_id: "https://go.vansh.nyc/1Rm", url: SHURE_DATA },
    ],
    false
  );
  assert.equal(known.get("https://go.vansh.nyc/1TX"), SHURE_AI);
  assert.equal(known.get("https://go.vansh.nyc/1Rm"), SHURE_DATA);
  assert.deepEqual(toResolve, ["https://go.vansh.nyc/new"]);
});

test("the full sync resolves a stored row still holding its shortlink; the insert-only poll does not", () => {
  const postings = [feedPosting("1TX"), feedPosting("new")];
  const stored = [{ company: "Shure", external_id: "https://go.vansh.nyc/1TX", url: "https://go.vansh.nyc/1TX" }];
  assert.deepEqual(planShortlinkResolution(postings, stored, false).toResolve, [
    "https://go.vansh.nyc/1TX",
    "https://go.vansh.nyc/new",
  ]);
  assert.deepEqual(planShortlinkResolution(postings, stored, true).toResolve, ["https://go.vansh.nyc/new"]);
  // The poll's write conflicts on company too, so the same link under a new company is a new row.
  assert.deepEqual(planShortlinkResolution([feedPosting("1TX", "Shure Inc")], stored, true).toResolve, [
    "https://go.vansh.nyc/1TX",
  ]);
});

test("applyResolvedUrls rewrites url and never external_id", () => {
  const direct = { company: "Acme", external_id: "https://jobs.lever.co/acme/1", url: "https://jobs.lever.co/acme/1" };
  const [stored, fresh, failed, untouched] = applyResolvedUrls(
    [feedPosting("1TX"), feedPosting("1Rm"), feedPosting("dead"), direct],
    new Map([["https://go.vansh.nyc/1TX", SHURE_AI]]),
    new Map([["https://go.vansh.nyc/1Rm", SHURE_DATA]])
  );
  assert.deepEqual(stored, { company: "Shure", external_id: "https://go.vansh.nyc/1TX", url: SHURE_AI });
  assert.deepEqual(fresh, { company: "Shure", external_id: "https://go.vansh.nyc/1Rm", url: SHURE_DATA });
  // Unresolved keeps the shortlink: a posting whose link could not be followed is still a posting.
  assert.equal(failed.url, "https://go.vansh.nyc/dead");
  assert.equal(untouched, direct);
});
