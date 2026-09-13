import "server-only";
import type { GithubFeedSource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { normalizeUrl } from "./postings";
import {
  passesCategorizedFilters,
  passesKeywordFilters,
  type SimplifyEntry,
  type VanshEntry,
} from "./github-feed-entry";

function toPostedAt(dateSeconds: number | undefined): string | null {
  if (!dateSeconds) return null;
  return new Date(dateSeconds * 1000).toISOString();
}

function normalizeEntry(
  entry: { company_name: string; title: string; url: string; locations?: string[]; date_posted?: number },
  raw: unknown
): NormalizedPosting {
  return {
    source: "github-feed",
    company: entry.company_name,
    // Plain normalizeUrl, not jobIdentityKey: this is the row's stable per-source key, and
    // re-keying it would deactivate and re-insert every posting whose feed URL ends in /apply.
    external_id: normalizeUrl(entry.url),
    title: entry.title,
    location: entry.locations?.join(", ") ?? null,
    department: null,
    url: entry.url,
    posted_at: toPostedAt(entry.date_posted),
    raw,
  };
}

export async function fetchGithubFeedPostings(source: GithubFeedSource): Promise<NormalizedPosting[]> {
  const res = await fetch(source.url, { cache: "no-store" });

  if (!res.ok) {
    throw new Error(`GitHub feed fetch failed for "${source.name}": ${res.status} ${res.statusText}`);
  }

  if (source.schema === "categorized") {
    const entries = (await res.json()) as SimplifyEntry[];
    return entries
      .filter((entry) => passesCategorizedFilters(entry, source.categories, source.excludeAny))
      .map((entry) => normalizeEntry(entry, entry));
  }

  const entries = (await res.json()) as VanshEntry[];
  return entries
    .filter((entry) => passesKeywordFilters(entry, source.requireAllGroups, source.excludeAny))
    .map((entry) => normalizeEntry(entry, entry));
}
