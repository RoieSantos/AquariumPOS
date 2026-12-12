-- READ-ONLY check: why didn't a Reel reach TikTok?
-- Shows the TikTok switches, the last 8 Reels handed to Facebook (and whether each one got a TikTok queue row),
-- and the last 10 TikTok queue rows with their status/error. Safe to run any time; changes nothing.
-- A Reel is queued for TikTok only at the moment Facebook takes it (facebook-page-post), and only if
-- TikTokSettings.Enabled and PostReels were ON at that moment. Turning the switch on later does not backfill.

select 'settings' as section, null::bigint as id, 'main' as name,
       concat('Enabled=', "Enabled", ' PostReels=', "PostReels", ' Mode=', "PostMode", ' Privacy=', "PrivacyLevel",
              ' DailyLimit=', "DailyLimit") as detail,
       to_char("UpdatedAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as manila_time
from public."TikTokSettings"
union all
select * from (
  select 'reel' as section, r."QueueId", r."FolderName",
         concat('FB status=', r."Status", ' | TikTok row: ',
                coalesce(t."Status" || coalesce(' (' || left(t."Error", 200) || ')', ''), 'NONE - never queued')),
         to_char(r."CreatedAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') || ' handed to FB, slot '
           || coalesce(to_char(r."ScheduledAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI'), 'now')
  from public."ReelQueue" r
  left join public."TikTokPostQueue" t on t."SourceKey" = 'reel:' || r."QueueId"
  order by r."QueueId" desc limit 8
) reels
union all
select * from (
  select 'tiktok_queue', "PostId", coalesce("Label", "SourceKey"),
         concat('status=', "Status", ' mode=', coalesce("PostMode", '-'), ' attempts=', "Attempts",
                coalesce(' error=' || left("Error", 200), '')),
         'due ' || to_char("DueAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI')
  from public."TikTokPostQueue"
  order by "PostId" desc limit 10
) q;
