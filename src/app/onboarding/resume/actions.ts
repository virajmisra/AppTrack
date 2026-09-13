"use server";

import { revalidatePath } from "next/cache";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { requireSessionUser } from "@/lib/auth";
import { parseResumeAssessment } from "@/lib/resume-assessment";

/** Stores a pasted resume assessment.
 *
 * Validation happens here rather than in the browser so a hand-crafted POST cannot put arbitrary
 * JSON into the profile. The returned message is what the page shows on success; the thrown one is
 * what it shows on failure, and both are written for a person to read.
 */
export async function saveResumeAssessment(formData: FormData) {
  const user = await requireSessionUser();
  const pasted = String(formData.get("assessment") ?? "");

  const validFamilyIds = user.profile?.roleFamilyIds ?? [];
  const assessment = parseResumeAssessment(pasted, validFamilyIds);

  const { error } = await getSupabaseServiceClient()
    .from("profiles")
    .update({ resume_assessment: assessment })
    .eq("id", user.id);

  if (error) throw new Error(`Could not save the assessment: ${error.message}`);

  revalidatePath("/onboarding/resume");
  revalidatePath("/");
  return assessment;
}
