# AppTrack

A job board for you and a few people you invite. It collects internship postings from company
job boards, narrows them to the ones each person could actually get, and tracks the applications.

## What it does

- Pulls postings from Greenhouse, Lever, Workday, Avature and public GitHub internship feeds — 46
  company boards and 2 feeds, around 3,300 active postings at any time.
- Narrows them to each person's field. Software, mechanical and manufacturing engineering, supply
  chain and operations, and business/finance/consulting are the fields it ships with; they live in
  `role-families.json` and are meant to be edited.
- Reads each posting's description for who may apply — clearance required, graduate students only,
  post-graduation roles — and records those as facts about the posting, so an undergraduate and a
  graduate student reading the same feed get different, correct answers. Pulls out the pay range
  from the same text.
- Tracks applications, picking most of them up automatically from confirmation emails.
- Hides postings once you've applied — or once you've decided you won't.
- Runs single-user on a laptop, or multi-user behind invite-only Google sign-in. See
  [`DEPLOYING.md`](DEPLOYING.md).

## Running it

Needs a [Supabase](https://supabase.com) project.

```bash
npm install
cp .env.local.example .env.local   # then fill in your Supabase URL and service role key
npm run dev
```

There is no migration runner: run each file in `supabase/migrations/` once, in order, in the
Supabase SQL editor.

```bash
npm test        # node --test
npm run lint
```

## Configuration

Three files are meant to be edited by hand as gaps show up:

| File | What it holds |
| --- | --- |
| `sources.json` | Which job boards to pull from |
| `role-families.json` | Which job titles count as which field |
| `target-companies.json` | Which companies are worth applying to |

How demanding each company's interview loop is lives in the database rather than in a file, because
it is shared between users and keyed by role family — see `/research` in the app, and
`supabase/migrations/0012_research_by_role_family.sql` for the shape.

## Hosting it for other people

[`DEPLOYING.md`](DEPLOYING.md) covers turning on accounts: migrations, Google sign-in, the invite
allowlist, the sync cron, and what is still shared between users.

## Architecture

[`AGENTS.md`](AGENTS.md) is the router: the commands, the pipeline in a paragraph, and the
invariants worth knowing before changing anything. The reasoning behind each layer lives in
[`docs/`](docs/).
