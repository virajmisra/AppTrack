import type { ActionUrgency, OwedFigure, OwedTone } from "@/lib/application-actions";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * The left-hand ledger figure ("27d / asked", "Tue / due") shared by the Applications page's
 * "You owe" strip and any owner page that lists the same debts, so the two can never style the
 * same debt differently.
 *
 * No `"use client"` and no hooks: it renders inside the client `ActionNeeded` island and inside
 * a server-rendered page alike.
 */

/** Colour of the ledger figure. Orange only ever means "you owe this and it is late or ageing";
 * the loudest tone also draws a rule down the row's left edge (`OWED_ROW_RULE`). */
export const FIGURE_TONE: Record<OwedTone, string> = {
  late: "text-owed",
  ageing: "text-owed/60",
  soon: "text-owed/75",
  quiet: "text-muted-foreground",
};

/** The ledger row: a fixed figure column, the task, and a trailing slot. The 2px left edge sits on
 * the card's own edge; the padding gives the 2px back. */
export function owedRowClass(tone: OwedTone): string {
  return cn(
    "-mx-4 grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-start gap-x-4 border-l-2 border-l-transparent py-3 pr-4 pl-[calc(1rem-2px)]",
    tone === "late" && "border-l-owed"
  );
}

/** The same urgency in words, for screen readers and the hover title — the figure alone ("27d")
 * doesn't say what it counts. */
export function urgencyText(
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

export function OwedFigureCell({ owed, description }: { owed: OwedFigure; description: string }) {
  return (
    <div className={cn("flex flex-col leading-none", FIGURE_TONE[owed.tone])} title={description}>
      <span aria-hidden className="text-[1.375rem] font-semibold tabular-nums">
        {owed.figure}
      </span>
      {owed.caption ? (
        <span aria-hidden className="mt-1 text-xs">
          {owed.caption}
        </span>
      ) : null}
      <span className="sr-only">{description}</span>
    </div>
  );
}
