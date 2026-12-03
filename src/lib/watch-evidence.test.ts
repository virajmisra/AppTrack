import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeAge,
  isFreshEvidence,
  isFullSyncWindow,
  isRecentWorkdayPostedOn,
  orderByStaleness,
  pruneEvidence,
  recentPublishTime,
  selectWatchBoards,
  watchBoardKey,
  watchSearchYears,
  workdayEvidence,
} from "./watch-evidence.ts";

// Run with: npm test   (node --test --experimental-strip-types)

const NOW = new Date("2026-12-02T20:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

test("only boards whose company is top-tier are watched, matched on the normalized name", () => {
  const boards = [{ name: "T-Mobile" }, { name: "Acme, Inc." }, { name: "Nobody" }];
  const top = new Set(["t-mobile", "acme"]);
  const watched = selectWatchBoards(boards, (company) => top.has(company.toLowerCase().replace(/, inc\.$/, "")));
  assert.deepEqual(watched.map((board) => board.name), ["T-Mobile", "Acme, Inc."]);
});

test("board keys tell providers and Workday sites apart", () => {
  assert.equal(watchBoardKey("greenhouse", { boardToken: "stripe" }), "greenhouse:stripe");
  assert.equal(watchBoardKey("workday", { tenant: "tmobile", site: "External" }), "workday:tmobile/External");
});

test("never-checked boards go first, then the longest-unchecked", () => {
  const state: Record<string, string | undefined> = { a: minutesAgo(5), b: undefined, c: minutesAgo(30) };
  const ordered = orderByStaleness(["a", "b", "c"], (key) => state[key]);
  assert.deepEqual(ordered, ["b", "c", "a"]);
});

test("the Workday search is for next year from July, and both years before it", () => {
  assert.deepEqual(watchSearchYears(new Date("2026-12-02T00:00:00Z")), ["2027"]);
  assert.deepEqual(watchSearchYears(new Date("2027-03-01T00:00:00Z")), ["2027", "2028"]);
});

test("the watch steps aside while the four-hourly full sync runs", () => {
  assert.equal(isFullSyncWindow(new Date("2026-12-02T20:17:00Z")), true);
  assert.equal(isFullSyncWindow(new Date("2026-12-02T20:29:00Z")), true);
  assert.equal(isFullSyncWindow(new Date("2026-12-02T20:33:00Z")), false);
  assert.equal(isFullSyncWindow(new Date("2026-12-02T21:17:00Z")), false);
});

test("Workday's today and yesterday count as recent; anything older does not", () => {
  assert.equal(isRecentWorkdayPostedOn("Posted Today"), true);
  assert.equal(isRecentWorkdayPostedOn("Posted Yesterday"), true);
  assert.equal(isRecentWorkdayPostedOn("Posted 2 Days Ago"), false);
  assert.equal(isRecentWorkdayPostedOn(undefined), false);
});

test("a board's own publish time is evidence while it is recent and plausible", () => {
  assert.equal(recentPublishTime(minutesAgo(12), NOW), minutesAgo(12));
  assert.equal(recentPublishTime(Date.parse(minutesAgo(12)), NOW), minutesAgo(12));
  assert.equal(recentPublishTime(minutesAgo(4 * 60), NOW), null);
  assert.equal(recentPublishTime(null, NOW), null);
  assert.equal(recentPublishTime("not a date", NOW), null);
  // A clock a minute or two ahead is clamped to now, not rejected.
  assert.equal(recentPublishTime(minutesAgo(-2), NOW), NOW.toISOString());
  assert.equal(recentPublishTime(minutesAgo(-30), NOW), null);
});

const check = (startedMinutesAgo: number, tookSeconds = 2) => ({
  startedAt: minutesAgo(startedMinutesAgo),
  finishedAt: new Date(Date.parse(minutesAgo(startedMinutesAgo)) + tookSeconds * 1000).toISOString(),
});

test("a Workday row stored after the previous complete check went live after it", () => {
  assert.equal(workdayEvidence(check(10), NOW.toISOString(), NOW.toISOString()), minutesAgo(10));
});

test("a Workday row stored before the previous check proves nothing", () => {
  assert.equal(workdayEvidence(check(10), NOW.toISOString(), minutesAgo(11)), null);
});

// Regression: on 2026-12-03 Barr's civil-engineering internship was stored by a check one second
// after that check started, and the next check took it for a new arrival.
test("a row the previous check stored itself proves nothing", () => {
  const previous = check(10, 2);
  const storedDuringIt = new Date(Date.parse(previous.startedAt) + 1000).toISOString();
  assert.equal(workdayEvidence(previous, NOW.toISOString(), storedDuringIt), null);
});

test("with no previous check, or one too long ago, a Workday sighting proves nothing", () => {
  assert.equal(workdayEvidence({}, NOW.toISOString(), NOW.toISOString()), null);
  assert.equal(workdayEvidence({ startedAt: minutesAgo(10) }, NOW.toISOString(), NOW.toISOString()), null);
  assert.equal(workdayEvidence(check(50), NOW.toISOString(), NOW.toISOString()), null);
});

test("evidence is fresh for an hour", () => {
  assert.equal(isFreshEvidence(minutesAgo(59), NOW), true);
  assert.equal(isFreshEvidence(minutesAgo(61), NOW), false);
  assert.equal(isFreshEvidence(null, NOW), false);
});

test("old evidence is pruned", () => {
  assert.deepEqual(pruneEvidence({ a: minutesAgo(10), b: minutesAgo(4 * 60) }, NOW), { a: minutesAgo(10) });
});

test("ages are rounded up to the minute", () => {
  assert.equal(describeAge(new Date(NOW.getTime() - 61_000).toISOString(), NOW), "2 min");
  assert.equal(describeAge(NOW.toISOString(), NOW), "1 min");
});
