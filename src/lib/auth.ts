import "server-only";
import { cache } from "react";
import { getSupabaseServiceClient, getSupabaseUserClient } from "./supabase/server";
import { DEFAULT_CANDIDATE_PROFILE, profileFromRow, type CandidateProfile } from "./candidate-profile";

/** Who is asking, and what they have told us about themselves.
 *
 * Every page and server action resolves this before touching data. The `profile` is what the
 * display filters consume; it is null until onboarding has been completed, which is the signal the
 * app uses to redirect someone into the survey rather than showing them an inexplicably empty feed.
 */
export interface SessionUser {
  id: string;
  email: string;
  profile: CandidateProfile | null;
  /** True once `role_families` is non-empty — the one answer the feed cannot work without. */
  onboarded: boolean;
}

const PROFILE_COLUMNS =
  "role_families, requires_us_location, has_clearance, can_obtain_clearance, academic_level, seeking, default_posting_window_days, onboarded_at";

/** Whether this deployment has sign-in turned on.
 *
 * Auth enforces itself on the presence of the public credentials rather than on a flag, so the
 * failure mode is secure: a deployment that has them configured is gated, and one that does not
 * cannot silently *think* it is gated. The absent case is the original single-user tool running on
 * somebody's laptop, which must keep working — bricking it behind a sign-in nobody has configured
 * yet would be a worse outcome than leaving a local-only app ungated. */
export function isAuthConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
}

/** Resolves the signed-in user, or null when nobody is signed in.
 *
 * Uses `getUser()` rather than `getSession()` deliberately: `getSession()` returns whatever is in
 * the cookie without verifying it, so a forged cookie would be believed. `getUser()` revalidates
 * against Supabase. That is a network call per request, which is the right trade for the thing
 * that decides whose data gets rendered. */
export async function getSessionUser(): Promise<SessionUser | null> {
  if (!isAuthConfigured()) return null;
  const supabase = await getSupabaseUserClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.email) return null;

  const { data: row } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", data.user.id)
    .maybeSingle();

  const profile = row ? profileFromRow(row) : null;

  return {
    id: data.user.id,
    email: data.user.email.toLowerCase(),
    profile,
    onboarded: Boolean(row?.onboarded_at) && (profile?.roleFamilyIds.length ?? 0) > 0,
  };
}

/** Same, but throws rather than returning null. For server actions, where "nobody is signed in" is
 * never a state worth rendering — the middleware should already have redirected. */
export async function requireSessionUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new Error("Not signed in.");
  return user;
}

/** Whose data a request is rendering, resolved once and threaded everywhere.
 *
 * This is the single seam between the two modes the app can run in, so that no page or action has
 * to decide for itself and none of them can get it subtly wrong:
 *
 *   * **Signed in** — `userId` is set, and every query must filter on it.
 *   * **Single-user** — auth is not configured, `userId` is null, and queries are unfiltered
 *     because there is exactly one person's data in the database.
 *
 * A null `userId` therefore means "no ownership filter", which is only ever safe because it cannot
 * occur once auth is configured: the middleware redirects an unauthenticated request before a page
 * renders. Any new data path should take a `Viewer` rather than reaching for the session itself.
 */
export interface Viewer {
  /** Null in single-user mode — see above. Never null when auth is configured. */
  userId: string | null;
  email: string | null;
  profile: CandidateProfile;
  /** False only when a signed-in user has not finished the onboarding survey. */
  onboarded: boolean;
  isOwner: boolean;
}

/** Memoized per request with React `cache`, because the layout's nav now asks too and each ask is
 * a `getUser()` round trip to Supabase. Outside a React render (route handlers, server actions)
 * `cache` does not memoize, so those still resolve fresh on every call. */
export const getViewer = cache(async function getViewer(): Promise<Viewer> {
  const user = await getSessionUser();

  if (!user) {
    return {
      userId: null,
      email: null,
      profile: DEFAULT_CANDIDATE_PROFILE,
      onboarded: true,
      isOwner: true,
    };
  }

  return {
    userId: user.id,
    email: user.email,
    // An un-onboarded user has no families, so their feed is empty rather than wrong. The page
    // redirects them into the survey instead of rendering that.
    profile: user.profile ?? { ...DEFAULT_CANDIDATE_PROFILE, roleFamilyIds: [] },
    onboarded: user.onboarded,
    isOwner: isOwner(user.email),
  };
});

/**
 * Whether this viewer is the owner: the one person the owner-only surfaces (/today and
 * /api/digest) exist for. Use this rather than reading `viewer.isOwner` directly.
 *
 * `isOwner` alone is not enough, because `getViewer()` falls back to the single-user viewer
 * (`isOwner: true`, `userId: null`) whenever nobody is signed in. That is right on a laptop with
 * no auth configured, and wrong on a public page like /login of a deployment that has auth: the
 * signed-out visitor there would read as the owner. So once auth is configured, ownership also
 * requires a real signed-in user.
 *
 * Bearer-token viewers carry the correct flag too: `viewerFromToken` in `api-auth.ts` resolves the
 * token's user and compares their email against OWNER_EMAIL, so this one predicate covers the
 * cookie and the token path alike without any route doing its own lookup.
 */
export function isOwnerViewer(viewer: Viewer | null): viewer is Viewer {
  if (!viewer || !viewer.isOwner) return false;
  return isAuthConfigured() ? viewer.userId !== null : true;
}

/**
 * The owner's `Viewer`, for machine-triggered work that runs with no request behind it — the feed
 * poll (`feed-poll.ts`) judges new postings against the owner's own filters and tiers.
 *
 * Lives here because this file is the auth seam (invariant 9). Single-user mode resolves to the
 * same viewer `getViewer()` gives a signed-out request there. With auth configured it looks the
 * owner up by `OWNER_EMAIL` with the service client, and returns null — never a default viewer —
 * when that is unset or names nobody, because a null `userId` would mean "every user's rows".
 */
export async function getOwnerViewer(): Promise<Viewer | null> {
  if (!isAuthConfigured()) {
    return { userId: null, email: null, profile: DEFAULT_CANDIDATE_PROFILE, onboarded: true, isOwner: true };
  }

  const ownerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
  if (!ownerEmail) return null;

  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase.auth.admin.listUsers({ perPage: 1000 });
  if (error) throw new Error(`Owner lookup failed: ${error.message}`);
  const user = data.users.find((candidate) => candidate.email?.toLowerCase() === ownerEmail);
  if (!user) return null;

  const { data: row } = await supabase.from("profiles").select(PROFILE_COLUMNS).eq("id", user.id).maybeSingle();
  const profile = row ? profileFromRow(row) : null;

  return {
    userId: user.id,
    email: ownerEmail,
    profile: profile ?? { ...DEFAULT_CANDIDATE_PROFILE, roleFamilyIds: [] },
    onboarded: Boolean(row?.onboarded_at) && (profile?.roleFamilyIds.length ?? 0) > 0,
    isOwner: true,
  };
}

/** Whether this address is on the hand-maintained allowlist.
 *
 * Read with the SERVICE client on purpose. `invites` has row-level security enabled and no policy
 * granted to `authenticated`, so a signed-in user cannot enumerate who else has been invited — but
 * that also means the check itself has to run with a credential that bypasses RLS. The comparison
 * is lower-cased on both sides because Google returns addresses in whatever case the user typed. */
export async function isInvited(email: string): Promise<boolean> {
  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase
    .from("invites")
    .select("email")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();

  if (error) {
    // Fail closed. An allowlist that errors open is not an allowlist.
    console.error(`[auth] invite lookup failed for ${email}: ${error.message}`);
    return false;
  }
  return Boolean(data);
}

/** The one account permitted to adopt the rows that pre-date accounts. Unset disables the claim
 * entirely, which is the safe default for any deployment that never had legacy data. */
export function isOwner(email: string): boolean {
  const owner = process.env.OWNER_EMAIL?.trim().toLowerCase();
  return Boolean(owner) && owner === email.trim().toLowerCase();
}
