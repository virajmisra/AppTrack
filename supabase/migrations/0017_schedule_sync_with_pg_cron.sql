-- 0017 — schedule the postings sync from inside Postgres, with pg_cron and pg_net.
--
-- APOSTROPHES: every apostrophe in a comment in this file is U+2019, not ASCII — see 0013 for why
-- an ASCII one silently truncates the script in the Supabase SQL Editor.
--
-- WHY. The four-hourly sync used to be triggered by .github/workflows/sync.yml, and that had two
-- measured problems (docs/performance.md):
--
--   * GitHub delays or drops scheduled runs on the free tier. Nine ran over one 54-hour window
--     where thirteen or fourteen were due, so the real cadence was nearer six hours than four.
--   * The runner held a curl open for the whole sync, and every second of that billed against the
--     private repository’s 2,000 free Actions minutes a month.
--
-- pg_cron runs on the database we already have, fires on time, and costs nothing per run. pg_net
-- makes the HTTP request from a background worker, so the cron job itself returns in milliseconds
-- and no runner sits waiting.
--
-- WHAT THIS DOES NOT CHANGE. The sync still runs inside the Vercel function behind /api/sync, so
-- the 300-second maxDuration ceiling documented on that route still applies. The cadence stays at
-- four hours and on minute 17, which is the schedule the workflow had — see AGENTS.md invariant 14
-- for why the only safe adjustment is slower.
--
-- SECRETS. The deployment origin and SYNC_SECRET are read from Supabase Vault at run time and
-- never appear in this file, which is committed. Create them once, before the first run, in the
-- SQL Editor or through the Supabase MCP server — substitute the real values:
--
--   select vault.create_secret(<origin>, ’apptrack_url’);       -- e.g. https://apptrack.example.com
--   select vault.create_secret(<secret>, ’apptrack_sync_secret’); -- the SYNC_SECRET set in Vercel
--
-- (The quotes in that example are U+2019 so the SQL Editor does not miscount them; type ASCII
-- quotes when running it.) To rotate either, use vault.update_secret on the same name.
--
-- A missing secret raises rather than sending an unauthenticated request, so the failure lands in
-- cron.job_run_details instead of as a quiet 401.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- A schema PostgREST does not expose. A function in public would be callable as
-- /rest/v1/rpc/trigger_sync by anyone holding the publishable key, which would make it exactly the
-- open denial-of-wallet that SYNC_SECRET exists to close.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.trigger_sync()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  origin text;
  secret text;
begin
  select decrypted_secret into origin
    from vault.decrypted_secrets where name = 'apptrack_url';
  select decrypted_secret into secret
    from vault.decrypted_secrets where name = 'apptrack_sync_secret';

  if origin is null or secret is null then
    raise exception 'trigger_sync: vault secrets apptrack_url and apptrack_sync_secret must both be set';
  end if;

  -- The timeout sits above the route maxDuration of 300 seconds, so pg_net is never the side that
  -- gives up first and the recorded response is the real outcome of the sync.
  return net.http_post(
    url := rtrim(origin, '/') || '/api/sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', secret
    ),
    timeout_milliseconds := 330000
  );
end;
$$;

revoke all on function private.trigger_sync() from public, anon, authenticated;

-- cron.schedule upserts by job name, so rerunning this migration replaces the job, not doubles it.
select cron.schedule('apptrack-sync', '17 */4 * * *', 'select private.trigger_sync()');
