import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveStatusUpdate } from "./application-status.ts";

/**
 * The fixtures are the turn-downs that motivated this, from the 2026-10-25 hourly check: Visa,
 * WEX, Manulife and Textron rejections arrived for rows already in the tracker and left every one
 * of them sitting in `applied`.
 */

test("a high-confidence rejection closes a row still in applied", () => {
  assert.equal(deriveStatusUpdate({ status: "rejected", confidence: "high" }, "applied"), "rejected");
});

test("a rejection after a later round still closes the row", () => {
  assert.equal(deriveStatusUpdate({ status: "rejected", confidence: "high" }, "interview"), "rejected");
  assert.equal(deriveStatusUpdate({ status: "rejected", confidence: "high" }, "oa"), "rejected");
});

test("a row that is already rejected is left alone, so a re-sent turn-down writes nothing", () => {
  assert.equal(deriveStatusUpdate({ status: "rejected", confidence: "high" }, "rejected"), null);
});

test("a low-confidence rejection does not move status, because a fuzzy match has no confirm step", () => {
  assert.equal(deriveStatusUpdate({ status: "rejected", confidence: "low" }, "applied"), null);
});

test("no other status is taken from a follow-up; progress lives on the stage ladder", () => {
  for (const status of ["applied", "oa", "interview", "offer"] as const) {
    assert.equal(deriveStatusUpdate({ status, confidence: "high" }, "applied"), null);
  }
});
