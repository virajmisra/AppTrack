/**
 * Whether an email about an application we already track may move its `status` — the pure half.
 *
 * Only a rejection does. Every other kind of progress (an assessment, a first round, a super day)
 * is recorded on the stage ladder instead, which can tell "invited to the OA" from "passed it";
 * `status` cannot. A rejection is different because it ends the application: leaving the row in
 * `applied` keeps it on the live side of the tracker and makes the pipeline look healthier than it
 * is. Five real turn-downs sat there that way before this existed.
 *
 * Only a high-confidence reading moves it. A follow-up email is matched to its row by company and
 * a fuzzy title overlap, so two requisitions at one employer can resolve to the same row, and a
 * status change on an existing row has no confirm step to catch a wrong match. A low-confidence
 * rejection still clears the action and records the stage; it just leaves `status` for the user.
 *
 * The stage is untouched by this: `stage_rank` is a high-water mark and a rejection keeps the
 * furthest rung reached (see `application-stage.ts`).
 *
 * Deliberately free of `server-only` so `node --test` can reach it.
 */
import type { ApplicationStatus } from "@/types/database";

export function deriveStatusUpdate(
  incoming: { status: ApplicationStatus; confidence: "high" | "low" },
  current: ApplicationStatus
): ApplicationStatus | null {
  if (incoming.status !== "rejected" || incoming.confidence !== "high") return null;
  if (current === "rejected") return null;
  return "rejected";
}
