import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser, isAuthConfigured } from "@/lib/auth";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { selectRoleFamilies } from "@/lib/role-families";
import { buildResumePrompt, type ResumeAssessment } from "@/lib/resume-assessment";
import { ResumeReviewPanel } from "@/components/resume-review-panel";

export const dynamic = "force-dynamic";

/** The copy-paste resume review.
 *
 * Deliberately not an upload. Nothing here reaches an API key, a file store, or a third party: the
 * app renders a prompt, the candidate takes it to whichever Claude they already have, and pastes
 * the answer back. The resume itself never touches this server. */
export default async function ResumeReviewPage() {
  if (!isAuthConfigured()) redirect("/");

  const user = await getSessionUser();
  if (!user) redirect("/login?next=/onboarding/resume");
  if (!user.onboarded) redirect("/onboarding");

  const supabase = getSupabaseServiceClient();
  const { data: row } = await supabase
    .from("profiles")
    .select("academic_level, seeking, target_term, resume_assessment")
    .eq("id", user.id)
    .maybeSingle();

  const allFamilies = await loadRoleFamilies();
  const families = selectRoleFamilies(allFamilies, user.profile?.roleFamilyIds ?? []);

  const prompt = buildResumePrompt({
    roleFamilies: families,
    academicLevel: row?.academic_level ?? "undergraduate",
    seeking: row?.seeking ?? "internship",
    targetTerm: row?.target_term ?? null,
  });

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Resume review</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Optional. It calibrates which companies show as Ready now rather than Reach, and gives the
        top-picks run something to weigh a posting against.
      </p>
      <p className="mt-2 text-sm text-muted-foreground">
        Your resume is never uploaded here. Copy the prompt, paste it into Claude together with your
        resume, then paste the JSON reply back.
      </p>

      <ResumeReviewPanel
        prompt={prompt}
        existing={(row?.resume_assessment as ResumeAssessment | null) ?? null}
      />

      {/* Onboarding redirects here, so there has to be a way onward that does not require
          finishing — the review needs a resume to hand, which plenty of people will not have at
          the moment they sign up. Account links back here whenever they do. */}
      <p className="mt-10 border-t pt-6 text-sm text-muted-foreground">
        <Link href="/" className="underline underline-offset-4 hover:text-foreground">
          Go to postings
        </Link>
        {" — you can come back to this from Account at any time."}
      </p>
    </main>
  );
}
