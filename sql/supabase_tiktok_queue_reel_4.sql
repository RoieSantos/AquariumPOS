-- One-off (2026-12-10): put Reel #4 (Beginner Part 3, Facebook 8 PM Dec 11) into the TikTok queue.
-- It was skipped earlier because the first TikTok test had posted it, but that test post was
-- removed from @rspetstop. Due at the Facebook time, so the TikTok draft arrives at 8 PM Dec 11.
-- Key 'reel:4' = same as the automatic hook, so it can't be queued twice. Safe to re-run.

select public.service_tiktok_queue_add(
  'reel', 'reel:' || r."QueueId", 'video', 'video-ad-media', r."VideoPath", r."Caption",
  'Reel ' || split_part(r."VideoPath", '/', 3), r."ScheduledAtUtc", true) as post_id,
  to_char(r."ScheduledAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as due_manila
from public."ReelQueue" r
where r."QueueId" = 4;
