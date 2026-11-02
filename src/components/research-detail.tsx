import Link from "next/link";
import { cn } from "@/lib/utils";
import type { CompanyResearch, ResearchEvidence, ResearchRecord } from "@/lib/company-research";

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
          className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs leading-none text-muted-foreground"
        >
          {chip}
        </span>
      ))}
    </div>
  );
}

/** One research record — the evidence chips, the write-up, and where it was read. */
export function RecordBody({ record }: { record: ResearchRecord }) {
  return (
    <>
      {record.evidence && <EvidenceChips evidence={record.evidence} />}
      <p className="max-w-[64ch] font-serif text-body leading-6 text-foreground/90">
        {record.summary}
      </p>
      {(record.researchedAt || record.sources.length > 0) && (
        <p className="text-xs text-muted-foreground/80">
          {[
            record.researchedAt ? `Researched ${record.researchedAt}` : null,
            record.sources.length > 0 ? record.sources.join(" · ") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </>
  );
}

/** Says plainly that what follows is the company level rather than this reader's discipline.
 *
 * Without it the general record reads as research into their role, which is the exact failure the
 * two-layer model exists to prevent: a software intern and a mechanical intern at the same
 * employer go through materially different loops, and showing one to the other under a
 * company-shaped label presents it as research into their situation. */
function GeneralLabel() {
  return (
    <p className="text-xs text-muted-foreground italic">
      Nothing written up for your field yet. This is the company level — how this employer hires
      generally, not what your discipline&apos;s rounds test.
    </p>
  );
}

/** The quiet way out of a gap, offered where somebody just ran into one.
 *
 * Both places this appears are the moment a reader learns nobody has answered their question:
 * either the company has nothing at all, or what it has is the company level rather than their
 * discipline. Deliberately a text link and not a button — it sits inside a popover opened to read
 * one company's loop, and a button there would compete with the thing the popover is for. */
function ContributeLink() {
  return (
    <Link
      href="/research/contribute"
      className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      Research the gaps in your feed →
    </Link>
  );
}

/**
 * The research behind one company's rating.
 *
 * The fallback chain is exclusive rather than cumulative: the reader's own discipline's write-up
 * if there is one, else the company-level record labelled as general, else the batch note, else
 * what the tier means. Each rung exists because the one below it is generic context you fall back
 * to when nothing more specific was written, and stacking them buries the specific thing the
 * popover was opened to read. A company with nothing written up says so rather than letting a
 * batch note read as if it had been researched individually — the same instinct as reporting an
 * unresearched company as "unrated" instead of guessing a tier.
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
      {research.role ? (
        <>
          {research.roleFamilyLabel && (
            <p className="text-xs font-medium text-muted-foreground">{research.roleFamilyLabel}</p>
          )}
          <RecordBody record={research.role} />
        </>
      ) : research.general ? (
        <>
          <GeneralLabel />
          <RecordBody record={research.general} />
          {/* After the write-up rather than beside the label, so the offer to fill the gap does not
              sit between the reader and the record they opened this to read. */}
          <ContributeLink />
        </>
      ) : (
        <>
          <p className="text-muted-foreground italic">
            Rated with a batch of companies — no write-up for this one yet.
          </p>

          {research.tierRationale && (
            <p className="text-xs text-muted-foreground">
              <span className="font-medium">Batch note: </span>
              {research.tierRationale}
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
    </div>
  );
}

/** Shown for a company nothing is known about. Deliberately not phrased as a low rating — it is an
 * absence of research, which is what "unrated" has always meant here. */
export function UnratedDetail() {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        Not researched yet. Nobody has been through this company&apos;s interview process, so it has
        no tier — that&apos;s an absence of information, not a judgement about the company.
      </p>
      <ContributeLink />
    </div>
  );
}
