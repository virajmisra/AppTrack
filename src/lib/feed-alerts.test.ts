import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildNotifications,
  companyTitleKey,
  isAlertWorthy,
  isFreshAlert,
  isJustDropped,
  MAX_INDIVIDUAL_ALERTS,
  newIdentityKeys,
  selectAlerts,
  type AlertCandidate,
} from "./feed-alerts.ts";
import { earliestSeenByIdentity } from "./postings.ts";

const SINCE = "2026-11-18T12:00:00.000Z";
/** Ten minutes after the default candidate's evidence, so it is inside the alert window. */
const NOW = new Date("2026-11-18T12:10:00.000Z");

function candidate(overrides: Partial<AlertCandidate> = {}): AlertCandidate {
  return {
    id: "p1",
    company: "Acme",
    title: "Software Engineering Intern",
    url: "https://boards.greenhouse.io/acme/jobs/1",
    location: "New York, NY",
    payRangeText: "$50/hr",
    firstSeenAt: "2026-11-18T12:05:00.000Z",
    interviewFit: "target",
    topPickRank: null,
    evidenceAt: "2026-11-18T12:00:00.000Z",
    ...overrides,
  };
}

test("ready_now and target tiers alert; reach and unrated do not", () => {
  assert.equal(isAlertWorthy({ interviewFit: "ready_now", topPickRank: null }), true);
  assert.equal(isAlertWorthy({ interviewFit: "target", topPickRank: null }), true);
  assert.equal(isAlertWorthy({ interviewFit: "reach", topPickRank: null }), false);
  assert.equal(isAlertWorthy({ interviewFit: "unrated", topPickRank: null }), false);
});

test("a top pick alerts whatever its tier", () => {
  assert.equal(isAlertWorthy({ interviewFit: "unrated", topPickRank: 3 }), true);
});

test("a new feed row whose job was already visible via an older ATS row does not alert", () => {
  const keys = newIdentityKeys(
    [{ url: "https://boards.greenhouse.io/acme/jobs/1/apply", first_seen_at: "2026-11-18T12:05:00Z" }],
    SINCE
  );
  // The deduped survivor is the week-old Greenhouse row: same job, seen long ago.
  assert.equal(isJustDropped({ url: "https://boards.greenhouse.io/acme/jobs/1", first_seen_at: "2026-11-11T00:00:00Z" }, keys, SINCE), false);
  // The same job seen for the first time just now does.
  assert.equal(isJustDropped({ url: "https://boards.greenhouse.io/acme/jobs/1", first_seen_at: "2026-11-18T12:05:00Z" }, keys, SINCE), true);
});

test("a new row for a job another row carried before the watermark does not alert, whichever row survives dedupe", () => {
  // A resolved vanshb03 shortlink landing on the Shure job Simplify listed two weeks earlier. Both
  // are feed rows, so the newer one can be the deduped survivor; it must still not alert.
  const resolved = "https://careersus-shure.icims.com/jobs/4966/artificial-intelligence-%28ai%29-engineering-intern/job";
  const newRow = { url: resolved, first_seen_at: "2026-11-18T12:05:00Z" };
  const keys = newIdentityKeys([newRow], SINCE);
  const earliest = earliestSeenByIdentity([
    newRow,
    { url: "https://careersus-shure.icims.com/jobs/4966/job?mobile=true&needsRedirect=false", first_seen_at: "2026-11-04T09:00:00Z" },
  ]);
  assert.equal(isJustDropped(newRow, keys, SINCE, earliest), false);

  // A genuinely new job still alerts, with or without the map.
  const fresh = { url: "https://careersus-shure.icims.com/jobs/5001/new-intern/job", first_seen_at: "2026-11-18T12:05:00Z" };
  const freshKeys = newIdentityKeys([fresh], SINCE);
  assert.equal(isJustDropped(fresh, freshKeys, SINCE, earliestSeenByIdentity([fresh])), true);
  assert.equal(isJustDropped(fresh, freshKeys, SINCE), true);
});

test("both alert kinds survive for a genuinely new posting", () => {
  const fresh = candidate({ id: "fresh", title: "Fresh role" });
  const late = candidate({ id: "late", title: "Late role", evidenceAt: null });
  const notifications = buildNotifications(selectAlerts([fresh, late], new Set(), NOW), null, NOW);
  assert.deepEqual(
    notifications.map((n) => n.title.split(":")[0]),
    ["Live now", "Late alert"]
  );
});

test("rows first seen before the watermark contribute no keys", () => {
  const keys = newIdentityKeys([{ url: "https://x.com/jobs/9", first_seen_at: "2026-11-18T11:59:59Z" }], SINCE);
  assert.equal(keys.size, 0);
});

test("alerts rank top picks first, then ready_now, then newest", () => {
  const ranked = selectAlerts([
    candidate({ id: "old-target", title: "A", firstSeenAt: "2026-11-18T12:01:00Z" }),
    candidate({ id: "new-target", title: "B", firstSeenAt: "2026-11-18T12:09:00Z" }),
    candidate({ id: "ready", title: "C", interviewFit: "ready_now" }),
    candidate({ id: "reach", title: "D", interviewFit: "reach" }),
    candidate({ id: "pick", title: "E", interviewFit: "reach", topPickRank: 2 }),
  ], new Set(), NOW);
  assert.deepEqual(
    ranked.map((alert) => alert.id),
    ["pick", "ready", "new-target", "old-target"]
  );
});

test("a few late alerts become one notification each, tapping through to the posting", () => {
  const late = [candidate({ evidenceAt: null }), candidate({ id: "p2", interviewFit: "ready_now", evidenceAt: null })];
  const notifications = buildNotifications(late, null, NOW);
  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].click, "https://boards.greenhouse.io/acme/jobs/1");
  assert.match(notifications[0].title, /Acme/);
});

test("a burst of late alerts folds into one summary that taps through to the app", () => {
  const burst = Array.from({ length: MAX_INDIVIDUAL_ALERTS + 1 }, (_, i) => candidate({ id: `p${i}`, evidenceAt: null }));
  const notifications = buildNotifications(burst, "https://apptrack.example", NOW);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].click, "https://apptrack.example");
  assert.match(notifications[0].title, /5 late alerts/);
});

test("no alerts, no notifications", () => {
  assert.deepEqual(buildNotifications([], null), []);
});

test("the same job from both feeds alerts once", () => {
  const alerts = selectAlerts([
    candidate({ id: "simplify", url: "https://jobs.paccar.com/job/1" }),
    candidate({ id: "vansh", url: "https://go.vansh.nyc/1BQ" }),
  ], new Set(), NOW);
  assert.equal(alerts.length, 1);
});

test("a job already visible under another URL before this poll does not alert again", () => {
  const seen = new Set([companyTitleKey({ company: "Acme", title: "Software Engineering  Intern" })]);
  assert.deepEqual(selectAlerts([candidate()], seen, NOW), []);
});

test("a posting with no evidence of when it went live still alerts, as a late one", () => {
  const late = candidate({ evidenceAt: null, interviewFit: "ready_now" });
  assert.deepEqual(selectAlerts([late], new Set(), NOW).map((alert) => alert.id), ["p1"]);
  assert.equal(isFreshAlert(late, NOW), false);
});

test("fresh alerts rank ahead of late ones, even a late top pick", () => {
  const stale = candidate({ evidenceAt: "2026-11-18T11:09:00.000Z", topPickRank: 1 });
  const fresh = candidate({ id: "p2", title: "Other", evidenceAt: "2026-11-18T11:11:00.000Z" });
  assert.deepEqual(selectAlerts([stale, fresh], new Set(), NOW).map((alert) => alert.id), ["p2", "p1"]);
});

test("a fresh alert says how recently the posting went live, at top priority", () => {
  const [notification] = buildNotifications([candidate()], null, NOW);
  assert.match(notification.title, /^Live now: Acme/);
  assert.match(notification.message, /Went live within the last 10 min\. Apply now/);
  assert.equal(notification.priority, 5);
});

test("a late alert is labelled late, at a lower priority", () => {
  const [notification] = buildNotifications([candidate({ evidenceAt: null })], null, NOW);
  assert.match(notification.title, /^Late alert: Acme/);
  assert.match(notification.message, /probably hours after it went live/);
  assert.equal(notification.priority, 3);
});

test("fresh alerts are never folded into a summary, however many late ones arrive", () => {
  const late = Array.from({ length: MAX_INDIVIDUAL_ALERTS + 2 }, (_, i) =>
    candidate({ id: `late${i}`, title: `Late ${i}`, evidenceAt: null })
  );
  const fresh = [candidate({ id: "f1", title: "Fresh 1" }), candidate({ id: "f2", title: "Fresh 2" })];
  const notifications = buildNotifications([...fresh, ...late], "https://apptrack.example", NOW);
  assert.equal(notifications.length, 3);
  assert.match(notifications[0].title, /Live now: Acme — Fresh 1/);
  assert.match(notifications[1].title, /Live now: Acme — Fresh 2/);
  assert.match(notifications[2].title, /6 late alerts/);
  assert.equal(notifications[2].click, "https://apptrack.example");
});
