import Link from "next/link";
import { redirect } from "next/navigation";
import { ResearchExplorer } from "@/components/research-explorer";
import { loadResearchSections } from "@/lib/company-tier";
import { getViewer } from "@/lib/auth";

/**
 * The record behind every Opportunity rating.
 *
 * The tiers are a judgement about interview loops relative to one candidate's preparation, made by
 * a research pass reading real candidate reports — so the reasoning should be inspectable rather
 * than something the badge asserts. This page is that record: every rated company, the batch it
 * was researched in, and what was actually found.
 *
 * Unlike the Postings tab, the rationale prose is the point here, so it is rendered with the page
 * instead of fetched per company the way the row popover does it.
 *
 * The research itself is shared across users and the ratings are not, so what this page shows is
 * the same pool read through one reader's field and one reader's readiness. A company nobody has
 * rated for that field still appears, under `Unrated` — for a candidate in a discipline the
 * research pass has not covered that is most of the page, and dropping them would hide the shared
 * pool behind an empty screen.
 */
/** The record is rewritten by the hourly check and by anyone filling a research gap, so this page
 * reads it per request. Left to itself Next prerenders the route at build time and the record
 * would be frozen at whatever the database said then. */
export const dynamic = "force-dynamic";

export default async function ResearchPage() {
  const viewer = await getViewer();
  if (!viewer.onboarded) redirect("/onboarding");

  const sections = await loadResearchSections(viewer.userId, viewer.profile.roleFamilyIds);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Research</h1>
          {/* Named for what it does rather than for the page it opens. Somebody reading this page
              has just seen which companies carry a write-up, so the useful offer is the inverse of
              that list — the ones nobody has covered yet. */}
          <Link
            href="/research/contribute"
            className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Research a company nobody has covered
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          Why each company is rated the way it is — read off real candidate reports of their
          interview loops, not brand reputation. The write-ups are shared with everyone who uses
          AppTrack; the Ready now / Target / Reach rating is yours.
        </p>
      </div>

      {sections.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          No companies are researched yet. The hourly check fills this in as companies start
          posting.
        </div>
      ) : (
        <ResearchExplorer sections={sections} />
      )}
    </div>
  );
}
