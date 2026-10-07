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

/** Best-first. The order the filter chips and the tier chip counts follow. */
export const TIER_ORDER: InterviewFit[] = ["ready_now", "target", "reach", "unrated"];

/** A rendered run of rows under one heading. Rows are always cut along the posted-at buckets:
 * a second "group by opportunity" mode existed and was removed, because the tier chips already
 * isolate a tier — and unlike a grouping, they also narrow the counts and let two tiers be seen
 * at once. */
export interface Section {
  key: string;
  label: string;
  rows: PostingRowData[];
}

export interface PostingViewState {
  /** Selected tiers. **Empty means every tier**, which is what lets the chip row drop the "All"
   * chip entirely: nothing selected is the unfiltered state, and clicking a lit chip clears it. */
  tiers: ReadonlySet<InterviewFit>;
  /** Restrict to postings this browser hadn't seen on its last visit. */
  newOnly: boolean;
  /** Restrict to the postings the last `top-picks` run chose. */
  topPicksOnly: boolean;
  /** Already trimmed and lowercased by the caller. */
  query: string;
  showHidden: boolean;
}

export interface PostingView {
  sections: Section[];
  shownCount: number;
  /** Per-tier chip counts. See `buildPostingView` for why these exclude the tier filter. */
  tierCounts: Record<InterviewFit, number>;
  /** The "New" chip's count, on the same faceted rule — it excludes `newOnly` itself. */
  newCount: number;
  /** The "Top picks" chip's count, same rule again — it excludes `topPicksOnly` itself. */
  topPickCount: number;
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
  const { tiers, newOnly, topPicksOnly, query, showHidden } = state;

  // Location is matched as the row renders it, so "remote" or "new york" finds what's on screen.
  const matchesQuery = (p: PostingRowData) =>
    !query || `${p.company} ${p.title} ${p.location ?? ""}`.toLowerCase().includes(query);
  // An empty selection is "no tier constraint", not "no tiers".
  const matchesTier = (p: PostingRowData) => tiers.size === 0 || tiers.has(p.interviewFit);
  const matchesNew = (p: PostingRowData) => !newOnly || newIds.has(p.id);
  const matchesTopPick = (p: PostingRowData) => !topPicksOnly || p.topPick != null;

  const tierCounts = EMPTY_TIER_COUNTS();
  let newCount = 0;
  let topPickCount = 0;
  const filtered: PostingRowData[] = [];

  for (const p of postings) {
    // Hidden rows sit outside every count and grouping until the toggle is on, so the default
    // view behaves exactly as it did before hiding existed.
    if (!showHidden && p.hidden) continue;
    if (!matchesQuery(p)) continue;

    const tierOk = matchesTier(p);
    const newOk = matchesNew(p);
    const pickOk = matchesTopPick(p);

    // Each count leaves out its own filter and applies the other two, so every chip reports
    // exactly what selecting it would show.
    if (newOk && pickOk) tierCounts[p.interviewFit] += 1;
    if (tierOk && pickOk && newIds.has(p.id)) newCount += 1;
    if (tierOk && newOk && p.topPick != null) topPickCount += 1;
    if (tierOk && newOk && pickOk) filtered.push(p);
  }

  // `postings` arrives newest-first from the server and the bucketing below preserves input
  // order within a bucket — so rows stay newest-first inside each section.
  const byBucket = new Map<DateBucket, PostingRowData[]>();
  for (const p of filtered) {
    const bucket = assignBucket(p.postedTs, now);
    const list = byBucket.get(bucket);
    if (list) list.push(p);
    else byBucket.set(bucket, [p]);
  }
  const sections: Section[] = BUCKET_ORDER.filter((b) => byBucket.has(b)).map((b) => ({
    key: b,
    label: BUCKET_LABELS[b],
    rows: byBucket.get(b)!,
  }));

  return { sections, shownCount: filtered.length, tierCounts, newCount, topPickCount };
}
