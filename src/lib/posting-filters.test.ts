import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPostingView, type PostingViewState } from "./posting-filters.ts";
import type { InterviewFit, PostingRowData } from "@/types/database";

const NOW = Date.parse("2026-09-08T12:00:00-04:00");
const DAY = 24 * 60 * 60 * 1000;

/** Real-shaped rows: the companies, titles and tiers below are ones actually in the feed, so a
 * failure reads as a regression in behaviour rather than in a synthetic fixture. */
function row(
  id: string,
  company: string,
  title: string,
  interviewFit: InterviewFit,
  daysAgo: number,
  hidden = false,
  topPick: PostingRowData["topPick"] = null,
  location: string | null = "Remote in USA"
): PostingRowData {
  return {
    id,
    company,
    title,
    url: `https://example.com/${id}`,
    location,
    payRangeText: null,
    postedTs: NOW - daysAgo * DAY,
    approximate: false,
    interviewFit,
    roleFamily: "software",
    hidden,
    topPick,
  };
}

const POSTINGS: PostingRowData[] = [
  row("1", "Vercel", "Software Engineering Intern - Winter '27", "reach", 0),
  row("2", "United Launch Alliance", "Software Engineer Intern", "ready_now", 0),
  row("3", "Datadog", "Software Engineering Intern (Summer)", "target", 0, false, {
    rank: 1,
    why: "Highest comp in the pool, and the 2028 full-time start fits a December 2027 graduation.",
  }),
  row("4", "Merck", "Portfolio Resource Forecasting Intern", "ready_now", 1),
  row("5", "Dropbox", "Software Engineer Intern - Summer 2027", "reach", 3, false, {
    rank: 2,
    why: "Full-stack React work the Express internship already evidences.",
  }),
  row("6", "Tokyo Electron", "Automation Developer/Analyst Intern", "unrated", 9, false, null, "Austin, TX"),
  row("7", "Cox", "Data Scientist Intern", "ready_now", 20, true),
];

const BASE: PostingViewState = {
  tiers: new Set(),
  newOnly: false,
  topPicksOnly: false,
  query: "",
  showHidden: false,
};

const NO_NEW: ReadonlySet<string> = new Set();
/** Vercel's two-hour-old posting and Merck's from yesterday weren't here last visit. */
const NEW_IDS: ReadonlySet<string> = new Set(["1", "4"]);

const view = (state: Partial<PostingViewState>, newIds = NO_NEW) =>
  buildPostingView(POSTINGS, newIds, NOW, { ...BASE, ...state });

test("an empty tier selection means every tier, not none", () => {
  assert.equal(view({}).shownCount, 6);
  assert.equal(view({ tiers: new Set(["ready_now"]) }).shownCount, 2);
});

test("selecting several tiers unions them", () => {
  assert.equal(view({ tiers: new Set(["reach", "target"]) }).shownCount, 3);
});

// The whole point of the chip row: a number that isn't what clicking it shows is worse than no
// number. The old date chips counted an exclusive bucket but filtered a cumulative window.
test("each tier chip's count is exactly what selecting that tier shows", () => {
  const { tierCounts } = view({});
  for (const tier of ["ready_now", "target", "reach", "unrated"] as InterviewFit[]) {
    assert.equal(
      view({ tiers: new Set([tier]) }).shownCount,
      tierCounts[tier],
      `${tier} chip count disagrees with what it shows`
    );
  }
});

test("tier counts sum to the total shown, since tiers partition the set", () => {
  const { tierCounts, shownCount } = view({});
  const sum = Object.values(tierCounts).reduce((a, b) => a + b, 0);
  assert.equal(sum, shownCount);
});

// Faceted: a chip reports its count under the *other* active filters, so the numbers stay true
// while a search is narrowing the list.
test("tier counts respect the search box but not the tier selection itself", () => {
  const { tierCounts } = view({ query: "intern", tiers: new Set(["reach"]) });
  assert.equal(tierCounts.ready_now, 2, "a lit Reach chip must not zero the other chips");

  // Plain substring matching, so "software engineer" also catches "Software Engineering".
  const engineering = view({ query: "software engineer" }).tierCounts;
  assert.equal(engineering.ready_now, 1);
  assert.equal(engineering.target, 1);
  assert.equal(engineering.reach, 2);
  assert.equal(engineering.unrated, 0);
});

test("the New chip counts only postings absent on the last visit", () => {
  assert.equal(view({}, NEW_IDS).newCount, 2);
  assert.equal(view({}, NO_NEW).newCount, 0);
});

test("the New chip's count is what selecting it shows", () => {
  const { newCount } = view({}, NEW_IDS);
  assert.equal(view({ newOnly: true }, NEW_IDS).shownCount, newCount);
});

test("the New chip and the tier chips constrain each other", () => {
  // Of the two new postings, one is Reach (Vercel) and one is Ready now (Merck).
  assert.equal(view({ tiers: new Set(["reach"]) }, NEW_IDS).newCount, 1);
  assert.equal(view({ newOnly: true, tiers: new Set(["reach"]) }, NEW_IDS).shownCount, 1);
  assert.equal(view({ newOnly: true }, NEW_IDS).tierCounts.ready_now, 1);
});

test("search matches company and title, case-insensitively", () => {
  assert.equal(view({ query: "tokyo electron" }).shownCount, 1);
  assert.equal(view({ query: "data scientist" }).shownCount, 0, "hidden rows stay out");
  assert.equal(view({ query: "forecasting" }).shownCount, 1);
});

test("search matches location too", () => {
  assert.equal(view({ query: "austin" }).shownCount, 1);
  assert.equal(view({ query: "remote in usa" }).shownCount, 5, "every other visible row is remote");
});

test("hidden postings are excluded from rows and counts until the toggle is on", () => {
  assert.equal(view({}).shownCount, 6);
  assert.equal(view({}).tierCounts.ready_now, 2);
  assert.equal(view({ showHidden: true }).shownCount, 7);
  assert.equal(view({ showHidden: true }).tierCounts.ready_now, 3);
});

test("the Top picks chip counts and shows only the picked postings", () => {
  assert.equal(view({}).topPickCount, 2);
  assert.equal(view({ topPicksOnly: true }).shownCount, 2);
  assert.deepEqual(
    view({ topPicksOnly: true }).sections.flatMap((s) => s.rows.map((r) => r.company)),
    ["Datadog", "Dropbox"]
  );
});

// Faceted the same way the tier and New chips are: each count leaves out its own filter only.
test("Top picks and the other chips constrain each other", () => {
  // Of the two picks, Datadog is Target and Dropbox is Reach.
  assert.equal(view({ tiers: new Set(["target"]) }).topPickCount, 1);
  assert.equal(view({ topPicksOnly: true }).tierCounts.target, 1);
  assert.equal(view({ topPicksOnly: true }).tierCounts.ready_now, 0);
  assert.equal(view({ topPicksOnly: true, tiers: new Set(["reach"]) }).shownCount, 1);
  // A picked posting that a search excludes drops out of the chip's count too.
  assert.equal(view({ query: "datadog" }).topPickCount, 1);
});

test("sections are cut along the posted-at buckets, newest first", () => {
  const { sections } = view({});
  assert.deepEqual(
    sections.map((s) => [s.label, s.rows.length]),
    [
      ["Posted today", 3],
      ["Yesterday", 1],
      ["Past week", 1],
      ["Past month", 1],
    ]
  );
});

test("grouping preserves the newest-first order rows arrived in", () => {
  const [today] = view({}).sections;
  assert.deepEqual(
    today.rows.map((r) => r.id),
    ["1", "2", "3"]
  );
});

test("a bucket with no rows produces no empty section", () => {
  // Datadog is the only Target posting, so every other bucket empties out.
  const { sections } = view({ tiers: new Set(["target"]) });
  assert.deepEqual(
    sections.map((s) => [s.label, s.rows.length]),
    [["Posted today", 1]]
  );
  assert.deepEqual(view({ query: "nothing matches this" }).sections, []);
});
