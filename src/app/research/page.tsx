import { ResearchExplorer } from "@/components/research-explorer";
import { loadResearchSections } from "@/lib/company-tier";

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
 */
/** `company-tiers.json` is hand-edited and rewritten by the hourly check, so this page has to read
 * it per request. Left to itself Next prerenders this route at build time and the record would be
 * frozen at whatever the file said then. */
export const dynamic = "force-dynamic";

export default async function ResearchPage() {
  const sections = await loadResearchSections();

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Research</h1>
        <p className="text-sm text-muted-foreground">
          Why each company is rated the way it is — read off real candidate reports of their
          interview loops, not brand reputation.
        </p>
      </div>

      {sections.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          No companies are rated yet. The ratings live in <code>company-tiers.json</code>, which the
          hourly check fills in as companies start posting.
        </div>
      ) : (
        <ResearchExplorer sections={sections} />
      )}
    </div>
  );
}
