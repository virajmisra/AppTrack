import "server-only";
import { getSupabaseServiceClient } from "./supabase/server";
import { buildTopPickIndex, type TopPickIndex, type TopPicksFile } from "./top-picks";

/**
 * Reads and writes the picks in `user_top_picks`, which is where they live as of migration 0012.
 *
 * They used to be `top-picks.json` at the repo root, read from `process.cwd()`. That file is
 * gitignored, so the deployment never had one and no purple row ever appeared — and the deeper
 * problem was that the `top-picks` skill writes its answer to whichever machine ran it, so even a
 * run pointed at the hosted app left the answer on a laptop the deployment could not read. A
 * per-user row fixes both: the skill posts its judgement to `PUT /api/top-picks` as the user it
 * holds a token for, and the Postings tab reads that user's row back.
 *
 * Split from the pure `top-picks.ts` because `server-only` throws under `node --test`, so the
 * parsing and matching the tests cover cannot sit behind it — the same split as
 * `company-research.ts` / `company-tier.ts`.
 *
 * `userId` is null in single-user mode, which is why migration 0012 had to make the column
 * nullable: with the primary key 0009 gave it there was nowhere to put a local run's picks.
 */

interface TopPicksRow {
  payload: unknown;
  generated_at: string | null;
}

/** The stored picks as written, or null when this user has never run the skill — which is the
 * normal starting state rather than an error. */
export async function readTopPicks(
  userId: string | null
): Promise<{ payload: Partial<TopPicksFile> | null; generatedAt: string | null }> {
  const supabase = getSupabaseServiceClient();

  // Null is a real value in this column, not a missing one, so the filter is `.is()` rather than
  // `.eq()` — which would match nothing.
  const select = supabase.from("user_top_picks").select("payload, generated_at");
  const { data, error } = await (userId === null
    ? select.is("user_id", null)
    : select.eq("user_id", userId)
  ).maybeSingle();

  if (error) throw new Error(`Could not read top picks: ${error.message}`);

  const row = data as TopPicksRow | null;
  if (!row?.payload || typeof row.payload !== "object") return { payload: null, generatedAt: null };

  return { payload: row.payload as Partial<TopPicksFile>, generatedAt: row.generated_at };
}

/**
 * Builds the lookup a posting row uses.
 *
 * A read failure yields an empty index rather than throwing, for the same reason the missing file
 * used to: no picks simply means no purple rows, and a transient database error should not take
 * the Postings tab down with it.
 */
export async function loadTopPicks(userId: string | null): Promise<TopPickIndex> {
  try {
    const { payload } = await readTopPicks(userId);
    return buildTopPickIndex(payload);
  } catch (err) {
    console.error(`[top-picks] could not load picks: ${err instanceof Error ? err.message : err}`);
    return buildTopPickIndex(null);
  }
}

/**
 * Replaces this user's picks outright.
 *
 * Whole-payload replacement rather than a merge, because a pick that is no longer in the top five
 * must stop being purple — the same reason the skill was always told to write the whole file
 * rather than append to it.
 *
 * Written as update-then-insert rather than an upsert. PostgREST infers the conflict target from a
 * unique index, and the index here is `(user_id) nulls not distinct` — which does the right thing
 * in Postgres but relies on inference behaviour around a null key that is not worth betting the
 * skill's only write path on.
 */
export async function saveTopPicks(userId: string | null, payload: TopPicksFile): Promise<void> {
  const supabase = getSupabaseServiceClient();
  const generatedAt = new Date().toISOString();

  const update = supabase.from("user_top_picks").update({ payload, generated_at: generatedAt });
  const { data: updated, error: updateError } = await (userId === null
    ? update.is("user_id", null)
    : update.eq("user_id", userId)
  ).select("user_id");

  if (updateError) throw new Error(`Could not save top picks: ${updateError.message}`);
  if (updated && updated.length > 0) return;

  const { error: insertError } = await supabase
    .from("user_top_picks")
    .insert({ user_id: userId, payload, generated_at: generatedAt });

  if (insertError) throw new Error(`Could not save top picks: ${insertError.message}`);
}
