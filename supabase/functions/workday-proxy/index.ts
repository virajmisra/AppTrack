// workday-proxy: makes AppTrack's Workday requests from Supabase's network.
//
// WHY. From 2026-11-14 on, Workday's CXS edge answered 429 to almost every request from Vercel:
// the 04:17 UTC full sync on 2026-12-03 lost 243 of its 248 Workday boards to "429 Too Many
// Requests", and Workday ingestion fell from ~80 new rows a day to single digits. The same request
// from Supabase answered 200. Vercel functions share egress addresses with every other tenant, so
// the limit is not ours to stay under.
//
// TWO OPERATIONS.
//   { op: "search", boards: WorkdayBoardSearch[] }  walks up to 40 boards in one call and returns
//     only the fields the app reads (walk.ts). This is how the sync and the watch read boards: one
//     call per board-request would cost ~1.2M calls a month against the free plan's 500k.
//   { url, method?, body? }  forwards one request, for the per-posting detail endpoint.
// The app side is `src/lib/workday.ts`, which falls back to walking boards directly when this
// function is not reachable.
//
// SECURITY. The gateway verifies the JWT (verify_jwt), but the publishable anon key is also a valid
// JWT and is public, so the function additionally requires the service_role claim. It only reaches
// https://<tenant>.wd<N>.myworkdayjobs.com/wday/cxs/..., so it cannot be used as an open proxy.
//
// Deploy: `supabase functions deploy workday-proxy` (verify_jwt stays on), or the Supabase MCP
// server's deploy_edge_function with index.ts, walk.ts, keyword-filter.ts and us-facet.ts.

import { retryDelayMs, walkBoards, type FetchPage, type WorkdayBoardSearch, type WorkdayPage } from "./walk.ts";

const HOST = /^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/i;
const MAX_BOARDS = 40;
const REQUEST_TIMEOUT_MS = 15_000;
const HEADERS = { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)" };

function role(authorization: string | null): string | null {
  const token = authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.role === "string" ? json.role : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchPage: FetchPage = async (url, body) => {
  const attempt = () =>
    fetch(url, {
      method: "POST",
      headers: { ...HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  let res = await attempt();
  const delay = retryDelayMs(res.status, res.headers.get("retry-after"));
  if (delay !== null) {
    await res.body?.cancel();
    await sleep(delay);
    res = await attempt();
  }
  if (!res.ok) {
    await res.body?.cancel();
    return { status: res.status, page: null };
  }
  return { status: res.status, page: (await res.json()) as WorkdayPage };
};

// `x-workday-proxy` tells the caller the answer came from this function, so the platform's 404 for
// a function that is not deployed is never mistaken for a 404 from Workday.
function reply(body: BodyInit, status: number, contentType = "application/json"): Response {
  return new Response(body, { status, headers: { "Content-Type": contentType, "x-workday-proxy": "1" } });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply("POST only", 405, "text/plain");
  if (role(req.headers.get("authorization")) !== "service_role") {
    return reply("service_role required", 403, "text/plain");
  }

  let input: { op?: string; boards?: WorkdayBoardSearch[]; url?: string; method?: string; body?: unknown };
  try {
    input = await req.json();
  } catch {
    return reply("bad json", 400, "text/plain");
  }

  if (input.op === "search") {
    const boards = Array.isArray(input.boards) ? input.boards : [];
    if (boards.length === 0 || boards.length > MAX_BOARDS) return reply(`1-${MAX_BOARDS} boards`, 400, "text/plain");
    // Coordinates are validated per board inside walkBoard (`searchUrl`).
    const results = await walkBoards(boards, fetchPage);
    return reply(JSON.stringify({ results }), 200);
  }

  let target: URL;
  try {
    target = new URL(String(input.url));
  } catch {
    return reply("bad url", 400, "text/plain");
  }
  const method = input.method === "GET" ? "GET" : "POST";
  if (target.protocol !== "https:" || !HOST.test(target.hostname) || !target.pathname.startsWith("/wday/cxs/")) {
    return reply("only Workday CXS URLs", 400, "text/plain");
  }

  const upstream = await fetch(target, {
    method,
    headers: { ...HEADERS, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
    body: method === "POST" ? JSON.stringify(input.body ?? {}) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const res = reply(await upstream.text(), upstream.status, upstream.headers.get("content-type") ?? "application/json");
  const retryAfter = upstream.headers.get("retry-after");
  if (retryAfter) res.headers.set("Retry-After", retryAfter);
  return res;
});
