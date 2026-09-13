/** Reports what each role family's feed actually contains, and how much of it is researched.
 *
 * This reproduces the coverage table in `ROLLOUT.md` from the live database, so the effect of
 * widening ingestion can be measured rather than estimated. It runs the same display-layer chain
 * as `loadVisiblePostings()` — eligibility, dedupe, the target-company allowlist, the role-family
 * check, the US-work-authorization rule and the 30-day recency window — but one family at a time,
 * because the question is what a candidate in each field sees.
 *
 * It reads the pure modules directly rather than calling `loadVisiblePostings()`, which imports
 * `server-only` and therefore throws under `node --experimental-strip-types`. That is the same
 * split `audit-role-families.ts` and `audit-locations.ts` already use.
 *
 * Usage:
 *   ./scripts/db.sh 'postings?select=id,company,title,url,source,location,posted_at,first_seen_at,description_text,requires_clearance,graduate_only,new_grad_only&is_active=eq.true' > /tmp/active.json
 *   node --experimental-strip-types scripts/audit-coverage.ts /tmp/active.json
 */
import { readFileSync } from "node:fs";
import { parseRoleFamilies, matchesAnyRoleFamily, type RoleFamily } from "../src/lib/role-families.ts";
import { dedupePostings } from "../src/lib/postings.ts";
import { isEligibleFor, DEFAULT_ELIGIBILITY_PREFERENCES } from "../src/lib/eligibility.ts";
import { isNonUsOnlyLocation } from "../src/lib/work-location.ts";
import { normalizeCompanyName } from "../src/lib/company-name.ts";
import { buildResearchIndex, type CompanyTiersConfig } from "../src/lib/company-research.ts";
import type { Posting } from "../src/types/database.ts";

const MAX_POSTING_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const rows = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf-8")) as Posting[];

const families = parseRoleFamilies(JSON.parse(readFileSync("role-families.json", "utf-8")));

interface TargetCompanyEntry {
  name: string;
  aliases?: string[];
  fields?: string[];
}
const targetConfig = JSON.parse(readFileSync("target-companies.json", "utf-8")) as {
  companies: TargetCompanyEntry[];
};

/** The allowlist as `loadTargetCompanyNames` builds it, narrowed to one family. An entry with no
 * `fields` tag serves every field — see the note in `target-companies.ts`. */
function targetNamesFor(familyId: string | null): Set<string> {
  const names = new Set<string>();
  for (const company of targetConfig.companies) {
    if (familyId && company.fields?.length && !company.fields.includes(familyId)) continue;
    names.add(normalizeCompanyName(company.name));
    for (const alias of company.aliases ?? []) names.add(normalizeCompanyName(alias));
  }
  return names;
}

function readTiers(): CompanyTiersConfig | null {
  for (const file of ["company-tiers.json", "company-tiers.example.json"]) {
    try {
      return JSON.parse(readFileSync(file, "utf-8")) as CompanyTiersConfig;
    } catch {
      // Try the committed stand-in next, exactly as company-tier.ts does.
    }
  }
  return null;
}
const research = buildResearchIndex(readTiers());

const now = Date.now();

// Eligibility runs before dedupe, and the order is load-bearing — see the note in
// visible-postings.ts about an ineligible ATS row displacing an eligible aggregator one.
const eligible = rows.filter(
  (posting) =>
    isEligibleFor(
      {
        requiresClearance: posting.requires_clearance ?? false,
        graduateOnly: posting.graduate_only ?? false,
        newGradOnly: posting.new_grad_only ?? false,
      },
      DEFAULT_ELIGIBILITY_PREFERENCES
    ).eligible
);
const pool = dedupePostings(eligible);

function feedFor(family: RoleFamily | null): Posting[] {
  const targetNames = targetNamesFor(family?.id ?? null);
  const roleFamilies = family ? [family] : families;
  return pool
    .filter((p) => targetNames.has(normalizeCompanyName(p.company)))
    .filter((p) => matchesAnyRoleFamily(p.title, p.description_text, roleFamilies))
    .filter((p) => !isNonUsOnlyLocation(p.location))
    .filter((p) => !p.posted_at || now - new Date(p.posted_at).getTime() <= MAX_POSTING_AGE_MS);
}

function companiesIn(postings: Posting[]): Set<string> {
  return new Set(postings.map((p) => normalizeCompanyName(p.company)));
}

const allFeed = feedFor(null);
const allCompanies = companiesIn(allFeed);

function tiered(companies: Set<string>): number {
  return [...companies].filter((c) => research.get(c)).length;
}
function writtenUp(companies: Set<string>): number {
  return [...companies].filter((c) => research.get(c)?.why).length;
}

console.log(`active postings           ${rows.length}`);
console.log(`pool after eligibility+dedupe ${pool.length}`);
console.log(`visible across all families   ${allFeed.length} postings, ${allCompanies.size} companies`);
console.log(`  carrying a tier             ${tiered(allCompanies)}`);
console.log(`  with their own write-up     ${writtenUp(allCompanies)}`);

console.log(
  `\n${"family".padEnd(14)}${"postings".padStart(10)}${"companies".padStart(11)}${"tiered".padStart(9)}${"write-up".padStart(10)}`
);
for (const family of families) {
  const feed = feedFor(family);
  const companies = companiesIn(feed);
  const t = tiered(companies);
  const w = writtenUp(companies);
  const pct = (n: number) => (companies.size ? ` (${Math.round((n / companies.size) * 100)}%)` : "");
  console.log(
    `${family.id.padEnd(14)}${String(feed.length).padStart(10)}${String(companies.size).padStart(11)}` +
      `${(String(t) + pct(t)).padStart(9)}${(String(w) + pct(w)).padStart(10)}`
  );
}

// Which sources each family's feed actually comes from — the number that says whether widening
// ingestion reached the field it was meant to reach.
console.log(`\n--- postings by source, per family ---`);
for (const family of families) {
  const bySource = new Map<string, number>();
  for (const p of feedFor(family)) bySource.set(p.source, (bySource.get(p.source) ?? 0) + 1);
  const parts = [...bySource.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`);
  console.log(`${family.id.padEnd(14)} ${parts.join(", ") || "(none)"}`);
}

// Companies in a family's feed that nobody has researched — the task-3 gap list.
for (const family of families) {
  const companies = [...companiesIn(feedFor(family))].filter((c) => !research.get(c)).sort();
  console.log(`\n--- ${family.id}: ${companies.length} companies with no tier ---`);
  console.log(companies.slice(0, 40).join(", ") || "(none)");
}
