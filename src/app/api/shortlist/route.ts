import { NextResponse } from "next/server";
import { getApiViewer } from "@/lib/api-auth";
import { loadVisiblePostings, postedTimestamp, MAX_POSTING_AGE_DAYS } from "@/lib/visible-postings";
import { getInterviewFit, loadResearchContext } from "@/lib/company-tier";
import { normalizeCompanyName } from "@/lib/target-companies";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/**
 * The candidate pool for "what should I apply to next?".
 *
 * GET -> `{ count, windowDays, selectionContract, postings }` — exactly what the Postings tab
 * currently shows by default (same `loadVisiblePostings` chain: target company, technical role,
 * US-workable location, not already applied to, inside the recency window), minus the rows the
 * user has hidden.
 *
 * It deliberately does **no ranking of its own**. Picking the postings worth applying to means
 * reading a job description against a resume and judging whether the experience is really there —
 * a reading, not a keyword count, for the same reason confirmation emails are classified by the
 * calling session rather than by `application-emails.ts`'s parser. So this endpoint does the parts
 * that are lookups (which postings are live, which company sits in which interview tier, how old
 * each listing is) and hands the judgement to the caller, along with a `selectionContract`
 * spelling out what a good pick means. The `top-picks` skill is the caller.
 *
 * Query params:
 *   ?descriptions=1     include `descriptionText` (truncated) — use on a narrowed longlist, since
 *                       the full pool's descriptions run to several MB.
 *   ?company=a,b        restrict to these companies (normalized the same way the allowlist is).
 *   ?limit=n            cap the number of postings returned.
 *   ?includeHidden=1    also return postings the user hid ("looked at it, not applying").
 *   ?window=all         widen past the viewer's default window to the full 30-day recency window
 *                       — see the note on `windowDays` below.
 *
 * Authenticated: the pool it returns is one person's feed. The normal caller is a Claude Code
 * session running the `top-picks` skill, which has no cookie jar, so a bearer token is accepted
 * alongside a session — see `src/lib/api-auth.ts`. The middleware lets this route past its cookie
 * gate precisely so that token can be read here.
 */

/** Enough of a description to judge required skills and stack against a resume, without turning a
 * 30-posting longlist into a multi-megabyte response. */
const DESCRIPTION_CHAR_LIMIT = 6000;

/** How many posting ids go into one `id=in.(…)` filter. A uuid costs ~38 characters in the URL, so
 * 200 keeps the request line well under any proxy's limit while still covering the whole pool in a
 * handful of round trips. */
const DESCRIPTION_LOOKUP_CHUNK = 200;

/** Descriptions for rows this endpoint has already narrowed to.
 *
 * `loadVisiblePostings` stopped selecting `description_text` — it was 97% of every read and the
 * reason the deployment went over its Supabase egress allowance (migration 0016). This endpoint is
 * the one caller that still wants the prose, so it asks for it here, after the company filter and
 * the limit have run. The `top-picks` skill narrows with `?company=` before setting
 * `?descriptions=1`, which is exactly the shape this rewards.
 *
 * `withText: false` fetches ids alone. `hasDescription` is reported on every row, including on an
 * unnarrowed longlist, and it is a real signal — a github-feed posting that renders its
 * description client-side can only ever be judged on its title, and the contract asks the caller to
 * say so. Learning which rows those are costs a uuid each rather than several kilobytes. */
async function loadDescriptions(
  ids: string[],
  withText: boolean
): Promise<{ present: Set<string>; text: Map<string, string> }> {
  const supabase = getSupabaseServerClient();
  const present = new Set<string>();
  const text = new Map<string, string>();

  for (let i = 0; i < ids.length; i += DESCRIPTION_LOOKUP_CHUNK) {
    const batch = ids.slice(i, i + DESCRIPTION_LOOKUP_CHUNK);
    // Two literal chains rather than one built from `withText`: supabase-js parses the select
    // string at the type level, so a ternary inside `.select()` hands it a union it cannot resolve
    // into a row type, and `.in()` is only available after `.select()` has been called.
    const { data, error } = withText
      ? await supabase
          .from("postings")
          .select("id, description_text")
          .in("id", batch)
          .not("description_text", "is", null)
      : await supabase.from("postings").select("id").in("id", batch).not("description_text", "is", null);

    // A failed lookup degrades to "no description" rather than failing the shortlist: the pool
    // itself is the answer the caller needs, and `hasDescription: false` already means "judge this
    // on the title alone", which is the safe reading either way.
    if (error || !data) continue;

    for (const row of data as { id: string; description_text?: string | null }[]) {
      present.add(row.id);
      if (withText && row.description_text) text.set(row.id, row.description_text);
    }
  }

  return { present, text };
}

const SELECTION_CONTRACT = {
  note:
    "This endpoint ranks nothing. Read each posting against the resume at applicant-profile.json's " +
    "resumePath and judge it. Do not score by counting keyword hits — a description that says " +
    '"Python" once is not a better match than one whose whole project is the thing the resume ' +
    "already shipped.",
  judgeOn: {
    evidenceMatch:
      "What the resume can actually prove against what the posting asks for — a named language, " +
      "framework, or system the candidate has really used and can talk about for ten minutes. " +
      "Requirements the resume does not evidence are a gap; say so rather than stretching.",
    conversionOdds:
      "How likely this turns into an offer: the company's interviewFit tier below, how far the " +
      "posting's bar sits above the resume, and how specialised the role is. A perfect skill " +
      "match at a company whose loop the candidate is not ready for is not a top pick.",
    costOfMissing:
      "What is lost by not applying this week — ageDays against windowDays (a pick older than " +
      "that has already fallen out of the viewer's own default Postings view, even though it's " +
      "still live), plus stated deadlines or rolling-review language in the description.",
  },
  interviewFit: {
    ready_now: "Loop the candidate could pass today — weight these up.",
    target: "A stretch that is realistically winnable with preparation.",
    reach: "Loop is well above the current bar — needs a standout reason to make the list.",
    unrated:
      "No research pass has classified this company yet. Not a negative signal: judge it on the " +
      "posting itself, and note in the write-up that the tier is unknown.",
  },
} as const;

interface ShortlistPosting {
  id: string;
  company: string;
  title: string;
  location: string | null;
  url: string;
  source: string;
  payRangeText: string | null;
  /** `posted_at ?? first_seen_at`. */
  postedAt: string;
  /** `posted_at` was null, so `postedAt` is really when the posting was first seen. */
  approximate: boolean;
  ageDays: number;
  interviewFit: string;
  /** Which role family this posting matched, and therefore which discipline's loop `interviewFit`
   * rates. Pass it to `/api/research?family=` to read that loop rather than another one. */
  roleFamily: string | null;
  hidden: boolean;
  /** False for postings whose description could never be fetched (github-feed listings that
   * render client-side). Any judgement on one of these is title-only — say so. */
  hasDescription: boolean;
  descriptionText?: string;
  descriptionTruncated?: boolean;
}

export async function GET(request: Request) {
  try {
    // A Claude Code session has no cookie jar, so this accepts a bearer token as well as a
    // session — see src/lib/api-auth.ts. The pool it returns is one person's feed, so serving it
    // to an unauthenticated caller would be handing out that person's shortlist.
    const viewer = await getApiViewer(request);
    if (!viewer) {
      return NextResponse.json({ error: "Not authorized." }, { status: 401 });
    }

    const params = new URL(request.url).searchParams;
    const withDescriptions = params.get("descriptions") === "1";
    const includeHidden = params.get("includeHidden") === "1";
    const limitParam = Number(params.get("limit"));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : null;
    const companyFilter = new Set(
      (params.get("company") ?? "")
        .split(",")
        .map((name) => normalizeCompanyName(name))
        .filter((name) => name.length > 0)
    );
    // Defaults to the viewer's own `defaultPostingWindowDays` — the same window the Postings page
    // opens to — so a pick this endpoint hands back is a pick the viewer will actually see without
    // widening the page first. A pick that only exists because it's about to fall out of a 30-day
    // window the viewer never looks at by default was reaching the top-picks list and then reading
    // as broken: nothing rendered it, because nothing was there to render. `?window=all` opts back
    // into the full 30-day pool for a caller that wants it.
    const windowDays =
      params.get("window") === "all" ? MAX_POSTING_AGE_DAYS : viewer.profile.defaultPostingWindowDays;

    const [{ postings, totalActiveCount, hiddenPostingIds, roleFamilyIdsByPosting }, research] =
      await Promise.all([
        loadVisiblePostings(viewer.profile, viewer.userId, windowDays),
        loadResearchContext(viewer.userId, viewer.profile.roleFamilyIds),
      ]);

    const now = Date.now();
    let selected = postings.filter((posting) => includeHidden || !hiddenPostingIds.has(posting.id));
    if (companyFilter.size > 0) {
      selected = selected.filter((posting) =>
        companyFilter.has(normalizeCompanyName(posting.company))
      );
    }
    if (limit != null) selected = selected.slice(0, limit);

    // Fetched after every narrowing above, so the prose is pulled for the rows the caller asked
    // about rather than for the whole window. See `loadDescriptions`.
    const descriptions = await loadDescriptions(
      selected.map((posting) => posting.id),
      withDescriptions
    );

    const rows: ShortlistPosting[] = selected.map((posting) => {
      const description = descriptions.text.get(posting.id);
      const matchedFamilies = roleFamilyIdsByPosting.get(posting.id) ?? [];
      const row: ShortlistPosting = {
        id: posting.id,
        company: posting.company,
        title: posting.title,
        location: posting.location,
        url: posting.url,
        source: posting.source,
        payRangeText: posting.pay_range_text,
        postedAt: new Date(postedTimestamp(posting)).toISOString(),
        approximate: posting.posted_at == null,
        ageDays: Math.floor((now - postedTimestamp(posting)) / (24 * 60 * 60 * 1000)),
        // Rated against the families this posting matched, not the whole profile — the same
        // resolution the Postings tab uses, so the pool and the feed cannot disagree about a tier.
        interviewFit: getInterviewFit(posting.company, {
          tiers: research.tiers,
          familyIds: matchedFamilies.length ? matchedFamilies : research.familyIds,
        }),
        roleFamily: matchedFamilies[0] ?? null,
        // `posting_hides` (migration 0009), not the legacy `postings.hidden_at`. Hiding is one
        // person's decision about a row everyone else can still see, so the shared column would
        // report somebody else's — and `includeHidden` above has always filtered on the per-user
        // set, so the two disagreed. `loadHiddenPostingIds` still reads the old column in
        // single-user mode, which is where those hides live.
        hidden: hiddenPostingIds.has(posting.id),
        hasDescription: descriptions.present.has(posting.id),
      };
      if (withDescriptions && description) {
        row.descriptionText = description.slice(0, DESCRIPTION_CHAR_LIMIT);
        row.descriptionTruncated = description.length > DESCRIPTION_CHAR_LIMIT;
      }
      return row;
    });

    return NextResponse.json({
      generatedAt: new Date(now).toISOString(),
      count: rows.length,
      totalActiveCount,
      windowDays,
      selectionContract: SELECTION_CONTRACT,
      postings: rows,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Shortlist failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
