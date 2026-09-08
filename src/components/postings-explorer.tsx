"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { FilterChips, type FilterChipOption } from "@/components/ui/filter-chips";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import { FitBadge, FitDot, fitLabel } from "@/components/fit-badge";
import { PostingListHeader, PostingRow } from "@/components/posting-row";
import { useNewPostingIds } from "@/components/use-new-postings";
import { buildPostingView, TIER_ORDER, type GroupMode } from "@/lib/posting-filters";
import type { InterviewFit, PostingRowData } from "@/types/database";

/** Both modes keep rows newest-first inside a section, so this picks what the headings are cut
 * along — hence "Group", not "Sort". */
const GROUP_OPTIONS: SegmentedOption<GroupMode>[] = [
  { value: "date", label: "Date" },
  { value: "opportunity", label: "Opportunity" },
];

/** Sole member of its own chip group, kept apart from the tiers because it filters on a
 * different axis: what this browser hadn't seen last visit, not how hard the loop is. */
const NEW_FILTER = "new";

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
  totalActiveCount,
  nowSeed,
}: {
  postings: PostingRowData[];
  /** How many of `postings` carry `hidden: true`. Passed rather than derived so the toggle can
   * be rendered before the filtering memo runs. */
  hiddenCount: number;
  totalActiveCount: number;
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
  const [groupMode, setGroupMode] = useState<GroupMode>("date");
  const [search, setSearch] = useState("");
  /** Hidden postings are excluded from every count and grouping until this is on, so the default
   * view behaves exactly as it did before hiding existed. */
  const [showHidden, setShowHidden] = useState(false);

  const query = search.trim().toLowerCase();

  const { sections, shownCount, tierCounts, newCount } = useMemo(
    () =>
      buildPostingView(postings, newIds, now, { tiers, newOnly, query, showHidden, groupMode }),
    [postings, newIds, now, tiers, newOnly, query, showHidden, groupMode]
  );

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

  const showNewChip = newCount > 0 || newOnly;
  const filtersActive = tiers.size > 0 || newOnly || query.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="relative w-full sm:w-64">
          <Input
            type="search"
            placeholder="Search company or title…"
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

        <FilterChips
          aria-label="Filter by opportunity tier"
          options={tierOptions}
          selected={tiers}
          onToggle={toggleTier}
        />

        {showNewChip && (
          <FilterChips
            aria-label="Filter to postings new since your last visit"
            options={[{ value: NEW_FILTER, label: "New", count: newCount }]}
            selected={new Set(newOnly ? [NEW_FILTER] : [])}
            onToggle={() => setNewOnly((v) => !v)}
          />
        )}

        <div className="flex items-center gap-2 sm:ml-auto">
          <span className="text-xs text-muted-foreground">Group</span>
          <SegmentedControl
            aria-label="Group postings by"
            options={GROUP_OPTIONS}
            value={groupMode}
            onValueChange={setGroupMode}
          />
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {filtersActive ? (
          <>
            {shownCount} {shownCount === 1 ? "posting" : "postings"} match
            {" · "}
            <button
              type="button"
              onClick={clearFilters}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Clear filters
            </button>
          </>
        ) : (
          <>
            Showing {shownCount} of {totalActiveCount} active postings that match your target
            companies &amp; roles.
          </>
        )}
        {/* Suppressed while the New chip is on, where it would just restate the row count. */}
        {newCount > 0 && !newOnly && (
          <>
            {" · "}
            <span className="font-medium text-foreground">
              {newCount} new since your last visit
            </span>
          </>
        )}
        {/* Kept out of `filtersActive` on purpose: revealing hidden postings is a separate mode
            from the filters, and "Clear filters" should not silently turn it off. */}
        {(hiddenCount > 0 || showHidden) && (
          <>
            {" · "}
            <button
              type="button"
              onClick={() => setShowHidden((v) => !v)}
              aria-pressed={showHidden}
              className="underline underline-offset-4 hover:text-foreground"
            >
              {showHidden
                ? `Hide ${hiddenCount} hidden`
                : `Show ${hiddenCount} hidden`}
            </button>
          </>
        )}
      </p>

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
            key={`${[...tiers].sort().join(",")}-${newOnly}-${groupMode}-${query}`}
            className="animate-in fade-in duration-200"
          >
            {sections.map((section) => (
              <section key={section.key}>
                <h2 className="mt-6 mb-1 flex items-center gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase first:mt-2">
                  {section.kind === "tier" ? (
                    <FitBadge fit={section.fit} className="normal-case" />
                  ) : (
                    section.label
                  )}
                  <span className="tabular-nums font-normal text-muted-foreground/70">
                    {section.rows.length}
                  </span>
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
