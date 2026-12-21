-- One-off (2026-12-21): switch TikTok auto-posting from Draft mode to TikTok Business (public, automatic).
-- Run AFTER supabase_tiktok_business.sql, once TikTok Business is connected and the media folder verified
-- (both done 2026-12-21 on the Connect TikTok page). Same as choosing "Post automatically (TikTok Business)"
-- and "Everyone (public)" there and clicking Save. DailyLimit 20 (TikTok allows 15 videos + 15 photos a day).
-- To go back to drafts: set "PostMode" = 'draft'. Safe to re-run.

update public."TikTokSettings"
   set "PostMode" = 'business', "PrivacyLevel" = 'PUBLIC_TO_EVERYONE', "DailyLimit" = 20,
       "UpdatedBy" = 'admin (sql)', "UpdatedAtUtc" = now()
 where "SettingsKey" = 'main'
returning "Enabled", "PostMode", "PrivacyLevel", "DailyLimit", "PostReels", "PostShip", "PostDelivery", "PostNewArrivals", "PostQuickPost";
