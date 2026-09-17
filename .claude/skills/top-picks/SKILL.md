---
name: top-picks
description: Pick the five postings worth applying to next — read the live feed against the candidate's real resume and rank by evidence match, conversion odds, and what is about to expire. Use when asked for top picks, what to apply to next, best matches, or which postings not to miss out on.
---

# Top picks

Answers "what should I apply to next?" with **five specific postings** — not five companies in
the abstract, and not a re-sorted dump of the feed. The user should be able to read the answer and
start applying, so every pick names the role, the link, and the concrete reason it is a match.

The natural next step after this skill is `stage-application`, which drives the actual form.

## Which AppTrack this talks to

Every command below uses `$APPTRACK`, which is the deployment by default:

```bash
APPTRACK="${APPTRACK_URL:-https://apptrack.example.com}"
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

## The ranking is a reading, not a score

`GET /api/shortlist` does the parts that are lookups — which postings are live and unapplied,
which company sits in which interview tier, how old each listing is — and **ranks nothing**.
Deciding whether someone would land a role means reading a job description against a resume and
judging whether the experience is really there.

Do not build or reach for a scorer, a keyword counter, or a weighted formula, and do not add one
to the repo. This is the same split as confirmation-email classification (`/api/applications/reconcile`):
the endpoint does lookups, the session does the reading. A description that says "Python" once is
not a better match than one whose whole project is a thing the resume already shipped, and no
count can tell those apart.

## 1. Pull the candidate pool

Make sure the dev server is up (`npm run dev`), then:

```
curl -s "${AUTH[@]}" "$APPTRACK/api/shortlist" > /tmp/pool.json   # use $CLAUDE_JOB_DIR/tmp in a job
```

This runs the same `loadVisiblePostings()` the Postings tab does — target company, technical role,
US-workable location, not already applied to — minus the postings the user hid, so the filters
themselves cannot drift between the pool and the feed. It also defaults to the same recency window
the tab opens to (`defaultPostingWindowDays`, set on the Account page), for the same reason: a top
pick outside the window the viewer actually sees by default has no row to attach its purple accent
to, and used to render as though nothing had been posted. Pass `?window=all` to widen to the full
30-day pool for one run without touching the stored preference — reach for it only when the default
window is turning up too few genuine candidates to fill five picks, not as the normal path. The
response's `windowDays` field says which one was actually used. Roughly 500 postings at the full
window, fewer at the default; a few hundred KB without descriptions. The response carries a
`selectionContract`; read it, it is the authoritative version of the judging criteria below.

`/api/shortlist` deliberately does **not** trigger a sync — the Postings page no longer syncs on
load either (see `docs/performance.md`). If the feed looks stale, sync first:

```bash
SYNC=()
[ -n "${SYNC_SECRET:-}" ] && SYNC=(-H "x-sync-secret: $SYNC_SECRET")

curl -X POST "$APPTRACK/api/sync" "${SYNC[@]}"
```

## 2. Read the resume — every run, before ranking anything

Read `resumePath` from `applicant-profile.json` (repo root, gitignored), and the profile itself for
`location`, `school`, and `graduationDate`.

The Read tool cannot open the PDF on this machine — it wants poppler, which isn't installed, and
neither Spotlight (`mdls -name kMDItemTextContent`) nor any Python PDF module is available either.
Render it with Quick Look instead and read the image:

```
qlmanage -t -s 1700 -o <tmpdir> "$(jq -r .resumePath applicant-profile.json)"
```

Do not install a PDF toolchain to get around this; the rendered page is perfectly legible.

This is the **only** admissible evidence for an experience match. Never rank from a general
impression of what the user knows, from a previous run's write-up, or from what a strong candidate
would typically have — the resume is edited between runs and a stale picture produces confident,
wrong matches. `graduationDate` matters too: a posting restricted to a graduation year that
doesn't match is a hard disqualifier, and it is not one the eligibility gate catches.

## 3. Narrow to a longlist of ~25

Straight from the pool JSON, by hand. Keep postings whose title is genuinely the track the resume
supports, favouring `ready_now` and `target` tiers, and postings that are closer to expiring. Drop:

- roles whose track the resume does not support at all, whatever the tier
- postings restricted to a graduation year, degree level, or citizenship status that doesn't fit
- locations the user can't realistically take, judged against the profile's `location`.
  `isNonUsOnlyLocation` has already dropped postings whose only sites are outside the US, but it
  needs a country marker to do that — a bare foreign city name it doesn't know still reaches you.

`unrated` is **not** a negative signal — it means no research pass has classified that company
yet. Judge those on the posting, and say the tier is unknown when one makes the list.

## 4. Read the longlist's descriptions

```
curl -s "${AUTH[@]}" "$APPTRACK/api/shortlist?descriptions=1&company=Stripe,Ramp,Figma"
```

`?limit=n` also works. Then read each description against the resume and hold every claimed match
to this bar:

- A match is a **named** technology, system, or domain in the description that the resume can
  actually prove — something the user could talk about for ten minutes. Name both sides.
- Generic phrasing ("strong communication", "fast-paced team") is never a match.
- Requirements the resume does not evidence are **gaps**. Record them; do not stretch to cover them.
- `hasDescription: false` (github-feed postings that render client-side) means any judgement is
  **title-only**. Rank those below anything properly read, and label them as such.
- `descriptionTruncated: true` means the tail was cut at 6000 characters. If a decision hinges on
  it, pull the whole thing: `scripts/db.sh 'postings?id=eq.<uuid>&select=description_text'`.

Two things worth looking for specifically, because they decide picks and are easy to skim past:

- **Workday descriptions open with a schema.org JSON-LD blob**, and its `validThrough` is a real
  application deadline — better evidence of urgency than `ageDays`.
- **Requirements the eligibility gate cannot see.** It catches clearance, graduate-only and
  new-grad postings from the description, but not a graduation-year window that excludes the
  profile's `graduationDate`, and not a posting whose description was never cached. Check the
  window before a posting makes the list.

## 5. Rank, then take five

Weigh the three axes in `selectionContract`: **evidence match** (what the resume proves against
what the posting asks), **conversion odds** (the interview tier, and how far the posting's bar sits
above the resume), and **cost of missing** (`ageDays` against `windowDays`, plus any stated deadline
or rolling-review language in the description).

- **One posting per company.** Five roles at one firm is one pick, not five.
- Tie-break toward the older posting — it leaves the default window sooner.
- A perfect skill match at a company whose loop the candidate is not ready for is not a top pick;
  a `reach` needs a standout reason to make the list.
- **Do not pad to five.** If only three are genuinely worth the user's evening, give three and say
  what the pool was short on.

## 5a. Say what each interview loop is

Every pick must describe **what that company's interview process actually consists of** — the
rounds, their content, and roughly how long they take. The tier alone does not carry this: a
`ready_now` label says the loop is passable, not whether it is one behavioural conversation or a
CodeSignal round followed by a system-design hour, and that difference changes both which posting
is worth an evening first and how the user should prepare for it.

The research is normally already written, and it lives in the database rather than in a file. Ask
for it by company, passing the `roleFamily` the pool gave you for that posting so you get that
discipline's loop rather than another one:

```bash
curl -s "${AUTH[@]}" "$APPTRACK/api/research?company=Verkada&family=software" | jq -r '.research.role.summary // .research.general.summary // "not documented"'
```

`role` is the write-up for that discipline. `general` is the company level — the assessment vendor,
the applicant tracking system, timelines, recruiter behaviour — and when it is all you get, say so:
it describes how the employer hires, not what this discipline's rounds test.

When a company has **no** write-up of either kind — `research` comes back null, or `thin` is true —
say the loop is not documented, rather than describing the tier's or the batch's generic note as
though it were research into that company. That is the same honesty rule the research
popover already follows, and the same instinct as reporting an unresearched company as "unrated"
instead of guessing a tier. Doing a fresh WebSearch for one undocumented pick is fine; do not turn
the ranking step into a research pass for all five.

## 6. Post the picks

The picks are not just a chat message: they are what gives those rows their purple accent and their
`Top picks` chip on the Postings tab. **Post them every run**, and post the whole set rather than
appending — the endpoint replaces what is there, so a pick that is no longer in the top five stops
being purple.

```bash
curl -s -X PUT "${AUTH[@]}" -H 'content-type: application/json' "$APPTRACK/api/top-picks" -d @picks.json
```

`GET $APPTRACK/api/top-picks` returns the authoritative contract for this body; read it from there
rather than from this page. The body:

```json
{
  "generatedAt": "2026-09-08",
  "note": "What the pool looked like this run — e.g. what it was short on.",
  "picks": [
    {
      "rank": 1,
      "company": "HP IQ",
      "title": "Software Engineer Intern - AML Platform",
      "postingId": "1881aae4-38f3-4375-9ddd-b48115757322",
      "url": "https://job-boards.greenhouse.io/hpiq/jobs/6114781004",
      "why": "One or two sentences. This is the line printed in purple under the title.",
      "matches": ["Posting: \"...\" / Resume: ..."],
      "gap": "The one real gap, stated plainly.",
      "interview": "What this company's loop actually consists of — the rounds and their content.",
      "urgency": "A stated deadline, or how close it is to leaving the default recency window."
    }
  ]
}
```

Take `postingId` and `url` straight from the pool JSON — `src/lib/top-picks.ts` matches on the id
first, the URL next, and normalized company+title last, so a pick written without ids still lands
but can be shadowed by a sibling req at the same company. `why` is the line the row itself prints, so it has to stand alone:
name the thing that makes this posting worth an evening, not a generic compliment. `matches`,
`gap`, `interview` and `urgency` are **also user-visible** — clicking the badge opens them in a
popover — so write them for the user rather than as an archival note to yourself, and keep `gap`
honest: it is the one thing stopping the pick being a sure bet, shown right under the evidence for
it.

The picks are stored against whichever account the token belongs to, so they never leak between
users — which also means that without `APPTRACK_TOKEN` set against a hosted deployment, a run writes
rows the signed-in user cannot see. Set it.

Fewer than five picks means fewer than five entries. Never pad the payload to five any more than
you would pad the report.

## 7. Report

For each pick, in rank order: company — role, location, pay if known, interview tier, how old the
posting is, and the URL. Then:

- **two or three concrete matches**, each naming the resume item *and* the posting requirement it
  answers
- **the one real gap**, stated plainly
- **what the interview loop consists of**, or that it isn't documented
- **one line on why it can't wait**, if there is a genuine reason

Close by offering to stage the top picks with `stage-application`. That skill lists postings for
approval before touching a form — never start staging off the back of this list alone.

## After the user decides

Nothing to clean up by hand: a posting the user applies to leaves the pool through its
`applications` row, and one they reject leaves through the Postings tab's hide button
(`hidePosting`). Offer to hide the ones they turn down, so the next run doesn't surface them again.

If asked twice in a day, do not reshuffle the list for novelty — re-run the read, and report what
actually changed.
