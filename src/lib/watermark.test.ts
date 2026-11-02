import test from "node:test";
import assert from "node:assert/strict";
import { laterTimestamp } from "./watermark.ts";

test("a newer batch advances the watermark", () => {
  assert.equal(laterTimestamp("2026-10-30T07:22:08Z", "2026-11-01T17:12:03Z"), "2026-11-01T17:12:03Z");
});

test("an older catch-up batch never walks the watermark backwards", () => {
  assert.equal(laterTimestamp("2026-11-01T17:12:03Z", "2026-10-30T07:22:08Z"), "2026-11-01T17:12:03Z");
});

test("compares instants, not strings", () => {
  // Same instant spelled two ways; and a later instant that sorts lower as a string.
  assert.equal(laterTimestamp("2026-11-01T17:12:03Z", "2026-11-01T17:12:03.000Z"), "2026-11-01T17:12:03Z");
  assert.equal(laterTimestamp("2026-11-01T17:12:03Z", "2026-11-01T13:12:04-05:00"), "2026-11-01T13:12:04-05:00");
});

test("no stored watermark takes the candidate", () => {
  assert.equal(laterTimestamp(null, "2026-10-30T07:22:08Z"), "2026-10-30T07:22:08Z");
});

test("an unparseable value never displaces a readable one", () => {
  assert.equal(laterTimestamp("2026-11-01T17:12:03Z", "not a date"), "2026-11-01T17:12:03Z");
  assert.equal(laterTimestamp("garbage", "2026-10-30T07:22:08Z"), "2026-10-30T07:22:08Z");
});
