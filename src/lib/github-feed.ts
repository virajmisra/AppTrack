import "server-only";
import type { GithubFeedSource } from "./sources";
import type { NormalizedPosting } from "./postings";
import { normalizeUrl } from "./postings";
import {
  parseSpeedyApplyMarkdown,
  parseZshahFeed,
  passesCategorizedFilters,
  passesKeywordFilters,
  passesParsedFilters,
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

function parseFeed(source: GithubFeedSource, body: unknown): NormalizedPosting[] {
  if (source.schema === "zshah-json" || source.schema === "speedyapply-markdown") {
    const entries =
      source.schema === "zshah-json" ? parseZshahFeed(body) : parseSpeedyApplyMarkdown(String(body ?? ""));
    return entries
      .filter((entry) => passesParsedFilters(entry, source.requireAllGroups, source.excludeAny))
      .map((entry) => normalizeEntry(entry, entry));
  }
  if (source.schema === "categorized") {
    return (body as SimplifyEntry[])
      .filter((entry) => passesCategorizedFilters(entry, source.categories, source.excludeAny))
      .map((entry) => normalizeEntry(entry, entry));
  }
  return (body as VanshEntry[])
    .filter((entry) => passesKeywordFilters(entry, source.requireAllGroups, source.excludeAny))
    .map((entry) => normalizeEntry(entry, entry));
}

export async function fetchGithubFeedPostings(source: GithubFeedSource): Promise<NormalizedPosting[]> {
  const res = await fetch(source.url, { cache: "no-store" });

  if (!res.ok) {
    throw new Error(`GitHub feed fetch failed for "${source.name}": ${res.status} ${res.statusText}`);
  }

  return parseFeed(source, await readBody(source, res));
}

/** The markdown list is text; every other feed is JSON. */
async function readBody(source: GithubFeedSource, res: Response): Promise<unknown> {
  return source.schema === "speedyapply-markdown" ? res.text() : res.json();
}

/** The feed poll's read (`feed-poll.ts`): a conditional GET, so an unchanged feed costs a `304`
 * and no body.
 *
 * The Simplify `listings.json` is about 13 MB, and the raw-content host honours `If-None-Match`
 * against the ETag it serves. Polling every ten minutes is cheap only because most polls come back
 * `304`. `postings` is null exactly when the feed has not changed since `etag`. */
export async function fetchGithubFeedIfChanged(
  source: GithubFeedSource,
  etag: string | null
): Promise<{ postings: NormalizedPosting[] | null; etag: string | null }> {
  const res = await fetch(source.url, {
    cache: "no-store",
    headers: etag ? { "If-None-Match": etag } : {},
  });

  if (res.status === 304) return { postings: null, etag };
  if (!res.ok) {
    throw new Error(`GitHub feed fetch failed for "${source.name}": ${res.status} ${res.statusText}`);
  }

  return { postings: parseFeed(source, await readBody(source, res)), etag: res.headers.get("etag") };
}
