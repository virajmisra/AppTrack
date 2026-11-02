"use client";

import { useMemo, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { clearApplicationAction } from "@/app/applications/actions";
import {
  describeActionUrgency,
  describeOwedFigure,
  sortByActionUrgency,
} from "@/lib/application-actions";
import { OwedFigureCell, owedRowClass, urgencyText } from "@/components/owed-figure";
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
    <li className={owedRowClass(owed.tone)}>
      <OwedFigureCell owed={owed} description={description} />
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
