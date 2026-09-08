"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface FilterChipOption<T extends string> {
  value: T;
  label: string;
  /** Optional trailing count. Callers are expected to make this faceted — the number of rows
   * selecting the chip would show — since a count that disagrees with the result is worse than
   * no count at all. */
  count?: number;
  /** Rendered before the label, e.g. a tier dot. */
  icon?: React.ReactNode;
}

/**
 * A multi-select row of filter chips: each chip is an independent toggle, and **no selection
 * means no constraint**, which is what lets the row drop the "All" chip that a single-select
 * segmented control needs. Clicking a lit chip clears it.
 *
 * Distinct from `SegmentedControl` (still the right primitive for a one-of-N view switch) in
 * both semantics and a11y: these are `aria-pressed` toggle buttons in a plain group, each in the
 * tab order, rather than a roving-tabindex radiogroup where arrow keys change the value.
 */
export function FilterChips<T extends string>({
  options,
  selected,
  onToggle,
  "aria-label": ariaLabel,
  className,
}: {
  options: FilterChipOption<T>[];
  selected: ReadonlySet<T>;
  onToggle: (value: T) => void;
  "aria-label"?: string;
  className?: string;
}) {
  if (options.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex flex-wrap gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5",
        className
      )}
    >
      {options.map((option) => {
        const active = selected.has(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            data-active={active || undefined}
            onClick={() => onToggle(option.value)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {option.icon}
            {option.label}
            {option.count !== undefined && (
              <span
                className={cn(
                  "tabular-nums text-xs",
                  active ? "text-muted-foreground" : "text-muted-foreground/70"
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
