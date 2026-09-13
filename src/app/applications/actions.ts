"use server";

import { revalidatePath } from "next/cache";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getViewer } from "@/lib/auth";
import type { ApplicationStatus } from "@/types/database";

/** Every action below writes or mutates one person's application record, so each resolves the
 * viewer first and scopes its query to them.
 *
 * `userId` is null only in single-user mode, where there is exactly one person's data and an
 * unscoped query is correct — see `Viewer` in src/lib/auth.ts. These helpers exist so that
 * distinction is made in one place rather than re-derived in each of the six actions, because the
 * failure mode of getting it wrong is one user mutating another's row by id.
 *
 * Note these actions are reachable as POST endpoints by anyone who can reach the app, so the id
 * arguments are attacker-controllable. Scoping by `user_id` is what makes a guessed id useless. */
// Untyped because the Supabase client itself is (`createClient<any>` — see supabase/server.ts):
// a generic here makes TypeScript walk the query-builder's recursive types and give up with
// "Type instantiation is excessively deep". Nothing is lost, since the rows were never typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function scopeToUser(query: any, userId: string | null): any {
  return userId ? query.eq("user_id", userId) : query;
}

export async function markPostingApplied(postingId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();

  const { data: existing, error: existingError } = await scopeToUser(
    supabase.from("applications").select("id").eq("posting_id", postingId),
    userId
  ).maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing) return; // already applied to this posting — no-op

  const { data: posting, error: postingError } = await supabase
    .from("postings")
    .select("company, title, url")
    .eq("id", postingId)
    .single();
  if (postingError || !posting) throw new Error(postingError?.message ?? "Posting not found");

  const { data: application, error: insertError } = await supabase
    .from("applications")
    .insert({
      posting_id: postingId,
      company: posting.company,
      role_title: posting.title,
      job_url: posting.url,
      status: "applied",
      user_id: userId,
    })
    .select("id")
    .single();
  if (insertError || !application) throw new Error(insertError?.message ?? "Insert failed");

  const { error: eventError } = await supabase
    .from("application_status_events")
    .insert({ application_id: application.id, status: "applied", user_id: userId });
  if (eventError) throw new Error(eventError.message);

  revalidatePath("/");
  revalidatePath("/applications");
}

export async function createManualApplication(formData: FormData) {
  const company = String(formData.get("company") ?? "").trim();
  const roleTitle = String(formData.get("role_title") ?? "").trim();
  const jobUrl = String(formData.get("job_url") ?? "").trim() || null;
  const dateApplied = String(formData.get("date_applied") ?? "").trim() || null;
  const notes = String(formData.get("notes") ?? "").trim() || null;

  if (!company || !roleTitle) {
    throw new Error("Company and role title are required");
  }

  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();

  const { data: application, error: insertError } = await supabase
    .from("applications")
    .insert({
      company,
      role_title: roleTitle,
      job_url: jobUrl,
      status: "applied",
      notes,
      user_id: userId,
      ...(dateApplied ? { date_applied: dateApplied } : {}),
    })
    .select("id")
    .single();
  if (insertError || !application) throw new Error(insertError?.message ?? "Insert failed");

  const { error: eventError } = await supabase
    .from("application_status_events")
    .insert({ application_id: application.id, status: "applied", user_id: userId });
  if (eventError) throw new Error(eventError.message);

  revalidatePath("/applications");
}

/** Accept a queued email-detected application: it stops showing in the review strip and is
 * treated like any other tracked application from here on. */
export async function confirmDetectedApplication(applicationId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();
  const { error } = await scopeToUser(
    supabase
      .from("applications")
      .update({ review_state: "confirmed" })
      .eq("id", applicationId)
      .eq("review_state", "pending"),
    userId
  );
  if (error) throw new Error(error.message);

  revalidatePath("/applications");
  revalidatePath("/");
}

/** Reject a queued email-detected application: the row (and its status events) are deleted, so
 * the linked posting reappears in the Postings feed. Only ever touches pending email detections —
 * a manually-added or already-confirmed row can't be removed this way. */
export async function dismissDetectedApplication(applicationId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();
  const { error } = await scopeToUser(
    supabase
      .from("applications")
      .delete()
      .eq("id", applicationId)
      .eq("review_state", "pending")
      .eq("source", "email"),
    userId
  );
  if (error) throw new Error(error.message);

  revalidatePath("/applications");
  revalidatePath("/");
}

/** Mark an outstanding action done, from the "Action needed" strip. Deliberately not a status
 * change: finishing an assessment says nothing about whether you passed it, so the row keeps
 * whatever `status` it had and simply stops asking anything of you. The next email that raises
 * something can set it again. */
export async function clearApplicationAction(applicationId: string) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();
  const { error } = await scopeToUser(
    supabase
      .from("applications")
      .update({
        action_needed: null,
        action_due_at: null,
        action_raised_at: null,
        action_source_ref: null,
      })
      .eq("id", applicationId),
    userId
  );
  if (error) throw new Error(error.message);

  revalidatePath("/applications");
}

export async function updateApplicationStatus(applicationId: string, status: ApplicationStatus) {
  const supabase = getSupabaseServerClient();
  const { userId } = await getViewer();
  const now = new Date().toISOString();

  const { data: updated, error: updateError } = await scopeToUser(
    supabase.from("applications").update({ status, last_status_change_at: now }).eq("id", applicationId),
    userId
  ).select("id");
  if (updateError) throw new Error(updateError.message);

  // A scoped update that matches nothing is not an error — PostgREST reports success having
  // changed no rows, which is what happens when the id belongs to somebody else or to a row that
  // is already gone. Returning early matters because the insert below is *not* scoped: falling
  // through would stamp a status event onto another user's application and report a status change
  // that never happened.
  if (!updated || updated.length === 0) {
    throw new Error("That application could not be updated.");
  }

  const { error: eventError } = await supabase
    .from("application_status_events")
    .insert({ application_id: applicationId, status, user_id: userId });
  if (eventError) throw new Error(eventError.message);

  revalidatePath("/applications");
  revalidatePath("/");
}
