"use client";

import { useSyncExternalStore } from "react";
import { formatRelativeTime, isSyncOnSchedule } from "@/lib/format";
import { cn } from "@/lib/utils";

const noopSubscribe = () => () => {};

/** Server snapshot: no dot colour and an ellipsis, since neither can be known without a clock. */
const SERVER_SNAPSHOT = "pending|Synced …";

/** Freshness as a small status pill: a dot that is sea-glass while the scheduled sync is on time
 * and turns orange once it is late, plus "Synced 2h ago".
 *
 * "Xm ago" and the dot's colour both depend on Date.now() at render time, which differs between
 * the server-rendered HTML and the client hydration pass — computing either directly would trigger
 * a hydration mismatch. useSyncExternalStore's getServerSnapshot lets the server render a stable
 * placeholder while the client renders the real value. Both values travel in one string so the
 * snapshot stays a primitive React can compare by value. */
export function LastSynced({ lastSyncedAt }: { lastSyncedAt: string | null }) {
  const snapshot = useSyncExternalStore(
    noopSubscribe,
    () =>
      `${isSyncOnSchedule(lastSyncedAt, Date.now()) ? "on-schedule" : "late"}|${
        lastSyncedAt ? `Synced ${formatRelativeTime(lastSyncedAt)}` : "Never synced"
      }`,
    () => SERVER_SNAPSHOT
  );
  const [state, label] = snapshot.split("|");

  return (
    <p className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-detail text-foreground/80">
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          state === "on-schedule" && "bg-moving shadow-[0_0_0_3px] shadow-moving/20",
          state === "late" && "bg-owed shadow-[0_0_0_3px] shadow-owed/20",
          state === "pending" && "bg-muted-foreground/40"
        )}
      />
      {state === "late" && <span className="sr-only">Sync is late.</span>}
      {label}
    </p>
  );
}
