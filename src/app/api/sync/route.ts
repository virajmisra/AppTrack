import { NextResponse } from "next/server";
import { runSync } from "@/lib/sync";
import { isAuthorizedSync } from "@/lib/api-auth";

/** Machine-triggered only: the `apptrack-sync` pg_cron job from migration 0017, or a Claude session
 * running the hourly check. It carries a shared secret rather than a session cookie, which is why
 * the middleware exempts it.
 *
 * Nothing in the app calls this. The `Sync now` button that used to was removed in September 2026 —
 * it sent no `x-sync-secret`, so it answered 401 to everyone once the secret was set in production,
 * and it rendered for every signed-in user against a `runSync` that takes no lock. To trigger a run
 * by hand, use `workflow_dispatch` on `.github/workflows/sync.yml` or `select private.trigger_sync()`.
 *
 * Worth protecting even before accounts exist. It writes the shared `postings` corpus and makes
 * hundreds of outbound requests, so on a public URL an open endpoint is a free denial-of-wallet
 * against every job board in sources.json. With SYNC_SECRET unset the route stays open, so the
 * local workflow and the existing skills keep working unchanged. */
/** A full sync walks every configured board page by page, which is past the default serverless
 * limit on most hosts.
 *
 * **This ceiling was being approached and has been pushed back once.** Measured from the workflow's
 * own run durations, a sync took 162s on 2026-09-13 and 231s on 2026-09-15 — the growth tracks the
 * source count, which went from 48 to 383. Crossing 300s does not make the sync slow, it makes it
 * fail part-way through, and lowering the cron's frequency does not help because each run still
 * walks every board.
 *
 * Two levers were taken on 2026-09-15, both by widening a pool rather than by fetching less, and
 * both measured against the real corpus. `BOARD_CONCURRENCY` went from 8 to 16, which takes the
 * board walk from ~187s to ~113s; `enrichEligibility` moved off fixed batches onto
 * `mapWithConcurrency`, which takes the enrichment pass from ~40s to ~17s. Together that is about
 * 227s of work in ~130s.
 *
 * What is left, if it climbs again: conditional requests (Greenhouse and both GitHub feeds honour
 * `If-None-Match` and answer `304` with no body, against roughly 260 MB fetched per sync today),
 * dropping `?content=true` on the Greenhouse boards and fetching descriptions only for postings
 * that survive the title filter (Anduril alone returns 40 MB and SpaceX 27 MB, nearly all of it
 * discarded), caching the Workday country-facet parameter so the 115 boards that advertise one
 * cost a request less, or splitting the walk across more than one invocation. Raising the pool
 * further is *not* on that list — see the note on `BOARD_CONCURRENCY`. */
export const maxDuration = 300;

async function handle(request: Request) {
  if (!isAuthorizedSync(request)) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 });
  }

  try {
    const summary = await runSync();
    return NextResponse.json(summary);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Sync failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handle(request);
}

/** GET does the same thing, which is a deliberate exception to "GET does not mutate".
 *
 * Vercel Cron invokes a job with a GET carrying `Authorization: Bearer $CRON_SECRET`, and there is
 * no way to make it send a POST. `vercel.json` no longer declares a cron (the schedule moved to
 * pg_cron, which POSTs), but GET is kept so a Vercel cron can be restored without a code change.
 * The mutation is therefore reachable by GET, but only by a caller
 * holding SYNC_SECRET — so it is not drive-by triggerable, which is the property that rule exists
 * to protect. With SYNC_SECRET unset this route is open either way and the distinction is moot. */
export async function GET(request: Request) {
  return handle(request);
}
