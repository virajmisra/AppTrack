import test from "node:test";
import assert from "node:assert/strict";
import { SYNC_ON_SCHEDULE_MS, formatPayDisplay, isSyncOnSchedule } from "./format.ts";

test("identical ends collapse to one value", () => {
  assert.equal(formatPayDisplay("$45- $45"), "$45");
  assert.equal(formatPayDisplay("$42.75- $42.75"), "$42.75");
});

test("ranges use an en dash with no spaces and drop USD", () => {
  assert.equal(formatPayDisplay("$22 - $33 USD"), "$22–33");
  assert.equal(formatPayDisplay("$35- $60"), "$35–60");
});

test("units normalise to /hr and trailing cents go", () => {
  assert.equal(formatPayDisplay("$23.00/hour"), "$23/hr");
  assert.equal(formatPayDisplay("$30 - $40 per hour"), "$30–40/hr");
  assert.equal(formatPayDisplay("$80k - $95k/year"), "$80k–95k/yr");
});

test("unrecognised text comes back lightly normalised, null stays null", () => {
  assert.equal(formatPayDisplay("Competitive"), "Competitive");
  assert.equal(formatPayDisplay(null), null);
});

test("a sync inside the five-hour window is on schedule", () => {
  const now = Date.parse("2026-11-01T12:00:00Z");
  assert.equal(isSyncOnSchedule("2026-11-01T10:00:00Z", now), true);
  assert.equal(isSyncOnSchedule(new Date(now - SYNC_ON_SCHEDULE_MS).toISOString(), now), true);
});

test("an older, missing or unparseable sync is late", () => {
  const now = Date.parse("2026-11-01T12:00:00Z");
  assert.equal(isSyncOnSchedule(new Date(now - SYNC_ON_SCHEDULE_MS - 1).toISOString(), now), false);
  assert.equal(isSyncOnSchedule(null, now), false);
  assert.equal(isSyncOnSchedule("not a date", now), false);
});
