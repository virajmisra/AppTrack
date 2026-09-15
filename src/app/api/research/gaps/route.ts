import { NextResponse } from "next/server";
import { getApiViewer } from "@/lib/api-auth";
import { GENERAL_ROLE_FAMILY } from "@/lib/company-research";
import { loadResearchContext } from "@/lib/company-tier";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { buildGeneralResearchGaps, buildResearchGaps, type ResearchGap } from "@/lib/research-gaps";
import { DEFAULT_CANDIDATE_PROFILE } from "@/lib/candidate-profile";
import { loadVisiblePostings, MAX_POSTING_AGE_DAYS } from "@/lib/visible-postings";

/**
 * What nobody has researched yet — the shared backlog, asked about by discipline rather than by
 * whose token is calling.
 *
 * `/research/contribute` already computes this, but only by rendering HTML as the signed-in
 * viewer, so the answer it gives is one person's feed in one person's fields. Research is shared,
 * and the backlog is not: an owner whose profile is `software` produces software write-ups however
 * often the routine runs, and cannot generate supply-chain or business research at all. This route
 * is the same `loadVisiblePostings` + `loadResearchContext` + gap-builder chain with the person
 * taken out of it, so one session can drain a backlog it is not personally in.
 *
 * Query params:
 *   ?families=supply-chain,business   build the feed from these disciplines rather than from the
 *                                     caller's own profile. The point of the route.
 *   ?layer=general                    ask the company level instead: which companies carry no
 *                                     `general` record. Drain this first — one such record serves
 *                                     every discipline at once.
 *   ?limit=n                          cap the gaps returned. `total` still counts them all.
 *
 * It answers **research** gaps, not tier gaps. `/api/shortlist`'s `interviewFit == "unrated"`
 * conflates "nobody rated this for me", which is per user, with "nobody wrote this up", which is
 * shared — and the ~198 companies carrying a tier but no write-up are exactly where the two
 * disagree. A caller that worked from `unrated` would re-research companies that already have a
 * record.
 *
 * Authenticated, like every other route here: it reads the corpus and the research pool, neither of
 * which is public. A Claude Code session running the `drain-research` skill has no cookie jar, so a
 * bearer token is accepted alongside a session (see `src/lib/api-auth.ts`). The middleware already
 * lets this path past its cookie gate — `/api/research` is in `SELF_AUTHENTICATING_ROUTES` and the
 * check matches prefixes — which is worth knowing, because forgetting it is silent: the route would
 * work perfectly from a browser tab and answer a redirect to every token caller.
 */

/** Gaps returned when the caller names no `limit`. Generous rather than unbounded: a run researches
 * 15 to 30 companies, and a caller watching the backlog shrink reads `total`, not the array. */
const DEFAULT_LIMIT = 50;

const GAP_CONTRACT = {
  note:
    "Each gap is a company somebody could apply to this month whose interview loop nobody has " +
    "written up. Research the real process — Glassdoor and Indeed interview reports, LeetCode " +
    "Discuss, Blind, Reddit, the company's own early-talent pages — and publish what you find with " +
    "PUT /api/research. GET /api/research returns the write contract.",
  drainOrder:
    `Take ?layer=${GENERAL_ROLE_FAMILY} first. One company-level record serves every discipline at ` +
    "once and is the cheaper half to research, and most companies in the feed appear in more than " +
    "one field, so role-by-role draining researches the same employer several times over.",
  roleFamily:
    `Use "${GENERAL_ROLE_FAMILY}" only for what genuinely holds across disciplines: the assessment ` +
    "vendor, the applicant tracking system and its quirks, end-to-end timelines, recruiter " +
    'behaviour, how offers are made. "There is no coding round" is a software finding — filing it ' +
    "as general tells a mechanical candidate their loop has no technical gate, which the research " +
    "never established. File what you actually read about under the discipline you read about.",
  neverWriteATier:
    "Omit `tier` from everything you publish. Ready now / Target / Reach is a judgement about one " +
    "person's preparation against one loop, and a routine draining a shared backlog is not acting " +
    "for a person. Writing one would quietly make the runner's readiness everybody's default.",
  findingNothingIsAResult:
    "If a company's real process cannot be found, publish no record for it. An empty or hedged " +
    "write-up is worse than an absent one, because the next reader cannot tell a guess from a " +
    "finding — the same reason an unresearched company reports as unrated rather than as a tier " +
    "guessed from brand reputation. Never pad a run to hit a quota.",
  ranking:
    "`postingCount` is how many postings in the feed sit behind the pair, and the list is already " +
    "sorted by it. Working top-down answers the most postings per unit of research.",
} as const;

export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const layer = params.get("layer")?.trim() || "role";
  if (layer !== "role" && layer !== GENERAL_ROLE_FAMILY) {
    return NextResponse.json(
      { error: `Unknown layer "${layer}". Use "role" or "${GENERAL_ROLE_FAMILY}".` },
      { status: 400 }
    );
  }

  const limitParam = Number(params.get("limit"));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.floor(limitParam) : DEFAULT_LIMIT;

  const requestedFamilies = (params.get("families") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);

  try {
    const allFamilies = await loadRoleFamilies();
    const knownFamilyIds = new Set(allFamilies.map((family) => family.id));

    // An unknown family is refused rather than dropped, and the reasoning is the one
    // `parseResearchContribution` uses for an unknown `roleFamily`: a silent drop here answers with
    // an empty feed, an empty feed produces an empty gap list, and an empty gap list reads exactly
    // like a drained backlog. A typo would report the work as finished.
    const unknown = requestedFamilies.filter((id) => !knownFamilyIds.has(id));
    if (unknown.length > 0) {
      return NextResponse.json(
        {
          error:
            `Unknown role ${unknown.length === 1 ? "family" : "families"}: ${unknown.join(", ")}. ` +
            `"${GENERAL_ROLE_FAMILY}" is the company level rather than a discipline — reach it with ` +
            `?layer=${GENERAL_ROLE_FAMILY}.`,
          roleFamilies: allFamilies.map((family) => ({ id: family.id, label: family.label })),
        },
        { status: 400 }
      );
    }

    // The synthetic profile is the whole point: the feed is built for the disciplines asked about,
    // not for whoever holds the token. Everything else is taken from the default profile rather
    // than from the caller's, so two people draining the same backlog get the same list. Falling
    // back to the caller's own families keeps the route useful without a `families` param.
    const familyIds = requestedFamilies.length > 0 ? requestedFamilies : viewer.profile.roleFamilyIds;
    const profile = { ...DEFAULT_CANDIDATE_PROFILE, roleFamilyIds: familyIds };

    // The full 30-day window, deliberately not the viewer's `defaultPostingWindowDays`. That
    // preference narrows one person's reading list; a company posting three weeks ago still needs
    // researching, and the backlog is not personal.
    const [feed, research] = await Promise.all([
      loadVisiblePostings(profile, viewer.userId, MAX_POSTING_AGE_DAYS, { ignorePersonalRows: true }),
      loadResearchContext(viewer.userId, familyIds),
    ]);

    const gaps: ResearchGap[] =
      layer === GENERAL_ROLE_FAMILY
        ? buildGeneralResearchGaps(feed.postings, research.research, research.familyLabels)
        : buildResearchGaps(
            feed.postings,
            feed.roleFamilyIdsByPosting,
            research.research,
            research.familyLabels
          );

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      layer,
      families: familyIds,
      windowDays: MAX_POSTING_AGE_DAYS,
      feedCount: feed.postings.length,
      // Every gap, so a caller can watch the backlog shrink run over run without paging the array.
      total: gaps.length,
      count: Math.min(limit, gaps.length),
      gapContract: GAP_CONTRACT,
      gaps: gaps.slice(0, limit),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not build the research gap list";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
