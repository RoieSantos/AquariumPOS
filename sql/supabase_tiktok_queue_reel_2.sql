-- One-off (2026-12-10): send Reel #2 (Beginner Part 1, already on Facebook) to TikTok now.
-- It went out on Facebook before the TikTok hook existed, so it was never queued.
-- Due now: the dispatch cron sends it to the TikTok inbox as a draft within ~5 minutes.
-- Key 'reel:2' = same as the automatic hook, so it can't be queued twice. Safe to re-run.

select public.service_tiktok_queue_add(
  'reel', 'reel:' || r."QueueId", 'video', 'video-ad-media', r."VideoPath", r."Caption",
  'Reel ' || split_part(r."VideoPath", '/', 3), now(), true) as post_id,
  r."VideoPath" as video
from public."ReelQueue" r
where r."QueueId" = 2;
