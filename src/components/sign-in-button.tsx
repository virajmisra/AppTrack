"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

/** Starts the Google OAuth redirect. The browser client exists for this and for signing out;
 * everything that touches application data goes through the server instead. */
export function SignInButton({ next }: { next?: string }) {
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn() {
    setIsRedirecting(true);
    setError(null);
    try {
      const callback = new URL("/auth/callback", window.location.origin);
      if (next?.startsWith("/")) callback.searchParams.set("next", next);

      const { error: signInError } = await getSupabaseBrowserClient().auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callback.toString() },
      });
      if (signInError) throw signInError;
      // On success the browser is navigating away; leave the button disabled.
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start sign-in.");
      setIsRedirecting(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button onClick={signIn} disabled={isRedirecting} className="w-full">
        {isRedirecting ? "Redirecting…" : "Continue with Google"}
      </Button>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
