// Explicit `.ts` extension: this module is unit-tested under `node --test`, whose ESM resolver
// won't infer it (tsconfig sets `allowImportingTsExtensions`, so the bundler is happy either way).
import { normalizeCompanyName } from "./company-name.ts";
import type { InterviewFit } from "@/types/database";

/** The tiers a company can actually be *rated* into. `unrated` is the absence of a rating, so it
 * is deliberately not a key here — see `getCompanyResearch`. */
export type TierKey = "ready_now" | "target" | "reach";

/** Numbers candidate reports routinely carry (Glassdoor difficulty out of 5, share of reviewers
 * calling the experience positive, median days from application to decision). All optional: the
 * research pass records what it actually found and omits what it didn't, so a missing field means
 * "not reported", never zero. */
export interface ResearchEvidence {
  difficulty?: number;
  positivePct?: number;
  medianDays?: number;
}

/** A company inside a tier group. The bare-string form is the original schema and stays valid
 * indefinitely — most of the list is still written that way, and a company with nothing specific
 * recorded is honestly represented by it. The object form carries the company-specific writeup. */
export type CompanyEntry =
  | string
  | {
      name: string;
      /** Why *this* company landed in *this* tier: its real interview loop, in a sentence or
       * three. Written by the research pass from candidate reports. */
      why?: string;
      evidence?: ResearchEvidence;
      /** Where the reading came from, e.g. ["Glassdoor", "LeetCode Discuss"]. */
      sources?: string[];
    };

/** A batch of companies sharing a rationale, mirroring how the list is actually maintained: a
 * research pass adds a block of companies and records why they landed in that tier. */
export interface TierGroup {
  note?: string;
  /** ISO date (or any human-readable stamp) for when this batch was researched. */
  researchedAt?: string;
  companies: CompanyEntry[];
}

export interface TierConfig {
  note?: string;
  groups: TierGroup[];
}

export interface CompanyTiersConfig {
  tiers: Record<TierKey, TierConfig>;
}

/** Everything the UI needs to explain one company's rating, flattened so the popover and the
 * research page render from the same shape. */
export interface CompanyResearch {
  /** The company as spelled in the tiers file, which is the spelling worth showing. */
  company: string;
  tier: TierKey;
  /** The company-specific writeup, or null when this company was rated as part of a batch and
   * nobody has written it up individually yet. */
  why: string | null;
  /** The shared rationale for the batch this company was added in. */
  groupNote: string | null;
  /** What the tier itself means — the standing bar, not anything about this company. */
  tierNote: string | null;
  researchedAt: string | null;
  evidence: ResearchEvidence | null;
  sources: string[];
  /** No company-specific writeup exists. Surfaced honestly in the UI rather than letting a shared
   * batch note read as if it were researched for this company — the same instinct as reporting an
   * unresearched company as "unrated" instead of guessing a tier for it. */
  thin: boolean;
}

/** Normalized company name -> its research. Resolved once per request. */
export type CompanyResearchIndex = Map<string, CompanyResearch>;

/** Tier precedence when the same company somehow appears twice: best tier wins, matching the
 * order the previous Set-based lookup checked its three tiers in. */
const TIER_PRECEDENCE: TierKey[] = ["ready_now", "target", "reach"];

function entryName(entry: CompanyEntry): string {
  return typeof entry === "string" ? entry : entry.name;
}

export function buildResearchIndex(config: CompanyTiersConfig | null): CompanyResearchIndex {
  const index: CompanyResearchIndex = new Map();
  if (!config?.tiers) return index;

  for (const tier of TIER_PRECEDENCE) {
    const tierConfig = config.tiers[tier];
    for (const group of tierConfig?.groups ?? []) {
      for (const entry of group.companies ?? []) {
        const name = entryName(entry);
        if (!name) continue;
        const key = normalizeCompanyName(name);
        // First tier to claim a company keeps it, so a duplicate can never demote one.
        if (index.has(key)) continue;

        const detail = typeof entry === "string" ? null : entry;
        const why = detail?.why?.trim() || null;
        index.set(key, {
          company: name,
          tier,
          why,
          groupNote: group.note?.trim() || null,
          tierNote: tierConfig?.note?.trim() || null,
          researchedAt: group.researchedAt ?? null,
          evidence: detail?.evidence ?? null,
          sources: detail?.sources ?? [],
          thin: why === null,
        });
      }
    }
  }
  return index;
}

/** The research behind a company's rating, or null when it has none — which is the same thing as
 * `getInterviewFit` returning "unrated": not researched yet, not a negative signal. */
export function getCompanyResearch(
  company: string,
  index: CompanyResearchIndex
): CompanyResearch | null {
  return index.get(normalizeCompanyName(company)) ?? null;
}

export function getInterviewFitFromIndex(
  company: string,
  index: CompanyResearchIndex
): InterviewFit {
  return index.get(normalizeCompanyName(company))?.tier ?? "unrated";
}

/** One company as the research page lists it — deliberately without `groupNote`/`tierNote`, which
 * the section carries once instead. Flattening them onto every company would repeat an ~800
 * character batch note across all 400 entries and turn a 64KB file into a ~330KB payload. */
export interface ResearchListing {
  company: string;
  why: string | null;
  evidence: ResearchEvidence | null;
  sources: string[];
  thin: boolean;
}

export interface ResearchGroup {
  note: string | null;
  researchedAt: string | null;
  companies: ResearchListing[];
}

export interface ResearchSection {
  tier: TierKey;
  tierNote: string | null;
  groups: ResearchGroup[];
  /** Companies across every group in this tier — drives the tier's count. */
  total: number;
}

/** The whole body of research, in the shape the research page renders: tiers best-first, each
 * holding the batches it was built from, each batch listing its companies alphabetically. Mirrors
 * how the file is actually maintained, so the page reads as the record it is. */
export function buildResearchSections(config: CompanyTiersConfig | null): ResearchSection[] {
  if (!config?.tiers) return [];

  return TIER_PRECEDENCE.flatMap((tier) => {
    const tierConfig = config.tiers[tier];
    if (!tierConfig) return [];

    const groups: ResearchGroup[] = (tierConfig.groups ?? [])
      .map((group) => ({
        note: group.note?.trim() || null,
        researchedAt: group.researchedAt ?? null,
        companies: (group.companies ?? [])
          .map((entry) => {
            const detail = typeof entry === "string" ? null : entry;
            const why = detail?.why?.trim() || null;
            return {
              company: typeof entry === "string" ? entry : entry.name,
              why,
              evidence: detail?.evidence ?? null,
              sources: detail?.sources ?? [],
              thin: why === null,
            };
          })
          .filter((listing) => listing.company)
          .sort((a, b) => a.company.localeCompare(b.company)),
      }))
      .filter((group) => group.companies.length > 0);

    // Batches that actually carry write-ups come first. The file is chronological, and its oldest
    // batches are the ones with nothing written up per company — left in file order, a tier opens
    // on a screen of "no write-up yet" and buries the research the page exists to show. Ties keep
    // file order, so the chronology survives within each half.
    const ordered = groups
      .map((group, order) => ({ group, order, written: group.companies.some((c) => !c.thin) }))
      .sort((a, b) => Number(b.written) - Number(a.written) || a.order - b.order)
      .map((entry) => entry.group);

    if (ordered.length === 0) return [];
    return [
      {
        tier,
        tierNote: tierConfig.note?.trim() || null,
        groups: ordered,
        total: ordered.reduce((sum, group) => sum + group.companies.length, 0),
      },
    ];
  });
}
