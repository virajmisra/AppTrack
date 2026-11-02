import "server-only";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/paginate";
import { jobIdentityKey } from "@/lib/postings";
import { normalizeCompanyName, loadCanonicalCompanyNames } from "@/lib/target-companies";
import {
  findMatchingPosting,
  titleOverlapRatio,
  TITLE_MATCH_THRESHOLD,
} from "@/lib/application-match";
import {
  parseConfirmationEmail,
  classificationToParsed,
  type RawEmail,
  type ParsedApplicationEmail,
} from "@/lib/application-emails";
import { deriveActionUpdate, type ApplicationActionFields } from "@/lib/application-actions";
import { deriveStageUpdate, stageName, type ApplicationStageFields } from "@/lib/application-stage";
import { deriveStatusUpdate } from "@/lib/application-status";
import { laterTimestamp } from "@/lib/watermark";
import type { ApplicationStatus, Posting } from "@/types/database";

const RECONCILE_WATERMARK_KEY = "last_application_reconcile_at";

/** The watermark is per user, because it is a bookmark into one person's mailbox.
 *
 * A single shared key meant whoever reconciled first moved the "since" bound for everybody: the
 * next user's hourly check would ask Gmail for a window that had already been consumed and quietly
 * find nothing, so their confirmations were never recorded. Single-user mode keeps the original
 * bare key so the existing row carries over untouched. */
function watermarkKey(userId: string | null): string {
  return userId ? `${RECONCILE_WATERMARK_KEY}:${userId}` : RECONCILE_WATERMARK_KEY;
}

/** Resolve a company name read out of an email (which may be a spaceless ATS slug like
 * "company3", a domain-titleized "Company20", or a clean "<COMPANY_13>") to the
 * canonical spelling in target-companies.json. Falls back to the cleaned input when nothing
 * matches — the user's policy is to track every company, canonical or not. */
const despace = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Every canonical company name keyed by its spaceless lowercase form, keeping both the
 * generic-word-stripped normalization ("the hartford" → "hartford") and the raw form
 * ("company20") so an ATS slug matches either way. Longest keys first, for prefix matching. */
function buildDespacedIndex(canonical: Map<string, string>): [string, string][] {
  const index = new Map<string, string>();
  for (const [normalized, name] of canonical) {
    index.set(despace(normalized), name);
    index.set(despace(name), name);
  }
  return [...index.entries()].sort((a, b) => b[0].length - a[0].length);
}

function resolveCompanyName(
  parsed: { company: string; companySlug: string | null },
  canonical: Map<string, string>,
  despacedIndex: [string, string][]
): string {
  const candidates = [parsed.company, parsed.companySlug].filter(Boolean) as string[];
  for (const candidate of candidates) {
    const normalized = normalizeCompanyName(candidate);
    const exact = canonical.get(normalized);
    if (exact) return exact;

    const key = despace(candidate);
    if (key.length < 4) continue;
    for (const [indexKey, name] of despacedIndex) {
      // exact, or the emailed name is a prefix of the canonical one ("iberdrola" → "<COMPANY_23>
      // Group"), or vice-versa ("company20company" → "<COMPANY_20>"). Length floor avoids
      // "meta" matching "metabase".
      if (
        indexKey === key ||
        (indexKey.startsWith(key) && key.length >= 5) ||
        (key.startsWith(indexKey) && indexKey.length >= 5)
      ) {
        return name;
      }
    }
  }
  return parsed.company;
}

type ExistingApplication = {
  id: string;
  company: string;
  role_title: string;
  job_url: string | null;
  posting_id: string | null;
  source_ref: string | null;
  status: ApplicationStatus;
} & ApplicationActionFields & ApplicationStageFields;

/** `as const` matters: supabase-js infers the row type from the *literal* select string, so a
 * plain `string` collapses the result to an error type. */
const EXISTING_COLUMNS =
  "id, company, role_title, job_url, posting_id, source_ref, status, action_needed, action_due_at, action_raised_at, action_source_ref, stage_rank, stage_label, stage_total, stage_reached_at, stage_source_ref" as const;

type CandidatePosting = Pick<Posting, "id" | "company" | "title" | "url">;

export interface ReconcileRowResult {
  emailId: string;
  company: string;
  roleTitle: string;
  status: ApplicationStatus;
  outcome:
    | "inserted_confirmed"
    | "inserted_pending"
    | "skipped_duplicate_email"
    | "skipped_already_tracked"
    | "action_set"
    | "action_cleared"
    | "stage_advanced"
    | "marked_rejected"
    | "error";
  postingLinked: boolean;
  detail?: string;
}

export interface ReconcileSummary {
  received: number;
  parsed: number;
  insertedConfirmed: number;
  insertedPending: number;
  skippedDuplicateEmail: number;
  skippedAlreadyTracked: number;
  /** Emails that moved a tracked row further along its interview process. */
  stagesAdvanced: number;
  /** Emails that moved a tracked row to `rejected`. */
  rejectionsRecorded: number;
  /** Emails that raised a new "you still owe this" action on a row that already existed. */
  actionsSet: number;
  /** Emails that discharged one (a completion receipt, or a rejection closing the application). */
  actionsCleared: number;
  errors: number;
  watermark: string;
  rows: ReconcileRowResult[];
}

export async function getReconcileWatermark(userId: string | null = null): Promise<string | null> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("app_meta")
    .select("value")
    .eq("key", watermarkKey(userId))
    .maybeSingle();
  if (error || !data) return null;
  return (data.value as { at: string }).at ?? null;
}

async function setReconcileWatermark(at: string, userId: string | null): Promise<void> {
  const supabase = getSupabaseServerClient();
  await supabase
    .from("app_meta")
    .upsert({ key: watermarkKey(userId), value: { at }, updated_at: new Date().toISOString() });
}

/** The application row this parsed email already belongs to, or null — matched on the same
 * confirmation email, the same linked posting, an exact job URL, or same company +
 * strongly-overlapping role title.
 *
 * Returns the row rather than a boolean because a follow-up email about an application we already
 * track is not noise to be dropped: it is where "you still owe them an assessment" and "you've
 * now done it" both live. Skipping those outright is how a lapsed pymetrics invitation and a
 * half-finished <COMPANY_9> request both went unnoticed. */
function findTrackedApplication(
  parsed: ParsedApplicationEmail,
  linkedPostingId: string | null,
  existing: ExistingApplication[]
): ExistingApplication | null {
  const parsedCompany = normalizeCompanyName(parsed.company);
  const parsedUrl = parsed.jobUrl ? jobIdentityKey(parsed.jobUrl) : null;

  return existing.find((app) => {
    if (app.source_ref && app.source_ref === parsed.emailId) return true;
    if (linkedPostingId && app.posting_id === linkedPostingId) return true;
    if (parsedUrl && app.job_url && jobIdentityKey(app.job_url) === parsedUrl) return true;
    if (normalizeCompanyName(app.company) !== parsedCompany) return false;
    return titleOverlapRatio(parsed.roleTitle, app.role_title) >= TITLE_MATCH_THRESHOLD;
  }) ?? null;
}

/**
 * Apply one email's reading of what the user still owes to an application row that already
 * exists, mutating `tracked` in place so a later email in the same batch sees the new state
 * (an invitation and its completion receipt routinely arrive in one window — EY's landed two
 * hours apart).
 *
 * Returns the outcome to report, or null when the email changed nothing.
 */
async function applyActionUpdate(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  parsed: ParsedApplicationEmail,
  tracked: ExistingApplication
): Promise<"action_set" | "action_cleared" | null> {
  const update = deriveActionUpdate(
    {
      status: parsed.status,
      actionNeeded: parsed.actionNeeded,
      actionDueAt: parsed.actionDueAt,
      clearsAction: parsed.clearsAction,
    },
    tracked,
    { id: parsed.emailId, date: `${parsed.appliedOn}T12:00:00Z` }
  );
  if (!update) return null;

  const { error } = await supabase
    .from("applications")
    .update(update)
    .eq("id", tracked.id);
  // A failed action write must not fail the whole run: the row itself is correct, and the next
  // hourly check will re-read the same email and try again.
  if (error) return null;

  Object.assign(tracked, update);
  return update.action_needed ? "action_set" : "action_cleared";
}

/**
 * Apply one email's reading of *how far the application got* to a row that already exists,
 * mutating `tracked` in place so a later email in the same batch compares against the new stage.
 *
 * This is separate from `applyActionUpdate` because the two answer different questions and move
 * independently: <COMPANY_9>'s "complete the <ASSESSMENT_NAME> Profile" raised an action *and* advanced the
 * stage, while its "<ASSESSMENT_NAME> Received" cleared the action and advanced the stage again, and its
 * "we need more time" nudge did neither. Folding them together would have made one of those three
 * wrong.
 */
async function applyStageUpdate(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  parsed: ParsedApplicationEmail,
  tracked: ExistingApplication
): Promise<"stage_advanced" | null> {
  const previousRank = tracked.stage_rank;
  const update = deriveStageUpdate(
    { stageRank: parsed.stageRank, stageLabel: parsed.stageLabel, stageTotal: parsed.stageTotal },
    tracked,
    { id: parsed.emailId, date: `${parsed.appliedOn}T12:00:00Z` }
  );
  if (!update) return null;

  const { error } = await supabase.from("applications").update(update).eq("id", tracked.id);
  // As with the action write: a failed stage write must not fail the run. The row itself is
  // correct and the next hourly check re-reads the same email.
  if (error) return null;

  Object.assign(tracked, update);
  // A round-count refinement is a real write but not an advancement, and reporting it as one
  // would make the summary claim progress that did not happen.
  return update.stage_rank !== previousRank ? "stage_advanced" : null;
}

/**
 * Close a tracked row that a high-confidence rejection email is about, mutating `tracked` in place
 * so a second copy of the same turn-down in this batch is a no-op.
 *
 * Runs after `applyStageUpdate`, and writes only `status` and `last_status_change_at`: the stage
 * the application died at is a high-water mark that a rejection must not reset.
 */
async function applyStatusUpdate(
  supabase: ReturnType<typeof getSupabaseServerClient>,
  parsed: ParsedApplicationEmail,
  tracked: ExistingApplication,
  userId: string | null
): Promise<"marked_rejected" | null> {
  const status = deriveStatusUpdate(parsed, tracked.status);
  if (!status) return null;

  const changedAt = `${parsed.appliedOn}T12:00:00Z`;
  const { error } = await supabase
    .from("applications")
    .update({ status, last_status_change_at: changedAt })
    .eq("id", tracked.id);
  // As with the other writes on this path: a failure must not fail the run, and the next hourly
  // check re-reads the same email.
  if (error) return null;

  await supabase
    .from("application_status_events")
    .insert({ application_id: tracked.id, status, changed_at: changedAt, user_id: userId });

  tracked.status = status;
  return "marked_rejected";
}

/**
 * Turn a batch of inbound emails into `applications` rows.
 *
 * - Parses each email (`parseConfirmationEmail`); non-application mail is ignored.
 * - Resolves the company name against target-companies.json so it matches the rest of the app.
 * - Links to a specific posting when the URL or company+title makes it unambiguous.
 * - High-confidence parses become `review_state: "confirmed"` rows immediately; low-confidence
 *   ones become `review_state: "pending"` for a one-click confirm on the Applications page.
 * - Idempotent: an email whose id is already on a row (or that matches an existing application)
 *   never inserts a second row, so re-running over the same inbox window is safe.
 * - An email about an application we already track still updates that row's outstanding action
 *   (`action_needed` and friends) — raising one when the email asks for something, clearing it
 *   when a completion receipt or a rejection arrives — and moves it along the stage ladder. A
 *   high-confidence rejection also sets `status` to `rejected`; no other status change is taken
 *   from a follow-up, and company and role stay as first recorded.
 *
 * `sinceHint` (optional) seeds the watermark when no emails come back, so an empty run still
 * advances the "last checked" marker.
 */
export async function reconcileConfirmationEmails(
  emails: RawEmail[],
  sinceHint?: string,
  userId: string | null = null
): Promise<ReconcileSummary> {
  const supabase = getSupabaseServerClient();

  // Scoped to whoever's mailbox these emails came from. Without this, one user's confirmation
  // email could match another user's application row and update it — and the dedupe on
  // `source_ref`, now unique per user rather than globally, would compare against rows that are
  // none of this caller's business.
  // Both reads are paged: PostgREST caps an unranged response at 1,000 rows without saying so, and
  // there are 3,315 active postings — so the posting-linking lookup below was matching against the
  // first 1,000 of them and every email about a posting outside that slice was recorded unlinked.
  // Each query orders by its primary key so the page boundaries are stable. See paginate.ts.
  const [applicationsRes, postingsRes, canonicalNames] = await Promise.all([
    fetchAllRows<ExistingApplication>((from, to) => {
      const query = supabase
        .from("applications")
        .select(EXISTING_COLUMNS)
        .order("id", { ascending: true })
        .range(from, to);
      return userId ? query.eq("user_id", userId) : query;
    }),
    fetchAllRows<CandidatePosting>((from, to) =>
      supabase
        .from("postings")
        .select("id, company, title, url")
        .eq("is_active", true)
        .order("id", { ascending: true })
        .range(from, to)
    ),
    loadCanonicalCompanyNames(),
  ]);

  if (applicationsRes.error) throw new Error(applicationsRes.error.message);
  if (postingsRes.error) throw new Error(postingsRes.error.message);

  const existing = (applicationsRes.data ?? []) as ExistingApplication[];
  const postings = (postingsRes.data ?? []) as CandidatePosting[];

  const despacedCanonicalIndex = buildDespacedIndex(canonicalNames);

  const rows: ReconcileRowResult[] = [];
  let maxEmailDate = sinceHint ?? null;

  for (const email of emails) {
    if (email.date && (!maxEmailDate || email.date > maxEmailDate)) {
      maxEmailDate = email.date;
    }

    // Prefer the reading the calling session already did over the keyword heuristics. The
    // session has the whole email in front of it and judges phrasing the marker lists can't
    // enumerate ("we can't move forward with your application" is a rejection; a requisition id
    // is not a job title). `parseConfirmationEmail` stays as the fallback for a caller that
    // supplies no classification.
    const parsed = email.classification
      ? classificationToParsed(email, email.classification)
      : parseConfirmationEmail(email);
    if (!parsed) continue;

    // Resolve the emailed company name to the canonical spelling (handles ATS slugs like
    // "company3" → "<COMPANY_3>").
    parsed.company = resolveCompanyName(parsed, canonicalNames, despacedCanonicalIndex);

    const linkedPosting = findMatchingPosting(
      { company: parsed.company, roleTitle: parsed.roleTitle, jobUrl: parsed.jobUrl },
      postings
    );
    const linkedPostingId = linkedPosting?.id ?? null;

    const tracked = findTrackedApplication(parsed, linkedPostingId, existing);
    if (tracked) {
      // The email belongs to an application we already have. Historically this was the end of the
      // road, which silently discarded every assessment invitation and completion receipt that
      // arrived after the initial confirmation. Now it is the point where the row's outstanding
      // action is raised or discharged and where the row moves further along its interview
      // process; the row itself is still never duplicated.
      // All three run: one email routinely does several at once (<COMPANY_9>'s <ASSESSMENT_NAME> request
      // advanced the stage *and* raised the action; a rejection records the stage it died at,
      // clears the action and closes the row). A rejection is the most consequential of those,
      // then the action, so they win the single `outcome` slot in that order.
      const stageOutcome = await applyStageUpdate(supabase, parsed, tracked);
      const actionOutcome = await applyActionUpdate(supabase, parsed, tracked);
      const statusOutcome = await applyStatusUpdate(supabase, parsed, tracked, userId);
      const outcome = statusOutcome ?? actionOutcome ?? stageOutcome;
      rows.push({
        emailId: parsed.emailId,
        company: parsed.company,
        roleTitle: parsed.roleTitle,
        status: parsed.status,
        outcome:
          outcome ??
          (tracked.source_ref === parsed.emailId
            ? "skipped_duplicate_email"
            : "skipped_already_tracked"),
        postingLinked: Boolean(linkedPostingId),
      });
      continue;
    }

    const reviewState = parsed.confidence === "high" ? "confirmed" : "pending";

    const { data: inserted, error: insertError } = await supabase
      .from("applications")
      .insert({
        user_id: userId,
        posting_id: linkedPostingId,
        company: parsed.company,
        role_title: parsed.roleTitle,
        job_url: parsed.jobUrl ?? linkedPosting?.url ?? null,
        status: parsed.status,
        date_applied: parsed.appliedOn,
        last_status_change_at: `${parsed.appliedOn}T12:00:00Z`,
        source: "email",
        review_state: reviewState,
        source_ref: parsed.emailId,
        notes: `Auto-detected from a confirmation email ("${parsed.subject.slice(0, 120)}").`,
        // A first email can already carry an obligation (an assessment invitation for a role we
        // had never seen a confirmation for). `clearsAction` is meaningless on a new row.
        action_needed: parsed.actionNeeded,
        action_due_at: parsed.actionNeeded ? parsed.actionDueAt : null,
        action_raised_at: parsed.actionNeeded ? email.date : null,
        action_source_ref: parsed.actionNeeded ? parsed.emailId : null,
        // Likewise a first email can already be past submission — <COMPANY_7>'s "you have made it to
        // the next step" was the first mail about that application we had classified at all.
        // `stageRank: 0` is still recorded, because "submitted, and we know that's all" is a
        // different statement from "nobody has read the mail yet".
        stage_rank: parsed.stageRank,
        stage_label:
          parsed.stageRank === null ? null : parsed.stageLabel ?? stageName(parsed.stageRank),
        stage_total: parsed.stageRank === null ? null : parsed.stageTotal,
        stage_reached_at: parsed.stageRank === null ? null : `${parsed.appliedOn}T12:00:00Z`,
        stage_source_ref: parsed.stageRank === null ? null : parsed.emailId,
      })
      .select(EXISTING_COLUMNS)
      .single();

    if (insertError || !inserted) {
      rows.push({
        emailId: parsed.emailId,
        company: parsed.company,
        roleTitle: parsed.roleTitle,
        status: parsed.status,
        outcome: "error",
        postingLinked: Boolean(linkedPostingId),
        detail: insertError?.message ?? "insert returned no row",
      });
      continue;
    }

    // Keep the in-memory list current so a second email for the same role in this same batch
    // dedupes against the row we just wrote.
    existing.push(inserted as ExistingApplication);

    const events: {
      application_id: string;
      status: ApplicationStatus;
      changed_at: string;
      user_id: string | null;
    }[] = [
      {
        application_id: inserted.id,
        status: "applied",
        changed_at: `${parsed.appliedOn}T12:00:00Z`,
        user_id: userId,
      },
    ];
    if (parsed.status !== "applied") {
      events.push({
        application_id: inserted.id,
        status: parsed.status,
        changed_at: `${parsed.appliedOn}T18:00:00Z`,
        user_id: userId,
      });
    }
    await supabase.from("application_status_events").insert(events);

    rows.push({
      emailId: parsed.emailId,
      company: parsed.company,
      roleTitle: parsed.roleTitle,
      status: parsed.status,
      outcome: reviewState === "confirmed" ? "inserted_confirmed" : "inserted_pending",
      postingLinked: Boolean(linkedPostingId),
    });
  }

  // Forward-only: a catch-up batch of older mail must not walk the bookmark backwards.
  const watermark = laterTimestamp(
    await getReconcileWatermark(userId),
    maxEmailDate ?? new Date().toISOString()
  );
  await setReconcileWatermark(watermark, userId);

  return {
    received: emails.length,
    parsed: rows.length,
    insertedConfirmed: rows.filter((r) => r.outcome === "inserted_confirmed").length,
    insertedPending: rows.filter((r) => r.outcome === "inserted_pending").length,
    skippedDuplicateEmail: rows.filter((r) => r.outcome === "skipped_duplicate_email").length,
    skippedAlreadyTracked: rows.filter((r) => r.outcome === "skipped_already_tracked").length,
    stagesAdvanced: rows.filter((r) => r.outcome === "stage_advanced").length,
    rejectionsRecorded: rows.filter((r) => r.outcome === "marked_rejected").length,
    actionsSet: rows.filter((r) => r.outcome === "action_set").length,
    actionsCleared: rows.filter((r) => r.outcome === "action_cleared").length,
    errors: rows.filter((r) => r.outcome === "error").length,
    watermark,
    rows,
  };
}
