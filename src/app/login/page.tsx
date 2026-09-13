import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { SignInButton } from "@/components/sign-in-button";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;

  // Already signed in — sending them back to /login would be a loop with the middleware.
  const user = await getSessionUser();
  if (user) redirect(next?.startsWith("/") ? next : "/");

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-6">
      <h1 className="text-2xl font-semibold tracking-tight">AppTrack</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        An internship tracker: one shared feed of postings, and a private record of where each of
        your applications actually stands.
      </p>

      {error ? (
        <p className="mt-6 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="mt-8">
        <SignInButton next={next} />
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        Sign-in is invite-only. If you have not been added, the sign-in will not complete.
      </p>
    </main>
  );
}
