"use server";

import { revalidatePath } from "next/cache";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/paginate";
import { isOwner, requireSessionUser } from "@/lib/auth";
import { createApiToken } from "@/lib/api-auth";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { parsePrepForm, TIER_NOTE_TIERS } from "@/lib/candidate-preferences";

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

/** Saves the job targets the feed is built from: the role families, the term, the academic level
 * and what the candidate is seeking.
 *
 * These were asked once during onboarding and then never shown again, which is how the reasoning
 * behind somebody's feed became unreadable from inside the app. The validation here is the same as
 * `saveOnboarding`'s and for the same reason: a form POST is whatever the caller sent, and a role
 * family id matching no entry in the taxonomy would sit in the profile looking like a real answer
 * while filtering nothing.
 *
 * An empty selection is refused rather than saved. `matchesAnyRoleFamily` treats it as matching
 * nothing, which is the right answer for a profile nobody has filled in yet and the wrong one for
 * somebody who has just cleared every checkbox on an account page — they would get an empty feed
 * with no indication of why.
 */
export async function saveJobTargets(formData: FormData) {
  const user = await requireSessionUser();

  const families = await loadRoleFamilies();
  if (families.length === 0) {
    throw new Error(
      "The role-family taxonomy could not be read, so your fields can't be saved. Check role-families.json."
    );
  }
  const known = new Set(families.map((family) => family.id));
  const roleFamilies = formData
    .getAll("role_families")
    .map((value) => String(value).trim())
    .filter((id) => known.has(id));

  if (roleFamilies.length === 0) {
    throw new Error("Choose at least one field, or the feed has nothing to show you.");
  }

  const academicLevel = String(formData.get("academic_level") ?? "undergraduate");
  const seeking = String(formData.get("seeking") ?? "internship");

  const { error } = await getSupabaseServiceClient()
    .from("profiles")
    .update({
      role_families: roleFamilies,
      academic_level: academicLevel === "graduate" ? "graduate" : "undergraduate",
      seeking: seeking === "new_grad" ? "new_grad" : "internship",
      target_term: String(formData.get("target_term") ?? "").trim() || null,
      graduation_date: String(formData.get("graduation_date") ?? "").trim() || null,
      // Both checkboxes are read as "absent means unchecked". `works_anywhere` is stored as its
      // inverse, so the default when nobody has said otherwise is the restrictive one — the same
      // reading `saveOnboarding` uses.
      requires_us_location: formData.get("works_anywhere") !== "on",
      has_clearance: formData.get("has_clearance") === "on",
      can_obtain_clearance: formData.get("can_obtain_clearance") === "on",
    })
    .eq("id", user.id);

  if (error) throw new Error(`Could not save your job targets: ${error.message}`);

  revalidatePath("/");
  revalidatePath("/account");
}

/** Saves where the candidate says their interview preparation stands.
 *
 * This filters nothing — no query reads it. It is the input a tier judgement needs and currently
 * the only place it exists is the prose of one person's tier notes, which is exactly why a rating
 * reads as a fact about the app rather than about the reader. Answers are checked against the
 * options actually offered in `parsePrepForm`, so a forged value falls back to the default rather
 * than being stored as though somebody had chosen it.
 */
export async function savePreparation(formData: FormData) {
  const user = await requireSessionUser();

  const prep = parsePrepForm((name) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : null;
  });

  const { error } = await getSupabaseServiceClient()
    .from("profiles")
    .update({ prep_self_assessment: prep })
    .eq("id", user.id);

  if (error) throw new Error(`Could not save your preparation: ${error.message}`);
  revalidatePath("/account");
}

/** Saves what Ready now, Target and Reach mean for this reader.
 *
 * The write is scoped to the caller's own rows, and that is the whole point rather than a detail:
 * `tier_notes` rows with a null `user_id` are the shared baseline every user falls back to until
 * they write their own, so letting an account page write null would let one person redefine the
 * tiers for everybody. Same gate, and same reasoning, as `saveResearchContributions`.
 *
 * A blank note deletes the reader's row rather than storing an empty string — the column has a
 * `not blank` check constraint, and deleting is also the honest meaning: they have stopped
 * defining that tier for themselves and fall back to the baseline again.
 */
export async function saveTierNotes(formData: FormData) {
  const user = await requireSessionUser();
  const supabase = getSupabaseServiceClient();

  const upserts: { user_id: string; tier: string; note: string }[] = [];
  const cleared: string[] = [];

  for (const { tier } of TIER_NOTE_TIERS) {
    const note = String(formData.get(`note_${tier}`) ?? "").trim();
    if (note) upserts.push({ user_id: user.id, tier, note });
    else cleared.push(tier);
  }

  if (upserts.length > 0) {
    const { error } = await supabase
      .from("tier_notes")
      .upsert(upserts, { onConflict: "user_id,tier" });
    if (error) throw new Error(`Could not save your tier definitions: ${error.message}`);
  }

  if (cleared.length > 0) {
    const { error } = await supabase
      .from("tier_notes")
      .delete()
      .eq("user_id", user.id)
      .in("tier", cleared);
    if (error) throw new Error(`Could not clear your tier definitions: ${error.message}`);
  }

  revalidatePath("/");
  revalidatePath("/account");
}
