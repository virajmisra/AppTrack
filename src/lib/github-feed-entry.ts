import { titleMatchesFilters } from "./keyword-filter.ts";
import { isFutureOrCurrentTerm } from "./terms.ts";

/** The pure half of the GitHub-feed adapter — the two entry shapes and the predicates that screen
 * them — split out of `github-feed.ts` for the same reason `workday-posting.ts` was split out of
 * `workday.ts`: the fetch module imports `server-only`, which throws under `node --test`, so
 * anything the tests need has to live on this side of the line. */

/** SimplifyJobs-style: one `category` per entry plus the terms it is open for. */
export interface SimplifyEntry {
  id: string;
  company_name: string;
  title: string;
  category: string;
  terms?: string[];
  active: boolean;
  url: string;
  locations?: string[];
  date_posted?: number;
}

/** vanshb03-style: no category, a single free-text `season`. */
export interface VanshEntry {
  id: string;
  company_name: string;
  title: string;
  season?: string | null;
  active: boolean;
  url: string;
  locations?: string[];
  date_posted?: number;
}

/** Screens a categorized feed entry.
 *
 * **An empty `categories` array means every category**, the same way an empty `requireAllGroups`
 * imposes no title requirement in `titleMatchesFilters`. That is how both feeds are configured
 * now, and it is the ingestion half of the rule in AGENTS.md: ingestion widens, display narrows.
 * The allowlist used to name six software categories, which silently discarded the feed's
 * `Hardware` and `Quant` entries — 860 active postings, and the ones a mechanical or finance
 * candidate is looking for. Role filtering belongs in `role-families.json`, where it is per user
 * and can be edited without a re-sync.
 *
 * The categories are worth distrusting on their own terms too: the feed files a "Collectibles
 * Intern - Product - Physical Trading Cards" under `Quant`. A field label attached by an upstream
 * repo is a weaker signal than the title and description the display layer already reads.
 *
 * Note there is deliberately no intern-term check on the title here. The source is an internships
 * repo, and plenty of its real entries ("Fund Flow Quantitative Researcher") never say so in the
 * title; `terms` is the field that carries the season, and it is checked below. */
export function passesCategorizedFilters(
  entry: SimplifyEntry,
  categories: string[],
  excludeAny: string[],
  now: Date = new Date()
): boolean {
  if (!entry.active) return false;

  if (categories.length > 0) {
    const allowed = categories.some((c) => c.toLowerCase() === entry.category?.toLowerCase());
    if (!allowed) return false;
  }

  if (!titleMatchesFilters(entry.title, [], excludeAny)) return false;

  const terms = entry.terms ?? [];
  const meaningfulTerms = terms.filter((t) => t.toUpperCase() !== "N/A");
  if (meaningfulTerms.length === 0) return true;

  return meaningfulTerms.some((t) => isFutureOrCurrentTerm(t, now));
}

/** Screens a keyword feed entry. `requireAllGroups` is term-only, matching the Greenhouse, Lever
 * and Workday entries in `sources.json` — see the note on `passesCategorizedFilters`. */
export function passesKeywordFilters(
  entry: VanshEntry,
  requireAllGroups: string[][],
  excludeAny: string[]
): boolean {
  if (!entry.active) return false;
  return titleMatchesFilters(entry.title, requireAllGroups, excludeAny);
}
