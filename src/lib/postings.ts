import type { Posting } from "@/types/database";

export interface NormalizedPosting {
  source: "greenhouse" | "lever" | "github-feed" | "workday" | "avature";
  company: string;
  external_id: string;
  title: string;
  location: string | null;
  department: string | null;
  url: string;
  posted_at: string | null;
  raw: unknown;
}

/** Strips query string, hash, and trailing slash so the same job listed under different tracking params/across sources collides. */
export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    let normalized = parsed.toString();
    if (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
    return normalized;
  } catch {
    return url.trim();
  }
}

/** Cross-source identity for a single job. The aggregator feeds link to a board's *apply* page
 * while the direct ATS adapters link to the posting itself, so the same Lever job arrives as
 * `.../<uuid>` from lever.ts and `.../<uuid>/apply` from a GitHub feed; the trailing segment has
 * to come off before the two can be recognised as one job.
 *
 * Workday splits the same job the other way, on a locale segment. `workday.ts` builds its URLs
 * with the tenant's own `/en-US/` prefix while the GitHub feeds carry the same requisition with
 * no locale at all:
 *
 *     workday      .../en-US/AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482
 *     github-feed  .../AcxiomUSA/job/RemoteHomebased/Intern---Data-Engineer_JR014482
 *
 * Those are one requisition, and because the feeds reword the title ("Data Engineer Intern")
 * nothing downstream catches it either — both rows reach the feed and read as two openings. It
 * accounted for 476 duplicate rows across 133 companies, about 5% of the active feed.
 *
 * The segment is only ever stripped directly after the host, which is where every one of the
 * 6,300 locale segments in the data sits; a locale-shaped segment deeper in a path would be part
 * of the job's own URL, so matching one anywhere risks collapsing two real postings.
 *
 * Deliberately separate from `normalizeUrl`, which also generates github-feed's `external_id`
 * and therefore has to stay stable — folding either rule in would re-key existing rows, resetting
 * their `first_seen_at` (and so their apparent posted date) for a purely cosmetic gain. */
export function jobIdentityKey(url: string): string {
  return normalizeUrl(url)
    .replace(/^(https?:\/\/[^/]+)\/[a-z]{2}-[a-z]{2}(?=\/)/i, "$1")
    .replace(/\/(apply|application)$/i, "");
}

/** The three columns dedupe actually reads. Spelled out so `loadVisiblePostings` can hand over a
 * row projected to the display columns rather than a whole `Posting` — see the note there about
 * `select("*")` moving 66 MB per page load. */
export type DedupableRow = Pick<Posting, "url" | "source" | "posted_at">;

/** Keeps one row per job, preferring a direct-source (greenhouse/lever) row over an aggregator (github-feed) row. */
export function dedupePostings<T extends DedupableRow>(postings: T[]): T[] {
  const bySourcePriority = (posting: T) => (posting.source === "github-feed" ? 1 : 0);

  const byUrl = new Map<string, T>();
  for (const posting of postings) {
    const key = jobIdentityKey(posting.url);
    const existing = byUrl.get(key);
    if (!existing || bySourcePriority(posting) < bySourcePriority(existing)) {
      byUrl.set(key, posting);
    }
  }

  return [...byUrl.values()].sort((a, b) => {
    const aTime = a.posted_at ? new Date(a.posted_at).getTime() : 0;
    const bTime = b.posted_at ? new Date(b.posted_at).getTime() : 0;
    return bTime - aTime;
  });
}
