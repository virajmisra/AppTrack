import { NextResponse } from "next/server";
import { runFeedPoll } from "@/lib/feed-poll";
import { isAuthorizedSync } from "@/lib/api-auth";

/** The ten-minute GitHub-feed poll and new-posting alerts (`src/lib/feed-poll.ts`).
 *
 * Called by the `apptrack-feed-poll` pg_cron job from migration 0021, with the same
 * `x-sync-secret` as `/api/sync`; the middleware's `/api/sync` prefix already exempts it. Not the
 * full sync and not a substitute for it — it only inserts new feed rows, so it is safe to overlap
 * with a running `runSync` (see the note on invariant 14 in AGENTS.md).
 *
 * The feed half is usually a handful of `304`s. The watch step (`src/lib/watch-poll.ts`) reads the
 * owner's top-tier boards and is capped at 60 seconds of this budget; the first full run took 49
 * seconds end to end. A changed Simplify feed is a 13 MB download plus enrichment of the handful of
 * new rows, which is why the ceiling is above the default. */
export const maxDuration = 120;

async function handle(request: Request) {
  if (!isAuthorizedSync(request)) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 });
  }

  try {
    return NextResponse.json(await runFeedPoll());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Feed poll failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handle(request);
}
