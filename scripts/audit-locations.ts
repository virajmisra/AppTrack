/** Audits how the display-layer US-work-authorization rule treats the locations a source actually
 * produces, so a newly added board can be checked for foreign postings leaking into the feed.
 *
 * This exists because the Workday adapter surfaced a failure the other adapters never could: those
 * boards write "Toronto, ON, Canada", which `isNonUsOnlyLocation` reads correctly, while a global
 * Workday employer writes a bare site code — "MADRID GENERAL OFFICE", "IRAPUATO PLANT",
 * "Suzhou, Jiangsu". Those name no country, so the rule keeps them (unverifiable is never treated
 * as disqualified) and ~50 non-US postings reached the feed unnoticed. Run this after adding any
 * board, especially a multinational one.
 *
 * Usage:
 *   ./scripts/db.sh 'postings?select=company,title,location&source=eq.workday&is_active=eq.true' > /tmp/rows.json
 *   node --experimental-strip-types scripts/audit-locations.ts /tmp/rows.json
 *
 * Reads rows from the file named on the command line, or from stdin when none is given.
 */
import { readFileSync } from "node:fs";
import { isNonUsOnlyLocation } from "../src/lib/work-location.ts";

interface Row {
  company: string;
  title?: string;
  location: string | null;
}

const source = process.argv[2] ?? 0; // 0 = stdin
const rows = JSON.parse(readFileSync(source, "utf-8")) as Row[];

const noLocation = rows.filter((r) => !r.location);
const located = rows.filter((r) => r.location);
const dropped = located.filter((r) => isNonUsOnlyLocation(r.location));
const kept = located.filter((r) => !isNonUsOnlyLocation(r.location));

console.log(`rows:          ${rows.length}`);
console.log(`  dropped:     ${dropped.length}`);
console.log(`  kept:        ${kept.length}`);
console.log(`  no location: ${noLocation.length}  (kept — unverifiable is never disqualified)`);

/** Any US state code, or the country spelled out. A kept location containing one of these is
 * settled; the rest are what a human needs to read. Deliberately crude — this is a worklist
 * generator, not a second copy of the rule. */
const US_SIGNAL =
  /\b(A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[DLNA]|K[SY]|LA|M[EDAINSOT]|N[EVHJMYCD]|OH|OK|OR|P[AR]|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])\b|\b(usa|u\.s\.a|united states)\b/i;

const unexplained = new Map<string, string>();
for (const r of kept) {
  if (US_SIGNAL.test(r.location!)) continue;
  if (!unexplained.has(r.location!)) unexplained.set(r.location!, r.company);
}

console.log(`\nkept locations naming no recognisable US state — read these for foreign places: ${unexplained.size}`);
for (const [location, company] of [...unexplained].sort((a, b) => a[0].localeCompare(b[0]))) {
  console.log(`   ${company.padEnd(20)} ${location}`);
}

const byCompany = new Map<string, number>();
for (const r of noLocation) byCompany.set(r.company, (byCompany.get(r.company) ?? 0) + 1);
if (byCompany.size > 0) {
  console.log(`\nrows with no location at all, by company (Workday reports "5 Locations" for a`);
  console.log(`multi-site requisition, which names nowhere and is stored as null):`);
  for (const [company, n] of [...byCompany].sort((a, b) => b[1] - a[1])) {
    console.log(`   ${company.padEnd(20)} ${n}`);
  }
}
