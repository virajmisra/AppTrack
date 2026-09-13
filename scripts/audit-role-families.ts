/** Reports how the role-family taxonomy classifies the real corpus: how many postings each family
 * claims, how many nothing claims, and a sample of each — so a new or edited family in
 * `role-families.json` can be checked against real titles instead of imagined ones.
 *
 * Usage:
 *   ./scripts/db.sh 'postings?select=title,company,description_text&is_active=eq.true&is_eligible=eq.true' > /tmp/rows.json
 *   node --experimental-strip-types scripts/audit-role-families.ts /tmp/rows.json
 */
import { readFileSync } from "node:fs";
import { matchesRoleFamily, parseRoleFamilies } from "../src/lib/role-families.ts";

interface Row {
  title: string;
  company: string;
  description_text: string | null;
}

const rows = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf-8")) as Row[];
const families = parseRoleFamilies(JSON.parse(readFileSync("role-families.json", "utf-8")));

console.log(`postings: ${rows.length}\n`);

const claimedBy = new Map<Row, string[]>();
for (const row of rows) {
  const hits = families.filter((f) => matchesRoleFamily(row.title, row.description_text, f)).map((f) => f.id);
  claimedBy.set(row, hits);
}

console.log(`${"family".padEnd(16)}${"claimed".padStart(9)}${"title-only".padStart(12)}`);
for (const family of families) {
  const claimed = rows.filter((r) => claimedBy.get(r)!.includes(family.id));
  const titleOnly = claimed.filter((r) => matchesRoleFamily(r.title, null, family));
  console.log(`${family.id.padEnd(16)}${String(claimed.length).padStart(9)}${String(titleOnly.length).padStart(12)}`);
}

const unclaimed = rows.filter((r) => claimedBy.get(r)!.length === 0);
const multi = rows.filter((r) => claimedBy.get(r)!.length > 1);
console.log(`\nclaimed by no family: ${unclaimed.length}`);
console.log(`claimed by more than one: ${multi.length}  (expected — families overlap by design)`);

for (const family of families) {
  const sample = rows.filter((r) => claimedBy.get(r)!.includes(family.id)).slice(0, 8);
  console.log(`\n--- ${family.id} sample ---`);
  for (const r of sample) console.log(`   ${r.company.padEnd(18)} ${r.title.slice(0, 72)}`);
}

console.log(`\n--- unclaimed sample (candidates for new keywords) ---`);
for (const r of unclaimed.slice(0, 30)) console.log(`   ${r.company.padEnd(18)} ${r.title.slice(0, 72)}`);
