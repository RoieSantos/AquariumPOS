-- One-off (2026-12-21): make tiktok-comments re-read every TikTok video's comments on its next run, so it
-- puts the right time on the replies saved during the first sync (TikTok sends bundled replies' dates as
-- text, which the first version didn't read). Changes no comments itself. Safe to re-run.
update public."TikTokVideos" set "SeenCommentCount" = -1;
select count(*) as videos_to_reread from public."TikTokVideos" where "SeenCommentCount" = -1;
