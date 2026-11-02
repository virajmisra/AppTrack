/**
 * What the user still owes an application — the pure half.
 *
 * `status` says how far along an application is; this says whether anyone is waiting on *you*.
 * The two are independent: a row can sit in `oa` with nothing owed (assessment submitted, their
 * move) or in `applied` with something urgently owed (a form the recruiter is blocked on).
 *
 * Deliberately free of `server-only` and of any Supabase import so `node --test` can reach it,
 * the same split as `company-research.ts` / `company-tier.ts` and `top-picks.ts` /
 * `load-top-picks.ts`.
 */

/** The four columns migration 0006 adds, as written to and read from `applications`. */
export interface ApplicationActionFields {
  action_needed: string | null;
  action_due_at: string | null;
  action_raised_at: string | null;
  action_source_ref: string | null;
}

/**
 * How pressing an open action is.
 * - `overdue`   — the stated due date has passed. The action may well be dead; say so loudly.
 * - `due_soon`  — due today, tomorrow, or the day after.
 * - `open`      — due later, or carrying no due date at all.
 */
export type ActionUrgency = "overdue" | "due_soon" | "open";

export interface ActionUrgencyReport {
  urgency: ActionUrgency;
  /** Whole days until the due date: negative when overdue, 0 when due today, null when undated. */
  daysUntilDue: number | null;
  /** Whole days since the action was raised, for "asked 5 days ago". Null if unparseable. */
  daysSinceRaised: number | null;
}

/** Days between two instants, floored — both are treated as UTC dates so a `date` column and an
 * ISO timestamp compare cleanly without a timezone library. */
function wholeDaysBetween(fromIso: string, toIso: string): number | null {
  const from = Date.parse(dateOnly(fromIso));
  const to = Date.parse(dateOnly(toIso));
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.floor((to - from) / 86_400_000);
}

/** `2026-09-08T13:44:47Z` → `2026-09-08T00:00:00Z`. A bare `yyyy-mm-dd` already parses as UTC
 * midnight, so both column shapes land on the same instant. */
function dateOnly(iso: string): string {
  return `${iso.slice(0, 10)}T00:00:00Z`;
}

const DUE_SOON_DAYS = 2;

/**
 * Today's date in the running process's local timezone, as `yyyy-mm-dd`.
 *
 * Deadlines here are calendar days, so the comparison has to be against the day the *user* is
 * living in. Seeding urgency with `new Date().toISOString()` instead compares against the UTC
 * day, which is a different day for most of the user's evening: at 8pm ET on the 8th, UTC is
 * already the 9th, and every open action silently gained a day of lateness. That is exactly what
 * this returned before it existed — a 10-day-overdue assessment rendered as 11.
 *
 * Safe as an SSR seed because this app runs locally: the server process and the browser share a
 * clock and a timezone, so the value the server stamps is the one the browser would compute.
 */
export function localCalendarDate(at: Date = new Date()): string {
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Classify an open action by how pressing it is.
 *
 * An action with no due date is never `overdue`, however old it is. Plenty of real requests carry
 * no deadline at all (<COMPANY_7>'s clearance acknowledgment, an ATS information request that expires
 * in six months), and inventing one would cry wolf on exactly the rows that need patience.
 */
export function describeActionUrgency(
  fields: Pick<ApplicationActionFields, "action_due_at" | "action_raised_at">,
  nowIso: string
): ActionUrgencyReport {
  const daysUntilDue = fields.action_due_at
    ? wholeDaysBetween(nowIso, fields.action_due_at)
    : null;
  const daysSinceRaised = fields.action_raised_at
    ? wholeDaysBetween(fields.action_raised_at, nowIso)
    : null;

  let urgency: ActionUrgency = "open";
  if (daysUntilDue !== null) {
    if (daysUntilDue < 0) urgency = "overdue";
    else if (daysUntilDue <= DUE_SOON_DAYS) urgency = "due_soon";
  }

  return { urgency, daysUntilDue, daysSinceRaised };
}

/** An undated ask turns orange at a week and becomes as loud as a missed deadline at two. */
export const AGEING_ASK_DAYS = 7;
export const STALE_ASK_DAYS = 14;

/**
 * How loud the owed figure is, quietest last.
 * - `late`    — past its due date, or an undated ask two weeks old. Solid orange and a left rule.
 * - `ageing`  — an undated ask a week old. Orange at reduced strength.
 * - `soon`    — due in the next couple of days. Orange at reduced strength.
 * - `quiet`   — everything else.
 */
export type OwedTone = "late" | "ageing" | "soon" | "quiet";

/** The left-hand ledger figure for one open action: a short number ("27d", "Tue") and the word
 * under it ("asked", "late", "due") that says what the number counts. */
export interface OwedFigure {
  figure: string;
  caption: string;
  tone: OwedTone;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The ledger figure for an action, from the report `describeActionUrgency` already produced.
 *
 * A due-soon weekday is read off the due date as a UTC calendar day — the same convention
 * `wholeDaysBetween` uses — so the server and the browser name the same day whatever their
 * timezones.
 */
export function describeOwedFigure(
  report: ActionUrgencyReport,
  dueAt: string | null
): OwedFigure {
  const { urgency, daysUntilDue, daysSinceRaised } = report;
  if (urgency === "overdue" && daysUntilDue !== null) {
    return { figure: `${Math.abs(daysUntilDue)}d`, caption: "late", tone: "late" };
  }
  if (urgency === "due_soon" && daysUntilDue !== null) {
    if (daysUntilDue === 0) return { figure: "Today", caption: "due", tone: "soon" };
    const day = dueAt ? Date.parse(dateOnly(dueAt)) : Number.NaN;
    const figure = Number.isNaN(day) ? `${daysUntilDue}d` : WEEKDAYS[new Date(day).getUTCDay()];
    return { figure, caption: "due", tone: "soon" };
  }
  if (daysUntilDue !== null) {
    return { figure: `${daysUntilDue}d`, caption: "to go", tone: "quiet" };
  }
  if (daysSinceRaised !== null && daysSinceRaised > 0) {
    const tone: OwedTone =
      daysSinceRaised >= STALE_ASK_DAYS
        ? "late"
        : daysSinceRaised >= AGEING_ASK_DAYS
          ? "ageing"
          : "quiet";
    return { figure: `${daysSinceRaised}d`, caption: "asked", tone };
  }
  return { figure: "New", caption: "today", tone: "quiet" };
}

/** True when this row is waiting on the user. */
export function hasOpenAction(fields: Pick<ApplicationActionFields, "action_needed">): boolean {
  return typeof fields.action_needed === "string" && fields.action_needed.trim().length > 0;
}

const URGENCY_RANK: Record<ActionUrgency, number> = { overdue: 0, due_soon: 1, open: 2 };

/**
 * Order open actions the way they should be worked: overdue first (most overdue at the top,
 * because the oldest is the likeliest to still be salvageable if acted on this minute), then by
 * soonest due date, then undated ones oldest-first so a long-ignored request rises rather than
 * sinking under newer dated noise.
 */
export function compareActionUrgency<T extends ApplicationActionFields>(
  a: T,
  b: T,
  nowIso: string
): number {
  const ra = describeActionUrgency(a, nowIso);
  const rb = describeActionUrgency(b, nowIso);

  const rankDiff = URGENCY_RANK[ra.urgency] - URGENCY_RANK[rb.urgency];
  if (rankDiff !== 0) return rankDiff;

  // Both dated: earliest due date first (which puts the most-overdue first inside `overdue`).
  if (ra.daysUntilDue !== null && rb.daysUntilDue !== null) {
    if (ra.daysUntilDue !== rb.daysUntilDue) return ra.daysUntilDue - rb.daysUntilDue;
  }

  // Both undated (or tied): the one asked for longest ago goes first.
  const sa = ra.daysSinceRaised ?? 0;
  const sb = rb.daysSinceRaised ?? 0;
  return sb - sa;
}

/** Sort a copy of `rows` into the order above. */
export function sortByActionUrgency<T extends ApplicationActionFields>(
  rows: T[],
  nowIso: string
): T[] {
  return [...rows].sort((a, b) => compareActionUrgency(a, b, nowIso));
}

/** The action half of a session's reading of one email. */
export interface ActionClassification {
  /** What the user must do, in one sentence, or null when the email asks nothing of them. */
  actionNeeded?: string | null;
  /** `yyyy-mm-dd` when the email states or implies a deadline. */
  actionDueAt?: string | null;
  /** True when this email discharges whatever was outstanding (a completion receipt, or a
   * rejection — a dead application owes nothing). */
  clearsAction?: boolean;
}

/**
 * Work out how one email changes an application's outstanding action, given what the row already
 * carries. Returns the columns to write, or null to leave the row untouched.
 *
 * The rules, in order:
 * - A terminal status clears the action outright. Nothing is owed on a rejected application, and
 *   leaving a stale "complete the assessment" on a dead row is worse than showing nothing.
 * - An explicit `clearsAction` clears it. This is the completion receipt discharging its invite.
 * - A re-sent reminder for the action already on the row refreshes nothing. Reminder mail
 *   routinely omits the deadline the first invitation stated ("as a reminder, complete the
 *   games") and overwriting a real due date with null would lose the only urgency signal there
 *   is. The `action_source_ref` stays pinned to whichever email stated the action first.
 * - Otherwise a stated action is written, replacing anything already there.
 */
export function deriveActionUpdate(
  classification: ActionClassification & { status?: string },
  existing: Pick<ApplicationActionFields, "action_needed" | "action_due_at" | "action_source_ref">,
  email: { id: string; date: string }
): ApplicationActionFields | null {
  const cleared: ApplicationActionFields = {
    action_needed: null,
    action_due_at: null,
    action_raised_at: null,
    action_source_ref: null,
  };

  if (classification.status === "rejected") {
    return hasOpenAction(existing) ? cleared : null;
  }

  if (classification.clearsAction) {
    return hasOpenAction(existing) ? cleared : null;
  }

  const wanted = classification.actionNeeded?.trim();
  if (!wanted) return null;

  // A reminder about the same thing: keep the original due date and the original source email.
  if (existing.action_needed && isSameAction(existing.action_needed, wanted)) {
    const dueAt = existing.action_due_at ?? classification.actionDueAt ?? null;
    if (dueAt === existing.action_due_at) return null;
    return {
      action_needed: existing.action_needed,
      action_due_at: dueAt,
      action_raised_at: email.date,
      action_source_ref: existing.action_source_ref,
    };
  }

  return {
    action_needed: wanted,
    action_due_at: classification.actionDueAt?.trim() || null,
    action_raised_at: email.date,
    action_source_ref: email.id,
  };
}

/** Two action sentences describe the same task. Deliberately crude — casing and punctuation
 * differ between an invitation and its reminder, but the wording of a task the session writes
 * twice for the same thing does not. */
export function isSameAction(a: string, b: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return key(a) === key(b);
}
