# Applications tracking

The tracker: rows, what you owe, how far an application got, and how email reconciliation fills it in.

**Applications tracking** is a separate, independent flow: `applications` + `application_status_events` tables, server actions in `src/app/applications/actions.ts`. It has no dependency on the fit/eligibility filters above — marking something applied or adding one manually always works regardless of whether it'd currently pass the Postings tab's filters. A row hides its posting from the Postings tab the moment it exists (`applicationMatchesPosting` in `src/lib/application-match.ts` — exact `posting_id`/`job_url`, else same company + ≥60% title-word overlap; a row pinned by id/url never *also* fuzzy-hides that company's sibling roles).

**Application auto-detection** keeps the tracker current without manual clicks, and the reading of each email is done by the Claude session, not by code. The app has no Gmail credentials of its own (deliberately — it avoids a Google OAuth app and refresh token in `.env.local`), so the **hourly check** must fetch the mail with its own tools regardless; since it has already read every message, it also says what each one means. The `GET` on `/api/applications/reconcile` returns the authoritative `classificationContract` describing exactly what to post back — read it from there rather than from a copy in prose, which drifts. `src/lib/reconcile.ts` then does the parts that are lookups rather than acts of reading: resolving the company against `target-companies.json`, linking a posting, deduping, and writing an `applications` row tagged `source='email'`, either `'confirmed'` or `'pending'` (queued in the amber strip on the Applications page for a one-click confirm; "Not me" deletes the row and the posting returns). `source_ref` (the Gmail message id) makes re-runs idempotent.

**What the user still owes** is tracked separately from where an application stands, because `status` cannot answer "is anyone waiting on me?" — a row sitting in `oa` looks identical whether the assessment invitation is unopened or the assessment was submitted three weeks ago. Two real applications had already gone quiet inside that blind spot before this existed (a pymetrics assessment that lapsed after its 3-day window, and half of a two-part <COMPANY_9> request whose *other* half was done). Migration `0006` adds `action_needed` (one imperative sentence; null — the normal state — means nothing is owed), `action_due_at` (null = open-ended, and an undated action is **never** overdue however old, because plenty of real requests carry no deadline and an invented one cries wolf), `action_raised_at` and `action_source_ref`. `src/lib/application-actions.ts` is the pure, fixture-tested half — `describeActionUrgency`, `sortByActionUrgency`, and `deriveActionUpdate`, whose rules are that a rejection clears any action outright, a completion receipt clears it, a **re-sent reminder for the same task changes nothing** (reminder mail routinely drops the deadline the first invitation stated, and overwriting a real due date with null loses the only urgency signal there is), and anything else replaces what was there. The `EmailClassification` contract gains `actionNeeded` / `actionDueAt` / `clearsAction`, all optional so a caller that omits them behaves exactly as before. The consequence for `reconcile.ts` is the real change: `alreadyTracked` became `findTrackedApplication` and returns the row, because an email about an application we already track is no longer noise to discard — it is precisely where "you owe them an assessment" and "you've now done it" both live. Such an email still never inserts a second row. It may change the action and the stage, and a high-confidence rejection also sets `status` to `rejected` (`src/lib/application-status.ts`). Before that, five turn-downs in one week left their rows in `applied`. No other status is taken from a follow-up, because a follow-up is matched to its row by company and a fuzzy title overlap and there is no confirm step on an existing row; a low-confidence rejection still clears the action and records the stage. `src/components/action-needed.tsx` renders the strip above the amber detection queue, overdue first and most-overdue at the top (the oldest miss is the likeliest to still be salvageable), with undated actions sorted oldest-first so a long-ignored request rises rather than sinking. It takes a server `nowSeed` rather than reading the clock, the same trick the Postings tab uses for date bucketing — the `useSyncExternalStore` "…" placeholder isn't an option when the value decides the row's colour and position — and `/applications` is therefore `force-dynamic`, since a prerendered page would bake that seed at build time and go on calling a passed deadline "due today". "Done" clears an action by hand and deliberately does **not** touch `status`: finishing an assessment says nothing about whether you passed it.

**How far an application actually got** is the third axis, added because neither of the other two
carries it. `status` is a five-value bucket and `action_needed` says who is waiting on whom;
between them they still cannot answer "which round am I in, and what have I already cleared?",
which is the question that decides what to prepare for. <COMPANY_9> is the case that forced it: five
separate emails recorded the application being received, then reviewed with a <ASSESSMENT_NAME> Profile
requested, then that profile submitted, then a "we're still interested in you as a candidate"
follow-up — and every one of them left the row reading a flat `applied`. <COMPANY_7>'s mail opened
"you have made it to the next step in the application process" and also read `applied`. Migration
`0007` adds `stage_rank` (an ordinal 0-6 on the generic ladder in `src/lib/application-stage.ts`,
so companies that name their rounds incompatibly still compare), `stage_label` (the company's own
wording, which the rung name cannot carry), `stage_total` (rounds in the loop when known — null
renders as "First round" rather than a fabricated "Round 1 of 4"), `stage_reached_at` and
`stage_source_ref`. The rule that matters is that **`stage_rank` is a high-water mark and never
decreases**: a rejection preserves the furthest rung reached, because losing at the final round
and losing at the resume screen are different signals and this is the only column that tells them
apart afterwards; and an out-of-order courtesy nudge ("we're still reviewing applicants", which
routinely lands after an assessment was submitted) cannot walk the stage backwards. `stage_total`
is still allowed to fill in later without moving the rank, since it usually comes from the
interview research rather than the mail, and a total lower than the rank already reached is
discarded rather than rendered as "Round 5 of 2". `EmailClassification` gains `stageRank` /
`stageLabel` / `stageTotal`, all optional so a caller written before this behaves exactly as it
did, and the keyword fallback parser deliberately reads **no** stage at all — inferring "you
cleared a round" from set phrases is precisely the guess that mis-files real mail, and a wrong
advancement is worse than none. `reconcile.ts` runs `applyStageUpdate` alongside
`applyActionUpdate` rather than folding them together, because one email routinely does both and
neither implies the other. The Applications table gains a **Progress** column
(`src/components/stage-badge.tsx` — pips plus the company's own words, drawn to six rungs when the
loop's length is unknown so uncertainty doesn't read as near-completion), and the tab's **default
ordering now leads on the stage**: `sortByPipeline` in `page.tsx` puts rejected rows last, then
sorts by `compareStageProgress`, and only then falls back to `STATUS_RANK` and recency. That
inversion is the point — sorting on `status` first put <COMPANY_9>, which had cleared a resume screen and
submitted an assessment, into the same undifferentiated block as the ~146 other rows reading
`applied`, several screens below the fold. A separate **Progress** sort mode existed briefly and
was removed: it answered the same question as the default ordering while doing it slightly worse,
floating rejected rows that had reached a late round above live ones. `scripts/backfill-stage.ts` seeds rows that pre-date the column,
from `status` (an `oa` row demonstrably reached an assessment) and from a short hand-checked list
of threads that were actually read; rows in `applied` with no email evidence are left null rather
than seeded to rank 0, because "nobody has read the mail" and "we read it and it hadn't moved" are
different statements and only the second is a stage.

`src/lib/application-emails.ts`'s keyword/regex parser is now only the **fallback**, used for an email posted with no `classification`. It is kept working (and fixture-tested — `npm test`) so the endpoint degrades rather than fails, but it should not be the primary path: reading meaning off fixed phrases mis-parses real mail in ways an actual reading doesn't ("we can't move forward with your application" recorded as `applied` because that wording wasn't in the rejection list; a leading requisition id swallowing a job title; a spelled-out company name landing in the role field). Wanting to add another phrase to a marker list in that file is the signal to classify in the session instead.

**Staging applications via browser automation**: `applicant-profile.json` and `applicant-credentials.json` (repo root, both gitignored — real PII and per-tenant ATS logins) feed a chat-driven workflow that opens a posting's real application form, fills it, and **stops on the Review page** so the user submits. Never an automated app feature, always driven live in conversation, and the specific postings are listed for approval before any are staged. The procedure lives in `.claude/skills/stage-application/SKILL.md`.
