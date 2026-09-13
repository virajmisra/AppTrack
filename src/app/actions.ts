"use server";

import { revalidatePath } from "next/cache";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getViewer } from "@/lib/auth";

/** Postgres `undefined_column`, and PostgREST's schema-cache equivalent. Migrations here are run
 * by hand in the Supabase SQL Editor (see AGENTS.md), so "the column isn't there yet" is a real
 * state a user can land in — worth naming rather than surfacing a raw PostgREST message. */
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204", "42P01"]);

function describeError(error: { code?: string; message: string }): string {
  if (error.code && MISSING_COLUMN_CODES.has(error.code)) {
    return "Hiding postings needs the `posting_hides` table. Run supabase/migrations/0009_multi_user.sql in the Supabase SQL Editor.";
  }
  return error.message;
}

/** Hide a posting the user has decided not to apply to, so it stops coming back on every visit.
 *
 * Distinct from marking it applied: no `applications` row is created, nothing shows on the
 * Applications tab, and no status events are recorded. This is purely "stop showing me this".
 * Reversible via `unhidePosting` — the Postings tab keeps a "Show hidden" toggle rather than
 * making the decision permanent, since a posting dismissed in a scanning pass is easy to want
 * back.
 *
 * Written to `posting_hides` rather than to `postings.hidden_at` (migration 0005), because the
 * posting row is shared: a column on it would hide the posting from everyone. In single-user mode
 * there is no account to key the row to, so the old column is still used — see migration 0009. */
export async function hidePosting(postingId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();

  if (!userId) {
    const { error } = await supabase
      .from("postings")
      .update({ hidden_at: new Date().toISOString() })
      .eq("id", postingId)
      .is("hidden_at", null);
    if (error) throw new Error(describeError(error));
  } else {
    const { error } = await supabase
      .from("posting_hides")
      .upsert({ user_id: userId, posting_id: postingId }, { onConflict: "user_id,posting_id" });
    if (error) throw new Error(describeError(error));
  }

  revalidatePath("/");
}

/** Restore a hidden posting to the feed. Scoped to the caller: deleting by posting id alone would
 * let one user un-hide a posting on another user's behalf. */
export async function unhidePosting(postingId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();

  if (!userId) {
    const { error } = await supabase.from("postings").update({ hidden_at: null }).eq("id", postingId);
    if (error) throw new Error(describeError(error));
  } else {
    const { error } = await supabase
      .from("posting_hides")
      .delete()
      .eq("user_id", userId)
      .eq("posting_id", postingId);
    if (error) throw new Error(describeError(error));
  }

  revalidatePath("/");
}
