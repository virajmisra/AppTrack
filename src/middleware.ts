import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/** Refreshes the Supabase session on every request and gates the app behind sign-in.
 *
 * Two jobs, and the first is the unobvious one: Supabase access tokens are short-lived, and only a
 * middleware can write the refreshed cookie back, because a Server Component render cannot set
 * cookies. Without this, a signed-in user silently becomes signed-out after an hour.
 *
 * The second is the gate. Every route except the auth endpoints and static assets requires a
 * session. This is defence in depth rather than the real protection — row-level security is what
 * actually stops one user reading another's data — but it keeps an unauthenticated request from
 * reaching a page at all, which is what the old "local-only app, so no auth" posture assumed could
 * never happen.
 */

/** Paths reachable without a session. `/auth/callback` must be here or sign-in cannot complete:
 * the user is by definition not yet signed in when they arrive at it. */
const PUBLIC_PREFIXES = ["/login", "/auth/callback", "/auth/signout", "/not-invited"];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Routes that carry their own credential instead of a session cookie.
 *
 * `/api/sync` takes a shared secret (a cron, or a Claude session running the hourly check);
 * the rest take a bearer token, because the session calling them reads the user's Gmail and resume
 * with its own tools and has no cookie jar. Each checks that credential in its own handler and
 * answers 401 on its own.
 *
 * They have to be exempt here, and leaving them out was not a smaller gate but no gate at all in
 * the other direction: a caller holding a valid token has no cookie, so the redirect below
 * answered it with a 302 to /login. The whole `api-auth.ts` token path was unreachable, which
 * broke the `hourly-check` and `top-picks` skills against any deployment with accounts turned on.
 * An `Authorization` header can only be read where it is sent, and that is the handler.
 *
 * **Every new token-authenticated route must be added here**, and forgetting is silent: the route
 * works perfectly from a browser, which has a cookie, and answers a redirect to every token
 * caller. `/api/research` and `/api/top-picks` were added in migration 0012's work and missed
 * exactly that way — caught only because the verification called them with a token rather than
 * from a signed-in tab. */
const SELF_AUTHENTICATING_ROUTES = [
  "/api/sync",
  "/api/shortlist",
  "/api/applications/reconcile",
  // The morning digest (docs/today.md). Called from a signed-in tab, so the cookie normally gets
  // it through anyway; listed so a bearer-token caller reaches the handler too.
  "/api/digest",
  // The NeetCode tracker on /today (docs/today.md), written by the `neetcode` skill.
  "/api/practice",
  // Covers `/api/research/gaps` too: the check below matches a prefix as well as an exact path,
  // and every route under `/api/research` authenticates through `getApiViewer`. Verified with a
  // real bearer token rather than assumed, because that is the only way this trap shows up.
  "/api/research",
  "/api/top-picks",
];

function isSelfAuthenticating(pathname: string): boolean {
  return SELF_AUTHENTICATING_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  // Without public credentials there is no auth to enforce. Letting the request through keeps a
  // half-configured deployment usable rather than serving 500s from every route; the pages
  // themselves still resolve no user and render the signed-out state.
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // Must be getUser(), not getSession(): this is also what refreshes the token, and getSession()
  // trusts the cookie without verifying it.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (!user && !isPublic(pathname) && !isSelfAuthenticating(pathname)) {
    const redirect = request.nextUrl.clone();
    redirect.pathname = "/login";
    // Preserve where they were headed so sign-in returns them there rather than to the root.
    redirect.searchParams.set("next", pathname);
    return NextResponse.redirect(redirect);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except Next's own assets and image files. Kept as one negative lookahead rather
    // than an allowlist so a new route is protected by default instead of by remembering to add it.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
