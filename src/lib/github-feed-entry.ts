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

/** The shape both newer feeds are parsed into before screening, matching the fields
 * `github-feed.ts` normalizes from. */
export interface ParsedFeedEntry {
  company_name: string;
  title: string;
  url: string;
  locations?: string[];
  /** Unix seconds, like the Simplify and vanshb03 `date_posted`. */
  date_posted?: number;
  active: boolean;
}

/** Screens a parsed entry the way a keyword feed is screened. */
export function passesParsedFilters(entry: ParsedFeedEntry, requireAllGroups: string[][], excludeAny: string[]): boolean {
  if (!entry.active) return false;
  return titleMatchesFilters(entry.title, requireAllGroups, excludeAny);
}

/** zshah101/Automated-List-Of-Summer-2027-and-Fall-2026-Tech-Internships `data/jobs.json`: an
 * object keyed by the list's own id, closed postings included and flagged `is_open: false`. */
export interface ZshahEntry {
  company: string;
  title: string;
  url: string;
  location?: string | null;
  posted_at?: string | null;
  is_open?: boolean;
}

export function parseZshahFeed(body: unknown): ParsedFeedEntry[] {
  if (!body || typeof body !== "object") return [];
  return Object.values(body as Record<string, ZshahEntry>).flatMap((entry) => {
    if (!entry?.company || !entry.title || !entry.url) return [];
    const postedMs = entry.posted_at ? new Date(entry.posted_at).getTime() : NaN;
    return [
      {
        company_name: entry.company.trim(),
        title: entry.title.trim(),
        url: entry.url.trim(),
        locations: entry.location ? [entry.location.trim()] : undefined,
        date_posted: Number.isFinite(postedMs) ? Math.floor(postedMs / 1000) : undefined,
        active: entry.is_open === true,
      },
    ];
  });
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * speedyapply/2027-SWE-College-Jobs `README.md`: the list exists only as markdown tables. Each row
 * is `| Company | Position | Location | [Salary |] Posting | Age |` — the FAANG+ and Quant tables
 * carry a salary column and the "Other" table does not — so the link and the age are read from the
 * end of the row rather than by position from the start. Age is whole days ("3d"), so the date is
 * only as precise as the day, which is all `posted_at` ever claims for a feed row.
 *
 * Every row in the file is an open posting: the list drops closed ones rather than flagging them.
 */
export function parseSpeedyApplyMarkdown(markdown: string, now: Date = new Date()): ParsedFeedEntry[] {
  const entries: ParsedFeedEntry[] = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("| <a") && !line.startsWith("| <strong")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 5) continue;

    const url = cells[cells.length - 2].match(/href="([^"]+)"/)?.[1];
    const company = stripTags(cells[0]);
    const title = stripTags(cells[1]);
    if (!url || !company || !title) continue;

    const days = cells[cells.length - 1].match(/^(\d+)\s*d$/i);
    const location = stripTags(cells[2]);
    entries.push({
      company_name: company,
      title,
      url,
      locations: location ? [location] : undefined,
      date_posted: days ? Math.floor((now.getTime() - Number(days[1]) * 86_400_000) / 1000) : undefined,
      active: true,
    });
  }
  return entries;
}
