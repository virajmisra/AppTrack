-- Multi-user tenancy: identity, ownership and row-level security.
--
-- Until now every row in every table implicitly belonged to one person, and the app's only database
-- credential was the service-role key, which bypasses RLS by definition. Both facts were fine for a
-- local-only tool and are unshippable the moment a second person signs in.
--
-- Shared vs. owned, deliberately:
--   * `postings` stays GLOBAL. It is an expensive, employer-derived corpus and it is identical for
--     everyone — one sync serves twenty people at no extra cost. This is what makes hosting cheap.
--   * `applications`, `application_status_events`, `posting_hides`, `user_top_picks` and `profiles`
--     are per-user and carry RLS.
--
-- `user_id` is NULLABLE rather than NOT NULL, which is a transition state and not an oversight:
-- there is no `auth.users` row to point the 183 existing applications at until the owner signs in
-- for the first time. `claimLegacyRows` in src/app/auth/actions.ts adopts them, gated on
-- OWNER_EMAIL, and a follow-up migration can tighten the column once that has run.

-- ---------------------------------------------------------------------------
-- Who may sign in
-- ---------------------------------------------------------------------------

-- A hand-maintained allowlist. Supabase will happily create an account for anyone who completes a
-- Google sign-in, so the gate has to be ours: `src/lib/auth.ts` checks this table and signs out
-- anybody absent. Email is stored lower-cased; the app lower-cases before comparing.
create table if not exists invites (
  email       text primary key,
  invited_at  timestamptz not null default now(),
  invited_by  text,
  note        text
);

comment on table invites is
  'Allowlist of email addresses permitted to sign in. Absence means no account, not reduced access.';

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

-- One row per signed-in user, holding everything that used to be hardcoded in comments naming
-- "the candidate". See src/lib/candidate-profile.ts for how these map onto the display filters.
create table if not exists profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  display_name         text,
  school               text,

  -- Field(s) the candidate is searching in, as `role-families.json` ids. Empty is meaningful: it
  -- means onboarding has not been completed, and the feed shows nothing rather than everything.
  role_families        text[] not null default '{}',

  -- Work authorization, as the one question the display layer actually asks: must a posting offer
  -- a US location? True for every candidate served today.
  requires_us_location boolean not null default true,

  -- The three eligibility questions, mirroring the signal columns migration 0008 put on postings.
  has_clearance        boolean not null default false,
  academic_level       text not null default 'undergraduate'
                         check (academic_level in ('undergraduate', 'graduate')),
  seeking              text not null default 'internship'
                         check (seeking in ('internship', 'new_grad')),

  graduation_date      date,
  target_term          text,

  -- Self-reported interview preparation, used to calibrate the Ready now / Target / Reach cutoffs
  -- for someone who has no Claude Code session to read a resume for them.
  prep_self_assessment jsonb,

  -- The structured result of the copy-paste resume review (see src/lib/resume-assessment.ts).
  -- Null until the candidate has run it; it is never required.
  resume_assessment    jsonb,

  onboarded_at         timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

drop trigger if exists profiles_set_updated_at on profiles;
create trigger profiles_set_updated_at
  before update on profiles
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- Ownership on existing tables
-- ---------------------------------------------------------------------------

alter table applications            add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table application_status_events add column if not exists user_id uuid references auth.users(id) on delete cascade;

create index if not exists applications_user_idx on applications (user_id, status);
create index if not exists application_status_events_user_idx on application_status_events (user_id);

-- The Gmail message id must be unique PER USER, not globally. Two people can each receive their own
-- confirmation email from the same employer, and under the old global unique index the second one
-- to reconcile would silently lose their row.
drop index if exists applications_source_ref_idx;
create unique index if not exists applications_user_source_ref_idx
  on applications (user_id, source_ref)
  where source_ref is not null;

-- ---------------------------------------------------------------------------
-- Hiding a posting is a per-user decision
-- ---------------------------------------------------------------------------

-- `postings.hidden_at` (migration 0005) records "I looked at this and I'm not applying", which is a
-- statement by one person about one posting. Stored on the shared posting it would hide that row
-- from everybody. The column is left in place and unused so the existing hides are not lost; it is
-- migrated into this table by claimLegacyRows.
create table if not exists posting_hides (
  user_id    uuid not null references auth.users(id) on delete cascade,
  posting_id uuid not null references postings(id) on delete cascade,
  hidden_at  timestamptz not null default now(),
  primary key (user_id, posting_id)
);

create index if not exists posting_hides_user_idx on posting_hides (user_id);

-- ---------------------------------------------------------------------------
-- Top picks are per-user
-- ---------------------------------------------------------------------------

-- Stored as the whole `top-picks.json` payload rather than normalized into columns, because it is
-- written and read as a unit by the `top-picks` skill and the shape is already versioned by that
-- file's schema. Five picks is a couple of kilobytes.
create table if not exists user_top_picks (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  payload      jsonb not null,
  generated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table profiles              enable row level security;
alter table applications          enable row level security;
alter table application_status_events enable row level security;
alter table posting_hides         enable row level security;
alter table user_top_picks        enable row level security;
alter table postings              enable row level security;
alter table app_meta              enable row level security;
alter table invites               enable row level security;

-- Owned tables: a user sees and writes only their own rows. The service-role key used by the sync
-- and by every server action today bypasses all of this; these policies are what will protect data
-- once requests start being made with the user's own token.
drop policy if exists profiles_own on profiles;
create policy profiles_own on profiles
  for all to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists applications_own on applications;
create policy applications_own on applications
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists application_status_events_own on application_status_events;
create policy application_status_events_own on application_status_events
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists posting_hides_own on posting_hides;
create policy posting_hides_own on posting_hides
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists user_top_picks_own on user_top_picks;
create policy user_top_picks_own on user_top_picks
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Shared tables: readable by any signed-in user, writable only by the service role (which is not
-- subject to policies at all, so the absence of a write policy is the write restriction).
drop policy if exists postings_read on postings;
create policy postings_read on postings for select to authenticated using (true);

drop policy if exists app_meta_read on app_meta;
create policy app_meta_read on app_meta for select to authenticated using (true);

-- The allowlist is checked server-side with the service role. No policy is granted to
-- `authenticated`, so a signed-in user cannot read who else has been invited.
