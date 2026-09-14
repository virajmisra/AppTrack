import { NextResponse } from "next/server";
import { getApiViewer } from "@/lib/api-auth";
import { readTopPicks, saveTopPicks } from "@/lib/load-top-picks";
import { MAX_TOP_PICKS, parseTopPicksPayload } from "@/lib/top-picks";

/**
 * Where the `top-picks` skill puts its answer.
 *
 * The picks used to be written to `top-picks.json` at the repo root, which meant they landed on
 * whichever machine ran the skill. That was fine for one person on one laptop and is wrong for a
 * hosted app: a run pointed at `APPTRACK_URL` still left the answer behind, so the deployment
 * never showed a purple row. Migration 0012 moved them into `user_top_picks` and this is the write
 * path — authenticated by bearer token, because a Claude Code session has no cookie jar.
 *
 * `GET`  -> `{ picks, generatedAt, contract }`, the picks currently on the feed.
 * `PUT`  -> replaces them outright. Whole-payload replacement is deliberate: a posting that is no
 *           longer in the top five has to stop being purple, which an append could not do.
 */

const CONTRACT = {
  summary:
    "Replace the postings marked as top picks on the Postings tab. Send the whole set every run — this replaces what is there, so a pick you leave out stops being marked.",
  maxPicks: MAX_TOP_PICKS,
  fields: {
    rank: "1 is the pick worth the next evening. A lower rank wins if two picks somehow match the same posting.",
    company: "Required.",
    title: "Required. The role as the posting spells it.",
    why: "Required. One or two sentences — this is the line printed in purple under the title, so it has to stand alone.",
    postingId: "Take it straight from /api/shortlist. The most reliable way a pick is matched to a row.",
    url: "The fallback match, for a posting that was deactivated and re-ingested under a new id.",
    matches: "Named resume-item / posting-requirement pairs — the evidence behind `why`. Shown to the user.",
    gap: "The one real gap, stated plainly. Shown to the user directly under the evidence, so a pick cannot quietly overstate the fit.",
    interview: "What this company's loop actually consists of. Read it out of /api/research rather than re-searching; say it is not documented when it is not.",
    urgency: "A stated deadline, or how close the posting is to leaving the 30-day window.",
  },
  note: "Do not pad to five. Fewer genuinely worthwhile picks means fewer entries.",
};

export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  try {
    const { payload, generatedAt } = await readTopPicks(viewer.userId);
    return NextResponse.json({
      picks: payload?.picks ?? [],
      note: payload?.note ?? null,
      generatedAt,
      contract: CONTRACT,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to read the top picks";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const viewer = await getApiViewer(request);
  if (!viewer) return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  let payload;
  try {
    payload = parseTopPicksPayload(await request.json());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not read the request body.";
    return NextResponse.json({ error: message, contract: CONTRACT }, { status: 400 });
  }

  try {
    await saveTopPicks(viewer.userId, payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save the top picks";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({ saved: payload.picks.length });
}
