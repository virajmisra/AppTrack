import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface GreenhouseSource {
  name: string;
  boardToken: string;
  /** Each group is OR'd internally; all groups must have at least one match (AND across groups). */
  requireAllGroups: string[][];
  /** Job is dropped if any of these keywords appear in the title. */
  excludeAny: string[];
}

/** Lever's public postings API (`api.lever.co/v0/postings/{boardToken}?mode=json`) has the same
 * shape-of-problem as Greenhouse: a token-addressed board, title-keyword screening. */
export interface LeverSource {
  name: string;
  boardToken: string;
  requireAllGroups: string[][];
  excludeAny: string[];
}

/** A Workday board, addressed by the three coordinates baked into its careers URL:
 * `https://{tenant}.wd{wdNum}.myworkdayjobs.com/en-US/{site}`. Unlike a Greenhouse or Lever board
 * token these can't be guessed from the company name — of 15 blind guesses at well-known
 * employers only 3 were right — so `.claude/skills/add-source` reads them off the real careers
 * page and verifies the endpoint answers before an entry is added here. */
export interface WorkdaySource {
  name: string;
  tenant: string;
  site: string;
  /** The `wd1`/`wd3`/`wd5` shard in the hostname. Part of the address, not a version. */
  wdNum: number;
  /** Workday's server-side full-text query. It only narrows how many pages have to be walked —
   * it is fuzzy and matches well beyond the title, so `requireAllGroups` still does the real
   * screening. Defaults to "intern". */
  searchText?: string;
  /** Defaults to true: the board's own country facet is applied so only US postings are ingested.
   * See the note in `workday.ts` — these are global employers whose search results carry a bare
   * site code ("MADRID GENERAL OFFICE") that the display-layer location rule cannot read. Set
   * false to ingest a board's postings worldwide. */
  usOnly?: boolean;
  requireAllGroups: string[][];
  excludeAny: string[];
}

interface CategorizedGithubFeedSource {
  name: string;
  url: string;
  schema: "categorized";
  /** Allowlist matched against the feed entry's `category` field. **Empty means every category**,
   * the same way an empty `requireAllGroups` imposes no title requirement — see
   * `passesCategorizedFilters`, which also explains why both feeds are configured that way. */
  categories: string[];
  /** Job is dropped if any of these keywords appear in the title (category alone doesn't screen out e.g. "PhD Intern"). */
  excludeAny: string[];
}

interface KeywordGithubFeedSource {
  name: string;
  url: string;
  schema: "keyword";
  /** Term-only, like the Greenhouse, Lever and Workday entries: a role-keyword group here would
   * make the stored corpus software-specific, and the field a posting belongs to is decided per
   * user at the display layer by `role-families.json`. */
  requireAllGroups: string[][];
  excludeAny: string[];
}

export type GithubFeedSource = CategorizedGithubFeedSource | KeywordGithubFeedSource;

interface SourcesConfig {
  greenhouse: GreenhouseSource[];
  lever: LeverSource[];
  workday: WorkdaySource[];
  githubFeeds: GithubFeedSource[];
}

export async function loadSources(): Promise<SourcesConfig> {
  const filePath = path.join(process.cwd(), "sources.json");
  const raw = await readFile(filePath, "utf-8");
  const parsed = JSON.parse(raw) as Partial<SourcesConfig>;

  return {
    greenhouse: parsed.greenhouse ?? [],
    lever: parsed.lever ?? [],
    workday: parsed.workday ?? [],
    githubFeeds: parsed.githubFeeds ?? [],
  };
}
