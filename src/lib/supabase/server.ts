import "server-only";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/** Two clients, and which one you reach for is a security decision.
 *
 * `getSupabaseServiceClient()` authenticates as the service role, which **bypasses row-level
 * security entirely**. It is correct for exactly two things: the sync pipeline, which writes the
 * shared `postings` corpus that belongs to nobody, and the handful of server-side lookups that
 * must see across users (the invite allowlist, the legacy-row claim). Reaching for it to serve a
 * page is how one user ends up reading another's applications, because the database will not stop
 * you — the policies added in migration 0009 simply do not apply to it.
 *
 * `getSupabaseUserClient()` authenticates as the signed-in user via their session cookie, so every
 * query is filtered by RLS. It is the default for anything rendering or mutating a person's own
 * data. Because it is per-request it is deliberately NOT memoized: the old module-level singleton
 * could not have been scoped to a caller even if policies had existed.
 */

// No generated Database type yet — table typing is done manually via src/types/database.ts
// at each call site instead of threading a Database generic through the client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let serviceClient: ReturnType<typeof createClient<any>> | null = null;

export function getSupabaseServiceClient() {
  if (serviceClient) return serviceClient;

  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Fill them into .env.local (see .env.local.example) and restart the dev server."
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  serviceClient = createClient<any>(url, serviceRoleKey, {
    auth: { persistSession: false },
  });
  return serviceClient;
}

/** Retained under its original name so the many existing importers keep working while they are
 * migrated one at a time. It is the service-role client, with all that implies — see above. */
export const getSupabaseServerClient = getSupabaseServiceClient;

function publicCredentials() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See .env.local.example."
    );
  }
  return { url, key };
}

/** Per-request client carrying the caller's session. Every read and write it makes is subject to
 * the RLS policies in migration 0009. */
export async function getSupabaseUserClient() {
  const { url, key } = publicCredentials();
  const cookieStore = await cookies();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createServerClient<any>(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // A Server Component cannot set cookies. That is expected and harmless here: the
          // middleware refreshes the session on every request, so the only writes attempted from a
          // render are ones it has already performed.
        }
      },
    },
  });
}
