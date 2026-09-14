import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildResearchIndex,
  buildResearchSections,
  buildTierIndex,
  buildTierNotes,
  getInterviewFit,
  resolveCompanyResearch,
  resolveTier,
  GENERAL_ROLE_FAMILY,
  type ResearchContext,
  type ResearchRow,
  type TierNoteRow,
  type TierRow,
} from "./company-research.ts";

/** Real rows, in the shape migration 0012 stores. Caterpillar is the case the whole two-layer
 * model exists for: its software interns get a coding assessment and its mechanical interns do
 * not, so one company-keyed record would show one discipline's loop to the other. */
const RESEARCH: ResearchRow[] = [
  {
    company_key: "genentech",
    role_family: "software",
    company: "Genentech",
    summary: "Recruiter screen, hiring-manager call, a light coding exam in Python or R, then a panel.",
    evidence: { difficulty: 2.7, positivePct: 78, medianDays: 10 },
    sources: ["Glassdoor"],
    researched_at: "2026-09-02",
  },
  {
    company_key: "caterpillar",
    role_family: GENERAL_ROLE_FAMILY,
    company: "Caterpillar",
    summary:
      "A resume/GPA screen, a 15-30 minute recruiter screen, then a 30-45 minute STAR interview that candidates report is entirely behavioural.",
    evidence: null,
    sources: [],
    researched_at: "2026-09-08",
  },
  {
    company_key: "oshkosh",
    role_family: "mechanical",
    company: "Oshkosh",
    summary:
      "A phone screen then a hiring-manager panel; the technical questions reported are mechanics of materials and design rather than software.",
    evidence: null,
    sources: null,
    researched_at: null,
  },
];

const OWNER = "11111111-1111-1111-1111-111111111111";

const TIERS: TierRow[] = [
  {
    user_id: null,
    company_key: "genentech",
    role_family: "software",
    company: "Genentech",
    tier: "ready_now",
    rationale: "Added by the hourly research pass (Sep 2 2026).",
    assessed_at: "2026-09-02",
  },
  {
    user_id: null,
    company_key: "caterpillar",
    role_family: "software",
    company: "Caterpillar",
    tier: "ready_now",
    rationale: "Added by the hourly research pass (Sep 8 2026).",
    assessed_at: "2026-09-08",
  },
  {
    user_id: null,
    company_key: "wex",
    role_family: "software",
    company: "Wex",
    tier: "target",
    rationale: "Added by the autonomous hourly research pass (Aug 27 2026).",
    assessed_at: "2026-08-27",
  },
];

const TIER_NOTES: TierNoteRow[] = [
  { user_id: null, tier: "ready_now", note: "Passable with the front half of NeetCode 150." },
  { user_id: null, tier: "target", note: "Passable once the back half of NeetCode 150 is done." },
];

function context(familyIds: string[], viewerId: string | null = null, tiers = TIERS): ResearchContext {
  return {
    research: buildResearchIndex(RESEARCH),
    tiers: buildTierIndex(tiers, viewerId),
    tierNotes: buildTierNotes(TIER_NOTES, viewerId),
    familyIds,
    familyLabels: new Map([
      ["software", "Software, AI/ML & Data"],
      ["mechanical", "Mechanical & Manufacturing Engineering"],
    ]),
  };
}

test("research is keyed by company and role family", () => {
  const index = buildResearchIndex(RESEARCH);
  assert.equal(index.get("genentech")?.get("software")?.company, "Genentech");
  assert.equal(index.get("genentech")?.get("mechanical"), undefined);
  assert.equal(index.get("caterpillar")?.get(GENERAL_ROLE_FAMILY)?.researchedAt, "2026-09-08");
});

test("a missing sources array reads as no sources rather than undefined", () => {
  const index = buildResearchIndex(RESEARCH);
  assert.deepEqual(index.get("oshkosh")?.get("mechanical")?.sources, []);
});

test("a reader sees their own field's write-up", () => {
  const research = resolveCompanyResearch("Genentech", context(["software"]));
  assert.equal(research?.role?.summary.startsWith("Recruiter screen"), true);
  assert.equal(research?.roleFamilyLabel, "Software, AI/ML & Data");
  assert.equal(research?.general, null);
  assert.equal(research?.thin, false);
});

test("a reader in another field is not shown that write-up as if it were theirs", () => {
  // Genentech carries a software write-up and a software tier and nothing else, so for a
  // mechanical reader there is nothing to report: no record for their field, no company-level
  // fallback, and a readiness judgement that was made about somebody else's loop. Resolving to
  // null renders "not researched yet", which is the honest answer — the alternative, showing the
  // software loop under the company's name, is exactly what keying by role family exists to stop.
  assert.equal(resolveCompanyResearch("Genentech", context(["mechanical"])), null);
  assert.equal(getInterviewFit("Genentech", context(["mechanical"])), "unrated");
});

test("the company-level record is the fallback for every field", () => {
  for (const familyId of ["software", "mechanical", "supply-chain"]) {
    const research = resolveCompanyResearch("Caterpillar", context([familyId]));
    assert.equal(research?.role, null, familyId);
    assert.equal(research?.general?.roleFamily, GENERAL_ROLE_FAMILY, familyId);
  }
});

test("a normalized company name matches the record", () => {
  assert.equal(resolveCompanyResearch("Caterpillar Inc.", context(["software"]))?.company, "Caterpillar");
});

test("nothing known about a company resolves to null, not a guessed tier", () => {
  assert.equal(resolveCompanyResearch("Anthropic", context(["software"])), null);
  assert.equal(getInterviewFit("Anthropic", context(["software"])), "unrated");
});

test("the tier resolves for the reader's field and not for another", () => {
  assert.equal(getInterviewFit("Genentech", context(["software"])), "ready_now");
  assert.equal(getInterviewFit("Genentech", context(["mechanical"])), "unrated");
});

test("a multi-field reader gets the first of their families that is rated", () => {
  assert.equal(getInterviewFit("Genentech", context(["mechanical", "software"])), "ready_now");
});

test("a reader's own judgement beats the shared baseline", () => {
  const own: TierRow = {
    user_id: OWNER,
    company_key: "genentech",
    role_family: "software",
    company: "Genentech",
    tier: "reach",
    rationale: "I have not touched Python in a year.",
    assessed_at: "2026-09-13",
  };
  const ctx = context(["software"], OWNER, [...TIERS, own]);
  assert.equal(getInterviewFit("Genentech", ctx), "reach");
  assert.equal(resolveTier("Genentech", ctx)?.baseline, false);
  // Companies they have not re-judged still come from the baseline.
  assert.equal(getInterviewFit("Wex", ctx), "target");
  assert.equal(resolveTier("Wex", ctx)?.baseline, true);
});

test("in single-user mode the baseline rows are simply that person's rows", () => {
  const ctx = context(["software"], null);
  assert.equal(getInterviewFit("Genentech", ctx), "ready_now");
  assert.equal(resolveTier("Genentech", ctx)?.baseline, true);
});

test("a tier note the reader wrote beats the shared one", () => {
  const notes = buildTierNotes(
    [...TIER_NOTES, { user_id: OWNER, tier: "ready_now", note: "Anything without a take-home." }],
    OWNER
  );
  assert.equal(notes.get("ready_now"), "Anything without a take-home.");
  assert.equal(notes.get("target"), "Passable once the back half of NeetCode 150 is done.");
});

test("a company rated in a batch with nothing written up says so", () => {
  const research = resolveCompanyResearch("Wex", context(["software"]));
  assert.equal(research?.thin, true);
  assert.equal(research?.tier, "target");
  assert.equal(research?.tierRationale, "Added by the autonomous hourly research pass (Aug 27 2026).");
  assert.equal(research?.tierNote, "Passable once the back half of NeetCode 150 is done.");
});

test("sections group a tier by the batch each judgement was recorded in", () => {
  const sections = buildResearchSections(context(["software"]));
  const readyNow = sections.find((section) => section.tier === "ready_now");

  assert.equal(readyNow?.total, 2);
  assert.equal(readyNow?.tierNote, "Passable with the front half of NeetCode 150.");
  // Two batches, both carrying write-ups, newest first.
  assert.deepEqual(
    readyNow?.groups.map((group) => group.researchedAt),
    ["2026-09-08", "2026-09-02"]
  );
});

test("batches with write-ups sort above batches without", () => {
  const sections = buildResearchSections(context(["software"]));
  const target = sections.find((section) => section.tier === "target");
  // Wex is the only target company and has no write-up, so its batch is the whole section.
  assert.equal(target?.groups.length, 1);
  assert.equal(target?.groups[0].companies[0].thin, true);
});

test("companies researched but unrated for this reader still appear", () => {
  const sections = buildResearchSections(context(["mechanical"]));
  const unrated = sections.find((section) => section.tier === "unrated");

  // Every research row: nothing is rated for mechanical, so all three land here.
  assert.deepEqual(
    unrated?.groups[0].companies.map((listing) => listing.company).sort(),
    ["Caterpillar", "Genentech", "Oshkosh"]
  );
  // And Oshkosh's mechanical write-up is what a mechanical reader is shown.
  const oshkosh = unrated?.groups[0].companies.find((listing) => listing.company === "Oshkosh");
  assert.equal(oshkosh?.role?.roleFamily, "mechanical");
  assert.equal(oshkosh?.roleFamilyLabel, "Mechanical & Manufacturing Engineering");
});

test("a rated company is never also listed as unrated", () => {
  const sections = buildResearchSections(context(["software"]));
  const unrated = sections.find((section) => section.tier === "unrated");
  assert.equal(
    unrated?.groups[0].companies.some((listing) => listing.company === "Genentech"),
    false
  );
  // Oshkosh has research but no software tier, so it belongs there.
  assert.deepEqual(
    unrated?.groups[0].companies.map((listing) => listing.company),
    ["Oshkosh"]
  );
});

test("an empty record yields no sections rather than an error", () => {
  const empty: ResearchContext = {
    research: buildResearchIndex([]),
    tiers: buildTierIndex([], null),
    tierNotes: buildTierNotes([], null),
    familyIds: ["software"],
    familyLabels: new Map(),
  };
  assert.deepEqual(buildResearchSections(empty), []);
  assert.equal(resolveCompanyResearch("Genentech", empty), null);
});
