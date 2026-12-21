-- One-off (2026-12-21): re-queue the two Shipped photo posts that failed with TikTok 40002
-- before the tiktok-post photo fix (AO-00400 = PostId 60, AO-00410 = PostId 61).
-- Safe to re-run: only touches these rows while they are still 'failed'.
update public."TikTokPostQueue"
   set "Status" = 'queued', "DueAtUtc" = now(), "Error" = null, "Attempts" = 0, "UpdatedAtUtc" = now()
 where "PostId" in (60, 61) and "Status" = 'failed'
returning "PostId", "Label", "Status";
