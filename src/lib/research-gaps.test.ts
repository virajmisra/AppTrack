import { test } from "node:test";
import assert from "node:assert/strict";
import { buildResearchGaps, type GapFeedPosting } from "./research-gaps.ts";
import { buildResearchIndex, type ResearchIndex, type ResearchRow } from "./company-research.ts";
import { normalizeCompanyName } from "./company-name.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// The fixtures are pinned to what `loadVisiblePostings` actually hands over: feed rows carrying a
// company, a title and an id, plus the posting -> role family map it derives alongside them. The
// employers and titles are real ones from the corpus, including the two spellings Caterpillar
// arrives under from different boards, because `normalizeCompanyName` collapses those and the
// display spelling has to come from somewhere.

const FAMILY_LABELS = new Map([
  ["software", "Software, AI/ML & Data"],
  ["mechanical", "Mechanical & Manufacturing Engineering"],
  ["supply-chain", "Supply Chain & Operations"],
  ["business", "Business, Finance & Consulting"],
]);

/** Builds the index the real code reads, so the tests exercise `buildResearchIndex`'s shape rather
 * than a hand-built Map that could drift from it. */
function researchIndex(rows: readonly (readonly [string, string, string])[]): ResearchIndex {
  const researchRows: ResearchRow[] = rows.map(([company, roleFamily, summary]) => ({
    company_key: normalizeCompanyName(company),
    role_family: roleFamily,
    company,
    summary,
    evidence: null,
    sources: null,
    researched_at: "2026-02-14",
  }));
  return buildResearchIndex(researchRows);
}

const FEED: GapFeedPosting[] = [
  { id: "p1", company: "Caterpillar", title: "Manufacturing Engineering Intern" },
  { id: "p2", company: "Caterpillar Inc.", title: "Supply Chain Intern - Summer 2026" },
  { id: "p3", company: "Stryker", title: "Quality Engineering Intern" },
  { id: "p4", company: "Palantir Technologies", title: "Software Engineer Intern" },
];

const FAMILIES = new Map<string, string[]>([
  ["p1", ["mechanical"]],
  ["p2", ["supply-chain"]],
  ["p3", ["mechanical"]],
  ["p4", ["software"]],
]);

test("every company the feed asks about and nobody has written up is a gap", () => {
  const gaps = buildResearchGaps(FEED, FAMILIES, new Map(), FAMILY_LABELS);

  assert.deepEqual(
    gaps.map((gap) => `${gap.companyKey}/${gap.roleFamily}`),
    ["caterpillar/mechanical", "caterpillar/supply-chain", "palantir technologies/software", "stryker/mechanical"]
  );
  // The key is the one `company_research` stores a row under, so the answer can be written back
  // without re-deriving it.
  assert.equal(gaps[0].companyKey, normalizeCompanyName("Caterpillar Inc."));
  assert.equal(gaps[0].roleFamilyLabel, "Mechanical & Manufacturing Engineering");
  assert.equal(gaps[0].postingCount, 1);
});

test("a role-family record closes that family's gap and no other", () => {
  const research = researchIndex([
    ["Caterpillar", "mechanical", "Two rounds: a recruiter screen, then a panel on GD&T and a manufacturing process walkthrough."],
  ]);

  const gaps = buildResearchGaps(FEED, FAMILIES, research, FAMILY_LABELS);

  assert.deepEqual(
    gaps.map((gap) => `${gap.companyKey}/${gap.roleFamily}`),
    ["caterpillar/supply-chain", "palantir technologies/software", "stryker/mechanical"]
  );
});

test("a company carrying only the general record is still a gap for the role", () => {
  // The company level is the assessment vendor, the applicant tracking system and the timeline —
  // procurement and HR decisions. It says nothing about what the mechanical loop tests, so letting
  // it satisfy the role would hide exactly the loop this list exists to fill in.
  const research = researchIndex([
    ["Caterpillar", "general", "Workday applications, a HireVue one-way video for most reqs, and about five weeks end to end."],
  ]);

  const gaps = buildResearchGaps(FEED, FAMILIES, research, FAMILY_LABELS);

  assert.deepEqual(
    gaps.map((gap) => `${gap.companyKey}/${gap.roleFamily}`),
    ["caterpillar/mechanical", "caterpillar/supply-chain", "palantir technologies/software", "stryker/mechanical"]
  );
});

test("general is never a gap of its own, even when a posting names it", () => {
  // `general` is reserved for the company level and is not a discipline, so nobody is ever asked
  // to research "the general loop" at a company.
  const feed: GapFeedPosting[] = [{ id: "p1", company: "Stryker", title: "Quality Engineering Intern" }];
  const families = new Map<string, string[]>([["p1", ["general", "mechanical"]]]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].roleFamily, "mechanical");
});

test("a posting nobody could file under a discipline contributes nothing", () => {
  // Empty and missing are the same statement: the row matched no family the reader carries. Asking
  // for research into an unspecified discipline produces a record filed under a guess.
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Stryker", title: "Intern" },
    { id: "p2", company: "Cummins", title: "Summer Intern Program" },
  ];
  const families = new Map<string, string[]>([["p1", []]]);

  assert.deepEqual(buildResearchGaps(feed, families, new Map(), FAMILY_LABELS), []);
});

test("one posting matching two families contributes to two gaps", () => {
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Tesla", title: "Manufacturing Operations Intern" },
  ];
  const families = new Map<string, string[]>([["p1", ["mechanical", "supply-chain"]]]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.deepEqual(
    gaps.map((gap) => gap.roleFamily),
    ["mechanical", "supply-chain"]
  );
  assert.equal(gaps[0].postingCount, 1);
  assert.equal(gaps[1].postingCount, 1);
});

test("a family the taxonomy no longer carries still reports a gap, with no label", () => {
  const feed: GapFeedPosting[] = [{ id: "p1", company: "Northrop Grumman", title: "Systems Engineering Intern" }];
  const families = new Map<string, string[]>([["p1", ["aerospace"]]]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.equal(gaps[0].roleFamily, "aerospace");
  assert.equal(gaps[0].roleFamilyLabel, null);
});

test("the display spelling is the most common one among the postings", () => {
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Caterpillar Inc.", title: "Manufacturing Engineering Intern" },
    { id: "p2", company: "Caterpillar", title: "Product Design Engineering Intern" },
    { id: "p3", company: "Caterpillar", title: "Casting Engineering Intern" },
  ];
  const families = new Map<string, string[]>([
    ["p1", ["mechanical"]],
    ["p2", ["mechanical"]],
    ["p3", ["mechanical"]],
  ]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].company, "Caterpillar");
  assert.equal(gaps[0].postingCount, 3);
});

test("the first spelling seen wins a tie", () => {
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Caterpillar Inc.", title: "Manufacturing Engineering Intern" },
    { id: "p2", company: "Caterpillar", title: "Product Design Engineering Intern" },
  ];
  const families = new Map<string, string[]>([
    ["p1", ["mechanical"]],
    ["p2", ["mechanical"]],
  ]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.equal(gaps[0].company, "Caterpillar Inc.");
});

test("a gap carries up to two distinct titles, in feed order", () => {
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Stryker", title: "Quality Engineering Intern" },
    { id: "p2", company: "Stryker", title: "Quality Engineering Intern" },
    { id: "p3", company: "Stryker", title: "R&D Engineering Intern" },
    { id: "p4", company: "Stryker", title: "Manufacturing Engineering Intern" },
  ];
  const families = new Map<string, string[]>([
    ["p1", ["mechanical"]],
    ["p2", ["mechanical"]],
    ["p3", ["mechanical"]],
    ["p4", ["mechanical"]],
  ]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.equal(gaps[0].postingCount, 4);
  assert.deepEqual(gaps[0].exampleTitles, ["Quality Engineering Intern", "R&D Engineering Intern"]);
});

test("the sort is count first, then company, then family — a total order", () => {
  // Two renders of the same data must not reshuffle, which is the same reason every paged query in
  // this repo adds its primary key as the last `.order()`.
  const feed: GapFeedPosting[] = [
    { id: "p1", company: "Stryker", title: "Quality Engineering Intern" },
    { id: "p2", company: "Stryker", title: "Supply Chain Intern" },
    { id: "p3", company: "Boeing", title: "Manufacturing Engineering Intern" },
    { id: "p4", company: "Caterpillar", title: "Product Design Engineering Intern" },
    { id: "p5", company: "Caterpillar", title: "Casting Engineering Intern" },
  ];
  const families = new Map<string, string[]>([
    ["p1", ["mechanical"]],
    ["p2", ["supply-chain"]],
    ["p3", ["mechanical"]],
    ["p4", ["mechanical"]],
    ["p5", ["mechanical"]],
  ]);

  const gaps = buildResearchGaps(feed, families, new Map(), FAMILY_LABELS);

  assert.deepEqual(
    gaps.map((gap) => `${gap.company}/${gap.roleFamily}/${gap.postingCount}`),
    [
      "Caterpillar/mechanical/2",
      "Boeing/mechanical/1",
      "Stryker/mechanical/1",
      "Stryker/supply-chain/1",
    ]
  );

  // Same data, different input order: the output must be identical.
  const shuffled = [feed[4], feed[2], feed[1], feed[3], feed[0]];
  assert.deepEqual(
    buildResearchGaps(shuffled, families, new Map(), FAMILY_LABELS).map((gap) => `${gap.company}/${gap.roleFamily}`),
    gaps.map((gap) => `${gap.company}/${gap.roleFamily}`)
  );
});

test("an empty feed yields no gaps", () => {
  assert.deepEqual(buildResearchGaps([], new Map(), new Map(), FAMILY_LABELS), []);
});
