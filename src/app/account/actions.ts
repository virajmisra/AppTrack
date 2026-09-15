"use server";

import { revalidatePath } from "next/cache";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/paginate";
import { isOwner, requireSessionUser } from "@/lib/auth";
import { createApiToken } from "@/lib/api-auth";

/** Adopts the rows that pre-date accounts.
 *
 * The database held 183 applications, their status events, and a set of hidden postings before
 * there was any such thing as a user to own them, so migration 0009 left `user_id` nullable rather
 * than inventing an owner. This is the step that fills it in.
 *
 * Gated on OWNER_EMAIL rather than on "first user wins", because first-user-wins is a race that
 * hands one person's entire application history to whoever signs in first — and on an invite-only
 * instance that is a plausible accident, not just an attack. With OWNER_EMAIL unset the claim is
 * disabled outright, which is correct for any deployment that never had legacy data.
 *
 * Idempotent: it only ever touches rows whose `user_id` is still null, so running it twice is
 * harmless and running it after a second user has joined cannot take their rows.
 */
export async function claimLegacyRows() {
  const user = await requireSessionUser();
  if (!isOwner(user.email)) {
    throw new Error("Only the account named by OWNER_EMAIL can adopt the pre-account rows.");
  }

  const supabase = getSupabaseServiceClient();

  const { data: applications, error: applicationsError } = await supabase
    .from("applications")
    .update({ user_id: user.id })
    .is("user_id", null)
    .select("id");
  if (applicationsError) throw new Error(applicationsError.message);

  const { data: events, error: eventsError } = await supabase
    .from("application_status_events")
    .update({ user_id: user.id })
    .is("user_id", null)
    .select("id");
  if (eventsError) throw new Error(eventsError.message);

  // Hidden postings move storage as well as owner: `postings.hidden_at` is a column on the shared
  // posting row, so leaving them there would hide those postings from every other user. The column
  // is read but never written after this point.
  // Paged: this claim runs once, so a read truncated at PostgREST's silent 1,000-row ceiling
  // would drop the rest of the hides with no second chance to notice.
  const { data: hidden, error: hiddenError } = await fetchAllRows<{ id: string }>((from, to) =>
    supabase
      .from("postings")
      .select("id")
      .not("hidden_at", "is", null)
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (hiddenError) throw new Error(hiddenError.message);

  if (hidden && hidden.length > 0) {
    const { error: insertError } = await supabase
      .from("posting_hides")
      .upsert(
        hidden.map((row: { id: string }) => ({ user_id: user.id, posting_id: row.id })),
        { onConflict: "user_id,posting_id" }
      );
    if (insertError) throw new Error(insertError.message);
  }

  revalidatePath("/");
  revalidatePath("/applications");
  revalidatePath("/account");

  return {
    applications: applications?.length ?? 0,
    events: events?.length ?? 0,
    hidden: hidden?.length ?? 0,
  };
}

/** Mints an API token for the signed-in user. The plaintext is returned once and never stored —
 * see src/lib/api-auth.ts. */
export async function mintApiToken(formData: FormData) {
  const user = await requireSessionUser();
  const name = String(formData.get("name") ?? "").trim() || "api token";
  const token = await createApiToken(user.id, name);
  revalidatePath("/account");
  return token;
}

/** How many days back the Postings tab shows by default (migration 0014). Clamped server-side
 * the same way the column's `check` constraint clamps it, since a form POST is whatever the
 * caller sent — an out-of-range value should fall back to something safe rather than reach the
 * database and fail the whole save. */
export async function savePostingWindow(formData: FormData) {
  const user = await requireSessionUser();
  const raw = Number(formData.get("default_posting_window_days"));
  const days = Number.isFinite(raw) ? Math.min(30, Math.max(1, Math.round(raw))) : 7;

  const { error } = await getSupabaseServiceClient()
    .from("profiles")
    .update({ default_posting_window_days: days })
    .eq("id", user.id);

  if (error) throw new Error(`Could not save your posting window: ${error.message}`);
  revalidatePath("/");
  revalidatePath("/account");
}

export async function revokeApiToken(tokenHash: string) {
  const user = await requireSessionUser();

  const { error } = await getSupabaseServiceClient()
    .from("api_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", tokenHash)
    // Scoped to the caller: a token hash is not a secret, and without this anyone could revoke
    // anyone else's token by quoting it back.
    .eq("user_id", user.id);

  if (error) throw new Error(error.message);
  revalidatePath("/account");
}
