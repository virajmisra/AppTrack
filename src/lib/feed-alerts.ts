/** Which newly seen postings are worth interrupting the owner for, and what the notification says.
 *
 * Pure and unit-tested. The server half — polling the feeds, enriching, running the owner's
 * display filters, sending — is `feed-poll.ts`. The explicit `.ts` extension on sibling imports is
 * required because these run under `node --test`.
 *
 * The bar is deliberately the owner's own judgement, never a new one: a posting alerts only when it
 * already survives `loadVisiblePostings` for the owner (target company, role family, eligibility,
 * US location, not applied, not a duplicate of a row seen earlier) **and** the owner's research
 * already rates its company `ready_now` or `target` for that role family, or a top-picks run has
 * already picked it. A posting from a company nobody has rated stays quiet: that is a research gap
 * for the hourly check to fill, not something worth a phone buzz.
 *
 * Alerts come in two kinds, and the notification says which (the owner asked for both on
 * 2026-12-03):
 *
 * - **Fresh**: the watch poll has evidence the posting went live within the last hour
 *   (`evidenceAt`, see `watch-evidence.ts`). This is the alert that lets the owner apply before
 *   everybody else, so it is always sent on its own, at the highest priority, and says how recent.
 * - **Late**: everything else that clears the bar — usually a posting first learned of through a
 *   GitHub feed, a median of four hours after it went live. Still worth knowing about, especially
 *   for the companies with no board AppTrack can watch, so it is sent, but labelled as late and at a
 *   lower priority.
 */
import { jobIdentityKey } from "./postings.ts";
import { normalizeCompanyName } from "./company-name.ts";
import { describeAge, isFreshEvidence } from "./watch-evidence.ts";
import type { InterviewFit } from "@/types/database";

/** The tiers worth a notification. `reach` and `unrated` are left out on purpose — a reach is not
 * something to drop everything for, and unrated means nobody has looked yet. */
export const ALERT_TIERS: readonly InterviewFit[] = ["ready_now", "target"];

/** More than this many alerts in one poll are folded into a single summary notification. A burst
 * that size is a new board landing, not one posting dropping, and ten buzzes in a row would teach
 * the owner to mute the topic. */
export const MAX_INDIVIDUAL_ALERTS = 4;

export interface AlertCandidate {
  id: string;
  company: string;
  title: string;
  url: string;
  location: string | null;
  payRangeText: string | null;
  firstSeenAt: string;
  interviewFit: InterviewFit;
  /** Set when a top-picks run already picked this posting. */
  topPickRank: number | null;
  /** The latest time the posting is known to have gone live after, from the watch poll. Null when
   * nothing dates it closely — every feed-only posting — and then the alert is a late one. */
  evidenceAt: string | null;
}

export interface PostingNotification {
  title: string;
  message: string;
  /** Opened when the notification is tapped. */
  click: string;
  /** ntfy's 1–5 scale. 4 is "high": it pierces Do Not Disturb on neither platform, but it does
   * make a sound and float the notification. */
  priority: number;
  tags: string[];
}

const TIER_RANK: Record<InterviewFit, number> = { ready_now: 0, target: 1, reach: 2, unrated: 3 };

const TIER_LABEL: Record<InterviewFit, string> = {
  ready_now: "Ready now",
  target: "Target",
  reach: "Reach",
  unrated: "Unrated",
};

/** Whether the watch poll proved this posting went live within the hour. */
export function isFreshAlert(candidate: Pick<AlertCandidate, "evidenceAt">, now: Date = new Date()): boolean {
  return isFreshEvidence(candidate.evidenceAt, now);
}

/** Whether a posting clears the bar described at the top of this file. */
export function isAlertWorthy(candidate: Pick<AlertCandidate, "interviewFit" | "topPickRank">): boolean {
  return candidate.topPickRank !== null || ALERT_TIERS.includes(candidate.interviewFit);
}

/** The identity keys of postings first seen after `sinceIso`, for matching against the deduped
 * visible feed. Matching by identity key rather than by id matters: `dedupePostings` prefers a
 * direct ATS row over the feed's row for the same job, so the visible survivor of a brand-new
 * Simplify listing can be a Greenhouse row with a different id. */
export function newIdentityKeys(rows: { url: string; first_seen_at: string }[], sinceIso: string): Set<string> {
  const since = new Date(sinceIso).getTime();
  return new Set(rows.filter((row) => new Date(row.first_seen_at).getTime() > since).map((row) => jobIdentityKey(row.url)));
}

/**
 * Whether a visible (deduped) row is a posting that has just dropped.
 *
 * The row must share an identity key with something first seen after the watermark, **and** must
 * itself have been first seen after it. The second half is what keeps a job already on the feed
 * from alerting: when Simplify lists a role the Greenhouse board had for a week, the visible
 * survivor is that week-old Greenhouse row, and the owner has already had a week to see it.
 *
 * That only works when the old row wins dedupe, and it does not always: between two feed rows the
 * one sorted first survives, and a new direct row always beats an old feed row. So `earliestSeen`
 * (`earliestSeenByIdentity` over the rows *before* dedupe) is checked as well — a job any row
 * carried before the watermark is not new, whichever row now stands for it. That is the case a
 * resolved vanshb03 shortlink creates every time it lands on a job Simplify already listed.
 */
export function isJustDropped(
  row: { url: string; first_seen_at: string },
  keys: Set<string>,
  sinceIso: string,
  earliestSeen?: ReadonlyMap<string, number>
): boolean {
  const key = jobIdentityKey(row.url);
  const since = new Date(sinceIso).getTime();
  if (!keys.has(key) || new Date(row.first_seen_at).getTime() <= since) return false;
  const firstSeen = earliestSeen?.get(key);
  return firstSeen === undefined || firstSeen > since;
}

/** Company and title, normalized. A second net under `isJustDropped`, for one job listed under two
 * URLs that share no identity key — two feeds pointing at different pages for the same job, or a
 * vanshb03 shortlink that could not be resolved. Replaying three real days alerted Paccar's Data
 * Scientist Intern twice before this existed. */
export function companyTitleKey(posting: { company: string; title: string }): string {
  return `${normalizeCompanyName(posting.company)} ${posting.title.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * The alert-worthy candidates, best first: fresh before late, then picked postings by rank, then
 * `ready_now` before `target`, then the newest. One alert per company and title, and none for a company and title
 * already in `alreadySeen` — the keys of visible postings first seen before this poll, so the
 * second feed picking up a job the first listed an hour ago does not buzz again.
 */
export function selectAlerts(
  candidates: AlertCandidate[],
  alreadySeen: Set<string> = new Set(),
  now: Date = new Date()
): AlertCandidate[] {
  const seen = new Set(alreadySeen);
  return rankAlerts(candidates.filter(isAlertWorthy), now).filter((candidate) => {
    const key = companyTitleKey(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function rankAlerts(candidates: AlertCandidate[], now: Date): AlertCandidate[] {
  return candidates.sort((a, b) => {
    const freshA = isFreshAlert(a, now) ? 0 : 1;
    const freshB = isFreshAlert(b, now) ? 0 : 1;
    if (freshA !== freshB) return freshA - freshB;
    const pickA = a.topPickRank ?? Number.POSITIVE_INFINITY;
    const pickB = b.topPickRank ?? Number.POSITIVE_INFINITY;
    if (pickA !== pickB) return pickA - pickB;
    if (TIER_RANK[a.interviewFit] !== TIER_RANK[b.interviewFit]) {
      return TIER_RANK[a.interviewFit] - TIER_RANK[b.interviewFit];
    }
    return new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime();
  });
}

function describe(candidate: AlertCandidate): string {
  const reason =
    candidate.topPickRank !== null ? `Top pick #${candidate.topPickRank}` : `${TIER_LABEL[candidate.interviewFit]} tier`;
  return [reason, candidate.location, candidate.payRangeText].filter(Boolean).join(" · ");
}

/**
 * The notifications to send for one poll.
 *
 * **Fresh** alerts each get their own notification, always, at priority 5, titled "Live now" and
 * saying how recently the posting went live — they are the reason the alerts exist, and folding one
 * into a summary would cost the minutes it is worth.
 *
 * **Late** alerts are labelled as such at priority 3, which makes no sound on most phones. Up to
 * `MAX_INDIVIDUAL_ALERTS` get one each; past that, one summary covers them, because a burst that
 * size is a list catching up, and ten buzzes in a row would teach the owner to mute the topic.
 *
 * Every individual notification taps straight through to the application page.
 */
export function buildNotifications(
  alerts: AlertCandidate[],
  appUrl: string | null,
  now: Date = new Date()
): PostingNotification[] {
  const fresh = alerts.filter((alert) => isFreshAlert(alert, now));
  const late = alerts.filter((alert) => !isFreshAlert(alert, now));

  const notifications: PostingNotification[] = fresh.map((alert) => ({
    title: `Live now: ${alert.company} — ${alert.title}`.slice(0, 250),
    message: `${describe(alert)}\nWent live within the last ${describeAge(alert.evidenceAt as string, now)}. Apply now, before most people see it.`,
    click: alert.url,
    priority: 5,
    tags: ["rotating_light", "briefcase"],
  }));

  if (late.length > 0 && late.length <= MAX_INDIVIDUAL_ALERTS) {
    notifications.push(
      ...late.map((alert) => ({
        title: `Late alert: ${alert.company} — ${alert.title}`.slice(0, 250),
        message: `${describe(alert)}\nFound through a shared list, probably hours after it went live. Still worth applying.`,
        click: alert.url,
        priority: 3,
        tags: ["hourglass", "briefcase"],
      }))
    );
  } else if (late.length > MAX_INDIVIDUAL_ALERTS) {
    const lines = late.slice(0, 10).map((alert) => `• ${alert.company} — ${alert.title} (${describe(alert)})`);
    if (late.length > 10) lines.push(`…and ${late.length - 10} more`);
    notifications.push({
      title: `${late.length} late alerts: postings found through shared lists`,
      message: lines.join("\n"),
      click: appUrl ?? late[0].url,
      priority: 3,
      tags: ["hourglass", "briefcase"],
    });
  }

  return notifications;
}
