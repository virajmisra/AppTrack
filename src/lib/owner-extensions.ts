/**
 * Surfaces that exist for the deployment's owner alone, and the one place shared code learns
 * about them.
 *
 * Shared code (the nav, the sign-in redirect, the middleware) reads these values instead of naming
 * owner-only routes itself, so an owner-only feature can be added or removed by touching its own
 * files and this one. An empty list and a null home mean "no owner-only surfaces": the owner then
 * sees exactly what every other user sees and lands on the Postings feed.
 *
 * Plain values with no `server-only` import, because the middleware and a client component both
 * read them (invariant 12).
 */

export type OwnerNavLink = { href: string; label: string };

/** Extra nav pills the owner sees, ahead of the shared ones. */
export const OWNER_NAV_LINKS: readonly OwnerNavLink[] = [];

/** Where the owner lands after sign-in, and where the brand mark links for them. Null keeps the
 * shared default: the Postings feed, and an unlinked brand mark. */
export const OWNER_HOME: string | null = null;

/** Owner-only routes that authenticate their own bearer token, so the middleware must let a
 * token-carrying request through to the handler (see `SELF_AUTHENTICATING_ROUTES`). */
export const OWNER_API_PATHS: readonly string[] = [];
