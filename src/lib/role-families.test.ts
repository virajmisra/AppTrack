import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  matchesAnyRoleFamily,
  matchesRoleFamily,
  matchingRoleFamilyIds,
  parseRoleFamilies,
  resolveRoleFamilyIds,
  selectRoleFamilies,
  type RoleFamily,
} from "./role-families.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// Every title fixture below is a real `postings.title` from the live corpus, most of them from the
// Workday boards that made this taxonomy necessary in the first place.

const families = parseRoleFamilies(JSON.parse(readFileSync("role-families.json", "utf-8")));
const byId = (id: string): RoleFamily => {
  const family = families.find((f) => f.id === id);
  assert.ok(family, `role-families.json is missing the "${id}" family`);
  return family;
};

const SOFTWARE = () => byId("software");
const MECHANICAL = () => byId("mechanical");
const SUPPLY_CHAIN = () => byId("supply-chain");
const BUSINESS = () => byId("business");

test("the shipped file parses into the four expected families", () => {
  assert.deepEqual(
    families.map((f) => f.id),
    ["software", "mechanical", "supply-chain", "business"]
  );
  for (const family of families) {
    assert.ok(family.label.length > 0, `${family.id} needs a label`);
    assert.ok(family.titleInclude.length > 0, `${family.id} needs title keywords`);
  }
});

test("software still matches what it always did", () => {
  // These are the cases the hardcoded lists in posting-fit.ts existed to handle; the family
  // inherits them verbatim, so the original candidate's feed is unchanged.
  for (const title of [
    "Software Engineer Intern",
    "Machine Learning Engineer Intern - Summer 2027",
    "Data Scientist Intern",
    "Full Stack Engineering Intern",
    "Applied Scientist Intern",
  ]) {
    assert.equal(matchesRoleFamily(title, null, SOFTWARE()), true, title);
  }
});

test("a PM title is not software even when it also says software", () => {
  // The exclude list is a real negative signal, not just an absence of a positive one.
  assert.equal(matchesRoleFamily("Technical Program Manager, Software", null, SOFTWARE()), false);
  assert.equal(matchesRoleFamily("Associate Product Manager Intern", null, SOFTWARE()), false);
});

test("a bare title falls through to the description, in both directions", () => {
  // "Engineering Intern" says nothing on its own — it is the reason the description fallback
  // exists. The same title resolves to different families depending on what the posting says.
  assert.equal(
    matchesRoleFamily("Engineering Intern", "You will work in our codebase writing Python and SQL.", SOFTWARE()),
    true
  );
  assert.equal(
    matchesRoleFamily("Engineering Intern", "Work on thermodynamics and structural analysis of assemblies.", SOFTWARE()),
    false
  );
  assert.equal(
    matchesRoleFamily("Engineering Intern", "Work on thermodynamics and structural analysis of assemblies.", MECHANICAL()),
    true
  );
});

test("a bare title with no description matches nothing rather than guessing", () => {
  assert.equal(matchesRoleFamily("Engineering Intern", null, SOFTWARE()), false);
  assert.equal(matchesRoleFamily("Engineering Intern", undefined, MECHANICAL()), false);
});

test("real supply-chain titles match supply-chain and not software", () => {
  // Every one of these is live on a Workday board today. Before this taxonomy existed the feed
  // could not surface a single one of them.
  for (const title of [
    "Associate Buyer Internship - Minneapolis, MN (Starting Summer, 2027)",
    "Inventory Analyst Intern - Minneapolis, MN (Starting Summer, 2027)",
    "Internship - Supply Chain Logistics Associate",
    "Operations Manager Intern (Starting Summer 2027) IR3 Distribution Center",
    "Store Executive Intern (Store Leadership Intern) - Houston, TX",
    "Year-round Intern - Transportation Services",
    "Procurement Intern",
    "SCM College Intern",
    "Purchases Internship",
  ]) {
    assert.equal(matchesRoleFamily(title, null, SUPPLY_CHAIN()), true, title);
    assert.equal(matchesRoleFamily(title, null, SOFTWARE()), false, `${title} must not read as software`);
  }
});

test("real business and finance titles match business", () => {
  for (const title of [
    "Business Analyst Intern - Summer 2027",
    "Finance Internship Program - Summer 2027",
    "Investment Banking Summer Internship Analyst - Summer 2027",
    "Philadelphia - Audit - Intern - Summer 2027",
    "Tax - Japanese Business Network - Intern - Summer 2027",
    "Corporate Finance Intern",
    "Credit Intern",
    "Tax Accounting Year-Round Intern",
    "Internship - Associate Brand Manager",
    "HUMAN RESOURCES  INTERN - P&G Management Internship Program (Summer 2027)",
    "P-C Actuarial Intern",
  ]) {
    assert.equal(matchesRoleFamily(title, null, BUSINESS()), true, title);
  }
});

test("real mechanical titles match mechanical", () => {
  for (const title of [
    "Mechanical Engineering Internship (Summer 2027)",
    "RF Mechanical Engineer Intern (Summer 2027)(Onsite)",
    "Summer 2027 Mechanical Engineering Intern",
    "Internship - Manufacturing & Engineering Associate",
    "Packaging Engineering Intern",
    "Quality Engineering Intern",
    "Electrical Engineering Intern",
    "Systems Engineering Intern (Onsite)",
  ]) {
    assert.equal(matchesRoleFamily(title, null, MECHANICAL()), true, title);
  }
});

test("a domain-specific engineering title is left to its description", () => {
  // "Certification Engineer Co-Op" is a real RTX posting and a real aerospace role, but nothing in
  // the words says so — reading it requires knowing that certification means airworthiness here.
  // Adding it to the keyword list would be fitting the list to one employer's vocabulary; letting
  // it fall through to the description is what the third matching step is for.
  const title = "Certification Engineer Co-Op (Winter/Spring 2027)(Onsite)";
  assert.equal(matchesRoleFamily(title, null, MECHANICAL()), false);
  assert.equal(
    matchesRoleFamily(title, "Support structural analysis and materials science for airframe qualification.", MECHANICAL()),
    true
  );
});

test('"<x> engineer" also matches "<x> engineering"', () => {
  // Real titles use both forms for the same role. Without the expansion, "Packaging Engineering
  // Intern" silently missed a family that lists "packaging engineer" — and roughly fifteen other
  // entries carried the same latent gap.
  assert.equal(matchesRoleFamily("Packaging Engineering Intern", null, MECHANICAL()), true);
  assert.equal(matchesRoleFamily("Packaging Engineer Intern", null, MECHANICAL()), true);
  assert.equal(matchesRoleFamily("Aerospace Engineering Intern", null, MECHANICAL()), true);
  assert.equal(matchesRoleFamily("Reliability Engineering Co-op", null, MECHANICAL()), true);

  // The expansion applies to exclude lists too, so a software title stays out of mechanical.
  assert.equal(matchesRoleFamily("Software Engineering Intern", null, MECHANICAL()), false);
});

test("a candidate open to several fields sees the union, not the intersection", () => {
  const selected = selectRoleFamilies(families, ["supply-chain", "business"]);
  assert.equal(matchesAnyRoleFamily("Procurement Intern", null, selected), true);
  assert.equal(matchesAnyRoleFamily("Corporate Finance Intern", null, selected), true);
  assert.equal(matchesAnyRoleFamily("Software Engineer Intern", null, selected), false);
});

test("an empty selection matches nothing rather than everything", () => {
  // Deliberately the opposite of the tier chips, where no selection means all tiers. Here the
  // selection IS the user's field: nobody has answered yet, so showing every posting in every
  // field would be a worse answer than showing none.
  assert.equal(matchesAnyRoleFamily("Software Engineer Intern", null, []), false);
});

test("an unknown family id is dropped, never treated as a wildcard", () => {
  const selected = selectRoleFamilies(families, ["software", "archaeology"]);
  assert.deepEqual(selected.map((f) => f.id), ["software"]);
});

test("a malformed or missing file yields no families rather than throwing", () => {
  assert.deepEqual(parseRoleFamilies(null), []);
  assert.deepEqual(parseRoleFamilies({}), []);
  assert.deepEqual(parseRoleFamilies({ families: "nope" }), []);
  assert.deepEqual(parseRoleFamilies({ families: [{ label: "No id" }, { id: "no-label" }] }), []);
});

test("a family missing its optional lists still works", () => {
  const [family] = parseRoleFamilies({ families: [{ id: "x", label: "X", titleInclude: ["welder"] }] });
  assert.deepEqual(family.titleExclude, []);
  assert.equal(matchesRoleFamily("Welder Intern", null, family), true);
  assert.equal(matchesRoleFamily("Chef Intern", null, family), false);
});

// --- the cached match (migration 0016) -------------------------------------------------------
//
// `resolveRoleFamilyIds` is what the display path calls instead of re-reading every description,
// so these pin the three states the cached column can be in and the difference between the two
// that look alike.

test("a cached match is narrowed to the viewer's own families, in their order", () => {
  const viewer = selectRoleFamilies(families, ["business", "supply-chain"]);
  const posting = { title: "Engineering Intern", role_family_ids: ["supply-chain", "business", "mechanical"] };

  // Profile order, not the stored order: the research popover reads the first id to decide which
  // discipline's loop to show, and `mechanical` is not this viewer's field at all.
  assert.deepEqual(resolveRoleFamilyIds(posting, viewer), ["business", "supply-chain"]);
});

test("an empty cached match is the real answer and claims nothing", () => {
  const viewer = selectRoleFamilies(families, ["software"]);
  // The title alone would match software outright — the cache must still win, or a posting could
  // never stop matching a family a narrowed taxonomy no longer gives it.
  assert.deepEqual(resolveRoleFamilyIds({ title: "Software Engineer Intern", role_family_ids: [] }, viewer), []);
});

test("an uncached posting falls back to its title, not to nothing", () => {
  const viewer = selectRoleFamilies(families, ["software", "mechanical"]);

  // Null means the sync has not reached this row. Treating that as "matches nothing" would drop a
  // brand-new posting out of the feed for the hours before enrichment catches up.
  assert.deepEqual(
    resolveRoleFamilyIds({ title: "Software Engineer Intern", role_family_ids: null }, viewer),
    ["software"]
  );
  assert.deepEqual(resolveRoleFamilyIds({ title: "Software Engineer Intern" }, viewer), ["software"]);

  // The fallback is title-only, so a bare title that needs the description stays unclaimed rather
  // than being guessed at.
  assert.deepEqual(resolveRoleFamilyIds({ title: "Engineering Intern", role_family_ids: null }, viewer), []);
});

test("the cached column and a live description agree on the same posting", () => {
  // What the sync writes (whole taxonomy, description in hand) and what a reader resolves out of it
  // must be the same answer the old read-time match produced — this is the equivalence the whole
  // migration rests on.
  const viewer = selectRoleFamilies(families, ["software", "mechanical"]);
  const title = "Engineering Intern";
  const description = "Work on thermodynamics and structural analysis of assemblies.";

  const cached = matchingRoleFamilyIds(title, description, families);
  assert.deepEqual(
    resolveRoleFamilyIds({ title, role_family_ids: cached }, viewer),
    matchingRoleFamilyIds(title, description, viewer)
  );
  assert.deepEqual(resolveRoleFamilyIds({ title, role_family_ids: cached }, viewer), ["mechanical"]);
});
