/** Re-read the employer's own publication date from descriptions already cached in `postings`.
 *
 * The sync's enrichment pass reads `datePosted` at the same moment it writes `description_text`,
 * so new postings need nothing from this script. It exists for rows enriched before that read was
 * added — and for re-running if `extractCompanyPostedAt` is ever widened, since a posting whose
 * description is already stored will never be re-enriched (`eligibility_checked_at` is set).
 *
 * Only rows whose company date is earlier than the stored `posted_at` are written. Migration
 * `0015`'s trigger would refuse a later one anyway; filtering here keeps the dry run honest about
 * what will actually change.
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-posted-at.ts           # dry run, prints a sample
 *   node --experimental-strip-types scripts/backfill-posted-at.ts --apply   # writes
 */
import { readFileSync } from "node:fs";
import { extractCompanyPostedAt } from "../src/lib/posted-date.ts";

const APPLY = process.argv.includes("--apply");
const PAGE = 200;
const CONCURRENCY = 10;
const DAY = 24 * 60 * 60 * 1000;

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

// Only rows that carry structured data at all — keeps the description pull down. `order=id` is
// load-bearing: PostgREST gives no stable row order without it, so paging an unordered result set
// silently returns some rows twice and skips others.
const QUERY =
  "postings?is_active=eq.true&description_text=like.*datePosted*" +
  "&order=id&select=id,company,title,posted_at,is_eligible,description_text";

type Change = { id: string; company: string; title: string; from: string | null; to: string; eligible: boolean | null };
const changes: Change[] = [];
let scanned = 0;
const now = new Date();

for (let offset = 0; ; offset += PAGE) {
  const res = await fetch(`${URL_BASE}/rest/v1/${QUERY}`, {
    headers: { ...auth, Range: `${offset}-${offset + PAGE - 1}` },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status} ${await res.text()}`);
  const rows = (await res.json()) as {
    id: string; company: string; title: string; posted_at: string | null; is_eligible: boolean | null; description_text: string | null;
  }[];
  if (rows.length === 0) break;
  scanned += rows.length;

  for (const row of rows) {
    const companyDate = extractCompanyPostedAt(row.description_text, now);
    if (!companyDate) continue;
    if (row.posted_at && Date.parse(companyDate) >= Date.parse(row.posted_at)) continue;
    changes.push({ id: row.id, company: row.company, title: row.title, from: row.posted_at, to: companyDate, eligible: row.is_eligible });
  }
  if (rows.length < PAGE) break;
}

// Defence in depth against a paging overlap: never PATCH the same row twice.
const byId = new Map(changes.map((c) => [c.id, c]));
changes.length = 0;
changes.push(...byId.values());

const lagDays = (c: Change) => (c.from ? Math.round((Date.parse(c.from) - Date.parse(c.to)) / DAY) : Infinity);
const cutoff = now.getTime() - 30 * DAY;
const leavingWindow = changes.filter(
  (c) => c.eligible && c.from && Date.parse(c.from) >= cutoff && Date.parse(c.to) < cutoff
);

console.log(`scanned ${scanned} active postings with structured data`);
console.log(`company date is earlier than the stored one for ${changes.length}`);
console.log(`  ...by 3+ days: ${changes.filter((c) => lagDays(c) >= 3).length}`);
console.log(`  ...eligible postings that leave the 30-day window: ${leavingWindow.length}`);
console.log("\nlargest corrections:");
for (const c of [...changes].sort((a, b) => lagDays(b) - lagDays(a)).slice(0, 15)) {
  console.log(
    `  ${c.company.slice(0, 22).padEnd(22)} ${String(c.from).slice(0, 10)} -> ${c.to.slice(0, 10)}  ${c.title.slice(0, 44)}`
  );
}

if (!APPLY) {
  console.log(`\nDRY RUN — nothing written. Re-run with --apply to write ${changes.length} rows.`);
  process.exit(0);
}

let written = 0;
for (let i = 0; i < changes.length; i += CONCURRENCY) {
  await Promise.all(
    changes.slice(i, i + CONCURRENCY).map(async (c) => {
      const res = await fetch(`${URL_BASE}/rest/v1/postings?id=eq.${c.id}`, {
        method: "PATCH",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ posted_at: c.to }),
      });
      if (res.ok) written++;
      else console.error(`  failed ${c.id}: ${res.status} ${await res.text()}`);
    })
  );
}
console.log(`\nwrote ${written} rows`);
