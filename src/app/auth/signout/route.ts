import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseUserClient } from "@/lib/supabase/server";

/** POST-only on purpose. A sign-out reachable by GET can be triggered by any image tag or link
 * prefetch on a page the user visits, which is a small but real cross-site nuisance. */
export async function POST(request: NextRequest) {
  const supabase = await getSupabaseUserClient();
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL("/login", request.nextUrl.origin), { status: 303 });
}
