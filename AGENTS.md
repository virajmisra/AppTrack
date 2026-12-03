<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Commands

| Task | Command |
| --- | --- |
| Dev server | `npm run dev` — single-user with no `NEXT_PUBLIC_SUPABASE_*` set, accounts on when they are |
| Tests | `npm test` — runs under `--experimental-strip-types`, so test files import siblings with an explicit `.ts` |
| Lint, types | `npx eslint`, `npx tsc --noEmit` |
| Read the database | `scripts/db.sh '<postgrest-query>'`, plus `--count` and `--patch` |
| Sync by hand | `curl -X POST http://localhost:3000/api/sync` (deployed: `-H "x-sync-secret: $SYNC_SECRET"`) |
| Poll the feeds + alert | `curl -X POST http://localhost:3000/api/sync/feeds` — see `docs/ingestion.md`, "The feed poll" |
| Backfills | `scripts/backfill-pay.ts`, `-eligibility.ts`, `-role-families.ts`, `-stage.ts`, `-posted-at.ts` — dry run by default, `--apply` to write |
| Audits | `scripts/audit-role-families.ts`, `-locations.ts`, `-coverage.ts`, `scripts/probe-sources.ts` |
| Migrations | `supabase/migrations/*.sql`; `0015` onward are applied through the Supabase MCP server |

Run a script with `node --experimental-strip-types scripts/<name>.ts`. The full reference, including
what each script is for and when it has to be run, is in `docs/commands.md`.

Required env vars live in `.env.local`; see `.env.local.example` and `DEPLOYING.md`.

Project skills are in `.claude/skills/`: `hourly-check`, `add-source`, `stage-application`,
`top-picks`, `drain-research`, `neetcode`. Each `SKILL.md` carries its own description and procedure.

## The pipeline in one paragraph

Three deliberately decoupled layers. **Ingestion** widens: `sources.json` feeds the Greenhouse,
Lever, Workday, Avature and GitHub-feed adapters, term-only title filters narrow to plausible
internships in any field, and `sync.ts` upserts and deactivates anything not re-seen.
**Enrichment** runs at sync time and caches its answers in the row, because a description is in
memory exactly once: the eligibility signals, the pay range, and which role families the posting
matches. **Display** narrows, per viewer, in `loadVisiblePostings()` — target companies, role
families, US work authorization, already-applied, and the recency window. Applications tracking,
the research record and the top picks hang off that spine rather than sitting inside it.

Details: `docs/ingestion.md`, `docs/enrichment.md`, `docs/display.md`.

## Invariants

Break one of these and nothing fails loudly. Each is the short form of something `docs/` explains.

1. **Enriched rows are never revisited.** Editing `role-families.json`, `src/lib/pay.ts`,
   `src/lib/posted-date.ts` or `src/lib/eligibility.ts` changes nothing about rows already enriched
   until you run that file's backfill script. This is the most common way a real change appears to
   do nothing.
2. **Null, an empty array and a value mean three different things.** Null is "not determined" and is
   never a disqualification; an empty array is "the rule ran and claimed nothing" and is honoured as
   the real answer. The distinction holds for `role_family_ids`, `posted_at`, `stage_rank` and the
   eligibility signals, and collapsing it is how a whole class of rows silently enters or leaves the
   feed.
3. **Unverifiable is never disqualified.** A posting with no location, no `posted_at` or no
   description stays visible.
4. **`posted_at` only ever moves earlier**, clamped to `first_seen_at` by a trigger (migration
   `0015`). A row that is null on both sides stays null. Workday reports relative prose, so the
   upsert that let this move forward walked real postings days past their own first sighting.
5. **`stage_rank` is a high-water mark** and never decreases, not even on a rejection. Losing at the
   final round and losing at the resume screen are different signals, and this is the only column
   that tells them apart afterwards.
6. **Every multi-row read must be paged** through `src/lib/paginate.ts`, and the query must impose a
   total order ending in the primary key. PostgREST truncates an unranged request at 1,000 rows and
   reports no error, so a truncated read is shaped exactly like a complete one.
7. **The eligibility filter runs before `dedupePostings`.** Dedupe prefers a direct ATS row over an
   aggregator one, so an ineligible row displaces the eligible duplicate and the filter then drops
   the survivor. Reversing the order has already cost four real postings.
8. **`VisiblePosting` is a `Pick` of `Posting`.** Reading a new column on the display path is a
   compile error until it is added to both the select list and the type. Keep it that way:
   `select('*')` on this path once moved 66 MB per page load.
9. **`getViewer()` is the only auth seam.** New data paths take a `Viewer` rather than reaching for
   the session. A null `userId` means "no ownership filter", which is safe only because the
   middleware makes it unreachable once auth is configured.
10. **`postings` is global; every other user table carries RLS.** A write through the service client
    has no RLS underneath it and needs its own ownership gate — and a null `user_id` on
    `company_tiers` is not one person's row, it is the shared baseline everybody falls back to.
11. **Never add a role family with the id `general`** to `role-families.json`. That id is reserved
    for the company-level research record, which is what holds across disciplines.
12. **Anything `node --test` must reach cannot import `server-only`.** That is why `company-name.ts`,
    `posting-filters.ts`, `workday-posting.ts`, `github-feed-entry.ts` and `paginate.ts` are split
    out from the modules that use them.
13. **Clock-dependent UI takes a server `nowSeed` prop**, or uses the `useSyncExternalStore`
    "render an ellipsis on the server, the real value on the client" pattern. Reading the clock
    during render breaks hydration. A page that takes a `nowSeed` must be `force-dynamic`, or the
    seed is baked at build time.
14. **Syncing is a scheduled job only.** There is no manual sync control in the app and there should
    not be one: `runSync` takes no lock, and three readers with a button are three concurrent walks
    of the same 383 boards. The schedule is the `apptrack-sync` `pg_cron` job from migration `0017`;
    trigger an extra run from the Actions tab (`workflow_dispatch`) or with
    `select private.trigger_sync();`, and keep to one scheduler, or two runs collide. The cadence
    is four hours and the only safe adjustment is slower — `docs/performance.md` has the
    measurements that ruled out hourly. The one exception is the ten-minute **feed poll**
    (`apptrack-feed-poll`, migration `0021`, `/api/sync/feeds`): it fetches only the GitHub feeds
    with a conditional GET and writes postings with `ON CONFLICT DO NOTHING`, so it never
    deactivates a row or overwrites one the full sync owns. Keep it insert-only, or it inherits
    every reason the full sync cannot run often. The same poll runs the **watch** step
    (`src/lib/watch-poll.ts`): one cheap read of each board whose company the owner rates
    `ready_now` or `target`, also insert-only, time-boxed to 60 seconds, and skipped while the full
    sync's minute-17 window is running. An alert with the watch's evidence that the posting went
    live within the hour is sent as "Live now"; any other alert-worthy posting, usually a feed find,
    is sent as a quieter "Late alert" (`src/lib/feed-alerts.ts`, `src/lib/watch-evidence.ts`).
    Workday is reached through the `workday-proxy` Edge Function, because Workday rate-limits
    Vercel's addresses; see `docs/ingestion.md`.
15. **No literal NUL bytes in source.** Write the escape instead, or git and grep treat the whole
    module as binary. `src/lib/research-gaps.ts` is the one place this comes up.
16. **macOS has a case-insensitive filesystem.** `apptrack` and `AppTrack` resolve to the same
    directory, which once caused a cleanup `rm -rf` to delete the whole project. Worth keeping in
    mind for any temp-directory scaffolding.

## Reference

| File | Covers |
| --- | --- |
| `docs/commands.md` | Every script, what it is for, and when it has to be run |
| `docs/ingestion.md` | `sources.json`, the five adapters, and the Workday and Avature deep dives |
| `docs/enrichment.md` | The eligibility gate, pay extraction, and the three stored signals |
| `docs/display.md` | `loadVisiblePostings`, role families, work location, Postings tab rendering |
| `docs/applications.md` | The tracker, what you owe, stages, and email reconciliation |
| `docs/today.md` | The owner-only `/today` page and the `PUT /api/digest` contract the morning run writes to |
| `docs/research.md` | Shared research, per-user tiers, top picks, shortlist, and the paste-in handoffs |
| `docs/accounts.md` | Single-user versus multi-user, RLS, invites, API tokens |
| `docs/performance.md` | Scheduling, concurrency, paging, column narrowing, indexes, the recency window |

`README.md` is the overview, `DEPLOYING.md` covers env vars and hosting, and `ROLLOUT.md` is the
work plan.
