"use client";

import { useMemo, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { clearApplicationAction } from "@/app/applications/actions";
import {
  describeActionUrgency,
  describeOwedFigure,
  sortByActionUrgency,
  type ActionUrgency,
  type OwedTone,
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

/** Colour of the ledger figure. Orange only ever means "you owe this and it is late or ageing";
 * the loudest tone also draws a rule down the row's left edge. */
const FIGURE_TONE: Record<OwedTone, string> = {
  late: "text-owed",
  ageing: "text-owed/60",
  soon: "text-owed/75",
  quiet: "text-muted-foreground",
};

/** The same urgency in words, for screen readers and the hover title — the figure alone ("27d")
 * doesn't say what it counts. */
function urgencyText(
  urgency: ActionUrgency,
  daysUntilDue: number | null,
  daysSinceRaised: number | null,
  dueAt: string | null
): string {
  if (urgency === "overdue" && daysUntilDue !== null) {
    const days = Math.abs(daysUntilDue);
    return days === 1 ? "1 day overdue" : `${days} days overdue`;
  }
  if (urgency === "due_soon" && daysUntilDue !== null) {
    return daysUntilDue === 0
      ? "Due today"
      : daysUntilDue === 1
        ? "Due tomorrow"
        : `Due in ${daysUntilDue} days`;
  }
  if (dueAt) return `Due ${formatDate(dueAt)}`;
  if (daysSinceRaised !== null && daysSinceRaised > 0) {
    return daysSinceRaised === 1 ? "Asked yesterday" : `Asked ${daysSinceRaised} days ago`;
  }
  return "Asked today";
}

/** One task, possibly owed on several applications (the same assessment invitation arrives once
 * per application at some companies). Shown once with a count; "Done" clears every copy.
 *
 * Laid out as a ledger line: a fixed left column of large tabular figures (days late, days since
 * asked, the day it's due) so the eye scans the numbers first, then the task, then the company. */
function ActionItem({ rows, nowSeed }: { rows: ActionRow[]; nowSeed: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const row = rows[0];

  const report = describeActionUrgency(row, nowSeed);
  const owed = describeOwedFigure(report, row.action_due_at);
  const description = urgencyText(
    report.urgency,
    report.daysUntilDue,
    report.daysSinceRaised,
    row.action_due_at
  );

  return (
    <li
      className={cn(
        // The 2px left edge sits on the card's own edge; the padding gives the 2px back.
        "-mx-4 grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-start gap-x-4 border-l-2 border-l-transparent py-3 pr-4 pl-[calc(1rem-2px)]",
        owed.tone === "late" && "border-l-owed"
      )}
    >
      <div className={cn("flex flex-col leading-none", FIGURE_TONE[owed.tone])} title={description}>
        <span aria-hidden className="text-[1.375rem] font-semibold tabular-nums">
          {owed.figure}
        </span>
        <span aria-hidden className="mt-1 text-xs">
          {owed.caption}
        </span>
        <span className="sr-only">{description}</span>
      </div>
      <div className="min-w-0">
        <p className="text-body leading-snug font-medium">
          {row.action_needed}
          {rows.length > 1 ? (
            <span className="ml-1.5 text-detail font-normal text-muted-foreground tabular-nums">
              ×{rows.length}
            </span>
          ) : null}
        </p>
        <p className="mt-0.5 truncate text-detail text-muted-foreground" title={row.role_title}>
          <span className="font-medium text-foreground/85">{row.company}</span>
          <span aria-hidden> · </span>
          {row.job_url ? (
            <a
              href={row.job_url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline-offset-4 hover:text-foreground hover:underline"
            >
              {row.role_title}
            </a>
          ) : (
            row.role_title
          )}
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground hover:text-foreground"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            for (const r of rows) await clearApplicationAction(r.id);
            router.refresh();
          })
        }
      >
        Done
      </Button>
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
  // Same company + same task → one row. Grouping after the sort keeps the most urgent copy first.
  const grouped = useMemo(() => {
    const byKey = new Map<string, ActionRow[]>();
    for (const r of sorted) {
      const key = `${r.company.trim().toLowerCase()}|${(r.action_needed ?? "").trim().toLowerCase()}`;
      const list = byKey.get(key);
      if (list) list.push(r);
      else byKey.set(key, [r]);
    }
    return [...byKey.values()];
  }, [sorted]);
  const overdueCount = useMemo(
    () => sorted.filter((r) => describeActionUrgency(r, nowSeed).urgency === "overdue").length,
    [sorted, nowSeed]
  );

  if (sorted.length === 0) return null;

  return (
    <section className="rounded-lg border bg-card px-4 pt-4 pb-1">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-section font-semibold">You owe</h2>
        <span className="text-detail tabular-nums text-muted-foreground">
          {overdueCount > 0 && <span className="text-owed">{overdueCount} late · </span>}
          {grouped.length} waiting on you
        </span>
      </div>
      <p className="mt-1 text-detail text-muted-foreground">
        Raised from your email and cleared when a completion arrives. &ldquo;Done&rdquo; clears one
        by hand without touching its status.
      </p>
      <ul className="mt-2 divide-y divide-border/60">
        {grouped.map((group) => (
          <ActionItem key={group[0].id} rows={group} nowSeed={nowSeed} />
        ))}
      </ul>
    </section>
  );
}
