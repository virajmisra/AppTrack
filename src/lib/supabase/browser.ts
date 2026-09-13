"use client";
import { createBrowserClient } from "@supabase/ssr";

/** The browser-side client, used only to start a sign-in and to sign out. Everything that reads or
 * writes application data goes through a server component or a server action instead, so this
 * never becomes a second, parallel data path with its own filtering rules to keep in step.
 *
 * The publishable key it carries is meant to be public. What protects the data is row-level
 * security (migration 0009), not the secrecy of this string. */
export function getSupabaseBrowserClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See .env.local.example."
    );
  }

  return createBrowserClient(url, key);
}
