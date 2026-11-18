/** Re-run the eligibility gate over descriptions already cached in the `postings` table.
 *
 * The sync computes `is_eligible` once, at the moment it writes `description_text`, and never
 * revisits a row whose `eligibility_checked_at` is set. That is deliberate — it keeps a
 * schema-wide backfill from blocking every sync — but it means a change to `src/lib/eligibility.ts`
 * has no effect at all on the ~1900 postings already in the table. This script applies the current
 * rules to the stored descriptions, exactly as `scripts/backfill-pay.ts` does for `pay.ts`.
 *
 * It re-evaluates rather than only tightening: a row is patched whenever the stored `is_eligible`
 * disagrees with what the eligibility rules say today, in either direction. The gate is a pure
 * function of the description, so a full re-evaluation is idempotent and a narrowed rule correctly
 * puts a posting back in the feed.
 *
 * Usage:
 *   node --experimental-strip-types scripts/backfill-eligibility.ts           # dry run
 *   node --experimental-strip-types scripts/backfill-eligibility.ts --apply   # writes
 */
import { readFileSync } from "node:fs";
import { detectEligibilitySignals, isEligibleFor, type EligibilitySignals } from "../src/lib/eligibility.ts";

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

// `order=id` is load-bearing: PostgREST gives no stable row order without it, so paging an
// unordered result set silently returns some rows twice and skips others.
const QUERY =
  "postings?is_active=eq.true&description_text=not.is.null" +
  "&order=id&select=id,company,title,is_eligible,requires_clearance,requires_active_clearance,graduate_only,new_grad_only,description_text";

interface Change {
  id: string;
  company: string;
  title: string;
  eligible: boolean;
  reason: string;
  signals: EligibilitySignals;
}

const changes: Change[] = [];
let scanned = 0;

for (let offset = 0; ; offset += PAGE) {
  const res = await fetch(`${URL_BASE}/rest/v1/${QUERY}`, {
    headers: { ...auth, Range: `${offset}-${offset + PAGE - 1}` },
  });
  if (!res.ok) throw new Error(`fetch failed: ${res.status} ${await res.text()}`);
  const rows = (await res.json()) as {
    id: string; company: string; title: string; is_eligible: boolean;
    requires_clearance: boolean | null; requires_active_clearance: boolean | null; graduate_only: boolean | null; new_grad_only: boolean | null;
    description_text: string | null;
  }[];
  if (rows.length === 0) break;
  scanned += rows.length;

  for (const row of rows) {
    const signals = detectEligibilitySignals(row.description_text, row.title);
    const verdict = isEligibleFor(signals);

    // Migration 0008 added the three signal columns and could only backfill the rows whose old
    // verdict was `true` (those tripped nothing, so all three are false). A row that was marked
    // ineligible tripped exactly one rule, but which one was never stored — so a row whose
    // signals are still null needs rewriting even when its verdict is unchanged.
    const signalsMissing =
      row.requires_clearance === null || row.requires_active_clearance === null || row.graduate_only === null || row.new_grad_only === null;
    const signalsChanged =
      row.requires_clearance !== signals.requiresClearance ||
      row.requires_active_clearance !== signals.requiresActiveClearance ||
      row.graduate_only !== signals.graduateOnly ||
      row.new_grad_only !== signals.newGradOnly;

    if (verdict.eligible === row.is_eligible && !signalsMissing && !signalsChanged) continue;

    changes.push({
      id: row.id,
      company: row.company,
      title: row.title,
      eligible: verdict.eligible,
      reason: verdict.reason ?? "now passes the gate",
      signals,
    });
  }
  if (rows.length < PAGE) break;
}

// Defence in depth against a paging overlap: never PATCH the same row twice.
const byId = new Map(changes.map((c) => [c.id, c]));
changes.length = 0;
changes.push(...byId.values());

const excluded = changes.filter((c) => !c.eligible);
const restored = changes.filter((c) => c.eligible);

console.log(`scanned ${scanned} active postings with a cached description`);
console.log(`newly excluded: ${excluded.length}   restored to the feed: ${restored.length}`);

for (const c of excluded) {
  console.log(`  - ${c.company.slice(0, 28).padEnd(28)} ${c.title.slice(0, 52).padEnd(52)} ${c.reason}`);
}
for (const c of restored) {
  console.log(`  + ${c.company.slice(0, 28).padEnd(28)} ${c.title.slice(0, 52)}`);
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
        body: JSON.stringify({
          is_eligible: c.eligible,
          requires_clearance: c.signals.requiresClearance,
          requires_active_clearance: c.signals.requiresActiveClearance,
          graduate_only: c.signals.graduateOnly,
          new_grad_only: c.signals.newGradOnly,
          eligibility_checked_at: new Date().toISOString(),
        }),
      });
      if (res.ok) written++;
      else console.error(`  failed ${c.id}: ${res.status} ${await res.text()}`);
    })
  );
}
console.log(`\nwrote ${written} rows`);
