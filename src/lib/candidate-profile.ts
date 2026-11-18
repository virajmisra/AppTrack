import type { EligibilityPreferences } from "./eligibility.ts";

/** Everything the display layer needs to know about *a* candidate, as opposed to *the* candidate.
 *
 * Each field here replaces an assumption that used to be hardcoded in a comment naming "the
 * candidate" — US work authorization in `visible-postings.ts` and `work-location.ts`, and
 * undergraduate / no-clearance / seeking-an-internship in `eligibility.ts`. Pure and free of
 * `server-only` so the filters that consume it stay testable.
 *
 * Deliberately *not* here: the 30-day recency window. It is a property of how quickly internship
 * postings go stale rather than of any one person, and making it adjustable would invite widening
 * it, which is the opposite of what it is for. It stays a constant in `visible-postings.ts`. */
export interface CandidateProfile {
  /** `role-families.json` ids. Empty means nothing matches — see `matchesAnyRoleFamily` for why
   * that is the right answer for a profile nobody has filled in yet. */
  roleFamilyIds: string[];
  /** Whether a posting must offer a US location. True for anyone authorized to work only in the
   * US, which is every candidate the tracker serves today. The rule it drives is asymmetric: a
   * foreign site flags a posting but only a US site rescues it, so Toronto+SF stays. */
  requiresUsLocation: boolean;
  eligibility: EligibilityPreferences;
  /** How many days back the Postings tab shows by default, 1-30 (migration 0014). Narrows the
   * fixed 30-day recency window in `visible-postings.ts`; never widens it — the tab's per-load
   * "show all" link can override this without touching the stored preference. */
  defaultPostingWindowDays: number;
}

/** The single candidate the tracker served before it had accounts. Kept as the fallback so every
 * caller without a profile behaves exactly as it did. */
export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  roleFamilyIds: ["software"],
  requiresUsLocation: true,
  eligibility: {
    hasClearance: false,
    canObtainClearance: true,
    academicLevel: "undergraduate",
    seeking: "internship",
  },
  defaultPostingWindowDays: 7,
};

/** The shape migration 0009 stores. Kept separate from `CandidateProfile` because the database row
 * is flat and snake_cased while the filters want the eligibility fields grouped. */
export interface ProfileRow {
  role_families: string[] | null;
  requires_us_location: boolean | null;
  has_clearance: boolean | null;
  /** Migration 0022. Optional so a caller selecting the older column list still type-checks. */
  can_obtain_clearance?: boolean | null;
  academic_level: string | null;
  seeking: string | null;
  default_posting_window_days: number | null;
}

function academicLevel(value: string | null | undefined): EligibilityPreferences["academicLevel"] {
  return value === "graduate" ? "graduate" : "undergraduate";
}

function seeking(value: string | null | undefined): EligibilityPreferences["seeking"] {
  return value === "new_grad" ? "new_grad" : "internship";
}

/** Clamped the same way the database column's `check` constraint clamps it, so a value read from
 * anywhere else (the default profile, a stale row) can't slip outside 1-30 and either widen the
 * fixed recency window or collapse to an empty one. */
function postingWindowDays(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 7;
  return Math.min(30, Math.max(1, Math.round(value)));
}

/** Maps a stored row onto the filters' shape, falling back to the default for anything null.
 *
 * Every fallback is the *more restrictive* reading — undergraduate rather than graduate, no
 * clearance, US-only — because a half-filled profile should show a candidate too few postings
 * rather than postings they cannot take. The one exception is `role_families`, where an empty
 * array is passed through as empty rather than defaulted to software: someone who has not chosen
 * a field has not implicitly chosen software. */
export function profileFromRow(row: ProfileRow | null | undefined): CandidateProfile {
  if (!row) return DEFAULT_CANDIDATE_PROFILE;

  return {
    roleFamilyIds: row.role_families ?? [],
    requiresUsLocation: row.requires_us_location ?? true,
    eligibility: {
      hasClearance: row.has_clearance ?? false,
      // The one fallback that is not the restrictive reading — see `canObtainClearance`.
      canObtainClearance: row.can_obtain_clearance ?? true,
      academicLevel: academicLevel(row.academic_level),
      seeking: seeking(row.seeking),
    },
    defaultPostingWindowDays: postingWindowDays(row.default_posting_window_days),
  };
}
