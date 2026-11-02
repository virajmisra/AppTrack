import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareActionUrgency,
  deriveActionUpdate,
  describeActionUrgency,
  describeOwedFigure,
  hasOpenAction,
  isSameAction,
  localCalendarDate,
  sortByActionUrgency,
  type ApplicationActionFields,
} from "./application-actions.ts";

/**
 * Every fixture below is a real email from the inbox this feature was built to read, on the day
 * it was built (2026-09-08). Two of them are the misses that motivated it: the <COMPANY_5>
 * pymetrics games that lapsed silently after a 3-day window, and the <COMPANY_9> request whose second
 * half was never done because its first half was.
 */
const NOW = "2026-09-08T20:00:00Z";

const nothingOwed: ApplicationActionFields = {
  action_needed: null,
  action_due_at: null,
  action_raised_at: null,
  action_source_ref: null,
};

// ---------------------------------------------------------------------------
// Urgency
// ---------------------------------------------------------------------------

// <COMPANY_5>: invited 2026-08-26, "completion for the games is within 3 days of submitting your
// application". Ten days past its window on the day this was written.
test("describeActionUrgency reports a lapsed deadline as overdue, with the size of the miss", () => {
  const report = describeActionUrgency(
    { action_due_at: "2026-08-29", action_raised_at: "2026-08-26T15:12:08Z" },
    NOW
  );
  assert.equal(report.urgency, "overdue");
  assert.equal(report.daysUntilDue, -10);
  assert.equal(report.daysSinceRaised, 13);
});

test("describeActionUrgency treats today as due_soon rather than overdue", () => {
  const report = describeActionUrgency(
    { action_due_at: "2026-09-08", action_raised_at: "2026-09-03T20:16:36Z" },
    NOW
  );
  assert.equal(report.urgency, "due_soon");
  assert.equal(report.daysUntilDue, 0);
});

test("describeActionUrgency counts two days out as due_soon and three as open", () => {
  const soon = describeActionUrgency({ action_due_at: "2026-09-10", action_raised_at: NOW }, NOW);
  const later = describeActionUrgency({ action_due_at: "2026-09-11", action_raised_at: NOW }, NOW);
  assert.equal(soon.urgency, "due_soon");
  assert.equal(later.urgency, "open");
});

// <COMPANY_7>'s clearance acknowledgment states no deadline at all, and <COMPANY_19>' iForm does not
// expire until 2027. Neither should ever go red — inventing a deadline would cry wolf on exactly
// the rows that deserve patience.
test("describeActionUrgency never marks an undated action overdue, however old", () => {
  const report = describeActionUrgency(
    { action_due_at: null, action_raised_at: "2026-06-01T00:00:00Z" },
    NOW
  );
  assert.equal(report.urgency, "open");
  assert.equal(report.daysUntilDue, null);
  assert.equal(report.daysSinceRaised, 99);
});

test("describeActionUrgency survives an unparseable date rather than throwing", () => {
  const report = describeActionUrgency(
    { action_due_at: "not-a-date", action_raised_at: null },
    NOW
  );
  assert.equal(report.urgency, "open");
  assert.equal(report.daysUntilDue, null);
  assert.equal(report.daysSinceRaised, null);
});

// The bug this catches shipped for about ten minutes: the page seeded urgency with
// `new Date().toISOString()`, so from ~8pm ET onwards the UTC day had already rolled over and
// every open action reported a day more lateness than it had. <COMPANY_5>'s 10-day-overdue
// assessment rendered as 11. `localCalendarDate` is the fix, and the seed is a plain date.
test("localCalendarDate returns the local day, not the UTC one", () => {
  // 2026-09-08 21:30 in a UTC-5 zone is already the 9th in UTC.
  const evening = new Date(2026, 8, 8, 21, 30, 0);
  assert.equal(localCalendarDate(evening), "2026-09-08");
  assert.equal(localCalendarDate(new Date(2026, 0, 5, 0, 1)), "2026-01-05");
});

test("describeActionUrgency counts whole days off a bare yyyy-mm-dd seed", () => {
  const report = describeActionUrgency(
    { action_due_at: "2026-08-29", action_raised_at: "2026-08-26T15:12:08Z" },
    "2026-09-08"
  );
  assert.equal(report.daysUntilDue, -10);
  assert.equal(report.daysSinceRaised, 13);
});

test("hasOpenAction ignores an empty or whitespace-only sentence", () => {
  assert.equal(hasOpenAction({ action_needed: "Complete the pymetrics games" }), true);
  assert.equal(hasOpenAction({ action_needed: "   " }), false);
  assert.equal(hasOpenAction({ action_needed: null }), false);
});

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

const blackstone: ApplicationActionFields = {
  action_needed: "Complete the pymetrics games",
  action_due_at: "2026-08-29",
  action_raised_at: "2026-08-26T15:12:08Z",
  action_source_ref: "1c24597fd63a24f0",
};
const epic: ApplicationActionFields = {
  action_needed: "Complete the intern application questions",
  action_due_at: "2026-09-07",
  action_raised_at: "2026-09-03T20:16:36Z",
  action_source_ref: "1f0a47bbad4de99d",
};
const steelDynamics: ApplicationActionFields = {
  action_needed: "Complete the iCIMS information-request iForm",
  action_due_at: null,
  action_raised_at: "2026-09-03T12:29:14Z",
  action_source_ref: "1667185fd5eb8277",
};
const company7: ApplicationActionFields = {
  action_needed: "Acknowledge the security-clearance requirements form",
  action_due_at: null,
  action_raised_at: "2026-09-08T18:07:59Z",
  action_source_ref: "1033ef30668d139e",
};

test("sortByActionUrgency puts overdue first, most overdue at the top", () => {
  const sorted = sortByActionUrgency([company7, epic, steelDynamics, blackstone], NOW);
  assert.deepEqual(
    sorted.map((r) => r.action_source_ref),
    [
      "1c24597fd63a24f0", // <COMPANY_5>, 10 days over
      "1f0a47bbad4de99d", // <COMPANY_9>, 1 day over
      "1667185fd5eb8277", // <COMPANY_19>, undated, asked 5 days ago
      "1033ef30668d139e", // <COMPANY_7>, undated, asked today
    ]
  );
});

// An undated request that has been ignored for a month matters more than one that arrived this
// morning, so undated actions rise with age rather than sinking under newer arrivals.
test("compareActionUrgency orders undated actions oldest-first", () => {
  assert.ok(compareActionUrgency(steelDynamics, company7, NOW) < 0);
  assert.ok(compareActionUrgency(company7, steelDynamics, NOW) > 0);
});

test("sortByActionUrgency does not mutate its input", () => {
  const input = [company7, blackstone];
  sortByActionUrgency(input, NOW);
  assert.equal(input[0], company7);
});

// ---------------------------------------------------------------------------
// Deriving the update from an email
// ---------------------------------------------------------------------------

test("deriveActionUpdate records a stated action with its deadline", () => {
  const update = deriveActionUpdate(
    {
      status: "oa",
      actionNeeded: "Complete the pymetrics games",
      actionDueAt: "2026-08-29",
    },
    nothingOwed,
    { id: "1c24597fd63a24f0", date: "2026-08-26T15:12:08Z" }
  );
  assert.deepEqual(update, {
    action_needed: "Complete the pymetrics games",
    action_due_at: "2026-08-29",
    action_raised_at: "2026-08-26T15:12:08Z",
    action_source_ref: "1c24597fd63a24f0",
  });
});

// The two <COMPANY_5> reminders on 2026-08-28 say only "as a reminder, complete the games" — they
// restate the task and drop the 3-day deadline the invitation carried. Overwriting the due date
// with null would erase the only urgency signal the row has.
test("deriveActionUpdate leaves a re-sent reminder alone rather than wiping the due date", () => {
  const update = deriveActionUpdate(
    { status: "oa", actionNeeded: "Complete the pymetrics games", actionDueAt: null },
    blackstone,
    { id: "118cd4aad98e3959", date: "2026-08-28T00:37:28Z" }
  );
  assert.equal(update, null);
});

test("deriveActionUpdate matches a reminder across casing and punctuation drift", () => {
  assert.equal(isSameAction("Complete the pymetrics games", "complete the pymetrics games."), true);
  assert.equal(isSameAction("Complete the pymetrics games", "Complete the <ASSESSMENT_NAME> profile"), false);
});

// A reminder that *does* supply a deadline the original lacked is worth taking.
test("deriveActionUpdate fills in a due date a reminder states and the original omitted", () => {
  const update = deriveActionUpdate(
    { status: "oa", actionNeeded: "Complete the iCIMS information-request iForm", actionDueAt: "2027-03-02" },
    steelDynamics,
    { id: "reminder-1", date: "2026-09-06T12:00:00Z" }
  );
  assert.deepEqual(update, {
    action_needed: "Complete the iCIMS information-request iForm",
    action_due_at: "2027-03-02",
    action_raised_at: "2026-09-06T12:00:00Z",
    // still credited to the email that first asked
    action_source_ref: "1667185fd5eb8277",
  });
});

// EY: the SHL invitation at 13:44 and its completion receipt at 15:43, same day.
test("deriveActionUpdate clears the action when a completion receipt arrives", () => {
  const update = deriveActionUpdate(
    { status: "oa", clearsAction: true },
    {
      action_needed: "Complete the EY skills assessment",
      action_due_at: null,
      action_source_ref: "1853b0c3e017f481",
    },
    { id: "1fed3128115a2df7", date: "2026-09-08T15:43:34Z" }
  );
  assert.deepEqual(update, nothingOwed);
});

// <COMPANY_9> asked for two things in one email; the <ASSESSMENT_NAME> receipt discharges only its own half.
// A second, differently-worded action replaces the first rather than being mistaken for it.
test("deriveActionUpdate replaces an outstanding action with a genuinely different one", () => {
  const update = deriveActionUpdate(
    { status: "applied", actionNeeded: "Complete the intern application questions", actionDueAt: "2026-09-07" },
    {
      action_needed: "Complete the <ASSESSMENT_NAME> Profile",
      action_due_at: "2026-09-07",
      action_source_ref: "1f0a47bbad4de99d",
    },
    { id: "1fdbbd98935937f0", date: "2026-09-04T01:11:18Z" }
  );
  assert.equal(update?.action_needed, "Complete the intern application questions");
  assert.equal(update?.action_source_ref, "1fdbbd98935937f0");
});

// <COMPANY_16> let its assessments expire on 2026-08-12 and closed the application. Leaving "complete
// your assessments" on a dead row is worse than showing nothing.
test("deriveActionUpdate clears any outstanding action on a rejection", () => {
  const update = deriveActionUpdate(
    { status: "rejected" },
    blackstone,
    { id: "1a50f9e8ded55d32", date: "2026-08-13T01:32:43Z" }
  );
  assert.deepEqual(update, nothingOwed);
});

test("deriveActionUpdate leaves an already-clear row untouched on a rejection", () => {
  const update = deriveActionUpdate(
    { status: "rejected" },
    nothingOwed,
    { id: "1a50f9e8ded55d32", date: "2026-08-13T01:32:43Z" }
  );
  assert.equal(update, null);
});

// The overwhelming majority of mail — "thanks for applying", "your application is under review" —
// asks nothing of anyone and must not disturb whatever the row already carries.
test("deriveActionUpdate is a no-op for an email that asks for nothing", () => {
  assert.equal(
    deriveActionUpdate({ status: "applied" }, nothingOwed, { id: "x", date: NOW }),
    null
  );
  assert.equal(
    deriveActionUpdate({ status: "applied" }, blackstone, { id: "x", date: NOW }),
    null
  );
});

test("deriveActionUpdate ignores a whitespace-only action sentence", () => {
  assert.equal(
    deriveActionUpdate({ status: "oa", actionNeeded: "   " }, nothingOwed, { id: "x", date: NOW }),
    null
  );
});

test("owed figure: overdue counts days late, loudly", () => {
  const report = describeActionUrgency({ action_due_at: "2026-09-05", action_raised_at: null }, NOW);
  assert.deepEqual(describeOwedFigure(report, "2026-09-05"), {
    figure: "3d",
    caption: "late",
    tone: "late",
  });
});

test("owed figure: due soon names the day, due today says so", () => {
  const thu = describeActionUrgency({ action_due_at: "2026-09-10", action_raised_at: null }, NOW);
  assert.deepEqual(describeOwedFigure(thu, "2026-09-10"), {
    figure: "Thu",
    caption: "due",
    tone: "soon",
  });
  const today = describeActionUrgency({ action_due_at: "2026-09-08", action_raised_at: null }, NOW);
  assert.equal(describeOwedFigure(today, "2026-09-08").figure, "Today");
});

test("owed figure: a later due date is quiet and counts down", () => {
  const report = describeActionUrgency({ action_due_at: "2026-09-20", action_raised_at: null }, NOW);
  assert.deepEqual(describeOwedFigure(report, "2026-09-20"), {
    figure: "12d",
    caption: "to go",
    tone: "quiet",
  });
});

test("owed figure: an undated ask escalates with age", () => {
  const figure = (raised: string) =>
    describeOwedFigure(describeActionUrgency({ action_due_at: null, action_raised_at: raised }, NOW), null);
  assert.deepEqual(figure("2026-09-03"), { figure: "5d", caption: "asked", tone: "quiet" });
  assert.equal(figure("2026-09-01").tone, "ageing");
  assert.deepEqual(figure("2026-08-12"), { figure: "27d", caption: "asked", tone: "late" });
  assert.deepEqual(figure("2026-09-08"), { figure: "New", caption: "today", tone: "quiet" });
});
