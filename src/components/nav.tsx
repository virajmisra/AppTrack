import { NavLinks } from "@/components/nav-links";

/** Sticky so the tab you are on stays visible down a 200-row feed, and translucent so the list
 * scrolling underneath reads as one surface rather than as content disappearing behind a slab.
 * `supports-[backdrop-filter]` keeps the bar opaque where blur is unavailable, since a 70%
 * background over unblurred rows is unreadable. */
export function Nav() {
  return (
    <nav className="sticky top-0 z-50 border-b border-border/70 bg-background/80 supports-[backdrop-filter]:bg-background/70 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-3">
        <span className="flex items-center gap-2 font-semibold tracking-tight">
          {/* A mark rather than a bare word. The wordmark alone was a 14px span, which is what a
              page title looks like when nobody has decided the product has an identity. */}
          <span
            aria-hidden
            className="grid size-6 shrink-0 place-items-center rounded-md bg-primary text-[0.7rem] font-bold text-primary-foreground"
          >
            A
          </span>
          <span className="text-sm">AppTrack</span>
        </span>
        <NavLinks />
      </div>
    </nav>
  );
}
