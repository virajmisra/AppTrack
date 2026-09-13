import type { RoleFamily } from "./role-families.ts";

/** Resume review without the app ever holding an API key.
 *
 * AppTrack deliberately has no LLM credentials of its own, and the same reasoning that keeps Gmail
 * out of `.env.local` applies here: reading a resume against a field is a judgement, and the app's
 * job is to do the lookups and let a Claude session do the reading. `/api/applications/reconcile`
 * and `/api/shortlist` already work this way, each publishing the contract its caller must answer.
 *
 * What is different here is who holds the session. Those two contracts assume Claude Code. This one
 * assumes nothing: the app renders a prompt, the candidate pastes it into any Claude — claude.ai
 * included — together with their resume, and pastes the JSON answer back. That makes the feature
 * work for the friends who do not have Claude Code, which is most of them, rather than being a
 * capability only the owner has.
 *
 * This module is the pure half: it builds the prompt and validates what comes back. It is
 * deliberately strict about the shape and deliberately forgiving about everything else — a model
 * that wraps its JSON in prose or a code fence should not cost the user a retry.
 */

export const RESUME_ASSESSMENT_VERSION = 1;

export interface RoleFamilyFit {
  familyId: string;
  fit: "strong" | "partial" | "weak";
  /** Why, naming the resume item and the thing it answers. The whole point of this being read by
   * a model rather than counted by a keyword matcher. */
  why: string;
}

export interface ResumeAssessment {
  version: number;
  /** 0-100. Anchored in the prompt so it means roughly the same thing between runs; still a
   * calibration aid rather than a verdict, and the UI says so. */
  score: number;
  readiness: "ready_now" | "target" | "reach";
  summary: string;
  strengths: string[];
  gaps: string[];
  roleFamilyFit: RoleFamilyFit[];
}

export interface ResumeAssessmentInput {
  roleFamilies: RoleFamily[];
  academicLevel: string;
  seeking: string;
  targetTerm?: string | null;
}

/** The prompt the candidate copies. Written to be pasted next to a resume with no other context,
 * so it restates everything it depends on rather than assuming the reader knows what AppTrack is. */
export function buildResumePrompt(input: ResumeAssessmentInput): string {
  const families = input.roleFamilies.length
    ? input.roleFamilies.map((family) => `  - ${family.id}: ${family.label}`).join("\n")
    : "  (none selected)";

  return `I am going to paste my resume below. Assess it for ${input.seeking === "new_grad" ? "new-graduate roles" : "internships"}${
    input.targetTerm ? ` starting ${input.targetTerm}` : ""
  }, as a ${input.academicLevel === "graduate" ? "graduate student" : "undergraduate"}.

The fields I am applying in are:
${families}

Score the resume 0-100 using these anchors, and do not drift from them:
  - 0-39   little relevant evidence for these fields yet
  - 40-59  some coursework or projects, no substantial applied experience
  - 60-74  real projects or one relevant internship; competitive for many postings
  - 75-89  strong applied experience; competitive at selective employers
  - 90-100 exceptional; competitive anywhere in these fields

Then map the score to a readiness band: "ready_now" for 75+, "target" for 55-74, "reach" below 55.

Be specific and be honest. A strength must name the actual item on the resume, not a category. A
gap must be something a real posting in these fields would ask for and this resume does not show.
If a field is weakly supported, say "weak" — an inflated reading produces a job feed full of roles
I will not get.

Reply with ONLY a JSON object in exactly this shape, and nothing else:

{
  "version": ${RESUME_ASSESSMENT_VERSION},
  "score": 0,
  "readiness": "ready_now" | "target" | "reach",
  "summary": "one or two sentences",
  "strengths": ["..."],
  "gaps": ["..."],
  "roleFamilyFit": [
    { "familyId": "<one of the ids above>", "fit": "strong" | "partial" | "weak", "why": "..." }
  ]
}

My resume follows.
`;
}

function asStringArray(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, cap);
}

function asFit(value: unknown): RoleFamilyFit["fit"] | null {
  return value === "strong" || value === "partial" || value === "weak" ? value : null;
}

function asReadiness(value: unknown): ResumeAssessment["readiness"] | null {
  return value === "ready_now" || value === "target" || value === "reach" ? value : null;
}

/** Pulls the JSON object out of whatever the user pasted.
 *
 * Models routinely answer with a ```json fence, or a sentence of preamble, and making somebody
 * re-run a Claude conversation over a stray "Here you go:" would be a poor trade. Scanning from the
 * first `{` to the last `}` handles every real case; anything left is a genuine parse failure. */
function extractJson(raw: string): unknown {
  const text = raw.trim();
  if (!text) throw new Error("Nothing was pasted.");

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("That does not look like JSON. Paste Claude's whole reply, or just the { … } object.");
  }

  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("That JSON could not be parsed. Check nothing was cut off when copying.");
  }
}

/** Validates and normalizes a pasted assessment.
 *
 * Hand-written rather than schema-library-based, matching `toRawEmail` in the reconcile route —
 * the project has no validation dependency and this is not the place to add one. Throws with a
 * message a person can act on, because a person is who reads it.
 *
 * `familyId`s that are not among the candidate's selected fields are dropped rather than rejected:
 * a model inventing an extra row should not invalidate an otherwise good assessment. */
export function parseResumeAssessment(raw: string, validFamilyIds: readonly string[]): ResumeAssessment {
  const value = extractJson(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  const record = value as Record<string, unknown>;

  const score = typeof record.score === "number" && Number.isFinite(record.score) ? record.score : null;
  if (score === null) throw new Error('Missing a numeric "score".');
  if (score < 0 || score > 100) throw new Error('"score" must be between 0 and 100.');

  const readiness = asReadiness(record.readiness);
  if (!readiness) throw new Error('"readiness" must be "ready_now", "target" or "reach".');

  const summary = typeof record.summary === "string" ? record.summary.trim() : "";
  if (!summary) throw new Error('Missing a "summary".');

  const allowed = new Set(validFamilyIds);
  const roleFamilyFit: RoleFamilyFit[] = [];
  if (Array.isArray(record.roleFamilyFit)) {
    for (const entry of record.roleFamilyFit) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const familyId = typeof row.familyId === "string" ? row.familyId.trim() : "";
      const fit = asFit(row.fit);
      if (!familyId || !fit) continue;
      if (allowed.size > 0 && !allowed.has(familyId)) continue;
      roleFamilyFit.push({
        familyId,
        fit,
        why: typeof row.why === "string" ? row.why.trim() : "",
      });
    }
  }

  return {
    version: typeof record.version === "number" ? record.version : RESUME_ASSESSMENT_VERSION,
    score: Math.round(score),
    readiness,
    summary,
    strengths: asStringArray(record.strengths, 12),
    gaps: asStringArray(record.gaps, 12),
    roleFamilyFit,
  };
}
