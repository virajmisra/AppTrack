import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApplicationsTable } from "@/components/applications-table";
import { DetectedApplications } from "@/components/detected-applications";
import { PageHeader } from "@/components/ui/page-header";
import { ActionNeeded } from "@/components/action-needed";
import { hasOpenAction, localCalendarDate } from "@/lib/application-actions";
import { compareByPipeline } from "@/lib/application-order";
import { redirect } from "next/navigation";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/paginate";
import { getViewer, type Viewer } from "@/lib/auth";
import { getInterviewFit, loadResearchContext } from "@/lib/company-tier";
import type { Application, ApplicationRowData } from "@/types/database";
import { createManualApplication } from "./actions";

// The "Action needed" strip decides urgency against `nowSeed`, which is this render's clock. A
// prerendered page would bake that seed at build time and quietly go on calling a passed deadline
// "due today", so the page has to be rendered per request — same reason /research is dynamic.
// It also means a row patched directly in the database shows up without waiting on a revalidate.
export const dynamic = "force-dynamic";

async function loadApplications(viewer: Viewer): Promise<
  | {
      applications: ApplicationRowData[];
      pendingDetections: Application[];
      actionable: Application[];
    }
  | { setupError: string }
> {
  try {
    const supabase = getSupabaseServerClient();

    // Scoped to the viewer. `userId === null` is single-user mode, where there is exactly one
    // person's data in the table — see `Viewer` in src/lib/auth.ts.
    //
    // Paged, because PostgREST silently answers an unranged request with at most 1,000 rows and
    // this table only grows. Ordered by primary key so the page boundaries are stable.
    const { data, error } = await fetchAllRows<Application>((from, to) => {
      const query = supabase
        .from("applications")
        .select("*")
        .order("id", { ascending: true })
        .range(from, to);
      return viewer.userId ? query.eq("user_id", viewer.userId) : query;
    });

    if (error) {
      return { setupError: `Query failed: ${error.message}` };
    }

    const all = (data ?? []) as Application[];
    const pendingDetections = all
      .filter((app) => app.review_state === "pending")
      .sort((a, b) => new Date(b.date_applied).getTime() - new Date(a.date_applied).getTime());
    // Resolve the company tier here, on the server, so `company-tier.ts` stays out of the
    // client bundle — the table island only ever sees the resolved string.
    //
    // Rated against the viewer's whole profile rather than a per-row role family: an application
    // is a row the user typed or an email produced, so unlike a posting it carries no description
    // to match a family against. The resolution tries each of their families in order and then the
    // company-level record, which for a single-field candidate is exactly the posting's answer.
    const research = await loadResearchContext(viewer.userId, viewer.profile.roleFamilyIds);
    const applications: ApplicationRowData[] = all
      .filter((app) => app.review_state !== "pending")
      // Furthest along first; the comparator and its reasoning are shared with /research.
      .sort(compareByPipeline)
      .map((app) => ({ ...app, interviewFit: getInterviewFit(app.company, research) }));

    // Rows still waiting on the user, from the whole table — an action matters just as much on a
    // row that is also queued for detection review, and the ordering is the strip's own job.
    const actionable = all.filter(hasOpenAction);

    return { applications, pendingDetections, actionable };
  } catch (err) {
    return { setupError: err instanceof Error ? err.message : "Unknown setup error" };
  }
}

export default async function ApplicationsPage() {
  const viewer = await getViewer();
  if (!viewer.onboarded) redirect("/onboarding");

  const result = await loadApplications(viewer);
  // Seeded once here so the strip's urgency ordering and colours are identical in the SSR pass
  // and the first client render; see the note in `action-needed.tsx`. A local calendar date
  // rather than an ISO instant, because deadlines are days and the UTC day is the wrong day for
  // the whole of the user's evening.
  const nowSeed = localCalendarDate();

  // Rendered here so the server action stays a plain server-rendered form; the table only
  // decides whether to show it. It used to sit fully expanded above the table, and its button was
  // the brightest thing on the page for an action taken maybe weekly.
  const addForm = (
    <form
      action={createManualApplication}
      className="grid grid-cols-1 gap-4 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="company">Company</Label>
        <Input id="company" name="company" required />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="role_title">Role title</Label>
        <Input id="role_title" name="role_title" required />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="job_url">Job URL</Label>
        <Input id="job_url" name="job_url" type="url" placeholder="https://…" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="date_applied">Date applied</Label>
        <Input id="date_applied" name="date_applied" type="date" />
      </div>
      <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-2">
        <Label htmlFor="notes">Notes</Label>
        <Textarea id="notes" name="notes" rows={1} />
      </div>
      <div className="flex items-end">
        <Button type="submit" className="w-full">
          Add application
        </Button>
      </div>
    </form>
  );

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <PageHeader
        title="Applications"
        description={
          <>
            Everything you&apos;ve applied to — from the postings feed, auto-detected from your
            email, or added manually.
          </>
        }
      />

      {!("setupError" in result) && result.actionable.length > 0 && (
        <ActionNeeded rows={result.actionable} nowSeed={nowSeed} />
      )}

      {!("setupError" in result) && result.pendingDetections.length > 0 && (
        <DetectedApplications rows={result.pendingDetections} />
      )}

      {"setupError" in result ? (
        <div className="rounded-lg border border-dashed p-6 text-sm">
          <p className="font-medium">Setup needed</p>
          <p className="mt-1 text-muted-foreground">{result.setupError}</p>
        </div>
      ) : result.applications.length === 0 ? (
        <>
          <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
            No applications yet. Mark a posting as applied from the postings feed, or add one here.
          </div>
          {addForm}
        </>
      ) : (
        <ApplicationsTable rows={result.applications} nowSeed={nowSeed} addForm={addForm} />
      )}
    </div>
  );
}
