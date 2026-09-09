import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearedFirstScreen,
  compareStageProgress,
  deriveStageUpdate,
  describeStage,
  isStageRank,
  stageName,
  type ApplicationStageFields,
} from "./application-stage.ts";

/**
 * Every fixture below is a real email from the inbox on the day this was built (2026-09-08), and
 * the <COMPANY_9> sequence is the one that motivated the feature: five messages describing a genuine
 * progression that the tracker recorded as a flat 'applied' from beginning to end.
 */

const nothingRecorded: ApplicationStageFields = {
  stage_rank: null,
  stage_label: null,
  stage_total: null,
  stage_reached_at: null,
  stage_source_ref: null,
};

// ---------------------------------------------------------------------------
// The <COMPANY_9> sequence, in the order it actually arrived
// ---------------------------------------------------------------------------

test("<COMPANY_9>: the confirmation email records submission and nothing more", () => {
  // "We received your application. ... A member of our HR team will be in touch."
  const update = deriveStageUpdate(
    { stageRank: 0, stageLabel: "Application received" },
    nothingRecorded,
    { id: "1f69cc938e793973", date: "2026-09-03T19:51:30Z" }
  );
  assert.equal(update?.stage_rank, 0);
  assert.equal(update?.stage_label, "Application received");
  assert.equal(clearedFirstScreen(update!), false);
});

test("<COMPANY_9>: 'your application is being reviewed, as a next step' clears the resume screen", () => {
  // The email that the flat enum threw away entirely — it read as 'applied', same as the one
  // 25 minutes before it.
  const submitted: ApplicationStageFields = {
    stage_rank: 0,
    stage_label: "Application received",
    stage_total: null,
    stage_reached_at: "2026-09-03T19:51:30Z",
    stage_source_ref: "1f69cc938e793973",
  };
  const update = deriveStageUpdate(
    { stageRank: 1, stageLabel: "<ASSESSMENT_NAME> Profile requested" },
    submitted,
    { id: "1f0a47bbad4de99d", date: "2026-09-03T20:16:36Z" }
  );
  assert.equal(update?.stage_rank, 1);
  assert.equal(clearedFirstScreen(update!), true);
  assert.equal(update?.stage_source_ref, "1f0a47bbad4de99d");
});

test("<COMPANY_9>: '<ASSESSMENT_NAME> Received' advances to the assessment rung", () => {
  const screened: ApplicationStageFields = {
    stage_rank: 1,
    stage_label: "<ASSESSMENT_NAME> Profile requested",
    stage_total: null,
    stage_reached_at: "2026-09-03T20:16:36Z",
    stage_source_ref: "1f0a47bbad4de99d",
  };
  const update = deriveStageUpdate(
    { stageRank: 2, stageLabel: "<ASSESSMENT_NAME> Profile submitted, under review" },
    screened,
    { id: "1fdbbd98935937f0", date: "2026-09-04T01:11:18Z" }
  );
  assert.equal(update?.stage_rank, 2);
  assert.equal(update?.stage_label, "<ASSESSMENT_NAME> Profile submitted, under review");
});

test("<COMPANY_9>: the 'still interested, need more time' nudge does not walk the stage backwards", () => {
  // Real mail, 2026-09-09: "We're still interested in you as a candidate and need more time to
  // work through our applicant volume." A reasonable reading of that alone is rank 1; the row is
  // already at 2, and a courtesy nudge must not undo a submitted assessment.
  const assessed: ApplicationStageFields = {
    stage_rank: 2,
    stage_label: "<ASSESSMENT_NAME> Profile submitted, under review",
    stage_total: null,
    stage_reached_at: "2026-09-04T01:11:18Z",
    stage_source_ref: "1fdbbd98935937f0",
  };
  const update = deriveStageUpdate(
    { stageRank: 1, stageLabel: "Application under review" },
    assessed,
    { id: "10b030a7e20e909f", date: "2026-09-09T01:08:09Z" }
  );
  assert.equal(update, null);
});

// ---------------------------------------------------------------------------
// <COMPANY_7> and <COMPANY_22>
// ---------------------------------------------------------------------------

test("<COMPANY_7>: 'you have made it to the next step' is an advancement, not an action alone", () => {
  // The row carried the clearance form as action_needed but still read 'applied'; the email
  // opens "Congratulations! You have made it to the next step in the application process".
  const update = deriveStageUpdate(
    { stageRank: 1, stageLabel: "Advanced to next step; clearance acknowledgement requested" },
    nothingRecorded,
    { id: "1033ef30668d139e", date: "2026-09-08T18:07:59Z" }
  );
  assert.equal(clearedFirstScreen(update!), true);
  assert.equal(
    describeStage(update!),
    "Resume screen cleared · Advanced to next step; clearance acknowledgement requested"
  );
});

test("<COMPANY_22>: recruiter questions put the row past submission", () => {
  const update = deriveStageUpdate(
    { stageRank: 1, stageLabel: "Recruiter screening questions sent" },
    nothingRecorded,
    { id: "1576fb28886d616e", date: "2026-09-08T14:18:01Z" }
  );
  assert.equal(update?.stage_rank, 1);
});

// ---------------------------------------------------------------------------
// The high-water mark
// ---------------------------------------------------------------------------

test("a rejection preserves how far the application got", () => {
  // <COMPANY_16> and <COMPANY_8> both rejected after real rounds. Recording the rejection must not
  // flatten the row to look like a resume-screen reject, which is a different signal entirely.
  const finalRound: ApplicationStageFields = {
    stage_rank: 5,
    stage_label: "Final round panel",
    stage_total: 5,
    stage_reached_at: "2026-08-01T12:00:00Z",
    stage_source_ref: "abc",
  };
  assert.equal(
    deriveStageUpdate({ stageRank: 0, stageLabel: "Rejected" }, finalRound, {
      id: "z",
      date: "2026-08-05T12:00:00Z",
    }),
    null
  );
  assert.equal(finalRound.stage_rank, 5);
});

test("a round count learned later is recorded even when the stage has not moved", () => {
  const screened: ApplicationStageFields = {
    stage_rank: 2,
    stage_label: "HackerRank online assessment",
    stage_total: null,
    stage_reached_at: "2026-09-06T12:00:00Z",
    stage_source_ref: "bar-1",
  };
  // <COMPANY_4>' loop is researched as an OA plus one or two technical rounds.
  const update = deriveStageUpdate({ stageTotal: 4 }, screened, {
    id: "bar-2",
    date: "2026-09-07T12:00:00Z",
  });
  assert.equal(update?.stage_total, 4);
  assert.equal(update?.stage_rank, 2, "the rank must not move on a round-count refinement");
  assert.equal(update?.stage_reached_at, "2026-09-06T12:00:00Z", "the original reach time is kept");
  assert.equal(update?.stage_source_ref, "bar-1", "the email that evidenced the stage is kept");
});

test("a total below the stage already reached is rejected rather than rendered", () => {
  const late: ApplicationStageFields = {
    stage_rank: 5,
    stage_label: "Super Day",
    stage_total: null,
    stage_reached_at: "2026-09-01T12:00:00Z",
    stage_source_ref: "gs",
  };
  const update = deriveStageUpdate({ stageTotal: 2 }, late, {
    id: "gs2",
    date: "2026-09-02T12:00:00Z",
  });
  assert.equal(update, null, "'Round 5 of 2' must never reach the UI");
});

test("an email saying nothing about the stage changes nothing", () => {
  assert.equal(
    deriveStageUpdate({}, nothingRecorded, { id: "x", date: "2026-09-08T12:00:00Z" }),
    null
  );
});

test("a total alone cannot invent a stage for a row that has none", () => {
  assert.equal(
    deriveStageUpdate({ stageTotal: 3 }, nothingRecorded, {
      id: "x",
      date: "2026-09-08T12:00:00Z",
    }),
    null
  );
});

// ---------------------------------------------------------------------------
// Rendering and helpers
// ---------------------------------------------------------------------------

test("describeStage prefers a known round count over the generic rung name", () => {
  assert.equal(
    describeStage({ stage_rank: 3, stage_label: "Karat screen", stage_total: 5 }),
    "Round 3 of 5 · Karat screen"
  );
  assert.equal(
    describeStage({ stage_rank: 3, stage_label: "Karat screen", stage_total: null }),
    "First round · Karat screen"
  );
  assert.equal(describeStage({ stage_rank: null, stage_label: null, stage_total: null }), "Submitted");
});

test("describeStage does not repeat a label identical to the position", () => {
  assert.equal(describeStage({ stage_rank: 6, stage_label: "Offer", stage_total: null }), "Offer");
});

test("isStageRank rejects out-of-range and non-integer input", () => {
  assert.equal(isStageRank(0), true);
  assert.equal(isStageRank(6), true);
  assert.equal(isStageRank(7), false);
  assert.equal(isStageRank(-1), false);
  assert.equal(isStageRank(2.5), false);
  assert.equal(isStageRank("2"), false);
  assert.equal(isStageRank(null), false);
});

test("stageName covers every rung and falls back safely", () => {
  assert.equal(stageName(0), "Submitted");
  assert.equal(stageName(5), "Final round");
  assert.equal(stageName(99), "Submitted");
});

test("compareStageProgress puts the furthest-advanced first and unrecorded last", () => {
  const rows = [
    { stage_rank: null, stage_reached_at: null },
    { stage_rank: 5, stage_reached_at: "2026-09-01T00:00:00Z" },
    { stage_rank: 2, stage_reached_at: "2026-09-05T00:00:00Z" },
    { stage_rank: 5, stage_reached_at: "2026-09-07T00:00:00Z" },
  ];
  const sorted = [...rows].sort(compareStageProgress);
  assert.deepEqual(
    sorted.map((r) => r.stage_rank),
    [5, 5, 2, null]
  );
  assert.equal(
    sorted[0].stage_reached_at,
    "2026-09-07T00:00:00Z",
    "most recent of the tied ranks first"
  );
});
