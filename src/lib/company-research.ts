/** Resolving the interview research behind a company's Opportunity rating.
 *
 * Pure and unit-tested, with the `server-only` database reads sitting on top of it in
 * `company-tier.ts` — the same split as `top-picks.ts` / `load-top-picks.ts`. The explicit `.ts`
 * extension on sibling imports is required because this module runs under `node --test`, whose
 * ESM resolver won't infer it.
 *
 * The record has two layers and both of them are keyed by role family, because a software intern
 * and a mechanical intern at the same employer go through materially different loops:
 *
 *   * A **role-family** record is the loop itself — what the rounds test, take-home or not, case
 *     study or not, how many there are. It is what decides what someone prepares for.
 *   * The **`general`** record is the company level — the assessment vendor, the applicant
 *     tracking system, end-to-end timelines, recruiter behaviour, how offers are made. Those are
 *     procurement and HR decisions, so they hold across disciplines.
 *
 * Where no role-specific record exists the general one is the honest fallback, but the UI labels
 * it as general rather than presenting it as research into that role — the same instinct that
 * reports an unresearched company as "unrated" instead of guessing a tier from brand reputation.
 *
 * The tier is deliberately NOT part of that shared record. Ready now / Target / Reach is a
 * judgement about one person's preparation against one loop, so it is per user, per company and
 * per role family, and it resolves through `TierIndex` below.
 */
import { normalizeCompanyName } from "./company-name.ts";
import type { InterviewFit } from "@/types/database";

/** The tiers a company can actually be *rated* into. `unrated` is the absence of a rating, so it
 * is deliberately not a key here. */
export type TierKey = "ready_now" | "target" | "reach";

/** The reserved `role_family` value for the company-level layer. Never add a family with this id
 * to `role-families.json`. */
export const GENERAL_ROLE_FAMILY = "general";

export const TIER_KEYS: readonly TierKey[] = ["ready_now", "target", "reach"];

export function isTierKey(value: unknown): value is TierKey {
  return typeof value === "string" && (TIER_KEYS as readonly string[]).includes(value);
}

/** Numbers candidate reports routinely carry (Glassdoor difficulty out of 5, share of reviewers
 * calling the experience positive, median days from application to decision). All optional: the
 * research pass records what it actually found and omits what it didn't, so a missing field means
 * "not reported", never zero. */
export interface ResearchEvidence {
  difficulty?: number;
  positivePct?: number;
  medianDays?: number;
}

/** One row of `company_research`, as the database stores it. */
export interface ResearchRow {
  company_key: string;
  role_family: string;
  company: string;
  summary: string;
  evidence: ResearchEvidence | null;
  sources: string[] | null;
  researched_at: string | null;
}

/** One row of `company_tiers`. `user_id` is null for the shared baseline, and for the single
 * user's own rows when auth is not configured. */
export interface TierRow {
  user_id: string | null;
  company_key: string;
  role_family: string;
  company: string;
  tier: TierKey;
  rationale: string | null;
  assessed_at: string | null;
}

export interface TierNoteRow {
  user_id: string | null;
  tier: TierKey;
  note: string;
}

/** One research record, resolved. */
export interface ResearchRecord {
  company: string;
  roleFamily: string;
  summary: string;
  evidence: ResearchEvidence | null;
  sources: string[];
  researchedAt: string | null;
}

/** One tier assignment, resolved. */
export interface TierRecord {
  company: string;
  roleFamily: string;
  tier: TierKey;
  /** Why this person sits at this tier for this loop — in practice the note of the batch the
   * judgement was recorded in. Shown labelled as a batch note, never as research into the
   * company. */
  rationale: string | null;
  assessedAt: string | null;
  /** True when this came from the shared baseline rather than the viewer's own judgement. */
  baseline: boolean;
}

/** Normalized company name -> role family -> record. Two levels rather than a composite string
 * key, because every lookup walks a company's families in preference order. */
export type ResearchIndex = Map<string, Map<string, ResearchRecord>>;
export type TierIndex = Map<string, Map<string, TierRecord>>;

/** Everything a request needs to answer "what do we know about this company, for this reader".
 * Resolved once per request and threaded, rather than each caller re-deriving it. */
export interface ResearchContext {
  research: ResearchIndex;
  tiers: TierIndex;
  tierNotes: Map<TierKey, string>;
  /** The reader's role families, in preference order. Empty means nothing but the general layer
   * can match, which is the right answer for a profile nobody has filled in yet. */
  familyIds: readonly string[];
  /** Family id -> display label, for the "general, not specific to your role" wording. */
  familyLabels: Map<string, string>;
}

export const EMPTY_RESEARCH_CONTEXT: ResearchContext = {
  research: new Map(),
  tiers: new Map(),
  tierNotes: new Map(),
  familyIds: [],
  familyLabels: new Map(),
};

function setNested<T>(index: Map<string, Map<string, T>>, key: string, family: string, value: T) {
  let families = index.get(key);
  if (!families) {
    families = new Map();
    index.set(key, families);
  }
  families.set(family, value);
}

export function buildResearchIndex(rows: readonly ResearchRow[]): ResearchIndex {
  const index: ResearchIndex = new Map();
  for (const row of rows) {
    if (!row?.company_key || !row.role_family || !row.summary) continue;
    setNested(index, row.company_key, row.role_family, {
      company: row.company,
      roleFamily: row.role_family,
      summary: row.summary,
      evidence: row.evidence ?? null,
      sources: row.sources ?? [],
      researchedAt: row.researched_at ?? null,
    });
  }
  return index;
}

/**
 * Builds the tier lookup for one reader.
 *
 * Rows owned by the reader win over baseline rows for the same (company, family), which is what
 * "each user gets their own, seeded from the owner's" means in practice: no copy-on-signup step
 * to get wrong, and a new user's first view is useful rather than blank. In single-user mode
 * `viewerId` is null and the baseline rows simply *are* that person's rows, so the same code path
 * serves both — the seam `Viewer` draws everywhere else.
 */
export function buildTierIndex(rows: readonly TierRow[], viewerId: string | null): TierIndex {
  const index: TierIndex = new Map();

  // Baseline first, then the reader's own rows written over the top. Two passes rather than a
  // precedence check per row, so "mine wins" needs no comparison at all.
  const passes: (string | null)[] = viewerId === null ? [null] : [null, viewerId];

  for (const pass of passes) {
    for (const row of rows) {
      if (!row?.company_key || !row.role_family || !isTierKey(row.tier)) continue;
      if ((row.user_id ?? null) !== pass) continue;
      setNested(index, row.company_key, row.role_family, {
        company: row.company,
        roleFamily: row.role_family,
        tier: row.tier,
        rationale: row.rationale?.trim() || null,
        assessedAt: row.assessed_at ?? null,
        baseline: row.user_id == null,
      });
    }
  }

  return index;
}

export function buildTierNotes(rows: readonly TierNoteRow[], viewerId: string | null): Map<TierKey, string> {
  const notes = new Map<TierKey, string>();
  for (const row of rows) {
    if (!isTierKey(row?.tier) || !row.note?.trim()) continue;
    if ((row.user_id ?? null) === null) notes.set(row.tier, row.note.trim());
  }
  if (viewerId !== null) {
    for (const row of rows) {
      if (!isTierKey(row?.tier) || !row.note?.trim()) continue;
      if (row.user_id === viewerId) notes.set(row.tier, row.note.trim());
    }
  }
  return notes;
}

/** The families to try, in order: the reader's own, then the company level. Deduplicated so a
 * profile that somehow lists `general` doesn't check it twice. */
function lookupOrder(familyIds: readonly string[]): string[] {
  return [...new Set([...familyIds, GENERAL_ROLE_FAMILY])];
}

/** The tier for this company and this reader, or null when nobody has rated it for any of their
 * families. Null is not a negative signal — it is "not judged yet", the same thing `unrated` has
 * always meant. */
export function resolveTier(
  company: string,
  context: Pick<ResearchContext, "tiers" | "familyIds">
): TierRecord | null {
  const families = context.tiers.get(normalizeCompanyName(company));
  if (!families) return null;
  for (const family of lookupOrder(context.familyIds)) {
    const record = families.get(family);
    if (record) return record;
  }
  return null;
}

export function getInterviewFit(
  company: string,
  context: Pick<ResearchContext, "tiers" | "familyIds">
): InterviewFit {
  return resolveTier(company, context)?.tier ?? "unrated";
}

/** The research for this company and this reader: their own field's record when one exists, and
 * the company-level record, which is shown alongside and labelled as general. */
function resolveRecords(
  companyKey: string,
  context: Pick<ResearchContext, "research" | "familyIds">
): { role: ResearchRecord | null; general: ResearchRecord | null } {
  const families = context.research.get(companyKey);
  if (!families) return { role: null, general: null };

  let role: ResearchRecord | null = null;
  for (const family of context.familyIds) {
    if (family === GENERAL_ROLE_FAMILY) continue;
    const record = families.get(family);
    if (record) {
      role = record;
      break;
    }
  }
  return { role, general: families.get(GENERAL_ROLE_FAMILY) ?? null };
}

/** Everything the UI needs to explain one company's rating. */
export interface CompanyResearch {
  /** The company as spelled in the record, which is the spelling worth showing. */
  company: string;
  tier: InterviewFit;
  /** The batch note the tier was recorded under. */
  tierRationale: string | null;
  /** What the tier itself means — the standing bar, not anything about this company. */
  tierNote: string | null;
  assessedAt: string | null;
  /** The record for the reader's own field. Null means nobody has researched this company for
   * their discipline yet, which the UI says plainly. */
  role: ResearchRecord | null;
  /** Its display label ("Software, AI/ML & Data"), when the family is one this app knows. */
  roleFamilyLabel: string | null;
  /** The company-level record. Always labelled as general where it is shown. */
  general: ResearchRecord | null;
  /** Neither record exists — the "rated with a batch, nothing written up" state, which is what
   * the 198 companies carrying a tier but no write-up honestly are. */
  thin: boolean;
}

/** What is known about one company, or null when that is nothing at all: no tier for any of the
 * reader's families and no research of either kind. Null renders as "not researched yet", which
 * is an absence of information rather than a judgement about the company. */
export function resolveCompanyResearch(
  company: string,
  context: ResearchContext
): CompanyResearch | null {
  const companyKey = normalizeCompanyName(company);
  const tier = resolveTier(company, context);
  const { role, general } = resolveRecords(companyKey, context);

  if (!tier && !role && !general) return null;

  return {
    company: tier?.company ?? role?.company ?? general?.company ?? company,
    tier: tier?.tier ?? "unrated",
    tierRationale: tier?.rationale ?? null,
    tierNote: tier ? context.tierNotes.get(tier.tier) ?? null : null,
    assessedAt: tier?.assessedAt ?? null,
    role,
    roleFamilyLabel: role ? context.familyLabels.get(role.roleFamily) ?? null : null,
    general,
    thin: role === null && general === null,
  };
}

// ---------------------------------------------------------------------------
// The /research page
// ---------------------------------------------------------------------------

/** One company as the research page lists it — deliberately without the batch note and the tier
 * note, which the section carries once instead. Flattening them onto every company would repeat
 * an ~800-character batch note across all 486 entries. */
export interface ResearchListing {
  company: string;
  role: ResearchRecord | null;
  roleFamilyLabel: string | null;
  general: ResearchRecord | null;
  thin: boolean;
}

export interface ResearchGroup {
  note: string | null;
  researchedAt: string | null;
  companies: ResearchListing[];
}

export interface ResearchSection {
  /** `unrated` is a real section here: a company can carry research without anyone having judged
   * the reader's readiness for it, which is exactly what a user in a field the research pass
   * never covered sees. Leaving them out would render them an empty page. */
  tier: InterviewFit;
  tierNote: string | null;
  groups: ResearchGroup[];
  /** Companies across every group in this tier — drives the tier's count. */
  total: number;
}

function listingFor(company: string, companyKey: string, context: ResearchContext): ResearchListing {
  const { role, general } = resolveRecords(companyKey, context);
  return {
    company,
    role,
    roleFamilyLabel: role ? context.familyLabels.get(role.roleFamily) ?? null : null,
    general,
    thin: role === null && general === null,
  };
}

function groupKey(record: TierRecord): string {
  return `${record.assessedAt ?? ""} ${record.rationale ?? ""}`;
}

/**
 * The whole body of research, in the shape the research page renders: tiers best-first, each
 * holding the batches it was recorded in, each batch listing its companies alphabetically.
 *
 * Batches that carry write-ups come first within a tier. The record is chronological and its
 * oldest batches are the ones with nothing written up per company; left in date order a tier opens
 * on a screen of "no write-up yet" and buries the research the page exists to show. After that the
 * newest batch leads, since it is the one whose reasoning is freshest.
 */
export function buildResearchSections(context: ResearchContext): ResearchSection[] {
  const order = lookupOrder(context.familyIds);
  const rated = new Set<string>();

  const sections: ResearchSection[] = [];

  for (const tier of TIER_KEYS) {
    const groups = new Map<string, ResearchGroup>();

    for (const [companyKey, families] of context.tiers) {
      let record: TierRecord | undefined;
      for (const family of order) {
        record = families.get(family);
        if (record) break;
      }
      if (!record || record.tier !== tier) continue;
      rated.add(companyKey);

      const key = groupKey(record);
      let group = groups.get(key);
      if (!group) {
        group = { note: record.rationale, researchedAt: record.assessedAt, companies: [] };
        groups.set(key, group);
      }
      group.companies.push(listingFor(record.company, companyKey, context));
    }

    const ordered = [...groups.values()]
      .map((group) => ({
        group: { ...group, companies: group.companies.sort((a, b) => a.company.localeCompare(b.company)) },
        written: group.companies.some((c) => !c.thin),
      }))
      .sort(
        (a, b) =>
          Number(b.written) - Number(a.written) ||
          (b.group.researchedAt ?? "").localeCompare(a.group.researchedAt ?? "") ||
          (a.group.note ?? "").localeCompare(b.group.note ?? "")
      )
      .map((entry) => entry.group);

    if (ordered.length === 0) continue;
    sections.push({
      tier,
      tierNote: context.tierNotes.get(tier) ?? null,
      groups: ordered,
      total: ordered.reduce((sum, group) => sum + group.companies.length, 0),
    });
  }

  // Companies somebody has researched that nobody has rated for this reader's field. For a
  // candidate in a discipline the research pass never covered this is most of the page, and
  // dropping them would hide the shared pool behind an empty screen.
  const unrated: ResearchListing[] = [];
  for (const [companyKey, families] of context.research) {
    if (rated.has(companyKey)) continue;
    const name = families.values().next().value?.company;
    if (!name) continue;
    unrated.push(listingFor(name, companyKey, context));
  }

  if (unrated.length > 0) {
    sections.push({
      tier: "unrated",
      tierNote: null,
      groups: [
        {
          note: null,
          researchedAt: null,
          companies: unrated.sort((a, b) => a.company.localeCompare(b.company)),
        },
      ],
      total: unrated.length,
    });
  }

  return sections;
}
