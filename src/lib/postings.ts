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
 * iCIMS splits one requisition across several page shapes, all addressed by the number after
 * `/jobs/`: the shortlink in the vanshb03 feed lands on `/jobs/4966/<title-slug>/job`, an
 * application logged from the same job carries `/jobs/4966/job?mobile=true`, and some feed rows
 * end in `/jobs/<id>/login`. On an `icims.com` host everything after the number is folded away.
 *
 * And `normalizeUrl` drops the whole query string, which is right for tracking params and wrong for
 * the boards that carry the job id *only* there — `stripe.com/jobs/search?gh_jid=…`, Taleo's
 * `jobdetail.ftl?job=…`, SuccessFactors' `career?company=…&career_job_req_id=…`. Stripped, every
 * job on such a board shared one key, so `dedupePostings` kept one of them and an application to
 * any one hid the rest. `identifyingQuery` puts those ids back; see the note there.
 *
 * Deliberately separate from `normalizeUrl`, which also generates github-feed's `external_id`
 * and therefore has to stay stable — folding either rule in would re-key existing rows, resetting
 * their `first_seen_at` (and so their apparent posted date) for a purely cosmetic gain. */
export function jobIdentityKey(url: string): string {
  const base = normalizeUrl(url)
    .replace(/^(https?:\/\/[^/]+)\/[a-z]{2}-[a-z]{2}(?=\/)/i, "$1")
    .replace(/^(https?:\/\/(?:[^/]+\.)?icims\.com)\/jobs\/(\d+)(?:\/.*)?$/i, "$1/jobs/$2/job")
    .replace(/\/(apply|application)$/i, "");
  const query = identifyingQuery(url);
  return query ? `${base}?${query}` : base;
}

/** Query params that name the job itself. Matched case-insensitively: the same board writes both
 * `opportunityId` and `opportunityid`. Each one is in the real data — see `postings.test.ts`. */
const JOB_ID_PARAMS = new Set([
  "gh_jid", // Greenhouse, on an employer's own careers page: stripe.com/jobs/search?gh_jid=
  "ashby_jid", // Ashby, the same way
  "id", // Paycor's JobIntroduction.action?clientId=…&id=…
  "job", // Taleo's jobdetail.ftl?job=
  "jobid", // ADP Workforce Now, Avature, BrassRing
  "job_id",
  "jobcode", // Point72's CSJobDetail?jobCode=
  "opportunityid", // UKG/UltiPro's OpportunityDetail?opportunityId=
  "career_job_req_id", // SuccessFactors
  "showjob", // UKG Ready's .careers?ShowJob=
  "pid", // Eightfold, including Microsoft's careers site
  "req", // HRMDirect's job-opening.php?req=
]);

/** Params that only name a job on one platform, and mean something else (a session token, a
 * referrer id) anywhere else. */
const HOST_SCOPED_JOB_ID_PARAMS: Record<string, RegExp> = {
  token: /(^|\.)greenhouse\.io$/i, // boards.greenhouse.io/embed/job_app?token=
  rid: /(^|\.)taleo\.net$/i, // Taleo Business Edition's viewRequisition?org=…&rid=
};

/** Params that say *whose* board a job id belongs to, on hosts that serve many employers from one
 * path: ADP's `cid`, Paycor's `clientId`, SuccessFactors' `company`, Taleo's `org`, BrassRing's
 * `partnerid` and `siteid`. Kept only alongside a job id, so a campaign `cid` on an ordinary page
 * can never split a job from its own untracked URL. */
const SCOPE_PARAMS = new Set(["cid", "clientid", "company", "org", "partnerid", "siteid"]);

/**
 * The part of a URL's query string that identifies a job, in a stable order, or `""` for none.
 *
 * An allowlist rather than a denylist on purpose. An unknown param is dropped, which is the old
 * behaviour, so the worst a missing entry can do is leave a merge that was already there; a
 * denylist would split one job into two rows every time a feed invented a new tracking param.
 *
 * An id that already appears in the path adds nothing and is dropped, or the Greenhouse adapter's
 * `.../jobs/8208057003?gh_jid=8208057003` would stop matching the feed's `.../jobs/8208057003`.
 * Ids are compared by value, not by name, because one board names the same id twice
 * (`?job_id=5272567007&gh_jid=5272567007`) and another names it once.
 */
function identifyingQuery(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  if (!parsed.search) return "";

  const host = parsed.hostname;
  const path = safeDecode(parsed.pathname);
  const ids = new Set<string>();
  const scope = new Map<string, string>();
  for (const [rawName, rawValue] of parsed.searchParams) {
    const name = rawName.toLowerCase();
    const value = rawValue.trim();
    if (!value) continue;
    const isJobId = JOB_ID_PARAMS.has(name) || HOST_SCOPED_JOB_ID_PARAMS[name]?.test(host) === true;
    if (isJobId) {
      if (!appearsInPath(path, value)) ids.add(value);
    } else if (SCOPE_PARAMS.has(name) && !scope.has(name)) {
      scope.set(name, value);
    }
  }
  if (ids.size === 0) return "";

  const entries: [string, string][] = [
    ...[...scope.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ...[...ids].sort().map((id): [string, string] => ["id", id]),
  ];
  return new URLSearchParams(entries).toString();
}

/** Whether `value` is a whole token of the path: bounded by the ends or by non-alphanumerics, so
 * `8072713` is in `/jobs/8072713` and a UUID is in `..._404bb82e-37f3-…`, but `12` is not in
 * `/jobs/8123`. */
function appearsInPath(path: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i").test(path);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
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

/** The earliest `first_seen_at`, in epoch ms, of any row carrying each job identity — what
 * `dedupePostings` throws away when it keeps one row per job. The alert step needs it: the survivor
 * of a job listed twice can be the newer row, and only this says the job itself is not new. */
export function earliestSeenByIdentity(rows: readonly { url: string; first_seen_at: string }[]): Map<string, number> {
  const earliest = new Map<string, number>();
  for (const row of rows) {
    const key = jobIdentityKey(row.url);
    const seen = new Date(row.first_seen_at).getTime();
    if (Number.isNaN(seen)) continue;
    const existing = earliest.get(key);
    if (existing === undefined || seen < existing) earliest.set(key, seen);
  }
  return earliest;
}
