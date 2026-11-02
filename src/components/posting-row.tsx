import { Badge } from "@/components/ui/badge";
import { PostingActions } from "@/components/posting-actions";
import { RelativeTime } from "@/components/relative-time";
import { NewMarker, fitRowClassName } from "@/components/fit-badge";
import { TOP_PICK_ROW_CLASSNAME, TopPickReason } from "@/components/top-pick-badge";
import { TopPickPopover } from "@/components/top-pick-popover";
import { CompanyResearchPopover } from "@/components/company-research-popover";
import { cn } from "@/lib/utils";
import { formatPayDisplay } from "@/lib/format";
import type { PostingRowData } from "@/types/database";

/** Shared column template — the sticky header strip and every row use the same track sizes so
 * they line up. Below `sm` the row ignores this and stacks (see `PostingRow`).
 *
 * The header and each row are *separate* grid containers that only share this string, so every
 * track has to be intrinsically sized the same in both. The last track is therefore a fixed width
 * rather than `auto`: `auto` sized itself to each container's own content — the header label in one
 * grid, the row's action buttons in the other — and `minmax(0,1fr)` on Title silently absorbed the
 * difference, pushing the Location/Pay/Posted labels out of line with their own columns.
 *
 * 4rem holds the icon-only action pair (two 28px buttons + a 4px gap = 60px) with 4px to spare. The
 * header deliberately renders only six cells against these seven tracks — the "Application" label
 * was removed, since that cell holds controls rather than a column of data, and each button carries
 * its own tooltip and aria-label. The empty seventh track is what keeps the two grids identical. */
export const ROW_GRID =
  "sm:grid sm:grid-cols-[7rem_11rem_minmax(0,1fr)_9rem_6.5rem_6.5rem_4rem] sm:items-center sm:gap-x-3";

/** Desktop column-label strip. Sticks to the top of the viewport while the list scrolls — works
 * because the list is no longer wrapped in the `<Table>`'s `overflow-x-auto` container. */
export function PostingListHeader() {
  return (
    <div
      className={cn(
        ROW_GRID,
        "sticky top-[var(--nav-h)] z-20 hidden border-b border-border bg-background/85 py-2.5 text-xs font-medium text-muted-foreground backdrop-blur-md sm:grid"
      )}
    >
      <span>Opportunity</span>
      <span>Company</span>
      <span>Title</span>
      <span>Location</span>
      <span>Pay</span>
      <span>Posted</span>
    </div>
  );
}

export function PostingRow({
  posting,
  isNew = false,
}: {
  posting: PostingRowData;
  /** This posting wasn't on the site last visit — see `useNewPostingIds`. */
  isNew?: boolean;
}) {
  const iso = new Date(posting.postedTs).toISOString();

  return (
    <div
      className={cn(
        ROW_GRID,
        "flex flex-col gap-1.5 border-b border-l-2 border-l-transparent border-b-border/60 py-3 transition-colors hover:bg-muted/40 sm:gap-y-0 sm:py-2",
        fitRowClassName(posting.interviewFit),
        // After the tier tint, so a picked Ready now row reads purple rather than green — the
        // pick is the rarer and more actionable signal of the two.
        posting.topPick && TOP_PICK_ROW_CLASSNAME,
        // Revealed only via "Show hidden" — dimmed so it reads as set aside, not as a live row.
        // `opacity` on the row creates a compositing group, so the action buttons can't opt out of
        // it; 70% (rather than 55%) is what keeps the icon-only restore arrow findable at rest.
        // `focus-within` matters because `hover` is pointer-only — without it a keyboard user lands
        // on the restore button while the row is still dimmed.
        posting.hidden && "opacity-70 hover:opacity-100 focus-within:opacity-100"
      )}
    >
      {/* Opportunity tier — its own grid cell on desktop. Clicking it opens the research behind
          the rating; the panel's content is fetched on demand, not carried in the row. */}
      <CompanyResearchPopover
        company={posting.company}
        fit={posting.interviewFit}
        roleFamily={posting.roleFamily}
        className="hidden sm:inline-flex"
      />

      {/* mobile: company badge + tier + time on one line */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:contents">
        {/* `Badge` centres its content and hides overflow, which clipped a long company name at
            both ends — "Johns Hopkins Applied Physics Laboratory" lost its leading "J" and read
            as "opkins Applied Physics La". Left-aligning it means truncation only ever eats the
            tail, which is the end a reader can reconstruct. The title attribute carries the full
            name for the cases where it still doesn't fit. */}
        <Badge
          variant="secondary"
          title={posting.company}
          className="max-w-[9rem] justify-start truncate sm:max-w-full"
        >
          {posting.company}
        </Badge>
        <CompanyResearchPopover
          company={posting.company}
          fit={posting.interviewFit}
          roleFamily={posting.roleFamily}
          className="sm:hidden"
        />
        <span className="sm:hidden">
          <RelativeTime iso={iso} approximate={posting.approximate} />
        </span>
      </div>

      {/* `min-w-0` so the title keeps truncating once the markers share its grid cell. A picked
          row stacks its reason under the title, which makes that row taller than its neighbours —
          deliberately, since five taller purple rows are findable while scrolling. */}
      <div className="flex min-w-0 flex-col justify-center gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {/* Clicking the badge opens the reasoning behind the pick — the matches, the gap and
              the deadline — rather than just the one line printed below the title. */}
          {posting.topPick && (
            <TopPickPopover pick={posting.topPick} company={posting.company} />
          )}
          {isNew && <NewMarker fit={posting.interviewFit} />}
          <a
            href={posting.url}
            target="_blank"
            rel="noopener noreferrer"
            title={posting.title}
            className="truncate text-[0.9375rem] leading-snug font-medium text-foreground underline-offset-4 hover:underline"
          >
            {posting.title}
          </a>
        </div>
        {posting.topPick && <TopPickReason why={posting.topPick.why} />}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:contents">
        <span
          className="truncate sm:text-[0.8125rem]"
          title={posting.location ?? undefined}
        >
          {posting.location ?? "—"}
        </span>
        <span className="before:mr-2 before:content-['·'] sm:text-[0.8125rem] sm:before:content-none">
          {formatPayDisplay(posting.payRangeText) ?? "—"}
        </span>
      </div>

      {/* desktop-only posted column */}
      <span className="hidden sm:block">
        <RelativeTime iso={iso} approximate={posting.approximate} />
      </span>

      <PostingActions
        postingId={posting.id}
        hidden={posting.hidden}
        label={`${posting.company} — ${posting.title}`}
      />
    </div>
  );
}
