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
export async function POST(request: Request) {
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
