import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getSupabaseServiceClient } from "./supabase/server";
import { getViewer, isAuthConfigured, isOwner, type Viewer } from "./auth";
import { profileFromRow, DEFAULT_CANDIDATE_PROFILE } from "./candidate-profile";

/** Authenticating a caller that is not a browser.
 *
 * `/api/shortlist` and `/api/applications/reconcile` exist to be called by a Claude Code session,
 * which has no cookie jar. Locally that needed no credential because the app had no accounts at
 * all; hosted, the session has to say which user it is acting for, and a bearer token is the
 * mechanism. A browser calling the same route still authenticates by cookie — both paths are
 * accepted, and the token is tried only when there is no session.
 */

const TOKEN_PREFIX = "apptrack_";
const PROFILE_COLUMNS =
  "role_families, requires_us_location, has_clearance, can_obtain_clearance, academic_level, seeking, default_posting_window_days, onboarded_at";

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Mints a token and returns the plaintext, which is the only time it exists in readable form —
 * the database stores the hash. 32 random bytes is well past guessing range. */
export async function createApiToken(userId: string, name: string): Promise<string> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

  const { error } = await getSupabaseServiceClient()
    .from("api_tokens")
    .insert({ token_hash: hashToken(token), user_id: userId, name: name.trim() || "api token" });

  if (error) throw new Error(`Could not create token: ${error.message}`);
  return token;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, value] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !value) return null;
  return value.trim() || null;
}

/** Resolves a bearer token to its owner, or null.
 *
 * The lookup is by hash, so a token is never compared in plaintext against stored data, and a
 * revoked token is excluded in the query rather than after it. `last_used_at` is updated
 * best-effort: failing to record it should not fail the request it was recording. */
async function viewerFromToken(token: string): Promise<Viewer | null> {
  const supabase = getSupabaseServiceClient();
  const tokenHash = hashToken(token);

  const { data, error } = await supabase
    .from("api_tokens")
    .select("token_hash, user_id")
    .eq("token_hash", tokenHash)
    .is("revoked_at", null)
    .maybeSingle();

  if (error || !data) return null;

  const { data: profileRow } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", data.user_id)
    .maybeSingle();

  // The token's owner, so a token viewer is as much the owner as the same person's cookie is.
  //
  // Resolved here rather than by each owner-only route looking the user up for itself: this is
  // the seam (invariant 9), and a route-level lookup would be one more place to forget. It used to
  // hard-code `isOwner: false`, harmless while nothing read the flag, but it would have made
  // an owner-only route reject the owner's own bearer token. One admin lookup per token request; a
  // failure leaves the email null, which fails closed — not the owner.
  const email = await supabase.auth.admin
    .getUserById(data.user_id)
    .then(({ data: found }) => found.user?.email?.toLowerCase() ?? null)
    .catch(() => null);

  void supabase
    .from("api_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("token_hash", tokenHash)
    .then(undefined, () => {});

  return {
    userId: data.user_id,
    email,
    profile: profileRow ? profileFromRow(profileRow) : { ...DEFAULT_CANDIDATE_PROFILE, roleFamilyIds: [] },
    onboarded: Boolean(profileRow?.onboarded_at),
    isOwner: email ? isOwner(email) : false,
  };
}

/** The viewer for an API route: session cookie first, then bearer token, then single-user mode.
 *
 * Returns null only when auth is configured and neither credential was supplied — which the route
 * should answer with a 401 rather than by serving somebody's data. */
export async function getApiViewer(request: Request): Promise<Viewer | null> {
  if (!isAuthConfigured()) return getViewer();

  const sessionViewer = await getViewer();
  if (sessionViewer.userId) return sessionViewer;

  const token = bearerToken(request);
  if (!token) return null;
  return viewerFromToken(token);
}

/** Guards the machine-triggered sync.
 *
 * `/api/sync` writes the shared corpus and makes hundreds of outbound requests, so it is the one
 * route worth protecting even before accounts exist: left open on a public URL it is a free
 * denial-of-wallet against every job board in `sources.json`. When `SYNC_SECRET` is unset the
 * route stays open, which keeps the local workflow and the existing skills working unchanged.
 *
 * Compared in constant time. The timing signal on a short secret is slim, but the cost of doing it
 * properly is one function call. */
export function isAuthorizedSync(request: Request): boolean {
  const secret = process.env.SYNC_SECRET;
  if (!secret) return true;

  const supplied = request.headers.get("x-sync-secret") ?? bearerToken(request) ?? "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
