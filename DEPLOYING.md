# Hosting AppTrack for other people

AppTrack runs in one of two modes, and it decides which by looking at whether the public Supabase
credentials are configured:

| | Single-user | Multi-user |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_*` set | no | yes |
| Sign-in | none | Google, invite-only |
| Whose data is shown | everything in the database | the signed-in user's rows only |
| Protected by | nothing — assumes localhost | row-level security |

That choice is made on the presence of the credentials rather than on a flag so the failure is
secure: a deployment that has them is gated, and one that does not cannot silently believe it is.
A local checkout with no `NEXT_PUBLIC_*` values keeps working exactly as it always has.

Everything below is the multi-user path.

## 1. Run the migrations

There is no migration runner. Run each file in `supabase/migrations/` once, in order, in the
Supabase SQL editor. `0009_multi_user.sql` and `0010_api_tokens.sql` are what create accounts,
ownership and row-level security.

Check it took:

```sql
select tablename, rowsecurity from pg_tables
 where schemaname = 'public' order by tablename;
```

Every table should report `rowsecurity = true`.

## 2. Turn on Google sign-in

In the Supabase dashboard, **Authentication → Providers → Google**: enable it and paste in a client
ID and secret from a Google Cloud OAuth 2.0 credential. In that Google credential, the authorised
redirect URI is the one Supabase shows on the same screen — `https://<project-ref>.supabase.co/auth/v1/callback`,
*not* your own domain.

Then, under **Authentication → URL Configuration**, set the Site URL to your deployed origin and add
`https://<your-domain>/auth/callback` to the redirect allowlist. Sign-in fails with a redirect error
if this is missed.

## 3. Invite people

Inviting somebody takes **two** steps in two different places, and missing the first one is the
usual reason a sign-in fails for a person who is definitely in `invites`.

### 3a. Add them as a Google test user, while the consent screen is unpublished

A Google OAuth app starts in **Testing**, and a Testing app will only sign in addresses on its
test-user list. Everyone else gets Google's own "app has not completed verification" refusal before
your app ever sees them, so nothing in the database can rescue it.

In the Google Cloud console, open **APIs & Services → OAuth consent screen → Audience**, find
**Test users**, and add the person's Google address. The list holds 100.

Two consequences of Testing mode worth knowing: a refresh token expires after **seven days**, so
everybody has to sign in again weekly, and every new person needs this step as well as the SQL
below. Publishing the consent screen removes both, and is the right move once more than one or two
people use the deployment.

Check which mode you are in before inviting. If the screen says the app is **In production**, skip
this step entirely — the test-user list stops mattering.

### 3b. Add them to the invite allowlist

Supabase will happily create an account for anyone who completes a Google sign-in, so the second
gate is the app's own `invites` table. An address that is not in it gets signed straight back out
and the orphaned account is deleted.

```sql
insert into invites (email, note) values
  ('you@example.com',    'owner'),
  ('friend@example.com', 'mech eng');
```

Store addresses lower-cased — the app lower-cases before comparing, but the primary key does not.

### 3c. What the new person sees first

They land on the onboarding survey, which asks for their fields, academic level, target term, work
authorization and clearance. Nothing works until they finish it: an un-onboarded profile has no role
families, and the display filters treat an empty selection as matching nothing rather than
everything, so their feed would otherwise be empty for a reason they cannot see.

**Tell a non-software invitee that every company will read `unrated` at first.** All 485 baseline
tier rows are `role_family = software` and none are `general`, so `resolveTier` finds nothing for a
mechanical, supply-chain or business reader and honestly reports no rating. That is the design —
readiness is a judgement about one person against one loop, and guessing it from brand reputation is
the mistake this project reverted once already — but unexplained it reads as a broken feed. The
research record is in better shape for them: 107 company-level write-ups resolve for any discipline,
labelled as general. `/research/contribute` is how the role-specific gaps get filled.

## 4. Set the environment

| Variable | Why |
|---|---|
| `SUPABASE_URL` | Server-side database access. |
| `SUPABASE_SERVICE_ROLE_KEY` | Bypasses RLS. Server-side only — never expose it. |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser sign-in. Turning this on is what enables auth. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser sign-in. Safe to expose: RLS is what protects the data, not this string. |
| `OWNER_EMAIL` | The one account allowed to adopt rows that pre-date accounts. Unset disables the claim. |
| `SYNC_SECRET` | Required to trigger `/api/sync`. **Set this in production.** |
| `NTFY_TOPIC` | Optional. The ntfy topic new-posting alerts are pushed to. Unset sends nothing. Make it long and random (`openssl rand -hex 16`): on the public server the name is the only secret. |
| `NTFY_SERVER`, `NTFY_TOKEN` | Optional. A self-hosted ntfy server and its access token, instead of `https://ntfy.sh`. |
| `APP_URL` | Optional. Where a summary alert (five or more postings at once) taps through to. |

`SYNC_SECRET` matters more than it looks. `/api/sync` writes the shared corpus and makes several
hundred outbound requests; left open on a public URL it is a free denial-of-wallet against every job
board in `sources.json`.

## 5. Deploy

Vercel needs no configuration beyond the environment variables. It does not schedule the sync:
migration `0017` does, as a `pg_cron` job in Supabase that calls `/api/sync` every four hours
through `pg_net`. The job reads the deployment origin and `SYNC_SECRET` from Supabase Vault, so
create both secrets once, with the real values, after running the migration:

```sql
select vault.create_secret('https://your-domain', 'apptrack_url');
select vault.create_secret('<the SYNC_SECRET set in Vercel>', 'apptrack_sync_secret');
```

Migration `0021` adds a second job, `apptrack-feed-poll`, which calls `/api/sync/feeds` every ten
minutes with the same two secrets. It polls the GitHub feeds and pushes an alert to `NTFY_TOPIC`
when a posting drops that the owner already rates `ready_now` or `target` — see
`docs/ingestion.md`, "The feed poll". To get the alerts on a phone, install the ntfy app and
subscribe to the topic.

If you rotate `SYNC_SECRET` in Vercel, update the Vault copy too, with `vault.update_secret`.
Otherwise every scheduled run answers 401. To check that the job is running:

```sql
-- Did the job fire? (This only confirms the request was queued.)
select status, start_time, return_message from cron.job_run_details
 order by start_time desc limit 5;

-- What did /api/sync answer? pg_net keeps responses for about six hours.
select id, status_code, timed_out, error_msg, created, left(content, 300)
  from net._http_response order by created desc limit 5;
```

`.github/workflows/sync.yml` remains for starting a run by hand from the Actions tab. It needs two
repository secrets, `APPTRACK_URL` and `SYNC_SECRET`. Running `select private.trigger_sync();` in
the SQL Editor does the same thing without using any Actions minutes.

The page no longer syncs inline on load. It used to, which was fine for one person and is wrong for
several: a sync takes about 150 seconds, so whoever loaded a stale page first paid for it with a
blank screen, and several users hitting a stale page would each start their own sync against the
same boards.

## 6. First sign-in

Sign in as `OWNER_EMAIL`, complete the onboarding survey, then go to **Account**. If the database
has rows that pre-date accounts, an "Adopt the pre-account records" panel appears there — it assigns
the existing applications and status events to you and moves hidden postings out of the shared
`postings.hidden_at` column into your own `posting_hides` rows. It is idempotent and only ever
touches rows that still belong to nobody, so it cannot take a second user's data.

## 7. Connect a Claude Code session (optional)

Only needed for the automated features: the hourly check, Gmail reconciliation and top picks. A
friend without Claude Code still gets the feed, the filters, the tiers and manual tracking — they
just do not get those.

On **Account**, create an API token. It is shown once and stored only as a SHA-256 hash, so a lost
token is revoked and replaced rather than recovered. Then point the skills at the deployment:

```bash
export APPTRACK_URL=https://your-domain
export APPTRACK_TOKEN=apptrack_...

curl -s "$APPTRACK_URL/api/shortlist" -H "Authorization: Bearer $APPTRACK_TOKEN"
```

## What is still shared between users

Worth being explicit, because some of it is deliberate and some of it is unfinished.

**Deliberately shared.** The `postings` corpus — it is identical for everyone, and one sync serving
twenty people at no extra cost is what makes this cheap to host. Also `sources.json`,
`role-families.json` and `target-companies.json`, which are hand-edited config describing job
markets rather than people.

**Deliberately shared, as of migration 0012.** `company_research` — how a company's interview loop
actually works is a fact about the company, so one person's reading improves everybody's view. That
is the property that makes research compound across users instead of staying the owner's chore. It
is keyed by company *and* role family, because a software intern and a mechanical intern at the same
employer go through materially different loops.

**Deliberately per user.** `company_tiers` holds Ready now / Target / Reach, which is a judgement
about one person's preparation against one loop. Rows with a null `user_id` are the shared baseline
a new account falls back to until it forms its own; a user's own row always wins. `user_top_picks`
is entirely personal and has no baseline at all — picks name the candidate's own resume gaps against
named companies.

**Never shared, and never uploaded.** `applicant-profile.json` and `applicant-credentials.json` stay
on each person's own machine. The credentials file holds plaintext ATS passwords and has no business
in a shared database, which is why the `stage-application` skill remains a local, Claude-Code-only
workflow.
