"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateApplicationStatus } from "@/app/applications/actions";
import { cn } from "@/lib/utils";
import type { ApplicationStatus } from "@/types/database";

const STATUSES: { value: ApplicationStatus; label: string }[] = [
  { value: "applied", label: "Applied" },
  { value: "oa", label: "OA" },
  { value: "interview", label: "Interview" },
  { value: "offer", label: "Offer" },
  { value: "rejected", label: "Rejected" },
];

const LABEL = Object.fromEntries(STATUSES.map((s) => [s.value, s.label])) as Record<
  ApplicationStatus,
  string
>;

/** Colour carries "is this moving?", not the label. Applied and rejected stay neutral; the
 * statuses where something is actually happening get the one bright dot. */
export const STATUS_DOT: Record<ApplicationStatus, string> = {
  applied: "bg-muted-foreground/50",
  oa: "bg-moving",
  interview: "bg-moving",
  offer: "bg-offer",
  rejected: "bg-muted-foreground/30",
};

/**
 * The status cell, as a quiet chip that becomes a dropdown on hover/focus.
 *
 * Two fixes over the stock trigger. Base UI's `Select.Value` renders the raw *value* unless the
 * root is given `items`, so every row read `oa` / `applied` while the menu said "OA" / "Applied".
 * And a bordered trigger on each of ~300 rows made the status column the heaviest thing on the
 * page, for a control used a few times a week — the border now only appears on hover/focus.
 */
export function StatusSelect({
  applicationId,
  status,
}: {
  applicationId: string;
  status: ApplicationStatus;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <Select
      items={STATUSES}
      value={status}
      disabled={isPending}
      onValueChange={(value) => {
        startTransition(async () => {
          await updateApplicationStatus(applicationId, value as ApplicationStatus);
          router.refresh();
        });
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label="Application status"
        className="-ml-2 border-transparent bg-transparent text-[0.8125rem] hover:border-input focus-visible:border-ring dark:bg-transparent dark:hover:bg-input/30 [&>svg]:opacity-0 [&:hover>svg]:opacity-100 [&:focus-visible>svg]:opacity-100"
      >
        <SelectValue>
          {(value: ApplicationStatus) => (
            <>
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[value] ?? STATUS_DOT.applied)}
              />
              <span className={value === "rejected" ? "text-muted-foreground" : undefined}>
                {LABEL[value] ?? value}
              </span>
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {STATUSES.map((s) => (
          <SelectItem key={s.value} value={s.value}>
            {s.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
