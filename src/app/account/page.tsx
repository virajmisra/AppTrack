import { redirect } from "next/navigation";
import { getSessionUser, isAuthConfigured, isOwner } from "@/lib/auth";
import { getSupabaseServiceClient } from "@/lib/supabase/server";
import { AccountPanel } from "@/components/account-panel";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  if (!isAuthConfigured()) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          This instance is running in single-user mode: sign-in is off, and everything in the
          database belongs to whoever is looking at it. Set{" "}
          <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
          <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> to turn accounts on.
        </p>
      </main>
    );
  }

  const user = await getSessionUser();
  if (!user) redirect("/login?next=/account");

  const supabase = getSupabaseServiceClient();

  const { data: tokens } = await supabase
    .from("api_tokens")
    .select("token_hash, name, created_at, last_used_at")
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });

  // Only shown to the owner, and only while there is something left to adopt.
  const owner = isOwner(user.email);
  let unclaimed = 0;
  if (owner) {
    const { count } = await supabase
      .from("applications")
      .select("id", { count: "exact", head: true })
      .is("user_id", null);
    unclaimed = count ?? 0;
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
      <p className="mt-2 text-sm text-muted-foreground">{user.email}</p>

      <AccountPanel
        tokens={(tokens ?? []).map((token: { token_hash: string; name: string; created_at: string; last_used_at: string | null }) => ({
          hash: token.token_hash,
          name: token.name,
          createdAt: token.created_at,
          lastUsedAt: token.last_used_at,
        }))}
        unclaimedApplications={unclaimed}
      />
    </main>
  );
}
