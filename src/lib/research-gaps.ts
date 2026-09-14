/** Which companies in this reader's own feed nobody has researched for the discipline the posting
 * actually is.
 *
 * Pure and unit-tested, so sibling imports carry the explicit `.ts` extension — the same split and
 * the same reason as `company-research.ts` against `company-tier.ts`.
 *
 * The scoping is what makes the question answerable. `target-companies.json` holds over a thousand
 * employers, and "research every company nobody has written up" against that list is a chore
 * nobody finishes. A reader's feed is roughly 120 companies, every one of which carries a posting
 * they could apply to this month, so the gaps it names are the ones worth an evening.
 *
 * Three rules here exist to stop the list quietly misreporting what is known:
 *
 *   * A company carrying only a `general` record is **still** a gap for the role. The general
 *     record is the company level — the assessment vendor, the applicant tracking system, the
 *     end-to-end timeline — and the UI already labels it as general rather than presenting it as
 *     research into a discipline. Letting it satisfy a role-family gap would hide exactly the
 *     loops this list exists to fill in.
 *   * A posting whose family list is empty contributes nothing. You cannot say which loop to
 *     research, and asking somebody to research an unspecified discipline produces a record filed
 *     under a guess — which is how "there is no coding round", a software finding, ends up telling
 *     a mechanical candidate their loop has no technical gate.
 *   * The sort is a total order, for the same reason every paged query in this repo adds its
 *     primary key as the last `.order()`: two renders of the same data must not reshuffle.
 */
import { GENERAL_ROLE_FAMILY, type ResearchIndex } from "./company-research.ts";
import { normalizeCompanyName } from "./company-name.ts";

/** The slice of a feed posting this needs. Three fields rather than `VisiblePosting`, so a caller
 * can pass rows from anywhere — the Postings page, `/api/shortlist` — without this module reaching
 * into the database shape. */
export interface GapFeedPosting {
  id: string;
  company: string;
  title: string;
}

/** One (company, role family) pair the feed asks about and the record cannot answer. */
export interface ResearchGap {
  /** `normalizeCompanyName(company)` — the key `company_research` stores a row under, so a caller
   * can write the answer back without re-deriving it. */
  companyKey: string;
  /** The spelling worth showing, chosen from the postings themselves. */
  company: string;
  /** Never `general`: the company level is not a discipline, so it is never a role's gap. */
  roleFamily: string;
  /** The family's display label ("Mechanical & Manufacturing Engineering"), or null when the
   * taxonomy no longer carries that id — a stored profile can name a family a later edit removed. */
  roleFamilyLabel: string | null;
  /** How many postings in the feed sit behind this pair. This is what ranks the list: researching
   * one company answers every one of them. */
  postingCount: number;
  /** Up to two distinct titles, in feed order, so the reader can tell which loop is meant before
   * opening anything. */
  exampleTitles: string[];
}

/** How many example titles a gap carries. Two is enough to tell "Manufacturing Engineering Intern"
 * from "Supply Chain Analyst Intern" without turning the list into a second copy of the feed. */
const MAX_EXAMPLE_TITLES = 2;

/** The key separator for the (company, family) pair. NUL, written as an escape rather than as a
 * literal: a raw NUL byte in the source makes git and grep classify this file as binary, so the
 * diff stops being reviewable and a search stops finding anything in it. A space would not do,
 * because `normalizeCompanyName` keeps the spaces inside a name, and ("a b", "c") would then
 * collide with ("a", "b c"). No company name and no role family id contains a NUL. The research
 * popover keys its cache the same way, for the same reason. */
const PAIR_SEPARATOR = "\u0000";

interface GapAccumulator {
  companyKey: string;
  roleFamily: string;
  postingCount: number;
  /** Every spelling seen for this employer, with how often it appeared and how early. Postings
   * from different boards spell the same employer differently ("Amazon.com, Inc." against
   * "Amazon") and `normalizeCompanyName` collapses them, so something has to choose which one to
   * show. */
  spellings: Map<string, { count: number; firstSeen: number }>;
  exampleTitles: string[];
  seenTitles: Set<string>;
}

/** The most common spelling, with the first one seen winning a tie. Frequency picks the spelling
 * the feed actually uses; feed order breaks the tie, so the answer does not depend on insertion
 * order for the two-boards-one-posting-each case, which is the common one. */
function preferredSpelling(spellings: GapAccumulator["spellings"]): string {
  let best = "";
  let bestCount = -1;
  let bestFirstSeen = Number.POSITIVE_INFINITY;

  for (const [spelling, stats] of spellings) {
    if (stats.count > bestCount || (stats.count === bestCount && stats.firstSeen < bestFirstSeen)) {
      best = spelling;
      bestCount = stats.count;
      bestFirstSeen = stats.firstSeen;
    }
  }

  return best;
}

/**
 * Builds the gap list for one reader's feed.
 *
 * `roleFamilyIdsByPosting` is what `loadVisiblePostings` already returns: posting id -> which of
 * the viewer's families that posting matched. Taking it rather than re-matching keeps one answer
 * to "which discipline is this posting" in the app, so the gap a reader is asked to fill is filed
 * under the same family the row's Opportunity badge resolved its tier against.
 */
export function buildResearchGaps(
  postings: readonly GapFeedPosting[],
  roleFamilyIdsByPosting: ReadonlyMap<string, readonly string[]>,
  research: ResearchIndex,
  familyLabels: ReadonlyMap<string, string>
): ResearchGap[] {
  const gaps = new Map<string, GapAccumulator>();

  postings.forEach((posting, index) => {
    const company = posting?.company?.trim();
    if (!company) return;

    const companyKey = normalizeCompanyName(company);
    // A name that normalizes away entirely — punctuation, or a lone "Inc." — has no key to store
    // research under, so there is nothing to ask for.
    if (!companyKey) return;

    const researched = research.get(companyKey);

    // Deduplicated because one posting is one posting: a family list that somehow names the same
    // discipline twice must not count the row twice.
    const families = new Set(roleFamilyIdsByPosting.get(posting.id) ?? []);

    for (const family of families) {
      if (!family || family === GENERAL_ROLE_FAMILY) continue;
      // `has`, not the general fallback that `resolveCompanyResearch` walks. The company level
      // never answers a role's question.
      if (researched?.has(family)) continue;

      const key = `${companyKey}${PAIR_SEPARATOR}${family}`;
      let gap = gaps.get(key);
      if (!gap) {
        gap = {
          companyKey,
          roleFamily: family,
          postingCount: 0,
          spellings: new Map(),
          exampleTitles: [],
          seenTitles: new Set(),
        };
        gaps.set(key, gap);
      }

      gap.postingCount += 1;

      const spelling = gap.spellings.get(company);
      if (spelling) spelling.count += 1;
      else gap.spellings.set(company, { count: 1, firstSeen: index });

      const title = posting.title?.trim();
      if (title && !gap.seenTitles.has(title)) {
        gap.seenTitles.add(title);
        if (gap.exampleTitles.length < MAX_EXAMPLE_TITLES) gap.exampleTitles.push(title);
      }
    }
  });

  return [...gaps.values()]
    .map((gap) => ({
      companyKey: gap.companyKey,
      company: preferredSpelling(gap.spellings),
      roleFamily: gap.roleFamily,
      roleFamilyLabel: familyLabels.get(gap.roleFamily) ?? null,
      postingCount: gap.postingCount,
      exampleTitles: gap.exampleTitles,
    }))
    .sort(
      (a, b) =>
        b.postingCount - a.postingCount ||
        a.company.localeCompare(b.company) ||
        a.roleFamily.localeCompare(b.roleFamily)
    );
}
