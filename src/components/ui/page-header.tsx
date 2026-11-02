import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The band at the top of every page: title, one line of explanation, and any page-level meta.
 *
 * It exists because the app had no typographic scale. Every page opened with a `text-2xl` title
 * and then dropped straight to `text-sm` body copy, so the only sizes on screen were 24px, 14px
 * and 12px — a two-step scale with nothing in the middle. Nothing established what mattered, and
 * the result read as undifferentiated plain text. The title here is a real display size, and the
 * band closes with a rule so the page's content starts somewhere visible.
 *
 * The title is 32px with tight tracking and the description is 15px in near-foreground rather
 * than 14px muted grey: the header is the one place on each page that says what the page is, and
 * at the old sizes it read like the body copy under it.
 *
 * `description` is deliberately width-capped. Running prose across the full `max-w-6xl` content
 * column is about 150 characters per line, roughly twice a comfortable measure. */
export function PageHeader({
  title,
  description,
  meta,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Right-aligned, small, secondary — freshness stamps and the like. Centred on the title's line
   * rather than floated, so it can't drift when the title wraps. */
  meta?: ReactNode;
  /** Toolbar row: search, filters, sort. Sits below the description, inside the band. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-col gap-5 border-b border-border/70 pb-6", className)}>
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <h1 className="text-title font-semibold tracking-[-0.025em] text-balance">{title}</h1>
          {meta ? <div className="text-detail tabular-nums">{meta}</div> : null}
        </div>
        {description ? (
          <p className="max-w-[68ch] text-body leading-relaxed text-foreground/75 text-pretty">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </header>
  );
}

/** Section label inside a page — the rung between the page title and body copy that the old
 * scale skipped entirely. */
export function SectionHeading({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <h2 className={cn("text-section font-semibold", className)}>{children}</h2>;
}
