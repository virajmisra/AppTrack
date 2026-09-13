import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildResumePrompt,
  parseResumeAssessment,
  RESUME_ASSESSMENT_VERSION,
} from "./resume-assessment.ts";

// Run with: npm test   (node --test --experimental-strip-types)
//
// The paste-back fixtures below are the shapes a real model reply actually arrives in: a bare
// object, a ```json fence, and a fence with a sentence of preamble. Making somebody re-run a
// Claude conversation because it said "Here you go:" first would be a poor trade.

const FAMILIES = [
  { id: "supply-chain", label: "Supply Chain & Operations", titleInclude: ["procurement"], titleExclude: [], descriptionInclude: [], descriptionExclude: [] },
  { id: "business", label: "Business, Finance & Consulting", titleInclude: ["audit"], titleExclude: [], descriptionInclude: [], descriptionExclude: [] },
];

const GOOD = {
  version: RESUME_ASSESSMENT_VERSION,
  score: 68,
  readiness: "target",
  summary: "Two operations internships and strong spreadsheet modelling, no formal supply-chain coursework.",
  strengths: ["Inventory reconciliation project at a regional distributor", "Advanced Excel and SQL"],
  gaps: ["No exposure to demand planning software"],
  roleFamilyFit: [{ familyId: "supply-chain", fit: "partial", why: "Ops internships map to fulfilment roles." }],
};

test("the prompt names the candidate's actual fields and anchors the score", () => {
  const prompt = buildResumePrompt({
    roleFamilies: FAMILIES,
    academicLevel: "undergraduate",
    seeking: "internship",
    targetTerm: "Summer 2027",
  });

  assert.match(prompt, /supply-chain: Supply Chain & Operations/);
  assert.match(prompt, /business: Business, Finance & Consulting/);
  assert.match(prompt, /Summer 2027/);
  assert.match(prompt, /undergraduate/);
  // The anchors are what keep a score meaning roughly the same thing between two runs.
  assert.match(prompt, /0-39/);
  assert.match(prompt, /90-100/);
});

test("the prompt still works for a profile with no fields chosen", () => {
  const prompt = buildResumePrompt({ roleFamilies: [], academicLevel: "graduate", seeking: "new_grad" });
  assert.match(prompt, /\(none selected\)/);
  assert.match(prompt, /new-graduate roles/);
});

test("a bare JSON object parses", () => {
  const parsed = parseResumeAssessment(JSON.stringify(GOOD), ["supply-chain", "business"]);
  assert.equal(parsed.score, 68);
  assert.equal(parsed.readiness, "target");
  assert.equal(parsed.strengths.length, 2);
  assert.equal(parsed.roleFamilyFit[0].familyId, "supply-chain");
});

test("a fenced reply with preamble parses", () => {
  const pasted = "Here's the assessment:\n\n```json\n" + JSON.stringify(GOOD, null, 2) + "\n```\n\nHope that helps!";
  const parsed = parseResumeAssessment(pasted, ["supply-chain", "business"]);
  assert.equal(parsed.score, 68);
  assert.equal(parsed.summary, GOOD.summary);
});

test("a family the candidate did not select is dropped, not rejected", () => {
  // A model inventing an extra row should not cost the user an otherwise good assessment.
  const withExtra = {
    ...GOOD,
    roleFamilyFit: [
      ...GOOD.roleFamilyFit,
      { familyId: "astrophysics", fit: "strong", why: "invented" },
    ],
  };
  const parsed = parseResumeAssessment(JSON.stringify(withExtra), ["supply-chain", "business"]);
  assert.deepEqual(parsed.roleFamilyFit.map((f) => f.familyId), ["supply-chain"]);
});

test("a score outside the anchors is rejected rather than clamped", () => {
  // Clamping would silently turn a model that ignored the rubric into a plausible-looking number.
  assert.throws(() => parseResumeAssessment(JSON.stringify({ ...GOOD, score: 140 }), []), /between 0 and 100/);
  assert.throws(() => parseResumeAssessment(JSON.stringify({ ...GOOD, score: -5 }), []), /between 0 and 100/);
});

test("missing or invalid required fields fail with a message a person can act on", () => {
  assert.throws(() => parseResumeAssessment("", []), /Nothing was pasted/);
  assert.throws(() => parseResumeAssessment("not json at all", []), /does not look like JSON/);
  assert.throws(() => parseResumeAssessment("{ broken", []), /does not look like JSON|could not be parsed/);

  const noScore: Record<string, unknown> = { ...GOOD };
  delete noScore.score;
  assert.throws(() => parseResumeAssessment(JSON.stringify(noScore), []), /numeric "score"/);

  assert.throws(
    () => parseResumeAssessment(JSON.stringify({ ...GOOD, readiness: "maybe" }), []),
    /"readiness" must be/
  );
  assert.throws(() => parseResumeAssessment(JSON.stringify({ ...GOOD, summary: "  " }), []), /Missing a "summary"/);
});

test("optional lists tolerate absence and junk entries", () => {
  const sparse = { version: 1, score: 50, readiness: "reach", summary: "Early days." };
  const parsed = parseResumeAssessment(JSON.stringify(sparse), []);
  assert.deepEqual(parsed.strengths, []);
  assert.deepEqual(parsed.gaps, []);
  assert.deepEqual(parsed.roleFamilyFit, []);

  const junk = { ...GOOD, strengths: ["real", 42, "", null, "also real"] };
  assert.deepEqual(parseResumeAssessment(JSON.stringify(junk), []).strengths, ["real", "also real"]);
});

test("a fractional score is rounded rather than refused", () => {
  assert.equal(parseResumeAssessment(JSON.stringify({ ...GOOD, score: 67.6 }), []).score, 68);
});
