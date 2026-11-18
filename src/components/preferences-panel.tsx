import type { RoleFamily } from "@/lib/role-families";
import {
  ACADEMIC_LEVEL_OPTIONS,
  PREP_QUESTIONS,
  SEEKING_OPTIONS,
  TIER_NOTE_TIERS,
  currentPrepValue,
  type PrepAssessment,
} from "@/lib/candidate-preferences";
import { saveJobTargets, savePreparation, saveTierNotes } from "@/app/account/actions";

export interface PreferencesPanelProps {
  families: readonly RoleFamily[];
  roleFamilyIds: readonly string[];
  academicLevel: string;
  seeking: string;
  targetTerm: string | null;
  graduationDate: string | null;
  requiresUsLocation: boolean;
  hasClearance: boolean;
  /** Null in the database reads as true; see `canObtainClearance` in `eligibility.ts`. */
  canObtainClearance: boolean;
  prep: PrepAssessment;
  /** This reader's own tier definitions, by tier id. A tier absent here falls back to the shared
   * baseline, which is shown as a placeholder rather than as their text. */
  ownTierNotes: Readonly<Record<string, string>>;
  baselineTierNotes: Readonly<Record<string, string>>;
}

const sectionClass = "mt-8 border-t pt-6";
const inputClass = "rounded-md border px-3 py-2 text-sm";
const buttonClass = "rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background";

/** Everything that shapes this reader's feed and ratings, stated in plain language and editable in
 * place.
 *
 * The app asked all of this once, during onboarding, and then never showed it again. A user saw
 * the output — which postings appear, which tier each company carries — and never the inputs, so a
 * rating read as something the app asserted rather than something they could argue with. That is
 * the same reasoning that put the research popover behind the Opportunity badge, applied to the
 * half of the judgement that describes the reader instead of the employer.
 *
 * Server-rendered forms posting to server actions, with no client island: every control here is a
 * plain input whose current value comes from the database, so there is no view state to own. That
 * also means each section saves independently — changing your fields should not make you re-submit
 * your tier definitions.
 */
export function PreferencesPanel({
  families,
  roleFamilyIds,
  academicLevel,
  seeking,
  targetTerm,
  graduationDate,
  requiresUsLocation,
  hasClearance,
  canObtainClearance,
  prep,
  ownTierNotes,
  baselineTierNotes,
}: PreferencesPanelProps) {
  const selected = new Set(roleFamilyIds);

  return (
    <>
      <section className={sectionClass}>
        <h2 className="text-sm font-medium">Your job targets</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          What the Postings tab filters on. A posting is shown if it matches any of the fields you
          pick, so choosing more widens the feed rather than narrowing it.
        </p>

        <form action={saveJobTargets} className="mt-4 flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            {families.map((family) => (
              <label
                key={family.id}
                className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm hover:bg-muted/40"
              >
                <input
                  type="checkbox"
                  name="role_families"
                  value={family.id}
                  defaultChecked={selected.has(family.id)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">{family.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    e.g. {family.titleInclude.slice(0, 4).join(", ")}
                  </span>
                </span>
              </label>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span>Academic level</span>
              <select name="academic_level" className={inputClass} defaultValue={academicLevel}>
                {ACADEMIC_LEVEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>Looking for</span>
              <select name="seeking" className={inputClass} defaultValue={seeking}>
                {SEEKING_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>Target term</span>
              <input
                name="target_term"
                className={inputClass}
                defaultValue={targetTerm ?? ""}
                placeholder="Summer 2027"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>Graduation date</span>
              <input
                type="date"
                name="graduation_date"
                className={inputClass}
                defaultValue={graduationDate ?? ""}
              />
            </label>
          </div>

          {/* Phrased as "I can work anywhere" and stored as its inverse, matching the survey. The
              feed drops any posting naming a site outside the US and none inside it, so this is
              the one question that can silently empty a whole country's worth of rows. */}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              name="works_anywhere"
              defaultChecked={!requiresUsLocation}
              className="mt-0.5"
            />
            <span>
              I can work outside the US
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Leave this off and the feed hides any posting that names only non-US locations.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              name="can_obtain_clearance"
              defaultChecked={canObtainClearance}
              className="mt-0.5"
            />
            <span>
              I&apos;m a US citizen and can be sponsored for a security clearance
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Shows postings where the employer puts you through the clearance, which is how most
                defense and government internships work. Turn this off if you are not a US citizen.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              name="has_clearance"
              defaultChecked={hasClearance}
              className="mt-0.5"
            />
            <span>
              I already hold an active security clearance
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Also shows postings that need a clearance you already hold on day one.
              </span>
            </span>
          </label>

          <div>
            <button type="submit" className={buttonClass}>
              Save job targets
            </button>
          </div>
        </form>
      </section>

      <section className={sectionClass}>
        <h2 className="text-sm font-medium">Where your preparation is</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          This filters nothing. It is what a readiness rating should be weighed against, so a tier
          describes you rather than the company.
        </p>
        <form action={savePreparation} className="mt-4 flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {PREP_QUESTIONS.map((question, index) => (
              <label key={question.name} className="flex flex-col gap-1 text-sm">
                <span>{question.label}</span>
                <select
                  name={question.name}
                  className={inputClass}
                  defaultValue={currentPrepValue(prep, index)}
                >
                  {question.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div>
            <button type="submit" className={buttonClass}>
              Save preparation
            </button>
          </div>
        </form>
      </section>

      <section className={sectionClass}>
        <h2 className="text-sm font-medium">What your tiers mean</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The Opportunity label on every posting resolves to one of these three. Until you write
          your own, you inherit a shared starting point calibrated against somebody else&rsquo;s
          preparation — which is worth reading before you trust a rating.
        </p>
        <form action={saveTierNotes} className="mt-4 flex flex-col gap-4">
          {TIER_NOTE_TIERS.map(({ tier, label }) => {
            const own = ownTierNotes[tier] ?? "";
            const baseline = baselineTierNotes[tier] ?? "";
            return (
              <label key={tier} className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{label}</span>
                <textarea
                  name={`note_${tier}`}
                  rows={3}
                  className={inputClass}
                  defaultValue={own}
                  placeholder={baseline || `What makes a company ${label.toLowerCase()} for you`}
                />
                <span className="text-xs text-muted-foreground">
                  {own
                    ? "Your own definition. Clear the box to go back to the shared one."
                    : "Shown greyed out is the shared definition. Type here to replace it with yours."}
                </span>
              </label>
            );
          })}
          <div>
            <button type="submit" className={buttonClass}>
              Save tier definitions
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
