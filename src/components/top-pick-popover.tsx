"use client";

import { useRef } from "react";
import { Popover } from "@base-ui/react/popover";
import { TopPickBadge } from "@/components/top-pick-badge";
import { cn } from "@/lib/utils";
import type { TopPickMark } from "@/lib/top-picks";

/**
 * The `★<rank>` badge, made explainable: clicking it opens the reasoning behind the pick —
 * the headline reason, the resume-item / requirement pairs behind it, the one real gap, what the
 * company's interview loop actually consists of, and why it can't wait.
 *
 * Same interaction as `CompanyResearchPopover` (click, not hover, so it works on touch and can be
 * read at leisure without the panel chasing the pointer; Base UI handles the focus trap, Escape
 * and outside-click) but **not** the same data path: this needs no fetch, because the whole
 * judgement already rides along on `PostingRowData.topPick`. See the note on `TopPickMark` for
 * why the two differ — five picks is a couple of kilobytes, 400 companies of research is ~46KB.
 *
 * A gap is shown as plainly as a match. The skill records one precisely so a pick can't quietly
 * overstate the fit, and hiding it in the panel that exists to justify the pick would undo that.
 */
export function TopPickPopover({
  pick,
  company,
  className,
}: {
  pick: TopPickMark;
  /** Only for the trigger's accessible name and the panel heading — the row already shows it. */
  company: string;
  className?: string;
}) {
  /** Focus target when the panel opens. Without it focus lands on the last focusable child, and
   * since the panel scrolls, a long write-up opens scrolled past the heading. */
  const headingRef = useRef<HTMLDivElement>(null);

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Why ${company} is top pick #${pick.rank}`}
        className={cn(
          "cursor-pointer rounded-full transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          className
        )}
      >
        <TopPickBadge rank={pick.rank} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
          <Popover.Popup
            initialFocus={headingRef}
            className="max-h-[24rem] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-purple-500/30 bg-popover p-3 text-popover-foreground shadow-lg outline-none"
          >
            <div
              ref={headingRef}
              tabIndex={-1}
              className="mb-2 flex flex-wrap items-center gap-2 outline-none"
            >
              <TopPickBadge rank={pick.rank} />
              <Popover.Title className="text-sm font-medium">{company}</Popover.Title>
            </div>

            <p className="text-sm">{pick.why}</p>

            {pick.matches && (
              <section className="mt-3">
                <h3 className="text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
                  Why it matches
                </h3>
                <ul className="mt-1 space-y-1.5">
                  {pick.matches.map((match) => (
                    <li
                      key={match}
                      className="border-l-2 border-purple-500/40 pl-2 text-xs leading-snug text-muted-foreground"
                    >
                      {match}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {pick.gap && (
              <section className="mt-3">
                <h3 className="text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
                  Gap
                </h3>
                <p className="mt-1 text-xs leading-snug text-muted-foreground">{pick.gap}</p>
              </section>
            )}

            {pick.interview && (
              <section className="mt-3">
                <h3 className="text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
                  Interview process
                </h3>
                <p className="mt-1 text-xs leading-snug text-muted-foreground">{pick.interview}</p>
              </section>
            )}

            {pick.urgency && (
              <section className="mt-3">
                <h3 className="text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">
                  Why now
                </h3>
                <p className="mt-1 text-xs leading-snug text-muted-foreground">{pick.urgency}</p>
              </section>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
