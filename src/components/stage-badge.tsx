import { MAX_STAGE_RANK, describeStage, isStageRank, stageName } from "@/lib/application-stage";
import type { ApplicationStageFields } from "@/lib/application-stage";

/**
 * How far an application actually got, as a row of pips plus the company's own words for it.
 *
 * The pips exist because the number alone doesn't read: "3" means nothing at a glance, while
 * three filled pips out of five is instantly a position in a process. When the loop's length is
 * unknown the ladder is drawn to its full six rungs rather than guessing a shorter one, so an
 * unknown total looks like uncertainty instead of like near-completion.
 *
 * A row with no stage recorded renders as plain "Submitted" with no pips at all — an empty ladder
 * would imply we checked and found no progress, when in fact nothing has been read yet.
 */
export function StageBadge({
  stage,
  className,
}: {
  stage: Pick<ApplicationStageFields, "stage_rank" | "stage_label" | "stage_total">;
  className?: string;
}) {
  const rank = isStageRank(stage.stage_rank) ? stage.stage_rank : null;

  // Rank 0 ("submitted, nobody has looked") draws no ladder either: six empty pips repeated on
  // every waiting row was noise, not information.
  if (rank === null || rank === 0) {
    return (
      <span className={`text-xs text-muted-foreground ${className ?? ""}`}>Submitted</span>
    );
  }

  const known =
    typeof stage.stage_total === "number" && stage.stage_total > 0 && stage.stage_total >= rank;
  const total = known ? (stage.stage_total as number) : MAX_STAGE_RANK;
  const full = describeStage(stage);

  return (
    <span className={`flex flex-col gap-1 ${className ?? ""}`} title={full}>
      <span className="flex items-center gap-1" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            className={`h-1.5 w-3 rounded-full ${
              i < rank ? "bg-moving" : "bg-foreground/15"
            }`}
          />
        ))}
      </span>
      <span className="text-xs font-medium">
        {known ? `Round ${rank} of ${total}` : stageName(rank)}
      </span>
      {stage.stage_label && stage.stage_label !== stageName(rank) ? (
        <span className="max-w-[14rem] truncate text-xs text-muted-foreground">
          {stage.stage_label}
        </span>
      ) : null}
    </span>
  );
}
