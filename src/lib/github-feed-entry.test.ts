import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseSpeedyApplyMarkdown,
  parseZshahFeed,
  passesCategorizedFilters,
  passesKeywordFilters,
  passesParsedFilters,
  type SimplifyEntry,
  type VanshEntry,
} from "./github-feed-entry.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Every fixture below is a real entry, copied out of the two listing files `sources.json` points
// at: SimplifyJobs/Summer2027-Internships and vanshb03/Summer2027-Internships. The Simplify file
// carried 3,738 active entries across five categories at the time these were taken — AI/ML/Data
// 1,414, Software 1,217, Hardware 638, Quant 222 and Product 208 — and the Hardware and Quant
// halves are what the old six-category allowlist was throwing away.

/** Fixed so the term fixtures assert a decision rather than re-deriving today's season. Winter
 * 2026, which is before the `Summer 2026` several of the real fixtures below are open for — so
 * the category assertions are testing the category rule rather than the calendar. */
const NOW = new Date("2026-02-01T12:00:00.000Z");

const EXCLUDE = ["phd", "senior", "staff", "principal", "mba"];
const TERM_GROUP = ["intern", "internship", "co-op", "coop"];

const HARDWARE: SimplifyEntry = {
  id: "b6a3ef51-360d-4fca-b9ce-d3956052fbb0",
  company_name: "Etched.ai",
  title: "Firmware Intern - Firmware",
  category: "Hardware",
  terms: ["Summer 2026"],
  active: true,
  url: "https://jobs.ashbyhq.com/Etched/699f3ab2-07e4-466c-9d76-3d4a3abb4ebc/application",
  locations: ["San Jose, CA"],
  date_posted: 1770430143,
};

const SOFTWARE: SimplifyEntry = {
  id: "025cdbd3-053c-4ae7-a9b6-7b812684f7ce",
  company_name: "GE Appliances",
  title: "Software Engineering Co-op Spring 2027",
  category: "Software",
  terms: ["Spring 2027"],
  active: true,
  url: "https://haier.wd3.myworkdayjobs.com/ge_appliances/job/USA-Louisville-KY/Software-Engineering-Co-op-Spring-2027_REQ-24832",
  locations: ["Louisville, KY"],
  date_posted: 1769182182,
};

/** Its title never says "intern", which is why the categorized path deliberately applies no
 * term-keyword filter of its own. `terms: ["N/A"]` is the feed's "unknown", not a rejection. */
const QUANT_NO_TERM: SimplifyEntry = {
  id: "2feb0baf-d212-4827-9c88-22d0b99dd528",
  company_name: "Point72",
  title: "Fund Flow Quantitative Researcher",
  category: "Quant",
  terms: ["N/A"],
  active: true,
  url: "https://boards.greenhouse.io/point72/jobs/8389431002",
  locations: ["Stamford, CT", "NYC"],
  date_posted: 1769209922,
};

/** Filed under Quant by the upstream repo, and plainly not a quant role. Real evidence that the
 * category field is a weaker signal than the title the display layer reads. */
const MISCATEGORIZED: SimplifyEntry = {
  id: "921c0431-a012-464f-988d-479e03995d57",
  company_name: "Fanatics",
  title: "Collectibles Intern - Product - Physical Trading Cards",
  category: "Quant",
  terms: ["Summer 2026"],
  active: true,
  url: "https://fa-exki-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/26720",
  locations: ["NYC"],
  date_posted: 1770937959,
};

test("an empty category allowlist admits every category", () => {
  for (const entry of [HARDWARE, SOFTWARE, QUANT_NO_TERM, MISCATEGORIZED]) {
    assert.equal(passesCategorizedFilters(entry, [], EXCLUDE, NOW), true, entry.title);
  }
});

test("a non-empty category allowlist still screens on the category", () => {
  const softwareOnly = ["Software", "AI/ML/Data", "Product"];
  assert.equal(passesCategorizedFilters(SOFTWARE, softwareOnly, EXCLUDE, NOW), true);
  // The two the old allowlist dropped, and the reason mechanical and finance candidates saw
  // almost nothing from this feed.
  assert.equal(passesCategorizedFilters(HARDWARE, softwareOnly, EXCLUDE, NOW), false);
  assert.equal(passesCategorizedFilters(QUANT_NO_TERM, softwareOnly, EXCLUDE, NOW), false);
});

test("an inactive entry is dropped whatever the category allowlist says", () => {
  assert.equal(passesCategorizedFilters({ ...HARDWARE, active: false }, [], EXCLUDE, NOW), false);
});

test("excludeAny still screens a widened feed", () => {
  const phd: SimplifyEntry = { ...HARDWARE, title: "PhD Hardware Research Intern" };
  assert.equal(passesCategorizedFilters(phd, [], EXCLUDE, NOW), false);
});

test("terms decide the season, and N/A is not a rejection", () => {
  assert.equal(passesCategorizedFilters(QUANT_NO_TERM, [], EXCLUDE, NOW), true);
  assert.equal(passesCategorizedFilters({ ...HARDWARE, terms: [] }, [], EXCLUDE, NOW), true);
  // Summer 2025 has passed by the fixed NOW; Summer 2026 and Spring 2027 have not.
  assert.equal(passesCategorizedFilters({ ...HARDWARE, terms: ["Summer 2025"] }, [], EXCLUDE, NOW), false);
  assert.equal(passesCategorizedFilters({ ...HARDWARE, terms: ["Spring 2027"] }, [], EXCLUDE, NOW), true);
  // One future term among several is enough.
  assert.equal(
    passesCategorizedFilters({ ...HARDWARE, terms: ["Summer 2025", "Summer 2027"] }, [], EXCLUDE, NOW),
    true
  );
});

const MECHANICAL: VanshEntry = {
  id: "9256bd41-01d4-484f-94a3-eda4709d9de6",
  company_name: "Tesla",
  title: "Automation Development & Tooling Engineer Intern",
  season: "Winter",
  active: true,
  url: "https://www.tesla.com/careers/search/job/244845",
  locations: ["Brooklyn Park, MN", "Elgin, IL", "Grand Rapids, MI"],
  date_posted: 1754199929,
};

const CHASSIS: VanshEntry = {
  id: "020292c9-4a70-4388-a707-6084cce20cb6",
  company_name: "Tesla",
  title: "Chassis Validation Engineer Intern, Vehicle Firmware",
  season: "Winter",
  active: true,
  url: "https://www.tesla.com/careers/search/job/247990",
  locations: ["Palo Alto, CA"],
  date_posted: 1754666209,
};

const SWE: VanshEntry = {
  id: "0df51a0e-d9fa-466a-a91f-330f30e81f1d",
  company_name: "Datadog",
  title: "Software Engineering Intern",
  season: "Winter",
  active: true,
  url: "https://careers.datadoghq.com/detail/6954161/",
  locations: ["Boston, MA", "New York, NY"],
  date_posted: 1755550213,
};

const EXCLUDE_KW = ["senior", "staff", "principal", "lead", "phd", "mba"];
const OLD_ROLE_GROUP = [
  "software engineer",
  "software engineering",
  "swe",
  "machine learning",
  "data scientist",
  "product manager",
];

test("a term-only requirement keeps the non-software titles the role group dropped", () => {
  for (const entry of [MECHANICAL, CHASSIS, SWE]) {
    assert.equal(passesKeywordFilters(entry, [TERM_GROUP], EXCLUDE_KW), true, entry.title);
  }
});

test("the old role group admitted only the software titles", () => {
  assert.equal(passesKeywordFilters(SWE, [TERM_GROUP, OLD_ROLE_GROUP], EXCLUDE_KW), true);
  assert.equal(passesKeywordFilters(MECHANICAL, [TERM_GROUP, OLD_ROLE_GROUP], EXCLUDE_KW), false);
  assert.equal(passesKeywordFilters(CHASSIS, [TERM_GROUP, OLD_ROLE_GROUP], EXCLUDE_KW), false);
});

test("the term group is still required, so a non-internship title is dropped", () => {
  const fullTime: VanshEntry = { ...SWE, title: "Software Engineer, Backend" };
  assert.equal(passesKeywordFilters(fullTime, [TERM_GROUP], EXCLUDE_KW), false);
});

test("an inactive keyword entry is dropped", () => {
  assert.equal(passesKeywordFilters({ ...MECHANICAL, active: false }, [TERM_GROUP], EXCLUDE_KW), false);
});

// Real rows from speedyapply/2027-SWE-College-Jobs README.md, 2026-12-02. The FAANG+ table has a
// salary column and the "Other" table does not, which is why the parser reads from the row's end.
const SPEEDY_MARKDOWN = [
  "### FAANG+",
  "| Company | Position | Location | Salary | Posting | Age |",
  "|---|---|---|---|---|---|",
  '| <a href="https://www.nvidia.com"><strong>NVIDIA</strong></a> | Compiler Software Engineering Intern - Summer 2027 | Redmond, WA | $62/hr | <a href="https://nvidia.wd5.myworkdayjobs.com/en-US/nvidiaexternalcareersite/job/US-WA-Redmond/Compiler-Software-Engineering-Intern---Summer-2027_JR2028607"><img src="https://i.imgur.com/JpkfjIq.png" alt="Apply" width="70"/></a> | 7d |',
  "### Other",
  "| Company | Position | Location | Posting | Age |",
  "|---|---|---|---|---|",
  '| <a href="https://www.t-mobile.com"><strong>T-Mobile</strong></a> | Summer 2027 Site Reliability Engineering - Supply Chain Technology Internship | Overland Park, KS | <a href="https://tmobile.wd1.myworkdayjobs.com/External/job/Overland-Park-Kansas/x_REQ1"><img src="https://i.imgur.com/JpkfjIq.png" alt="Apply" width="70"/></a> | 1d |',
].join("\n");

test("speedyapply rows parse with or without the salary column", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const entries = parseSpeedyApplyMarkdown(SPEEDY_MARKDOWN, now);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].company_name, "NVIDIA");
  assert.equal(entries[0].title, "Compiler Software Engineering Intern - Summer 2027");
  assert.equal(entries[0].locations?.[0], "Redmond, WA");
  assert.match(entries[0].url, /JR2028607$/);
  assert.equal(entries[0].date_posted, Math.floor(Date.parse("2026-11-25T12:00:00Z") / 1000));
  assert.equal(entries[1].company_name, "T-Mobile");
  assert.match(entries[1].url, /REQ1$/);
  assert.equal(entries[1].date_posted, Math.floor(Date.parse("2026-12-01T12:00:00Z") / 1000));
});

test("zshah101 entries keep open postings and carry their dates", () => {
  const entries = parseZshahFeed({
    "a:1": {
      company: "Benchling",
      title: "Software Engineer, Intern (Summer 2027)",
      url: "https://benchling.com/careers/1",
      location: "San Francisco, CA",
      posted_at: "2026-11-24T00:00:00Z",
      is_open: true,
    },
    "a:2": { company: "Amazon", title: "SDE Intern", url: "https://amazon.jobs/2", is_open: false },
  });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].active, true);
  assert.equal(entries[0].date_posted, Date.parse("2026-11-24T00:00:00Z") / 1000);
  assert.equal(entries[1].active, false);
  assert.equal(passesParsedFilters(entries[0], [], EXCLUDE_KW), true);
  assert.equal(passesParsedFilters(entries[1], [], EXCLUDE_KW), false);
});
