"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { requireSessionUser } from "@/lib/auth";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { parsePrepForm } from "@/lib/candidate-preferences";

/** What the survey collects beyond the filters themselves goes to `profiles.prep_self_assessment`,
 * so a candidate without Claude Code still has something to calibrate their tiers against — see
 * the note in migration 0009. The questions and their answers live in `candidate-preferences.ts`,
 * because the account panel now asks the same three and two hardcoded copies would drift. */
function readPrep(formData: FormData) {
  return parsePrepForm((name) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : null;
  });
}

/** Saves the onboarding survey.
 *
 * Written with the service client rather than the user's own, which looks like the wrong choice
 * and is not: the row is keyed on `auth.uid()` and the user id comes from `requireSessionUser`,
 * which verifies the session against Supabase rather than trusting a cookie. The reason to use the
 * service client is that this is an upsert against a row that may not exist yet, and the RLS
 * INSERT check and the trigger ordering make that fiddly through the user client for no gain in
 * safety — the id is not taken from the form, so a caller cannot write somebody else's profile.
 */
export async function saveOnboarding(formData: FormData) {
  const user = await requireSessionUser();

  // Checked against the taxonomy rather than trusted. This is a form POST, so the values are
  // whatever the caller sent, and an id matching no family would sit in the profile looking like a
  // real answer while filtering nothing — the same reason `saveResumeAssessment` validates its
  // pasted JSON on the server instead of in the browser.
  const families = await loadRoleFamilies();
  if (families.length === 0) {
    throw new Error(
      "The role-family taxonomy could not be read, so the survey can't be saved. Check role-families.json."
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

  const profile = {
    id: user.id,
    display_name: String(formData.get("display_name") ?? "").trim() || null,
    school: String(formData.get("school") ?? "").trim() || null,
    role_families: roleFamilies,
    // A checkbox absent from the form data means unchecked. The question is phrased as "I can work
    // anywhere", so the stored value is its inverse and the default — when nobody has said
    // otherwise — is the restrictive one.
    requires_us_location: formData.get("works_anywhere") !== "on",
    has_clearance: formData.get("has_clearance") === "on",
    can_obtain_clearance: formData.get("can_obtain_clearance") === "on",
    academic_level: academicLevel === "graduate" ? "graduate" : "undergraduate",
    seeking: seeking === "new_grad" ? "new_grad" : "internship",
    graduation_date: String(formData.get("graduation_date") ?? "").trim() || null,
    target_term: String(formData.get("target_term") ?? "").trim() || null,
    prep_self_assessment: readPrep(formData),
    onboarded_at: new Date().toISOString(),
  };

  const { error } = await getSupabaseServiceClient()
    .from("profiles")
    .upsert(profile, { onConflict: "id" });

  if (error) throw new Error(`Could not save your profile: ${error.message}`);

  revalidatePath("/");
  revalidatePath("/applications");
  // On to the resume review rather than straight to the feed. It is optional and says so, but it
  // was previously reachable only by typing the URL: nothing linked to it, so the one step that
  // calibrates Ready now against Reach was invisible to every new user. This is the moment it
  // makes sense in, since the fields it weighs a resume against were just chosen.
  redirect("/onboarding/resume");
}
