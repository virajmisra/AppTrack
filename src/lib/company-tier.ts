import "server-only";
import { getSupabaseServiceClient } from "./supabase/server";
import { fetchAllRows } from "./paginate";
import { loadRoleFamilies } from "./load-role-families";
import { normalizeCompanyName } from "./company-name";
import {
  buildResearchIndex,
  buildResearchSections,
  buildTierIndex,
  buildTierNotes,
  getInterviewFit,
  resolveCompanyResearch,
  resolveTier,
  EMPTY_RESEARCH_CONTEXT,
  type CompanyResearch,
  type ResearchContext,
  type ResearchRow,
  type ResearchSection,
  type TierNoteRow,
  type TierRow,
} from "./company-research";
import type { ResearchUpsert, TierKeyInput } from "./research-contribution";
import type { InterviewFit } from "@/types/database";

export type { InterviewFit };
export type { CompanyResearch, ResearchContext, ResearchSection };
export { getInterviewFit, resolveCompanyResearch, resolveTier, EMPTY_RESEARCH_CONTEXT };

/**
 * The research used to live in `company-tiers.json`, read from `process.cwd()`. That file is
 * gitignored, so the deployment never had it: every company read `unrated` and `/research`
 * rendered the 2.4KB committed example. Migration 0012 moved the record into the database, where
 * it is shared — one person's reading of a company's loop improves everybody's view, which is the
 * property that makes research compound across users instead of staying the owner's chore.
 *
 * Reads use the SERVICE client and filter by `user_id` in code, the same posture as
 * `visible-postings.ts`: RLS is the backstop under the code rather than the enforcement path. Both
 * multi-row reads are paged, because PostgREST answers an unranged request with at most 1,000 rows
 * and reports no error — see `paginate.ts`.
 */

const RESEARCH_COLUMNS = "company_key, role_family, company, summary, evidence, sources, researched_at";
const TIER_COLUMNS = "user_id, company_key, role_family, company, tier, rationale, assessed_at";

/** Family id -> display label, so the UI can say which discipline a record is about rather than
 * printing a raw id. Reads the same `role-families.json` the display filters do. */
async function loadFamilyLabels(): Promise<Map<string, string>> {
  const families = await loadRoleFamilies();
  return new Map(families.map((family) => [family.id, family.label]));
}

/** The rows a reader may see: the shared baseline, plus their own. Two queries rather than one
 * `.or()`, because building an `or` filter means interpolating the user id into a PostgREST
 * expression, and two indexed lookups on a table this size cost nothing. */
async function readTierRows(userId: string | null): Promise<TierRow[]> {
  const supabase = getSupabaseServiceClient();

  const baseline = await fetchAllRows<TierRow>((from, to) =>
    supabase
      .from("company_tiers")
      .select(TIER_COLUMNS)
      .is("user_id", null)
      // `id` is the primary key, so this is a total order — without one a row can land on two
      // pages, or on neither.
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (baseline.error) throw new Error(`Could not read company tiers: ${baseline.error.message}`);

  if (userId === null) return baseline.data ?? [];

  const owned = await fetchAllRows<TierRow>((from, to) =>
    supabase
      .from("company_tiers")
      .select(TIER_COLUMNS)
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (owned.error) throw new Error(`Could not read company tiers: ${owned.error.message}`);

  return [...(baseline.data ?? []), ...(owned.data ?? [])];
}

/** Three rows per user, so no paging — but still scoped in SQL rather than read wholesale and
 * filtered afterwards, since the service client bypasses RLS and would otherwise pull every
 * user's calibration into memory to throw most of it away. */
async function readTierNoteRows(userId: string | null): Promise<TierNoteRow[]> {
  const supabase = getSupabaseServiceClient();

  const baseline = await supabase.from("tier_notes").select("user_id, tier, note").is("user_id", null);
  if (baseline.error) throw new Error(`Could not read tier notes: ${baseline.error.message}`);
  if (userId === null) return (baseline.data ?? []) as TierNoteRow[];

  const owned = await supabase.from("tier_notes").select("user_id, tier, note").eq("user_id", userId);
  if (owned.error) throw new Error(`Could not read tier notes: ${owned.error.message}`);

  return [...(baseline.data ?? []), ...(owned.data ?? [])] as TierNoteRow[];
}

/**
 * Everything a request needs to explain a company's rating to this reader, resolved once.
 *
 * A read failure yields an empty context rather than throwing, so a missing migration or a
 * transient database error renders every company as unrated instead of taking the Postings tab
 * down. That mirrors how the file read behaved, and "unrated" has always been an honest absence of
 * information rather than a claim about the company.
 */
export async function loadResearchContext(
  userId: string | null,
  familyIds: readonly string[]
): Promise<ResearchContext> {
  const supabase = getSupabaseServiceClient();

  try {
    const [researchRes, tierRows, tierNoteRows, familyLabels] = await Promise.all([
      fetchAllRows<ResearchRow>((from, to) =>
        supabase
          .from("company_research")
          .select(RESEARCH_COLUMNS)
          // (company_key, role_family) is the primary key, so the pair is a total order.
          .order("company_key", { ascending: true })
          .order("role_family", { ascending: true })
          .range(from, to)
      ),
      readTierRows(userId),
      readTierNoteRows(userId),
      loadFamilyLabels(),
    ]);

    if (researchRes.error) throw new Error(researchRes.error.message);

    return {
      research: buildResearchIndex(researchRes.data ?? []),
      tiers: buildTierIndex(tierRows, userId),
      tierNotes: buildTierNotes(tierNoteRows, userId),
      familyIds,
      familyLabels,
    };
  } catch (err) {
    console.error(`[company-tier] could not load research: ${err instanceof Error ? err.message : err}`);
    return { ...EMPTY_RESEARCH_CONTEXT, familyIds };
  }
}

/**
 * The research for one company, without reading the whole table.
 *
 * `/api/research` answers one company per popover open, so loading ~500 research rows and ~500
 * tier rows to serve it would be wasteful in exactly the place the popover exists to be cheap.
 */
export async function loadCompanyResearch(
  company: string,
  userId: string | null,
  familyIds: readonly string[]
): Promise<CompanyResearch | null> {
  const supabase = getSupabaseServiceClient();
  const companyKey = normalizeCompanyName(company);
  if (!companyKey) return null;

  const [researchRes, tierRes, tierNoteRows, familyLabels] = await Promise.all([
    supabase.from("company_research").select(RESEARCH_COLUMNS).eq("company_key", companyKey),
    supabase.from("company_tiers").select(TIER_COLUMNS).eq("company_key", companyKey),
    readTierNoteRows(userId),
    loadFamilyLabels(),
  ]);

  if (researchRes.error) throw new Error(`Could not read company research: ${researchRes.error.message}`);
  if (tierRes.error) throw new Error(`Could not read company tiers: ${tierRes.error.message}`);

  // The tier query is not filtered by owner in SQL, because a single company is a handful of rows
  // either way. `buildTierIndex` does the filtering, and it is the one place that knows the
  // baseline-then-own precedence.
  const visibleTiers = ((tierRes.data ?? []) as TierRow[]).filter(
    (row) => row.user_id == null || row.user_id === userId
  );

  return resolveCompanyResearch(company, {
    research: buildResearchIndex((researchRes.data ?? []) as ResearchRow[]),
    tiers: buildTierIndex(visibleTiers, userId),
    tierNotes: buildTierNotes(tierNoteRows, userId),
    familyIds,
    familyLabels,
  });
}

/** The whole body of research in the shape the `/research` page renders — tiers, the batches each
 * was recorded in, and the companies in them, plus everything researched that this reader has no
 * rating for. */
export async function loadResearchSections(
  userId: string | null,
  familyIds: readonly string[]
): Promise<ResearchSection[]> {
  return buildResearchSections(await loadResearchContext(userId, familyIds));
}

// ---------------------------------------------------------------------------
// Writing research back
// ---------------------------------------------------------------------------

/** `ResearchUpsert` is defined in the pure `research-contribution.ts` alongside the validator that
 * produces it, because two paths now write research — `PUT /api/research` and a pasted reply — and
 * a shape whose only definition sat behind `server-only` could not be checked by the tests that
 * pin that validator. Re-exported here so the callers that already import it from this module keep
 * working. The dependency runs one way only: this module may reach into the pure one, never the
 * reverse, since importing `server-only` would break `node --test`. */
export type { ResearchUpsert } from "./research-contribution";

/**
 * Records what somebody found out about a company's loop.
 *
 * The write-up lands in the **shared** pool, which is the property that makes research compound
 * across users rather than staying one person's chore: a mechanical candidate who reads Deere's
 * process improves the view for everyone who ever looks at Deere. The tier does not — readiness is
 * a judgement about one person's preparation, so it is written against the caller and nobody
 * else's view moves.
 *
 * Both writes are update-then-insert rather than upserts, because `company_tiers` is keyed by a
 * unique index over a nullable `user_id` and PostgREST's conflict inference over a null key is not
 * worth betting the hourly check's only write path on. `company_research` has a real primary key
 * and could upsert, but it is written the same way so the two paths cannot drift.
 */
export async function saveResearch(
  record: ResearchUpsert,
  userId: string | null,
  contributedBy: string | null = userId
): Promise<void> {
  const supabase = getSupabaseServiceClient();
  const companyKey = normalizeCompanyName(record.company);
  if (!companyKey) throw new Error("A company name is required.");

  const researchRow = {
    company_key: companyKey,
    role_family: record.roleFamily,
    company: record.company.trim(),
    summary: record.summary.trim(),
    evidence: record.evidence ?? null,
    sources: record.sources ?? [],
    researched_at: record.researchedAt ?? null,
    contributed_by: contributedBy,
  };

  const { data: updated, error: updateError } = await supabase
    .from("company_research")
    .update(researchRow)
    .eq("company_key", companyKey)
    .eq("role_family", record.roleFamily)
    .select("company_key");

  if (updateError) throw new Error(`Could not save research: ${updateError.message}`);

  if (!updated || updated.length === 0) {
    const { error } = await supabase.from("company_research").insert(researchRow);
    if (error) throw new Error(`Could not save research: ${error.message}`);
  }

  if (!record.tier) return;
  await saveTier(
    {
      company: record.company,
      roleFamily: record.roleFamily,
      tier: record.tier,
      rationale: record.tierRationale ?? null,
      assessedAt: record.researchedAt ?? null,
    },
    userId
  );
}

export interface TierUpsert {
  company: string;
  roleFamily: string;
  tier: TierKeyInput;
  rationale?: string | null;
  assessedAt?: string | null;
}

/** Records one person's readiness for one company's loop in one discipline. Never touches anybody
 * else's row, including the shared baseline, which is what "the tier is per user" means in the
 * one place it could be got wrong. */
export async function saveTier(record: TierUpsert, userId: string | null): Promise<void> {
  const supabase = getSupabaseServiceClient();
  const companyKey = normalizeCompanyName(record.company);
  if (!companyKey) throw new Error("A company name is required.");

  const row = {
    user_id: userId,
    company_key: companyKey,
    role_family: record.roleFamily,
    company: record.company.trim(),
    tier: record.tier,
    rationale: record.rationale ?? null,
    assessed_at: record.assessedAt ?? null,
  };

  const base = supabase
    .from("company_tiers")
    .update(row)
    .eq("company_key", companyKey)
    .eq("role_family", record.roleFamily);

  const { data: updated, error: updateError } = await (userId === null
    ? base.is("user_id", null)
    : base.eq("user_id", userId)
  ).select("id");

  if (updateError) throw new Error(`Could not save the tier: ${updateError.message}`);
  if (updated && updated.length > 0) return;

  const { error } = await supabase.from("company_tiers").insert(row);
  if (error) throw new Error(`Could not save the tier: ${error.message}`);
}
