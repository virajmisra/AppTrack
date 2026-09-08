/** Company-name normalization, kept in its own module because both the server-only config
 * loaders (`target-companies.ts`, `company-tier.ts`) and the pure, unit-tested research
 * resolution (`company-research.ts`) need it. Importing it from `target-companies.ts` would drag
 * `server-only` — which throws when it isn't resolved through the `react-server` condition, as
 * under `node --test` — into the test run. */

/** Generic corporate-suffix/filler words stripped after tokenizing, so e.g. "Amazon.com, Inc."
 * and "Amazon" reduce to the same key. */
const GENERIC_SUFFIX_WORDS = new Set([
  "inc", "llc", "corp", "corporation", "co", "ltd", "plc", "the", "llp",
]);

/** Lowercases, strips a trailing parenthetical annotation (e.g. "Hewlett Packard (HP)" or
 * "Occidental Petroleum Corporation (Oxy)" — common on github-feed postings that append a
 * ticker/abbreviation), replaces punctuation that varies across sources (periods, commas,
 * ampersands) with spaces, collapses whitespace, and drops generic corporate-suffix words. Used
 * for exact Set-membership matching — deliberately not substring matching, since that would
 * produce false positives (e.g. "Meta" inside "Metabase"). */
export function normalizeCompanyName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/[.,&]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned
    .split(" ")
    .filter((word) => word.length > 0 && !GENERIC_SUFFIX_WORDS.has(word))
    .join(" ");
}
