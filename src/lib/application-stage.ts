/**
 * How far through a company's interview process an application actually got — the pure half.
 *
 * `status` says which coarse bucket a row is in and `action_needed` says whether anyone is
 * waiting on the user. Neither answers "which round am I in, and what have I already cleared?",
 * and that is the question that decides what to prepare for. A row reading 'applied' is the same
 * row whether nobody has opened it or the company has reviewed the resume, sent an assessment,
 * received it back and written to say they are still interested — which is exactly what <COMPANY_9>'s
 * five emails said while the tracker showed a flat 'applied' throughout.
 *
 * Deliberately free of `server-only` and of any Supabase import so `node --test` can reach it,
 * the same split as `application-actions.ts` and `company-research.ts` / `company-tier.ts`.
 */

/** The five columns migration 0007 adds, as written to and read from `applications`. */
export interface ApplicationStageFields {
  stage_rank: number | null;
  stage_label: string | null;
  stage_total: number | null;
  stage_reached_at: string | null;
  stage_source_ref: string | null;
}

/**
 * The generic ladder every company's loop is mapped onto.
 *
 * Companies name their rounds incompatibly — <COMPANY_9>'s "<ASSESSMENT_NAME> Profile", <COMPANY_21>'s "CodeSignal
 * OA", Goldman's "Super Day" — so the ordinal is what makes two applications comparable, and
 * `stage_label` carries the company's own wording alongside it. The scale is deliberately short:
 * every extra step is another judgement call for the session reading the mail, and the rungs
 * below are the ones real intern loops actually distinguish.
 */
export const STAGE_RANKS = [
  { rank: 0, key: "submitted", name: "Submitted", blurb: "Application received; nobody has looked at it yet." },
  { rank: 1, key: "screened", name: "Resume screen cleared", blurb: "A human or an automated screen passed you forward — the application is being reviewed and a next step has been named." },
  { rank: 2, key: "assessment", name: "Assessment", blurb: "An online assessment, personality profile or take-home has been issued, or has been submitted and is under review." },
  { rank: 3, key: "first_round", name: "First round", blurb: "The first live human round — a recruiter screen or a first technical interview." },
  { rank: 4, key: "later_round", name: "Later round", blurb: "A middle round: a second technical, a team fit, or a hiring-manager interview." },
  { rank: 5, key: "final_round", name: "Final round", blurb: "The last stage before a decision — an onsite, a super day, or a final panel." },
  { rank: 6, key: "offer", name: "Offer", blurb: "An offer has been extended." },
] as const;

export type StageRank = (typeof STAGE_RANKS)[number]["rank"];

export const MAX_STAGE_RANK = 6;

export function isStageRank(value: unknown): value is StageRank {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_STAGE_RANK;
}

/** The generic name for a rank, e.g. 3 -> "First round". */
export function stageName(rank: number): string {
  return STAGE_RANKS[rank]?.name ?? "Submitted";
}

/** What a session reading an email may say about the stage. All optional, so a classification
 * written before this existed behaves exactly as it did. */
export interface StageClassification {
  stageRank?: number | null;
  stageLabel?: string | null;
  stageTotal?: number | null;
}

/**
 * Fold one email's reading of the stage into the row's existing stage, returning the columns to
 * write or null when nothing changed.
 *
 * The one rule that matters is that `stage_rank` is a **high-water mark**. It never goes down:
 *
 *  - A rejection is the clearest case. Losing at the final round and losing at the resume screen
 *    are completely different signals about how a candidate is doing, and the only thing that
 *    tells them apart afterwards is the furthest stage the row ever reached. Overwriting it with
 *    a low rank at the moment of rejection would destroy precisely the record worth keeping.
 *  - Out-of-order mail is the common case. An automated "your application is being reviewed"
 *    nudge routinely arrives days after a real interview has been scheduled, and a courtesy
 *    "we're still reviewing applicants" lands after an assessment has already been submitted.
 *    Treating those as regressions would walk the stage backwards on noise.
 *
 * A `stage_total` learned later is still recorded even when the rank does not move, since it
 * usually comes from the research file rather than the mail and is often known only after the
 * fact. A label is likewise allowed to fill in at the same rank when the row has none, but never
 * to overwrite one that is already there — the first email to name a stage described it as it was
 * being entered, which is the more accurate wording.
 */
export function deriveStageUpdate(
  classification: StageClassification,
  existing: Pick<
    ApplicationStageFields,
    "stage_rank" | "stage_label" | "stage_total" | "stage_reached_at" | "stage_source_ref"
  >,
  email: { id: string; date: string }
): ApplicationStageFields | null {
  const incomingTotal = normalizeTotal(classification.stageTotal);
  const incomingRank = isStageRank(classification.stageRank) ? classification.stageRank : null;
  const incomingLabel = classification.stageLabel?.trim() || null;

  const currentRank = isStageRank(existing.stage_rank) ? existing.stage_rank : null;
  const currentTotal = normalizeTotal(existing.stage_total);

  // A total is never allowed to claim fewer rounds than a stage already reached; that pairing is
  // one of the two facts being wrong, and the reached stage is the one with an email behind it.
  const bestRank = incomingRank !== null && (currentRank === null || incomingRank > currentRank)
    ? incomingRank
    : currentRank;
  const total = incomingTotal ?? currentTotal;
  const coherentTotal = total !== null && bestRank !== null && total < bestRank ? null : total;

  // Nothing about the stage itself moved: the only thing that can still be new is the round count.
  if (bestRank === currentRank) {
    const labelFillIn = currentRank !== null && !existing.stage_label && incomingLabel
      ? incomingLabel
      : existing.stage_label;
    const totalChanged = coherentTotal !== currentTotal;
    const labelChanged = labelFillIn !== existing.stage_label;
    if (!totalChanged && !labelChanged) return null;
    if (currentRank === null) {
      // No stage recorded at all, so there is no coherent row to attach a total to yet.
      return null;
    }
    return {
      stage_rank: currentRank,
      stage_label: labelFillIn ?? stageName(currentRank),
      stage_total: coherentTotal,
      stage_reached_at: existing.stage_reached_at,
      stage_source_ref: existing.stage_source_ref,
    };
  }

  return {
    stage_rank: bestRank,
    stage_label: incomingLabel ?? stageName(bestRank as number),
    stage_total: coherentTotal,
    stage_reached_at: email.date,
    stage_source_ref: email.id,
  };
}

function normalizeTotal(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return null;
  return value;
}

/** One short line for the UI: "Round 3 of 5 · <ASSESSMENT_NAME> Profile submitted". Falls back to the
 * generic rung name when the company's own wording is missing, and omits the round count rather
 * than inventing a denominator. */
export function describeStage(fields: Pick<ApplicationStageFields, "stage_rank" | "stage_label" | "stage_total">): string {
  const rank = isStageRank(fields.stage_rank) ? fields.stage_rank : null;
  if (rank === null) return "Submitted";
  const total = normalizeTotal(fields.stage_total);
  const position = total !== null ? `Round ${rank} of ${total}` : stageName(rank);
  const label = fields.stage_label?.trim();
  return label && label !== position ? `${position} · ${label}` : position;
}

/** True when the row got past the initial submission — the "made it past the resume screen"
 * question, asked without the caller needing to know the scale. */
export function clearedFirstScreen(fields: Pick<ApplicationStageFields, "stage_rank">): boolean {
  return isStageRank(fields.stage_rank) && fields.stage_rank >= 1;
}

/** Sort comparator putting the furthest-advanced applications first, ties broken by how recently
 * the stage was reached. Rows with no stage recorded sort last. */
export function compareStageProgress(
  a: Pick<ApplicationStageFields, "stage_rank" | "stage_reached_at">,
  b: Pick<ApplicationStageFields, "stage_rank" | "stage_reached_at">
): number {
  const ra = isStageRank(a.stage_rank) ? a.stage_rank : -1;
  const rb = isStageRank(b.stage_rank) ? b.stage_rank : -1;
  if (ra !== rb) return rb - ra;
  const ta = a.stage_reached_at ? Date.parse(a.stage_reached_at) : 0;
  const tb = b.stage_reached_at ? Date.parse(b.stage_reached_at) : 0;
  return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
}
