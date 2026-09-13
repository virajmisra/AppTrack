export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
}

const CLEARANCE_TRIGGER = /(active\s+)?(security clearance|ts\/sci|top secret)/i;

/** Language that makes a clearance a genuine precondition. Deliberately excludes "obtain" —
 * on its own that word shows up in the *willingness* phrasing vetoed below, not a hard bar. */
const CLEARANCE_CONTEXT = /required|must|active|possess|need to have|currently hold/i;

/** "…or eligibility and willingness to obtain a US Security clearance" is an invitation, not a
 * disqualifier: the posting is open to candidates who don't hold a clearance yet. Palantir and
 * most defense-adjacent employers word it exactly this way, so a window matching this is not
 * treated as a bar even when it also matches CLEARANCE_CONTEXT (these sentences almost always
 * say "Active clearance, OR willingness to obtain" in one breath). Consistent with this
 * module's bias toward letting a borderline posting through. */
const CLEARANCE_WILLINGNESS =
  /(willing(ness)?|abilit(y|ies)|able|eligib(le|ility))\s+(and\s+willingness\s+)?to\s+obtain|or\s+eligibility/i;

/** Postings that are only open to graduate students. The second and third alternatives were added
 * after a Nationwide "Feature Engineer Intern" sat in the feed for weeks: it says "Candidates
 * should be pursuing a graduate degree in any of the following areas", never uses the word
 * "master's", and so cleared a pattern that only knew how to look for a named degree. The
 * "graduate|advanced degree" and "enrolled in a graduate program" phrasings are how most of these
 * postings actually word it. */
/** Both apostrophes matter. Postings are pasted out of Word and half of them carry the curly
 * U+2019 ("Master’s"), which `'?` does not match — Cigna's and Micron's internships both cleared
 * the gate on that alone. */
const MASTERS = "master['’]?s";

const GRAD_DEGREE_TRIGGER = new RegExp(
  `(currently pursuing (a |your )?(${MASTERS}|ph\\.?d\\.?))` +
    `|(ph\\.?d\\.?|${MASTERS})\\s+(candidate|student)` +
    `|pursuing (a |an |your )?(graduate|advanced|${MASTERS}|doctoral|ph\\.?d\\.?)\\s+degree` +
    `|enrolled in (a |an )?(graduate|${MASTERS}|doctoral|ph\\.?d\\.?)\\s+(program|degree)` +
    `|graduate students? only`,
  "i"
);

/** Any sign undergraduates are also in scope. A posting that names a graduate degree *alongside*
 * an undergraduate one ("undergrad or Master's student", "hire undergraduate and masters
 * students") isn't graduate-only. */
const UNDERGRAD_SIGNAL = /bachelor|undergrad(uate)?|\bb\.?s\.?\/m\.?s\.?\b/i;

const NEW_GRAD_TRIGGER =
  /\b(recent graduate|already graduated|must have graduated|0[-–]2 years?\s+(of\s+)?experience)\b/i;

/** True if `context` appears within `window` characters on either side of some match of
 * `trigger`. A window that also matches `veto` doesn't count, which lets a caller carve out
 * phrasings where the context word is present but doesn't mean what it usually means. */
function triggerNearContext(
  text: string,
  trigger: RegExp,
  context: RegExp,
  window: number,
  veto?: RegExp
): boolean {
  const globalTrigger = new RegExp(trigger.source, trigger.flags.includes("g") ? trigger.flags : trigger.flags + "g");
  let match: RegExpExecArray | null;
  while ((match = globalTrigger.exec(text)) !== null) {
    const start = Math.max(0, match.index - window);
    const end = Math.min(text.length, match.index + match[0].length + window);
    const slice = text.slice(start, end);
    if (context.test(slice) && !veto?.test(slice)) return true;
    if (globalTrigger.lastIndex === match.index) globalTrigger.lastIndex++; // avoid infinite loop on zero-width matches
  }
  return false;
}

/** What the description says about who may apply — three facts about the *posting*, with no
 * opinion about any particular candidate.
 *
 * These used to collapse into a single `is_eligible` boolean at sync time, computed with one
 * candidate's circumstances baked in. Storing the signals instead is what lets a graduate student
 * and an undergraduate read the same corpus and get different, correct answers. Migration 0008
 * has the full reasoning. */
export interface EligibilitySignals {
  requiresClearance: boolean;
  graduateOnly: boolean;
  newGradOnly: boolean;
}

/** The candidate side of the same three questions. A profile supplies these; `isEligibleFor`
 * combines them with the signals. */
export interface EligibilityPreferences {
  /** Holds an active US security clearance. Most clearance postings want one already active, which
   * is why a posting that requires one is excluded by default — not because the candidate is
   * barred from such roles. A US citizen without a clearance can still be sponsored for one, so
   * this is a feed-level default and never a statement about eligibility in principle. */
  hasClearance: boolean;
  academicLevel: "undergraduate" | "graduate";
  /** An internship seeker should not see new-grad roles; someone about to graduate should. */
  seeking: "internship" | "new_grad";
}

/** The circumstances the tracker assumed before profiles existed, kept as the fallback so behavior
 * is unchanged for a caller that has no profile to offer. */
export const DEFAULT_ELIGIBILITY_PREFERENCES: EligibilityPreferences = {
  hasClearance: false,
  academicLevel: "undergraduate",
  seeking: "internship",
};

/** Deliberately conservative — a handful of high-confidence detections, biased toward false
 * negatives (missing some) over false positives (wrongly flagging a good posting), since a flag
 * can remove the posting outright. `text: null` (couldn't be fetched or parsed) reports every
 * signal false: unverifiable is not the same as disqualified, and the caller must not invent a
 * restriction the posting never stated. */
export function detectEligibilitySignals(text: string | null): EligibilitySignals {
  if (!text) return { requiresClearance: false, graduateOnly: false, newGradOnly: false };

  return {
    requiresClearance: triggerNearContext(text, CLEARANCE_TRIGGER, CLEARANCE_CONTEXT, 100, CLEARANCE_WILLINGNESS),
    graduateOnly: GRAD_DEGREE_TRIGGER.test(text) && !UNDERGRAD_SIGNAL.test(text),
    newGradOnly: NEW_GRAD_TRIGGER.test(text),
  };
}

/** Whether a posting carrying these signals is worth showing this candidate.
 *
 * A null signal means "not determined" — the description was never readable — and is treated as
 * no restriction, the same rule the detector follows. The order of the checks decides only which
 * reason is reported first; any one of them excludes. */
export function isEligibleFor(
  signals: Partial<EligibilitySignals> | null | undefined,
  preferences: EligibilityPreferences = DEFAULT_ELIGIBILITY_PREFERENCES
): EligibilityResult {
  if (!signals) return { eligible: true };

  if (signals.requiresClearance && !preferences.hasClearance) {
    return { eligible: false, reason: "security clearance required" };
  }
  if (signals.graduateOnly && preferences.academicLevel !== "graduate") {
    return { eligible: false, reason: "graduate degree required" };
  }
  if (signals.newGradOnly && preferences.seeking !== "new_grad") {
    return { eligible: false, reason: "new-grad / post-graduation role" };
  }
  return { eligible: true };
}

/** Detection and decision in one step, for callers that have the text and no profile — the sync's
 * enrichment pass and `scripts/backfill-eligibility.ts`, which both still maintain the legacy
 * `is_eligible` column alongside the signals. */
export function checkEligibility(
  text: string | null,
  preferences: EligibilityPreferences = DEFAULT_ELIGIBILITY_PREFERENCES
): EligibilityResult {
  return isEligibleFor(detectEligibilitySignals(text), preferences);
}
