import { NextResponse } from "next/server";
import { getApiViewer } from "@/lib/api-auth";
import { revalidatePath } from "next/cache";
import { reconcileConfirmationEmails, getReconcileWatermark } from "@/lib/reconcile";
import { gmailConfirmationQuery, parseEmailClassification } from "@/lib/application-emails";
import type { RawEmail } from "@/lib/application-emails";

/**
 * Application auto-detection.
 *
 * GET  -> `{ watermark, suggestedQuery, classificationContract }`. The caller (the hourly check)
 *         uses `watermark` as the "since" bound, `suggestedQuery` as the Gmail search string, and
 *         `classificationContract` as the shape to return its reading of each email in.
 * POST -> `{ emails: RawEmail[], since?: string }`. Each email may carry a `classification` — the
 *         calling session's own reading of it — which is used in preference to the keyword
 *         heuristics in application-emails.ts; emails without one fall back to those heuristics.
 *         Turns confirmations into `applications` rows (high-confidence auto-confirmed, the rest
 *         queued for review) and returns a `ReconcileSummary`.
 *
 * Both verbs authenticate. The normal caller is a Claude Code session reading its owner's Gmail,
 * which has no cookie jar, so a bearer token is accepted alongside a session — see
 * `src/lib/api-auth.ts`. The middleware lets this route past its cookie gate precisely so that
 * token can be read here.
 */

export async function GET(request: Request) {
  // The watermark is a bookmark into one person's mailbox, so it needs a viewer to belong to —
  // and is not something to hand an anonymous caller.
  const viewer = await getApiViewer(request);
  if (!viewer) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 });
  }

  const watermark = await getReconcileWatermark(viewer.userId);
  const since = watermark ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  return NextResponse.json({
    watermark,
    since,
    suggestedQuery: gmailConfirmationQuery(since),
    // Handed to the caller so the session and this endpoint can't drift on the shape. The app
    // has no Gmail access of its own, so whoever calls this has already read every email — they
    // should say what each one means rather than posting raw text for a regex to guess at.
    classificationContract: {
      note:
        "Attach `classification` to each email with your own reading of it. Emails without one " +
        "fall back to the keyword parser, which is strictly worse. Judge from the email's " +
        "meaning, not from set phrases.",
      fields: {
        isApplicationEmail:
          "boolean — false for job alerts, marketing, newsletters and recruiter cold-pitches, " +
          "which are then ignored.",
        company:
          "string|null — the company as a person would name it (\"<COMPANY_11>\"), never " +
          "an ATS slug and never the role title.",
        roleTitle:
          "string|null — the role applied to, with requisition ids and locations stripped. Null " +
          "when the email genuinely never names one; do not invent it.",
        jobUrl: "string|null — a direct link to the posting or application, when present.",
        status:
          "\"applied\" | \"oa\" | \"interview\" | \"offer\" | \"rejected\" — where the " +
          "application stands as of this email. A turn-down is \"rejected\" however politely " +
          "it is worded.",
        confidence:
          "\"high\" | \"low\" — \"high\" only when company and role are both unambiguous " +
          "and the email plainly states what happened. \"low\" queues it for a one-click confirm.",
        actionNeeded:
          "string|null — what this email asks the USER to do, in one imperative sentence " +
          "(\"Complete the pymetrics games\"). Null for the great majority of mail, which asks " +
          "nothing. This is independent of `status`: an assessment invitation and its " +
          "completion receipt are both \"oa\", and only this field tells them apart. Word the " +
          "same task the same way across an invitation and its reminders so a re-send is " +
          "recognised rather than overwriting the deadline the first one stated.",
        actionDueAt:
          "string|null — yyyy-mm-dd, when the email states or implies a deadline. Resolve " +
          "relative wording against the email's own date (\"within 3 days of submitting your " +
          "application\"). Null for a genuinely open-ended ask — never guess one, because a " +
          "date that passes renders the row red and cries wolf.",
        stageRank:
          "number|null — 0-6, how far this application has actually got, on a ladder that makes " +
          "companies with differently-named rounds comparable. 0 submitted (received, nobody has " +
          "looked); 1 resume screen cleared (they reviewed it and named a next step); 2 " +
          "assessment (an OA, personality profile or take-home issued, or submitted and under " +
          "review); 3 first round (first live human round — recruiter or first technical); 4 " +
          "later round (second technical, team fit, hiring manager); 5 final round (onsite, " +
          "super day, final panel); 6 offer. This is SEPARATE from `status` and from " +
          "`actionNeeded`: <COMPANY_9>'s \"complete the <ASSESSMENT_NAME> Profile\" advanced the stage AND " +
          "raised an action, its \"<ASSESSMENT_NAME> Received\" cleared the action AND advanced the " +
          "stage, and its \"we need more time\" nudge did neither. Null when the email genuinely " +
          "says nothing about progress — never guess an advancement, and note that a rejection " +
          "should carry the stage it died at, not 0.",
        stageLabel:
          "string|null — the company's own name for that stage, in a few words (\"<ASSESSMENT_NAME> " +
          "Profile submitted\", \"CodeSignal OA issued\", \"Super Day\"). The rank alone loses " +
          "what actually happened.",
        stageTotal:
          "number|null — how many rounds the whole loop has, if the email or the known process " +
          "says. Null when unknown; do not estimate, because a wrong denominator renders as a " +
          "confident \"Round 2 of 3\" that is simply false.",
        clearsAction:
          "boolean — true when this email discharges whatever was outstanding: a completion " +
          "receipt, a \"we received your form\", or anything making the earlier ask moot. A " +
          "rejection clears the action on its own, so it need not be set there.",
      },
      stageNote:
        "The stage is a high-water mark and never moves backwards, so an out-of-order nudge " +
        "cannot undo real progress — report what the email says and let the endpoint fold it in. " +
        "Do post follow-up mail about applications already tracked: an advancement almost always " +
        "arrives on a row that already exists.",
      actionNote:
        "An email about an application already in the tracker is no longer discarded — it is " +
        "how an outstanding action gets raised and cleared. Post the whole window, including " +
        "follow-ups to applications you know are already recorded.",
    },
  });
}

function toRawEmail(value: unknown): RawEmail | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== "string" ||
    typeof v.from !== "string" ||
    typeof v.subject !== "string" ||
    typeof v.bodyText !== "string" ||
    typeof v.date !== "string"
  ) {
    return null;
  }
  // A malformed classification is dropped rather than rejecting the email — it then falls back
  // to the heuristic parser, which is the pre-existing behaviour.
  const classification = parseEmailClassification(v.classification) ?? undefined;
  return {
    id: v.id,
    from: v.from,
    subject: v.subject,
    bodyText: v.bodyText,
    date: v.date,
    classification,
  };
}

export async function POST(request: Request) {
  // Unauthenticated, this endpoint would let anyone write arbitrary application rows into
  // somebody's tracker.
  const viewer = await getApiViewer(request);
  if (!viewer) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const body = (payload ?? {}) as { emails?: unknown; since?: unknown };
  if (!Array.isArray(body.emails)) {
    return NextResponse.json(
      { error: "Expected { emails: RawEmail[] } where RawEmail = { id, from, subject, bodyText, date }" },
      { status: 400 }
    );
  }

  const emails = body.emails.map(toRawEmail).filter((e): e is RawEmail => e !== null);
  const rejected = body.emails.length - emails.length;
  const classified = emails.filter((e) => e.classification).length;
  const sinceHint = typeof body.since === "string" ? body.since : undefined;

  try {
    const summary = await reconcileConfirmationEmails(emails, sinceHint, viewer.userId);
    if (
      summary.insertedConfirmed > 0 ||
      summary.insertedPending > 0 ||
      summary.actionsSet > 0 ||
      summary.actionsCleared > 0 ||
      summary.stagesAdvanced > 0 ||
      summary.rejectionsRecorded > 0
    ) {
      revalidatePath("/");
      revalidatePath("/applications");
    }
    return NextResponse.json({
      ...summary,
      malformedEmailsIgnored: rejected,
      // How many rows came from the caller's own reading vs. the fallback keyword parser.
      classifiedByCaller: classified,
      parsedByHeuristics: emails.length - classified,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Reconcile failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
