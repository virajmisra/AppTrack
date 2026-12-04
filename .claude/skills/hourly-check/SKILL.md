---
name: hourly-check
description: Run AppTrack's standing maintenance routine — sync postings, backfill target-companies.json, classify unrated companies in company-tier.ts, reconcile applications from Gmail, refresh the top picks, and verify. Use when asked to "perform the hourly check", "run the hourly check", or to bring the tracker up to date.
---

# AppTrack hourly check

A standing autonomous maintenance routine. It was originally a recurring cron job; it is now run
on request. Work against the current working copy of the repo — the project has moved
directories before, so never use a path baked into an old prompt.

Run the steps in order. Several are independent, but step 3 depends on step 2 having widened the
allowlist first, and step 5 depends on every step before it.

## Which AppTrack this talks to

Every command below uses `$APPTRACK`, which is the deployment named by `APPTRACK_URL` in `.env.local`
by default:

```bash
APPTRACK="${APPTRACK_URL:-$(sed -n 's/^APPTRACK_URL=//p' .env.local 2>/dev/null)}"
: "${APPTRACK:?set APPTRACK_URL in .env.local to the deployment origin}"
AUTH=()
[ -n "${APPTRACK_TOKEN:-}" ] && AUTH=(-H "Authorization: Bearer $APPTRACK_TOKEN")
```

Write the array that way rather than as a one-line `${APPTRACK_TOKEN:+...}` expansion. Bash splits
such an expansion into two arguments and zsh does not, so under zsh the whole thing collapses into a
single malformed argument, the header never arrives, and the request is answered as anonymous.

`$APPTRACK` points at the deployment by default, which is where the data lives. Set
`APPTRACK_TOKEN` to a token from the Account page (see `DEPLOYING.md`) — it tells the server whose
feed and whose applications these are, and without it every route answers 401.

To work against a local dev server instead, set `APPTRACK_URL=http://localhost:3000` and start it
with `npm run dev`. That serves your working copy of the API routes, which is what you want when
you are changing one. It is not a sandbox: local and deployed read and write the same Supabase
project. The token is still required there whenever `.env.local` sets the
`NEXT_PUBLIC_SUPABASE_*` values, which turns sign-in on locally too.

## 1. Sync

`SYNC_SECRET` is a separate credential from the bearer token — the sync route is guarded by its own
header, and builds it the same way `AUTH` is built above and for the same reason:

```bash
SYNC=()
[ -n "${SYNC_SECRET:-}" ] && SYNC=(-H "x-sync-secret: $SYNC_SECRET")

curl -X POST "$APPTRACK/api/sync" "${SYNC[@]}"
```

The response summarises per-source `fetched`/`deactivated` counts plus an `eligibility` block. A
source that throws aborts the whole sync, so a board returning 404 shows up here as a hard
failure — see the `add-source` skill before adding tokens.

## 2. Backfill `target-companies.json`

Fetch the distinct companies of all currently active + eligible postings, normalise the names
the way `src/lib/target-companies.ts`'s `normalizeCompanyName` does, and add **every** company
not already on the allowlist.

```
scripts/db.sh 'postings?is_active=eq.true&is_eligible=eq.true&select=company' | jq -r '.[].company' | sort -u
```

Use `scripts/db.sh` rather than a bare curl: PostgREST silently caps an unranged query at 1000
rows and there are ~1900 active+eligible postings. A plain query truncates with no error and
drops real companies — this happened once and lost GlossGenius. The script pages past the cap.

**Do not apply a "well-known / well-paying" judgment call.** That reputation gate was explicitly
removed because it silently excluded good opportunities forever. Add universities, government
entities, and staffing agencies too. The only real filters are the eligibility gate and the
technical-role check already in the pipeline.

## 3. Research the unrated companies in the feed

The research lives in the database as of migration `0012`, not in `company-tiers.json` — that file
is no longer read by anything at runtime. `GET $APPTRACK/api/research` returns the contract you
must answer; read it from there rather than from this page, which can drift.

Find what is missing by pulling the pool and checking which companies come back `unrated`:

```bash
curl -s "${AUTH[@]}" "$APPTRACK/api/shortlist" | jq -r '[.postings[] | select(.interviewFit == "unrated")] | group_by(.company) | map({company: .[0].company, roleFamily: .[0].roleFamily}) | .[] | "\(.company)\t\(.roleFamily)"'
```

For each one, do real WebSearch-backed research into its actual internship interview process
(Glassdoor, LeetCode Discuss, Blind, levels.fyi, interview guides), then post it:

```bash
curl -s -X PUT "${AUTH[@]}" -H 'content-type: application/json' "$APPTRACK/api/research" -d '{
  "records": [
    {
      "company": "Example Corp",
      "roleFamily": "software",
      "summary": "A recruiter screen, a hiring-manager call and a panel built on your own projects — behavioural throughout, with no algorithmic coding round reported.",
      "evidence": { "difficulty": 2.7, "positivePct": 78, "medianDays": 10 },
      "sources": ["Glassdoor"],
      "researchedAt": "2026-09-14",
      "tier": "ready_now",
      "tierRationale": "Added by the hourly research pass (Sep 14 2026)."
    }
  ]
}'
```

Three things about that shape are load-bearing.

**`roleFamily` is not decoration.** A software intern and a mechanical intern at the same employer
go through materially different loops, so the record is keyed by company *and* discipline. Use the
`roleFamily` the posting itself matched — `/api/shortlist` returns it per posting. Use
`"general"` only for facts that genuinely hold across disciplines: the assessment vendor, the
applicant tracking system and its quirks, end-to-end timelines, recruiter behaviour, how offers are
made. A finding like "no coding round" is **not** general — it is a software-track observation, and
filing it as a company-level fact tells a mechanical candidate their loop has no technical gate,
which the research never established.

**`summary` is the whole point.** It is what the Opportunity badge's popover and the `/research`
page show when the user asks why a company is rated the way it is. Write it as a standalone
sentence or three about *that* company's loop. The write-up goes into the shared pool, so it is
read by everyone — write it for a stranger, not as a note to yourself.

**`tier` is yours alone**, stored against your account and nobody else's. Record `evidence` only for
numbers actually found; a missing field means "not reported", never zero.

Research only **15–30 companies per run** and let the backlog drain over subsequent runs; never
try to clear the whole backlog in one pass. If a company's real process can't be found, leave it
unrated rather than guessing — and post no record at all rather than an empty one.

## 4. Reconcile applications from Gmail

```
curl "${AUTH[@]}" "$APPTRACK/api/applications/reconcile"   # -> { watermark, since, suggestedQuery, classificationContract }
```

Run that Gmail search with this session's own Gmail tools and fetch each thread's plaintext body.
Then **read each email yourself** and POST it back with your reading attached:

```
{ "emails": [ {
    "id", "from", "subject", "bodyText", "date",
    "classification": {
      "isApplicationEmail": true,
      "company": "<COMPANY_18>",
      "roleTitle": "Spring 2027 Software Engineering Internships",
      "jobUrl": null,
      "status": "rejected",
      "confidence": "high",
      "actionNeeded": null,
      "actionDueAt": null,
      "clearsAction": false
    }
} ] }
```

`classificationContract` in the GET response is the authoritative field-by-field spec — read it
rather than relying on this example. In short:

- `isApplicationEmail` — false for job alerts, marketing, newsletters and recruiter cold-pitches.
  Those are ignored.
- `company` — as a person would name it ("<COMPANY_6>", not the `bah` sender slug, and
  never the role title).
- `roleTitle` — the role, with requisition ids and locations stripped. **Null when the email
  genuinely never names one** — don't invent it; a null title queues the row for review.
- `status` — `applied` / `oa` / `interview` / `offer` / `rejected`, as of *this* email. A
  turn-down is `rejected` however politely it is worded.
- `confidence` — `high` only when company and role are both unambiguous and the email plainly
  states what happened.
- `actionNeeded` — **what the email asks *the user* to do**, one imperative sentence
  ("Complete the pymetrics games"), or null when it asks nothing, which is most mail. This is
  independent of `status`: an assessment invitation and its completion receipt are both `oa`, and
  this field is the only thing that separates them. Word the same task identically across an
  invitation and its reminders, so a re-send is recognised instead of clobbering the deadline the
  first one stated.
- `actionDueAt` — `yyyy-mm-dd`, when the email states or implies one. Resolve relative wording
  against the email's own date ("completion for the games is within 3 days of submitting your
  application"). **Null for a genuinely open-ended ask** — an invented deadline turns the row red
  and cries wolf.
- `clearsAction` — true when the email discharges what was outstanding: a completion receipt, a
  "we received your form", or anything making the earlier ask moot. A `rejected` status clears the
  action by itself.

**Post the whole window, including mail about applications already in the tracker.** Those used to
be discarded as duplicates; they are now the only way an action gets raised or cleared. This is
the step that catches the assessment you were invited to and never took.

The endpoint resolves the company against `target-companies.json`, links a posting, and writes an
`applications` row — high-confidence auto-confirmed, the rest queued in the amber "Detected" strip
on the Applications page for a one-click confirm. It dedupes on the Gmail message id, so
re-running over the same window is safe. An email matching a row that already exists no longer
inserts anything, but it does update that row's outstanding action — which surfaces in the
**"Action needed" strip** at the top of the Applications page, overdue items first — and its
stage. A rejection you mark `"confidence": "high"` also moves the row to `rejected` (reported as
`marked_rejected`); a low-confidence one leaves `status` for the user, so keep `high` for mail
that plainly names the role.

This is how completed applications leave the Postings tab without anyone clicking anything, and
how the things still waiting on the user stay visible instead of decaying inside a stale `oa`.

**Why you classify rather than a parser:** `src/lib/application-emails.ts` still holds a keyword
and regex parser, and it is the fallback for any email posted *without* a `classification` — but
it is strictly worse and should not be the path this routine takes. It reads meaning off fixed
phrases, so it mis-parsed real mail in ways that are obvious to anything actually reading the
sentence: "we can't move forward with your application" was recorded as `applied` because that
exact wording wasn't in its rejection list; a leading requisition id swallowed a whole job title;
a company's spelled-out name landed in the role field. **If you find yourself wanting to add a
phrase to a marker list in that file, that's the signal to classify it here instead.**

**Why this runs from the Claude session rather than the app:** the app has no Gmail credentials of
its own — deliberately, to avoid adding a Google OAuth app and refresh token to `.env.local`. A
session therefore has to fetch these emails anyway, which is exactly why it should also be the one
reading them: it needs no new credentials and no API cost. Auto-confirming only high-confidence
readings is deliberate — an early version of the parser once produced a phantom "Acme Corp" row.

## 5. Refresh the top picks

Run the `top-picks` skill and follow it end to end — including its step 6, which posts the picks
to `PUT /api/top-picks` and is what puts the purple accent and the `Top picks` chip on the Postings
tab.

This runs **last** because it depends on everything above it: step 1's sync decides what is in the
pool at all, step 2's widened allowlist decides which companies are visible, step 3's new tiers
feed the conversion-odds half of the judgement, and step 4's reconciliation is what removes
postings that have already been applied to. Running it earlier picks from a stale feed.

Do not shortcut it into a scorer or reuse the previous run's picks. The whole point of that skill
is that a session reads each description against the real resume, and the resume is edited between
runs — the same split as the email classification in step 4. If the picks are unchanged from last
run, say so rather than reshuffling them for novelty.

## 6. Verify

After any edit:

```
npm run lint && npm test && npx tsc --noEmit
```

and confirm the app still returns 200. Notify with a single line, and only if a file actually
changed.
