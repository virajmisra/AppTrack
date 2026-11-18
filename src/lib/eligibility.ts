export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
}

const CLEARANCE_TRIGGER = /(active\s+)?(security clearance|ts\/sci|top secret)/gi;

/* ---- Clearance detection ----------------------------------------------------------------------
 *
 * A clearance mention means one of three things, and only the first is a bar for a student:
 *
 *   - **Active.** "Must currently hold an active TS/SCI", "Active and transferable clearance is
 *     required prior to start date". The candidate has to arrive with one, which an intern almost
 *     never has.
 *   - **Sponsored.** "This position will require a government security clearance" (Lockheed
 *     Martin), "Are able to obtain an Interim Secret clearance by your start date" (APL), "Active
 *     and existing security clearance required after day 1" (RTX). The employer puts the candidate
 *     through the investigation; what the candidate needs is US citizenship and a clean record.
 *   - **Neither.** "Security Clearance Type: None/Not Required" (every RTX posting that needs no
 *     clearance carries this field), "Secret clearance is preferred", "Active Security Clearance"
 *     under a *Desired Skills* or *How You Can Stand Out* heading.
 *
 * The first version of this rule read any of these near "must" or "required" as a bar, which hid
 * 127 software internships in November 2026 — all three Lockheed Martin Software Engineer Intern
 * postings among them, found because one was sent over from LinkedIn. Each mention is now read in
 * its own sentence and classified, and the strongest reading in the posting wins. */

/** One requirement: the text between sentence ends, semicolons and list bullets. A clause cap keeps
 * a description with no punctuation from becoming one enormous sentence. */
const CLAUSE_BREAK = /(?<!\b[A-Z])\.(?=[\s\u200b]|$)|[;!?](?=[\s\u200b]|$)|\n|\s\*\s|&bull;|•|·/g;
const CLAUSE_CAP = 220;

/** The field says there is no clearance at all. */
const CLEARANCE_NOT_REQUIRED =
  /\b(?:none|not)\s*(?:\/\s*not\s+)?required\b|\bno\s+(?:security\s+)?clearance\b|\bnot\s+be\s+a\s+need\b|\b(?:does|will)\s+not\s+(?:need|require)\b|\bnone\s+required\b/i;

/** A wish rather than a requirement. */
const CLEARANCE_HEDGE =
  /\b(?:preferred|a\s+plus|plus\b|desired|nice\s+to\s+have|bonus|encouraged|advantage|beneficial|stand\s+out|impressive|ideal(?:ly)?)\b/i;

/** An application form asking the question, not the posting stating a requirement: "Do you have an
 * active Security Clearance?", or Greenhouse's "Active Security Clearance(s)" dropdown label. */
const CLEARANCE_QUESTION = /^\W*(?:do|have|are|will)\s+you\b|clearances?\s*\(s\)/i;

/** The heading a clearance sits under, nearest first. Wider than `SECTION_HEADING` because the
 * defense employers have their own: APL lists "Already possess a Secret level clearance" under
 * "You'll go above and beyond our minimum requirements if you…", Aerospace under "How You Can Stand
 * Out", Lockheed under "Desired Skills". */
const CLEARANCE_HEADING = new RegExp(
  [
    // Wishes. Only heading-shaped forms, so "a Secret clearance is preferred" in body text is not
    // mistaken for the start of a preferred section that swallows a real requirement after it.
    "(?<wish>(?:preferred|desired|bonus)(?:\\s+(?:qualifications|skills|experience|requirements))?\\s*:|" +
      "(?:preferred|desired|bonus)\\s+(?:qualifications|skills|experience)|nice[\\s-]to[\\s-]haves?|" +
      "(?:qualifications|skills)\\s+we\\s+prefer|stand\\s+out|above\\s+and\\s+beyond|put\\s+you\\s+ahead)",
    // Requirements. "our minimum requirements" is APL's lead-in to its wish list, not a heading.
    "(?<!our\\s)(?:minimum|basic|required)\\s+(?:qualifications|skills|requirements|experience)|requirements?\\s*:|" +
      "what\\s+we\\s+need|must[\\s-]haves?|what\\s+you(?:['’]ll)?\\s+(?:need|bring)",
  ].join("|"),
  "gi"
);

/** Far enough back to clear a long bulleted list; the nearest heading wins either way. */
const HEADING_LOOKBACK = 1500;

function underClearancePreferredHeading(text: string, at: number): boolean {
  let wish = false;
  for (const m of text.slice(Math.max(0, at - HEADING_LOOKBACK), at).matchAll(CLEARANCE_HEADING)) {
    wish = m.groups?.wish !== undefined;
  }
  return wish;
}

/** The employer puts the candidate through the process. Checked before the active markers, because
 * the commonest sponsored wording still says "active": "Active clearance, or eligibility and
 * willingness to obtain one", "Active and existing security clearance required after day 1", and
 * Sierra Nevada's reason for wanting citizens, "U.S. Citizenship status is required as this
 * position needs an active U.S. Security Clearance for employment". */
const CLEARANCE_SPONSORED =
  /\b(?:obtain(?:able|ing|ed)?|attain|acquire|eligib(?:le|ility)\s+(?:for|to)|willing(?:ness)?|sponsor(?:ed|ship)?|subject\s+to|investigation|after\s+(?:day\s+(?:1|one)|hire|start)|within\s+\w+\s+(?:days|months)|upon\s+hire|will\s+(?:be\s+)?requir(?:e|ed)|will\s+need|will\s+have\s+to|process\s+for|apply\s+for|interim)\b|^\W*maintaining\b|\bcitizen(?:ship)?\b.{0,40}\b(?:as|because|since)\b/i;

/** The candidate must already hold one. */
const CLEARANCE_ACTIVE =
  /\b(?:active|current(?:ly)?|existing|transferable|in\s+place|possess(?:es|ion)?|must\s+(?:already\s+)?(?:hold|have)|currently\s+(?:hold|have|possess)|verification\s+of)\b/i;

/** A clearance stated as a requirement at all, once the "not required" and hedged readings are
 * ruled out. Kept as broad as the original context list so sponsored roles are still recorded as
 * citizenship-gated. */
const CLEARANCE_REQUIRED = /\b(?:requir(?:e|ed|es|ement|ements)|must|need(?:s|ed)?|prerequisite|pre-requisite|condition)\b/i;

type ClearanceReading = "active" | "sponsored" | null;

function clauseAround(text: string, at: number, length: number): string {
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(CLAUSE_BREAK)) {
    if (m.index < at) start = m.index + m[0].length;
    else if (m.index >= at + length) {
      end = m.index;
      break;
    }
  }
  return text.slice(Math.max(start, at - CLAUSE_CAP), Math.min(end, at + length + CLAUSE_CAP));
}

function readClearanceMention(text: string, at: number, length: number): ClearanceReading {
  const clause = clauseAround(text, at, length);
  if (CLEARANCE_NOT_REQUIRED.test(clause)) return null;
  if (CLEARANCE_QUESTION.test(clause) || /^\s*\?/.test(text.slice(at + length, at + length + 40).replace(/^[^?.\n]*/, ""))) return null;
  if (CLEARANCE_HEDGE.test(clause) || underClearancePreferredHeading(text, at)) return null;
  if (CLEARANCE_SPONSORED.test(clause)) return "sponsored";
  if (CLEARANCE_ACTIVE.test(clause)) return "active";
  if (CLEARANCE_REQUIRED.test(clause)) return "sponsored";
  return null;
}

/** The strongest reading of any clearance mention in the posting. */
function detectClearance(text: string): ClearanceReading {
  let reading: ClearanceReading = null;
  for (const m of text.matchAll(CLEARANCE_TRIGGER)) {
    const r = readClearanceMention(text, m.index, m[0].length);
    if (r === "active") return "active";
    if (r === "sponsored") reading = "sponsored";
  }
  return reading;
}

/* ---- Graduate-only detection ------------------------------------------------------------------
 *
 * This reads degree *lists* rather than matching fixed phrases. The fixed-phrase version needed the
 * degree word directly before "degree" or "program", so the commonest wording of all — "Pursuing a
 * Master's or PhD degree", where "or PhD" sits in between — cleared it, along with "Pursuing MS or
 * PhD", "Pursuit of a PhD" and "Students working towards a Master's or PhD Level Degree". Its veto
 * fired on any "bachelor" anywhere in the text, which in a graduate posting is usually the degree
 * already held. An audit of the live feed in October 2026 found 187 graduate-only postings visible
 * between the two, against 332 the old rule caught.
 *
 * A requirement clause is a lead-in ("pursuing", "enrolled in", "working towards", "Degree Level:")
 * followed by a run of degree names and the glue between them ("Master's, or PhD", "BS/MS/PhD",
 * "an advanced degree (M.S. or Ph.D.)"). A clause naming only graduate degrees is evidence the
 * posting is graduate-only; a clause naming any undergraduate level means it is not.
 *
 * Both apostrophes matter throughout. Postings pasted out of Word carry the curly U+2019
 * ("Master’s"), which `'?` does not match — Cigna's and Micron's internships both cleared the gate
 * on that alone. */

/** Letter boundaries rather than `\b`, which fails after the trailing dot of "M.S." or "Ph.D.". */
const NOT_AFTER_LETTER = "(?<![a-z])";
const NOT_BEFORE_LETTER = "(?![a-z])";

/** "graduate" and "advanced" on their own name no degree, so they only count when the clause
 * goes on to say degree, program or student — see `classifyDegreeList`. "MA" is left out because
 * in a description it is far more often Massachusetts. */
const GRAD_DEGREE =
  `${NOT_AFTER_LETTER}(?:master['’]?s?|ph\\.?\\s?d\\.?s?|doctora(?:l|te)|m\\.\\s?s\\.?|m\\.?sc\\.?|ms|` +
  `m\\.?eng\\.?|m\\.?b\\.?a\\.?|post-?graduate|graduate|advanced)${NOT_BEFORE_LETTER}`;
const UNDERGRAD_DEGREE =
  `${NOT_AFTER_LETTER}(?:bachelor['’´]?s?|undergrad(?:uate)?s?|b\\.\\s?s\\.?|b\\.?sc\\.?|bs|b\\.\\s?a\\.?|ba|` +
  `b\\.?eng\\.?|b\\.?tech|associate['’]?s?|sophomores?|juniors?|seniors?|freshm[ae]n)${NOT_BEFORE_LETTER}`;

const DEGREE_TOKEN = new RegExp(`${GRAD_DEGREE}|${UNDERGRAD_DEGREE}`, "iy");
const IS_UNDERGRAD_TOKEN = new RegExp(`^(?:${UNDERGRAD_DEGREE})$`, "i");
const ANY_UNDERGRAD_TOKEN = new RegExp(UNDERGRAD_DEGREE, "i");
const UNNAMED_GRAD_TOKEN = /^(?:graduate|advanced|post-?graduate)$/i;

/** What may sit between two degree names in one list. Deliberately excludes a bare "in", which is
 * where the list ends and the field of study begins ("Master's or PhD in Computer Science"). */
const LIST_GLUE =
  /(?:\s+|[,/&()+\-–]|\b(?:or|and|nor|an?|the|your|degrees?|program(?:me)?s?|level|students?|candidates?|higher|above|equivalent|stud(?:y|ies)|of|year|in an?|school|currently|professional)\b)/iy;

const REQUIREMENT_LEAD =
  /\b(?:currently\s+)?(?:pursuing|pursuit\s+of|pursuance\s+of|enrolled(?:\s+in)?|enrollment\s+in|working\s+(?:towards?|on)|(?:in\s+the\s+process\s+of\s+)?obtaining|studying\s+(?:for|towards?)|completing|candidates?\s+for|degree\s+level|education\s+level|must\s+be(?:\s+an?)?|should\s+have\s+a\s+predicted|graduating\s+with|entering)\b/gi;

/** Words between a lead-in and the first degree name: "Currently enrolled **as a full-time student
 * in a** bachelor's degree program", "working towards **the completion of an** undergraduate degree". */
const LEAD_FILLER =
  /^[\s:,(\-–]*(?:(?:an?|as|the|your|either|currently|enrolled|in|student|students|towards?|of|or|&|and|pursuing|obtaining|completing|completion|final\s+year|full-time|accredited|related|degree)\b[\s:,(\-–]*)*/i;

/** "Masters or PhD preferred" is a wish, not a bar. */
const HEDGED_AFTER =
  /^[\s,)]*(?:degree|program|students?)?[\s,)]*(?:is\s+|are\s+)?(?:preferred|a\s+plus|plus|nice\s+to\s+have|bonus|desired|an\s+advantage|beneficial|highly\s+desired)/i;

/** A clause under a "Preferred Qualifications" heading is a wish too. The nearest heading before
 * the clause decides — Intel's GPU internship asks for "2nd or 3rd year of studies" under Minimum
 * and "currently pursuing a Master's" under Preferred. */
const SECTION_HEADING =
  /\b(preferred|desired|bonus|nice[\s-]to[\s-]haves?|ways\s+to\s+stand\s+out|what\s+will\s+put\s+you\s+ahead|minimum|basic|required|requirements|must[\s-]haves?|what\s+we\s+need)\b(?:\s+(?:qualifications?|skills?|requirements?|experience|education))?\s*[:\-–]?/gi;
const PREFERRED_HEADING = /^(preferred|desired|bonus|nice|ways|what\s+will)/i;

/** What has to come straight after a bare "graduate" or "advanced" for it to name a degree.
 * Anchored, because "unless such individuals are enrolled in or graduate from a program" (Barclays)
 * has "program" a few words later and means nothing of the kind. */
const DEGREE_NOUN =
  /^[\s)-]*(?:professional\s+|level\s+)?(?:degrees?|programs?|programmes?|students?|stud(?:y|ies)|school|candidates?)\b/i;

/** "(PhD)" or "(Masters)" as a tag, which is how Meta, GM and ServiceNow mark the graduate variant
 * of a role they also post at the undergraduate level. Often only present in the title. "(MS)" is
 * left out: Greenhouse's disability self-identification form lists "multiple sclerosis (MS)" on
 * every posting that carries it. */
const DEGREE_TAG = /\((?:ph\.?\s?d\.?|master['’]?s|masters|mba)\)/gi;
const TITLE_DEGREE = /\b(?:ph\.?\s?d|master['’]s|masters|mba)\b/i;
/** Narrower than `UNDERGRAD_DEGREE`: a title says "Associate Consultant" or "Senior Year" without
 * meaning a degree, and "MS" in a title is as often Mississippi. Marvell posts one role three times,
 * suffixed "BS", "MS" and "PhD", with the same description. */
const TITLE_UNDERGRAD = /\b(?:bs|b\.s\.|bsc|b\.sc|bachelor['’]?s?|undergrad(?:uate)?)\b/i;

/** The second shape a requirement takes: no lead-in, just the degree in front of the person —
 * "Ph.D. candidate from a top program", "We're looking for PhD and masters students", "Current BS,
 * MS or PhD student". A bare "graduate students" is not enough on its own here, because pay
 * disclosures say "to accommodate actuarial candidates and graduate students" in postings open to
 * everybody. */
const ANY_DEGREE = `(?:${GRAD_DEGREE}|${UNDERGRAD_DEGREE})`;
/** ", " and ", or " and " and " all join one list — "undergraduate, graduate, and doctoral students". */
const STUDENT_LIST_GLUE = `(?:\\s*\\([^()]{1,20}\\))?(?:(?:\\s*(?:[,/&]|\\bor\\b|\\band\\b)\\s*)+(?:an?\\s+)?|\\s+)`;
const STUDENT_CLAUSE = new RegExp(
  `${ANY_DEGREE}(?:${STUDENT_LIST_GLUE}${ANY_DEGREE})*\\s+(?:level\\s+)?(?:students?|candidates?)(\\s+only)?\\b`,
  "gi"
);

/** Undergraduates being in scope, said anywhere in the posting rather than in a requirement
 * clause: "Exceptional undergraduates entering their senior year are welcome to apply", "$32.00
 * per hour for undergraduate students", "rising senior", "third or fourth year". A bare "Bachelor's
 * degree" is deliberately *not* here: in a graduate posting it is the degree already held
 * ("Bachelor's degree required; pursuing a Master's"), and the same goes for "Undergraduate GPA" on
 * an application form. Treating any mention as a veto is what hid most graduate-only postings. */
const UNDERGRADS_WELCOME =
  /\bundergrad(?:uate)?s?\b,?\s+(?:or|and|students?|candidates?|level|entering|are\s+welcome|college|intern|program|degree\s+program)\b|\b(?:or|and|advanced|rising\s+senior)\s+undergrad(?:uate)?s?\b|\b(?:rising|entering)\s+(?:sophomores?|juniors?|seniors?)\b|\b(?:freshman|sophomore|junior|senior)\s+(?:or\s+\w+\s+)?(?:year|standing)\b|\b(?:second|third|2nd|3rd)\s+or\s+(?:third|fourth|3rd|4th)\s+year\b(?!\s+of\s+(?:an?\s+|the\s+|their\s+|your\s+)?(?:master|ph\.?\s?d|graduate|doctoral))|\bbachelor['’´]?s?(?:\s+degree)?\s+program\b|\b(?:pursuing|towards?)\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:either\s+)?bachelor|\bfor\s+undergrad(?:uate)?s?\b|\ba\s+degree\s+or\s+(?:an?\s+)?(?:advanced|graduate)\s+degree|\b(?:4|four)[-\s]year\s+(?:accredited\s+)?(?:college|university|degree|program)|\bcollege\s+(?:or|and)\s+(?:mba|graduate|master)/i;

/** AMD closes every internship with "Whether you're an undergrad or a PhD student, your
 * contributions matter" — including the ones that require a PhD two paragraphs earlier. It is a
 * slogan, not a statement of who may apply. */
const UNDERGRAD_SLOGAN = /whether\s+you['’]re\s+an?\s+undergrad(?:uate)?\s+or\s+an?\s+ph\.?d\.?\s+student/gi;

/** "a 4th or 5th year senior Ph.D student" (Figma): a class year in front of a graduate degree
 * describes seniority within that degree, not an undergraduate. */
const SENIORITY_OF_GRAD_DEGREE = /\b(?:freshman|sophomore|junior|senior)\s+(?=(?:ph\.?\s?d|master|graduate|doctoral))/gi;

interface DegreeClause {
  kind: "graduate" | "undergraduate";
  end: number;
}

/** The longest run of degree names and glue starting at `start`. */
function readDegreeList(text: string, start: number): { tokens: string[]; end: number } {
  const tokens: string[] = [];
  let pos = start;
  let end = start;
  for (;;) {
    DEGREE_TOKEN.lastIndex = pos;
    const token = DEGREE_TOKEN.exec(text);
    if (token) {
      tokens.push(token[0]);
      pos = end = DEGREE_TOKEN.lastIndex;
      continue;
    }
    LIST_GLUE.lastIndex = pos;
    const glue = LIST_GLUE.exec(text);
    if (!glue || glue[0].length === 0 || LIST_GLUE.lastIndex - end > 40) break;
    pos = LIST_GLUE.lastIndex;
  }
  return { tokens, end };
}

function classifyDegreeList(tokens: string[], following: string): DegreeClause["kind"] | null {
  if (tokens.length === 0) return null;
  if (tokens.some((t) => IS_UNDERGRAD_TOKEN.test(t))) return "undergraduate";
  // "pursuing advanced research" names no degree; "pursuing an advanced degree" does.
  if (tokens.every((t) => UNNAMED_GRAD_TOKEN.test(t)) && !DEGREE_NOUN.test(following)) return null;
  return "graduate";
}

function underPreferredHeading(text: string, at: number): boolean {
  let last: string | null = null;
  for (const m of text.slice(Math.max(0, at - 400), at).matchAll(SECTION_HEADING)) last = m[1];
  return last !== null && PREFERRED_HEADING.test(last);
}

/** A graduate clause that is only a wish. "Pursuing an advanced degree (Master's or PhD
 * preferred)" still requires the advanced degree, so a hedge only discounts the clause when no
 * unnamed graduate degree came before it. */
function isHedged(text: string, start: number, end: number, at: number): boolean {
  if (underPreferredHeading(text, at)) return true;
  if (!HEDGED_AFTER.test(text.slice(end, end + 40))) return false;
  return !/\b(?:advanced|graduate)\s+(?:degree|program|stud(?:y|ies))/i.test(text.slice(start, end));
}

/** "(not a Masters or Graduate student)" rules the graduate degree out — Electronic Arts. */
const NEGATED_BEFORE = /\bnot\s+(?:an?\s+)?$/i;

/** "You are currently enrolled in a Computer Science program (or a related field) or pursuing your
 * Masters or PhD" (Modernizing Medicine): a graduate clause offered as the other half of an "or",
 * after an enrollment that names no level, is one option rather than the requirement. */
function isAlternative(text: string, at: number): boolean {
  if (!/\bor\s+$/i.test(text.slice(Math.max(0, at - 6), at))) return false;
  const before = restOfSentenceBefore(text, at);
  // "Enrolled in or holding an MSc degree …, or currently pursuing a PhD" offers two graduate options.
  return /\b(?:enrolled|enrollment|program|degree|student)\b/i.test(before) && !GRAD_DEGREE_ANYWHERE.test(before);
}
const GRAD_DEGREE_ANYWHERE = new RegExp(GRAD_DEGREE, "i");

function restOfSentenceBefore(text: string, at: number): string {
  const before = text.slice(Math.max(0, at - 150), at);
  let stop = -1;
  for (const m of before.matchAll(/[.;!?]\s+[A-Z]/g)) stop = m.index;
  return stop === -1 ? before : before.slice(stop + 1);
}

function degreeClauses(text: string): DegreeClause[] {
  const clauses: DegreeClause[] = [];
  const lead = new RegExp(REQUIREMENT_LEAD.source, REQUIREMENT_LEAD.flags);
  let m: RegExpExecArray | null;
  while ((m = lead.exec(text)) !== null) {
    const afterLead = m.index + m[0].length;
    const start = afterLead + (LEAD_FILLER.exec(text.slice(afterLead, afterLead + 60))?.[0].length ?? 0);
    const { tokens, end } = readDegreeList(text, start);
    const kind = classifyDegreeList(tokens, text.slice(end, end + 30));
    if (!kind) continue;
    if (kind === "graduate" && (isHedged(text, start, end, m.index) || isAlternative(text, m.index))) continue;
    clauses.push({ kind, end });
  }

  for (const s of text.matchAll(new RegExp(STUDENT_CLAUSE.source, STUDENT_CLAUSE.flags))) {
    if (NEGATED_BEFORE.test(text.slice(Math.max(0, s.index - 12), s.index))) continue;
    const tokens = [...s[0].matchAll(new RegExp(DEGREE_TOKEN.source, "gi"))].map((t) => t[0]);
    const end = s.index + s[0].length;
    if (tokens.some((t) => IS_UNDERGRAD_TOKEN.test(t))) {
      clauses.push({ kind: "undergraduate", end });
    } else if (tokens.some((t) => !UNNAMED_GRAD_TOKEN.test(t)) || s[1]) {
      if (!isHedged(text, s.index, end, s.index)) clauses.push({ kind: "graduate", end });
    }
  }
  return clauses;
}

/** The rest of the sentence a clause ends in. "Currently enrolled in a master's program, or in the
 * third or fourth year of a bachelor's program" is one requirement, even though the list reader
 * stops at the comma. */
function restOfSentence(text: string, from: number): string {
  const rest = text.slice(from, from + 150);
  const stop = rest.search(/[.;!?]\s+[A-Z]/);
  return stop === -1 ? rest : rest.slice(0, stop);
}

function detectGraduateOnly(description: string, title: string | null | undefined): boolean {
  const text = description.replace(UNDERGRAD_SLOGAN, " ").replace(SENIORITY_OF_GRAD_DEGREE, "");
  const clauses = degreeClauses(text);
  const graduateClauses = clauses.filter((c) => c.kind === "graduate");

  let tagged = !!title && TITLE_DEGREE.test(title) && !ANY_UNDERGRAD_TOKEN.test(title);
  for (const source of [title ?? "", text]) {
    for (const tag of source.matchAll(DEGREE_TAG)) {
      const around = source.slice(Math.max(0, tag.index - 80), tag.index + 80);
      if (!ANY_UNDERGRAD_TOKEN.test(around)) tagged = true;
    }
  }
  if (!tagged && graduateClauses.length === 0) return false;

  if (title && TITLE_UNDERGRAD.test(title)) return false;
  if (clauses.some((c) => c.kind === "undergraduate")) return false;
  if (graduateClauses.some((c) => ANY_UNDERGRAD_TOKEN.test(restOfSentence(text, c.end)))) return false;
  return !UNDERGRADS_WELCOME.test(text);
}

const NEW_GRAD_TRIGGER =
  /\b(recent graduate|already graduated|must have graduated|0[-–]2 years?\s+(of\s+)?experience)\b/i;

/** What the description says about who may apply — facts about the *posting*, with no opinion
 * about any particular candidate.
 *
 * These used to collapse into a single `is_eligible` boolean at sync time, computed with one
 * candidate's circumstances baked in. Storing the signals instead is what lets a graduate student
 * and an undergraduate read the same corpus and get different, correct answers. Migration 0008
 * has the full reasoning. */
export interface EligibilitySignals {
  /** A US security clearance is part of the job, whether the candidate must arrive with one or the
   * employer sponsors it. Either way only a US citizen can hold one. */
  requiresClearance: boolean;
  /** The candidate must *already* hold an active clearance. Implies `requiresClearance`. Migration
   * 0021 split this out; before it, both readings were one flag and hid every sponsored role. */
  requiresActiveClearance: boolean;
  graduateOnly: boolean;
  newGradOnly: boolean;
}

/** The candidate side of the same three questions. A profile supplies these; `isEligibleFor`
 * combines them with the signals. */
export interface EligibilityPreferences {
  /** Holds an active US security clearance, which is the only way through a posting that wants one
   * on day one. */
  hasClearance: boolean;
  /** Can be put through a clearance investigation — in practice, is a US citizen. Opens the
   * postings where the employer sponsors the clearance, which is how defense and intelligence
   * contractors hire nearly every intern.
   *
   * Defaults to true, unlike every other preference here. The feed has always shown "ability to
   * obtain a clearance" postings to everyone; the old rule only hid the sponsored ones it happened
   * to misread as active. Defaulting to false would have taken the obtain-phrased ones away from
   * every existing reader the day this shipped. Turning it off is for someone who cannot hold one. */
  canObtainClearance: boolean;
  academicLevel: "undergraduate" | "graduate";
  /** An internship seeker should not see new-grad roles; someone about to graduate should. */
  seeking: "internship" | "new_grad";
}

/** The circumstances the tracker assumed before profiles existed, kept as the fallback so behavior
 * is unchanged for a caller that has no profile to offer. */
export const DEFAULT_ELIGIBILITY_PREFERENCES: EligibilityPreferences = {
  hasClearance: false,
  canObtainClearance: true,
  academicLevel: "undergraduate",
  seeking: "internship",
};

/** Deliberately conservative — a handful of high-confidence detections, biased toward false
 * negatives (missing some) over false positives (wrongly flagging a good posting), since a flag
 * can remove the posting outright. `text: null` (couldn't be fetched or parsed) reports every
 * signal false: unverifiable is not the same as disqualified, and the caller must not invent a
 * restriction the posting never stated.
 *
 * `title` is optional and only ever adds graduate-only evidence: a "(PhD)" or "Masters" tag in a
 * title is how several employers mark the graduate variant of a role, and the stored description
 * does not always repeat it. */
export function detectEligibilitySignals(text: string | null, title?: string | null): EligibilitySignals {
  if (!text) return { requiresClearance: false, requiresActiveClearance: false, graduateOnly: false, newGradOnly: false };

  const clearance = detectClearance(text);
  return {
    requiresClearance: clearance !== null,
    requiresActiveClearance: clearance === "active",
    graduateOnly: detectGraduateOnly(text, title),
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

  if (signals.requiresActiveClearance && !preferences.hasClearance) {
    return { eligible: false, reason: "active security clearance required" };
  }
  if (signals.requiresClearance && !preferences.hasClearance && !preferences.canObtainClearance) {
    return { eligible: false, reason: "security clearance required (US citizens only)" };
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
