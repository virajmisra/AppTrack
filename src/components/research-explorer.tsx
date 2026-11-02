"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import { FitBadge, fitLabel } from "@/components/fit-badge";
import { EvidenceChips } from "@/components/research-detail";
import type { ResearchListing, ResearchSection } from "@/lib/company-research";
import { normalizeCompanyName } from "@/lib/company-name";
import type { InterviewFit } from "@/types/database";
import { formatDate, formatRelativeTime } from "@/lib/format";

const noopSubscribe = () => () => {};

/** How long ago this company's record was read, under its name. The relative string depends on
 * `Date.now()`, so it follows the same `useSyncExternalStore` pattern as `relative-time.tsx`:
 * the server emits "…" and the client renders the real value, which keeps hydration stable. */
function LastResearched({ iso }: { iso: string }) {
  const label = useSyncExternalStore(
    noopSubscribe,
    () => formatRelativeTime(iso),
    () => "…"
  );
  return (
    <span className="text-xs text-muted-foreground" title={formatDate(iso)}>
      Last researched at: {label}
    </span>
  );
}

type TierFilter = InterviewFit | "all";

/** Matches a company by name, and also by both of its write-ups — so searching "HireVue" or
 * "take-home" surfaces every company whose loop involves one, which is the question this page
 * exists to answer. The batch note is deliberately not searched: it is shared boilerplate, and
 * matching on it would return the whole batch for a word only one company's write-up justifies. */
function matches(listing: ResearchListing, query: string): boolean {
  const haystack =
    `${listing.company} ${listing.role?.summary ?? ""} ${listing.general?.summary ?? ""}`.toLowerCase();
  return haystack.includes(query);
}

/** One company's write-up, under the label saying which layer it is. The label matters most when
 * it reads "General": without it the company-level record looks like research into the reader's
 * own discipline, which is exactly what keying the record by role family exists to prevent. */
function Record({ record, label }: { record: ResearchListing["role"]; label: string | null }) {
  if (!record) return null;
  return (
    <>
      {label && <p className="text-xs font-medium text-muted-foreground">{label}</p>}
      {record.evidence && <EvidenceChips evidence={record.evidence} />}
      {/* Capped measure. These write-ups are several hundred words each, and at the page's full
          `max-w-6xl` they ran about 150 characters per line — roughly double a readable measure,
          which is what turned this page into a wall of text. Set in the serif reading face so
          the prose reads as something to read, not another column to scan. */}
      <p className="max-w-[64ch] font-serif text-body leading-6 text-foreground/90 text-pretty">
        {record.summary}
      </p>
      {record.sources.length > 0 && (
        <p className="text-xs text-muted-foreground/80">{record.sources.join(" · ")}</p>
      )}
    </>
  );
}

export function ResearchExplorer({
  sections,
  applicationOrder = [],
}: {
  sections: ResearchSection[];
  /** Normalized company keys in the order the viewer's Applications page lists them. Those
   * companies lead their tier in that order; everything else keeps the record's own order. */
  applicationOrder?: string[];
}) {
  const appliedRank = useMemo(
    () => new Map(applicationOrder.map((key, i) => [key, i])),
    [applicationOrder]
  );
  const [query, setQuery] = useState("");
  const [tierFilter, setTierFilter] = useState<TierFilter>("all");

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sections
      .filter((section) => tierFilter === "all" || section.tier === tierFilter)
      .map((section) => ({
        ...section,
        groups: section.groups
          .map((group) => ({
            ...group,
            companies: needle
              ? group.companies.filter((listing) => matches(listing, needle))
              : group.companies,
          }))
          .filter((group) => group.companies.length > 0),
      }))
      .filter((section) => section.groups.length > 0);
  }, [sections, query, tierFilter]);

  const shown = filtered.reduce(
    (sum, section) => sum + section.groups.reduce((n, g) => n + g.companies.length, 0),
    0
  );
  const total = sections.reduce((sum, section) => sum + section.total, 0);
  const written = sections.reduce(
    (sum, section) =>
      sum +
      section.groups.reduce((n, g) => n + g.companies.filter((c) => !c.thin).length, 0),
    0
  );

  const tierOptions: SegmentedOption<TierFilter>[] = [
    { value: "all", label: "All", count: total },
    ...sections.map((section) => ({
      value: section.tier as TierFilter,
      label: fitLabel(section.tier),
      count: section.total,
    })),
  ];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search companies or what their loop involves…"
          aria-label="Search research"
          className="w-full sm:max-w-sm"
        />
        <SegmentedControl
          aria-label="Filter by tier"
          options={tierOptions}
          value={tierFilter}
          onValueChange={setTierFilter}
        />
      </div>

      <p className="text-sm text-muted-foreground">
        {query.trim() || tierFilter !== "all"
          ? `${shown} of ${total} companies`
          : `${total} companies · ${written} with a write-up`}
      </p>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          Nothing matches that search.
        </div>
      ) : (
        filtered.map((section) => (
          <section key={section.tier} className="flex flex-col gap-3">
            <div className="sticky top-0 z-10 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border bg-background/90 py-2 backdrop-blur">
              <FitBadge fit={section.tier} />
              <span className="text-xs text-muted-foreground">
                {(() => {
                  // While a search is narrowing the list, the tier's full count next to two visible
                  // rows reads as a bug. Show what's actually on screen, with the total behind it.
                  const visible = section.groups.reduce((n, g) => n + g.companies.length, 0);
                  return visible === section.total
                    ? `${section.total} companies`
                    : `${visible} of ${section.total} companies`;
                })()}
              </span>
            </div>

            {section.tierNote && (
              <p className="text-sm text-muted-foreground">
                <span className="font-medium text-foreground/80">What this tier means: </span>
                {section.tierNote}
              </p>
            )}

            {/* One list per tier rather than one per batch: the batches carry no heading of their
                own, and flattening them lets your own companies lead in Applications order. Each
                row keeps its batch's date as the fallback for "Last researched". */}
            <ul className="flex flex-col divide-y divide-border/60">
              {section.groups
                .flatMap((group) =>
                  group.companies.map((listing) => ({ listing, batchIso: group.researchedAt }))
                )
                .map((entry, i) => ({
                  ...entry,
                  rank: appliedRank.get(normalizeCompanyName(entry.listing.company)),
                  i,
                }))
                .sort(
                  (a, b) =>
                    (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.i - b.i
                )
                .map(({ listing, batchIso, rank }) => (
                  <li
                    key={listing.company}
                    className="grid gap-1 py-2 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-3"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium">{listing.company}</span>
                      {rank !== undefined && (
                        <span className="text-xs text-foreground/70">You applied</span>
                      )}
                      {(() => {
                        // The date of the write-up the row actually shows, so the line describes
                        // the prose beside it rather than whichever batch the company sat in.
                        const iso =
                          listing.role?.researchedAt ?? listing.general?.researchedAt ?? batchIso;
                        return iso ? <LastResearched iso={iso} /> : null;
                      })()}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {listing.role ? (
                        <Record record={listing.role} label={listing.roleFamilyLabel} />
                      ) : listing.general ? (
                        <Record record={listing.general} label="General — how this employer hires" />
                      ) : (
                        <p className="text-sm text-muted-foreground italic">
                          Rated with this batch — no write-up for this one yet.
                        </p>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
