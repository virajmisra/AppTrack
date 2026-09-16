import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PREP_ASSESSMENT,
  PREP_QUESTIONS,
  currentPrepValue,
  labelFor,
  parsePrepForm,
  readPrepAssessment,
  ACADEMIC_LEVEL_OPTIONS,
  TIER_NOTE_TIERS,
} from "./candidate-preferences.ts";

// The shape the onboarding survey actually wrote for the first non-owner user.
const STORED = {
  internshipsCompleted: "one",
  technicalInterviews: "few",
  prepLevel: "ongoing",
};

test("reads a stored assessment back exactly", () => {
  assert.deepEqual(readPrepAssessment(STORED), STORED);
});

test("a missing column reads as the default rather than throwing", () => {
  assert.deepEqual(readPrepAssessment(null), DEFAULT_PREP_ASSESSMENT);
  assert.deepEqual(readPrepAssessment(undefined), DEFAULT_PREP_ASSESSMENT);
});

test("a value no option offers falls back instead of rendering as a choice", () => {
  // jsonb holds whatever an earlier version of the survey wrote. A stale answer must not appear in
  // the panel as though somebody had picked it.
  const stale = readPrepAssessment({ ...STORED, prepLevel: "expert" });
  assert.equal(stale.prepLevel, "starting");
  assert.equal(stale.internshipsCompleted, "one", "one bad answer must not discard the good ones");
});

test("a form POST is checked against the options offered", () => {
  const posted = new Map([
    ["internships_completed", "multiple"],
    ["technical_interviews", "many"],
    ["prep_level", "ready"],
  ]);
  assert.deepEqual(parsePrepForm((name) => posted.get(name) ?? null), {
    internshipsCompleted: "multiple",
    technicalInterviews: "many",
    prepLevel: "ready",
  });
});

test("a forged form value is rejected rather than stored", () => {
  const posted = new Map([["prep_level", "'; drop table profiles; --"]]);
  const parsed = parsePrepForm((name) => posted.get(name) ?? null);
  assert.deepEqual(parsed, DEFAULT_PREP_ASSESSMENT);
});

test("an absent field keeps the default, so a partial POST cannot blank an answer", () => {
  assert.deepEqual(parsePrepForm(() => null), DEFAULT_PREP_ASSESSMENT);
});

test("currentPrepValue lines the stored answers up with the questions", () => {
  // The form field names are snake_case and the jsonb keys are camelCase. Mismatching them is the
  // bug this pairing exists to prevent, and it would show as every select defaulting.
  assert.equal(currentPrepValue(STORED, 0), "one");
  assert.equal(currentPrepValue(STORED, 1), "few");
  assert.equal(currentPrepValue(STORED, 2), "ongoing");
  assert.equal(PREP_QUESTIONS.length, 3);
});

test("labelFor shows an unknown value rather than renaming it", () => {
  assert.equal(labelFor(ACADEMIC_LEVEL_OPTIONS, "graduate"), "Graduate student");
  assert.equal(labelFor(ACADEMIC_LEVEL_OPTIONS, "postdoc"), "postdoc");
});

test("the tier ids match the check constraint in migration 0012", () => {
  assert.deepEqual(
    TIER_NOTE_TIERS.map((entry) => entry.tier),
    ["ready_now", "target", "reach"]
  );
});
