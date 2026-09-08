"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Popover } from "@base-ui/react/popover";
import { FitBadge } from "@/components/fit-badge";
import { ResearchDetail, UnratedDetail } from "@/components/research-detail";
import { cn } from "@/lib/utils";
import type { CompanyResearch } from "@/lib/company-research";
import type { InterviewFit } from "@/types/database";

/** Answers already fetched, keyed by company name. Module-level (not per-component) so opening the
 * same company on two rows, or reopening one, costs nothing — and so the cache outlives any single
 * row unmounting as the explorer refilters. `null` is a real answer: that company is unrated. */
const cache = new Map<string, CompanyResearch | null>();
/** In-flight requests, so two rows for the same company opened together issue one fetch. */
const inFlight = new Map<string, Promise<CompanyResearch | null>>();

function fetchResearch(company: string): Promise<CompanyResearch | null> {
  const existing = inFlight.get(company);
  if (existing) return existing;

  const request = fetch(`/api/research?company=${encodeURIComponent(company)}`)
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
    .then((body: { research: CompanyResearch | null }) => {
      cache.set(company, body.research);
      return body.research;
    })
    .finally(() => {
      inFlight.delete(company);
    });

  inFlight.set(company, request);
  return request;
}

/** One member per status so the discriminant narrows — grouping the three payload-free states into
 * a single member leaves `research` unreachable after the ternary chain that renders them. */
type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; research: CompanyResearch | null };

/**
 * The Opportunity badge, made explainable: clicking it opens the research behind that company's
 * rating.
 *
 * The rationale is fetched on open rather than shipped with the page — see `/api/research`. A
 * click (not hover) opens it so it works on touch and can be read at leisure without the panel
 * chasing the pointer; Base UI's popover handles the focus trap, Escape and outside-click.
 */
export function CompanyResearchPopover({
  company,
  fit,
  className,
}: {
  company: string;
  fit: InterviewFit;
  className?: string;
}) {
  const [state, setState] = useState<LoadState>(() =>
    cache.has(company) ? { status: "ready", research: cache.get(company) ?? null } : { status: "idle" }
  );
  /** Focus target when the panel opens. Without it focus lands on the last focusable child (the
   * "See all research" link), and since the panel scrolls, a long write-up opens scrolled to the
   * bottom with the company name out of view. */
  const headingRef = useRef<HTMLDivElement>(null);

  function handleOpenChange(open: boolean) {
    if (!open) return;
    if (cache.has(company)) {
      setState({ status: "ready", research: cache.get(company) ?? null });
      return;
    }
    setState({ status: "loading" });
    fetchResearch(company).then(
      (research) => setState({ status: "ready", research }),
      () => setState({ status: "error" })
    );
  }

  return (
    <Popover.Root onOpenChange={handleOpenChange}>
      <Popover.Trigger
        aria-label={`Why ${company} is rated this way`}
        className={cn(
          "cursor-pointer rounded-full transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          className
        )}
      >
        <FitBadge fit={fit} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
          <Popover.Popup
            initialFocus={headingRef}
            className="max-h-[24rem] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg outline-none"
          >
            <div ref={headingRef} tabIndex={-1} className="mb-2 flex flex-wrap items-center gap-2 outline-none">
              <FitBadge fit={fit} />
              <Popover.Title className="text-sm font-medium">{company}</Popover.Title>
            </div>

            {state.status === "loading" || state.status === "idle" ? (
              <p className="text-sm text-muted-foreground">Loading research…</p>
            ) : state.status === "error" ? (
              <p className="text-sm text-muted-foreground">
                Couldn&apos;t load the research for this company.
              </p>
            ) : state.research ? (
              <ResearchDetail research={state.research} />
            ) : (
              <UnratedDetail />
            )}

            <Link
              href="/research"
              className="mt-3 inline-block text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              See all research →
            </Link>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
