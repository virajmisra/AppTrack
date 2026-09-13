export const dynamic = "force-dynamic";

export default async function NotInvitedPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-6">
      <h1 className="text-2xl font-semibold tracking-tight">Not on the invite list</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        {email ? (
          <>
            <span className="font-medium text-foreground">{email}</span> has not been invited to
            this AppTrack instance, so the sign-in was cancelled and no account was kept.
          </>
        ) : (
          <>
            That account has not been invited to this AppTrack instance, so the sign-in was
            cancelled and no account was kept.
          </>
        )}
      </p>
      <p className="mt-3 text-sm text-muted-foreground">
        Ask whoever runs this instance to add your address, then sign in again.
      </p>
      <a href="/login" className="mt-6 text-sm underline underline-offset-4">
        Back to sign-in
      </a>
    </main>
  );
}
