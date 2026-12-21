-- One-off (2026-12-10): put Reel #3 (Beginner Part 2, Facebook 8 PM Dec 10) into the TikTok queue.
-- It was scheduled on Facebook before the TikTok hook was deployed, so it was never queued.
-- Due at the same time as Facebook, so the TikTok draft arrives at 8 PM. Key 'reel:3' = same as the
-- automatic hook, so it can't be queued twice. Reel #4 (Part 3) is NOT queued: it already went to
-- TikTok as test #1 and was posted. Safe to re-run.

select public.service_tiktok_queue_add(
  'reel', 'reel:' || r."QueueId", 'video', 'video-ad-media', r."VideoPath", r."Caption",
  'Reel ' || split_part(r."VideoPath", '/', 3), r."ScheduledAtUtc", true) as post_id,
  to_char(r."ScheduledAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as due_manila
from public."ReelQueue" r
where r."QueueId" = 3;
