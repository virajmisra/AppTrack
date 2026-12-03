// workday-proxy: forwards one Workday CXS request from Supabase's network.
//
// WHY. From 2026-11-14 on, Workday's CXS edge answered 429 to almost every request from Vercel:
// the 04:17 UTC full sync on 2026-12-03 lost 243 of its 248 Workday boards to "429 Too Many
// Requests", and Workday ingestion fell from ~80 new rows a day to single digits. The same request
// from Supabase (pg_net) answered 200. Vercel functions share egress addresses with every other
// tenant, so the limit is not ours to stay under. `workdayFetch` in `src/lib/workday.ts` routes
// through this function whenever it is deployed, and falls back to a direct request when it is not.
//
// Deploy: `supabase functions deploy workday-proxy` (verify_jwt stays on), or through the Supabase
// MCP server's deploy_edge_function.
//
// SECURITY. The gateway verifies the JWT (verify_jwt), but the publishable anon key is also a valid
// JWT and is public, so the function additionally requires the service_role claim. It only forwards
// to https://<tenant>.wd<N>.myworkdayjobs.com/wday/cxs/... and only GET or POST, so it cannot be
// used as an open proxy.

const HOST = /^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/i;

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

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  if (role(req.headers.get("authorization")) !== "service_role") {
    return new Response("service_role required", { status: 403 });
  }

  let input: { url?: string; method?: string; body?: unknown };
  try {
    input = await req.json();
  } catch {
    return new Response("bad json", { status: 400 });
  }

  let target: URL;
  try {
    target = new URL(String(input.url));
  } catch {
    return new Response("bad url", { status: 400 });
  }
  const method = input.method === "GET" ? "GET" : "POST";
  if (target.protocol !== "https:" || !HOST.test(target.hostname) || !target.pathname.startsWith("/wday/cxs/")) {
    return new Response("only Workday CXS URLs", { status: 400 });
  }

  const upstream = await fetch(target, {
    method,
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (compatible; AppTrack/1.0)",
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: method === "POST" ? JSON.stringify(input.body ?? {}) : undefined,
    signal: AbortSignal.timeout(20_000),
  });

  // `x-workday-proxy` tells the caller this answer came through the proxy, so a 404 from the
  // platform (function not deployed) is not mistaken for a 404 from Workday.
  const headers = new Headers({
    "Content-Type": upstream.headers.get("content-type") ?? "application/json",
    "x-workday-proxy": "1",
  });
  const retryAfter = upstream.headers.get("retry-after");
  if (retryAfter) headers.set("Retry-After", retryAfter);
  return new Response(await upstream.text(), { status: upstream.status, headers });
});
