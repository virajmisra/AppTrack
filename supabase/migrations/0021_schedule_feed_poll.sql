-- 0021 — poll the GitHub feeds every ten minutes and alert on new postings worth applying to early.
--
-- APOSTROPHES: this file deliberately contains none in its comments — see 0013 for why an ASCII one
-- silently truncates the script in the Supabase SQL Editor.
--
-- WHAT. A second pg_cron job, apptrack-feed-poll, which POSTs to /api/sync/feeds. That route
-- (src/lib/feed-poll.ts) makes a conditional GET of each GitHub feed, inserts only rows it has never
-- seen, enriches every posting first seen since its last run, and sends a push notification for the
-- ones the owner already rates ready_now or target, or has already picked.
--
-- WHY THIS IS NOT A FASTER FULL SYNC. Invariant 14 stands: the full sync walks 383 boards with no
-- lock, and its cadence only ever gets slower. This job is a different shape. It fetches two files,
-- usually answered 304 with no body, and its only write to postings is INSERT ... ON CONFLICT DO
-- NOTHING. It never deactivates a row, never touches last_seen_at on an existing row, and never
-- overwrites an enriched column, so overlapping a running full sync changes nothing either one
-- writes. The worst overlap is both enriching the same new row, which writes the same answer twice.
--
-- Minutes 3, 13, 23 and so on, so it never lands on minute 17 alongside the full sync it would only
-- be duplicating the feed half of. The vault secrets are the ones 0017 already reads.

create or replace function private.trigger_feed_poll()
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
    raise exception 'trigger_feed_poll: vault secrets apptrack_url and apptrack_sync_secret must both be set';
  end if;

  -- Above the route maxDuration of 120 seconds, for the same reason 0017 sits above 300.
  return net.http_post(
    url := rtrim(origin, '/') || '/api/sync/feeds',
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', secret
    ),
    timeout_milliseconds := 150000
  );
end;
$$;

revoke all on function private.trigger_feed_poll() from public, anon, authenticated;

select cron.schedule('apptrack-feed-poll', '3-59/10 * * * *', 'select private.trigger_feed_poll()');
