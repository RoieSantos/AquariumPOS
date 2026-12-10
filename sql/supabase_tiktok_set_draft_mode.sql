-- One-off (2026-12-10): TikTok auto-posting back to Draft mode (inbox), since an unaudited app can't
-- Direct Post to a public account; re-queue the PNG banner test (#2) so it is sent again as a draft.
-- Same as choosing "Send to the TikTok app's inbox as a draft" + Save, then Retry on #2, on Connect TikTok.

update public."TikTokSettings"
   set "PostMode" = 'draft', "PrivacyLevel" = 'SELF_ONLY', "UpdatedBy" = 'admin (sql)', "UpdatedAtUtc" = now()
 where "SettingsKey" = 'main';

update public."TikTokPostQueue"
   set "Status" = 'queued', "Error" = null, "Attempts" = 0, "DueAtUtc" = now(), "ClaimedAtUtc" = null, "UpdatedAtUtc" = now()
 where "PostId" = 2 and "Status" = 'failed';

select "PostMode" as mode, "PrivacyLevel" as privacy,
       (select "Status" from public."TikTokPostQueue" where "PostId" = 2) as test_2
from public."TikTokSettings" where "SettingsKey" = 'main';
