"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { saveResumeAssessment } from "@/app/onboarding/resume/actions";
import type { ResumeAssessment } from "@/lib/resume-assessment";

const READINESS_LABEL: Record<ResumeAssessment["readiness"], string> = {
  ready_now: "Ready now",
  target: "Target",
  reach: "Reach",
};

/** Prompt on the left of the flow, paste-back on the right of it. A client component because the
 * copy button and the parse error both need local state, and because the assessment should appear
 * immediately after saving rather than after a round trip the user has to notice. */
export function ResumeReviewPanel({
  prompt,
  existing,
}: {
  prompt: string;
  existing: ResumeAssessment | null;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<ResumeAssessment | null>(existing);
  const [isSaving, setIsSaving] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the textarea below is still selectable by hand.
      setError("Could not copy automatically — select the prompt and copy it manually.");
    }
  }

  async function onSubmit(formData: FormData) {
    setError(null);
    setIsSaving(true);
    try {
      setSaved(await saveResumeAssessment(formData));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="mt-8 flex flex-col gap-8">
      <section>
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium">1. Copy this prompt</h2>
          <Button type="button" variant="outline" onClick={copy}>
            {copied ? "Copied" : "Copy prompt"}
          </Button>
        </div>
        <pre className="mt-3 max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">
          {prompt}
        </pre>
      </section>

      <section>
        <h2 className="text-sm font-medium">2. Paste Claude&apos;s reply</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          The whole reply is fine — a code fence or a sentence of preamble is handled.
        </p>
        <form action={onSubmit} className="mt-3 flex flex-col gap-3">
          <textarea
            name="assessment"
            rows={8}
            required
            className="w-full rounded-md border p-3 font-mono text-xs"
            placeholder={'{\n  "score": 68,\n  "readiness": "target",\n  ...\n}'}
          />
          <div>
            <Button type="submit" disabled={isSaving}>
              {isSaving ? "Saving…" : "Save assessment"}
            </Button>
          </div>
        </form>
        {error ? (
          <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </section>

      {saved ? (
        <section className="rounded-lg border p-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-sm font-medium">Your assessment</h2>
            <span className="text-sm">
              <span className="font-semibold">{saved.score}</span>
              <span className="text-muted-foreground">/100 · {READINESS_LABEL[saved.readiness]}</span>
            </span>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{saved.summary}</p>

          {saved.strengths.length > 0 ? (
            <>
              <h3 className="mt-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">Strengths</h3>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {saved.strengths.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {saved.gaps.length > 0 ? (
            <>
              <h3 className="mt-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">Gaps</h3>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {saved.gaps.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {saved.roleFamilyFit.length > 0 ? (
            <>
              <h3 className="mt-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">By field</h3>
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {saved.roleFamilyFit.map((fit) => (
                  <li key={fit.familyId}>
                    <span className="font-medium">{fit.familyId}</span>
                    <span className="text-muted-foreground"> — {fit.fit}. {fit.why}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
