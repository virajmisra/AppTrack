import "server-only";
import { getSupabaseServerClient } from "./supabase/server";
import { fetchAllRows } from "./paginate";
import { dedupePostings, earliestSeenByIdentity } from "./postings";
import { loadTargetCompanyNames } from "./target-companies";
import { loadRoleFamilies } from "./load-role-families";
import { isEligibleFor } from "./eligibility";
import { DEFAULT_CANDIDATE_PROFILE, type CandidateProfile } from "./candidate-profile";
import { resolveRoleFamilyIds, selectRoleFamilies } from "./role-families";
import { postingFitsGoals } from "./posting-fit";
import { isNonUsOnlyLocation } from "./work-location";
import { applicationMatchesPosting, type ApplicationLink } from "./application-match";
import type { Posting, VisiblePosting } from "@/types/database";

/** Applies to postings as they come out — a listing sitting around for a month+ isn't worth
 * seeing. Postings without a `posted_at` can't have their age verified, so they're kept rather
 * than penalized. This is the outer bound: `loadVisiblePostings`'s `windowDays` can narrow it
 * (per the profile's `defaultPostingWindowDays`, migration 0014) but never widen past it. */
export const MAX_POSTING_AGE_DAYS = 30;

/** The `postings` columns this module reads, as PostgREST wants them. Must stay in step with
 * `VisiblePosting` in src/types/database.ts — that type is what makes a drift a compile error.
 *
 * Deliberately NOT `*`. See the note on `VisiblePosting`: `select("*")` moved 66 MB per page load,
 * 13 MB of it the `raw` column, which nothing downstream of here reads.
 *
 * And deliberately no `description_text`. It was the single most expensive thing this query asked
 * for — measured as the real HTTP response at the default 7-day window, 6.3 MB of a 6.5 MB
 * gzipped page load, 97% of the read — for one consumer, the role-family match's fallback for a
 * title that said nothing either way. Migration 0016 caches that match in `role_family_ids` at sync time instead. A caller that
 * genuinely needs the prose (`/api/shortlist?descriptions=1`) fetches it for the rows it has
 * already narrowed to, which is a few dozen rather than a few thousand. */
const VISIBLE_POSTING_COLUMNS =
  "id, source, company, title, location, url, posted_at, first_seen_at, pay_range_text, role_family_ids, requires_clearance, requires_active_clearance, graduate_only, new_grad_only";

/** Switches on `loadVisiblePostings` that are about *whose* feed this is rather than what it
 * contains. Every default is the current behaviour, so the Postings page and `/api/shortlist` are
 * untouched by anything added here. */
export interface VisiblePostingsOptions {
  /** Drops the two personal filters: the rows this viewer has hidden, and the postings they have
   * already applied to.
   *
   * `/api/research/gaps` is the caller. It builds a feed for a *discipline* rather than for a
   * person — the whole point being that one session can drain a backlog it is not personally in —
   * and both of those filters would quietly narrow the shared answer to one runner's history. A
   * company the runner applied to is still one somebody else needs researched, and a posting the
   * runner passed on is still live for everybody else.
   *
   * It skips the two reads as well as the two filters, since neither answer is used. */
  ignorePersonalRows?: boolean;
  /** Fills `firstSeenByIdentity`. Off by default: the feed poll's alert step is the only reader,
   * and every page load would otherwise pay a second pass of URL parsing over every row. */
  firstSeenByIdentity?: boolean;
}

export interface VisiblePostings {
  /** Everything the Postings tab renders, newest first — including the rows this viewer has
   * hidden, which are named by `hiddenPostingIds`. The tab still sends those to the client so its
   * "Show hidden" toggle works without a refetch; a consumer that wants only live opportunities
   * filters them out. */
  postings: VisiblePosting[];
  /** Active postings inside the recency window, before any display-layer filtering — for the
   * "N synced, none match" copy. Reflects whatever `windowDays` was passed to
   * `loadVisiblePostings`, not the full corpus, since the window is now applied in the query. */
  totalActiveCount: number;
  /** Which of `postings` this viewer has hidden. A set rather than a column on the row, because
   * hiding is one person's decision about a posting everyone else can still see. Always empty
   * under `ignorePersonalRows`, which does not read them. */
  hiddenPostingIds: Set<string>;
  /** Posting id -> which of the viewer's role families that posting matched, in profile order.
   * The interview research is keyed by company AND role family, so a row's Opportunity tier has
   * to be resolved against the family the posting actually is, not against whichever of the
   * viewer's families happens to carry a rating for that company. */
  roleFamilyIdsByPosting: Map<string, string[]>;
  /** Job identity (`jobIdentityKey`) -> the earliest `first_seen_at`, in epoch ms, of any active
   * posting in the window that carries it, read before eligibility and dedupe narrow the set. Lets
   * the alert step tell a new row for an old job from a new job (`isJustDropped`). Empty unless
   * `options.firstSeenByIdentity` is set. */
  firstSeenByIdentity: Map<string, number>;
}

/** `posted_at ?? first_seen_at` in epoch ms — what the tab sorts and buckets on. */
export function postedTimestamp(posting: Pick<Posting, "posted_at" | "first_seen_at">): number {
  return new Date(posting.posted_at ?? posting.first_seen_at).getTime();
}

/** The display-layer pipeline described in AGENTS.md: everything that survives the target-company
 * allowlist, the technical-role check, the US-work-authorization rule, the already-applied match
 * and the recency window.
 *
 * Lives here rather than in `src/app/page.tsx` because the Postings tab is not its only caller:
 * `/api/shortlist` hands the same set to a Claude session for ranking, `/research/contribute` reads
 * it for the gap list, and `/api/research/gaps` does the same for a discipline that is nobody's
 * profile. Two hand-written copies of this chain would drift, and a filter silently missing from
 * one copy is exactly how a queue ends up full of postings the user can't take — an early
 * application queue kept every Toronto and Montreal posting that way.
 *
 * `windowDays` narrows the 30-day recency window (`MAX_POSTING_AGE_DAYS`) rather than replacing
 * it — clamped into `[1, MAX_POSTING_AGE_DAYS]`, so a caller cannot widen past the fixed bound by
 * passing something larger. It defaults to the full 30 days here, but both real callers pass their
 * own value rather than relying on that default: the Postings page passes the viewer's
 * `defaultPostingWindowDays` or its own "show all" override, and `/api/shortlist` does the same —
 * a top pick outside the viewer's default window used to render nothing, because the page never
 * fetched a row for it to attach to. `/api/shortlist` still accepts `?window=all` for a caller that
 * explicitly wants the full 30-day pool.
 */
export async function loadVisiblePostings(
  profile: CandidateProfile = DEFAULT_CANDIDATE_PROFILE,
  userId: string | null = null,
  windowDays: number = MAX_POSTING_AGE_DAYS,
  options: VisiblePostingsOptions = {}
): Promise<VisiblePostings> {
  const roleFamilyIds = profile.roleFamilyIds;
  const ignorePersonalRows = options.ignorePersonalRows === true;
  const supabase = getSupabaseServerClient();
  const clampedWindowDays = Math.min(MAX_POSTING_AGE_DAYS, Math.max(1, Math.round(windowDays)));
  const cutoffIso = new Date(Date.now() - clampedWindowDays * 24 * 60 * 60 * 1000).toISOString();

  // Both reads below are paged. PostgREST answers an unranged request with at most 1,000 rows and
  // reports no error, and `postings` passed that long ago — so this chain was narrowing the first
  // 1,000 of 3,315 active postings and the tab was showing a third of the feed. See paginate.ts.
  const [postingsRes, applicationsRes, hiddenIds, targetCompanyNames, allRoleFamilies] = await Promise.all([
    fetchAllRows<VisiblePosting>((from, to) =>
      supabase
        .from("postings")
        .select(VISIBLE_POSTING_COLUMNS)
        .eq("is_active", true)
        // Deliberately no `.eq("is_eligible", true)`: that column is one candidate's verdict, and a
        // graduate student must be able to see the graduate-only postings it excludes. Eligibility
        // is decided below, per profile, from the signal columns migration 0008 added.
        //
        // The recency window is applied here, in SQL, rather than as a JavaScript filter after the
        // fetch — the fetch used to read every active posting (9,965 of them) and discard most of
        // it client-side against the same cutoff. A null `posted_at` is kept regardless of
        // `cutoffIso`, matching the fallback the old JS filter had: a posting whose age can't be
        // verified is never disqualified for being old.
        .or(`posted_at.is.null,posted_at.gte.${cutoffIso}`)
        .order("posted_at", { ascending: false })
        // `id` breaks the ties `posted_at` leaves — plenty of postings share a date and others
        // carry none — so every request cuts the pages in the same place. Without a total order a
        // row can land on two pages, or on neither.
        .order("id", { ascending: true })
        .range(from, to)
    ),
    // `userId === null` is single-user mode, where there is exactly one person's data in the
    // database and an unfiltered query is correct. It cannot occur once auth is configured — see
    // `Viewer` in src/lib/auth.ts.
    //
    // Skipped entirely under `ignorePersonalRows`. Not filtered afterwards but skipped, because
    // there is no safe query to run: a null `userId` means "no ownership filter", so reading the
    // table at all would match every user's applications against this feed.
    ignorePersonalRows
      ? Promise.resolve({ data: [] as ApplicationLink[], error: null })
      : fetchAllRows<ApplicationLink>((from, to) => {
          const query = supabase
            .from("applications")
            .select("posting_id, company, role_title, job_url")
            .order("id", { ascending: true })
            .range(from, to);
          return userId ? query.eq("user_id", userId) : query;
        }),
    ignorePersonalRows ? Promise.resolve(new Set<string>()) : loadHiddenPostingIds(userId),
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

  // Eligibility is applied BEFORE dedupe, and the order is load-bearing. `dedupePostings` keeps one
  // row per job identity and prefers a direct ATS row over an aggregator one — so an ineligible
  // Greenhouse row will displace the eligible GitHub-feed row for the same job, and the eligibility
  // filter then drops the survivor, losing a posting that should have been visible. This was
  // invisible while the query itself filtered on `is_eligible`, because ineligible rows never
  // reached dedupe at all; moving the decision into code reintroduced the ordering hazard.
  const eligible = ((postingsRes.data ?? []) as VisiblePosting[]).filter(
    (posting) =>
      isEligibleFor(
        {
          requiresClearance: posting.requires_clearance ?? false,
          requiresActiveClearance: posting.requires_active_clearance ?? false,
          graduateOnly: posting.graduate_only ?? false,
          newGradOnly: posting.new_grad_only ?? false,
        },
        profile.eligibility
      ).eligible
  );

  const deduped = dedupePostings(eligible);

  const postings = deduped
    .filter((posting) => postingFitsGoals(posting, targetCompanyNames, roleFamilies))
    // A candidate authorized to work only in the US has no opportunity in a posting with no US
    // seat. Filtered here rather than at ingestion, like every other display-layer rule, so the
    // stored set stays usable for a candidate whose authorization differs.
    .filter((posting) => !profile.requiresUsLocation || !isNonUsOnlyLocation(posting.location))
    // The recency window itself is enforced by the `.or()` clause on the query above, not here —
    // see the comment there.
    .filter((posting) => !applications.some((application) => applicationMatchesPosting(posting, application)))
    .sort((a, b) => postedTimestamp(b) - postedTimestamp(a));

  // Recomputed rather than captured during the filter above, because `postingFitsGoals` answers a
  // yes/no question and widening its return type would push the role-family detail through every
  // caller that only wants the boolean. It was worth being careful about when this scanned a
  // 20,000-character description per family; against the cached `role_family_ids` array it is a
  // set intersection over a handful of ids.
  const roleFamilyIdsByPosting = new Map<string, string[]>(
    postings.map((posting) => [posting.id, resolveRoleFamilyIds(posting, roleFamilies)])
  );

  return {
    postings,
    totalActiveCount: deduped.length,
    hiddenPostingIds: hiddenIds,
    roleFamilyIdsByPosting,
    firstSeenByIdentity: options.firstSeenByIdentity
      ? earliestSeenByIdentity((postingsRes.data ?? []) as VisiblePosting[])
      : new Map(),
  };
}

/** Which postings this viewer has hidden.
 *
 * Two storage locations, for one transition. `postings.hidden_at` (migration 0005) is a column on
 * the *shared* posting, so under accounts it would hide a row from everybody; `posting_hides`
 * (migration 0009) records it per user. The old column is still read in single-user mode so that
 * existing hides are not silently forgotten before `claimLegacyRows` migrates them. */
async function loadHiddenPostingIds(userId: string | null): Promise<Set<string>> {
  const supabase = getSupabaseServerClient();

  if (!userId) {
    const { data } = await fetchAllRows<{ id: string }>((from, to) =>
      supabase
        .from("postings")
        .select("id")
        .not("hidden_at", "is", null)
        .order("id", { ascending: true })
        .range(from, to)
    );
    return new Set((data ?? []).map((row) => row.id));
  }

  const { data } = await fetchAllRows<{ posting_id: string }>((from, to) =>
    supabase
      .from("posting_hides")
      .select("posting_id")
      .eq("user_id", userId)
      .order("posting_id", { ascending: true })
      .range(from, to)
  );
  return new Set((data ?? []).map((row) => row.posting_id));
}
