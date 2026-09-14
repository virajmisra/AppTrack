"use server";

import { revalidatePath } from "next/cache";
import { getViewer, isAuthConfigured } from "@/lib/auth";
import { saveResearch } from "@/lib/company-tier";
import { GENERAL_ROLE_FAMILY } from "@/lib/company-research";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { parseResearchPaste, type TierKeyInput } from "@/lib/research-contribution";

/** One write-up that landed, as the panel reports it back.
 *
 * The contributor gets the company and the discipline of every record rather than a count, because
 * a count cannot tell them the thing most likely to be wrong: that a write-up they meant for their
 * own field was filed under `general`, or that two companies collapsed into one. Publishing to a
 * pool everyone reads deserves a receipt naming what was published.
 */
export interface SavedResearchRecord {
  company: string;
  roleFamily: string;
  /** The family's display label, or null for a family the taxonomy no longer carries. `general`
   * gets "Company level", since it is the one family id that names a layer rather than a
   * discipline and `role-families.json` deliberately has no entry for it. */
  roleFamilyLabel: string | null;
  /** The tier this record carried, if any. Stored against this contributor alone. */
  tier: TierKeyInput | null;
}

export interface SavedResearchSummary {
  saved: number;
  tiersRecorded: number;
  records: SavedResearchRecord[];
}

/**
 * Publishes a pasted research reply.
 *
 * Validation runs here rather than in the browser, for the reason `saveResumeAssessment` states and
 * one more besides: research is **shared**, so a hand-crafted POST that got past a client-side
 * check would not corrupt one person's profile but the pool every reader sees. `parseResearchPaste`
 * is given this reader's own families, so a record filed under a discipline they do not read is
 * refused rather than written somewhere nobody looks.
 *
 * `saveResearch` does the split this whole feature exists for. The write-up goes into the shared
 * `company_research` pool with `contributed_by` recording who wrote it; the optional tier is
 * written against this caller alone, because Ready now / Target / Reach is a judgement about one
 * person's preparation and nobody else's view should move when somebody records theirs.
 */
export async function saveResearchContributions(formData: FormData): Promise<SavedResearchSummary> {
  const viewer = await getViewer();

  // A second gate, which this action earns and `hidePosting` does not. `getViewer` answers with a
  // null `userId` both in single-user mode and when auth is configured but no session resolved,
  // and `saveResearch` writes through the service client, so row-level security is not underneath
  // it. A null `userId` on a `company_tiers` write is not one person's row — it is the shared
  // baseline every other user falls back to, so the difference between the two meanings of null
  // is the difference between recording your own readiness and rewriting everybody's. The
  // middleware should already have redirected an unauthenticated request, and this is the
  // defence-in-depth it deserves.
  if (isAuthConfigured() && !viewer.userId) throw new Error("Sign in to contribute research.");

  // An un-onboarded reader has no families, so every record in a paste would name a discipline
  // they do not read and the parse would refuse the lot anyway. Failing here says why.
  if (!viewer.onboarded) throw new Error("Finish the onboarding survey before contributing research.");

  const pasted = String(formData.get("research") ?? "");
  const records = parseResearchPaste(pasted, viewer.profile.roleFamilyIds);

  try {
    // Sequential rather than concurrent, matching `PUT /api/research`. Each record is two or three
    // round trips of update-then-insert, and a batch is at most a couple of dozen — so the ordering
    // buys a predictable failure (everything before the bad record is saved, nothing after it is)
    // for a cost nobody notices.
    for (const record of records) {
      await saveResearch(record, viewer.userId);
    }
  } finally {
    // Revalidated even when a record part-way through fails, because everything before it is
    // already in the shared pool. Skipping this on the error path would leave the other two pages
    // rendering gaps somebody has just filled in.
    revalidatePath("/research/contribute");
    revalidatePath("/research");
    // The Postings tab reads the same record for its Opportunity badges, so a tier recorded here
    // changes what a row shows.
    revalidatePath("/");
  }

  const labels = new Map((await loadRoleFamilies()).map((family) => [family.id, family.label]));

  return {
    saved: records.length,
    tiersRecorded: records.filter((record) => record.tier).length,
    records: records.map((record) => ({
      company: record.company,
      roleFamily: record.roleFamily,
      roleFamilyLabel:
        record.roleFamily === GENERAL_ROLE_FAMILY
          ? "Company level"
          : (labels.get(record.roleFamily) ?? null),
      tier: record.tier ?? null,
    })),
  };
}
