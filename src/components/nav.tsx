import Link from "next/link";
import { NavLinks } from "@/components/nav-links";
import { getViewer, isOwnerViewer } from "@/lib/auth";
import { OWNER_HOME } from "@/lib/owner-extensions";

/** Sticky so the tab you are on stays visible down a 200-row feed, and translucent so the list
 * scrolling underneath reads as one surface rather than as content disappearing behind a slab.
 * `supports-[backdrop-filter]` keeps the bar opaque where blur is unavailable, since a 70%
 * background over unblurred rows is unreadable.
 *
 * Async so it can ask who is viewing: the owner gets any owner-only tabs and a brand mark that
 * goes to their home (`owner-extensions.ts`). Everyone else's bar is unchanged. `getViewer` is memoized per request,
 * so the page asking again costs nothing. */
export async function Nav() {
  const owner = isOwnerViewer(await getViewer());
  const home = owner ? OWNER_HOME : null;

  const brand = (
    <>
      {/* A mark rather than a bare word. The wordmark alone was a 14px span, which is what a
          page title looks like when nobody has decided the product has an identity. The
          gradient runs from the fit blue to the in-motion sea-glass: the two things the app
          is about, a good fit and something moving. */}
      <span
        aria-hidden
        className="grid size-6 shrink-0 place-items-center rounded-md bg-[linear-gradient(135deg,var(--fit-ready),var(--moving))] text-xs font-bold text-background"
      >
        A
      </span>
      <span className="text-body">AppTrack</span>
    </>
  );

  return (
    <nav className="sticky top-0 z-50 border-b border-border/70 bg-background/80 supports-[backdrop-filter]:bg-background/70 backdrop-blur-md">
      {/* py-2 around the 2rem link pills, plus the 1px border, is the 3.0625rem `--nav-h`. */}
      <div className="mx-auto flex max-w-6xl items-center gap-1 px-6 py-2">
        {home ? (
          <Link href={home} className="mr-5 flex items-center gap-2 font-semibold tracking-tight">
            {brand}
          </Link>
        ) : (
          <span className="mr-5 flex items-center gap-2 font-semibold tracking-tight">{brand}</span>
        )}
        <NavLinks isOwner={owner} />
      </div>
    </nav>
  );
}
