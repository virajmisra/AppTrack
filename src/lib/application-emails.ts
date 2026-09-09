import type { ApplicationStatus } from "@/types/database";

/** One inbound email, as handed to the reconcile pipeline. `bodyText` is the plain-text body
 * (the Gmail tool returns it directly, or an HTML→text conversion). */
export interface RawEmail {
  id: string;
  from: string;
  subject: string;
  bodyText: string;
  /** ISO timestamp the email was received. */
  date: string;
  /** What the Claude session running the hourly check made of this email. The app has no Gmail
   * credentials, so a session has already read every one of these before the endpoint sees it —
   * when it supplies a reading, that is used and the heuristics below are skipped entirely. */
  classification?: EmailClassification;
}

/** A session-supplied reading of one email. Deliberately the whole judgment: whether this is an
 * application email at all, who it is from, which role, and where the application now stands.
 * Everything downstream of this (resolving the company against target-companies.json, linking a
 * posting, deduping) stays in code, because those are lookups against our own data rather than
 * acts of reading. */
export interface EmailClassification {
  /** False for anything that isn't a real application event — marketing, job alerts, newsletters,
   * a recruiter cold-pitch. The email is then ignored, exactly as a `null` parse would be. */
  isApplicationEmail: boolean;
  /** Company as a human would name it, not an ATS slug, or null if genuinely unstated. */
  company: string | null;
  /** The role applied to, or null when the email never names one (some "thanks for applying"
   * mail genuinely doesn't). Null lands the row in the review queue rather than inventing a title. */
  roleTitle: string | null;
  /** Direct link to the posting or the candidate's application, when the email contains one. */
  jobUrl?: string | null;
  /** Where the application stands *as of this email*. */
  status: ApplicationStatus;
  /** "high" only when the company and role are both unambiguous and the email plainly states
   * what happened; "low" queues the row for a one-click confirm on the Applications page. */
  confidence: "high" | "low";
  /** What this email asks the *user* to do, in one sentence, or null when it asks nothing —
   * which is most mail. Orthogonal to `status`: an assessment invitation and its completion
   * receipt are both `status: "oa"`, and the difference between them is entirely here. */
  actionNeeded?: string | null;
  /** `yyyy-mm-dd` deadline for `actionNeeded` when the email states or implies one ("within 3
   * days of submitting your application" against a known apply date resolves to a date). Null
   * for a genuinely open-ended request — never guess, since an invented deadline shows red. */
  actionDueAt?: string | null;
  /** True when this email discharges whatever was outstanding: a completion receipt, a
   * confirmation that the form came through, or any email making the earlier ask moot. */
  clearsAction?: boolean;
  /** Where this email puts the application on the generic 0-6 ladder in `application-stage.ts`.
   * Optional: a classification that omits it leaves the recorded stage untouched, so callers
   * written before stages existed behave exactly as they did. Never lowers a recorded stage —
   * `deriveStageUpdate` keeps the high-water mark, so an out-of-order "still reviewing" nudge
   * cannot undo an assessment already submitted. */
  stageRank?: number | null;
  /** The company's own name for that stage ("<ASSESSMENT_NAME> Profile submitted"), which the generic
   * rung name cannot carry. */
  stageLabel?: string | null;
  /** How many rounds the whole loop has, when the email or the research says so. Null = unknown,
   * which renders as "First round" rather than a fabricated "Round 1 of 4". */
  stageTotal?: number | null;
}

const APPLICATION_STATUSES: ApplicationStatus[] = [
  "applied", "oa", "interview", "offer", "rejected",
];

function isApplicationStatus(value: unknown): value is ApplicationStatus {
  return typeof value === "string" && (APPLICATION_STATUSES as string[]).includes(value);
}

/** Validate an untrusted `classification` off the request body. Returns null when the shape is
 * wrong, so a malformed classification falls back to the heuristic parser instead of throwing. */
export function parseEmailClassification(value: unknown): EmailClassification | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.isApplicationEmail !== "boolean") return null;
  if (!isApplicationStatus(v.status)) return null;
  if (v.confidence !== "high" && v.confidence !== "low") return null;

  const optionalString = (raw: unknown): string | null =>
    typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;

  return {
    isApplicationEmail: v.isApplicationEmail,
    company: optionalString(v.company),
    roleTitle: optionalString(v.roleTitle),
    jobUrl: optionalString(v.jobUrl),
    status: v.status,
    confidence: v.confidence,
    // Action fields are optional: an older caller that doesn't send them simply raises and
    // clears nothing, which is the pre-0006 behaviour.
    actionNeeded: optionalString(v.actionNeeded),
    actionDueAt: optionalString(v.actionDueAt),
    clearsAction: v.clearsAction === true,
    stageRank: typeof v.stageRank === "number" ? v.stageRank : null,
    stageLabel: optionalString(v.stageLabel),
    stageTotal: typeof v.stageTotal === "number" ? v.stageTotal : null,
  };
}

/** Turn a session's reading of an email into the same shape the heuristic parser produces, so
 * everything downstream is identical whichever path produced it. Returns null when the session
 * says this isn't an application email, or when it named no company (there is nothing to file
 * the row under). A missing role title is tolerated but forces the row into the review queue. */
export function classificationToParsed(
  email: RawEmail,
  classification: EmailClassification
): ParsedApplicationEmail | null {
  if (!classification.isApplicationEmail) return null;
  if (!classification.company) return null;

  return {
    emailId: email.id,
    company: classification.company,
    companySlug: workdaySlug(email.from),
    roleTitle: classification.roleTitle ?? "Role unspecified in confirmation email",
    jobUrl: classification.jobUrl ?? null,
    status: classification.status,
    appliedOn: (email.date || new Date().toISOString()).slice(0, 10),
    confidence: classification.roleTitle ? classification.confidence : "low",
    subject: email.subject,
    actionNeeded: classification.actionNeeded ?? null,
    actionDueAt: classification.actionDueAt ?? null,
    clearsAction: classification.clearsAction === true,
    stageRank: classification.stageRank ?? null,
    stageLabel: classification.stageLabel ?? null,
    stageTotal: classification.stageTotal ?? null,
  };
}

export interface ParsedApplicationEmail {
  emailId: string;
  /** Best-guess company name. May be a raw ATS slug ("company3") — the reconcile step
   * resolves it against target-companies.json. */
  company: string;
  /** Raw sender slug for Workday-style `<slug>@myworkday.com` mail, so reconcile can fuzzy-match
   * it to a canonical name even when the slug has no spaces. Null otherwise. */
  companySlug: string | null;
  roleTitle: string;
  jobUrl: string | null;
  status: ApplicationStatus;
  appliedOn: string; // yyyy-mm-dd
  /** "high": known ATS/company sender + unambiguous confirmation phrasing + a real role, and the
   * company came from the email text (not just a bare sender slug). "low": one of those is
   * missing — the reconcile step queues it for a one-click confirm. */
  confidence: "high" | "low";
  subject: string;
  /** Carried straight through from the session's reading; see `EmailClassification`. The
   * heuristic parser never sets these — reading an obligation off an email is exactly the kind
   * of judgment the marker lists get wrong — so a heuristic parse neither raises nor clears an
   * action. */
  actionNeeded: string | null;
  actionDueAt: string | null;
  clearsAction: boolean;
  /** Where this email puts the application on the stage ladder; null when the email says nothing
   * about it, which is the case for the heuristic parser and for most routine mail. */
  stageRank: number | null;
  stageLabel: string | null;
  stageTotal: number | null;
}

/** Third-party recruiting platforms. Mail from these is almost always transactional (a real
 * application event); the sending domain tells us nothing about which company. */
const ATS_MAIL_DOMAINS = [
  "greenhouse-mail.io", "greenhouse.io", "myworkday.com", "myworkdayjobs.com",
  "myworkdaysite.com", "ashbyhq.com", "lever.co", "hire.lever.co", "icims.com",
  "talent.icims.com", "smartrecruiters.com", "successfactors.com", "successfactors.eu",
  "jobvite.com", "applytojob.com", "bamboohr.com", "app.bamboohr.com", "taleo.net",
  "eightfold.ai", "pymetrics.com", "hackerrank.com", "codesignal.com", "hirevue.com",
  "modernhire.com", "recruitment.company2.com",
];

/** Marketing / newsletter phrases — a hard exclude even if the subject contains "application". */
const MARKETING_MARKERS = [
  "% off", "shop now", "buy one", "bogo", "limited time", "deal ends", "coupon",
  "promo code", "weekly digest", "unsubscribe from all", "black friday", "cyber monday",
  "free ai credits", "we saved your spot",
];

/** Subject/body phrases that confirm an application was *received*. */
const CONFIRMATION_MARKERS = [
  "thank you for applying", "thanks for applying", "thank you for your application",
  "thank you for your interest", "we received your application", "we have received your application",
  "we've received your application", "application has been received", "application received",
  "your application for", "your application to", "you have applied", "you've applied",
  "your recent job application", "thank you for submitting your application",
  "application confirmation", "we appreciate your interest", "successfully received your application",
  "received your resume", "thank you for applying at", "thank you for applying with",
  "thank you for exploring new career opportunities",
];

/** Strong rejection language. Deliberately narrow — a false "rejected" is worse than a stale
 * "applied". */
const REJECTION_MARKERS = [
  "decided to move forward with other candidates", "move forward with other applicants",
  "will not be moving forward", "not be moving forward with your application",
  "we will not be proceeding", "not be proceeding with your application",
  "decided not to move forward", "pursue other candidates", "regret to inform you",
  "unfortunately, we have decided", "unfortunately we will not", "not selected for this",
  "no longer under consideration", "chosen to move forward with other",
  "we have decided to pursue other",
  // "Unfortunately, we can't move forward with your application as you don't currently meet the
  // minimum qualifications" (<COMPANY_18> via Workday) — a plain rejection that the
  // "will not be moving forward" phrasings above all miss.
  "can't move forward with your application", "cannot move forward with your application",
  "can not move forward with your application", "unable to move forward with your application",
];

const ASSESSMENT_MARKERS = [
  "online assessment", "coding assessment", "hackerrank", "codesignal",
  "complete the following assessment", "invitation to complete", "pymetrics",
  "invitation to pymetrics", "complete our", "take-home",
];

const INTERVIEW_MARKERS = [
  "schedule your interview", "invite you to interview", "interview invitation",
  "would like to schedule a", "phone screen", "recruiter call", "set up a time to chat",
];

function emailDomain(from: string): string {
  const match = from.match(/@([^\s>]+)/);
  return match ? match[1].toLowerCase().replace(/^mail\./, "") : "";
}

function emailLocalPart(from: string): string {
  const match = from.match(/([^\s<@]+)@/);
  return match ? match[1].toLowerCase() : "";
}

function isAtsSender(from: string): boolean {
  const domain = emailDomain(from);
  return ATS_MAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

function containsAny(haystack: string, needles: string[]): boolean {
  const lower = haystack.toLowerCase();
  return needles.some((n) => lower.includes(n));
}

function titleizeToken(token: string): string {
  return token
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

const GENERIC_SENDER_LOCALPARTS = new Set([
  "noreply", "no-reply", "donotreply", "do-not-reply", "notification", "notifications",
  "careers", "recruiting", "recruitment", "talent", "talentacquisition", "jobs", "hr",
  "people", "mail", "info", "hello", "team", "us", "na", "autoreply", "no-reply+autoreply",
]);

const COMPANY_DOMAIN_STOPWORDS = new Set([
  "com", "org", "net", "io", "co", "inc", "careers", "jobs", "email", "mail", "people",
  "myworkday", "hr", "recruiting", "talent", "talentacquisition", "app", "us",
]);

/** Raw `<slug>@myworkday.com` sender slug, if that's what this is. */
function workdaySlug(from: string): string | null {
  if (emailDomain(from) !== "myworkday.com") return null;
  const local = emailLocalPart(from);
  return local && !GENERIC_SENDER_LOCALPARTS.has(local) ? local : null;
}

/** Company derived from the sender when it's a company-hosted mailbox (tesla.com, honeywell.com,
 * grainger.com…). Returns null for third-party ATS domains and for company-hosted mail where the
 * greeting/body clearly names the company itself (handled by companyFromText). */
function companyFromSenderDomain(from: string): string | null {
  if (isAtsSender(from)) return null;
  const domain = emailDomain(from);
  if (!domain) return null;
  const labels = domain.split(".").filter((l) => !COMPANY_DOMAIN_STOPWORDS.has(l));
  const candidate = labels.length > 1 ? labels[labels.length - 1] : labels[0];
  if (!candidate || candidate.length < 2) return null;
  // "company20" / "company2" style — a text match will usually beat this, so it's only
  // a fallback.
  return titleizeToken(candidate);
}

/** Phrases that introduce the company name, tried in order. The unambiguous ones (a company
 * always follows) come first; the "applying to X" forms — where X is often the *role* — are the
 * last resort. The company is read as the Capitalized Word Phrase immediately after, from the
 * original (cased) text. */
const COMPANY_LEAD_INS = [
  /interest in joining /i,
  /interest in being part of /i,
  /new career opportunities with /i,
  /(?:career )?opportunities (?:with|at) /i,
  /(?:a |your )?career (?:with|at) /i,
  /position (?:here )?at /i,
  /a role with /i,
  /a position (?:with|at) /i,
  /thank(?:s| you) for applying (?:to|with|at) /i,
  /apply(?:ing)? (?:to|with|at) /i,
  /interest in /i,
  /joining /i,
];

const ROLE_WORD_RE =
  /\b(intern|internship|engineer|engineering|developer|analyst|scientist|manager|program|programme|position|role|co-?op|apprentice|apprenticeship|summer|winter|spring|fall)\b/i;

/** Read a company name out of the text after a lead-in phrase: a run of Capitalized tokens
 * (allowing lowercase connectors like "of"/"and" mid-name), stopped before role words, "team",
 * sentence punctuation, or a parenthetical. */
function readCompanyAfter(text: string, leadIn: RegExp): string | null {
  const match = text.match(leadIn);
  if (!match || match.index === undefined) return null;
  const rest = text.slice(match.index + match[0].length);

  // Capitalized-token phrase: first token starts uppercase; a token is letters/digits with
  // optional internal dots ("L.L.C", not a sentence period) or & / ' / -; connectors "of"/"and"/
  // "the" may appear lowercase between tokens.
  const TOKEN = "[A-Z][A-Za-z0-9&'-]*(?:\\.[A-Za-z0-9&'-]+)*";
  const phrase = rest.match(
    new RegExp(`^(${TOKEN}(?:\\s+(?:${TOKEN}|of|and|the))*)`)
  );
  if (!phrase) return null;

  let value = phrase[1]
    .replace(/\s+(?:and|the|our|your|for|to|of|on)$/i, "")
    .replace(/\s+team$/i, "")
    .replace(/[.,!]+$/, "")
    .trim();

  // Trim a trailing role word the phrase ran into ("<COMPANY_17> and the Software Engineering" → "<COMPANY_17>").
  const roleWordAt = value.search(ROLE_WORD_RE);
  if (roleWordAt > 0) value = value.slice(0, roleWordAt).replace(/\s+(?:and|the)$/i, "").trim();

  if (
    value.length < 2 ||
    /^(the|our|your|a|an|this|us|new|new career)$/i.test(value) ||
    ROLE_WORD_RE.test(value)
  ) {
    return null;
  }
  return value;
}

/** Company names embedded in the subject/body. */
function companyFromText(subject: string, body: string): string | null {
  const text = `${subject}. ${body}`;
  for (const leadIn of COMPANY_LEAD_INS) {
    const value = readCompanyAfter(text, leadIn);
    if (value) return value;
  }
  return null;
}

function cleanRole(raw: string): string {
  return raw
    .split("\n")[0]
    .replace(/[)\s]*\(?\b(?:job\s*(?:number|id|req)?|requisition|jr|req)\b\s*[#:]?\s*[\w-]+\)?/gi, "")
    // Leading requisition id, e.g. "R-2026-71386 Spring 2027 Software Engineering Internships"
    // (Southwest via Workday). Must run before the trailing-number rules below, which would
    // otherwise match inside "R-2026-…" and swallow the entire title.
    .replace(/^[A-Za-z]{1,3}[-–—_]\d[\w-]*\s+/, "")
    .replace(/[-–—]\s*[A-Za-z]?R?\d[\w-]*\s*$/i, "") // trailing "-R00147803" / "- 39908"
    .replace(/\s*[-–—]\s*\d{3,}\b.*$/, "") // trailing "- 155557 - New York, NY"
    .replace(/\s+[–-]\s+[A-Z][A-Za-z. ]+,\s+[A-Z]{2}(?:,\s*[A-Z]{2,3})?\s*$/, "") // " – St. Louis, MO, US"
    .replace(/\s*[-–—]\s*(?:new york|jersey city|columbus|sunrise)[\w, ]*$/i, "")
    .replace(/^(?:our|the|a|your)\s+/i, "")
    // Leading "role of "/"position " the capture group swallowed, e.g. "…applying for the role of
    // Software Intern - Summer 2027" (<COMPANY_14>) and "…application for position 2027 Intern" (<COMPANY_10>).
    .replace(/^(?:role|position|opening)(?:\s+of)?\s+/i, "")
    .replace(/\s+(?:role|position|opening)$/i, "")
    .replace(/[!.,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when every word of `company` (ignoring one-letter fragments) also appears in `candidate`,
 * i.e. the candidate is the company name written out more fully. */
function companyTokensAllPresent(company: string, candidate: string): boolean {
  const words = (value: string) =>
    value.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
  const companyWords = words(company);
  if (companyWords.length === 0) return false;
  const candidateWords = new Set(words(candidate));
  return companyWords.every((word) => candidateWords.has(word));
}

/** Role/title from the subject or body. `company` is used to reject a match that just re-captured
 * the company name (common when the subject is "Thanks for applying to <Company>!"). */
function roleFromText(subject: string, body: string, company: string): string | null {
  const companyNorm = company.toLowerCase().replace(/[^a-z0-9]/g, "");

  const subjectPatterns: RegExp[] = [
    /applied to a position at .+? [-–] (.+)$/i,
    /your recent job application for (.+)$/i,
    /received your (.+?) application$/i,
    /interest in the (.+?) (?:role|position)/i,
    /applying to(?: the)? (.+?)(?: (?:role|position|internship|program))?!?$/i,
    /application for(?: the)? (.+?)(?: (?:role|position))?!?$/i,
  ];
  const bodyPatterns: RegExp[] = [
    /application for the (?:role|position)(?: of)?:?\s*(.+?)(?:[.\n!?]|\s+[–-]\s)/i,
    /received your application for (?:the position of |the role of )?(.+?)(?:[.\n!?]|\s+[–-]\s|\s+and\b)/i,
    /(?:apply to|applying to) [A-Z][\w&. -]+? and the (.+?)(?:\s+role\b|[.\n!?])/i,
    /(?:apply|applying) (?:to|for)(?: the)? (.+?)(?:\s+position\b|\s+role\b|\s+and for your interest\b|[.\n!?])/i,
    /(?:your )?application for (.+?)(?:\s+and are currently\b|\s+and for your interest\b|[.\n!?])/i,
    /interest in the (.+?)\s+position/i,
    /the (.+?)\s+position\s+(?:here\s+)?at\s+[A-Z]/i,
    /application to (.+?)(?:[.\n!?]|\s+and\b)/i,
    /position(?: of)?:\s*(.+?)[.\n!?]/i,
    /\brole:\s*(.+?)[.\n!?]/i,
  ];

  const candidates: string[] = [];
  for (const p of subjectPatterns) {
    const m = subject.match(p);
    if (m) candidates.push(m[1]);
  }
  for (const p of bodyPatterns) {
    const m = body.match(p);
    if (m) candidates.push(m[1]);
  }

  for (const raw of candidates) {
    const cleaned = cleanRole(raw);
    if (cleaned.length < 3 || cleaned.length > 140 || !/[a-z]/i.test(cleaned)) continue;
    const cleanedNorm = cleaned.toLowerCase().replace(/[^a-z0-9]/g, "");
    // Reject a match that just re-captured the company name (subject "…applying to <Company>!").
    if (
      companyNorm.length > 3 &&
      (cleanedNorm === companyNorm ||
        cleanedNorm.startsWith(companyNorm) ||
        companyNorm.startsWith(cleanedNorm))
    ) {
      continue;
    }
    // Needs a role-ish word unless it's a longer descriptive phrase.
    if (!ROLE_WORD_RE.test(cleaned) && cleaned.split(" ").length <= 3) continue;
    // A role-word-free phrase that contains every word of the company name is the company spelled
    // out, not a title — the prefix test above misses it when the two spellings diverge mid-string
    // ("<COMPANY_11>" vs "<COMPANY_11>").
    if (!ROLE_WORD_RE.test(cleaned) && companyTokensAllPresent(company, cleaned)) continue;
    return cleaned;
  }
  return null;
}

function jobUrlFromText(body: string): string | null {
  const urlRe = /https?:\/\/[^\s"'<>)\]]+/g;
  const urls = body.match(urlRe) ?? [];
  const atsHostFragments = [
    "greenhouse.io", "myworkdayjobs.com", "ashbyhq.com", "lever.co", "icims.com",
    "smartrecruiters.com", "successfactors", "eightfold.ai", "jobvite.com",
    "applytojob.com", "workday", "taleo", "bamboohr.com",
  ];
  for (const url of urls) {
    const lower = url.toLowerCase();
    if (
      atsHostFragments.some((h) => lower.includes(h)) &&
      /\bjob|position|career|posting|apply|requisition/.test(lower) &&
      !/search-results|\/blog|hiring-process/.test(lower)
    ) {
      return url.replace(/[.,);]+$/, "");
    }
  }
  return null;
}

function detectStatus(subject: string, body: string): ApplicationStatus {
  const text = `${subject}\n${body}`;
  if (containsAny(text, REJECTION_MARKERS)) return "rejected";
  if (containsAny(text, INTERVIEW_MARKERS)) return "interview";
  if (containsAny(text, ASSESSMENT_MARKERS)) return "oa";
  return "applied";
}

/**
 * Best-effort parse of one email into an application event, or `null` if it isn't one.
 *
 * Conservative: returns `null` unless the email both reads transactional (known ATS/company
 * sender, or an explicit confirmation phrase) and yields a company. A company that's only a bare
 * ATS slug, or a missing role, drops `confidence` to `"low"` so the reconcile step queues the row
 * for a one-click confirm instead of writing it straight through.
 */
export function parseConfirmationEmail(email: RawEmail): ParsedApplicationEmail | null {
  const { subject, bodyText, from } = email;
  const combined = `${subject}\n${bodyText}`;

  if (containsAny(combined, MARKETING_MARKERS)) return null;

  const atsSender = isAtsSender(from);
  const hasConfirmationPhrase = containsAny(combined, CONFIRMATION_MARKERS);
  if (!atsSender && !hasConfirmationPhrase) return null;

  const status = detectStatus(subject, bodyText);
  const slug = workdaySlug(from);

  const fromText = companyFromText(subject, bodyText);
  const fromDomain = companyFromSenderDomain(from);
  const company = fromText ?? fromDomain ?? (slug ? titleizeToken(slug) : null);
  if (!company) return null;

  const roleTitle = roleFromText(subject, bodyText, company);
  const jobUrl = jobUrlFromText(bodyText);
  const appliedOn = (email.date || new Date().toISOString()).slice(0, 10);

  const companyFromEmailText = Boolean(fromText);
  const confidence: "high" | "low" =
    (atsSender || hasConfirmationPhrase) &&
    hasConfirmationPhrase &&
    companyFromEmailText &&
    roleTitle !== null &&
    status === "applied"
      ? "high"
      : "low";

  return {
    emailId: email.id,
    company,
    companySlug: slug,
    roleTitle: roleTitle ?? "Role unspecified in confirmation email",
    jobUrl,
    status,
    appliedOn,
    confidence,
    subject,
    actionNeeded: null,
    actionDueAt: null,
    clearsAction: false,
    // The keyword parser deliberately reads no stage. Inferring "you cleared a round" from set
    // phrases is exactly the kind of guess that mis-files real mail, and a wrong advancement is
    // worse than none: it would claim progress that never happened.
    stageRank: null,
    stageLabel: null,
    stageTotal: null,
  };
}

/** Gmail search query that scopes a fetch to plausible application mail. Callers pass this to the
 * Gmail search tool, then hand the returned messages to `parseConfirmationEmail`. */
export function gmailConfirmationQuery(sinceIso: string): string {
  const sinceDate = sinceIso.slice(0, 10).replace(/-/g, "/");
  return [
    `after:${sinceDate}`,
    "-in:draft -in:sent -category:promotions",
    '(subject:("thank you for applying" OR "thank you for your application" OR "application received"',
    'OR "we received your application" OR "your application" OR "you\'ve applied" OR "job application"',
    'OR "thanks for applying" OR "application confirmation")',
    'OR "we have received your application" OR "thank you for submitting your application")',
  ].join(" ");
}
