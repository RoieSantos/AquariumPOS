-- Reel performance stats - how each posted Reel does, per Page, kept day by day.
--
-- The nightly GitHub Action .github/workflows/reel-stats.yml calls the facebook-page-post Edge
-- Function { action: 'reel_stats' }. For every Reel posted in the last 30 days, per Page, it reads
-- GET /{video-id}/video_insights (plays, reach, watch time, retention, follows) and the video's
-- reactions / comments / shares, and upserts one ReelStats row per Reel per Page per day (Manila date) -
-- a re-run on the same day overwrites that day's row, older days are kept as history. The Action then
-- writes marketing/reels/stats.md (read by the daily reel run). reel-queue.html shows the latest numbers.
--
--   ReelStats              - one row per (Reel, Page, day). Columns are null when Facebook doesn't
--                            return that metric for Reels. "Raw" keeps every metric value Facebook
--                            returned, "MetricErrors" the ones it refused (so a missing number can be
--                            explained). "Retention" = Facebook's retention graph as returned
--                            ({"0": 1.0, "1": 0.83, ...}); "Watching3s" / "Watching10s" / "WatchingEnd"
--                            are the share still watching (0-1) worked out from it.
--   admin_reel_stats_list  - reel-queue.html: the latest row per Reel per Page (super users).
--
-- Run AFTER supabase_reel_queue.sql. Safe to re-run.

create table if not exists public."ReelStats" (
    "QueueId" bigint not null references public."ReelQueue"("QueueId") on delete cascade,
    "Page" varchar(20) not null check ("Page" in ('gma', 'rspetstop')),
    "StatDate" date not null,                      -- Manila date the numbers were read
    "VideoId" varchar(100) not null,
    "FetchedAtUtc" timestamptz not null default now(),
    "VideoSeconds" numeric,                        -- the video's length
    "Plays" bigint,
    "Reach" bigint,
    "AvgWatchSeconds" numeric,
    "TotalWatchSeconds" numeric,
    "Retention" jsonb,
    "Watching3s" numeric,
    "Watching10s" numeric,
    "WatchingEnd" numeric,
    "Reactions" bigint,
    "Comments" bigint,
    "Shares" bigint,
    "Follows" bigint,
    "Raw" jsonb,
    "MetricErrors" jsonb,
    primary key ("QueueId", "Page", "StatDate")
);

create index if not exists "ReelStats_Latest_idx" on public."ReelStats" ("QueueId", "Page", "FetchedAtUtc" desc);

alter table public."ReelStats" enable row level security;
-- No policies: only the service role (Edge Function) writes it; the portal reads via the function below.

-- ---------------------------------------------------------------------------
-- reel-queue.html - the latest numbers per Reel per Page, plus plays the day before (for a trend).
-- ---------------------------------------------------------------------------
create or replace function public.admin_reel_stats_list(p_admin_username text, p_admin_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'queue_id', s."QueueId",
      'page', s."Page",
      'video_id', s."VideoId",
      'stat_date', s."StatDate",
      'fetched_at', s."FetchedAtUtc",
      'video_seconds', s."VideoSeconds",
      'plays', s."Plays",
      'plays_prev_day', (select p."Plays" from public."ReelStats" p
                          where p."QueueId" = s."QueueId" and p."Page" = s."Page" and p."StatDate" < s."StatDate"
                          order by p."StatDate" desc limit 1),
      'reach', s."Reach",
      'avg_watch_seconds', s."AvgWatchSeconds",
      'total_watch_seconds', s."TotalWatchSeconds",
      'watching_3s', s."Watching3s",
      'watching_10s', s."Watching10s",
      'watching_end', s."WatchingEnd",
      'reactions', s."Reactions",
      'comments', s."Comments",
      'shares', s."Shares",
      'follows', s."Follows",
      'metric_errors', s."MetricErrors"
    ))
    from (
      select distinct on ("QueueId", "Page") *
      from public."ReelStats"
      order by "QueueId", "Page", "StatDate" desc
    ) s
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.admin_reel_stats_list(text, text) from public;
grant execute on function public.admin_reel_stats_list(text, text) to anon, authenticated;

-- Result: confirms the table and function exist.
select 'ReelStats' as object, count(*)::text as detail from public."ReelStats"
union all
select 'function', p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'admin_reel_stats_list';
