import "server-only";
import type { NormalizedPosting } from "./postings";
import { getSupabaseServerClient } from "./supabase/server";
import { fetchAllRows } from "./paginate";
import { mapWithConcurrency } from "./concurrency";
import {
  applyResolvedUrls,
  isShortlink,
  planShortlinkResolution,
  resolveShortlinks,
  type StoredFeedRow,
} from "./shortlinks";

/** The database half of shortlink resolution; the pure half, and why it exists, is `shortlinks.ts`. */

/** How many requests to the shortener at once. It is one small site, not an employer's board. */
const RESOLVE_CONCURRENCY = 8;

/** External ids per `in.(...)` filter. A shortlink is about 45 characters once encoded, so this
 * keeps each request URL near 4.5 kB, well under what PostgREST's gateway accepts. */
const LOOKUP_CHUNK = 100;

export interface ShortlinkStats {
  shortlinks: number;
  /** Answered by a row that already held the destination. */
  reused: number;
  resolved: number;
  failed: number;
  /** Left for a later run because the time budget ran out. */
  deferred: number;
}

/**
 * Replaces each shortlink `url` in `postings` with the job page it redirects to.
 *
 * The full sync calls this with `skipStoredRows: false`. Its upsert writes `url` on every row it
 * sees, so a stored row that already holds a destination must be handed that destination back, or
 * every sync would overwrite it with the shortlink again. The feed poll passes `true`: it is
 * insert-only, so only links with no row yet are worth a request.
 *
 * Throws when the stored rows cannot be read. Carrying on without them would send shortlinks
 * through the full sync's upsert over URLs already resolved, so both callers treat the throw as
 * that feed failing for this run — which they already know how to survive.
 */
export async function resolveFeedShortlinks(
  postings: NormalizedPosting[],
  options: { skipStoredRows: boolean; budgetMs: number }
): Promise<{ postings: NormalizedPosting[]; stats: ShortlinkStats }> {
  const linked = postings.filter((posting) => isShortlink(posting.url));
  const stats: ShortlinkStats = { shortlinks: linked.length, reused: 0, resolved: 0, failed: 0, deferred: 0 };
  if (linked.length === 0) return { postings, stats };

  const stored = await readStoredFeedRows(linked.map((posting) => posting.external_id));
  const { known, toResolve } = planShortlinkResolution(linked, stored, options.skipStoredRows);
  const outcome = await resolveShortlinks(toResolve, {
    concurrency: RESOLVE_CONCURRENCY,
    deadline: Date.now() + options.budgetMs,
  });

  stats.reused = linked.filter((posting) => known.has(posting.external_id)).length;
  stats.resolved = outcome.resolved.size;
  stats.failed = outcome.failed.length;
  stats.deferred = outcome.skipped.length;
  if (stats.failed > 0 || stats.deferred > 0) {
    console.warn(
      `[shortlinks] resolved ${stats.resolved}, reused ${stats.reused}; ${stats.failed} failed and ${stats.deferred} deferred keep their shortlink`
    );
  }

  return { postings: applyResolvedUrls(postings, known, outcome.resolved), stats };
}

/** Every stored GitHub-feed row carrying one of these external ids, whatever its company. Paged
 * (invariant 6) even though a chunk of 100 ids is far from 1,000 rows: one id can sit under several
 * company spellings, and a truncated read here would look exactly like a complete one. */
async function readStoredFeedRows(externalIds: string[]): Promise<StoredFeedRow[]> {
  const supabase = getSupabaseServerClient();
  const ids = [...new Set(externalIds)];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) chunks.push(ids.slice(i, i + LOOKUP_CHUNK));

  const pages = await mapWithConcurrency(chunks, 4, async (chunk) => {
    const { data, error } = await fetchAllRows<StoredFeedRow>((from, to) =>
      supabase
        .from("postings")
        .select("company, external_id, url")
        .eq("source", "github-feed")
        .in("external_id", chunk)
        .order("id", { ascending: true })
        .range(from, to)
    );
    if (error) throw new Error(`Stored shortlink read failed: ${error.message}`);
    return data ?? [];
  });
  return pages.flat();
}
