---
name: drain-research
description: Fill AppTrack's shared company-research backlog — find (company, discipline) pairs nobody has written up, research their real interview loops, and publish the write-ups to the shared pool. Use when asked to drain the research backlog, research companies for other fields, or bring the research record up to date. Not the hourly check.
---

# Drain the research backlog

AppTrack's interview research is **shared**: one write-up about a company's loop is read by every
user of the deployment. This routine is what fills it. It is deliberately separate from
`hourly-check`, which does one person's daily work — Gmail reconciliation, top picks, their own
feed. This one touches nothing personal and can run unattended.

## Two settled decisions

Both were decided deliberately on 2026-09-15. Do not relitigate them without saying why.

**This routine never writes a tier.** Ready now / Target / Reach is a judgement about one person's
preparation against one loop, and a scheduled job is not a person. The consequence is accepted: the
routine alone can never light up anybody's Opportunity column. Ratings come from the per-user tier
judgement, which reads the research this routine publishes. That is why step
6 reports which pairs became ratable: research a user cannot see as a tier has not finished its job.

**The `general` layer is drained before anything role-specific.** One company-level record serves
every discipline at once and is the cheaper half to research. Measured on 2026-09-15: 318 distinct
companies across the mechanical, supply-chain and business feeds, of which 257 lack a `general`
record and 153 have no research of any kind. 124 of the 318 appear in two or more of those fields,
so role-by-role draining would do the same company up to three times.

**The work list comes from `GET /api/research/gaps`.** Never from `/api/shortlist`, whose
`interviewFit == "unrated"` is a per-user *tier* gap rather than a research gap — the two disagree
on every company that carries a tier but no write-up, and working from it would send you to
re-research companies that already have a record. If `/api/research/gaps` answers 404, it has not
been deployed yet; stop and say so.

The route takes the disciplines to ask about rather than reading them off your token, and it
deliberately ignores the token holder's hidden and already-applied rows: a company somebody else
applied to is still one you need researched.

## Which AppTrack this talks to

```bash
APPTRACK="${APPTRACK_URL:-$(sed -n 's/^APPTRACK_URL=//p' .env.local 2>/dev/null)}"
: "${APPTRACK:?set APPTRACK_URL in .env.local to the deployment origin}"
AUTH=()
[ -n "${APPTRACK_TOKEN:-}" ] && AUTH=(-H "Authorization: Bearer $APPTRACK_TOKEN")
```

Write the array that way rather than as a one-line `${APPTRACK_TOKEN:+...}` expansion. Bash splits
such an expansion into two arguments and zsh does not, so under zsh the whole thing collapses into a
single malformed argument, the header never arrives, and the request is answered as anonymous.

`$APPTRACK` points at the deployment by default. Set `APPTRACK_TOKEN` to a token from the Account
page; any valid token works, because the gap list is asked for by discipline rather than inferred
from whose token it is, and everything written goes to the shared pool.

To work against a local dev server instead, set `APPTRACK_URL=http://localhost:3000`. That is not a
sandbox: local and deployed read and write the same Supabase project, so a run there publishes to
the shared pool exactly as a run against the deployment does.

## What this routine does and does not write

**Writes:** `company_research` rows — the write-up, evidence, sources, keyed by company and role
family.

**Never writes:** a `tier`. Ready now / Target / Reach is a judgement about one person's
preparation against one loop, and this routine is not acting for a person. Omit the field entirely.
Writing one would quietly make the runner's readiness everybody's default, which is the opposite of
"research is shared, ratings are yours".

## 1. Take the general layer first

The reserved family `general` is the company level — the assessment vendor, the applicant tracking
system and its quirks, end-to-end timelines, recruiter behaviour, how offers are made. Those are
procurement and HR decisions, so **one `general` record serves every discipline at once**. It is
also the cheaper half to research: one pass over how a company hires, not four passes over four
loops.

Drain it before anything role-specific.

```bash
curl -s "${AUTH[@]}" "$APPTRACK/api/research/gaps?families=supply-chain,business,mechanical&layer=general&limit=25" | jq -r \
  '.gaps[] | "\(.company)\t\(.postingCount)\t\(.exampleTitles | join(" | "))"'
```

Name the fields even here. Without `families` the route falls back to the **caller's own** profile,
which for the owner's token is `software` — the one backlog this routine does not exist to fill.

## 2. Then the role-specific gaps, weighted by who is waiting on them

The role layer is what a tier is judged against. A company that has only a `general` record is
still a gap here, because the company level describes the applicant tracking system and the
timeline, not what the discipline's rounds test. The route already counts it that way.

Work the families real users hold, not fields in the abstract. Read them from the profiles, leaving
out `software`, which `hourly-check` drains from the owner's own feed:

```bash
scripts/db.sh 'profiles?onboarded_at=not.is.null&select=id,role_families&order=id' \
  | jq -r '[.[].role_families[]] | map(select(. != "software")) | group_by(.) | map("\(.[0])\t\(length)") | .[]'
```

That prints each family and how many users hold it. Ask for exactly those families, then weight
each pair by `postingCount × users holding the family`. A pair behind three postings that two
mechanical users both see outranks one behind four postings that a single user sees. A family no
user holds is not asked for at all.

```bash
# USERS is the family→user-count map from the command above, as JSON, for example:
USERS='{"mechanical":2,"business":2,"supply-chain":1}'
curl -s "${AUTH[@]}" "$APPTRACK/api/research/gaps?families=$(jq -r 'keys | join(",")' <<<"$USERS")&limit=200" \
  | jq -r --argjson u "$USERS" \
    '.gaps | map(. + {weight: (.postingCount * $u[.roleFamily])}) | sort_by(-.weight, .company, .roleFamily)
     | .[:25][] | "\(.company)\t\(.roleFamily)\t\(.postingCount)\t\(.weight)"'
```

Do not reorder the result by company name or familiarity.

## 3. Research each one for real

WebSearch-backed, into the company's *actual* internship process: Glassdoor and Indeed interview
reports, LeetCode Discuss, Blind, Reddit, the company's own careers and early-talent pages.

Then publish. `GET $APPTRACK/api/research` returns the authoritative contract — read it from there
rather than from this page, which can drift.

```bash
curl -s -X PUT "${AUTH[@]}" -H 'content-type: application/json' "$APPTRACK/api/research" -d '{
  "records": [
    {
      "company": "Example Corp",
      "roleFamily": "general",
      "summary": "Applications go through Workday and a HireVue one-way video comes before any human round. Candidates report about ten days from application to decision, and the recruiter makes the offer by phone. What each round tests varies by team and is not reported.",
      "evidence": { "medianDays": 10 },
      "sources": ["Glassdoor interview reports"],
      "researchedAt": "2026-09-16"
    }
  ]
}'
```

**`roleFamily` is not decoration.** Use `general` only for what genuinely holds across disciplines.
"There is no coding round" is a **software** observation — filing it as general tells a mechanical
candidate their loop has no technical gate, which the research never established. When in doubt,
file it under the discipline you actually read about.

**`summary` is written for a stranger.** It is what the Opportunity popover and `/research` show.
Say plainly when something is not reported rather than smoothing over it.

**`evidence` records only numbers actually found.** A missing field means "not reported", never zero.

## 4. Stop at the cap, and report what you could not find

Research **15–30 companies per run**. Let the backlog drain over successive runs rather than
clearing it in one pass.

**Finding less than you looked for is a successful run.** If a company's real process cannot be
found, post no record at all — an empty or hedged write-up is worse than an absent one, because the
next reader cannot tell a guess from a finding. A run that researched 20 companies and published 13
should report 13 and stop. Never pad to hit the cap.

Close by reporting: how many gaps were listed, how many were researched, how many were published,
how many were left because nothing credible was found, and roughly how many remain. Then list the
role-layer pairs you published, as described in step 6.

## 5. Check the backlog is actually shrinking

```bash
curl -s "${AUTH[@]}" "$APPTRACK/api/research/gaps?families=supply-chain,business,mechanical&layer=general" | jq '.total'
curl -s "${AUTH[@]}" "$APPTRACK/api/research/gaps?families=supply-chain,business,mechanical" | jq '.total'
```

Only the number for the layer you drained should move. A run that wrote nothing but `general`
records and saw the role-layer total fall as well is reporting something you did not do.

Both numbers should fall run over run. If one does not, something is being researched and rejected
silently — check the `PUT` responses rather than assuming the write landed.

## 6. Hand the new pairs to the tier step

Every role-layer record you published makes one (company, role family) pair ratable for each user
who holds that family. End the run with that list, one line per pair, naming the users it now
affects:

```
KLA	mechanical	2 users
Acuity	business	2 users
```

General-layer records do not belong on this list. A tier judged against the company level alone
would rate readiness against the applicant tracking system rather than the loop.

This routine still writes no tier. The list is the input to the per-user tier judgement, so new
research turns into a visible rating instead of waiting for someone to notice it.

## Scheduling

Built to run unattended, once or twice a day. Research is about companies, which do not change
hourly; the corpus gains roughly 20–35 new companies a day and only a fraction reach any one feed.
Start at once a day and raise it only if the backlog is not shrinking.
