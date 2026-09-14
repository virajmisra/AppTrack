"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fitLabel } from "@/components/fit-badge";
import {
  saveResearchContributions,
  type SavedResearchSummary,
} from "@/app/research/contribute/actions";
import type { ResearchGap } from "@/lib/research-gaps";

/** The shape of a reply, shown in the empty textarea. Only the three required fields, because a
 * placeholder listing every optional one reads as a form to fill in rather than as a reminder of
 * what the reply looks like. */
const PLACEHOLDER = `{
  "records": [
    { "company": "...", "roleFamily": "...", "summary": "..." }
  ]
}`;

/** A React key for a (company, discipline) pair. The pair is what the record is keyed by, so the
 * same company legitimately appears twice when it posts in two of the reader's fields. */
function pairKey(company: string, roleFamily: string): string {
  return `${company} :: ${roleFamily}`;
}

/** The gaps this batch covers, so the reader can see which loops they are about to look up before
 * they copy anything. The posting count is what ranks the list — researching one company answers
 * every posting behind it — so it is printed rather than left implied by the order. */
function GapList({ gaps, remaining }: { gaps: ResearchGap[]; remaining: number }) {
  return (
    <section>
      <h2 className="text-sm font-medium">
        {gaps.length} {gaps.length === 1 ? "company" : "companies"} nobody has researched
      </h2>
      {remaining > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {remaining} more are waiting. Save these and the next batch appears here — a prompt any
          longer than this is one a model stops partway through.
        </p>
      )}

      <ul className="mt-3 divide-y rounded-md border">
        {gaps.map((gap) => (
          <li
            key={pairKey(gap.companyKey, gap.roleFamily)}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2"
          >
            <div className="min-w-0">
              <span className="text-sm font-medium">{gap.company}</span>{" "}
              <span className="text-xs text-muted-foreground">
                {/* The label, falling back to the raw id: a stored profile can name a family a
                    later edit to role-families.json removed, and the id still says which loop the
                    write-up is meant to cover. */}
                {gap.roleFamilyLabel ?? gap.roleFamily}
              </span>
              {gap.exampleTitles.length > 0 && (
                <p className="truncate text-xs text-muted-foreground/80">
                  {gap.exampleTitles.join(" · ")}
                </p>
              )}
            </div>
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              {gap.postingCount} {gap.postingCount === 1 ? "posting" : "postings"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What landed, named company by company. A bare "12 saved" cannot tell a contributor the thing
 * most likely to have gone wrong — that a write-up meant for their own discipline was filed under
 * the company level, where a reader in another field will be shown it. */
function SavedSummary({ summary }: { summary: SavedResearchSummary }) {
  return (
    <section className="rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">Published</h2>
        <span className="text-sm text-muted-foreground">
          {summary.saved} {summary.saved === 1 ? "write-up" : "write-ups"}
          {summary.tiersRecorded > 0 ? ` · ${summary.tiersRecorded} with a rating for you` : ""}
        </span>
      </div>

      <ul className="mt-3 flex flex-col gap-1 text-sm">
        {summary.records.map((record) => (
          <li key={pairKey(record.company, record.roleFamily)}>
            <span className="font-medium">{record.company}</span>
            <span className="text-muted-foreground">
              {" — "}
              {record.roleFamilyLabel ?? record.roleFamily}
              {record.tier ? ` · ${fitLabel(record.tier)} for you` : ""}
            </span>
          </li>
        ))}
      </ul>

      <p className="mt-3 text-xs text-muted-foreground">
        Reload this page to pick up the next batch. The companies above are no longer gaps.
      </p>
    </section>
  );
}

/**
 * The copy-paste research contribution, built on the resume review's shape: a prompt to copy, a
 * reply to paste, and the result rendered underneath without a round trip the reader has to
 * notice.
 *
 * The sharing notice is in the UI and not only in the prompt. The prompt tells the model what the
 * rules are; this tells the person what happens when they press the button, which is what somebody
 * should know before publishing into a pool other people read. Burying it in a prompt they may
 * never read past the first line is not telling them.
 */
export function ResearchContributePanel({
  prompt,
  gaps,
  remaining,
}: {
  prompt: string;
  gaps: ResearchGap[];
  remaining: number;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedResearchSummary | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the prompt below is still selectable by hand.
      setError("Could not copy automatically — select the prompt and copy it manually.");
    }
  }

  async function onSubmit(formData: FormData) {
    setError(null);
    setIsSaving(true);
    try {
      setSaved(await saveResearchContributions(formData));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        What you publish here is shared. Every AppTrack user sees your write-up of a company&apos;s
        interview loop, which is what makes the reading worth doing once rather than once per
        person. A Ready now / Target / Reach rating is not shared: it describes your own
        preparation, so it is recorded against you and nobody else&apos;s view changes.
      </p>

      <GapList gaps={gaps} remaining={remaining} />

      <section>
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium">1. Copy this prompt</h2>
          <Button type="button" variant="outline" onClick={copy}>
            {copied ? "Copied" : "Copy prompt"}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Paste it into Claude, or whichever model you trust to look things up. It carries the
          companies above and the rules a write-up has to follow.
        </p>
        <pre className="mt-3 max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">
          {prompt}
        </pre>
      </section>

      <section>
        <h2 className="text-sm font-medium">2. Paste the reply</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          The whole reply is fine — a code fence or a sentence of preamble is handled. A company the
          model found nothing about belongs left out rather than filled in with a guess.
        </p>
        <form action={onSubmit} className="mt-3 flex flex-col gap-3">
          <textarea
            name="research"
            rows={8}
            required
            className="w-full rounded-md border p-3 font-mono text-xs"
            placeholder={PLACEHOLDER}
          />
          <div>
            <Button type="submit" disabled={isSaving}>
              {isSaving ? "Publishing…" : "Publish research"}
            </Button>
          </div>
        </form>
        {error ? (
          <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </section>

      {saved ? <SavedSummary summary={saved} /> : null}
    </div>
  );
}
