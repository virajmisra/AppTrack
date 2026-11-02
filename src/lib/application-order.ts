/**
 * The order the Applications page lists rows in — the pure half, shared with the Research page so
 * "the order my applications are in" means the same thing on both.
 *
 * Free of `server-only` and of any client import so `node --test` can reach it (invariant 12).
 */
import { compareStageProgress, isStageRank, type ApplicationStageFields } from "./application-stage.ts";
import { normalizeCompanyName } from "./company-name.ts";
import type { ApplicationStatus } from "@/types/database";

export type OrderFields = Pick<ApplicationStageFields, "stage_rank" | "stage_reached_at"> & {
  status: ApplicationStatus;
  last_status_change_at: string;
  date_applied: string | null;
};

// Only two things about `status` still matter to the ordering: whether the row is dead, and how it
// breaks a tie. How far an application actually got is `stage_rank`, and that leads.
const STATUS_RANK: Record<ApplicationStatus, number> = {
  offer: 0,
  interview: 1,
  oa: 2,
  applied: 3,
  rejected: 4,
};

/**
 * Ordered by how far each application actually got, furthest first.
 *
 * `status` alone cannot do this. It sorted Epic — a row that had cleared a resume screen, been
 * sent a Rembrandt Profile and submitted it — into the same undifferentiated block as the ~146
 * other rows still reading 'applied', so the one application genuinely worth looking at was
 * several screens down. `stage_rank` is the column that separates them, so it leads.
 *
 * Rejected still sinks to the bottom ahead of everything else, including rows that reached a late
 * round: this ordering is about what deserves attention now, not a record of how far past
 * applications got. Status survives only as a tie-break between rows on the same rung.
 */
export function compareByPipeline(a: OrderFields, b: OrderFields): number {
  const deadDiff = Number(a.status === "rejected") - Number(b.status === "rejected");
  if (deadDiff !== 0) return deadDiff;

  // Reuses the fixture-tested comparator rather than restating "furthest first" here; rows with
  // no stage recorded all compare equal and fall through to the tie-breaks below.
  const stageDiff = compareStageProgress(a, b);
  if (stageDiff !== 0) return stageDiff;

  const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (rankDiff !== 0) return rankDiff;
  return new Date(b.last_status_change_at).getTime() - new Date(a.last_status_change_at).getTime();
}

export type ApplicationSection = "motion" | "waiting" | "closed";

/** Display-only grouping; nothing about the stored rows changes (stage_rank stays a high-water
 * mark — invariant 5). "In motion" is anything past the resume screen or in a live status. */
export function sectionOf(app: Pick<OrderFields, "status" | "stage_rank">): ApplicationSection {
  if (app.status === "rejected") return "closed";
  const rank = isStageRank(app.stage_rank) ? app.stage_rank : 0;
  if (rank >= 1 || app.status === "oa" || app.status === "interview" || app.status === "offer") {
    return "motion";
  }
  return "waiting";
}

/** Splits already-ordered rows into the page's three sections, keeping their order. With
 * `newestWaitingFirst`, the Waiting rows are re-sorted newest application first: nothing has
 * happened on a waiting row, so the pipeline tie-break (last status change) says nothing, and
 * newest first is the order you'd look for one in. */
export function splitBySection<T extends Pick<OrderFields, "status" | "stage_rank" | "date_applied">>(
  ordered: T[],
  newestWaitingFirst: boolean
): Record<ApplicationSection, T[]> {
  const groups: Record<ApplicationSection, T[]> = { motion: [], waiting: [], closed: [] };
  for (const app of ordered) groups[sectionOf(app)].push(app);
  if (newestWaitingFirst) {
    groups.waiting.sort((a, b) => (b.date_applied ?? "").localeCompare(a.date_applied ?? ""));
  }
  return groups;
}

/** Normalized company keys in the order the Applications page shows them by default (In motion,
 * then Waiting to hear, then Closed), each company at its first appearance. */
export function applicationCompanyOrder(rows: (OrderFields & { company: string })[]): string[] {
  const { motion, waiting, closed } = splitBySection([...rows].sort(compareByPipeline), true);
  const seen = new Set<string>();
  const order: string[] = [];
  for (const app of [...motion, ...waiting, ...closed]) {
    const key = normalizeCompanyName(app.company);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    order.push(key);
  }
  return order;
}
