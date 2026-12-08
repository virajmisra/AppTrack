import "server-only";
import { loadSources, type GithubFeedSource } from "./sources";
import { fetchGithubFeedIfChanged } from "./github-feed";
import { resolveFeedShortlinks } from "./feed-shortlinks";
import { getSupabaseServerClient } from "./supabase/server";
import { enrichPostingsById } from "./sync";
import { getOwnerViewer } from "./auth";
import { loadVisiblePostings } from "./visible-postings";
import { getInterviewFit, loadResearchContext } from "./company-tier";
import { loadTopPicks } from "./load-top-picks";
import { getTopPick } from "./top-picks";
import { mapWithConcurrency } from "./concurrency";
import { fetchAllRows } from "./paginate";
import {
  ALERT_TIERS,
  buildNotifications,
  companyTitleKey,
  isFreshAlert,
  isJustDropped,
  newIdentityKeys,
  selectAlerts,
  type AlertCandidate,
} from "./feed-alerts";
import { isNotifyConfigured, sendNotifications } from "./notify";
import { emptyWatchState, insertIfAbsent, runWatchPoll, type WatchState, type WatchSummary } from "./watch-poll";
import { isFullSyncWindow, selectWatchBoards } from "./watch-evidence";

/**
 * The fast path for the GitHub feeds, and the one place new postings are turned into alerts.
 *
 * The full sync (`runSync`) runs every four hours because it walks 383 boards, and invariant 14
 * says that cadence only ever gets slower. The Simplify feed is different: it is one file, it
 * updates many times a day, and a posting in it is often hours old before any ATS board this repo
 * reads would show it. So this runs every ten minutes (migration 0021) and does three things:
 *
 *   1. A **conditional GET** of each feed. Most polls are a `304` with no body.
 *   2. When a feed changed, an **insert-only** write of its recent entries: `ON CONFLICT DO
 *      NOTHING`, so an existing row is never touched. That is what makes it safe to run alongside
 *      the full sync with no lock — it never deactivates, never moves `last_seen_at`, never
 *      overwrites a column the full sync owns. Removals still wait for the full sync. The
 *      vanshb03 shortlinks among the new entries are resolved first (`feed-shortlinks.ts`), so a
 *      new row carries the job's real URL from the moment it lands.
 *   3. The **watch poll** (`watch-poll.ts`): the boards of the companies the owner rates
 *      `ready_now` or `target` are read directly, new postings are inserted the same insert-only
 *      way, and each one's go-live time is recorded as evidence.
 *   4. Every active posting first seen since the last poll — from **any** source, so a new
 *      Greenhouse row the full sync just found alerts too — is enriched now, run through the
 *      owner's `loadVisiblePostings`, and notified when `feed-alerts.ts` says it is worth it —
 *      which now includes evidence that it went live within the last hour.
 *
 * The watermark (`alertedThrough`) only advances once the notifications are out, so a failed send
 * is retried on the next poll rather than lost.
 */

const META_KEY = "feed_poll";

/** Only entries the feed dated within this many days are offered to the insert. The feed file is
 * the whole season's history; offering all of it every time it changes would be thousands of
 * no-op conflicts per poll. A posting older than this is not "just dropped", and the full sync
 * still ingests it. */
const FRESH_ENTRY_DAYS = 7;

/** How many not-yet-enriched postings one poll will enrich. The full sync can land hundreds at once
 * when a board is added and enriches 400 itself at the end of its run; this only has to cover the
 * handful the feed poll inserted, plus any stragglers. Every candidate is still *judged* — a row
 * left unenriched is judged on its title, which is what the display layer does with it too. */
const MAX_ENRICH = 150;

/** How long one poll may spend on the watch boards. The route's ceiling is 120 seconds and a
 * changed Simplify feed is a 13 MB download plus enrichment, so the watch gets a bounded share;
 * boards it does not reach go first next time (`orderByStaleness`). */
const WATCH_BUDGET_MS = 60_000;

/** How long one poll may spend resolving vanshb03 shortlinks (`feed-shortlinks.ts`). A changed feed
 * usually adds a handful of links; any not reached are inserted as shortlinks and resolved by the
 * next full sync. */
const SHORTLINK_BUDGET_MS = 15_000;

interface FeedPollMeta {
  etags: Record<string, string>;
  /** `first_seen_at` of the newest posting already judged. Null before the first poll. */
  alertedThrough: string | null;
  watch: WatchState;
}

export interface FeedPollSummary {
  polled_at: string;
  feeds: { source: string; changed: boolean; inserted: number; error?: string }[];
  judged: number;
  /** `fresh` when the watch proved the posting went live within the hour; `late` otherwise. */
  alerts: { company: string; title: string; url: string; reason: string; kind: "fresh" | "late" }[];
  watch?: WatchSummary;
  notified: number;
  /** Why nothing was sent although there were alerts, when that is the case. */
  notifyNote?: string;
}

async function readMeta(): Promise<FeedPollMeta> {
  const supabase = getSupabaseServerClient();
  const { data } = await supabase.from("app_meta").select("value").eq("key", META_KEY).maybeSingle();
  const value = (data?.value ?? {}) as Partial<FeedPollMeta>;
  return {
    etags: value.etags ?? {},
    alertedThrough: value.alertedThrough ?? null,
    watch: { ...emptyWatchState(), ...(value.watch ?? {}) },
  };
}

async function writeMeta(meta: FeedPollMeta, at: string): Promise<void> {
  const supabase = getSupabaseServerClient();
  const { error } = await supabase.from("app_meta").upsert({ key: META_KEY, value: meta, updated_at: at });
  if (error) throw new Error(`Failed to record the feed poll: ${error.message}`);
}

async function insertNewFeedRows(
  feed: GithubFeedSource,
  etag: string | null
): Promise<{ changed: boolean; inserted: number; etag: string | null }> {
  const result = await fetchGithubFeedIfChanged(feed, etag);
  if (!result.postings) return { changed: false, inserted: 0, etag: result.etag };

  const cutoff = Date.now() - FRESH_ENTRY_DAYS * 24 * 60 * 60 * 1000;
  const fresh = result.postings.filter(
    (posting) => !posting.posted_at || new Date(posting.posted_at).getTime() >= cutoff
  );
  // Resolved before the insert, so a new vanshb03 row lands with the job's real URL and the alert
  // step can see it is a job already on the feed (`isJustDropped`). Only links with no row yet are
  // asked about: the write below never touches an existing row, so its URL would be discarded.
  const { postings: resolved } = await resolveFeedShortlinks(fresh, {
    skipStoredRows: true,
    budgetMs: SHORTLINK_BUDGET_MS,
  });
  const inserted = await insertIfAbsent(resolved, new Date().toISOString());
  return { changed: true, inserted, etag: result.etag };
}

export async function runFeedPoll(): Promise<FeedPollSummary> {
  const polledAt = new Date().toISOString();
  const meta = await readMeta();
  const sources = await loadSources();

  const feeds = await mapWithConcurrency(sources.githubFeeds, 2, async (feed) => {
    try {
      const outcome = await insertNewFeedRows(feed, meta.etags[feed.name] ?? null);
      if (outcome.etag) meta.etags[feed.name] = outcome.etag;
      return { source: feed.name, changed: outcome.changed, inserted: outcome.inserted };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[feed-poll] ${feed.name} failed: ${message}`);
      return { source: feed.name, changed: false, inserted: 0, error: message };
    }
  });

  const summary: FeedPollSummary = { polled_at: polledAt, feeds, judged: 0, alerts: [], notified: 0 };

  const owner = await getOwnerViewer();
  const research = owner ? await loadResearchContext(owner.userId, owner.profile.roleFamilyIds) : null;

  if (!owner || !research) {
    summary.watch = { watched: 0, checked: 0, failed: 0, deferred: 0, inserted: 0, evidenced: 0, skippedReason: "No owner." };
  } else if (isFullSyncWindow(new Date(polledAt))) {
    summary.watch = {
      watched: 0, checked: 0, failed: 0, deferred: 0, inserted: 0, evidenced: 0,
      skippedReason: "The four-hourly full sync is walking the boards; stepping aside for it.",
    };
  } else {
    const isTopTier = (company: string) =>
      ALERT_TIERS.includes(getInterviewFit(company, { tiers: research.tiers, familyIds: research.familyIds }));
    const watched = await runWatchPoll(
      {
        greenhouse: selectWatchBoards(sources.greenhouse, isTopTier),
        lever: selectWatchBoards(sources.lever, isTopTier),
        workday: selectWatchBoards(sources.workday, isTopTier),
      },
      meta.watch,
      WATCH_BUDGET_MS
    );
    meta.watch = watched.state;
    summary.watch = watched.summary;
  }

  // The first poll ever starts the clock rather than alerting on the season's whole backlog.
  if (!meta.alertedThrough) {
    await writeMeta({ ...meta, alertedThrough: polledAt }, polledAt);
    summary.notifyNote = "First poll: started the alert clock; nothing before now is alerted.";
    return summary;
  }

  const supabase = getSupabaseServerClient();
  // Read whole, paged (invariant 6), rather than capped: the full sync inserts 500 rows per
  // statement and they share one `first_seen_at`, so a count cap could cut a tie in half and the
  // `gt` on the next poll would skip the other half for good.
  const sinceIso = meta.alertedThrough;
  const { data: candidateRows, error: candidateError } = await fetchAllRows<{
    id: string;
    url: string;
    first_seen_at: string;
  }>((from, to) =>
    supabase
      .from("postings")
      .select("id, url, first_seen_at")
      .eq("is_active", true)
      .gt("first_seen_at", sinceIso)
      .order("first_seen_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (candidateError) throw new Error(`Candidate read failed: ${candidateError.message}`);

  const candidates = (candidateRows ?? []) as { id: string; url: string; first_seen_at: string }[];
  if (candidates.length === 0) {
    await writeMeta(meta, polledAt);
    return summary;
  }
  summary.judged = candidates.length;

  // Role families and eligibility signals are written by enrichment, and the owner's filters read
  // them, so a posting has to be enriched before it can be judged at all.
  await enrichPostingsById(candidates.slice(-MAX_ENRICH).map((row) => row.id)).catch(() => undefined);

  const newestJudged = candidates[candidates.length - 1].first_seen_at;
  if (!owner || !research) {
    summary.notifyNote = "No owner to judge for: OWNER_EMAIL is unset or names no account.";
    await writeMeta({ ...meta, alertedThrough: newestJudged }, polledAt);
    return summary;
  }

  const keys = newIdentityKeys(candidates, sinceIso);
  const [{ postings, hiddenPostingIds, roleFamilyIdsByPosting, firstSeenByIdentity }, topPicks] = await Promise.all([
    loadVisiblePostings(owner.profile, owner.userId, undefined, { firstSeenByIdentity: true }),
    loadTopPicks(owner.userId),
  ]);

  const alertCandidates: AlertCandidate[] = postings
    .filter((posting) => !hiddenPostingIds.has(posting.id))
    .filter((posting) => isJustDropped(posting, keys, sinceIso, firstSeenByIdentity))
    // A row first seen after the candidate read is next poll's, or the watermark would skip it.
    .filter((posting) => new Date(posting.first_seen_at).getTime() <= new Date(newestJudged).getTime())
    .map((posting) => {
      const familyIds = roleFamilyIdsByPosting.get(posting.id);
      return {
        id: posting.id,
        company: posting.company,
        title: posting.title,
        url: posting.url,
        location: posting.location,
        payRangeText: posting.pay_range_text,
        firstSeenAt: posting.first_seen_at,
        interviewFit: getInterviewFit(posting.company, {
          tiers: research.tiers,
          familyIds: familyIds?.length ? familyIds : research.familyIds,
        }),
        topPickRank: getTopPick(posting, topPicks)?.rank ?? null,
        evidenceAt: meta.watch.evidence[posting.id] ?? null,
      };
    });

  // Hidden rows count as seen too: hiding a job is having seen it.
  const sinceTs = new Date(sinceIso).getTime();
  const alreadySeen = new Set(
    postings.filter((posting) => new Date(posting.first_seen_at).getTime() <= sinceTs).map(companyTitleKey)
  );
  const now = new Date();
  const alerts = selectAlerts(alertCandidates, alreadySeen, now);
  summary.alerts = alerts.map((alert) => ({
    company: alert.company,
    title: alert.title,
    url: alert.url,
    reason: alert.topPickRank !== null ? `top pick #${alert.topPickRank}` : alert.interviewFit,
    kind: isFreshAlert(alert, now) ? "fresh" : "late",
  }));

  if (alerts.length > 0) {
    if (isNotifyConfigured()) {
      // Throws on a failed publish, which leaves the watermark where it was so the next poll retries.
      summary.notified = await sendNotifications(buildNotifications(alerts, process.env.APP_URL?.trim() || null, now));
    } else {
      summary.notifyNote = "NTFY_TOPIC is unset, so these alerts were recorded here but not sent.";
    }
  }

  await writeMeta({ ...meta, alertedThrough: newestJudged }, polledAt);
  return summary;
}
