/** Display-layer filtering, faceted counting and grouping for the Postings tab.
 *
 * Pure and unit-tested, in the same spirit as `new-postings.ts`: the explorer island owns the
 * view state and the markup, this owns what that state *means*. The explicit `.ts` extension on
 * the sibling import is required because these run under `node --test`, whose ESM resolver won't
 * infer it. Nothing here may reach into a `.tsx` file — type stripping doesn't handle JSX — which
 * is why `TIER_ORDER` lives here rather than alongside the tier palette in `fit-badge.tsx`.
 */
import { assignBucket, BUCKET_LABELS, BUCKET_ORDER, type DateBucket } from "./date-buckets.ts";
import type { InterviewFit, PostingRowData } from "@/types/database";

/** Best-first. The order tier sections, filter chips and tier sorts all follow. */
export const TIER_ORDER: InterviewFit[] = ["ready_now", "target", "reach", "unrated"];

/** What the section headings are cut along. Deliberately named "group" rather than "sort": both
 * modes keep rows newest-first inside a section, so it changes the headings, never the order. */
export type GroupMode = "date" | "opportunity";

/** A rendered run of rows under one heading. The two shapes are distinct rather than one shape
 * with an optional `fit`, so the renderer can't accidentally print a tier's raw key as a label. */
export type Section =
  | { kind: "date"; key: string; label: string; rows: PostingRowData[] }
  | { kind: "tier"; key: string; fit: InterviewFit; rows: PostingRowData[] };

export interface PostingViewState {
  /** Selected tiers. **Empty means every tier**, which is what lets the chip row drop the "All"
   * chip entirely: nothing selected is the unfiltered state, and clicking a lit chip clears it. */
  tiers: ReadonlySet<InterviewFit>;
  /** Restrict to postings this browser hadn't seen on its last visit. */
  newOnly: boolean;
  /** Already trimmed and lowercased by the caller. */
  query: string;
  showHidden: boolean;
  groupMode: GroupMode;
}

export interface PostingView {
  sections: Section[];
  shownCount: number;
  /** Per-tier chip counts. See `buildPostingView` for why these exclude the tier filter. */
  tierCounts: Record<InterviewFit, number>;
  /** The "New" chip's count, on the same faceted rule — it excludes `newOnly` itself. */
  newCount: number;
}

const EMPTY_TIER_COUNTS = (): Record<InterviewFit, number> => ({
  ready_now: 0,
  target: 0,
  reach: 0,
  unrated: 0,
});

/**
 * Filter, count and group in one pass over the rows the server sent.
 *
 * The counts are *faceted*: each chip's number is computed with every filter applied except its
 * own dimension, so a chip always reports exactly how many rows selecting it would show. The
 * previous date chips got this wrong in a way that was visible on screen — they counted rows in
 * an exclusive bucket but filtered on a cumulative window, so "Past week 183" showed 205 — and
 * since tiers partition the set cleanly, the chip numbers here also sum to the total.
 */
export function buildPostingView(
  postings: readonly PostingRowData[],
  newIds: ReadonlySet<string>,
  now: number,
  state: PostingViewState
): PostingView {
  const { tiers, newOnly, query, showHidden, groupMode } = state;

  const matchesQuery = (p: PostingRowData) =>
    !query || `${p.company} ${p.title}`.toLowerCase().includes(query);
  // An empty selection is "no tier constraint", not "no tiers".
  const matchesTier = (p: PostingRowData) => tiers.size === 0 || tiers.has(p.interviewFit);
  const matchesNew = (p: PostingRowData) => !newOnly || newIds.has(p.id);

  const tierCounts = EMPTY_TIER_COUNTS();
  let newCount = 0;
  const filtered: PostingRowData[] = [];

  for (const p of postings) {
    // Hidden rows sit outside every count and grouping until the toggle is on, so the default
    // view behaves exactly as it did before hiding existed.
    if (!showHidden && p.hidden) continue;
    if (!matchesQuery(p)) continue;

    const tierOk = matchesTier(p);
    const newOk = matchesNew(p);

    if (newOk) tierCounts[p.interviewFit] += 1;
    if (tierOk && newIds.has(p.id)) newCount += 1;
    if (tierOk && newOk) filtered.push(p);
  }

  // `postings` arrives newest-first from the server and both groupings below preserve input
  // order within a group — so rows stay newest-first inside a date bucket or a tier alike.
  let sections: Section[];
  if (groupMode === "opportunity") {
    const byTier = new Map<InterviewFit, PostingRowData[]>();
    for (const p of filtered) {
      const list = byTier.get(p.interviewFit);
      if (list) list.push(p);
      else byTier.set(p.interviewFit, [p]);
    }
    sections = TIER_ORDER.filter((t) => byTier.has(t)).map((t) => ({
      kind: "tier" as const,
      key: t,
      fit: t,
      rows: byTier.get(t)!,
    }));
  } else {
    const byBucket = new Map<DateBucket, PostingRowData[]>();
    for (const p of filtered) {
      const bucket = assignBucket(p.postedTs, now);
      const list = byBucket.get(bucket);
      if (list) list.push(p);
      else byBucket.set(bucket, [p]);
    }
    sections = BUCKET_ORDER.filter((b) => byBucket.has(b)).map((b) => ({
      kind: "date" as const,
      key: b,
      label: BUCKET_LABELS[b],
      rows: byBucket.get(b)!,
    }));
  }

  return { sections, shownCount: filtered.length, tierCounts, newCount };
}
