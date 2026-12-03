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
 * On top of that bar, a posting alerts only with **evidence it went live within the last hour**
 * (`evidenceAt`, recorded by the watch poll — see `watch-evidence.ts`). The point of an alert is to
 * apply before everybody else, and a posting first learned of through a GitHub feed is a median of
 * four hours old by then. Those postings still land in the feed; they just do not buzz.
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
   * nothing dates it closely — every feed-only posting — and then it does not alert. */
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
 */
export function isJustDropped(
  row: { url: string; first_seen_at: string },
  keys: Set<string>,
  sinceIso: string
): boolean {
  return keys.has(jobIdentityKey(row.url)) && new Date(row.first_seen_at).getTime() > new Date(sinceIso).getTime();
}

/** Company and title, normalized. The two GitHub feeds list the same job under different URLs —
 * vanshb03 through its own link shortener — so `jobIdentityKey` cannot tell they are one posting,
 * and replaying three real days alerted Paccar's Data Scientist Intern twice. */
export function companyTitleKey(posting: { company: string; title: string }): string {
  return `${normalizeCompanyName(posting.company)} ${posting.title.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * The alert-worthy candidates with fresh evidence, best first: picked postings by rank, then `ready_now` before
 * `target`, then the newest. One alert per company and title, and none for a company and title
 * already in `alreadySeen` — the keys of visible postings first seen before this poll, so the
 * second feed picking up a job the first listed an hour ago does not buzz again.
 */
export function selectAlerts(
  candidates: AlertCandidate[],
  alreadySeen: Set<string> = new Set(),
  now: Date = new Date()
): AlertCandidate[] {
  const seen = new Set(alreadySeen);
  const eligible = candidates.filter((candidate) => isAlertWorthy(candidate) && isFreshEvidence(candidate.evidenceAt, now));
  return rankAlerts(eligible).filter((candidate) => {
    const key = companyTitleKey(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function rankAlerts(candidates: AlertCandidate[]): AlertCandidate[] {
  return candidates.sort((a, b) => {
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
 * Up to `MAX_INDIVIDUAL_ALERTS` postings get one notification each, tapping straight through to
 * the application page — the point is to apply early, so the tap should land where the applying
 * happens. Past that, one summary covers the lot and taps through to the Postings tab.
 */
export function buildNotifications(
  alerts: AlertCandidate[],
  appUrl: string | null,
  now: Date = new Date()
): PostingNotification[] {
  if (alerts.length === 0) return [];

  if (alerts.length <= MAX_INDIVIDUAL_ALERTS) {
    return alerts.map((alert) => ({
      title: `New: ${alert.company} — ${alert.title}`.slice(0, 250),
      message: `${describe(alert)}\n${
        alert.evidenceAt ? `Went live within the last ${describeAge(alert.evidenceAt, now)}.` : "Just dropped."
      } Apply now.`,
      click: alert.url,
      priority: alert.topPickRank !== null || alert.interviewFit === "ready_now" ? 5 : 4,
      tags: ["briefcase"],
    }));
  }

  const lines = alerts.slice(0, 10).map((alert) => `• ${alert.company} — ${alert.title} (${describe(alert)})`);
  if (alerts.length > 10) lines.push(`…and ${alerts.length - 10} more`);
  return [
    {
      title: `${alerts.length} new postings worth applying to early`,
      message: lines.join("\n"),
      click: appUrl ?? alerts[0].url,
      priority: 4,
      tags: ["briefcase"],
    },
  ];
}
