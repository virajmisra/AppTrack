import { cn } from "@/lib/utils";

/** Purple is the top-pick colour, and it is deliberately the only purple in the app. The tier
 * palette in `fit-badge.tsx` is one cool blue at three lightness steps, so a hue outside it reads
 * as a different *kind* of signal rather than as a fifth tier — which is exactly what a top pick is:
 * a session's judgement about one posting, not a rating of its company.
 *
 * Kept out of `fit-badge.tsx` for that reason. That module is the tier palette; this is not a
 * tier, and putting it there would invite someone to reach for `FIT_DISPLAY` to style it. */
const ACCENT =
  "border-purple-500/40 bg-purple-500/15 text-purple-700 dark:border-purple-400/40 dark:bg-purple-400/15 dark:text-purple-300";

/** Left edge + wash for a picked row. Applied after `fitRowClassName`, so its edge colour wins,
 * and deliberately stronger than any tier's: a tier is a whole band of rows, a pick is one of
 * five. Every row carries the transparent border so the 2px edge can't shift the picked rows out of line. */
export const TOP_PICK_ROW_CLASSNAME =
  "border-l-2 border-l-purple-500 bg-purple-500/[0.07] hover:bg-purple-500/[0.11] dark:border-l-purple-400";

/** The rank pill beside the title — the eye-catching part. Shows the star and the rank together,
 * so the top five read in order at a glance instead of all looking equally chosen.
 *
 * Purely presentational: `TopPickPopover` wraps it in the trigger that carries the accessible
 * name and opens the reasoning. It deliberately has no `title` of its own — a native tooltip on
 * the trigger would race the panel the click opens, and the panel says more than a tooltip can. */
export function TopPickBadge({ rank, className }: { rank: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex h-[1.125rem] shrink-0 items-center gap-0.5 rounded-full border px-1.5 text-xs leading-none font-bold tabular-nums",
        ACCENT,
        className
      )}
    >
      <span>★</span>
      <span>{rank}</span>
    </span>
  );
}

/** The reason, printed under the title on a picked row. One line, truncated — the badge's popover
 * carries the full text along with the matches, the gap and the deadline. This is what makes the
 * accent worth looking at rather than just bright: the row says why it was picked without the
 * user having to click anything, and the popover is there when the one line isn't enough. */
export function TopPickReason({ why, className }: { why: string; className?: string }) {
  if (!why) return null;
  return (
    <p
      title={why}
      className={cn(
        "truncate text-xs leading-tight text-purple-700/90 dark:text-purple-300/90",
        className
      )}
    >
      {why}
    </p>
  );
}

/** The tier chips' dot equivalent, for the "Top picks" filter chip. */
export function TopPickDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("text-xs leading-none text-purple-500 dark:text-purple-400", className)}
    >
      ★
    </span>
  );
}
