import { cn } from "@/lib/utils";
import type { InterviewFit } from "@/types/database";

/** The tiers are drawn as one cool hue at three lightness steps plus a dot shape — filled,
 * half-filled, ring, dashed ring — that carries the meaning without the label. The brightness runs
 * the other way from the ranking on purpose: Reach is the brightest and Target next, because those
 * are the rows the owner wants to find, while Ready now is the plainest. This used to be four unrelated hues (emerald / sky / amber / grey), which
 * spent amber on Reach; amber and orange now mean only "you owe this and it's late".
 *
 * Every rated tier also marks its rows with a left edge and a faint wash, on the same ramp: Reach
 * strongest, Ready now faintest, Unrated none.
 *
 * Its own module (rather than living in posting-row.tsx) so the Applications table can show the
 * same tier without pulling the posting row — and its "Mark applied" button — into that bundle. */
const FIT_DISPLAY: Record<
  InterviewFit,
  {
    label: string;
    dotClassName: string;
    pillClassName: string;
    rowClassName: string;
    markClassName: string;
  }
> = {
  ready_now: {
    label: "Ready now",
    dotClassName: "bg-fit-ready",
    pillClassName: "border-fit-ready/30 text-fit-ready",
    rowClassName: "border-l-fit-ready/60 bg-fit-ready/[0.025]",
    markClassName: "border-fit-ready/45 bg-fit-ready/15 text-fit-ready",
  },
  target: {
    label: "Target",
    dotClassName:
      "border border-fit-target bg-[linear-gradient(90deg,var(--fit-target)_50%,transparent_50%)]",
    pillClassName: "border-fit-target/40 text-fit-target",
    rowClassName: "border-l-fit-target bg-fit-target/[0.05] hover:bg-fit-target/[0.09]",
    markClassName: "border-fit-target/45 bg-fit-target/15 text-fit-target",
  },
  reach: {
    label: "Reach",
    dotClassName: "border border-fit-reach",
    pillClassName: "border-fit-reach/50 text-fit-reach",
    rowClassName: "border-l-fit-reach bg-fit-reach/[0.08] hover:bg-fit-reach/[0.12]",
    markClassName: "border-fit-reach/45 bg-fit-reach/15 text-fit-reach",
  },
  // "Unrated" isn't a negative signal, just "not researched yet" — dashed and uncoloured so it
  // reads as absent information rather than as a fourth ranking below Reach. No row treatment.
  unrated: {
    label: "Unrated",
    dotClassName: "border border-dashed border-muted-foreground/60",
    pillClassName: "border-dashed border-muted-foreground/30 text-muted-foreground",
    rowClassName: "",
    markClassName: "border-dashed border-muted-foreground/40 text-muted-foreground",
  },
};

export function fitLabel(fit: InterviewFit): string {
  return FIT_DISPLAY[fit].label;
}

/** Row-level left edge and wash, strongest for Reach and absent for Unrated. Rows carry
 * `border-l-2 border-l-transparent`, so this only sets the colour. */
export function fitRowClassName(fit: InterviewFit): string {
  return FIT_DISPLAY[fit].rowClassName;
}

/** The "Opportunity" signal for a row: an outlined pill carrying the tier. Also used as a section
 * heading marker when a list is grouped by opportunity. */
export function FitBadge({ fit, className }: { fit: InterviewFit; className?: string }) {
  const display = FIT_DISPLAY[fit];
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full border bg-transparent px-2 py-0.5 text-xs leading-none font-medium whitespace-nowrap",
        display.pillClassName,
        className
      )}
    >
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", display.dotClassName)} />
      {display.label}
    </span>
  );
}

/** Just the tier's dot, for places that already carry the label as text — the filter chips,
 * where a second copy of the word inside a tinted pill would be noise but the hue is the thing
 * that makes the tiers scannable. */
export function FitDot({ fit, className }: { fit: InterviewFit; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", FIT_DISPLAY[fit].dotClassName, className)}
    />
  );
}

/** Marks a posting that wasn't on the site the last time this browser looked — a small "!"
 * carrying the row's own Opportunity colour, so the emphasis reads as "new *and* worth your
 * time" in one glance instead of competing with the tier signal.
 *
 * Which postings qualify is decided client-side by `useNewPostingIds`; this component is purely
 * presentational so the tier palette above stays the single place these hues are defined. */
export function NewMarker({ fit, className }: { fit: InterviewFit; className?: string }) {
  return (
    <span
      title="New since your last visit"
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-full border text-xs leading-none font-bold",
        FIT_DISPLAY[fit].markClassName,
        className
      )}
    >
      <span aria-hidden>!</span>
      <span className="sr-only">New since your last visit</span>
    </span>
  );
}
