import { NextResponse } from "next/server";
import { runSync } from "@/lib/sync";
import { isAuthorizedSync } from "@/lib/api-auth";

/** Machine-triggered: a cron, or a Claude session running the hourly check. It carries a shared
 * secret rather than a session cookie, which is why the middleware exempts it.
 *
 * Worth protecting even before accounts exist. It writes the shared `postings` corpus and makes
 * hundreds of outbound requests, so on a public URL an open endpoint is a free denial-of-wallet
 * against every job board in sources.json. With SYNC_SECRET unset the route stays open, so the
 * local workflow and the existing skills keep working unchanged. */
/** A full sync walks every configured board page by page and takes roughly 150 seconds, which is
 * past the default serverless limit on most hosts. */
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
 * no way to make it send a POST. The mutation is therefore reachable by GET, but only by a caller
 * holding SYNC_SECRET — so it is not drive-by triggerable, which is the property that rule exists
 * to protect. With SYNC_SECRET unset this route is open either way and the distinction is moot. */
export async function GET(request: Request) {
  return handle(request);
}
