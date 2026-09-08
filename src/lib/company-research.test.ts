import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildResearchIndex,
  buildResearchSections,
  getCompanyResearch,
  getInterviewFitFromIndex,
  type CompanyTiersConfig,
} from "./company-research.ts";

/** Mirrors the real company-tiers.json: a tier note stating the standing bar, groups carrying a
 * shared batch note, and a mix of bare-string entries (the original schema) and object entries
 * with a company-specific writeup. */
const CONFIG: CompanyTiersConfig = {
  tiers: {
    ready_now: {
      note: "Passable with the front half of NeetCode 150.",
      groups: [
        {
          note: "Added by the hourly research pass (Sep 2 2026).",
          researchedAt: "2026-09-02",
          companies: [
            {
              name: "Genentech",
              why: "Recruiter screen, hiring-manager call, a light coding exam in Python or R, then a panel.",
              evidence: { difficulty: 2.7, positivePct: 78, medianDays: 10 },
              sources: ["Glassdoor"],
            },
            "Wex",
          ],
        },
      ],
    },
    target: {
      note: "Needs the back half of NeetCode 150.",
      groups: [{ companies: ["Amazon"] }],
    },
    reach: {
      note: "Exceeds full NeetCode 150 prep.",
      groups: [{ note: "Quant archetype.", companies: ["Citadel"] }],
    },
  },
};

const INDEX = buildResearchIndex(CONFIG);

test("an object entry carries its company-specific writeup and evidence", () => {
  const research = getCompanyResearch("Genentech", INDEX);
  assert.equal(research?.tier, "ready_now");
  assert.match(research?.why ?? "", /light coding exam/);
  assert.equal(research?.evidence?.difficulty, 2.7);
  assert.deepEqual(research?.sources, ["Glassdoor"]);
  assert.equal(research?.thin, false);
});

// The bare-string form is the original schema and most of the list is still written that way, so
// it has to keep resolving — just without a company-specific writeup.
test("a bare-string entry still resolves, flagged thin", () => {
  const research = getCompanyResearch("Wex", INDEX);
  assert.equal(research?.tier, "ready_now");
  assert.equal(research?.why, null);
  assert.equal(research?.thin, true);
  assert.equal(research?.groupNote, "Added by the hourly research pass (Sep 2 2026).");
});

// The three-level fallback: with no company writeup and no group note, the tier's own note is
// the only honest thing left to show.
test("a company in a group with no note falls back to the tier note", () => {
  const research = getCompanyResearch("Amazon", INDEX);
  assert.equal(research?.groupNote, null);
  assert.equal(research?.tierNote, "Needs the back half of NeetCode 150.");
  assert.equal(research?.thin, true);
});

test("the batch research date rides along with the company", () => {
  assert.equal(getCompanyResearch("Genentech", INDEX)?.researchedAt, "2026-09-02");
  assert.equal(getCompanyResearch("Citadel", INDEX)?.researchedAt, null);
});

// Lookups go through normalizeCompanyName, so the spelling a posting arrives with doesn't have to
// match the spelling in the tiers file.
test("lookup normalizes the company name", () => {
  assert.equal(getCompanyResearch("GENENTECH, Inc.", INDEX)?.company, "Genentech");
});

test("an unresearched company has no research and reads as unrated", () => {
  assert.equal(getCompanyResearch("Some Unrated Startup", INDEX), null);
  assert.equal(getInterviewFitFromIndex("Some Unrated Startup", INDEX), "unrated");
});

test("getInterviewFitFromIndex agrees with the tier on the research", () => {
  assert.equal(getInterviewFitFromIndex("Citadel", INDEX), "reach");
  assert.equal(getInterviewFitFromIndex("Amazon", INDEX), "target");
});

// A company listed twice must not be demoted by the later listing.
test("the best tier wins when a company appears in two tiers", () => {
  const index = buildResearchIndex({
    tiers: {
      ready_now: { groups: [{ companies: ["Acme"] }] },
      target: { groups: [{ companies: ["Acme"] }] },
      reach: { groups: [] },
    },
  });
  assert.equal(getInterviewFitFromIndex("Acme", index), "ready_now");
});

test("a missing or empty config rates nothing rather than throwing", () => {
  assert.equal(buildResearchIndex(null).size, 0);
  assert.equal(getInterviewFitFromIndex("Genentech", buildResearchIndex(null)), "unrated");
});

test("buildResearchSections lists tiers best-first with their counts", () => {
  const sections = buildResearchSections(CONFIG);
  assert.deepEqual(
    sections.map((s) => [s.tier, s.total]),
    [
      ["ready_now", 2],
      ["target", 1],
      ["reach", 1],
    ]
  );
});

test("buildResearchSections keeps the batch note on the group, not on every company", () => {
  const [readyNow] = buildResearchSections(CONFIG);
  assert.equal(readyNow.groups[0].note, "Added by the hourly research pass (Sep 2 2026).");
  assert.equal(readyNow.tierNote, "Passable with the front half of NeetCode 150.");
  // The listing shape deliberately has no groupNote/tierNote field to duplicate.
  assert.deepEqual(
    readyNow.groups[0].companies.map((c) => c.company),
    ["Genentech", "Wex"]
  );
  assert.equal(readyNow.groups[0].companies[1].thin, true);
});

test("buildResearchSections drops a tier with no companies rather than rendering an empty one", () => {
  const sections = buildResearchSections({
    tiers: {
      ready_now: { groups: [{ companies: ["Acme"] }] },
      target: { groups: [] },
      reach: { groups: [{ companies: [] }] },
    },
  });
  assert.deepEqual(sections.map((s) => s.tier), ["ready_now"]);
});

test("buildResearchSections on a missing config renders nothing", () => {
  assert.deepEqual(buildResearchSections(null), []);
});

// The file is chronological and its oldest batches are the ones with nothing written up, so file
// order would open every tier on a screen of "no write-up yet".
test("buildResearchSections floats batches that have write-ups above ones that don't", () => {
  const [section] = buildResearchSections({
    tiers: {
      ready_now: {
        groups: [
          { note: "Oldest, nothing written up.", companies: ["Acme"] },
          { note: "Has research.", companies: [{ name: "Beta", why: "A single phone screen." }] },
          { note: "Also nothing.", companies: ["Gamma"] },
          { note: "Also has research.", companies: [{ name: "Delta", why: "Two rounds." }] },
        ],
      },
      target: { groups: [] },
      reach: { groups: [] },
    },
  });
  // Written-up batches first, and file order preserved inside each half.
  assert.deepEqual(
    section.groups.map((g) => g.note),
    ["Has research.", "Also has research.", "Oldest, nothing written up.", "Also nothing."]
  );
  assert.equal(section.total, 4);
});
