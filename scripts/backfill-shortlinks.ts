/** Resolve the vanshb03 shortlinks already stored in `postings.url` and `applications.job_url`.
 *
 * Since about 2026-10-25 the vanshb03 feed has shipped every job as `https://go.vansh.nyc/<code>`.
 * Duplicate removal and the already-applied filter both identify a job by its URL, so a stored
 * shortlink matches nothing: on 2026-12-07 a fifth of the active feed was shortlink rows, most of
 * them second copies of jobs already listed, and some were jobs the owner had already applied to.
 * Ingestion now resolves new links (`src/lib/feed-shortlinks.ts`), and a full sync resolves the
 * links still on the feed a budgeted batch at a time. This script does all of them at once,
 * including the rows the feed has since dropped and the applications logged against a shortlink,
 * which nothing else revisits.
 *
 * What it writes, and what it leaves alone:
 *   - `postings.url` becomes the destination. `external_id` keeps the shortlink, so each row keeps
 *     its identity and its `first_seen_at`. `posted_at` is not in the payload, and migration 0015's
 *     trigger would refuse to move it later regardless.
 *   - `applications.job_url` becomes the destination, so the application hides every row for the
 *     job, not only the one it was logged against. Its `updated_at` trigger moves; nothing reads it.
 *   - A link the shortener does not resolve keeps its shortlink and is listed below.
 *   - Each write is conditional on the column still holding the shortlink, so a sync that resolved
 *     the row in the meantime is never overwritten.
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-shortlinks.ts           # dry run
 *   node --experimental-strip-types scripts/backfill-shortlinks.ts --apply   # writes
 */
import { readFileSync } from "node:fs";
import { fetchAllRows, type PageResult } from "../src/lib/paginate.ts";
import { mapWithConcurrency } from "../src/lib/concurrency.ts";
import { isShortlink, resolveShortlinks, SHORTLINK_HOSTS } from "../src/lib/shortlinks.ts";
import { jobIdentityKey } from "../src/lib/postings.ts";

const APPLY = process.argv.includes("--apply");
const RESOLVE_CONCURRENCY = 8;
const WRITE_CONCURRENCY = 10;

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    })
);

const URL_BASE = env.SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_BASE || !KEY) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing from .env.local");
const auth = { apikey: KEY, Authorization: `Bearer ${KEY}` };

/** Every page of a PostgREST query, through `paginate.ts` (invariant 6). Every query below orders
 * by `id`, the primary key, so the pages cut in the same place on every request. */
async function readAll<T>(query: string): Promise<T[]> {
  const { data, error } = await fetchAllRows<T>(async (from, to): Promise<PageResult<T>> => {
    const res = await fetch(`${URL_BASE}/rest/v1/${query}`, { headers: { ...auth, Range: `${from}-${to}` } });
    if (!res.ok) return { data: null, error: { message: `${res.status} ${await res.text()}` } };
    return { data: (await res.json()) as T[], error: null };
  });
  if (error) throw new Error(`read failed for ${query.split("?")[0]}: ${error.message}`);
  return data ?? [];
}

/** PostgREST `or` filter matching a column against every shortener host. The pattern is quoted
 * because `:` is reserved inside `or=(...)`. */
const shortlinkFilter = (column: string) =>
  `or=(${[...SHORTLINK_HOSTS].map((host) => `${column}.like."https://${host}/*"`).join(",")})`;

type PostingRow = { id: string; company: string; title: string; url: string; external_id: string; is_active: boolean };
type ApplicationRow = { id: string; company: string; role_title: string; job_url: string; posting_id: string | null };

const postings = await readAll<PostingRow>(
  `postings?${shortlinkFilter("url")}&order=id&select=id,company,title,url,external_id,is_active`
);
const applications = (
  await readAll<ApplicationRow>(`applications?${shortlinkFilter("job_url")}&order=id&select=id,company,role_title,job_url,posting_id`)
).filter((row) => isShortlink(row.job_url));

// Links some row already resolved — a sync since deploy, or an earlier partial run — cost nothing.
const storedResolved = await readAll<{ external_id: string; url: string }>(
  `postings?${shortlinkFilter("external_id")}&order=id&select=external_id,url`
);
const known = new Map<string, string>();
for (const row of storedResolved) if (!isShortlink(row.url)) known.set(row.external_id, row.url);

const links = [...new Set([...postings.map((p) => p.url), ...applications.map((a) => a.job_url)])];
const toResolve = links.filter((link) => !known.has(link));
console.log(`resolving ${toResolve.length} of ${links.length} distinct shortlinks (${links.length - toResolve.length} already known)...`);
const outcome = await resolveShortlinks(toResolve, { concurrency: RESOLVE_CONCURRENCY });
const destinationOf = (link: string) => known.get(link) ?? outcome.resolved.get(link);

const postingChanges = postings.flatMap((p) => {
  const to = destinationOf(p.url);
  return to ? [{ ...p, to }] : [];
});
const applicationChanges = applications.flatMap((a) => {
  const to = destinationOf(a.job_url);
  return to ? [{ ...a, to }] : [];
});

// What the rewrite does to the feed: how many active shortlink rows turn out to be a job some other
// active row already carries, which dedupe will now fold away.
const active = await readAll<{ id: string; url: string }>("postings?is_active=eq.true&order=id&select=id,url");
const rewritten = new Map(postingChanges.map((c) => [c.id, c.to]));
const keyCounts = new Map<string, number>();
for (const row of active) {
  const key = jobIdentityKey(rewritten.get(row.id) ?? row.url);
  keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
}
const activeChanges = postingChanges.filter((c) => c.is_active);
const nowDuplicates = activeChanges.filter((c) => (keyCounts.get(jobIdentityKey(c.to)) ?? 0) > 1).length;
const activeKeys = new Set(active.map((row) => jobIdentityKey(rewritten.get(row.id) ?? row.url)));
const applicationsNowMatching = applicationChanges.filter((a) => activeKeys.has(jobIdentityKey(a.to))).length;

const activeCount = postings.filter((p) => p.is_active).length;
console.log(`\npostings with a shortlink url: ${postings.length} (${activeCount} active, ${postings.length - activeCount} inactive)`);
console.log(`  would rewrite: ${postingChanges.length} (${activeChanges.length} active)`);
console.log(`  active rows that then share a job with another active row: ${nowDuplicates}`);
console.log(`applications with a shortlink job_url: ${applications.length}`);
console.log(`  would rewrite: ${applicationChanges.length}`);
console.log(`  whose job is then recognised on an active posting row: ${applicationsNowMatching}`);
console.log(`links the shortener did not resolve (kept as they are): ${outcome.failed.length}`);
for (const link of outcome.failed.slice(0, 20)) console.log(`  ${link}`);

console.log("\nsample:");
for (const c of postingChanges.slice(0, 8)) {
  console.log(`  ${c.company.slice(0, 22).padEnd(22)} ${c.url.padEnd(26)} -> ${c.to.slice(0, 90)}`);
}
for (const a of applicationChanges.slice(0, 4)) {
  console.log(`  [application] ${a.company.slice(0, 22).padEnd(22)} ${a.job_url.padEnd(26)} -> ${a.to.slice(0, 90)}`);
}

if (!APPLY) {
  console.log(
    `\nDRY RUN — nothing written. Re-run with --apply to write ${postingChanges.length} postings and ${applicationChanges.length} applications.`
  );
  process.exit(0);
}

/** PATCHes one row, only while `column` still holds `from`. Returns whether a row changed. */
async function rewrite(table: string, id: string, column: string, from: string, to: string): Promise<boolean> {
  const res = await fetch(
    `${URL_BASE}/rest/v1/${table}?id=eq.${id}&${column}=eq.${encodeURIComponent(from)}&select=id`,
    {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ [column]: to }),
    }
  );
  if (!res.ok) {
    console.error(`  failed ${table} ${id}: ${res.status} ${await res.text()}`);
    return false;
  }
  return ((await res.json()) as unknown[]).length > 0;
}

const postingWrites = await mapWithConcurrency(postingChanges, WRITE_CONCURRENCY, (c) => rewrite("postings", c.id, "url", c.url, c.to));
const applicationWrites = await mapWithConcurrency(applicationChanges, WRITE_CONCURRENCY, (a) =>
  rewrite("applications", a.id, "job_url", a.job_url, a.to)
);
console.log(
  `\nwrote ${postingWrites.filter(Boolean).length} postings and ${applicationWrites.filter(Boolean).length} applications` +
    " (a row already resolved by a sync in the meantime is skipped, not counted)"
);
