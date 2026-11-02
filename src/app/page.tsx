import Link from "next/link";
import { redirect } from "next/navigation";
import { LastSynced } from "@/components/last-synced";
import { PageHeader } from "@/components/ui/page-header";
import { PostingsExplorer } from "@/components/postings-explorer";
import { getLastSyncedAt } from "@/lib/sync";
import { isSyncOnSchedule } from "@/lib/format";
import { loadVisiblePostings, postedTimestamp, MAX_POSTING_AGE_DAYS } from "@/lib/visible-postings";
import { getInterviewFit, loadResearchContext, type ResearchContext } from "@/lib/company-tier";
import { loadTopPicks } from "@/lib/load-top-picks";
import { getViewer, type Viewer } from "@/lib/auth";
import { getTopPick, type TopPickIndex } from "@/lib/top-picks";
import type { PostingRowData, VisiblePosting } from "@/types/database";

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
  /** The scheduled sync has not run recently. Shown as a note rather than fixed inline. */
  stale: boolean;
  /** Server clock at load time — seeds the client explorer's date bucketing so SSR and the
   * first client render agree before the browser's own clock takes over. */
  nowSeed: number;
}

/** Query param that overrides the viewer's stored `defaultPostingWindowDays` for one load,
 * without changing the stored preference — the account page is where that changes for good. */
const SHOW_ALL_PARAM = "all";

/** Reports how fresh the feed is. It no longer *makes* it fresh.
 *
 * This used to run the sync inline when the data was older than the staleness threshold, which was
 * reasonable for one person on one laptop and is wrong now for two separate reasons. A full sync
 * takes about 150 seconds, so whoever happened to load the page first paid for it with a blank
 * screen; and with several users, several of them load a stale page at once and each starts their
 * own sync against the same boards. Syncing is now a scheduled job (see vercel.json) plus the
 * manual "Sync now" button, and the page only says when it last happened. */
async function readFreshness(): Promise<{ lastSyncedAt: string | null; stale: boolean }> {
  const lastSyncedAt = await getLastSyncedAt();
  // The same window the header pill colours itself by, so the banner and the pill never disagree.
  return { lastSyncedAt, stale: !isSyncOnSchedule(lastSyncedAt, Date.now()) };
}

/** Projects a full `Posting` down to the slim, serializable shape the client explorer needs.
 * The interview-fit tier and the top-pick mark are both resolved here so `company-tier.ts` and
 * `load-top-picks.ts` stay server-side.
 *
 * The tier is resolved against the families *this posting* matched rather than against the whole
 * profile, so someone searching in both supply chain and business sees each row rated for what it
 * actually is. An empty match falls back to the profile, which only happens for a posting the
 * filters let through on the company allowlist alone. */
function toRowData(
  posting: VisiblePosting,
  hiddenPostingIds: Set<string>,
  research: ResearchContext,
  roleFamilyIds: string[] | undefined,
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
    interviewFit: getInterviewFit(posting.company, {
      tiers: research.tiers,
      familyIds: roleFamilyIds?.length ? roleFamilyIds : research.familyIds,
    }),
    roleFamily: roleFamilyIds?.[0] ?? null,
    hidden: hiddenPostingIds.has(posting.id),
    topPick: getTopPick(posting, topPicks),
  };
}

async function loadActivePostings(
  viewer: Viewer,
  windowDays: number
): Promise<LoadedPostings | { setupError: string }> {
  try {
    const { lastSyncedAt, stale } = await readFreshness();

    // The whole display-layer chain — target companies, technical roles, US-only locations,
    // already-applied matches, the recency window — lives in loadVisiblePostings so /api/shortlist
    // ranks exactly what this tab shows.
    const [
      { postings, totalActiveCount, hiddenPostingIds, roleFamilyIdsByPosting },
      research,
      topPicks,
    ] = await Promise.all([
      loadVisiblePostings(viewer.profile, viewer.userId, windowDays),
      loadResearchContext(viewer.userId, viewer.profile.roleFamilyIds),
      loadTopPicks(viewer.userId),
    ]);
    const fitPostings = postings.map((posting) =>
      toRowData(posting, hiddenPostingIds, research, roleFamilyIdsByPosting.get(posting.id), topPicks)
    );

    // Hidden postings are deliberately still in this array, carrying `hidden: true`. The explorer
    // filters them out of the default view and can reveal them without a refetch; counting them
    // here is what the "Hidden N" chip reports.
    const hiddenCount = fitPostings.filter((posting) => posting.hidden).length;

    return {
      postings: fitPostings,
      hiddenCount,
      totalActiveCount,
      lastSyncedAt,
      stale,
      nowSeed: Date.now(),
    };
  } catch (err) {
    return { setupError: err instanceof Error ? err.message : "Unknown setup error" };
  }
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const viewer = await getViewer();

  // A signed-in user with no role families has not finished the survey, and their feed would be
  // empty for a reason nothing on the page explains. Send them to finish it instead.
  if (!viewer.onboarded) redirect("/onboarding");

  const showingAll = (await searchParams).window === SHOW_ALL_PARAM;
  const defaultWindowDays = viewer.profile.defaultPostingWindowDays;
  // A default already set to the full window has nothing to narrow, so there is no "show all" to
  // offer — showingAll only ever widens back up to MAX_POSTING_AGE_DAYS, never past it.
  const windowDays = showingAll ? MAX_POSTING_AGE_DAYS : defaultWindowDays;

  const result = await loadActivePostings(viewer, windowDays);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <PageHeader
        title="Postings"
        /* Syncing is a scheduled job, not something a reader triggers — see the note on
           `/api/sync`. All that belongs here is when it last ran. */
        meta={!("setupError" in result) && <LastSynced lastSyncedAt={result.lastSyncedAt} />}
        description={
          /* Only worth a line when the default actually narrows the 30-day window — a default of
             30 has nothing to toggle to. */
          !("setupError" in result) && defaultWindowDays < MAX_POSTING_AGE_DAYS ? (
            showingAll ? (
              <>
                Showing every posting from the last {MAX_POSTING_AGE_DAYS} days.{" "}
                <Link href="/" className="underline underline-offset-4 hover:text-foreground">
                  Show the last {defaultWindowDays} days only
                </Link>
              </>
            ) : (
              <>
                Showing postings from the last {defaultWindowDays} days.{" "}
                <Link
                  href={`/?window=${SHOW_ALL_PARAM}`}
                  className="underline underline-offset-4 hover:text-foreground"
                >
                  Show all (up to {MAX_POSTING_AGE_DAYS} days) — this takes longer
                </Link>
              </>
            )
          ) : null
        }
      />

      {"setupError" in result ? (
        <div className="rounded-lg border border-dashed p-6 text-sm">
          <p className="font-medium">Setup needed</p>
          <p className="mt-1 text-muted-foreground">{result.setupError}</p>
        </div>
      ) : (
        <>
          {result.stale && (
            /* Neutral: there is nothing for the reader to do about it, and orange means "you owe
               this". The pill in the header already turns orange when the sync is late. */
            <div className="rounded-lg border bg-card p-4 text-sm">
              <p className="font-medium">These postings may be out of date</p>
              <p className="mt-1 text-muted-foreground">
                The scheduled sync has not run in the last few hours. It runs every four hours on its
                own, so there is nothing to do here — check back after the next run.
              </p>
            </div>
          )}
          {result.postings.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              {result.totalActiveCount === 0 ? (
                windowDays < MAX_POSTING_AGE_DAYS ? (
                  <>
                    No postings synced in the last {windowDays} days.{" "}
                    <Link
                      href={`/?window=${SHOW_ALL_PARAM}`}
                      className="underline underline-offset-4 hover:text-foreground"
                    >
                      Show all (up to {MAX_POSTING_AGE_DAYS} days)
                    </Link>
                    , or wait for the next scheduled sync (every four hours).
                  </>
                ) : (
                  <>
                    No postings yet. The scheduled sync (every four hours) pulls them from the
                    companies configured in sources.json.
                  </>
                )
              ) : (
                <>
                  {result.totalActiveCount} active postings synced
                  {windowDays < MAX_POSTING_AGE_DAYS ? ` in the last ${windowDays} days` : ""}, but none
                  match your target companies or technical-role filters. Edit{" "}
                  <code>target-companies.json</code> to adjust the allowlist.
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
