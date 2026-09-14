"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Popover } from "@base-ui/react/popover";
import { FitBadge } from "@/components/fit-badge";
import { ResearchDetail, UnratedDetail } from "@/components/research-detail";
import { cn } from "@/lib/utils";
import type { CompanyResearch } from "@/lib/company-research";
import type { InterviewFit } from "@/types/database";

/** Answers already fetched, keyed by company AND role family. Module-level (not per-component) so
 * opening the same company on two rows, or reopening one, costs nothing — and so the cache
 * outlives any single row unmounting as the explorer refilters. `null` is a real answer: nothing
 * is known about that company.
 *
 * The family is part of the key because the research is: the same employer's software and
 * mechanical loops are different records, so a cache keyed by company alone would show one
 * discipline's answer on the other discipline's row. */
const cache = new Map<string, CompanyResearch | null>();
/** In-flight requests, so two rows for the same company opened together issue one fetch. */
const inFlight = new Map<string, Promise<CompanyResearch | null>>();

function cacheKey(company: string, roleFamily: string | null | undefined): string {
  return `${roleFamily ?? ""}\u0000${company}`;
}

function fetchResearch(
  company: string,
  roleFamily: string | null | undefined
): Promise<CompanyResearch | null> {
  const key = cacheKey(company, roleFamily);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const query = new URLSearchParams({ company });
  if (roleFamily) query.set("family", roleFamily);

  const request = fetch(`/api/research?${query.toString()}`)
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
    .then((body: { research: CompanyResearch | null }) => {
      cache.set(key, body.research);
      return body.research;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, request);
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
  roleFamily,
  className,
}: {
  company: string;
  fit: InterviewFit;
  /** The family this row is rated as, so the panel explains the same loop the badge rated. Absent
   * on an application row, which carries no description to match a family against — the server
   * then falls back to the reader's profile. */
  roleFamily?: string | null;
  className?: string;
}) {
  const key = cacheKey(company, roleFamily);
  const [state, setState] = useState<LoadState>(() =>
    cache.has(key) ? { status: "ready", research: cache.get(key) ?? null } : { status: "idle" }
  );
  /** Focus target when the panel opens. Without it focus lands on the last focusable child (the
   * "See all research" link), and since the panel scrolls, a long write-up opens scrolled to the
   * bottom with the company name out of view. */
  const headingRef = useRef<HTMLDivElement>(null);

  function handleOpenChange(open: boolean) {
    if (!open) return;
    if (cache.has(key)) {
      setState({ status: "ready", research: cache.get(key) ?? null });
      return;
    }
    setState({ status: "loading" });
    fetchResearch(company, roleFamily).then(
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
