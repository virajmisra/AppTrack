# Ingestion

Layer 1: how postings are fetched and normalized, and why the Workday and Avature adapters differ from the token-addressed two.

1. **Ingestion** (wide recall, casts a wide net on purpose): `sources.json` config → `src/lib/greenhouse.ts` / `src/lib/lever.ts` / `src/lib/workday.ts` / `src/lib/avature.ts` / `src/lib/github-feed.ts` fetch each source → `src/lib/keyword-filter.ts` (role keywords) + `src/lib/terms.ts` (season/term filtering) narrow to plausible internship postings in any field → `src/lib/postings.ts` normalizes into `NormalizedPosting` and dedupes by URL → `src/lib/sync.ts` upserts into `postings` and deactivates anything not re-seen (`last_seen_at`-based, not an IN-list, since GitHub-feed URLs are numerous/long). `sources.json` has five hand-editable arrays — `greenhouse` and `lever` (each a token-addressed ATS board with title-keyword filters; Lever's public `v0/postings` API is only enabled for a minority of companies, so verify a token returns a JSON array before adding it), `workday`, `avature`, and `githubFeeds`. The title filters are deliberately **term-only** (`intern`/`internship`/`co-op`): the role-keyword group that used to sit alongside them was removed so the stored corpus is field-neutral, since the tracker now has to serve mechanical-engineering, supply-chain and business candidates as well as software ones. Measured cost of widening across 10 Greenhouse boards: 53 postings ingested instead of 18, against 1,883 before the term gate — the term gate does essentially all the work, so role filtering is free to move to the display layer where it can be per-user. The **`githubFeeds` entries were missed by that change and have since been brought in line**: the Simplify entry named six software categories, so the feed's `Hardware` (638 active) and `Quant` (222) postings never reached the database, and the vanshb03 entry still carried the role-keyword group. An empty `categories` array now means every category, the way an empty `requireAllGroups` already imposes no title requirement, and both feeds are configured that way. The category field deserves the distrust: the upstream repo files "Collectibles Intern - Product - Physical Trading Cards" under `Quant`, so it is a weaker signal than the title and description the display layer reads. The two screening predicates live in the pure `src/lib/github-feed-entry.ts` so they can be tested, the same split as `workday-posting.ts` out of `workday.ts`.

**Workday** (`src/lib/workday.ts`, plus the pure `src/lib/workday-posting.ts` for the parts the tests need) is the adapter that reaches employers Greenhouse and Lever do not: manufacturers, retailers, banks, insurers, logistics and consumer-goods companies. It differs from the other two ATS adapters in four ways. Its listing endpoint is a **POST search** hard-capped at 20 results per page (`limit: 50` is a 400), so a board is walked page by page under a `MAX_PAGES` bound. Its `searchText` is **fuzzy rather than a title filter** — "intern" on Target's board returns 345 postings of which 134 are intern-titled — so `titleMatchesFilters` still does the real screening. Its search response carries **no description**, so `fetchWorkdayDescription` reads one from the per-posting detail endpoint; the generic `fetchDescriptionText` cannot be used because `postings.url` is a JavaScript shell, which is also why the tenant coordinates are stamped onto `raw` at fetch time — a stored Workday row has no other route back to its own JSON. And its `postedOn` is **relative prose** ("Posted 19 Days Ago"), parsed by `parseWorkdayPostedOn`; the open-ended "30+ Days Ago" bucket resolves to 31 days rather than null, because null means "age unverifiable" and `visible-postings.ts` deliberately keeps those, which would leak every long-stale posting past the recency window.

That last difference has a consequence outside the adapter, fixed by migration `0015`. Relative prose is measured from whenever the sync happened to run, so `parseWorkdayPostedOn` reads a *later* timestamp for the same posting on every pass, and `toRow`'s upsert runs `ON CONFLICT DO UPDATE` — so a posting saying "Posted Today" was re-stamped with the sync clock every four hours and never aged. A real Walmart row read "posted 12 minutes ago" four hours after it last read "posted 12 minutes ago"; its stored `posted_at` had walked more than two days past its own `first_seen_at`. **`posted_at` now only ever moves earlier**, enforced by a `before update` trigger rather than in `sync.ts`, which writes one upsert per 500 rows and has no cheap way to read what each row currently holds. The trigger also clamps to `first_seen_at`, since a posting cannot have been posted after the moment it was first seen. A row that is null on both sides stays null — "age unverifiable" is a state `visible-postings.ts` and the eligibility gate both keep on purpose, and filling it from `first_seen_at` would pull every one of those rows into the recency window.

**The GitHub feeds' `date_posted` is the feed's date, not the company's.** It records when the feed's maintainers added a listing to their repository. Usually that is the same day the employer posted it, but not always: Guardian Life's AI & ML internship was posted on 2026-09-14 and entered the feed on 2026-11-03, so it read as brand new and sat inside the 30-day window. Enrichment therefore reads the employer's own `datePosted` out of the schema.org `JobPosting` data on the job page it fetches anyway (`src/lib/posted-date.ts`) and offers it as `posted_at`. The `0015` trigger keeps whichever date is earlier, so a requisition re-published later never moves forward. The first backfill corrected 1,266 rows, 294 of them by three days or more, and moved 113 eligible postings out of the recency window. Pages without structured data keep the feed's date.

Workday is also the one place ingestion narrows on work authorization, via the board's own country facet. This departs from "ingestion widens, display narrows" for a concrete reason: a global employer's search result names its location as a bare site code — "MADRID GENERAL OFFICE", "IRAPUATO PLANT", "Suzhou, Jiangsu", "TORONTO GO" — which `isNonUsOnlyLocation` correctly reads as unverifiable and keeps, so ~50 foreign postings reached the feed. Covering them by extending that rule's city list would mean adding Paris, Rome, Moscow and St Petersburg, each of which is also a US city, and it deliberately refuses ambiguous names. So the choice was between storing rows nothing downstream can filter and asking the board not to send them. The US country id (`bc33aa…`) is a Workday-global constant, but the facet's *parameter name* is not (`locationCountry` on Procter & Gamble and Caterpillar, `Location_Country` on General Motors and Target) and on some tenants it is **nested** one level inside a `locationMainGroup` wrapper whose values are themselves facets — so `findUsCountryFacet` discovers it recursively from the response rather than taking it from config. Boards advertising no country facet at all (RTX, NVIDIA, Capital One) fall back to the display-layer rule. Set `usOnly: false` on a source to opt out. `fetchPage` retries **429 as well as 5xx**, because Workday's CXS edge rate-limits by caller rather than by tenant — walking a few dozen different boards at once returns `429 Too Many Requests` from tenants that answer fine on their own, and a dropped board looks exactly like a quiet one. After adding any board, run `scripts/audit-locations.ts` (see the `add-source` skill) to confirm nothing foreign leaked.

**Avature** (`src/lib/avature.ts`, plus the pure `src/lib/avature-posting.ts`) is the fourth ATS adapter, and it exists because a class of large consumer and retail employers is on it and reachable by none of the other three. It was written after a real L'Oréal internship was posted and the tracker never saw it: the company was on no board this repo could read. A portal is addressed by a careers hostname and a portal path (`careers.loreal.com` + `en_US/jobs`) rather than by a board token, because there is no central Avature registry — each employer serves its own portal from its own domain. Its listing endpoint, `SearchJobsAJAXJSON`, answers a bare JSON array with **no total and no page count**, so the end of a board is inferred from a short page rather than read off a counter; a second guard stops the walk when a page adds no new ids, because a portal that ignored `jobOffset` would otherwise serve page one for the whole `MAX_PAGES` budget. The response is parsed **whole rather than from its first `[`**, which matters more than it sounds: a portal that does not expose this endpoint still answers `200`, with an ordinary landing page whose inline script happens to open `var EU = [];`, and a first-bracket heuristic reads that as a healthy board with no matching postings — a silent zero indistinguishable from the real thing. Parsing the whole body turns it into the error it is. Its `postedDate` is a **real calendar date** ("14-Aug-2026"), unlike Workday's relative prose, so `parseAvaturePostedDate` reads the same value on every sync; it anchors at UTC midnight, since the portal names no time or zone, and rejects an impossible day rather than letting `Date.UTC` roll it silently forward. The country facet **cannot be discovered** the way Workday's can — the response carries no facet block — so it is configured per source as an opaque `filters` map copied off the portal's own filtered URL (`{"3_110_3": "18076"}` is one portal's "country is the United States").

Two Avature details are worth knowing before touching the adapter. The posting URL carries its id **in the path** (`/JobDetail/{slug}/{id}`), not in the query string: the portal answers `?jobId=` equally well, but when the adapter was written `jobIdentityKey` dropped query strings outright, so every posting on the board would have collapsed to one identity key and `dedupePostings` would have kept exactly one of them. `jobIdentityKey` now keeps an allowlist of job-id params (see "Shortlinks and job identity" below), `jobId` among them, but the path form depends on no such list. The slug is derived from the title by replacing runs of non-alphanumerics with a hyphen — checked against ten real posting URLs — and is cosmetic to the portal, which resolves a wrong slug to the same posting. And the description is read from the **`itemprop="description"` container**, not from the whole page: `fetchDescriptionText`'s generic strip would include the portal's navigation menu, which names every discipline the employer hires for ("IT & Systems", "Digital", "Finance", "Research & Innovation", "Supply Chain"), and `matchingRoleFamilyIds` reads whatever it is handed — so every posting on the board would match nearly every role family. Anchoring on the container takes a page from 9,708 characters of mostly chrome to 6,841 of posting, and the real postings then separate correctly: the IT internship matches `software`, the manufacturing one `mechanical`, the finance one `business`.

These portals sit behind **Cloudflare Bot Management**, which is the one genuinely awkward thing about the adapter, and the two endpoints behave in opposite ways. A challenged request is answered `403` with `cf-mitigated: challenge` and a "Just a moment..." interstitial, which is a JavaScript proof-of-work; nothing here tries to satisfy it. Measured by running twelve requests four times each, interleaved so the time of the run could not explain the result: on the **JSON listing endpoint** carrying a cookie jar was challenged 1 time in 48 against 11 cold, while on the **HTML detail pages** the jar was challenged 25 times in 48 against 5 cold. So a board walk keeps a jar — ordinary HTTP client behaviour, and the reason page one is fetched before the rest — and each detail read is deliberately cold. A challenge surviving one retry fails the board, which `syncBoard` records and skips without deactivating, so a challenged sync costs a refresh rather than an employer's postings. `fetchAvatureDescription` **throws** on a persistent challenge rather than returning null, and that distinction is load-bearing: null is written to the row as a settled "this posting has no description", and because an enriched row is never revisited it would cost that posting its pay, its eligibility signals and its role families permanently. Throwing lands in `enrichEligibility`'s catch, which leaves `eligibility_checked_at` unset so the row is simply tried again next sync.

## Shortlinks and job identity

Since about 2026-10-25 the vanshb03 feed ships every job's `url` as an opaque shortlink,
`https://go.vansh.nyc/<code>`, which answers with one `302` to the real posting. Duplicate removal
(`dedupePostings`) and the already-applied filter (`applicationMatchesPosting`) both identify a job
by `jobIdentityKey(url)`, and a shortlink shares a key with nothing. Measured on 2026-12-07, 2,621 of
12,899 active postings were shortlink rows, 1,379 of them second copies of a job already on the
feed under its real URL, and an application logged against one copy of a job did not hide the
other, so jobs already applied to came back into the feed.

Ingestion now resolves the link and stores the destination as `postings.url`:

- **`external_id` stays the shortlink.** It is the row's identity (`normalizeUrl` of the feed's
  URL), and re-keying it would deactivate every existing row and re-insert it with a new
  `first_seen_at`.
- **Only the shortener is asked.** `resolveShortlink` (`src/lib/shortlinks.ts`, pure and tested)
  reads the `Location` header with `redirect: "manual"` and never follows a redirect onto the
  employer's site. Eight requests at a time, five seconds each.
- **A link is resolved once.** `resolveFeedShortlinks` (`src/lib/feed-shortlinks.ts`) first reads
  the stored rows for the batch's external ids, and a row that already holds a destination answers
  for its link. The full sync hands that destination back to its upsert, which writes `url` on every
  row — otherwise each sync would put the shortlink back. If those stored rows cannot be read, the
  feed counts as failed for that run, so nothing is overwritten and no `github-feed` row is
  deactivated.
- **A failed resolution keeps the shortlink.** A dead code, a timeout or a network error leaves the
  posting exactly as it was before this change, never drops it (invariant 3).
- **The full sync spends at most 25 seconds resolving.** A normal run only meets the few dozen links
  new since the last one. A run that meets a backlog clears about 1,300 links and leaves the rest as
  shortlinks for the next run, so a deployment heals itself over a few syncs even without the
  backfill.
- **The feed poll resolves only links with no row yet**, within 15 seconds, before its insert-only
  write. A stored row's URL is never touched by the poll, so asking about its link would be wasted.

`scripts/backfill-shortlinks.ts` resolves everything already stored at once: every posting row
still holding a shortlink, active or not, and every `applications.job_url` that is one. Nothing else
revisits an application, and an application whose `job_url` is a shortlink hides only the one row it
was logged against rather than every row for that job.

`jobIdentityKey` changed alongside, because resolving the links exposed two gaps in it:

- **iCIMS addresses one requisition several ways.** The shortlink lands on
  `/jobs/4966/<title-slug>/job`, an application logged from the same job has
  `/jobs/4966/job?mobile=true`, and other rows end in `/jobs/<id>/login`. On an `icims.com` host the
  key keeps only `/jobs/<id>/job`.
- **Some boards carry the job id only in the query string**, and the key used to drop the whole
  query string: `stripe.com/jobs/search?gh_jid=…`, `careers.nintendo.com/?gh_jid=…`, Taleo's
  `jobdetail.ftl?job=…`, UKG's `OpportunityDetail?opportunityId=…`, the Greenhouse embed's
  `job_app?token=…`, and SuccessFactors' `career?company=…&career_job_req_id=…`, which 30 of the
  shortlinks resolve to. Every job on such a board shared one key, so dedupe kept one of them (41
  distinct active jobs were hidden that way on 2026-12-07) and an application to any one hid the rest.
  The key now keeps an **allowlist** of job-id params, plus the params that say whose board the id
  belongs to (`company`, `cid`, `org`) when an id is present. An unknown param is still dropped, so a
  missing entry can only leave a merge that was already there; a denylist would instead split a job
  every time a feed invented a tracking param. An id the path already carries is dropped too, or the
  Greenhouse adapter's `.../jobs/8208057003?gh_jid=8208057003` would stop matching the feed's bare
  `.../jobs/8208057003`. `src/lib/postings.test.ts` pins both rules with real URLs.

`normalizeUrl` is unchanged, on purpose: it generates the GitHub feeds' `external_id`.

## The feed poll and new-posting alerts

The full sync runs every four hours and cannot run more often (invariant 14). The Simplify feed
updates many times a day and is usually the first place a new internship appears, so a posting could
sit unseen for up to four hours — long enough to matter for roles that close early. The feed poll
(`src/lib/feed-poll.ts`, behind `POST /api/sync/feeds`, scheduled every ten minutes by the
`apptrack-feed-poll` `pg_cron` job from migration `0021`) closes that gap.

Each poll does three things:

1. **A conditional GET of each GitHub feed.** The ETags are kept in `app_meta` under `feed_poll`.
   An unchanged feed answers `304` with no body, so most polls download nothing.
2. **An insert-only write of a changed feed's recent entries** (dated within seven days), with
   `ON CONFLICT DO NOTHING`. An existing row is never touched: not `last_seen_at`, not `is_active`,
   not an enriched column. That is what makes the poll safe to overlap a running full sync with no
   lock. Removals still wait for the full sync. New vanshb03 shortlinks are resolved first, so a new
   row lands with the job's real URL (see "Shortlinks and job identity" above).
3. **Judging every active posting first seen since the last poll**, from any source, so a new
   Greenhouse row the full sync found alerts too. The poll enriches those rows first, then runs
   them through the owner's own `loadVisiblePostings` — target companies, role families,
   eligibility, US location, not applied, not hidden. A survivor alerts when the owner's research
   already rates its company `ready_now` or `target` for that role family, or a top-picks run already
   picked it (`src/lib/feed-alerts.ts`).

### The watch step, and why an alert needs evidence

An alert is only useful if it arrives before the rest of the applicant pool has seen the posting.
Measured on 2026-12-02 against Greenhouse's own `first_published`, the Simplify feed listed a
posting a median of **4.4 hours** after it went live (middle half 3.2–5.8 hours), and only 1 of 29
within an hour. Polling the feed more often cannot fix that, because the delay is upstream of it.

So each poll also runs the **watch step** (`src/lib/watch-poll.ts`). It reads the boards in
`sources.json` whose company the owner's research rates `ready_now` or `target` (228 boards on
2026-12-02), in least-recently-checked order, for at most 60 seconds, eight at a time:

| Provider | Read | Evidence of go-live time |
| --- | --- | --- |
| Greenhouse | The listing without descriptions; the full board only when something was published in the last three hours | `first_published`, exact |
| Lever | The board | `createdAt`, exact |
| Workday | A search for the recruiting year (`"2027"`, from `watchSearchYears`), at most six pages, keeping what the board dates today or yesterday | The board's previous *complete* check: a posting stored after it was not there at it |

New postings are inserted the same insert-only way as feed rows. The evidence is kept in
`app_meta.feed_poll.watch.evidence`, keyed by posting id, and pruned after three hours.
Every alert-worthy posting is notified, in one of two kinds (`buildNotifications`; the owner
chose this on 2026-12-03 after a day of fresh-only alerts):

- **"Live now"** — evidence less than an hour old. Always its own notification, priority 5, saying
  how recently the posting went live.
- **"Late alert"** — no such evidence, usually a feed find hours after the drop. Priority 3; five or
  more in one poll fold into one summary. These are the only alerts for companies with no
  watchable board.

The poll's response marks each alert `fresh` or `late`.

Limits worth knowing:

- **Only companies with a board in `sources.json` can send a "Live now".** 452 of the owner's 679
  top-tier companies had none on 2026-12-02 (Microsoft, Amazon, Oracle among them); their postings
  arrive as late alerts. Adding a board with the `add-source` skill is how a company starts sending
  fresh ones.
- **Workday titles must carry the year.** "Software Engineering Intern" with no year is not
  found by the watch; the full sync still ingests it, and it arrives as a late alert.
- **Boards with more than 120 year-matching results** (Target, Walmart, Merck) are read but never
  count as complete, because the search is ordered by relevance and a truncated read cannot prove
  a posting was absent.
- **The watch steps aside from minute 15 to 30 of every fourth UTC hour**, while the full sync
  walks the same Workday tenants; Workday rate-limits by caller. After three Workday 429s in one
  batch, the remaining boards in it are skipped until the next poll.

### Workday is blocked from Vercel; requests go through `workday-proxy`

From about 2026-11-14, Workday's CXS edge answered `429` to almost every request from Vercel. The
full sync at 04:17 UTC on 2026-12-03 lost 243 of its 248 Workday boards that way, and new Workday
rows fell from about 80 a day to single digits, with nothing failing loudly: a failed board keeps
its old rows. The same request from Supabase's network (`pg_net`) answered `200`. Vercel's egress
addresses are shared with every other tenant, so this is not a limit the app can stay under.

Every Workday request therefore goes through the `workday-proxy` Supabase Edge Function
(`supabase/functions/workday-proxy/`) when it is deployed, and directly when it is not:

- **Board searches are batched.** `searchWorkdayBoards` in `src/lib/workday.ts` sends 20 boards
  per call, two calls at a time, and the function walks each board's pages itself and returns only
  the five fields the app reads. Both the full sync and the watch use it. The walk is
  `supabase/functions/workday-proxy/walk.ts`, pure, so the app runs the same code directly as the
  fallback and `src/lib/workday-walk.test.ts` tests it under Node. Batching matters on the free
  plan: one call per request would have been about 1.2 million calls a month against a 500,000
  quota, and whole responses (facets included) would have exceeded the 5 GB egress quota.
- **Detail requests** (one per new posting, for its description) go through one call each.

The function only reaches `https://<tenant>.wd<N>.myworkdayjobs.com/wday/cxs/...` and requires the
`service_role` claim, so the public anon key cannot use it. It carries copies of
`keyword-filter.ts` and the facet half of `workday-posting.ts`, because Deno cannot import from
`src/`; the walk test fails if they drift. Deploy with `supabase functions deploy workday-proxy`,
keeping `verify_jwt` on, or through the Supabase MCP server with all four files.

### Coverage-only feeds

`speedyapply` (the README tables of `speedyapply/2027-SWE-College-Jobs`, schema
`speedyapply-markdown`) and `zshah101` (`data/jobs.json`, schema `zshah-json`) were added on
2026-12-02 for coverage, not speed: each carried about 30 postings from the previous week that no
other source had, but each commits about once a day. Their rows are ordinary `github-feed` rows. A
full sync that fails to fetch any feed now skips the `github-feed` deactivation for that run
rather than aborting, so one list's outage cannot deactivate the postings only it carried.

### Three rules keep the alerts honest

- **A job already on the feed does not alert.** When Simplify lists a role the Greenhouse board
  had for a week, the deduped survivor is the week-old row, and `isJustDropped` rejects it. The
  survivor is not always the old row — between two feed rows the one sorted first wins, and a new
  direct row always beats an old feed row — so `isJustDropped` also checks the earliest
  `first_seen_at` of *any* row carrying that identity before dedupe (`firstSeenByIdentity` from
  `loadVisiblePostings`). A resolved vanshb03 shortlink landing on a job Simplify already listed is
  the everyday case. As a second net, alerts are deduplicated by company and title, against this
  poll and against everything visible before it, for one job listed under URLs that share no
  identity key.
- **Unrated companies stay quiet.** An unrated company is a research gap for the hourly check, not
  a reason to buzz a phone. The bar is the owner's existing judgement, never a new keyword score.
- **A failed send is retried.** The watermark (`alertedThrough`) only advances after the
  notifications go out. The first poll ever only starts the clock, so the season's backlog never
  alerts.

Alerts go to [ntfy](https://ntfy.sh) when `NTFY_TOPIC` is set (`src/lib/notify.ts`). ntfy needs no
account or OAuth app, the same reasoning that keeps Gmail credentials out of the app. Up to four
alerts are sent individually and tap through to the application page. Five or more fold into one
summary that taps through to `APP_URL`. Without `NTFY_TOPIC`, the poll still runs and returns the
alerts it would have sent in its JSON response.

Replaying three real days (2026-11-15 to 2026-11-18) judged 288 newly seen postings and produced 20
alerts: 9 `ready_now` and 11 `target`, about seven a day.
