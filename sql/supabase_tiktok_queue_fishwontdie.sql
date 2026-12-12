-- ONE-OFF: send the Dec 12 stickman Reel "Which fish won't die" (2026-12-12-fishwontdie) to TikTok.
-- It was handed to Facebook on Dec 10 before TikTok posting was switched on, so it never got a TikTok queue row.
-- This adds that row (due now) under the normal Reel key 'reel:<QueueId>', so it can never be queued twice.
-- The 5-minute pg_cron job 'dispatch-tiktok-posts' then posts it, using the current TikTok settings
-- (Draft -> TikTok app inbox, tap Post there; Direct -> posted as the set privacy, "Only me" until TikTok's audit).
-- It only goes out if TikTok posting is switched ON (portal: Marketing > TikTok > Connect TikTok). This file
-- does not change that switch. Safe to re-run: a second run finds the existing row and adds nothing.
-- Run AFTER: sql/supabase_tiktok_post_queue.sql and sql/supabase_tiktok_more_sources.sql (both already on live).

with reel as (
  select "QueueId", "FolderName", "Caption", "VideoPath"
  from public."ReelQueue"
  where "FolderName" ilike '%fishwontdie%' and "Status" in ('published', 'scheduled')
  order by "QueueId" desc
  limit 1
), added as (
  select public.service_tiktok_queue_add(
           'reel', 'reel:' || "QueueId", 'video', 'video-ad-media', "VideoPath", "Caption",
           'Reel ' || "FolderName", now(), true) as post_id
  from reel
)
select r."FolderName" as reel,
       a.post_id as new_tiktok_post_id,               -- null = it was already queued before (see status below)
       -- On the run that adds the row these show empty (same-statement snapshot); re-run to see live status.
       t."PostId", t."Status" as tiktok_status, t."Error",
       to_char(t."DueAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as due_manila,
       s."Enabled" as tiktok_switch_on, s."PostMode", s."PrivacyLevel"
from reel r
cross join added a
left join public."TikTokPostQueue" t on t."SourceKey" = 'reel:' || r."QueueId"
cross join public."TikTokSettings" s;
