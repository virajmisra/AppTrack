/** The pure half of the watch poll (`watch-poll.ts`): which boards to watch, what each check proves
 * about when a posting went live, and whether that is recent enough to buzz a phone for.
 *
 * Split out for invariant 12 — the fetch module imports `server-only`, which throws under
 * `node --test` — so the explicit `.ts` extensions on sibling imports are required.
 *
 * **Why this exists.** An alert is only worth anything if it arrives before everyone else has
 * applied. Measured on 2026-12-02 against Greenhouse's own `first_published`, the Simplify feed
 * listed a posting a median of 4.4 hours after it went live, and only 1 of 29 inside an hour, so an
 * alert driven by the feed is an alert about a job the rest of the applicant pool already saw. The
 * watch poll reads the owner's best-rated companies' boards directly every ten minutes, and an
 * alert now needs **evidence** that the posting went live within the last hour. A posting without
 * that evidence still lands in the feed; it just does not notify. */
import { normalizeCompanyName } from "./company-name.ts";

/** An alert is sent only while the posting is provably at most this old. */
export const MAX_ALERT_AGE_MS = 60 * 60 * 1000;

/** A Workday sighting proves "went live since the previous check" only when that previous check is
 * recent. Two polls ten minutes apart, or one skipped, fit easily; a board that failed for an hour
 * does not, because the posting could have gone up at any point in that hour. */
export const MAX_CHECK_GAP_MS = 45 * 60 * 1000;

/** Greenhouse and Lever postings published within this window are offered to the insert. Wider
 * than `MAX_ALERT_AGE_MS` so a board that was unreachable for a poll still lands its new rows, but
 * narrow enough that the insert never re-offers a whole board the full sync already owns. */
export const RECENT_PUBLISH_MS = 3 * 60 * 60 * 1000;

/** Evidence older than this is pruned from `app_meta`; it can no longer make anything alert. */
export const EVIDENCE_RETENTION_MS = 3 * 60 * 60 * 1000;

export type WatchProvider = "greenhouse" | "lever" | "workday";

/** Stable per-board key for the watch state in `app_meta`. */
export function watchBoardKey(
  provider: WatchProvider,
  board: { boardToken?: string; tenant?: string; site?: string }
): string {
  return provider === "workday" ? `workday:${board.tenant}/${board.site}` : `${provider}:${board.boardToken}`;
}

/**
 * The boards worth watching: those whose company the owner's research rates highly enough that a
 * new posting there would alert. Watching any other board would cost somebody else's careers site
 * a request every ten minutes for a posting that could never notify.
 *
 * `isTopTier` is the caller's `getInterviewFit(...)` check, passed in so this stays pure. Boards
 * are deduplicated by normalized company name only within a provider: a company with both a
 * Greenhouse and a Workday board is watched on both, because the two can carry different roles.
 */
export function selectWatchBoards<T extends { name: string }>(boards: readonly T[], isTopTier: (company: string) => boolean): T[] {
  const tierByKey = new Map<string, boolean>();
  return boards.filter((board) => {
    const key = normalizeCompanyName(board.name);
    if (!tierByKey.has(key)) tierByKey.set(key, isTopTier(board.name));
    return tierByKey.get(key) === true;
  });
}

/** Least-recently checked first, never-checked before anything. A poll that runs out of its time
 * budget therefore leaves the freshest boards for next time, and every board is reached in turn. */
export function orderByStaleness<T>(boards: readonly T[], lastCheckedAt: (board: T) => string | null | undefined): T[] {
  const at = (board: T) => {
    const value = lastCheckedAt(board);
    return value ? new Date(value).getTime() : Number.NEGATIVE_INFINITY;
  };
  return [...boards].sort((a, b) => at(a) - at(b));
}

/** The year tokens a Workday board is searched for.
 *
 * Workday's `searchText` is fuzzy and its results come back by relevance, not date, so "intern"
 * returns hundreds of results on a large board (Capital One: 1,222) with today's posting anywhere
 * among them. The recruiting year is a far narrower search — Capital One answers "2027" with 10 —
 * and real internship titles carry it ("Summer 2027 Software Engineering Internship"). From July
 * on, next summer is what is being recruited for; before July, this summer still is too. */
export function watchSearchYears(now: Date = new Date()): string[] {
  const year = now.getUTCFullYear();
  return now.getUTCMonth() >= 6 ? [String(year + 1)] : [String(year), String(year + 1)];
}

/** Whether the four-hourly full sync is likely walking the boards right now. The `apptrack-sync`
 * job fires at minute 17 of every fourth UTC hour (migration 0017) and Workday's CXS edge
 * rate-limits by caller, so a watch poll on top of it could cost the full sync a board — and a
 * board dropped for a 429 looks exactly like a quiet one. The watch steps aside for that window. */
export function isFullSyncWindow(now: Date = new Date()): boolean {
  return now.getUTCHours() % 4 === 0 && now.getUTCMinutes() >= 15 && now.getUTCMinutes() < 30;
}

/** Workday only says "Posted Today" or "Posted Yesterday", in the tenant's time zone. Either is
 * consistent with a posting that went live minutes ago; anything older is a posting that only
 * just started matching the search, not one that just dropped. */
export function isRecentWorkdayPostedOn(postedOn: string | null | undefined): boolean {
  if (!postedOn) return false;
  return /\b(today|yesterday)\b/i.test(postedOn);
}

/** A timestamp from the board itself — Greenhouse `first_published`, Lever `createdAt` — is direct
 * evidence of when a posting went live. Returned as ISO, or null when absent, unparseable, in the
 * future by more than a few minutes, or older than `RECENT_PUBLISH_MS`. */
export function recentPublishTime(value: string | number | null | undefined, now: Date = new Date()): string | null {
  if (value === null || value === undefined || value === "") return null;
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return null;
  const age = now.getTime() - at;
  if (age < -5 * 60 * 1000 || age > RECENT_PUBLISH_MS) return null;
  return new Date(Math.min(at, now.getTime())).toISOString();
}

/**
 * What one Workday sighting proves. A posting this check sees, whose row was first stored *after*
 * the board's previous successful check, was not there at that check — had it been, that check
 * would have stored it. So it went live after `previousOkAt`, and that time is the evidence.
 *
 * Returns null when there was no previous check, or it was too long ago to bound anything.
 */
export function workdayEvidence(
  previous: { startedAt?: string | null; finishedAt?: string | null },
  checkedAt: string,
  rowFirstSeenAt: string
): string | null {
  if (!previous.startedAt || !previous.finishedAt) return null;
  const started = new Date(previous.startedAt).getTime();
  // The row must postdate the previous check's *end*: that check stores what it sees, so a row it
  // stored itself is first seen after it started and must not count as having appeared since.
  if (new Date(rowFirstSeenAt).getTime() <= new Date(previous.finishedAt).getTime()) return null;
  if (new Date(checkedAt).getTime() - started > MAX_CHECK_GAP_MS) return null;
  // The posting was absent when the previous check asked, which is no earlier than its start.
  return new Date(started).toISOString();
}

/** Whether evidence still puts a posting inside the alert window. */
export function isFreshEvidence(evidenceAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!evidenceAt) return false;
  const age = now.getTime() - new Date(evidenceAt).getTime();
  return Number.isFinite(age) && age <= MAX_ALERT_AGE_MS;
}

/** Drops evidence that can no longer make anything alert, so `app_meta` stays small. */
export function pruneEvidence(evidence: Record<string, string>, now: Date = new Date()): Record<string, string> {
  const cutoff = now.getTime() - EVIDENCE_RETENTION_MS;
  return Object.fromEntries(Object.entries(evidence).filter(([, at]) => new Date(at).getTime() >= cutoff));
}

/** "12 min ago", for the notification body. Rounded up to the minute so it never undersells. */
export function describeAge(evidenceAt: string, now: Date = new Date()): string {
  const minutes = Math.max(1, Math.ceil((now.getTime() - new Date(evidenceAt).getTime()) / 60_000));
  return `${minutes} min`;
}
