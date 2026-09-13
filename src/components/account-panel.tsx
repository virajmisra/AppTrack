"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { claimLegacyRows, mintApiToken, revokeApiToken } from "@/app/account/actions";

export interface TokenRow {
  hash: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Account management: API tokens, the one-time legacy claim, and signing out.
 *
 * A client component because a freshly minted token has to be shown once and then forgotten — it
 * exists only in this component's state, is never re-fetched, and disappears on navigation. That
 * is the whole point: the server stores only its hash. */
export function AccountPanel({
  tokens,
  unclaimedApplications,
}: {
  tokens: TokenRow[];
  unclaimedApplications: number;
}) {
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [claimResult, setClaimResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function onMint(formData: FormData) {
    setError(null);
    try {
      setFreshToken(await mintApiToken(formData));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the token.");
    }
  }

  function onClaim() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await claimLegacyRows();
        setClaimResult(
          `Adopted ${result.applications} applications, ${result.events} status events and ${result.hidden} hidden postings.`
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not adopt the rows.");
      }
    });
  }

  return (
    <div className="mt-8 flex flex-col gap-10">
      {error ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {unclaimedApplications > 0 ? (
        <section>
          <h2 className="text-sm font-medium">Adopt the pre-account records</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {unclaimedApplications} applications in this database were created before accounts
            existed and currently belong to nobody. Claiming them assigns them to you, and moves
            your hidden postings out of the shared posting rows.
          </p>
          <Button onClick={onClaim} disabled={isPending} className="mt-3">
            {isPending ? "Adopting…" : "Adopt them"}
          </Button>
          {claimResult ? <p className="mt-2 text-sm">{claimResult}</p> : null}
        </section>
      ) : null}

      <section>
        <h2 className="text-sm font-medium">API tokens</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A token lets a Claude Code session act as you — reading your feed through{" "}
          <code>/api/shortlist</code> and filing applications it finds in your Gmail through{" "}
          <code>/api/applications/reconcile</code>. It is shown once and stored only as a hash, so
          if you lose it, revoke it and make another.
        </p>

        <form action={onMint} className="mt-3 flex gap-2">
          <input
            name="name"
            placeholder="What is it for? e.g. laptop"
            className="flex-1 rounded-md border px-3 py-2 text-sm"
          />
          <Button type="submit">Create token</Button>
        </form>

        {freshToken ? (
          <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
            <p className="text-sm font-medium">Copy this now — it will not be shown again.</p>
            <code className="mt-2 block break-all rounded bg-background/60 p-2 text-xs">{freshToken}</code>
          </div>
        ) : null}

        {tokens.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-2">
            {tokens.map((token) => (
              <li key={token.hash} className="flex items-center justify-between gap-4 rounded-md border px-3 py-2 text-sm">
                <span>
                  <span className="font-medium">{token.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {token.lastUsedAt ? `last used ${new Date(token.lastUsedAt).toLocaleDateString()}` : "never used"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => startTransition(() => void revokeApiToken(token.hash))}
                  className="text-xs text-muted-foreground underline underline-offset-4 hover:text-destructive"
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">No tokens yet.</p>
        )}
      </section>

      <section>
        <h2 className="text-sm font-medium">Session</h2>
        {/* A form POST rather than a link: a sign-out reachable by GET can be triggered by any
            image or prefetch on a page you happen to visit. */}
        <form action="/auth/signout" method="post" className="mt-3">
          <Button type="submit" variant="outline">
            Sign out
          </Button>
        </form>
      </section>
    </div>
  );
}
