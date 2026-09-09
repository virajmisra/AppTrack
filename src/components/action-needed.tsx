"use client";

import { useMemo, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { clearApplicationAction } from "@/app/applications/actions";
import {
  describeActionUrgency,
  sortByActionUrgency,
  type ActionUrgency,
} from "@/lib/application-actions";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Application } from "@/types/database";

export type ActionRow = Pick<
  Application,
  | "id"
  | "company"
  | "role_title"
  | "job_url"
  | "status"
  | "action_needed"
  | "action_due_at"
  | "action_raised_at"
  | "action_source_ref"
>;

/** Overdue is the only state that gets a colour of its own. The whole strip is already a "you
 * owe these" list, so tinting every row would flatten the one distinction that matters. */
const URGENCY_STYLES: Record<ActionUrgency, string> = {
  overdue: "border-red-500/50 bg-red-500/5",
  due_soon: "border-border bg-background",
  open: "border-border bg-background",
};

function urgencyLabel(
  urgency: ActionUrgency,
  daysUntilDue: number | null,
  daysSinceRaised: number | null,
  dueAt: string | null
): { text: string; tone: string } {
  if (urgency === "overdue" && daysUntilDue !== null) {
    const days = Math.abs(daysUntilDue);
    return {
      text: days === 1 ? "1 day overdue" : `${days} days overdue`,
      tone: "border-red-500/50 text-red-600 dark:text-red-400",
    };
  }
  if (urgency === "due_soon" && daysUntilDue !== null) {
    const text =
      daysUntilDue === 0 ? "Due today" : daysUntilDue === 1 ? "Due tomorrow" : `Due in ${daysUntilDue} days`;
    return { text, tone: "border-amber-500/50 text-amber-700 dark:text-amber-400" };
  }
  if (dueAt) return { text: `Due ${formatDate(dueAt)}`, tone: "text-muted-foreground" };
  if (daysSinceRaised !== null && daysSinceRaised > 0) {
    return {
      text: daysSinceRaised === 1 ? "Asked yesterday" : `Asked ${daysSinceRaised} days ago`,
      tone: "text-muted-foreground",
    };
  }
  return { text: "Asked today", tone: "text-muted-foreground" };
}

function ActionItem({ row, nowSeed }: { row: ActionRow; nowSeed: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const { urgency, daysUntilDue, daysSinceRaised } = describeActionUrgency(row, nowSeed);
  const label = urgencyLabel(urgency, daysUntilDue, daysSinceRaised, row.action_due_at);

  return (
    <li
      className={cn(
        "flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between",
        URGENCY_STYLES[urgency]
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{row.company}</Badge>
          <Badge variant="outline" className={cn("font-normal", label.tone)}>
            {label.text}
          </Badge>
        </div>
        <p className="mt-1.5 text-sm font-medium">{row.action_needed}</p>
        <p className="truncate text-xs text-muted-foreground" title={row.role_title}>
          {row.job_url ? (
            <a
              href={row.job_url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:text-foreground/80"
            >
              {row.role_title}
            </a>
          ) : (
            row.role_title
          )}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              await clearApplicationAction(row.id);
              router.refresh();
            })
          }
        >
          Done
        </Button>
      </div>
    </li>
  );
}

/**
 * The things still waiting on *you*, above everything else on the Applications page.
 *
 * This exists because `status` cannot answer "is anyone waiting on me?" — a row in `oa` looks the
 * same whether the assessment invitation is unopened or the assessment was submitted weeks ago.
 * Two applications had already gone quiet inside that gap before this was built.
 *
 * `nowSeed` is the server's render date rather than `Date.now()`: urgency drives both the
 * ordering and the colour of every row, so computing it from the client clock would mismatch
 * hydration. Seeding it is the same trick the Postings tab uses for date bucketing — and unlike
 * the relative-time chips, a "…" placeholder isn't an option when the value decides the layout.
 *
 * It is a local `yyyy-mm-dd` from `localCalendarDate()`, not an ISO instant. Deadlines are
 * calendar days, and a UTC instant makes every action a day later than it is for the whole of
 * the user's evening.
 */
export function ActionNeeded({ rows, nowSeed }: { rows: ActionRow[]; nowSeed: string }) {
  const sorted = useMemo(() => sortByActionUrgency(rows, nowSeed), [rows, nowSeed]);
  const overdueCount = useMemo(
    () => sorted.filter((r) => describeActionUrgency(r, nowSeed).urgency === "overdue").length,
    [sorted, nowSeed]
  );

  if (sorted.length === 0) return null;

  return (
    <div
      className={cn(
        "rounded-lg border p-4",
        overdueCount > 0 ? "border-red-500/40 bg-red-500/5" : "border-border"
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold">Action needed</h2>
        <span className="text-xs text-muted-foreground">
          {overdueCount > 0 && `${overdueCount} overdue · `}
          {sorted.length} waiting on you
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Raised from your email and cleared when a completion arrives. &ldquo;Done&rdquo; clears one
        by hand without touching its status.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {sorted.map((row) => (
          <ActionItem key={row.id} row={row} nowSeed={nowSeed} />
        ))}
      </ul>
    </div>
  );
}
