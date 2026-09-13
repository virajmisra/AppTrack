import "server-only";
import { getSupabaseServerClient } from "./supabase/server";
import { dedupePostings } from "./postings";
import { loadTargetCompanyNames } from "./target-companies";
import { loadRoleFamilies } from "./load-role-families";
import { selectRoleFamilies } from "./role-families";
import { postingFitsGoals } from "./posting-fit";
import { isNonUsOnlyLocation } from "./work-location";
import { applicationMatchesPosting, type ApplicationLink } from "./application-match";
import type { Posting } from "@/types/database";

/** Applies to postings as they come out — a listing sitting around for a month+ isn't worth
 * seeing. Postings without a `posted_at` can't have their age verified, so they're kept rather
 * than penalized. */
export const MAX_POSTING_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface VisiblePostings {
  /** Everything the Postings tab renders, newest first — including hidden rows, which carry a
   * non-null `hidden_at`. The tab still sends those to the client so its "Show hidden" toggle
   * works without a refetch; a consumer that wants only live opportunities filters them out. */
  postings: Posting[];
  /** Active postings before any display-layer filtering, for the "N synced, none match" copy. */
  totalActiveCount: number;
}

/** `posted_at ?? first_seen_at` in epoch ms — what the tab sorts and buckets on. */
export function postedTimestamp(posting: Pick<Posting, "posted_at" | "first_seen_at">): number {
  return new Date(posting.posted_at ?? posting.first_seen_at).getTime();
}

/** The display-layer pipeline described in AGENTS.md: everything that survives the target-company
 * allowlist, the technical-role check, the US-work-authorization rule, the already-applied match
 * and the recency window.
 *
 * Lives here rather than in `src/app/page.tsx` because it has a second caller — `/api/shortlist`,
 * which hands the same set to a Claude session for ranking. Two hand-written copies of this chain
 * would drift, and a filter silently missing from one copy is exactly how a queue ends up full of
 * postings the user can't take (see the `stage-application` skill's note on the location filter).
 */
/** The role families assumed when no profile says otherwise. This is the one candidate the
 * tracker served before it had accounts, and keeping it as the default means the feed is
 * unchanged for them while the profile work lands. Migration 0008 replaces this with
 * `profile.role_families`. */
export const DEFAULT_ROLE_FAMILY_IDS = ["software"] as const;

export async function loadVisiblePostings(
  roleFamilyIds: readonly string[] = DEFAULT_ROLE_FAMILY_IDS
): Promise<VisiblePostings> {
  const supabase = getSupabaseServerClient();
  const [postingsRes, applicationsRes, targetCompanyNames, allRoleFamilies] = await Promise.all([
    supabase
      .from("postings")
      .select("*")
      .eq("is_active", true)
      .eq("is_eligible", true)
      .order("posted_at", { ascending: false }),
    supabase.from("applications").select("posting_id, company, role_title, job_url"),
    loadTargetCompanyNames(roleFamilyIds),
    loadRoleFamilies(),
  ]);

  const roleFamilies = selectRoleFamilies(allRoleFamilies, roleFamilyIds);

  if (postingsRes.error) {
    throw new Error(
      `Query failed: ${postingsRes.error.message}. Have you run the migrations in supabase/migrations?`
    );
  }
  if (applicationsRes.error) {
    throw new Error(`Query failed: ${applicationsRes.error.message}`);
  }

  const applications = (applicationsRes.data ?? []) as ApplicationLink[];
  const now = Date.now();
  const deduped = dedupePostings((postingsRes.data ?? []) as Posting[]);

  const postings = deduped
    .filter((posting) => postingFitsGoals(posting, targetCompanyNames, roleFamilies))
    // The candidate holds US work authorization only, so a posting with no US seat isn't an
    // opportunity at all. Filtered here rather than at ingestion, like every other display-layer
    // rule, so the stored set stays usable if that ever changes.
    .filter((posting) => !isNonUsOnlyLocation(posting.location))
    .filter((posting) => !applications.some((application) => applicationMatchesPosting(posting, application)))
    .filter((posting) => {
      if (!posting.posted_at) return true;
      return now - new Date(posting.posted_at).getTime() <= MAX_POSTING_AGE_MS;
    })
    .sort((a, b) => postedTimestamp(b) - postedTimestamp(a));

  return { postings, totalActiveCount: deduped.length };
}
