// Explicit `.ts` extension for the same reason `posting-filters.ts` carries one: this module runs
// under `node --test`, whose ESM resolver won't guess it.
import { titleMatchesFilters } from "./keyword-filter.ts";

/** The pure half of the role-family taxonomy — schema, parsing and matching. `load-role-families.ts`
 * keeps the `server-only` file read on top of it, the same split as `top-picks.ts` /
 * `load-top-picks.ts` and `company-research.ts` / `company-tier.ts`, so the tests can reach this
 * without `node --test` choking on `server-only`.
 *
 * This replaces the four keyword lists that used to be hardcoded in `posting-fit.ts`. They encoded
 * one candidate's field — "a resume with real SWE full-stack and AI/LLM/data pipeline experience
 * but no PM/design background" — which was correct while the tracker served one software
 * candidate and wrong the moment it had to serve a mechanical-engineering or supply-chain one.
 * The lists themselves survive intact as the `software` family. */

export interface RoleFamily {
  id: string;
  label: string;
  titleInclude: string[];
  titleExclude: string[];
  descriptionInclude: string[];
  descriptionExclude: string[];
}

interface RawFamily {
  id?: unknown;
  label?: unknown;
  titleInclude?: unknown;
  titleExclude?: unknown;
  descriptionInclude?: unknown;
  descriptionExclude?: unknown;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

/** `titleMatchesFilters` matches on word boundaries, so "packaging engineer" does not match
 * "Packaging Engineering Intern" — the boundary after "engineer" fails against the "i". Job titles
 * use the two forms interchangeably ("Mechanical Engineer Intern" and "Mechanical Engineering
 * Internship" are the same role), and the original hardcoded lists handled it by spelling both out.
 *
 * Doing it here instead of in the file keeps the lists readable and, more importantly, closes the
 * whole class of silent miss at once: every "<x> engineer" entry would otherwise need a hand-written
 * twin, and the one time somebody forgets, a real posting quietly stops matching. Applied at parse
 * time so it costs nothing per posting. */
function expandEngineerVariants(keywords: string[]): string[] {
  const expanded = new Set(keywords);
  for (const keyword of keywords) {
    if (/\bengineer$/.test(keyword)) expanded.add(`${keyword}ing`);
  }
  return [...expanded];
}

/** Tolerant by design: a malformed or missing file yields no families rather than throwing, and a
 * family missing its optional lists still works with the ones it has. An entry without an `id` and
 * `label` is dropped, because those are what a profile stores and what the UI shows. */
export function parseRoleFamilies(raw: unknown): RoleFamily[] {
  if (!raw || typeof raw !== "object") return [];
  const families = (raw as { families?: unknown }).families;
  if (!Array.isArray(families)) return [];

  const parsed: RoleFamily[] = [];
  for (const entry of families as RawFamily[]) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const label = typeof entry.label === "string" ? entry.label.trim() : "";
    if (!id || !label) continue;

    parsed.push({
      id,
      label,
      titleInclude: expandEngineerVariants(stringArray(entry.titleInclude)),
      titleExclude: expandEngineerVariants(stringArray(entry.titleExclude)),
      descriptionInclude: stringArray(entry.descriptionInclude),
      descriptionExclude: stringArray(entry.descriptionExclude),
    });
  }
  return parsed;
}

export function buildRoleFamilyIndex(families: RoleFamily[]): Map<string, RoleFamily> {
  return new Map(families.map((family) => [family.id, family]));
}

/** Resolves the ids a profile stores into families, dropping any that no longer exist in the file.
 * An id that was removed from `role-families.json` must not silently match everything, so an
 * unknown id is skipped rather than treated as a wildcard. */
export function selectRoleFamilies(families: RoleFamily[], ids: readonly string[]): RoleFamily[] {
  const index = buildRoleFamilyIndex(families);
  return ids.map((id) => index.get(id)).filter((family): family is RoleFamily => Boolean(family));
}

/** How many distinct description keywords a family needs before a bare title is assigned to it.
 *
 * One is too few. A description runs to 20,000 characters and routinely names a domain that is not
 * the role's discipline: Palantir's "Product Designer" description talks about supply chain because
 * supply chain is what Palantir's software does, and P&G's "Finance & Accounting Manager"
 * description mentions it because P&G is a manufacturer. Both were being claimed by families they
 * have nothing to do with. A title keyword is strong evidence on its own; a single word buried in
 * prose is not, so the description has to corroborate itself. */
const DESCRIPTION_MATCH_THRESHOLD = 2;

/** Descriptions are matched on word boundaries, exactly like titles, rather than by substring.
 *
 * The original `descriptionSuggestsTechnicalRole` used `String.includes`, which was survivable
 * with one family and a short, hand-picked word list. With four families it is not: "cad" is a
 * substring of "academic", so every description mentioning an academic requirement — nearly all of
 * them — read as mechanical engineering. The audit caught it claiming 643 postings on 102 real
 * title matches, including "Product Management Intern" and "Sales Intern". */
function descriptionMatches(description: string, family: RoleFamily): boolean {
  if (family.descriptionInclude.length === 0) return false;
  if (family.descriptionExclude.length > 0 && titleMatchesFilters(description, [family.descriptionExclude], [])) {
    return false;
  }

  let hits = 0;
  for (const keyword of family.descriptionInclude) {
    if (titleMatchesFilters(description, [[keyword]], [])) {
      hits++;
      if (hits >= DESCRIPTION_MATCH_THRESHOLD) return true;
    }
  }
  return false;
}

/** Whether one posting belongs to one family.
 *
 * The three-step shape is inherited from `isTechnicalRole`, which it generalizes, and each step
 * earns its place: a title that matches the family outright is enough; a title that explicitly
 * matches the family's *exclude* list is a real negative signal that the description must not be
 * allowed to override ("Technical Program Manager, Software" is not a software-engineering role);
 * and only a title that said nothing either way — a bare "Engineering Intern" — falls through to
 * the description, which has more room to be specific. */
export function matchesRoleFamily(
  title: string,
  descriptionText: string | null | undefined,
  family: RoleFamily
): boolean {
  if (family.titleInclude.length > 0 && titleMatchesFilters(title, [family.titleInclude], family.titleExclude)) {
    return true;
  }

  const titleExplicitlyExcluded =
    family.titleExclude.length > 0 && titleMatchesFilters(title, [family.titleExclude], []);
  if (titleExplicitlyExcluded || !descriptionText) return false;

  return descriptionMatches(descriptionText, family);
}

/** A posting is shown if it matches ANY of the candidate's selected families — someone open to
 * both supply chain and business analytics should see both, not the intersection.
 *
 * An empty selection matches nothing rather than everything. That is deliberate and it is the
 * opposite of the Postings tab's tier chips, where no selection means "all tiers": there, the
 * chips narrow a set the user can already see, so an empty selection sensibly means unfiltered.
 * Here the selection *is* the user's field, and a profile with none recorded has not answered the
 * question yet — showing them all 3,000 postings across every field would be a worse answer than
 * showing none and prompting them to finish onboarding. */
export function matchesAnyRoleFamily(
  title: string,
  descriptionText: string | null | undefined,
  families: readonly RoleFamily[]
): boolean {
  return families.some((family) => matchesRoleFamily(title, descriptionText, family));
}

/** Which of the candidate's families this posting matches, in the order they were given.
 *
 * `matchesAnyRoleFamily` answers whether to show the posting at all; this answers *as what*, which
 * is what the interview research needs. Research and readiness are keyed by company AND role
 * family (migration 0012), so a Caterpillar software posting and a Caterpillar mechanical posting
 * must resolve to different loops even for one person who searches in both fields. Falling back to
 * the whole profile would show whichever family happened to be rated first. */
export function matchingRoleFamilyIds(
  title: string,
  descriptionText: string | null | undefined,
  families: readonly RoleFamily[]
): string[] {
  return families
    .filter((family) => matchesRoleFamily(title, descriptionText, family))
    .map((family) => family.id);
}

/** A posting as the display path now sees it: the title, plus whatever the sync cached about which
 * families it matched. `role_family_ids` is `null` on a row the enrichment pass has not reached. */
export interface RoleFamilyMatchable {
  title: string;
  role_family_ids?: string[] | null;
}

/** Which of the viewer's families a posting matched, read from the cached answer rather than
 * recomputed from the description.
 *
 * `matchingRoleFamilyIds` above needs the description text, and fetching it was costing 97% of
 * every Postings read — 8,668 kB against 249 kB for the other twelve columns at the default
 * window, which is what put the deployment over its Supabase egress allowance. Migration 0016
 * moves the match to sync time and stores the result, so this side of the split is a set
 * intersection over an array of at most a handful of ids.
 *
 * The stored array is matched against the *whole* taxonomy, not against one person's profile, which
 * is what makes one cached answer serve every viewer: `role-families.json` is committed, shared
 * config, so the families a posting matches are a fact about the posting. Narrowing to the viewer
 * happens here, and the result keeps the viewer's own ordering — `matchingRoleFamilyIds` promises
 * profile order, and the research popover reads the first id to decide which loop to show.
 *
 * A `null` array means the sync has not computed one yet, and the fallback is a **title-only**
 * match rather than an empty result. Those two are not the same: a new posting whose title says
 * "Mechanical Engineering Intern" is mechanical whether or not anything has read its description,
 * and treating it as unmatched would drop it from the feed for the few hours before enrichment
 * reaches it. An empty array is the opposite — the taxonomy ran and claimed nothing — and is
 * honoured as the real answer it is. */
export function resolveRoleFamilyIds(
  posting: RoleFamilyMatchable,
  families: readonly RoleFamily[]
): string[] {
  const cached = posting.role_family_ids;
  if (cached == null) return matchingRoleFamilyIds(posting.title, null, families);

  const matched = new Set(cached);
  return families.filter((family) => matched.has(family.id)).map((family) => family.id);
}
