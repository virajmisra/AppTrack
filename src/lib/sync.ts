import "server-only";
import { loadSources } from "@/lib/sources";
import { fetchGreenhouseJobs } from "@/lib/greenhouse";
import { fetchLeverPostings } from "@/lib/lever";
import {
  fetchWorkdayDescription,
  searchWorkdayBoards,
  workdayBoardKey,
  workdayPostingsFrom,
  workdaySearchFor,
} from "@/lib/workday";
import { fetchAvaturePostings, fetchAvatureDescription } from "@/lib/avature";
import { fetchGithubFeedPostings } from "@/lib/github-feed";
import { resolveFeedShortlinks } from "@/lib/feed-shortlinks";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { NormalizedPosting } from "@/lib/postings";
import {
  extractDescriptionFromLeverRaw,
  extractDescriptionFromRawContent,
  fetchDescriptionText,
} from "@/lib/description";
import { detectEligibilitySignals, isEligibleFor } from "@/lib/eligibility";
import { extractPayRange } from "./pay";
import { extractCompanyPostedAt } from "./posted-date";
import { mapWithConcurrency } from "./concurrency";
import { loadRoleFamilies } from "./load-role-families";
import { matchingRoleFamilyIds } from "./role-families";

/** How long synced postings are trusted before the dashboard triggers a fresh sync on load. Adjust freely. */
export const STALE_SYNC_THRESHOLD_MS = 4 * 60 * 60 * 1000; // 4 hours

const LAST_SYNCED_AT_KEY = "last_synced_at";
const UPSERT_CHUNK_SIZE = 500;

/** Per-sync cap on eligibility checks — bounds how many external fetches (for github-feed
 * postings without a saved description) a single sync run can trigger. The ~1,700 postings
 * already active when this shipped backfill over several sync cycles rather than one slow run.
 *
 * Raised from 200 to 400 once the pool changes below and in `BOARD_CONCURRENCY` took a sync from
 * 231s to 139s, leaving room to spend. It is deliberately this number that grew and **not**
 * `ELIGIBILITY_CONCURRENCY`: the cap decides how long the pass runs, the width decides how hard it
 * hits the other end. Most of these rows are Workday detail reads, and Workday's CXS edge
 * rate-limits by caller (see `fetchPage`), so widening would raise the request *rate* against it
 * while doubling the cap only makes the same rate last longer.
 *
 * The backlog this drains is postings the sync has ingested but not yet read a description for.
 * It is unrelated to the research backlog behind `/api/research/gaps`, which counts companies
 * needing a reading pass and is drained by the `drain-research` skill. */
const ELIGIBILITY_BATCH_SIZE = 400;

/** Width of the enrichment pool. These are almost all external fetches — of one real 200-row
 * batch, 139 were Workday detail reads and 59 were GitHub-feed pages, leaving 2 that needed no
 * network at all — so the work is I/O and the width sets the wall clock.
 *
 * This pass used to be `chunk` + `Promise.all`, which is the same batch-waits-for-its-slowest
 * problem `mapWithConcurrency` was written to fix for boards, and it cost about as much here.
 * Measured over the exact 200 rows the next sync would take: median fetch 458 ms, p95 1.26 s, and
 * three fetches that ran the full 6-second `DETAIL_TIMEOUT_MS`. In batches that took 40.4 s;
 * replaying the same measured durations through a pool of the same width gives 16.7 s. The
 * timeouts are why the gap is so wide — each one held nine other rows for six seconds. */
const ELIGIBILITY_CONCURRENCY = 10;

/** How many boards are walked at once. Each one is a different employer's careers host, so this
 * does not concentrate load on any single site — the sequential page-walk *within* one board, and
 * the politeness argument behind it, are unchanged (see `workday.ts`).
 *
 * **16 is measured, not chosen.** The walk is pure I/O and its total cost is about 1,260
 * board-seconds, so the pool width sets the wall clock almost linearly until it reaches the
 * slowest single board (Walmart, 43s). Timing the real 382-board walk twice at each width gave
 * 189s and 185s at 8, 113.0s and 113.5s at 16, and 90s at 24.
 *
 * The ceiling is Workday's CXS edge, which rate-limits by caller rather than by tenant (see
 * `fetchPage`). Across two full runs at 16 — 3,896 requests — it returned no 429 at all. At 24 it
 * returned eleven. Those were all recovered by the retry, but a 429 that outlives its one retry
 * drops a board, and a dropped board looks exactly like a quiet one. So the gain from 24 is real
 * and is deliberately not taken: it buys 23 seconds by starting an argument with the rate limiter.
 *
 * Re-measure before raising this again rather than assuming the headroom scales. */
const BOARD_CONCURRENCY = 16;

/** How long after the run starts a new Workday batch may still begin. A batch that has begun can
 * take up to `CALL_TIMEOUT_MS` in `workday.ts` (100 seconds), and enrichment follows, all inside the
 * route's 300-second `maxDuration`. At ~55 seconds a batch, two in flight, this reaches about half
 * of the 13 batches per run, so every Workday board is walked at least every other run. */
const WORKDAY_BUDGET_MS = 120_000;

/** How long one sync may spend asking the vanshb03 shortener where its links go
 * (`feed-shortlinks.ts`). A link is resolved once and the answer kept on its row, so a normal run
 * asks only about the few dozen links new since the last one, in a second or two. The budget is for
 * a run that finds a backlog — the first after deploy, before `scripts/backfill-shortlinks.ts` has
 * run — which at about 150 ms a link and eight at a time clears roughly 1,300 links a run, and
 * leaves the rest as shortlinks for the next. It overlaps the Simplify download, which is the
 * slowest part of the feed step anyway. */
const SHORTLINK_BUDGET_MS = 25_000;

export interface SourceSyncResult {
  source: string;
  fetched: number;
  deactivated: number;
  /** Set when this one board failed. The sync carries on: see `syncBoard`. */
  error?: string;
}

export interface SyncSummary {
  synced_at: string;
  results: SourceSyncResult[];
  eligibility: { checked: number; ineligible: number; payFound: number };
  /** Boards that failed this run, for the caller to surface. Empty on a clean sync. */
  failures: { source: string; error: string }[];
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** A single upsert statement can't touch the same (source, company, external_id) row twice —
 * collapse same-key postings (e.g. one feed listing a job twice, or two feeds normalizing to
 * the same company + URL) before upserting. */
export function dedupeByConflictKey(postings: NormalizedPosting[]): NormalizedPosting[] {
  const byKey = new Map<string, NormalizedPosting>();
  for (const posting of postings) {
    byKey.set(`${posting.source}::${posting.company}::${posting.external_id}`, posting);
  }
  return [...byKey.values()];
}

/** Deliberately omits `pay_range_text` and `role_family_ids`: this upsert runs ON CONFLICT DO
 * UPDATE on every sync, so any column named here is overwritten every time. Both are derived from
 * the description during enrichment, which the adapters can't see at fetch time, so listing either
 * here would reset every enriched value on the next sync — pay to the adapter's null, and the
 * role-family match to whatever the title alone says, discarding the description's answer every
 * four hours. `enrichEligibility` is the only writer of both.
 *
 * `posted_at` *is* named here, because a new row has to get one, but what lands in the column is
 * not always what this payload carries: migration `0015` puts a trigger in front of the update
 * that keeps the earliest date the row has ever had, and never lets it pass `first_seen_at`.
 * Workday reads its date out of relative prose ("Posted Today"), so without that trigger this
 * upsert re-stamped the same posting with the sync clock every four hours and it never aged.
 *
 * `url` is overwritten every sync too, which is why a vanshb03 row's resolved destination has to be
 * handed back in on every pass: `resolveFeedShortlinks` reads it off the stored row before this
 * upsert runs, and a feed whose stored rows cannot be read is not upserted at all. */
export function toRow(posting: NormalizedPosting, syncStartedAt: string) {
  return {
    source: posting.source,
    company: posting.company,
    external_id: posting.external_id,
    title: posting.title,
    location: posting.location,
    department: posting.department,
    url: posting.url,
    posted_at: posting.posted_at,
    last_seen_at: syncStartedAt,
    is_active: true,
    raw: posting.raw,
  };
}

/** Best-effort eligibility enrichment: pulls a bounded batch of active postings that haven't
 * been checked yet, fetches/extracts each description, and records is_eligible. Runs after the
 * main sync and never throws — a partial or failed enrichment pass shouldn't fail a sync that
 * otherwise succeeded.
 *
 * Runs through `mapWithConcurrency` rather than fixed batches; see `ELIGIBILITY_CONCURRENCY`. The
 * counters below are incremented from concurrent callbacks, which is safe because there is one
 * thread here — the pool interleaves awaits, it does not run JavaScript in parallel. */
async function enrichEligibility(): Promise<{ checked: number; ineligible: number; payFound: number }> {
  const supabase = getSupabaseServerClient();

  const { data: candidates, error: fetchError } = await supabase
    .from("postings")
    .select("id, source, title, url, raw")
    .eq("is_active", true)
    .is("eligibility_checked_at", null)
    .limit(ELIGIBILITY_BATCH_SIZE);

  if (fetchError || !candidates || candidates.length === 0) {
    return { checked: 0, ineligible: 0, payFound: 0 };
  }

  return enrichRows(candidates as EnrichmentCandidate[]);
}

type EnrichmentCandidate = { id: string; source: string; title: string; url: string; raw: unknown };

/** Enriches exactly these postings, for a caller that needs the answer now rather than on the next
 * full sync: the feed poll (`feed-poll.ts`) judges a brand-new posting by its role families and
 * eligibility signals, which do not exist until this has run. Rows already enriched are skipped —
 * invariant 1 says an enriched row is never revisited, and this is not the place to start. */
export async function enrichPostingsById(ids: string[]): Promise<{ checked: number; ineligible: number; payFound: number }> {
  if (ids.length === 0) return { checked: 0, ineligible: 0, payFound: 0 };
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("postings")
    .select("id, source, title, url, raw")
    .in("id", ids)
    .is("eligibility_checked_at", null);
  if (error || !data || data.length === 0) return { checked: 0, ineligible: 0, payFound: 0 };
  return enrichRows(data as EnrichmentCandidate[]);
}

async function enrichRows(
  candidates: EnrichmentCandidate[]
): Promise<{ checked: number; ineligible: number; payFound: number }> {
  const supabase = getSupabaseServerClient();

  // Read once for the whole pass, not per row: `loadRoleFamilies` reads and parses a file from
  // disk, and the pool below runs 400 rows through it.
  const roleFamilies = await loadRoleFamilies();

  let ineligibleCount = 0;
  let payFoundCount = 0;
  const checkedAt = new Date().toISOString();

  await mapWithConcurrency(
    candidates,
    ELIGIBILITY_CONCURRENCY,
    async (row) => {
      try {
        const descriptionText =
          row.source === "greenhouse"
            ? extractDescriptionFromRawContent(row.raw)
            : row.source === "lever"
              ? extractDescriptionFromLeverRaw(row.raw)
              : // Workday needs its own fetch rather than the generic one: `row.url` is the SPA
                // page, whose HTML shell contains no description, so `fetchDescriptionText`
                // would record every Workday posting as unverifiable. The coordinates stamped
                // onto `raw` at fetch time are what make the JSON detail endpoint reachable.
                row.source === "workday"
                ? await fetchWorkdayDescription(row.raw)
                : // Avature server-renders its description into the page `row.url` already points
                  // at, so unlike Workday this is the same document the generic path would fetch.
                  // It still needs its own reader: the generic one strips the whole page, and an
                  // Avature portal's navigation menu names every discipline its employer hires for,
                  // which would match nearly every role family for every posting on the board.
                  row.source === "avature"
                  ? await fetchAvatureDescription(row.raw)
                  : await fetchDescriptionText(row.url);

        // Signals are what gets stored; `is_eligible` is derived from them for the default
        // profile and kept only so the 0005 partial index and the backfill script keep working.
        // The display layer reads the signals against each profile instead — see migration 0008.
        const signals = detectEligibilitySignals(descriptionText, row.title);
        const { eligible, reason } = isEligibleFor(signals);
        if (!eligible) ineligibleCount++;

        // Pay comes from the same text, so it is read here rather than at fetch time. This is
        // the only place GitHub-feed postings — the overwhelming majority of the feed — can get
        // it at all: their feed entry carries a URL and nothing else, so `github-feed.ts` has no
        // description to read and sets `pay_range_text: null`. Only written when something was
        // found, so an adapter that already supplied pay is never blanked.
        const payRangeText = extractPayRange(descriptionText);
        if (payRangeText) payFoundCount++;

        // Which disciplines this posting belongs to, cached here for the same reason pay is: this
        // is the one moment the description exists in memory, and the display path was paying
        // 6.3 MB of a 6.5 MB gzipped page load to re-read it (migration 0016). Matched against
        // the *whole*
        // taxonomy rather than any one profile, because `role-families.json` is shared config — so
        // one cached answer serves every viewer, who narrows it to their own families on read.
        //
        // Written unconditionally, including as `[]`. Unlike pay, an empty result is a real answer
        // ("no family claims this posting") and has to overwrite, or a row could never stop
        // matching a family the taxonomy no longer gives it.
        const roleFamilyIds = matchingRoleFamilyIds(row.title, descriptionText, roleFamilies);

        // The employer's own publication date, from the structured data on its job page. The
        // GitHub feeds only know when *they* listed a posting, which can be weeks after the
        // company did — see `posted-date.ts`. Only offered when found, and only ever able to move
        // the date earlier: migration 0015's trigger keeps the earliest `posted_at` on record.
        const companyPostedAt = extractCompanyPostedAt(descriptionText);

        await supabase
          .from("postings")
          .update({
            description_text: descriptionText,
            is_eligible: eligible,
            requires_clearance: signals.requiresClearance,
            requires_active_clearance: signals.requiresActiveClearance,
            graduate_only: signals.graduateOnly,
            new_grad_only: signals.newGradOnly,
            role_family_ids: roleFamilyIds,
            eligibility_checked_at: checkedAt,
            ...(payRangeText ? { pay_range_text: payRangeText } : {}),
            ...(companyPostedAt ? { posted_at: companyPostedAt } : {}),
          })
          .eq("id", row.id);

        if (!eligible) {
          console.log(`[eligibility] excluded posting ${row.id}: ${reason}`);
        }
      } catch {
        // Leave eligibility_checked_at unset so this row gets retried next sync rather than
        // silently marked as checked when the failure was ours (not a genuine unfetchable page).
      }
    }
  );

  return { checked: candidates.length, ineligible: ineligibleCount, payFound: payFoundCount };
}

export async function getLastSyncedAt(): Promise<string | null> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("app_meta")
    .select("value")
    .eq("key", LAST_SYNCED_AT_KEY)
    .maybeSingle();

  if (error || !data) return null;
  return (data.value as { at: string }).at ?? null;
}

export function isSyncStale(lastSyncedAt: string | null, now: Date = new Date()): boolean {
  if (!lastSyncedAt) return true;
  return now.getTime() - new Date(lastSyncedAt).getTime() > STALE_SYNC_THRESHOLD_MS;
}

/** Next throws tagged errors to drive rendering decisions (dynamic usage, redirect, notFound)
 * rather than to report failure. Any `catch` broad enough to wrap a fetch has to let these through,
 * or a page silently renders as static when it must not. Identified by `digest`, which is how Next
 * marks them; the string prefixes cover redirect/notFound alongside DYNAMIC_SERVER_USAGE. */
function isNextControlFlowError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("digest" in error)) return false;
  const digest = (error as { digest?: unknown }).digest;
  if (typeof digest !== "string") return false;
  return (
    digest === "DYNAMIC_SERVER_USAGE" ||
    digest === "NEXT_NOT_FOUND" ||
    digest.startsWith("NEXT_REDIRECT") ||
    digest.startsWith("BAILOUT_TO_CLIENT_SIDE_RENDERING")
  );
}

/** Fetches one token-addressed board and reconciles it: upsert what came back, then deactivate any
 * row for this company that this run did not re-see.
 *
 * Greenhouse, Lever and Workday are the same shape, and this used to be three copies of it. They
 * were merged when a single Truist 500 aborted an entire sync — every board behind it never ran.
 * That was survivable when the config held 31 boards on two providers we had hand-picked; it is
 * not survivable now that it holds third-party Workday tenants whose availability is nobody's
 * responsibility, and it would be much worse in a hosted deployment where one flaky employer would
 * stall every user's feed at once. So a board that throws is recorded and skipped rather than
 * taking down the run.
 *
 * A failed board is deliberately NOT deactivated: we did not learn that its postings are gone, only
 * that we could not reach it, and deactivating on a network blip would empty the feed of a real
 * employer. Its rows keep their old `last_seen_at` and come back on the next successful sync.
 *
 * Postings are deduped by conflict key first, because a single upsert statement cannot touch the
 * same (source, company, external_id) row twice — Workday lists one requisition once per location,
 * so Nationwide's board fails outright without it. */
async function syncBoard(
  source: "greenhouse" | "lever" | "workday" | "avature",
  company: string,
  syncStartedAt: string,
  fetchJobs: () => Promise<NormalizedPosting[]>
): Promise<SourceSyncResult> {
  const supabase = getSupabaseServerClient();
  const label = `${source}:${company}`;

  let jobs: NormalizedPosting[];
  try {
    jobs = dedupeByConflictKey(await fetchJobs());
  } catch (error) {
    // Next signals "this render must be dynamic" by throwing, and swallowing that would let a page
    // be prerendered as static when it isn't. It is control flow, not a board failure, so it has to
    // propagate — the `digest` check is how Next itself distinguishes these from real errors.
    if (isNextControlFlowError(error)) throw error;

    const message = error instanceof Error ? error.message : String(error);
    console.error(`[sync] ${label} failed: ${message}`);
    return { source: label, fetched: 0, deactivated: 0, error: message };
  }

  if (jobs.length > 0) {
    const { error: upsertError } = await supabase
      .from("postings")
      .upsert(
        jobs.map((job) => toRow(job, syncStartedAt)),
        { onConflict: "source,company,external_id" }
      );
    if (upsertError) {
      console.error(`[sync] ${label} upsert failed: ${upsertError.message}`);
      return { source: label, fetched: jobs.length, deactivated: 0, error: `Upsert failed: ${upsertError.message}` };
    }
  }

  const { data: deactivated, error: deactivateError } = await supabase
    .from("postings")
    .update({ is_active: false })
    .eq("source", source)
    .eq("company", company)
    .eq("is_active", true)
    .lt("last_seen_at", syncStartedAt)
    .select("id");

  if (deactivateError) {
    console.error(`[sync] ${label} deactivation failed: ${deactivateError.message}`);
    return { source: label, fetched: jobs.length, deactivated: 0, error: `Deactivation failed: ${deactivateError.message}` };
  }

  return { source: label, fetched: jobs.length, deactivated: deactivated?.length ?? 0 };
}

export async function runSync(): Promise<SyncSummary> {
  const sources = await loadSources();
  const supabase = getSupabaseServerClient();
  const results: SourceSyncResult[] = [];

  // Captured once, before any upserts: any active posting whose last_seen_at is still older
  // than this after the sync wasn't returned this run, so it's stale. Avoids building an
  // "external_id NOT IN (...)" list, which would blow past query-length limits for the
  // GitHub feeds (hundreds of long URLs).
  const syncStartedAt = new Date().toISOString();

  // Every board is an independent walk of somebody else's careers site, so the wall-clock cost of
  // doing them one after another was almost entirely waiting. That was affordable at 48 sources
  // and is not as the config grows to serve fields beyond software: the route has a hard
  // 300-second `maxDuration`, and the sequential loop was the whole budget. The pool keeps the
  // configured order in `results` — see `mapWithConcurrency`.
  //
  // Every Workday board is walked up front, in batched calls to the `workday-proxy` Edge Function
  // (see `searchWorkdayBoards`), while the other boards run in the pool below; each Workday entry
  // then waits on its own result. The Workday entries come after the others in the list, so their
  // pool slots never hold up a board that could run now. Never rejects: a board that could not be
  // walked comes back failed and `syncBoard` records it.
  //
  // Walked from Supabase, Workday is slower than it was from Vercel: one 20-board call measured
  // 55 seconds for 214 requests on 2026-12-03. So batches not started within `WORKDAY_BUDGET_MS`
  // are left for the next run (recorded as failed, so their rows are not deactivated), and each
  // run starts at a different batch.
  const workdayResults = searchWorkdayBoards(
    sources.workday.map((s) => workdaySearchFor(s)),
    { deadline: Date.now() + WORKDAY_BUDGET_MS, rotate: Math.floor(Date.now() / STALE_SYNC_THRESHOLD_MS) }
  );

  const boards: {
    source: "greenhouse" | "lever" | "workday" | "avature";
    name: string;
    fetch: () => Promise<NormalizedPosting[]>;
  }[] = [
    ...sources.greenhouse.map((s) => ({ source: "greenhouse" as const, name: s.name, fetch: () => fetchGreenhouseJobs(s) })),
    ...sources.lever.map((s) => ({ source: "lever" as const, name: s.name, fetch: () => fetchLeverPostings(s) })),
    ...sources.avature.map((s) => ({ source: "avature" as const, name: s.name, fetch: () => fetchAvaturePostings(s) })),
    ...sources.workday.map((s) => ({
      source: "workday" as const,
      name: s.name,
      fetch: async () => workdayPostingsFrom(s, (await workdayResults).get(workdayBoardKey(s))),
    })),
  ];

  results.push(
    ...(await mapWithConcurrency(boards, BOARD_CONCURRENCY, (board) =>
      syncBoard(board.source, board.name, syncStartedAt, board.fetch)
    ))
  );

  // GitHub feeds: companies are dynamic (thousands of them), so fetch+filter every configured
  // feed, upsert the combined set, then deactivate any source='github-feed' row not refreshed
  // in this run.
  // A feed that fails is recorded and skipped rather than aborting the run, the same rule
  // `syncBoard` applies to a board. Deactivation below is one statement across every feed's rows,
  // so it is skipped entirely when any feed failed: otherwise one list's outage would deactivate
  // every posting only that list carried.
  //
  // Shortlinks are resolved per feed, inside the same `try`: when the stored destinations cannot be
  // read, upserting that feed's shortlinks would overwrite them, so the feed counts as failed for
  // this run instead — not upserted, and no github-feed row deactivated.
  const feedFailures: SourceSyncResult[] = [];
  const githubPostingsRaw = (
    await mapWithConcurrency(sources.githubFeeds, BOARD_CONCURRENCY, async (source) => {
      try {
        const fetched = await fetchGithubFeedPostings(source);
        return (await resolveFeedShortlinks(fetched, { skipStoredRows: false, budgetMs: SHORTLINK_BUDGET_MS })).postings;
      } catch (error) {
        if (isNextControlFlowError(error)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[sync] github-feed:${source.name} failed: ${message}`);
        feedFailures.push({ source: `github-feed:${source.name}`, fetched: 0, deactivated: 0, error: message });
        return [];
      }
    })
  ).flat();
  results.push(...feedFailures);
  const githubPostings = dedupeByConflictKey(githubPostingsRaw);

  for (const batch of chunk(githubPostings, UPSERT_CHUNK_SIZE)) {
    const { error: upsertError } = await supabase
      .from("postings")
      .upsert(
        batch.map((posting) => toRow(posting, syncStartedAt)),
        { onConflict: "source,company,external_id" }
      );
    if (upsertError) {
      throw new Error(`Upsert failed for github-feed batch: ${upsertError.message}`);
    }
  }

  const { data: githubDeactivated, error: githubDeactivateError } =
    feedFailures.length > 0
      ? { data: [], error: null }
      : await supabase
          .from("postings")
          .update({ is_active: false })
          .eq("source", "github-feed")
          .eq("is_active", true)
          .lt("last_seen_at", syncStartedAt)
          .select("id");

  if (githubDeactivateError) {
    throw new Error(`Deactivation failed for github-feed: ${githubDeactivateError.message}`);
  }

  results.push({
    source: "github-feed",
    fetched: githubPostings.length,
    deactivated: githubDeactivated?.length ?? 0,
  });

  const { error: metaError } = await supabase
    .from("app_meta")
    .upsert({ key: LAST_SYNCED_AT_KEY, value: { at: syncStartedAt }, updated_at: syncStartedAt });
  if (metaError) {
    throw new Error(`Failed to record last_synced_at: ${metaError.message}`);
  }

  const eligibility = await enrichEligibility().catch(() => ({ checked: 0, ineligible: 0, payFound: 0 }));

  const failures = results
    .filter((result): result is SourceSyncResult & { error: string } => Boolean(result.error))
    .map(({ source, error }) => ({ source, error }));

  if (failures.length > 0) {
    console.warn(`[sync] completed with ${failures.length} failed board(s): ${failures.map((f) => f.source).join(", ")}`);
  }

  return { synced_at: syncStartedAt, results, eligibility, failures };
}
