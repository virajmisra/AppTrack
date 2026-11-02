"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { FilterChips, type FilterChipOption } from "@/components/ui/filter-chips";
import { FitDot, fitLabel } from "@/components/fit-badge";
import { TopPickDot } from "@/components/top-pick-badge";
import { PostingListHeader, PostingRow } from "@/components/posting-row";
import { useNewPostingIds } from "@/components/use-new-postings";
import { buildPostingView, TIER_ORDER } from "@/lib/posting-filters";
import { cn } from "@/lib/utils";
import type { InterviewFit, PostingRowData } from "@/types/database";

/** Sole member of its own chip group, kept apart from the tiers because it filters on a
 * different axis: what this browser hadn't seen last visit, not how hard the loop is. */
const NEW_FILTER = "new";

/** Also its own group, sitting immediately right of the last tier chip. It reads as a chip but
 * behaves as a mode: "Clear filters" deliberately leaves it alone, since clearing a filter
 * shouldn't silently re-hide rows you asked to see. */
const HIDDEN_FILTER = "hidden";

/** Third axis again: what the last `top-picks` run chose. Five purple rows are unfindable in a
 * 480-row list by scrolling, so the accent needs a way to jump to them. */
const TOP_PICK_FILTER = "top-picks";

const subscribeToMinute = (callback: () => void) => {
  const id = setInterval(callback, 60_000);
  return () => clearInterval(id);
};

/** Current time for date bucketing. Server (and the first client render, for hydration parity)
 * uses `seed`; after mount the browser's own clock takes over, floored to the minute so the
 * snapshot stays referentially stable between renders and buckets re-evaluate once a minute. */
function useBucketingNow(seed: number): number {
  return useSyncExternalStore(
    subscribeToMinute,
    () => Math.floor(Date.now() / 60_000) * 60_000,
    () => seed
  );
}

export function PostingsExplorer({
  postings,
  hiddenCount,
  nowSeed,
}: {
  postings: PostingRowData[];
  /** How many of `postings` carry `hidden: true`. Passed rather than derived so the chip can
   * be rendered before the filtering memo runs. */
  hiddenCount: number;
  /** Server's `Date.now()` at request time — the initial value keeps SSR and first client
   * render identical; a mount effect swaps in the real client clock. */
  nowSeed: number;
}) {
  const now = useBucketingNow(nowSeed);
  // Diffed against this browser's last visit, so it covers every posting the server sent —
  // hidden ones included — regardless of the filters in force below.
  const newIds = useNewPostingIds(postings);
  /** Empty = every tier. There is deliberately no "All" chip: nothing lit is the unfiltered
   * state, and clicking a lit chip clears it. */
  const [tiers, setTiers] = useState<ReadonlySet<InterviewFit>>(() => new Set());
  const [newOnly, setNewOnly] = useState(false);
  const [topPicksOnly, setTopPicksOnly] = useState(false);
  const [search, setSearch] = useState("");
  /** Hidden postings are excluded from every count and section until this is on, so the default
   * view behaves exactly as it did before hiding existed. */
  const [showHidden, setShowHidden] = useState(false);

  const query = search.trim().toLowerCase();

  const { sections, shownCount, tierCounts, newCount, topPickCount } = useMemo(
    () =>
      buildPostingView(postings, newIds, now, {
        tiers,
        newOnly,
        topPicksOnly,
        query,
        showHidden,
      }),
    [postings, newIds, now, tiers, newOnly, topPicksOnly, query, showHidden]
  );

  // The top picks are the rows a session read against the resume — but bucketed by date they sat
  // under every row posted today (99 of them on a busy day), findable only via the chip. Pinned
  // to their own band above the date buckets instead. Display-only post-processing of
  // `buildPostingView`'s output, so its tested contract is unchanged; when the chip is on there is
  // nothing else on screen and the pin would only repeat the list.
  const { pinned, buckets } = useMemo(() => {
    if (topPicksOnly) return { pinned: [] as PostingRowData[], buckets: sections };
    const picks: PostingRowData[] = [];
    const rest = sections
      .map((section) => {
        const rows = section.rows.filter((row) => {
          if (row.topPick == null) return true;
          picks.push(row);
          return false;
        });
        return { ...section, rows };
      })
      .filter((section) => section.rows.length > 0);
    return { pinned: picks, buckets: rest };
  }, [sections, topPicksOnly]);

  function toggleTier(tier: InterviewFit) {
    setTiers((current) => {
      const next = new Set(current);
      if (!next.delete(tier)) next.add(tier);
      return next;
    });
  }

  function clearFilters() {
    setTiers(new Set());
    setNewOnly(false);
    setTopPicksOnly(false);
    setSearch("");
  }

  // A chip with nothing behind it is noise, but one that's lit must stay on screen — hiding it
  // would strand the filter with no way to switch it off.
  const tierOptions: FilterChipOption<InterviewFit>[] = TIER_ORDER.filter(
    (tier) => tierCounts[tier] > 0 || tiers.has(tier)
  ).map((tier) => ({
    value: tier,
    label: fitLabel(tier),
    count: tierCounts[tier],
    icon: <FitDot fit={tier} />,
  }));

  const showTopPickChip = topPickCount > 0 || topPicksOnly;
  const showHiddenChip = hiddenCount > 0 || showHidden;
  const showNewChip = newCount > 0 || newOnly;
  const filtersActive = tiers.size > 0 || newOnly || topPicksOnly || query.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="relative w-full sm:w-64">
          <Input
            type="search"
            placeholder="Search company, title or location…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search postings"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear search"
              className="absolute inset-y-0 right-2 my-auto flex h-4 w-4 items-center justify-center rounded-full text-xs leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              ×
            </button>
          )}
        </div>

        {showTopPickChip && (
          <FilterChips
            aria-label="Filter to this run's top picks"
            options={[
              {
                value: TOP_PICK_FILTER,
                label: "Top picks",
                count: topPickCount,
                icon: <TopPickDot />,
              },
            ]}
            selected={new Set(topPicksOnly ? [TOP_PICK_FILTER] : [])}
            onToggle={() => setTopPicksOnly((v) => !v)}
          />
        )}

        <FilterChips
          aria-label="Filter by opportunity tier"
          options={tierOptions}
          selected={tiers}
          onToggle={toggleTier}
        />

        {showHiddenChip && (
          <FilterChips
            aria-label="Show postings you've hidden"
            options={[{ value: HIDDEN_FILTER, label: "Hidden", count: hiddenCount }]}
            selected={new Set(showHidden ? [HIDDEN_FILTER] : [])}
            onToggle={() => setShowHidden((v) => !v)}
          />
        )}

        {showNewChip && (
          <FilterChips
            aria-label="Filter to postings new since your last visit"
            options={[{ value: NEW_FILTER, label: "New", count: newCount }]}
            selected={new Set(newOnly ? [NEW_FILTER] : [])}
            onToggle={() => setNewOnly((v) => !v)}
          />
        )}
      </div>

      {shownCount === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          {!filtersActive && !showHidden && hiddenCount > 0 ? (
            <>
              You&apos;ve hidden all {hiddenCount} matching{" "}
              {hiddenCount === 1 ? "posting" : "postings"}.{" "}
              <button
                type="button"
                onClick={() => setShowHidden(true)}
                className="underline underline-offset-4 hover:text-foreground"
              >
                Show hidden
              </button>
            </>
          ) : (
            <>
              No postings match these filters.{" "}
              <button
                type="button"
                onClick={clearFilters}
                className="underline underline-offset-4 hover:text-foreground"
              >
                Clear filters
              </button>
            </>
          )}
        </div>
      ) : (
        <div>
          <PostingListHeader />
          <div
            key={`${[...tiers].sort().join(",")}-${newOnly}-${topPicksOnly}-${showHidden}-${query}`}
            className="animate-in fade-in duration-200"
          >
            {pinned.length > 0 && (
              <section>
                <h2 className="mb-1 flex items-center gap-2 pt-2 text-detail font-semibold text-purple-200">
                  <TopPickDot />
                  Picked for you
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">
                    {pinned.length}
                  </span>
                  <span aria-hidden className="h-px flex-1 bg-purple-400/25" />
                </h2>
                {pinned.map((posting) => (
                  <PostingRow key={posting.id} posting={posting} isNew={newIds.has(posting.id)} />
                ))}
              </section>
            )}
            {buckets.map((section, i) => (
              <section key={section.key}>
                {/* The date buckets are the feed's main structural rhythm. A label, its count and a
                    hairline rule running to the edge: a typographic divider rather than a grey
                    box, so it separates the rows without competing with them. */}
                <h2
                  className={cn(
                    "mt-8 mb-1 flex items-center gap-2 text-detail font-semibold text-foreground",
                    i === 0 && pinned.length === 0 && "mt-2"
                  )}
                >
                  {section.label}
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">
                    {section.rows.length}
                  </span>
                  <span aria-hidden className="h-px flex-1 bg-border" />
                </h2>
                {section.rows.map((posting) => (
                  <PostingRow
                    key={posting.id}
                    posting={posting}
                    isNew={newIds.has(posting.id)}
                  />
                ))}
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
