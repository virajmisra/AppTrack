import { redirect } from "next/navigation";
import { getSessionUser, isAuthConfigured } from "@/lib/auth";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { saveOnboarding } from "./actions";

export const dynamic = "force-dynamic";

/** The survey a new user fills in once. It collects exactly what the display filters need and
 * nothing else, so every question visibly changes what they will see:
 *
 *   * fields          -> which role families match (role-families.json)
 *   * academic level  -> whether graduate-only postings are excluded
 *   * what they seek  -> whether new-grad roles are excluded
 *   * clearance       -> whether clearance-required postings are excluded
 *   * work location   -> whether non-US postings are excluded
 *
 * The preparation questions are the one exception: they do not filter anything, they calibrate the
 * Ready now / Target / Reach tiers for someone who has no Claude Code session to read a resume for
 * them. They are optional, and say so.
 */
export default async function OnboardingPage() {
  // Single-user mode has nobody to onboard — the profile is the hardcoded default.
  if (!isAuthConfigured()) redirect("/");

  const user = await getSessionUser();
  if (!user) redirect("/login?next=/onboarding");

  const families = await loadRoleFamilies();

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-3xl font-semibold">Set up your feed</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Five questions. Each one changes which postings you see, so it is worth being accurate
        rather than generous.
      </p>

      <form action={saveOnboarding} className="mt-8 flex flex-col gap-8">
        <section>
          <h2 className="text-sm font-medium">What are you looking for?</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Pick every field you would genuinely apply in. A posting is shown if it matches any of
            them.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {families.map((family) => (
              <label
                key={family.id}
                className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm hover:bg-muted/40"
              >
                <input type="checkbox" name="role_families" value={family.id} className="mt-0.5" />
                <span>
                  <span className="font-medium">{family.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    e.g. {family.titleInclude.slice(0, 4).join(", ")}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Your name</span>
            <input name="display_name" className="rounded-md border px-3 py-2" placeholder="Optional" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">School</span>
            <input name="school" className="rounded-md border px-3 py-2" placeholder="Optional" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Expected graduation</span>
            <input type="date" name="graduation_date" className="rounded-md border px-3 py-2" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Target term</span>
            <input name="target_term" className="rounded-md border px-3 py-2" placeholder="Summer 2027" />
          </label>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Where you are in school</span>
            <select name="academic_level" className="rounded-md border px-3 py-2" defaultValue="undergraduate">
              <option value="undergraduate">Undergraduate</option>
              <option value="graduate">Graduate student</option>
            </select>
            <span className="text-xs text-muted-foreground">
              Undergraduates do not see postings that require a graduate degree.
            </span>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">What you are applying for</span>
            <select name="seeking" className="rounded-md border px-3 py-2" defaultValue="internship">
              <option value="internship">Internships and co-ops</option>
              <option value="new_grad">New-grad roles</option>
            </select>
            <span className="text-xs text-muted-foreground">
              Internship seekers do not see post-graduation roles.
            </span>
          </label>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Eligibility</h2>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="can_obtain_clearance" className="mt-0.5" />
            <span>
              I&apos;m a US citizen and can be sponsored for a security clearance
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Shows postings where the employer puts you through the clearance, which is how most
                defense and government internships work. Only US citizens can hold one.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="has_clearance" className="mt-0.5" />
            <span>
              I already hold an active US security clearance
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Also shows postings that need a clearance you already hold on day one.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="works_anywhere" className="mt-0.5" />
            <span>
              I can work outside the United States
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Leave unchecked and postings with no US location are hidden.
              </span>
            </span>
          </label>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <h2 className="text-sm font-medium">Where your preparation is</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Optional, and it filters nothing. It calibrates which companies show as Ready now
              rather than Reach.
            </p>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span>Internships completed</span>
            <select name="internships_completed" className="rounded-md border px-3 py-2" defaultValue="none">
              <option value="none">None yet</option>
              <option value="one">One</option>
              <option value="multiple">Two or more</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Real interviews done</span>
            <select name="technical_interviews" className="rounded-md border px-3 py-2" defaultValue="none">
              <option value="none">None yet</option>
              <option value="few">A handful</option>
              <option value="many">Many</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Interview prep</span>
            <select name="prep_level" className="rounded-md border px-3 py-2" defaultValue="starting">
              <option value="starting">Just starting</option>
              <option value="ongoing">Practising regularly</option>
              <option value="ready">Comfortable</option>
            </select>
          </label>
        </section>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            className="rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background"
          >
            Save and see my feed
          </button>
          <span className="text-xs text-muted-foreground">You can change all of this later.</span>
        </div>
      </form>
    </main>
  );
}
