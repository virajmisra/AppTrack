/** The questions behind a feed, as data rather than as markup.
 *
 * Every one of these was asked once, during onboarding, and then never shown again — so the
 * reasoning that shapes somebody's feed became unreadable from inside the app the moment they
 * finished the survey. The account panel exists to show them back and let them change their mind,
 * which means two screens now render the same questions. Hardcoding the options in both is how the
 * wording drifts and how a value saved by one screen stops matching what the other offers, so the
 * vocabulary lives here and both read it.
 *
 * Pure and free of `server-only`, like `company-name.ts` and `role-families.ts`, so `node --test`
 * can reach it.
 */

/** Where a candidate says their interview preparation stands.
 *
 * Stored as jsonb in `profiles.prep_self_assessment` rather than as three columns, because it
 * filters nothing — no query reads it. It is context for a tier judgement, which is the one thing
 * that has to weigh a loop against a person, and jsonb keeps adding a fourth question from being a
 * migration. */
export interface PrepAssessment {
  internshipsCompleted: string;
  technicalInterviews: string;
  prepLevel: string;
}

export interface PreferenceOption {
  value: string;
  label: string;
}

export interface PreferenceQuestion {
  /** The form field name, which is also the jsonb key's snake_case spelling. */
  name: string;
  label: string;
  options: readonly PreferenceOption[];
}

/** The three preparation questions, in the order the survey asks them. */
export const PREP_QUESTIONS: readonly PreferenceQuestion[] = [
  {
    name: "internships_completed",
    label: "Internships completed",
    options: [
      { value: "none", label: "None yet" },
      { value: "one", label: "One" },
      { value: "multiple", label: "Two or more" },
    ],
  },
  {
    name: "technical_interviews",
    label: "Real interviews done",
    options: [
      { value: "none", label: "None yet" },
      { value: "few", label: "A handful" },
      { value: "many", label: "Many" },
    ],
  },
  {
    name: "prep_level",
    label: "Interview prep",
    options: [
      { value: "starting", label: "Just starting" },
      { value: "ongoing", label: "Practising regularly" },
      { value: "ready", label: "Comfortable" },
    ],
  },
];

export const ACADEMIC_LEVEL_OPTIONS: readonly PreferenceOption[] = [
  { value: "undergraduate", label: "Undergraduate" },
  { value: "graduate", label: "Graduate student" },
];

export const SEEKING_OPTIONS: readonly PreferenceOption[] = [
  { value: "internship", label: "Internships and co-ops" },
  { value: "new_grad", label: "New-grad roles" },
];

/** The three tiers, in the order a reader climbs them, with what each one is asking. The tiers
 * themselves are defined per user in `tier_notes`; this is only the scaffolding around the text
 * somebody writes there. */
export const TIER_NOTE_TIERS = [
  { tier: "ready_now", label: "Ready now" },
  { tier: "target", label: "Target" },
  { tier: "reach", label: "Reach" },
] as const;

export type TierNoteTier = (typeof TIER_NOTE_TIERS)[number]["tier"];

export const DEFAULT_PREP_ASSESSMENT: PrepAssessment = {
  internshipsCompleted: "none",
  technicalInterviews: "none",
  prepLevel: "starting",
};

/** Maps the jsonb column onto the three questions above, in the order they are asked.
 *
 * Tolerant on purpose. The column is jsonb, so what is in it is whatever some earlier version of
 * the survey wrote, and a value that no longer matches any option is not worth failing a page
 * render over — the panel falls back to the default and the next save corrects it. */
export function readPrepAssessment(raw: unknown): PrepAssessment {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pick = (key: string, question: PreferenceQuestion, fallback: string): string => {
    const value = source[key];
    if (typeof value !== "string") return fallback;
    return question.options.some((option) => option.value === value) ? value : fallback;
  };
  return {
    internshipsCompleted: pick("internshipsCompleted", PREP_QUESTIONS[0], DEFAULT_PREP_ASSESSMENT.internshipsCompleted),
    technicalInterviews: pick("technicalInterviews", PREP_QUESTIONS[1], DEFAULT_PREP_ASSESSMENT.technicalInterviews),
    prepLevel: pick("prepLevel", PREP_QUESTIONS[2], DEFAULT_PREP_ASSESSMENT.prepLevel),
  };
}

/** The camelCase keys the column stores, in the same order as `PREP_QUESTIONS`. Kept next to the
 * parser so the two spellings — a form's snake_case field name and the jsonb's camelCase key —
 * are converted in exactly one place. */
export const PREP_KEYS: readonly (keyof PrepAssessment)[] = [
  "internshipsCompleted",
  "technicalInterviews",
  "prepLevel",
];

/** The stored value for one question, which is what a `<select>` needs as its `defaultValue`. */
export function currentPrepValue(prep: PrepAssessment, index: number): string {
  return prep[PREP_KEYS[index]];
}

/** Reads a form POST into the stored shape, checking each answer against the options actually
 * offered. A form POST is whatever the caller sent, so an unrecognised value falls back to the
 * default rather than being stored as though somebody had chosen it. */
export function parsePrepForm(read: (name: string) => string | null): PrepAssessment {
  const answers = PREP_QUESTIONS.map((question, index) => {
    const raw = read(question.name);
    const fallback = DEFAULT_PREP_ASSESSMENT[PREP_KEYS[index]];
    if (typeof raw !== "string") return fallback;
    return question.options.some((option) => option.value === raw) ? raw : fallback;
  });
  return {
    internshipsCompleted: answers[0],
    technicalInterviews: answers[1],
    prepLevel: answers[2],
  };
}

/** What a stored answer reads as in prose. Used where the panel states an input rather than
 * offering it, and returns the raw value if nothing matches so an unknown answer is visible rather
 * than silently renamed. */
export function labelFor(options: readonly PreferenceOption[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}
