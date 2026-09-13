import { redirect } from "next/navigation";
import { SyncButton } from "@/components/sync-button";
import { LastSynced } from "@/components/last-synced";
import { PostingsExplorer } from "@/components/postings-explorer";
import { getLastSyncedAt, isSyncStale, runSync } from "@/lib/sync";
import { loadVisiblePostings, postedTimestamp } from "@/lib/visible-postings";
import { getInterviewFit, loadInterviewFits, type InterviewFitIndex } from "@/lib/company-tier";
import { loadTopPicks } from "@/lib/load-top-picks";
import { getViewer, type Viewer } from "@/lib/auth";
import { getTopPick, type TopPickIndex } from "@/lib/top-picks";
import type { Posting, PostingRowData } from "@/types/database";

/** Explicit rather than inferred. This page reads the database and the clock, so Next was already
 * treating it as dynamic — but it discovered that by *attempting* a prerender, which runs
 * `ensureFreshData` at build time and fires a real HTTP request at every configured job board.
 * Declaring it here skips that entirely. `/applications` and `/research` already do the same. */
export const dynamic = "force-dynamic";

interface LoadedPostings {
  postings: PostingRowData[];
  /** How many of `postings` the user has hidden — drives the "Hidden" chip. */
  hiddenCount: number;
  /** Every active posting in the DB, matched or not — only the "none match your filters" empty
   * state below uses it; the explorer stopped showing a "N of M" line. */
  totalActiveCount: number;
  lastSyncedAt: string | null;
  syncError: string | null;
  /** Server clock at load time — seeds the client explorer's date bucketing so SSR and the
   * first client render agree before the browser's own clock takes over. */
  nowSeed: number;
}

/** Auto-refreshes postings from sources when the last sync is older than the staleness
 * threshold, so the feed doesn't silently go stale just because nobody clicked "Sync now". */
async function ensureFreshData(): Promise<{ lastSyncedAt: string | null; syncError: string | null }> {
  const lastSyncedAt = await getLastSyncedAt();
  if (!isSyncStale(lastSyncedAt)) {
    return { lastSyncedAt, syncError: null };
  }

  try {
    const summary = await runSync();
    return { lastSyncedAt: summary.synced_at, syncError: null };
  } catch (err) {
    // Don't let a broken source (e.g. one Greenhouse board 404ing) take down the whole
    // dashboard — fall back to whatever was last synced and surface the error instead.
    return { lastSyncedAt, syncError: err instanceof Error ? err.message : "Auto-sync failed" };
  }
}

/** Projects a full `Posting` down to the slim, serializable shape the client explorer needs.
 * The interview-fit tier and the top-pick mark are both resolved here so `company-tier.ts` and
 * `load-top-picks.ts` stay server-side. */
function toRowData(
  posting: Posting,
  hiddenPostingIds: Set<string>,
  fitIndex: InterviewFitIndex,
  topPicks: TopPickIndex
): PostingRowData {
  return {
    id: posting.id,
    company: posting.company,
    title: posting.title,
    url: posting.url,
    location: posting.location,
    payRangeText: posting.pay_range_text,
    postedTs: postedTimestamp(posting),
    approximate: posting.posted_at == null,
    interviewFit: getInterviewFit(posting.company, fitIndex),
    hidden: hiddenPostingIds.has(posting.id),
    topPick: getTopPick(posting, topPicks),
  };
}

async function loadActivePostings(viewer: Viewer): Promise<LoadedPostings | { setupError: string }> {
  try {
    const { lastSyncedAt, syncError } = await ensureFreshData();

    // The whole display-layer chain — target companies, technical roles, US-only locations,
    // already-applied matches, the recency window — lives in loadVisiblePostings so /api/shortlist
    // ranks exactly what this tab shows.
    const [{ postings, totalActiveCount, hiddenPostingIds }, fitIndex, topPicks] = await Promise.all([
      loadVisiblePostings(viewer.profile, viewer.userId),
      loadInterviewFits(),
      loadTopPicks(),
    ]);
    const fitPostings = postings.map((posting) => toRowData(posting, hiddenPostingIds, fitIndex, topPicks));

    // Hidden postings are deliberately still in this array, carrying `hidden: true`. The explorer
    // filters them out of the default view and can reveal them without a refetch; counting them
    // here is what the "Hidden N" chip reports.
    const hiddenCount = fitPostings.filter((posting) => posting.hidden).length;

    return {
      postings: fitPostings,
      hiddenCount,
      totalActiveCount,
      lastSyncedAt,
      syncError,
      nowSeed: Date.now(),
    };
  } catch (err) {
    return { setupError: err instanceof Error ? err.message : "Unknown setup error" };
  }
}

export default async function Home() {
  const viewer = await getViewer();

  // A signed-in user with no role families has not finished the survey, and their feed would be
  // empty for a reason nothing on the page explains. Send them to finish it instead.
  if (!viewer.onboarded) redirect("/onboarding");

  const result = await loadActivePostings(viewer);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Postings</h1>
        <div className="flex flex-col items-end gap-1">
          <SyncButton />
          {!("setupError" in result) && <LastSynced lastSyncedAt={result.lastSyncedAt} />}
        </div>
      </div>

      {"setupError" in result ? (
        <div className="rounded-lg border border-dashed p-6 text-sm">
          <p className="font-medium">Setup needed</p>
          <p className="mt-1 text-muted-foreground">{result.setupError}</p>
        </div>
      ) : (
        <>
          {result.syncError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
              <p className="font-medium">Auto-sync failed, showing last known data</p>
              <p className="mt-1 text-muted-foreground">{result.syncError}</p>
            </div>
          )}
          {result.postings.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              {result.totalActiveCount === 0 ? (
                <>
                  No postings yet. Click &quot;Sync now&quot; to pull the latest from the configured
                  companies in sources.json.
                </>
              ) : (
                <>
                  {result.totalActiveCount} active postings synced, but none match your target companies
                  or technical-role filters. Edit <code>target-companies.json</code> to adjust the
                  allowlist.
                </>
              )}
            </div>
          ) : (
            <PostingsExplorer
              postings={result.postings}
              hiddenCount={result.hiddenCount}
              nowSeed={result.nowSeed}
            />
          )}
        </>
      )}
    </div>
  );
}
