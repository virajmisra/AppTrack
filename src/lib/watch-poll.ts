import "server-only";
import type { GreenhouseSource, LeverSource, WorkdaySource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { fetchGreenhouseJobs, fetchGreenhouseListing } from "./greenhouse";
import { fetchLeverPostings } from "./lever";
import { searchWorkdayBoards, WATCH_MAX_PAGES, workdayPostingsFrom, workdaySearchFor, type WorkdayBoardResult } from "./workday";
import { getSupabaseServerClient } from "./supabase/server";
import { dedupeByConflictKey, toRow } from "./sync";
import { mapWithConcurrency } from "./concurrency";
import {
  orderByStaleness,
  pruneEvidence,
  recentPublishTime,
  watchBoardKey,
  watchSearchYears,
  workdayEvidence,
  type WatchProvider,
} from "./watch-evidence";

/**
 * The watch poll: every ten minutes, inside the feed poll, read the boards of the companies the
 * owner rates `ready_now` or `target` directly, insert anything new, and record **evidence** of
 * when each new posting went live. `feed-poll.ts` only notifies for a posting with evidence less
 * than an hour old — see the note at the top of `watch-evidence.ts` for why the feeds alone could
 * never meet that bar.
 *
 * Like the feed poll it is **insert-only** (`ON CONFLICT DO NOTHING`): it never deactivates a row,
 * never moves `last_seen_at` on an existing one, and never overwrites a column the full sync owns,
 * so it inherits none of the reasons the full sync cannot run often (invariant 14). What it does
 * cost is requests, so each provider is read the cheapest way that still dates a posting:
 *
 * - **Greenhouse**: the board listing without descriptions, whose `first_published` is the exact
 *   go-live time. The full board (`content=true`) is fetched only when something was published in
 *   the last few hours, which is rare.
 * - **Lever**: the board, whose `createdAt` is the exact go-live time.
 * - **Workday**: a search for the recruiting year ("2027"), one or two pages, keeping what the board
 *   dates today or yesterday. Every watched Workday board is walked in a handful of batched calls
 *   to the `workday-proxy` Edge Function (`searchWorkdayBoards`), which also stops after three 429s. Workday gives no time of day, so the evidence is the previous
 *   complete check of the same board: a posting stored after that check was not there at it. A
 *   check cut short by the page cap proves nothing about absence and is never used as that bound.
 */

const BOARD_CONCURRENCY = 8;
const BOARD_TIMEOUT_MS = 15_000;
const INSERT_CHUNK_SIZE = 500;


export interface WatchBoardState {
  /** Last check that answered, complete or not. Orders the next pass. */
  lastCheckedAt?: string;
  /** Last check that read every result. Only this bounds a Workday sighting: a check that stopped
   * at the page cap cannot say a posting was absent. */
  lastCompleteAt?: string;
  /** When that check finished, after its own inserts. A row first seen after this was stored by
   * something later than that check. */
  lastCompleteFinishedAt?: string;
  /** Cached Workday US country facet. Absent means not discovered yet; null means the board has none. */
  usFacet?: { parameter: string; id: string } | null;
  lastError?: string;
}

export interface WatchState {
  boards: Record<string, WatchBoardState>;
  /** Posting id -> the latest time the posting is known to have gone live after. */
  evidence: Record<string, string>;
}

export interface WatchSummary {
  watched: number;
  checked: number;
  failed: number;
  /** Boards left for the next poll because this one ran out of its time budget. */
  deferred: number;
  inserted: number;
  evidenced: number;
  skippedReason?: string;
}

type WatchBoard =
  | { provider: "greenhouse"; source: GreenhouseSource }
  | { provider: "lever"; source: LeverSource }
  | { provider: "workday"; source: WorkdaySource };

export function emptyWatchState(): WatchState {
  return { boards: {}, evidence: {} };
}

function keyOf(board: WatchBoard): string {
  return watchBoardKey(board.provider as WatchProvider, board.source as { boardToken?: string; tenant?: string; site?: string });
}

/** Insert-only write; returns how many rows were new. Shared with the feed half of the poll. */
export async function insertIfAbsent(postings: NormalizedPosting[], seenAt: string): Promise<number> {
  const supabase = getSupabaseServerClient();
  const rows = dedupeByConflictKey(postings);
  let inserted = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
    const { data, error } = await supabase
      .from("postings")
      .upsert(
        rows.slice(i, i + INSERT_CHUNK_SIZE).map((posting) => toRow(posting, seenAt)),
        { onConflict: "source,company,external_id", ignoreDuplicates: true }
      )
      .select("id");
    if (error) throw new Error(`Insert failed: ${error.message}`);
    inserted += data?.length ?? 0;
  }
  return inserted;
}

/** The stored rows for postings a check just saw, whether this poll inserted them or something
 * else (the full sync, an earlier poll) did. */
async function readStoredRows(
  source: NormalizedPosting["source"],
  company: string,
  externalIds: string[]
): Promise<{ id: string; external_id: string; first_seen_at: string }[]> {
  if (externalIds.length === 0) return [];
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("postings")
    .select("id, external_id, first_seen_at")
    .eq("source", source)
    .eq("company", company)
    .in("external_id", [...new Set(externalIds)])
    .order("id", { ascending: true })
    // A handful of postings published in the last few hours on one board; never near the cap.
    .range(0, 999);
  if (error) throw new Error(`Stored-row read failed: ${error.message}`);
  return data ?? [];
}

/** Checks one board. Returns new rows inserted and the evidence it found, or throws. */
async function checkBoard(
  board: WatchBoard,
  state: WatchBoardState,
  checkedAt: string,
  workdayResults: Promise<Map<string, WorkdayBoardResult>>
): Promise<{ inserted: number; evidence: Record<string, string>; complete: boolean; usFacet?: WatchBoardState["usFacet"] }> {
  const signal = AbortSignal.timeout(BOARD_TIMEOUT_MS);
  const now = new Date(checkedAt);
  const evidence: Record<string, string> = {};

  if (board.provider === "workday") {
    const result = (await workdayResults).get(keyOf(board));
    const postings = workdayPostingsFrom(board.source, result, now);
    const inserted = await insertIfAbsent(postings, checkedAt);
    const stored = await readStoredRows("workday", board.source.name, postings.map((p) => p.external_id));
    for (const row of stored) {
      const at = workdayEvidence(
        { startedAt: state.lastCompleteAt, finishedAt: state.lastCompleteFinishedAt },
        checkedAt,
        row.first_seen_at
      );
      if (at) evidence[row.id] = at;
    }
    // `workdayPostingsFrom` threw for a failed walk, so `result` is a successful one here.
    const walked = result as Extract<WorkdayBoardResult, { ok: true }>;
    return { inserted, evidence, complete: walked.complete, usFacet: walked.usFacet };
  }

  let recent: { posting: NormalizedPosting; publishedAt: string }[];
  if (board.provider === "greenhouse") {
    const listing = await fetchGreenhouseListing(board.source, signal);
    const recentIds = new Set(
      listing.filter((job) => recentPublishTime(job.first_published, now)).map((job) => String(job.id))
    );
    if (recentIds.size === 0) return { inserted: 0, evidence, complete: true };
    const full = await fetchGreenhouseJobs(board.source, signal);
    recent = full
      .filter((posting) => recentIds.has(posting.external_id))
      .flatMap((posting) => {
        const publishedAt = recentPublishTime((posting.raw as { first_published?: string | null }).first_published, now);
        return publishedAt ? [{ posting, publishedAt }] : [];
      });
  } else {
    const all = await fetchLeverPostings(board.source, signal);
    recent = all.flatMap((posting) => {
      const publishedAt = recentPublishTime(posting.posted_at, now);
      return publishedAt ? [{ posting, publishedAt }] : [];
    });
  }

  if (recent.length === 0) return { inserted: 0, evidence, complete: true };
  const inserted = await insertIfAbsent(recent.map((r) => r.posting), checkedAt);
  const publishedById = new Map(recent.map((r) => [r.posting.external_id, r.publishedAt]));
  const stored = await readStoredRows(board.provider, board.source.name, [...publishedById.keys()]);
  for (const row of stored) {
    const at = publishedById.get(row.external_id);
    if (at) evidence[row.id] = at;
  }
  return { inserted, evidence, complete: true };
}

/**
 * Runs one watch pass over `boards`, most-overdue first, until `budgetMs` is spent. Mutates and
 * returns `state`; the caller persists it with the rest of the feed poll's meta.
 */
export async function runWatchPoll(
  sources: { greenhouse: GreenhouseSource[]; lever: LeverSource[]; workday: WorkdaySource[] },
  state: WatchState,
  budgetMs: number
): Promise<{ summary: WatchSummary; state: WatchState }> {
  const startedAt = Date.now();
  const years = watchSearchYears(new Date(startedAt));
  const boards: WatchBoard[] = orderByStaleness(
    [
      ...sources.greenhouse.map((source) => ({ provider: "greenhouse" as const, source })),
      ...sources.lever.map((source) => ({ provider: "lever" as const, source })),
      ...sources.workday.map((source) => ({ provider: "workday" as const, source })),
    ],
    (board) => state.boards[keyOf(board)]?.lastCheckedAt
  );

  const summary: WatchSummary = { watched: boards.length, checked: 0, failed: 0, deferred: 0, inserted: 0, evidenced: 0 };

  // All Workday boards are walked up front, in batches, while the Greenhouse and Lever boards are
  // checked below. `workdayCheckedAt` is taken before any of those requests, so it is no later than
  // the moment each board was asked — the conservative side for evidence.
  const workdayCheckedAt = new Date().toISOString();
  const workdayResults = searchWorkdayBoards(
    boards.flatMap((board) =>
      board.provider === "workday"
        ? [
            workdaySearchFor(board.source, {
              searchTexts: years,
              usFacet: state.boards[keyOf(board)]?.usFacet,
              maxPages: WATCH_MAX_PAGES,
              recentOnly: true,
            }),
          ]
        : []
    )
  );

  // Greenhouse and Lever first: a Workday board's slot waits on the batch above, and should not
  // hold up a check that could run now.
  const ordered = [...boards.filter((b) => b.provider !== "workday"), ...boards.filter((b) => b.provider === "workday")];
  await mapWithConcurrency(ordered, BOARD_CONCURRENCY, async (board) => {
    // Workday boards are already being walked; the budget only bounds the per-board checks.
    if (board.provider !== "workday" && Date.now() - startedAt > budgetMs) {
      summary.deferred++;
      return;
    }
    const key = keyOf(board);
    const previous = state.boards[key] ?? {};
    const checkedAt = board.provider === "workday" ? workdayCheckedAt : new Date().toISOString();
    try {
      const result = await checkBoard(board, previous, checkedAt, workdayResults);
      // Taken after the check's own inserts, so a row this check stored is never "newer" than it.
      const finishedAt = new Date().toISOString();
      state.boards[key] = {
        lastCheckedAt: checkedAt,
        lastCompleteAt: result.complete ? checkedAt : previous.lastCompleteAt,
        lastCompleteFinishedAt: result.complete ? finishedAt : previous.lastCompleteFinishedAt,
        ...(board.provider === "workday" ? { usFacet: result.usFacet } : {}),
      };
      Object.assign(state.evidence, result.evidence);
      summary.checked++;
      summary.inserted += result.inserted;
      summary.evidenced += Object.keys(result.evidence).length;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // `lastCompleteAt` is kept: the last check that *answered* is what bounds the next sighting,
      // and `workdayEvidence` refuses a bound older than `MAX_CHECK_GAP_MS`. `lastCheckedAt` moves
      // on so one broken board cannot sit at the front of every pass.
      state.boards[key] = { ...previous, lastCheckedAt: checkedAt, lastError: message.slice(0, 200) };
      summary.failed++;
    }
  });

  // Boards that left the watchlist would otherwise sit in `app_meta` forever.
  const live = new Set(boards.map(keyOf));
  state.boards = Object.fromEntries(Object.entries(state.boards).filter(([key]) => live.has(key)));
  state.evidence = pruneEvidence(state.evidence);
  return { summary, state };
}
