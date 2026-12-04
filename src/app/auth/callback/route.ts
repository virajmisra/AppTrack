import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseUserClient, getSupabaseServiceClient } from "@/lib/supabase/server";
import { isInvited, isOwner } from "@/lib/auth";
import { OWNER_HOME } from "@/lib/owner-extensions";

/** Completes a Google sign-in and enforces the invite allowlist.
 *
 * The allowlist has to be enforced *here*, after the exchange, rather than before it. Supabase
 * creates the `auth.users` row as part of redeeming the code, so by the time we can see the email
 * the account already exists. Checking earlier is not possible; checking later is not safe. So an
 * uninvited sign-in is undone in three steps: sign the session out, delete the orphaned auth user
 * with the service role so a stale account cannot accumulate, and send them somewhere that says
 * plainly what happened.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const next = searchParams.get("next");
  const oauthError = searchParams.get("error_description") ?? searchParams.get("error");

  if (oauthError) {
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(oauthError)}`);
  }
  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("No sign-in code was returned.")}`);
  }

  const supabase = await getSupabaseUserClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error || !data.user?.email) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent(error?.message ?? "Sign-in did not complete.")}`
    );
  }

  const email = data.user.email.toLowerCase();

  if (!(await isInvited(email))) {
    await supabase.auth.signOut();
    try {
      await getSupabaseServiceClient().auth.admin.deleteUser(data.user.id);
    } catch (deleteError) {
      // Not fatal: the session is already gone, so the account is inert either way. Worth knowing
      // about, because it means uninvited accounts are piling up in the auth table.
      console.error(`[auth] could not remove uninvited account ${email}:`, deleteError);
    }
    return NextResponse.redirect(`${origin}/not-invited?email=${encodeURIComponent(email)}`);
  }

  // `next` comes from the query string, so it is attacker-controllable. Only same-origin relative
  // paths are honoured — an absolute URL here would turn sign-in into an open redirect.
  //
  // With no `next`, the owner lands on their home (`OWNER_HOME`, when there is one) and everyone
  // else on the Postings feed. A bare `/` counts as no `next`: the middleware stamps
  // `next=<pathname>` on every redirect to /login, so opening the root URL signed out always
  // arrives here with `next=/` and the owner would otherwise never land on their home. Any deeper path is honoured as asked.
  const fallback = (isOwner(email) && OWNER_HOME) || "/";
  const wanted = next && next !== "/" && next.startsWith("/") && !next.startsWith("//") ? next : null;
  const destination = wanted ?? fallback;
  return NextResponse.redirect(`${origin}${destination}`);
}
