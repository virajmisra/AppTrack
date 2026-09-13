import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeCompanyName } from "./company-name";

interface TargetCompanyEntry {
  name: string;
  aliases?: string[];
  /** Role families this company is worth applying to, by `role-families.json` id. **Optional, and
   * normally absent — absent means every field.**
   *
   * The list was not bulk-tagged when multi-field support landed, and that is deliberate rather
   * than unfinished. This file answers "is this company worth applying to"; `role-families.json`
   * answers "is this role my discipline", and the two compose. Tagging all 1,061 entries
   * `["software"]` would have been both a large maintenance burden and wrong on the merits —
   * Amazon and Caterpillar hire supply-chain and mechanical interns too, and a software-only tag
   * would have hidden exactly the postings this work exists to surface. A company that genuinely
   * only warrants applying to in one field can carry the tag; nothing else needs it. */
  fields?: string[];
}

interface TargetCompaniesConfig {
  companies: TargetCompanyEntry[];
}

/** Re-exported so the many existing importers keep working unchanged. The implementation moved to
 * the pure `company-name.ts` — see the note there about `server-only` and the test runner. */
export { normalizeCompanyName } from "./company-name";

/** An untagged company is worth applying to in every field — see the note on `fields` above. */
function companyServesFields(company: TargetCompanyEntry, roleFamilyIds: readonly string[] | undefined): boolean {
  if (!roleFamilyIds || !company.fields || company.fields.length === 0) return true;
  return company.fields.some((field) => roleFamilyIds.includes(field));
}

/** `roleFamilyIds` restricts the allowlist to companies tagged for at least one of the candidate's
 * fields. Omit it to get every company, which is what callers outside the Postings pipeline
 * (e.g. the email reconciler, which must recognise a company whatever field it hired for) want. */
export async function loadTargetCompanyNames(roleFamilyIds?: readonly string[]): Promise<Set<string>> {
  const filePath = path.join(process.cwd(), "target-companies.json");
  const raw = await readFile(filePath, "utf-8");
  const parsed = JSON.parse(raw) as Partial<TargetCompaniesConfig>;

  const names = new Set<string>();
  for (const company of parsed.companies ?? []) {
    if (!companyServesFields(company, roleFamilyIds)) continue;
    names.add(normalizeCompanyName(company.name));
    for (const alias of company.aliases ?? []) {
      names.add(normalizeCompanyName(alias));
    }
  }
  return names;
}

export function isTargetCompany(company: string, targetNames: Set<string>): boolean {
  return targetNames.has(normalizeCompanyName(company));
}

/** Maps every normalized target-company name/alias to the canonical display name from
 * target-companies.json, so a company name read out of a confirmation email ("Pwc",
 * "ANALOGDEVICES") can be resolved to the spelling the rest of the app uses ("PricewaterhouseCoopers
 * (PwC)", "Analog Devices"). */
export async function loadCanonicalCompanyNames(): Promise<Map<string, string>> {
  const filePath = path.join(process.cwd(), "target-companies.json");
  const raw = await readFile(filePath, "utf-8");
  const parsed = JSON.parse(raw) as Partial<TargetCompaniesConfig>;

  const canonical = new Map<string, string>();
  for (const company of parsed.companies ?? []) {
    canonical.set(normalizeCompanyName(company.name), company.name);
    for (const alias of company.aliases ?? []) {
      if (!canonical.has(normalizeCompanyName(alias))) {
        canonical.set(normalizeCompanyName(alias), company.name);
      }
    }
  }
  return canonical;
}
