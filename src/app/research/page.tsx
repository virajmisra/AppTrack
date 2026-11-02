import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { redirect } from "next/navigation";
import { ResearchExplorer } from "@/components/research-explorer";
import { loadResearchSections } from "@/lib/company-tier";
import { getViewer, type Viewer } from "@/lib/auth";
import { applicationCompanyOrder, type OrderFields } from "@/lib/application-order";
import { fetchAllRows } from "@/lib/paginate";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Application } from "@/types/database";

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

type OrderRow = OrderFields & Pick<Application, "company">;

/** Your companies, in the order the Applications page lists them, so the ones you are in a
 * process with lead each tier here too. Only the columns the ordering reads; paged and scoped to
 * the viewer exactly like the Applications page's own read. A failure here only costs the
 * ordering, so it degrades to the record's own order rather than failing the page. */
async function loadApplicationOrder(viewer: Viewer): Promise<string[]> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await fetchAllRows<OrderRow & Pick<Application, "review_state">>(
    (from, to) => {
      const query = supabase
        .from("applications")
        .select(
          "id, company, status, stage_rank, stage_reached_at, last_status_change_at, date_applied, review_state"
        )
        .order("id", { ascending: true })
        .range(from, to);
      return viewer.userId ? query.eq("user_id", viewer.userId) : query;
    }
  );
  if (error || !data) return [];
  // Pending detections sit in their own strip, not the table, so they don't set the order.
  return applicationCompanyOrder(data.filter((app) => app.review_state !== "pending"));
}

export default async function ResearchPage() {
  const viewer = await getViewer();
  if (!viewer.onboarded) redirect("/onboarding");

  const [sections, applicationOrder] = await Promise.all([
    loadResearchSections(viewer.userId, viewer.profile.roleFamilyIds),
    loadApplicationOrder(viewer),
  ]);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <PageHeader
        title="Research"
        /* Named for what it does rather than for the page it opens. Somebody reading this page has
           just seen which companies carry a write-up, so the useful offer is the inverse of that
           list — the ones nobody has covered yet. */
        meta={
          <Link
            href="/research/contribute"
            className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Research a company nobody has covered
          </Link>
        }
        description="Why each company is rated the way it is — read off real candidate reports of their interview loops, not brand reputation. The write-ups are shared with everyone who uses AppTrack; the Ready now / Target / Reach rating is yours."
      />

      {sections.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          No companies are researched yet. The hourly check fills this in as companies start
          posting.
        </div>
      ) : (
        <ResearchExplorer sections={sections} applicationOrder={applicationOrder} />
      )}
    </div>
  );
}
