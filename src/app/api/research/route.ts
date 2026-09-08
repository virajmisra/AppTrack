import { NextResponse } from "next/server";
import { getCompanyResearch, loadInterviewFits } from "@/lib/company-tier";

/**
 * The research behind one company's Opportunity rating.
 *
 * `GET /api/research?company=Genentech` -> `{ research: CompanyResearch | null }`, where null
 * means the company is unrated — not researched yet, which is not a negative signal.
 *
 * Fetched on demand by the badge popover rather than shipped with the page. The rationale prose is
 * ~46KB across the tier file and would roughly double the Postings RSC payload for text the user
 * reads on one row at a time, so this endpoint keeps `company-tiers.json` server-side for the same
 * reason `PostingRowData` keeps `company-tier.ts` out of the client bundle.
 *
 * Local-only app, so no auth — same posture as /api/sync.
 */
export async function GET(request: Request) {
  const company = new URL(request.url).searchParams.get("company");
  if (!company) {
    return NextResponse.json({ error: "company query parameter is required" }, { status: 400 });
  }

  try {
    const index = await loadInterviewFits();
    return NextResponse.json({ research: getCompanyResearch(company, index) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to read company research";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
