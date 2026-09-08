import { cn } from "@/lib/utils";
import type { CompanyResearch, ResearchEvidence } from "@/lib/company-research";

/** The hard numbers candidate reports carry, rendered as chips above the prose so the basis for a
 * rating is skimmable without reading the paragraph. Each is independently optional — the research
 * pass records what it found, so a missing one means "not reported", never zero. */
export function EvidenceChips({ evidence }: { evidence: ResearchEvidence }) {
  const chips: string[] = [];
  if (evidence.difficulty != null) chips.push(`${evidence.difficulty}/5 difficulty`);
  if (evidence.positivePct != null) chips.push(`${evidence.positivePct}% positive`);
  if (evidence.medianDays != null) chips.push(`${evidence.medianDays}-day median`);
  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <span
          key={chip}
          className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[0.7rem] leading-none text-muted-foreground"
        >
          {chip}
        </span>
      ))}
    </div>
  );
}

/**
 * The research behind one company's rating.
 *
 * A company that has its own write-up shows *only* that: the batch note and the tier's standing
 * definition are the generic context you fall back to when nothing was written about this company
 * specifically, and repeating them under a real write-up buries it. So the fallback chain is
 * exclusive rather than cumulative — company write-up, else batch note, else what the tier means.
 * A company with no write-up of its own says so rather than letting a batch note read as if it had
 * been researched individually — the same instinct as reporting an unresearched company as
 * "unrated" instead of guessing a tier.
 */
export function ResearchDetail({
  research,
  className,
}: {
  research: CompanyResearch;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2 text-sm", className)}>
      {research.evidence && <EvidenceChips evidence={research.evidence} />}

      {research.why ? (
        <p className="text-foreground/90">{research.why}</p>
      ) : (
        <>
          <p className="text-muted-foreground italic">
            Rated with a batch of companies — no company-specific write-up yet.
          </p>

          {research.groupNote && (
            <p className="text-xs text-muted-foreground">
              <span className="font-medium">Batch note: </span>
              {research.groupNote}
            </p>
          )}

          {research.tierNote && (
            <p className="border-t border-border/60 pt-2 text-xs text-muted-foreground">
              <span className="font-medium">What this tier means: </span>
              {research.tierNote}
            </p>
          )}
        </>
      )}

      {(research.researchedAt || research.sources.length > 0) && (
        <p className="text-[0.7rem] text-muted-foreground/80">
          {[
            research.researchedAt ? `Researched ${research.researchedAt}` : null,
            research.sources.length > 0 ? research.sources.join(" · ") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </div>
  );
}

/** Shown for a company that isn't in the tier file at all. Deliberately not phrased as a low
 * rating — it is an absence of research, which is what "unrated" has always meant here. */
export function UnratedDetail() {
  return (
    <p className="text-sm text-muted-foreground">
      Not researched yet. This company hasn&apos;t been through a research pass, so it has no tier —
      that&apos;s an absence of information, not a judgement about the company.
    </p>
  );
}
