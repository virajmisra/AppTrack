"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Mail, PenLine, Plus, Rss } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TIER_ORDER } from "@/lib/posting-filters";
import { CompanyResearchPopover } from "@/components/company-research-popover";
import { StatusSelect } from "@/components/status-select";
import { StageBadge } from "@/components/stage-badge";
import { humanNote } from "@/lib/application-notes";
import { describeStage, isStageRank, stageName } from "@/lib/application-stage";
import { splitBySection } from "@/lib/application-order";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ApplicationRowData, ApplicationSource } from "@/types/database";

const SOURCE_META: Record<ApplicationSource, { label: string; Icon: typeof Rss }> = {
  feed: { label: "From the postings feed", Icon: Rss },
  manual: { label: "Added by hand", Icon: PenLine },
  email: { label: "Detected from email", Icon: Mail },
};

/** "pipeline" keeps the server's ordering, which leads on how far each application actually got;
 * "opportunity" regroups by company tier, best-first, preserving pipeline order inside a tier.
 * Either way the rows are then split into the three sections below.
 *
 * There is deliberately no separate "Progress" mode. One existed briefly, and it answered exactly
 * the same question as the default ordering while doing it slightly worse. */
type SortMode = "pipeline" | "opportunity";

const SORT_OPTIONS: SegmentedOption<SortMode>[] = [
  { value: "pipeline", label: "Pipeline" },
  { value: "opportunity", label: "Opportunity" },
];

const TIER_RANK = new Map(TIER_ORDER.map((tier, i) => [tier, i]));

/** Whole days between two calendar dates, computed in UTC on the date parts alone so the server
 * render and the first client render agree (AGENTS.md invariant 13 — no clock read here; `today`
 * is the server's `nowSeed`). */
function daysBetween(fromIso: string | null, today: string): number | null {
  if (!fromIso) return null;
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${today.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.max(0, Math.round((to - from) / 86_400_000));
}

function SourceIcon({ app }: { app: ApplicationRowData }) {
  const source: ApplicationSource = app.source ?? (app.posting_id ? "feed" : "manual");
  const { label, Icon } = SOURCE_META[source] ?? SOURCE_META.manual;
  return <Icon aria-label={label} className="size-3.5 shrink-0 text-muted-foreground/70" strokeWidth={1.75} />;
}

function RoleCell({ app, muted = false }: { app: ApplicationRowData; muted?: boolean }) {
  const note = humanNote(app.notes);
  return (
    <TableCell className="whitespace-normal">
      <div className={cn("truncate", muted ? "text-muted-foreground" : "text-foreground")} title={app.role_title}>
        {app.job_url ? (
          <a
            href={app.job_url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 hover:underline"
          >
            {app.role_title}
          </a>
        ) : (
          app.role_title
        )}
      </div>
      {note && !muted ? (
        <div className="truncate text-xs text-muted-foreground" title={note}>
          {note}
        </div>
      ) : null}
    </TableCell>
  );
}

function AppliedCell({ app, age }: { app: ApplicationRowData; age?: number | null }) {
  return (
    <TableCell className="text-[0.8125rem] text-muted-foreground tabular-nums">
      <span className="flex items-center gap-1.5">
        <SourceIcon app={app} />
        <span>{formatDate(app.date_applied).replace(/, \d{4}$/, "")}</span>
        {age !== undefined && age !== null ? (
          <span className="text-muted-foreground/60">· {age}d</span>
        ) : null}
      </span>
    </TableCell>
  );
}

function SectionRow({
  title,
  count,
  hint,
  collapsible,
  open,
  onToggle,
}: {
  title: string;
  count: number;
  hint?: string;
  collapsible?: boolean;
  open?: boolean;
  onToggle?: () => void;
}) {
  const content = (
    <span className="flex items-baseline gap-2">
      {collapsible ? (
        <ChevronRight
          aria-hidden
          className={cn("size-3.5 self-center transition-transform", open && "rotate-90")}
        />
      ) : null}
      <span className="text-body font-semibold text-foreground">{title}</span>
      <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
      {hint ? <span className="text-xs text-muted-foreground/70">{hint}</span> : null}
    </span>
  );
  return (
    <TableRow className="border-b-0 hover:bg-transparent">
      <TableCell colSpan={6} className="px-2 pt-7 pb-2">
        {collapsible ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {content}
          </button>
        ) : (
          content
        )}
      </TableCell>
    </TableRow>
  );
}

export function ApplicationsTable({
  rows,
  nowSeed,
  addForm,
}: {
  rows: ApplicationRowData[];
  /** Server render date (`yyyy-mm-dd`) for the "waiting N days" ages. */
  nowSeed: string;
  /** The manual-add form, rendered on the server and revealed by the "Add manually" toggle. */
  addForm?: ReactNode;
}) {
  const [sortMode, setSortMode] = useState<SortMode>("pipeline");
  const [showClosed, setShowClosed] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  const { motion, waiting, closed } = useMemo(() => {
    const ordered =
      sortMode === "pipeline"
        ? rows
        : // Stable sort over the pipeline-ordered rows → tier-then-pipeline.
          [...rows].sort((a, b) => TIER_RANK.get(a.interviewFit)! - TIER_RANK.get(b.interviewFit)!);

    // Shared with /research, which lists your companies in this same order.
    return splitBySection(ordered, sortMode === "pipeline");
  }, [rows, sortMode]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">Sort</span>
          <SegmentedControl
            aria-label="Sort applications"
            options={SORT_OPTIONS}
            value={sortMode}
            onValueChange={setSortMode}
          />
        </div>
        {addForm ? (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={showAdd}
            onClick={() => setShowAdd((v) => !v)}
          >
            <Plus aria-hidden className="size-3.5" />
            {showAdd ? "Close" : "Add manually"}
          </Button>
        ) : null}
      </div>

      {addForm && showAdd ? addForm : null}

      <Table contained={false} className="table-fixed">
        <colgroup>
          <col className="w-28" />
          <col className="w-44" />
          <col />
          <col className="w-32" />
          <col className="w-48" />
          <col className="w-36" />
        </colgroup>
        {/* Sticky on the cells rather than the <thead>: that is what browsers honour reliably,
            and it only works because the table opted out of the overflow wrapper above. */}
        <TableHeader className="[&_th]:sticky [&_th]:top-[var(--nav-h)] [&_th]:z-20 [&_th]:bg-background/90 [&_th]:backdrop-blur-md">
          <TableRow className="hover:bg-transparent">
            <TableHead className="text-xs font-medium text-muted-foreground">Opportunity</TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Company</TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Role</TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Status</TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Progress</TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">Applied</TableHead>
          </TableRow>
        </TableHeader>

        <TableBody>
          <SectionRow title="In motion" count={motion.length} hint="past the resume screen, or something is live" />
          {motion.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="text-xs text-muted-foreground">
                Nothing in motion yet.
              </TableCell>
            </TableRow>
          ) : (
            motion.map((app) => (
              <TableRow key={app.id} className="align-top [&>td]:py-2.5">
                <TableCell>
                  <CompanyResearchPopover company={app.company} fit={app.interviewFit} />
                </TableCell>
                <TableCell className="truncate font-medium" title={app.company}>
                  {app.company}
                </TableCell>
                <RoleCell app={app} />
                <TableCell>
                  <StatusSelect applicationId={app.id} status={app.status} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <StageBadge stage={app} />
                </TableCell>
                <AppliedCell app={app} />
              </TableRow>
            ))
          )}
        </TableBody>

        <TableBody>
          <SectionRow title="Waiting to hear" count={waiting.length} hint="submitted, nothing back yet" />
          {waiting.map((app) => (
            <TableRow key={app.id} className="[&>td]:py-1">
              <TableCell>
                <CompanyResearchPopover company={app.company} fit={app.interviewFit} />
              </TableCell>
              <TableCell className="truncate font-medium" title={app.company}>
                {app.company}
              </TableCell>
              <RoleCell app={app} />
              <TableCell>
                <StatusSelect applicationId={app.id} status={app.status} />
              </TableCell>
              <TableCell className="text-xs text-muted-foreground/70">—</TableCell>
              <AppliedCell app={app} age={daysBetween(app.date_applied, nowSeed)} />
            </TableRow>
          ))}
        </TableBody>

        <TableBody>
          <SectionRow
            title="Closed"
            count={closed.length}
            hint={showClosed ? undefined : "rejected — hidden"}
            collapsible
            open={showClosed}
            onToggle={() => setShowClosed((v) => !v)}
          />
          {showClosed &&
            closed.map((app) => {
              const rank = isStageRank(app.stage_rank) ? app.stage_rank : null;
              return (
                <TableRow key={app.id} className="text-muted-foreground [&>td]:py-1">
                  <TableCell className="text-xs">—</TableCell>
                  <TableCell className="truncate" title={app.company}>
                    {app.company}
                  </TableCell>
                  <RoleCell app={app} muted />
                  <TableCell>
                    <StatusSelect applicationId={app.id} status={app.status} />
                  </TableCell>
                  <TableCell className="truncate text-xs" title={rank !== null ? describeStage(app) : undefined}>
                    {rank !== null && rank > 0 ? `Reached ${stageName(rank).toLowerCase()}` : "At resume screen"}
                  </TableCell>
                  <AppliedCell app={app} />
                </TableRow>
              );
            })}
        </TableBody>
      </Table>
    </div>
  );
}
