import test from "node:test";
import assert from "node:assert/strict";
import { humanNote } from "./application-notes.ts";

test("pure provenance boilerplate is hidden", () => {
  assert.equal(humanNote('Auto-detected from a confirmation email ("Thank you for applying!").'), null);
  assert.equal(humanNote("Imported from Gmail"), null);
  assert.equal(humanNote("Reconciled from Gmail confirmation (2026-08-04); was missing from tracker."), null);
});

test("a hand-written tail after boilerplate survives", () => {
  assert.equal(humanNote("Imported from Gmail — Product track, not SWE"), "Product track, not SWE");
});

test("human notes pass through untouched", () => {
  assert.equal(humanNote("Referred by Priya"), "Referred by Priya");
});

test("empty and null are null", () => {
  assert.equal(humanNote(null), null);
  assert.equal(humanNote("   "), null);
});
