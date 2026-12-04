---
name: add-source
description: Add a new job-posting source to AppTrack — verify an ATS board token actually serves public JSON, add it to sources.json, sync, and confirm postings land. Use when asked to add a company, board, ATS provider, or GitHub feed to the postings pipeline.
---

# Adding a posting source

`sources.json` has five hand-editable arrays: `greenhouse`, `lever`, `workday`, `avature`, and
`githubFeeds`. Adding a company is usually a config-only change. Adding a *provider* means a new
fetch module.

**Which provider to reach for.** Greenhouse and Lever skew heavily to tech startups. If the target
is a manufacturer, retailer, bank, insurer, logistics firm or consumer-goods company, try Workday
first — that is where most of those employers post, and it reaches the mechanical engineering,
supply chain and business candidates the tracker now serves. If the company is not on Workday, try
**Avature** next, which is where a lot of beauty, apparel, luxury and retail employers are; L'Oréal
is on it and is reachable no other way.

**Verify before you add.** `sync.ts` throws on a non-OK response from any Greenhouse or Lever
board, and a throw aborts the entire sync — one dead token takes down every source behind it. Most
tokens do not work: of ~50 Lever candidates probed, only 4 had the public v0 API enabled, and
5 of 28 Greenhouse candidates 404'd.

## Which AppTrack this talks to

Every command below uses `$APPTRACK`, which is the deployment by default:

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

## Adding a company to an existing provider

**1. Probe the token.** It must return a JSON array (Lever) or a `jobs` array (Greenhouse):

```bash
# Lever — a JSON array means enabled; {"ok":false,"error":"Document not found"} means it is not
curl -s "https://api.lever.co/v0/postings/<token>?mode=json&limit=1" | head -c 200

# Greenhouse — expect HTTP 200
curl -s -o /dev/null -w "%{http_code}\n" "https://boards-api.greenhouse.io/v1/boards/<token>/jobs"
```

**2. Check it actually yields matching roles.** A board that returns 200 but has no intern SWE
postings costs a multi-megabyte fetch every sync for nothing (Lever `?mode=json` returns full
descriptions — Palantir's board is ~5.8 MB). Pull the titles and apply the same filter
`src/lib/keyword-filter.ts` would:

```bash
curl -s "https://boards-api.greenhouse.io/v1/boards/<token>/jobs" \
  | jq -r '.jobs[].title' | grep -iE 'intern|co-?op' | grep -iE 'software|swe|machine learning|data|product'
```

Prefer boards with current matches. A strong target company with zero matches right now is
still reasonable to add — postings are seasonal — but note it rather than adding many at once.

**3. Add the entry**, copying the `requireAllGroups` / `excludeAny` block verbatim from a
neighbouring entry so filtering stays uniform:

```json
{ "name": "<Display Name>", "boardToken": "<token>",
  "requireAllGroups": [["intern", "internship", "co-op", "coop"], ["software engineer", "..."]],
  "excludeAny": ["senior", "staff", "principal", "lead", "phd", "mba"] }
```

`name` is what lands in `postings.company` and is matched against `target-companies.json` by
`normalizeCompanyName` (exact match after normalisation, deliberately not substring), so it must
match the allowlist spelling. Add it to `target-companies.json` too if it is not already there.

**4. Sync and confirm** the new entry appears with a non-zero `fetched`:

```bash
SYNC=()
[ -n "${SYNC_SECRET:-}" ] && SYNC=(-H "x-sync-secret: $SYNC_SECRET")

curl -s -X POST "$APPTRACK/api/sync" "${SYNC[@]}" | jq '.results[] | select(.source | test("<Name>"))'
```

**5. Run it twice.** On the second sync the new source's `deactivated` should be ~0 — anything
else means the per-company deactivation scope is wrong and it is expiring its own rows.

## Adding a Workday board

A Workday board is addressed by three coordinates read out of its careers URL,
`https://{tenant}.wd{wdNum}.myworkdayjobs.com/en-US/{site}`.

**Do not guess the tenant.** This is the one rule that matters. Tenant names are frequently
abbreviations or unrelated words — Caterpillar is `cat`, RTX is `globalhr`, General Mills is
`genmills`, and Procter & Gamble's *site* is literally `1000`. Shard numbers vary too (`wd1`,
`wd3`, `wd5`, `wd12` all occur in the current config). A blind sweep over 85 plausible tenant names
with 16 common site names found **zero** working boards. Every entry in `sources.json` came from a
real URL instead.

Note also that a wrong site name returns 422 on essentially any hostname, so a 422 is *not*
evidence that the tenant is right.

**1. Find the real URL.** Search the web restricted to `myworkdayjobs.com`, e.g.
`"<company> myworkdayjobs internship"`, and read the coordinates straight out of a posting URL.
Fetching the company's careers page and looking for a `myworkdayjobs.com` link also works. Many
large industrials are not on Workday at all — Deere, Cargill, Cummins and Emerson all use
Phenom- or SuccessFactors-style sites — so record that and move on rather than hunting.

**Mine the feeds before you search.** The two GitHub feeds in `sources.json` hold tens of
thousands of real posting URLs, and a Workday, Greenhouse or Lever URL among them *is* a set of
coordinates read off a working board — which is exactly what the rule above asks for, without a
single web search. Matching `https://{tenant}.wd{N}.myworkdayjobs.com/(en-US/)?{site}` over both
listing files and `postings.url` yielded 1,110 companies' Workday coordinates in one pass. Two
cautions: the URL that happened to be in the feed may point at a *regional* site (The Home Depot
mined as `CareerDepotCanada` when `CareerDepot` is the US one) or a narrow one (Unilever as
`Unilever_Experienced_Professionals` rather than `Unilever_Early_Careers`), and site names are
case-sensitive. Always confirm with `scripts/probe-sources.ts` and read its `sampleLocations`
before adding.

**These employers are not reachable by any adapter this repo has.** Checked directly, so do not
re-hunt them:

| ATS | Companies found on it |
|---|---|
| SAP SuccessFactors | XPO, GXO Logistics, Union Pacific, Norfolk Southern, Cargill, Bunge, Nutrien, The Hershey Company, McCormick, Flowers Foods, Kellanova, Molson Coors, Colgate-Palmolive, Reckitt, Newell Brands, Ferrero, Under Armour, Crocs, Tractor Supply |
| iCIMS | PepsiCo, Costco, Dollar General, Ulta Beauty, Post Holdings, Danone North America, Hanesbrands, Energizer Holdings, Reyes Beverage Group, Bob Evans Farms |
| Oracle Cloud HCM / Taleo | CSX, Kroger, Albertsons, Macy's, AutoZone, Bath & Body Works, Hormel Foods, Penske Truck Leasing, Schneider National, McLane Company |
| SmartRecruiters | Expeditors International, Red Bull, Syngenta |
| IBM Kenexa BrassRing | Archer Daniels Midland, Publix, Performance Food Group |
| Phenom | DHL Supply Chain, O'Reilly Automotive, U.S. Venture |
| Eightfold | Keurig Dr Pepper, Bimbo Bakeries USA |
| Other | Best Buy (ServiceNow), Ahold Delhaize USA (AppVault), Utz Brands (ADP), Knight-Swift (Jobvite), Landstar (Dayforce), Dot Foods (jboard.io), FedEx (Paradox AI) |

Avature **is** reachable now — see *Adding an Avature portal* below. Ralph Lauren and Ross Stores
are both on it, though neither had served the listing endpoint when last checked.

**SuccessFactors is the highest-leverage adapter this repo does not have** — it alone would reach
four of the six largest freight and rail employers plus most of the agriculture and packaged-food
names, which is precisely the supply-chain gap. It has no stable public JSON endpoint of the shape
the other adapters use, so it needs real work rather than a config entry. SmartRecruiters
is the easiest of the rest: `https://api.smartrecruiters.com/v1/companies/{id}/postings` is public
and JSON.

FedEx deserves its own note, because its Workday tenant looks like a false negative and is not one.
`fedex.wd1` is real and answers, but every US site is a targeted portal that returns
`{"total":0,"jobPostings":[]}` even on a blank `searchText` — only the non-US sites (`FXE-EU_External`,
`FXE_APAC_External`, `FXE-MEISA-External`, `FXE-LAC_External_Career_Site`,
`FXE-Canada_External_Career_Site`) serve the search API. US roles run through Paradox AI on
`careers.fedex.com`.

**2. Verify it answers.** For more than a couple of boards, use
`node --experimental-strip-types scripts/probe-sources.ts candidates.json verdicts.json` — it runs
the same request and the same `titleMatchesFilters` screening a sync would, walks the same pages,
applies the same US country facet, and reports the number of postings that would actually be
ingested along with sample titles and locations. It retries 429 and 5xx with backoff, so a board it
calls unreachable is one a sync would also fail to reach.

By hand, for one board — the listing endpoint is a POST, not a GET:

```bash
curl -s -X POST "https://<tenant>.wd<N>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs" \
  -H "Content-Type: application/json" -H "Accept: application/json" \
  -H "User-Agent: Mozilla/5.0" \
  -d '{"appliedFacets":{},"limit":20,"offset":0,"searchText":"intern"}' | jq '.total'
```

A working board returns a numeric `total` and a non-empty `jobPostings` array. Then check the
titles are worth having — `searchText` is fuzzy and matches well beyond the title, so a board
reporting 345 results may hold only 134 intern-titled ones:

```bash
curl -s -X POST ".../jobs" ... -d '{"appliedFacets":{},"limit":20,"offset":0,"searchText":"intern"}' \
  | jq -r '.jobPostings[].title' | grep -iE 'intern|co-?op'
```

Two things worth knowing before you commit a board. `searchText` only narrows how many pages get
walked, so pick it to keep that number small: Truist's board returns 862 results for `intern` (40
pages) but 9 for `internship`, with the same 5 intern-titled postings either way. And a board that
answers curl can still fail from the app — Truist returns 200 to curl with the app's exact headers
and a consistent 500 to the running server, which is why it is not in `sources.json`. Confirm a new
board survives a real sync, not just a curl.

**3. Add it** to the `workday` array as
`{name, tenant, site, wdNum, requireAllGroups, excludeAny}`. Use the same term-only
`requireAllGroups` as the existing entries: role filtering belongs to the display layer, not
ingestion. `usOnly` defaults to true and should normally be left alone — see `src/lib/workday.ts`.

**4. Audit the locations after the first sync.** This matters more for Workday than for the other
providers, because a global employer's search results carry a bare site code
("MADRID GENERAL OFFICE", "IRAPUATO PLANT") that names no country, which
`isNonUsOnlyLocation` reads as unverifiable and therefore keeps:

```bash
./scripts/db.sh 'postings?select=company,title,location&source=eq.workday&is_active=eq.true' > /tmp/rows.json
node --experimental-strip-types scripts/audit-locations.ts /tmp/rows.json
```

Read the "kept locations naming no recognisable US state" list. Everything on it should be a US
place. If a foreign one appears, the board is probably not advertising a country facet for
`workday.ts` to apply — check, rather than adding ambiguous city names to `work-location.ts`,
whose list deliberately excludes names the US also uses (Paris, Rome, Moscow and St Petersburg are
all US cities too).


## Adding an Avature portal

An Avature portal is addressed by the two coordinates in its careers URL,
`https://{host}/{portalPath}/SearchJobs` — for example `careers.loreal.com` and `en_US/jobs`.
Avature is where a lot of large consumer, beauty, apparel and retail employers are, and none of
them are reachable any other way.

**1. Confirm the employer is on Avature.** Fetch the careers site and look for the platform's own
name in the markup. Nothing else identifies it reliably:

```bash
curl -s "https://<careers-host>/" -H "User-Agent: Mozilla/5.0" | grep -oiE 'avature' | head -1
```

The URL shape is the other tell: Avature portals serve `/{locale}/{portal}/SearchJobs` and
`/{locale}/{portal}/JobDetail/{slug}/{id}` paths.

**2. Find the portal path**, which is the segment between the host and `SearchJobs`. Read it off a
real posting or search URL rather than guessing — a wrong path returns **200 with a landing page**,
not a 404, so guessing produces false positives.

**3. Probe the listing endpoint.** It must return a JSON array. Many portals have it turned off,
and those answer 200 with HTML, so check the body rather than the status code:

```bash
curl -s "https://<host>/<portalPath>/SearchJobsAJAXJSON?search=intern" \
  -H "User-Agent: Mozilla/5.0" -H "Accept: application/json" \
  | python3 -c "import json,sys; b=sys.stdin.read().strip(); d=json.loads(b); print(len(d),'rows'); [print(' ',r['id'],r['label'][:60],'|',r.get('location'),'|',r.get('postedDate')) for r in d[:5]]"
```

A working portal prints a row count and sample postings. If `json.loads` raises, the portal does
not serve this endpoint — Ross Stores is the known example — and there is nothing to add.

**4. Find the US country facet**, if the employer is global. Open the portal's search page, tick its
country filter for the United States, and read the resulting query parameter straight out of the
URL — it looks like `3_110_3=18076`. These are opaque per-portal ids and cannot be discovered from
the JSON response, which carries no facet block, so this is the one thing that has to be copied by
hand. Add it as the entry's `filters` map. Confirm it narrows:

```bash
# should return noticeably fewer, US-only rows than the unfiltered query
curl -s "https://<host>/<portalPath>/SearchJobsAJAXJSON?search=intern&<facet>=<value>" \
  -H "User-Agent: Mozilla/5.0" | python3 -c "import json,sys; d=json.loads(sys.stdin.read().strip()); print(len(d)); [print(' ',r.get('location')) for r in d[:8]]"
```

**5. Add the entry** to the `avature` array, with the same term-only `requireAllGroups` as every
other provider:

```json
{ "name": "<Display Name>", "host": "<careers-host>", "portalPath": "en_US/jobs",
  "filters": { "3_110_3": "18076" },
  "requireAllGroups": [["intern", "internship", "co-op", "coop"]],
  "excludeAny": ["senior", "staff", "principal", "lead", "phd", "mba"] }
```

**Expect Cloudflare.** These portals sit behind Cloudflare Bot Management, which answers a
challenged request with `403` and a `cf-mitigated: challenge` header. That is a JavaScript
proof-of-work and it is not something to work around — the adapter retries once and then fails the
board, which `syncBoard` records and skips without deactivating anything. If a probe returns 403,
wait and try again rather than reaching for a heavier client. A board that is challenged on most
syncs is not worth adding.

Two consequences already handled in `avature.ts`, worth knowing if you are debugging it: the board
walk carries a cookie jar and the per-posting description fetch deliberately does not, because the
two endpoints score in opposite directions (measured 1/48 challenged with a jar versus 11/48 cold on
the listing endpoint, and 25/48 with a jar versus 5/48 cold on detail pages).

**6. Sync and confirm**, exactly as for the other providers, then check the locations:

```bash
./scripts/db.sh 'postings?select=company,title,location&source=eq.avature&is_active=eq.true' > /tmp/rows.json
node --experimental-strip-types scripts/audit-locations.ts /tmp/rows.json
```

## Adding a GitHub feed

Feed entries need a `schema` matching one of the shapes in `src/lib/github-feed.ts`:
`categorized` (SimplifyJobs — filters on an entry `category` allowlist) or `keyword`
(title keywords). Fetch the raw `listings.json` and confirm its entries carry the fields
`SimplifyEntry` or `VanshEntry` expects before adding. A feed with a different shape needs a new
`schema` branch in both `github-feed.ts` and `src/lib/sources.ts` — say so rather than forcing it.

Note that new-grad feeds are not internship feeds: the `requireAllGroups` blocks all require an
intern keyword, so a new-grad listing file will silently match almost nothing.

## Adding a whole provider

Follow `src/lib/lever.ts` — it is the smallest complete example. The pieces are:

1. A `<Provider>Source` interface and config key in `src/lib/sources.ts` (plus the `loadSources`
   default).
2. A fetch module returning `NormalizedPosting[]`, filtered through `titleMatchesFilters`.
3. The source string added to `NormalizedPosting["source"]` in `src/lib/postings.ts`.
4. A per-company loop in `sync.ts` mirroring the Greenhouse one — upsert on
   `source,company,external_id`, then deactivate that source+company's rows older than
   `syncStartedAt`.
5. If the provider returns descriptions inline, an extractor in `src/lib/description.ts` and a
   branch in `enrichEligibility()`, so those postings skip the capped external-fetch path.

No DB migration is needed — `postings.source` is untyped `text`.

**Watch the date field.** `posted_at` drives the 30-day recency filter in `src/lib/visible-postings.ts`. Lever's
`createdAt` is when the requisition was created, not when the role was posted: Palantir's spans up
to 10 years, so 55 of 56 eligible Palantir postings are filtered out of the page. If a provider's
date has this problem, say so — it decides whether the source shows up at all.
