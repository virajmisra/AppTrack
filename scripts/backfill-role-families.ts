/** Re-run the role-family taxonomy over descriptions already cached in the `postings` table and
 * write the answer to `role_family_ids`.
 *
 * Migration 0016 moved the role-family match from read time to sync time, because re-reading
 * `description_text` on every page load was 97% of this project's Supabase egress — 8,668 kB per
 * Postings render against 249 kB for every other column combined. `enrichEligibility` computes the
 * match at the moment it writes the description, so new postings need nothing from this script.
 *
 * It exists for two cases, and the second is the standing one:
 *
 *   1. The ~10,000 rows enriched *before* the column existed, which carry null and are therefore
 *      matched on their title alone until this runs.
 *   2. Any edit to `role-families.json`. A row whose description is already cached is never
 *      re-enriched (`eligibility_checked_at` is set), so an edited taxonomy changes nothing on its
 *      own — exactly the reason `backfill-pay.ts` and `backfill-eligibility.ts` exist. Run
 *      `scripts/audit-role-families.ts` to check the edit against real titles, then run this.
 *
 * It re-evaluates in both directions: a widened family claims postings it did not have, and a
 * narrowed one gives them back. Rows with no cached description are matched on the title, which is
 * all the taxonomy can do for them and is what a reader would have fallen back to anyway.
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-role-families.ts           # dry run
 *   node --experimental-strip-types scripts/backfill-role-families.ts --apply   # writes
 */
import { readFileSync } from "node:fs";
import { parseRoleFamilies, matchingRoleFamilyIds } from "../src/lib/role-families.ts";

const APPLY = process.argv.includes("--apply");
const PAGE = 200;
const CONCURRENCY = 10;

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

const families = parseRoleFamilies(
  JSON.parse(readFileSync(new URL("../role-families.json", import.meta.url), "utf8"))
);
if (families.length === 0) throw new Error("role-families.json parsed to no families — refusing to blank every row");
console.log(`taxonomy: ${families.map((f) => f.id).join(", ")}`);

// `order=id` is load-bearing: PostgREST gives no stable row order without it, so paging an
// unordered result set silently returns some rows twice and skips others. Same trap as the
// unranged 1000-row cap that scripts/db.sh exists to work around.
const QUERY = "postings?is_active=eq.true&order=id&select=id,company,title,description_text,role_family_ids";

/** Same ids in the same order = nothing to write. `matchingRoleFamilyIds` returns taxonomy order
 * and so does every value this script has written, so a positional compare is exact. A null
 * `role_family_ids` never compares equal, which is what pulls the pre-0016 rows in. */
function unchanged(before: string[] | null, after: string[]): boolean {
  return before != null && before.length === after.length && before.every((id, i) => id === after[i]);
}

const changes: { id: string; company: string; title: string; before: string[] | null; after: string[] }[] = [];
let scanned = 0;
let withDescription = 0;

for (let offset = 0; ; offset += PAGE) {
  const res = await fetch(`${URL_BASE}/rest/v1/${QUERY}`, {
    headers: { ...auth, Range: `${offset}-${offset + PAGE - 1}` },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status} ${await res.text()}`);
  const rows = (await res.json()) as {
    id: string; company: string; title: string; description_text: string | null; role_family_ids: string[] | null;
  }[];
  if (rows.length === 0) break;
  scanned += rows.length;

  for (const row of rows) {
    if (row.description_text) withDescription++;
    const after = matchingRoleFamilyIds(row.title, row.description_text, families);
    if (!unchanged(row.role_family_ids, after)) {
      changes.push({ id: row.id, company: row.company, title: row.title, before: row.role_family_ids, after });
    }
  }
  if (rows.length < PAGE) break;
}

// Defence in depth against a paging overlap: never PATCH the same row twice.
const byId = new Map(changes.map((c) => [c.id, c]));
changes.length = 0;
changes.push(...byId.values());

const label = (ids: string[] | null) => (ids === null ? "(unset)" : ids.length === 0 ? "(none)" : ids.join("+"));
const perFamily = new Map<string, number>();
for (const change of changes) for (const id of change.after) perFamily.set(id, (perFamily.get(id) ?? 0) + 1);

console.log(`scanned ${scanned} active postings (${withDescription} with a cached description)`);
console.log(`${changes.length} rows would change`);
console.log(`  losing every family: ${changes.filter((c) => c.after.length === 0).length}`);
for (const [id, count] of [...perFamily].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${id.padEnd(14)} ${count}`);
}
console.log("\nsample:");
for (const c of changes.slice(0, 15)) {
  console.log(`  ${c.company.slice(0, 20).padEnd(20)} ${label(c.before).padEnd(22)} -> ${label(c.after).padEnd(22)} ${c.title.slice(0, 40)}`);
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
        body: JSON.stringify({ role_family_ids: c.after }),
      });
      if (res.ok) written++;
      else console.error(`  failed ${c.id}: ${res.status} ${await res.text()}`);
    })
  );
}
console.log(`\nwrote ${written} rows`);
