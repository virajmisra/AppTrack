import Link from "next/link";
import { redirect } from "next/navigation";
import { ResearchContributePanel } from "@/components/research-contribute-panel";
import { getViewer } from "@/lib/auth";
import { loadResearchContext } from "@/lib/company-tier";
import { loadRoleFamilies } from "@/lib/load-role-families";
import { buildResearchPrompt } from "@/lib/research-contribution";
import { buildResearchGaps } from "@/lib/research-gaps";
import { selectRoleFamilies } from "@/lib/role-families";
import { loadVisiblePostings } from "@/lib/visible-postings";

/**
 * Filling in the companies nobody has researched yet.
 *
 * This is the resume review's flow pointed at a different question, and it should read as its
 * sibling: the app renders a prompt, the person pastes it into whichever Claude they already have,
 * and pastes the JSON reply back. AppTrack holds no LLM credentials and is not getting any — see
 * `research-contribution.ts` for why that constraint is the design rather than a limitation.
 *
 * What this page adds on top of that handoff is the list of what to ask about. Research is shared,
 * so the gaps worth filling are the ones somebody would actually read, and this reader's own feed
 * names them: roughly 120 employers, every one of which has a posting they could apply to this
 * month. "Research every company nobody has written up" against the thousand-plus entries in
 * `target-companies.json` is a chore nobody finishes.
 */
/** The record is rewritten by the hourly check and by anyone filling a gap, so this page reads it
 * per request — the same reason `/research` carries this. Left to itself Next prerenders the route
 * at build time, and the gap list would name companies somebody researched months ago. */
export const dynamic = "force-dynamic";

/** How many gaps one pass covers.
 *
 * Bounded because both ends of the handoff have a limit a person meets rather than reads about. A
 * prompt listing 120 companies is not one somebody pastes, and a reply covering them is not one a
 * model finishes — it stops somewhere in the middle, and a truncated JSON object fails to parse
 * whole, so an evening of research comes back as an error.
 *
 * There is no paging state behind this. Saving rewrites the record, the next render recomputes the
 * gaps from the record, and the companies just filled in are no longer gaps — so the next visit
 * offers the next 20 by construction.
 */
const GAP_BATCH_SIZE = 20;

export default async function ResearchContributePage() {
  // `getViewer` rather than `requireSessionUser`: this page has to work in single-user mode, where
  // there is no session at all and a null `userId` means "no ownership filter". That seam is how
  // every other data path in this app spans the two modes, and reaching for the session directly
  // here would make contributing a thing only a deployment with accounts can do.
  const viewer = await getViewer();
  if (!viewer.onboarded) redirect("/onboarding");

  const [feed, research, allFamilies] = await Promise.all([
    loadVisiblePostings(viewer.profile, viewer.userId),
    loadResearchContext(viewer.userId, viewer.profile.roleFamilyIds),
    loadRoleFamilies(),
  ]);

  // Hidden rows come out before the gaps are counted. A posting this reader has already looked at
  // and passed on is not a company they want to spend an evening researching, and leaving it in
  // would rank a gap by postings they personally dismissed.
  const live = feed.postings.filter((posting) => !feed.hiddenPostingIds.has(posting.id));

  const gaps = buildResearchGaps(
    live,
    feed.roleFamilyIdsByPosting,
    research.research,
    research.familyLabels
  );
  const batch = gaps.slice(0, GAP_BATCH_SIZE);

  const families = selectRoleFamilies(allFamilies, viewer.profile.roleFamilyIds);
  const prompt = buildResearchPrompt({ gaps: batch, families });

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Fill a research gap</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          These companies post roles in your field, and nobody has written up what their interview
          loop consists of. Copy the prompt, paste it into Claude, then paste the JSON reply back.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Nothing here needs an API key, and your write-ups go into the pool everyone reads — so one
          evening on a company answers it for every person who looks at it afterwards.
        </p>
      </div>

      {gaps.length === 0 ? (
        // Said specifically rather than rendered as an empty panel. "Nothing to do" and "something
        // broke" look identical in a blank screen, and this state is worth naming for what it is.
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          <p>
            Nothing to fill in. Every company in your feed already has a write-up for the discipline
            it posts in.
          </p>
          <p className="mt-2">
            Check back after the next sync. A company that starts posting in your field shows up
            here until somebody researches that discipline&apos;s loop.
          </p>
        </div>
      ) : (
        <ResearchContributePanel prompt={prompt} gaps={batch} remaining={gaps.length - batch.length} />
      )}

      <p className="mt-4 border-t pt-6 text-sm text-muted-foreground">
        <Link href="/research" className="underline underline-offset-4 hover:text-foreground">
          Read the research
        </Link>
        {" — everything anyone has written up so far, and what each rating means."}
      </p>
    </main>
  );
}
