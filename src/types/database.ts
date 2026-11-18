export type ApplicationStatus = "applied" | "oa" | "interview" | "offer" | "rejected";

/** Reputation/interview-loop tier for a company. Canonical definition and the lookup live in
 * `src/lib/company-tier.ts`; mirrored here so the slim `PostingRowData` doesn't have to import
 * that (server-only) module. */
export type InterviewFit = "ready_now" | "target" | "reach" | "unrated";

/** Re-exported through the row shape below; defined in `src/lib/top-picks.ts` alongside the
 * parsing that produces it. */
import type { TopPickMark } from "@/lib/top-picks";
export type { TopPickMark };

/** Where an application row came from. 'feed' = the "Mark applied" button on a posting,
 * 'manual' = the add-application form, 'email' = auto-detected from a confirmation email. */
export type ApplicationSource = "feed" | "manual" | "email";

/** 'pending' = a low-confidence email detection awaiting a one-click confirm (still hides its
 * posting; dismissing deletes the row). 'confirmed' = trusted. */
export type ApplicationReviewState = "pending" | "confirmed";

export interface Posting {
  id: string;
  source: string;
  company: string;
  external_id: string;
  title: string;
  location: string | null;
  department: string | null;
  url: string;
  posted_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  is_active: boolean;
  pay_range_text: string | null;
  raw: unknown;
  created_at: string;
  description_text: string | null;
  /** The eligibility verdict for the *default* profile (US undergraduate, no active clearance,
   * seeking an internship). Kept as a derived cache for the 0005 partial index and the backfill
   * script; the display layer reads the three signals below against each candidate's own profile
   * instead. See migration 0008. */
  is_eligible: boolean;
  /** What the description said about who may apply. Null = not determined, which is treated as
   * no restriction — never as a disqualification. */
  requires_clearance: boolean | null;
  /** The candidate must already hold the clearance, rather than be sponsored for one (migration
   * 0022). Implies `requires_clearance`. */
  requires_active_clearance: boolean | null;
  graduate_only: boolean | null;
  new_grad_only: boolean | null;
  eligibility_checked_at: string | null;
  /** Which `role-families.json` families this posting matched, cached by the sync at the moment it
   * wrote `description_text` (migration 0016). Null = not yet computed, which readers answer with a
   * title-only match; `[]` = the taxonomy ran and claimed nothing. Stale after any edit to
   * `role-families.json` until `scripts/backfill-role-families.ts` runs. */
  role_family_ids: string[] | null;
  /** Set when the user hides a posting they've decided not to apply to; null = visible. */
  hidden_at: string | null;
}

/** The columns the display path actually reads off a posting.
 *
 * `loadVisiblePostings` used to `select("*")`, which pulled two columns nothing downstream of it
 * touches: `raw`, the entire original ATS payload, and five ingestion-only fields. Measured against
 * the live database, one page load moved **66 MB** across ten pages that way, of which `raw` alone
 * was 13 MB — and the walk is on the critical path of every render. Narrowing the select is what
 * took that read to 7 MB.
 *
 * `description_text` survived that pass, because the role-family match genuinely fell back to it
 * for a title that said nothing either way. It has now gone too, and it was the expensive one:
 * measured as the real HTTP response at the default 7-day window, a page load moved 6.5 MB
 * gzipped and 6.3 MB of that was the descriptions — 97% of the read, and the reason the deployment
 * blew through its Supabase egress allowance. Migration 0016 moves that match to sync time and caches the answer in
 * `role_family_ids`, so the display path reads a handful of ids instead of the prose.
 *
 * Kept as a `Pick` rather than a hand-written interface so it cannot drift from `Posting`: adding a
 * column to the table and reading it on this path is then a compile error until it is listed here
 * AND added to the select in `visible-postings.ts`. */
export type VisiblePosting = Pick<
  Posting,
  | "id"
  | "source"
  | "company"
  | "title"
  | "location"
  | "url"
  | "posted_at"
  | "first_seen_at"
  | "pay_range_text"
  | "role_family_ids"
  | "requires_clearance"
  | "requires_active_clearance"
  | "graduate_only"
  | "new_grad_only"
>;

/** Slim, fully-serializable projection of a `Posting` handed to the client-side Postings
 * explorer. Deliberately omits `raw` (arbitrary API JSON) and `description_text` (long) to keep
 * the RSC payload small, and precomputes the interview-fit tier server-side so
 * `src/lib/company-tier.ts` (kilobytes of company-name arrays) never reaches the client bundle. */
export interface PostingRowData {
  id: string;
  company: string;
  title: string;
  url: string;
  location: string | null;
  payRangeText: string | null;
  /** `Date.parse(posted_at ?? first_seen_at)` — epoch ms, for client-side bucketing. */
  postedTs: number;
  /** `posted_at` was null, so `postedTs` is really `first_seen_at` (when we first saw it). */
  approximate: boolean;
  interviewFit: InterviewFit;
  /** Which of the viewer's role families this posting matched, and therefore which discipline's
   * loop `interviewFit` rates. Carried so the research popover asks about the same one the badge
   * answered — the record is keyed by company AND role family, so a Caterpillar software posting
   * and a Caterpillar mechanical posting resolve to different loops for the same person. Null when
   * nothing matched, which only happens for a row the filters let through on the company allowlist
   * alone. */
  roleFamily: string | null;
  /** The user hid this posting. Hidden rows are still sent to the client so the explorer can
   * count them and reveal them on demand without a refetch. */
  hidden: boolean;
  /** Set when a `top-picks` run judged this one of the postings worth applying to next — the
   * whole judgement (rank, reason, evidence, gap, urgency), resolved server-side so
   * `load-top-picks.ts` stays out of the client bundle, exactly as `interviewFit` keeps
   * `company-tier.ts` out of it. Null for the ~475 rows that aren't picks, which is why it
   * carries the prose outright rather than an id the badge's popover would have to fetch. */
  topPick: TopPickMark | null;
}

export interface Application {
  id: string;
  posting_id: string | null;
  company: string;
  role_title: string;
  job_url: string | null;
  status: ApplicationStatus;
  date_applied: string;
  deadline: string | null;
  notes: string | null;
  last_status_change_at: string;
  created_at: string;
  updated_at: string;
  source: ApplicationSource;
  review_state: ApplicationReviewState;
  /** Gmail message id for email-detected rows; dedupe key for the reconcile pipeline. */
  source_ref: string | null;
  /** What the *user* still owes this application, in one sentence; null when nothing is owed.
   * Independent of `status`, which says how far along the application is rather than who is
   * waiting on whom. See migration 0006 and `src/lib/application-actions.ts`. */
  action_needed: string | null;
  /** `yyyy-mm-dd` deadline for `action_needed`, when the email stated one. Null = open-ended,
   * which is never treated as overdue. */
  action_due_at: string | null;
  action_raised_at: string | null;
  /** Gmail message id of the email that raised the action, mirroring `source_ref`. */
  action_source_ref: string | null;
  /** How far through the company's interview process this application actually got, as an
   * ordinal on the generic ladder in `src/lib/application-stage.ts`. Null = nothing recorded
   * beyond the submission itself. A **high-water mark**: a rejection never lowers it, because
   * losing at the final round and losing at the resume screen are different outcomes and this is
   * the only column that tells them apart. See migration 0007. */
  stage_rank: number | null;
  /** The company's own name for that stage ("Rembrandt Profile submitted"), which the generic
   * rung name cannot carry. */
  stage_label: string | null;
  /** Rounds in the whole loop when known, usually from company-tiers.json. Null = unknown, which
   * renders as "First round" rather than a fabricated "Round 1 of 4". */
  stage_total: number | null;
  stage_reached_at: string | null;
  /** Gmail message id evidencing the stage, mirroring `source_ref` and `action_source_ref`. */
  stage_source_ref: string | null;
}

/** An `Application` plus its company's interview tier, resolved on the server so the client
 * bundle never pulls in `src/lib/company-tier.ts` — same reason `PostingRowData` precomputes it. */
export interface ApplicationRowData extends Application {
  interviewFit: InterviewFit;
}

export interface ApplicationStatusEvent {
  id: string;
  application_id: string;
  status: ApplicationStatus;
  changed_at: string;
}

export interface AppMeta {
  key: string;
  value: unknown;
  updated_at: string;
}
