import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser, isAuthConfigured, isOwner } from "@/lib/auth";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { AccountPanel } from "@/components/account-panel";
import { PreferencesPanel } from "@/components/preferences-panel";
import { savePostingWindow } from "./actions";
import { MAX_POSTING_AGE_DAYS } from "@/lib/visible-postings";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { readPrepAssessment } from "@/lib/candidate-preferences";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  if (!isAuthConfigured()) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-10">
        <h1 className="text-title font-semibold tracking-[-0.025em]">Account</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          This instance is running in single-user mode: sign-in is off, and everything in the
          database belongs to whoever is looking at it. Set{" "}
          <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
          <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> to turn accounts on.
        </p>
      </main>
    );
  }

  const user = await getSessionUser();
  if (!user) redirect("/login?next=/account");

  const supabase = getSupabaseServiceClient();

  // Whether the resume review has been done. Read as a presence check rather than a value: the
  // page only needs to know which of the two invitations below to word.
  const { data: profileRow } = await supabase
    .from("profiles")
    .select(
      "resume_assessment, default_posting_window_days, role_families, academic_level, seeking, target_term, graduation_date, requires_us_location, has_clearance, can_obtain_clearance, prep_self_assessment"
    )
    .eq("id", user.id)
    .maybeSingle();
  const hasResumeAssessment = Boolean(profileRow?.resume_assessment);
  const postingWindowDays = profileRow?.default_posting_window_days ?? 7;

  // Both scopes of the tier definitions, because the panel shows them differently: the reader's own
  // text is editable, and the shared baseline is a placeholder behind it. Three rows each, so no
  // paging — but still scoped in SQL rather than read wholesale, since the service client bypasses
  // RLS and would otherwise pull every user's calibration into memory.
  const [ownNotes, baselineNotes, families] = await Promise.all([
    supabase.from("tier_notes").select("tier, note").eq("user_id", user.id),
    supabase.from("tier_notes").select("tier, note").is("user_id", null),
    loadRoleFamilies(),
  ]);
  const byTier = (rows: { tier: string; note: string }[] | null): Record<string, string> =>
    Object.fromEntries((rows ?? []).map((row) => [row.tier, row.note]));

  const { data: tokens } = await supabase
    .from("api_tokens")
    .select("token_hash, name, created_at, last_used_at")
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });

  // Only shown to the owner, and only while there is something left to adopt.
  const owner = isOwner(user.email);
  let unclaimed = 0;
  if (owner) {
    const { count } = await supabase
      .from("applications")
      .select("id", { count: "exact", head: true })
      .is("user_id", null);
    unclaimed = count ?? 0;
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-title font-semibold tracking-[-0.025em]">Account</h1>
      <p className="mt-2 text-sm text-muted-foreground">{user.email}</p>

      <AccountPanel
        tokens={(tokens ?? []).map((token: { token_hash: string; name: string; created_at: string; last_used_at: string | null }) => ({
          hash: token.token_hash,
          name: token.name,
          createdAt: token.created_at,
          lastUsedAt: token.last_used_at,
        }))}
        unclaimedApplications={unclaimed}
      />

      {/* The inputs behind this reader's feed and ratings. They were asked once during onboarding
          and then never shown again, so a rating read as something the app asserted rather than
          something the reader could argue with. */}
      <PreferencesPanel
        families={families}
        roleFamilyIds={profileRow?.role_families ?? []}
        academicLevel={profileRow?.academic_level ?? "undergraduate"}
        seeking={profileRow?.seeking ?? "internship"}
        targetTerm={profileRow?.target_term ?? null}
        graduationDate={profileRow?.graduation_date ?? null}
        requiresUsLocation={profileRow?.requires_us_location ?? true}
        hasClearance={profileRow?.has_clearance ?? false}
        canObtainClearance={profileRow?.can_obtain_clearance ?? true}
        prep={readPrepAssessment(profileRow?.prep_self_assessment)}
        ownTierNotes={byTier(ownNotes.data)}
        baselineTierNotes={byTier(baselineNotes.data)}
      />

      {/* Reading every active posting on every visit to the Postings tab was slow, and most of what
          it read was never wanted — the tab already discards anything past a fixed 30-day window,
          and most people only want the most recent week or two of that. This is a per-user default
          for how much of the 30-day window loads without asking; the tab's own "Show all" link can
          still widen back up to the full 30 days for one visit, without changing this. */}
      <section className="mt-8 border-t pt-6">
        <h2 className="text-sm font-medium">Postings window</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          How far back the Postings tab looks by default. It never shows anything older than{" "}
          {MAX_POSTING_AGE_DAYS} days regardless of this setting — a narrower default just loads
          faster.
        </p>
        <form action={savePostingWindow} className="mt-3 flex items-center gap-3">
          <select
            name="default_posting_window_days"
            className="rounded-md border px-3 py-2 text-sm"
            defaultValue={String(postingWindowDays)}
          >
            <option value="3">Last 3 days</option>
            <option value="7">Last 7 days</option>
            <option value="14">Last 14 days</option>
            <option value={String(MAX_POSTING_AGE_DAYS)}>
              All (up to {MAX_POSTING_AGE_DAYS} days)
            </option>
          </select>
          <button
            type="submit"
            className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
          >
            Save
          </button>
        </form>
      </section>

      {/* The resume review's permanent home. Onboarding hands off to it once, which is the wrong
          moment for anyone who does not have their resume open, so it needs somewhere to be found
          later. Not in the nav: it is a one-time step, not a fifth place to spend time. */}
      <section className="mt-8 border-t pt-6">
        <h2 className="text-sm font-medium">Resume review</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {/* Both strings used to promise this review calibrates the Opportunity tiers. It does
              not: tiers resolve from `company_tiers`, and nothing reads `resume_assessment` except
              the review page and the presence check above. See the note on
              /onboarding/resume/page.tsx for what would make the claim true. */}
          {hasResumeAssessment
            ? "Saved. It records your readiness in the fields you picked, and the gaps a posting in those fields would ask about."
            : "Not done yet. Optional — it records your readiness and the gaps in your fields, and your resume is never uploaded."}
        </p>
        <Link
          href="/onboarding/resume"
          className="mt-3 inline-block text-sm underline underline-offset-4 hover:text-foreground"
        >
          {hasResumeAssessment ? "Review or replace it" : "Start the resume review"}
        </Link>
      </section>
    </main>
  );
}
