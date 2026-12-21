-- One-off (2026-12-12): send Reel #5 ("Which fish won't die?") to the TikTok inbox again.
-- TikTok queue #9 reached the inbox at 8 PM but was buried among ~20 unposted Shipped/Delivered
-- drafts. Re-queued due now; the dispatch cron sends it within ~5 minutes. Safe to re-run.

update public."TikTokPostQueue"
   set "Status" = 'queued', "DueAtUtc" = now(), "Error" = null, "Attempts" = 0,
       "PublishId" = null, "ClaimedAtUtc" = null, "DoneAtUtc" = null, "UpdatedAtUtc" = now()
 where "PostId" = 9
returning "PostId", "Status", "Label";
