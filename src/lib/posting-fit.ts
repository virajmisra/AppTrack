import { isTargetCompany } from "./target-companies";
import { resolveRoleFamilyIds, type RoleFamily, type RoleFamilyMatchable } from "./role-families";

/** Whether a posting is worth showing a particular candidate: their company allowlist AND one of
 * their role families.
 *
 * The role half used to be four keyword lists hardcoded in this file, encoding one candidate's
 * field. They now live in `role-families.json` as the `software` family, alongside `mechanical`,
 * `supply-chain` and `business`, and which of them apply comes from the profile. See
 * `role-families.ts` for why the match is title-first with a description fallback.
 *
 * It reads the match off `role_family_ids`, which the sync cached, rather than running the
 * taxonomy over the description here — migration 0016, and the reason is egress: the description
 * was 97% of every Postings read. `resolveRoleFamilyIds` falls back to a title-only match for a
 * row the sync has not reached yet.
 *
 * Both halves are still display-layer, not ingestion: the stored corpus stays field-neutral so the
 * same rows serve every user, and editing `target-companies.json` changes what is shown without a
 * re-sync. Editing `role-families.json` no longer does, which is the one thing the cache costs —
 * run `scripts/backfill-role-families.ts` after touching it, exactly as `src/lib/pay.ts` needs
 * `scripts/backfill-pay.ts`. */
export function postingFitsGoals(
  posting: RoleFamilyMatchable & { company: string },
  targetCompanyNames: Set<string>,
  roleFamilies: readonly RoleFamily[]
): boolean {
  return (
    isTargetCompany(posting.company, targetCompanyNames) &&
    resolveRoleFamilyIds(posting, roleFamilies).length > 0
  );
}
