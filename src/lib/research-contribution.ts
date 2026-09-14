import { normalizeCompanyName } from "./company-name.ts";
import { GENERAL_ROLE_FAMILY, isTierKey, type ResearchEvidence, type TierKey } from "./company-research.ts";
import type { ResearchGap } from "./research-gaps.ts";

/** Filling a research gap without the app ever holding an API key.
 *
 * This is the same handoff `resume-assessment.ts` is, pointed at a different question, and it
 * should read as its sibling. AppTrack has no LLM credentials of its own and is not getting any:
 * reading what a company's interview loop consists of is a judgement, so the app does the lookups
 * and a Claude session does the reading. `/api/applications/reconcile` and `/api/shortlist`
 * already work that way, each publishing the contract its caller must answer.
 *
 * What the resume review established, and what this inherits, is that the caller need not be
 * Claude Code. The app renders a prompt, the person pastes it into whatever Claude they have, and
 * pastes the JSON back. Most of the people using this deployment do not have Claude Code, so a
 * gap-filling flow that required it would be a capability only the owner has — and research is the
 * one part of the record that compounds across users, which it cannot do while one person is the
 * only one able to add to it.
 *
 * The two paths into the record — `PUT /api/research` over HTTP, and a pasted reply — must not
 * drift, so there is exactly one validator here and both run it. Two hand-written validators for
 * one contract is a failure this repo has already paid for.
 */

// ---------------------------------------------------------------------------
// The record, and the contract both paths answer
// ---------------------------------------------------------------------------

/** The evidence numbers as a caller sends them. Structurally the stored shape, kept under its own
 * name so the wire type has somewhere to diverge if it ever needs to. */
export type ResearchEvidenceInput = ResearchEvidence;

/** The tiers a caller may record. The same three as `TierKey`: `unrated` is the absence of a
 * rating, so it is deliberately not one of them. */
export type TierKeyInput = TierKey;

/** One company's loop, as a caller records it. The write-up goes into the shared pool; the tier,
 * when given, is the caller's own readiness and is stored against them alone. */
export interface ResearchUpsert {
  company: string;
  roleFamily: string;
  summary: string;
  evidence?: ResearchEvidenceInput | null;
  sources?: string[] | null;
  researchedAt?: string | null;
  tier?: TierKeyInput | null;
  tierRationale?: string | null;
}

/** A cap on one contribution, not on the record. It bounds a single request and a single paste,
 * and the prompt below truncates its own company list to the same number — so a prompt can never
 * ask for an answer that bounces off this validator on the way back in. */
export const MAX_RESEARCH_RECORDS = 100;

/**
 * Validates what a caller sent, whether it arrived over HTTP or through the clipboard.
 *
 * Hand-written rather than schema-library-based, matching `toRawEmail` in the reconcile route: the
 * project has no validation dependency and this is not the place to add one.
 *
 * Every message below is a published contract. `PUT /api/research` returns them verbatim on a 400,
 * next to the contract document, and a caller reads the two together to work out what it got
 * wrong. Rewording one changes the contract, so treat these strings the way you would treat a
 * field name.
 */
export function parseResearchRecords(body: unknown): ResearchUpsert[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error('Expected a JSON object with a "records" array.');
  }
  const raw = (body as Record<string, unknown>).records;
  if (!Array.isArray(raw)) throw new Error('Missing a "records" array.');
  if (raw.length === 0) throw new Error('"records" is empty.');
  if (raw.length > MAX_RESEARCH_RECORDS) {
    throw new Error(`Too many records: ${raw.length}, the maximum is ${MAX_RESEARCH_RECORDS}.`);
  }

  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Record ${index + 1} is not an object.`);
    }
    const row = entry as Record<string, unknown>;

    const company = typeof row.company === "string" ? row.company.trim() : "";
    const roleFamily = typeof row.roleFamily === "string" ? row.roleFamily.trim() : "";
    const summary = typeof row.summary === "string" ? row.summary.trim() : "";
    if (!company) throw new Error(`Record ${index + 1} needs a "company".`);
    if (!roleFamily) throw new Error(`Record ${index + 1} needs a "roleFamily".`);
    if (!summary) throw new Error(`Record ${index + 1} needs a "summary".`);

    const tier = row.tier;
    if (tier != null && !isTierKey(tier)) {
      throw new Error(`Record ${index + 1} has an unknown "tier": ${String(tier)}.`);
    }

    const sources = Array.isArray(row.sources)
      ? row.sources.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
      : null;

    return {
      company,
      roleFamily,
      summary,
      evidence: row.evidence && typeof row.evidence === "object" ? (row.evidence as ResearchUpsert["evidence"]) : null,
      sources,
      researchedAt: typeof row.researchedAt === "string" ? row.researchedAt : null,
      tier: tier ?? null,
      tierRationale: typeof row.tierRationale === "string" ? row.tierRationale.trim() : null,
    };
  });
}

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

export interface ResearchPromptInput {
  gaps: readonly ResearchGap[];
  /** The reader's own role families, so the prompt prints "mechanical (Mechanical Engineering &
   * Manufacturing)" rather than a bare id, and can list the ids a reply may use. */
  families: readonly { id: string; label: string }[];
}

/** How many example titles ride along with each company. Two is enough to say which loop the
 * postings belong to, and a third costs prompt length without settling anything. `ResearchGap`
 * already promises at most two; this is the formatting layer keeping that promise for a list
 * somebody built by hand. */
const MAX_EXAMPLE_TITLES = 2;

/** A gap is never `general` — the company level is not a discipline, so it is never a role's gap.
 * The rules below still explain `general`, because a reply may legitimately file a company-level
 * fact under it. `roleFamilyLabel` is null when a stored profile names a family a later edit to
 * `role-families.json` removed, and the bare id is still worth printing then. */
function describeFamily(gap: ResearchGap, labels: Map<string, string>): string {
  const label = gap.roleFamilyLabel ?? labels.get(gap.roleFamily) ?? null;
  return label ? `"${gap.roleFamily}" (${label})` : `"${gap.roleFamily}"`;
}

function formatGap(gap: ResearchGap, index: number, labels: Map<string, string>): string {
  const titles = gap.exampleTitles.slice(0, MAX_EXAMPLE_TITLES);
  const hiring = titles.length ? titles.map((title) => `"${title}"`).join(", ") : "not listed";
  return [
    `${index + 1}. ${gap.company}`,
    `   Discipline: ${describeFamily(gap, labels)}`,
    `   Hiring for: ${hiring}`,
  ].join("\n");
}

/**
 * The prompt the person copies.
 *
 * Written to be pasted into a fresh Claude with no other context, so it restates everything it
 * depends on rather than assuming the reader knows what AppTrack is — the same discipline
 * `buildResumePrompt` follows, and for the same reason: the model on the other end has never seen
 * this repository.
 *
 * Four of the rules below are settled decisions rather than phrasing, and each has a test
 * asserting the prompt still carries it. An honest "not reported" beats a plausible guess, because
 * a guess is indistinguishable from research once it is in the record. The family `general` is
 * reserved for what holds across disciplines. The tier is the reader's own readiness and belongs
 * to nobody else. And the reply is the same JSON `PUT /api/research` takes, because the paste path
 * and the HTTP path run through one validator.
 */
export function buildResearchPrompt(input: ResearchPromptInput): string {
  const labels = new Map(input.families.map((family) => [family.id, family.label]));

  const listed = input.gaps.slice(0, MAX_RESEARCH_RECORDS);
  const overflow = input.gaps.length - listed.length;
  const list = listed.length
    ? listed.map((gap, index) => formatGap(gap, index, labels)).join("\n\n")
    : "(Nothing is missing. Every company in my feed already has a write-up for my field.)";
  const overflowNote =
    overflow > 0
      ? `\nThat is the first ${listed.length} of ${input.gaps.length}. Ask me for the rest once I have saved these.\n`
      : "";

  const validIds = [...input.families.map((family) => family.id), GENERAL_ROLE_FAMILY];

  // The worked example is keyed to a family this reader actually has, never to a fixed one. An
  // example filed under "software" in a mechanical candidate's prompt invites a reply that
  // `parseResearchPaste` then refuses whole — the prompt would be teaching the one mistake the
  // paste cannot recover from. A reader with no families at all gets the general record only.
  const exampleFamily = input.gaps[0]?.roleFamily ?? input.families[0]?.id ?? null;
  const roleExample = exampleFamily
    ? `    {
      "company": "Genentech",
      "roleFamily": "${exampleFamily}",
      "summary": "Two technical rounds, the first on fundamentals and the second a deeper problem with the hiring manager, then a behavioural panel. No take-home is reported.",
      "evidence": { "difficulty": 2.7, "positivePct": 78, "medianDays": 10 },
      "sources": ["Glassdoor interview reports"],
      "researchedAt": "2026-09-13"
    },
`
    : "";

  return `I apply to internships and track them in a tool called AppTrack. It records what each company's
interview loop actually consists of, so that I know what to prepare for before I apply. Nobody has
written up the companies below yet. Research them for me.

For each one, find what the internship process actually is: how many rounds there are, what each
round tests, whether there is an online assessment and which vendor runs it, whether there is a
take-home or a case study, how long the process runs end to end, and anything else worth knowing
before starting it.

## Companies to research

${list}
${overflowNote}
## Rules

**Say plainly when something is not reported.** Write "not reported" and move on. Never infer a
loop from brand reputation, from how large a company is, or from what a company of that kind
usually does. A guess is worse than an admission of ignorance here, because once it is in the
record it is indistinguishable from research: the next person reads it as something somebody
checked.

**Research the discipline I name.** Each company above says which loop I need, and a software
write-up does not answer a mechanical candidate's question — which is why the record is keyed by
company and discipline together. If you can only find accounts of a different discipline's loop,
say so rather than filing them under the one I asked for.

**Use "general" only for facts that hold across every discipline**: the assessment vendor, the
applicant tracking system, end-to-end timelines, recruiter behaviour, and how offers are made.
Those are procurement and HR decisions, so they are the same whichever team you interview with.
Anything about what a round tests belongs to a role family instead. Here is the trap: "there is no
coding round" is a software-track observation, and filing it under "general" tells a mechanical
candidate their loop has no technical gate, which the research never established.

**The tier is optional, and it describes me rather than the company.** It is my own readiness for
that loop — not the employer's prestige, not its selectivity, not how hard people say it is. You do
not know my background, so leave "tier" out. A missing tier reads as "nobody has judged this yet",
which is honest.

**Cite what you read.** Put each source in "sources": Glassdoor interview reports, a Reddit or
LeetCode thread, the company's own careers pages. Fill in "evidence" only with numbers you actually
found — "difficulty" out of 5, "positivePct" as the share of reviewers who called the experience
positive, "medianDays" from application to decision. A missing number means "not reported", never
zero.

## What to reply with

Reply with ONLY a JSON object in exactly this shape, and nothing else:

{
  "records": [
    {
      "company": "...",
      "roleFamily": ${validIds.map((id) => `"${id}"`).join(" | ")},
      "summary": "what the rounds are and what they test, in a sentence or three",
      "evidence": { "difficulty": 0, "positivePct": 0, "medianDays": 0 },
      "sources": ["..."],
      "researchedAt": "YYYY-MM-DD",
      "tier": "ready_now" | "target" | "reach",
      "tierRationale": "..."
    }
  ]
}

Only "company", "roleFamily" and "summary" are required. Leave out any optional field you have
nothing for. Write one record per company-and-discipline pair listed above, and skip a pair you
could not find anything about rather than filling it with a guess.

Here are filled-in records, for shape. The first is one discipline's loop; the second is the
company level, and it leaves out the numbers nobody reported.

{
  "records": [
${roleExample}    {
      "company": "Genentech",
      "roleFamily": "general",
      "summary": "Applications go through Workday, and a HireVue one-way video comes before any human round. Candidates report about ten days from application to a decision, and the recruiter makes the offer by phone.",
      "sources": ["Glassdoor interview reports"],
      "researchedAt": "2026-09-13"
    }
  ]
}
`;
}

// ---------------------------------------------------------------------------
// Reading the reply back
// ---------------------------------------------------------------------------

/** Pulls the JSON object out of whatever the person pasted.
 *
 * The same scan `resume-assessment.ts` does, and deliberately a second small copy rather than a
 * shared helper: what the two handoffs have in common is a trick for tolerating a code fence, not
 * a contract, and each one tells the person to look for a different thing. Models routinely answer
 * with a fenced block, or a sentence of preamble, and making somebody re-run a Claude conversation
 * over a stray "Here you go:" would be a poor trade. Scanning from the first brace to the last
 * handles every real case; anything left is a genuine parse failure. */
function extractJson(raw: string): unknown {
  const text = raw.trim();
  if (!text) throw new Error("Nothing was pasted.");

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      'That does not look like JSON. Paste Claude\'s whole reply, or just the { "records": ... } object.'
    );
  }

  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("That JSON could not be parsed. Check nothing was cut off when copying.");
  }
}

export interface DedupedResearchRecords {
  records: ResearchUpsert[];
  /** How many records a later record covered. Zero in the normal case. */
  collapsed: number;
}

/**
 * Collapses repeated (company, role family) pairs, keeping the last.
 *
 * Keeping the last is not a judgement call, it is what the write already does. `saveResearch`
 * upserts on `(company_key, role_family)`, so saving every duplicate in order and saving only the
 * last one leave the database in the identical state. The collapse cannot lose anything that would
 * have survived the write, which is why a repeated company is not an error: a reply that mentions
 * Deere twice should not cost somebody the other eighteen companies they researched.
 *
 * It is counted rather than silent so the caller can say "3 duplicate records collapsed" instead
 * of reporting 15 saved when 18 were pasted. That count is the whole difference between this and
 * the unknown-family rule below, which throws precisely because a silent drop there leaves no sign
 * anything went missing.
 */
export function dedupeResearchRecords(records: readonly ResearchUpsert[]): DedupedResearchRecords {
  // Two levels rather than one composite string key, the same shape as `ResearchIndex` and for the
  // same reason: no separator to pick, so no way for a company name to contain one.
  const byCompany = new Map<string, Map<string, ResearchUpsert>>();
  for (const record of records) {
    // Keyed on the normalized name the database keys on, so "Deere & Company" and "Deere Company"
    // collapse here rather than becoming two writes where the second silently wins.
    const companyKey = normalizeCompanyName(record.company);
    let families = byCompany.get(companyKey);
    if (!families) {
      families = new Map();
      byCompany.set(companyKey, families);
    }
    families.set(record.roleFamily, record);
  }

  const deduped: ResearchUpsert[] = [];
  for (const families of byCompany.values()) deduped.push(...families.values());
  return { records: deduped, collapsed: records.length - deduped.length };
}

/**
 * Validates a pasted research reply.
 *
 * Runs the same `parseResearchRecords` the HTTP path runs, then checks each record's `roleFamily`
 * against the families this reader actually has, plus `general`.
 *
 * An unknown family **throws**, which is deliberately the opposite of what `parseResumeAssessment`
 * does with an unknown `familyId`. There, the stray row is one line of an otherwise good
 * assessment, and dropping it costs almost nothing. Here, a record filed under a family nobody
 * reads is a whole contribution lost: the row is written, the save reports success, and the
 * write-up is invisible to every reader forever, with no sign it went missing. Refusing the paste
 * and naming the valid ids is recoverable in a way that a silent write is not.
 *
 * Callers that want to report collapsed duplicates run `parseResearchRecords` and
 * `dedupeResearchRecords` themselves. This is the one-call form for the common case.
 */
export function parseResearchPaste(raw: string, validFamilyIds: readonly string[]): ResearchUpsert[] {
  const records = parseResearchRecords(extractJson(raw));

  const allowed = [...new Set([...validFamilyIds, GENERAL_ROLE_FAMILY])];
  const allowedSet = new Set(allowed);
  records.forEach((record, index) => {
    if (allowedSet.has(record.roleFamily)) return;
    throw new Error(
      `Record ${index + 1} (${record.company}) names a role family nobody reads: "${record.roleFamily}". Use one of: ${allowed.join(", ")}.`
    );
  });

  return dedupeResearchRecords(records).records;
}
