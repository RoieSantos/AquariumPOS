-- TikTok comments in GMA Conversations, answered by Alice (2026-12-21).
--
-- The tiktok-comments Edge Function (every 5 min via pg_cron 'sync-tiktok-comments') reads the comments on
-- our TikTok videos through the TikTok API for Business (/business/video/list/, /business/comment/list/)
-- and saves each one in the SAME table as Facebook comments - public."FacebookPostComments" - with
-- "PageId" = 'tiktok' and ids prefixed 'tt:', so GMA Conversations' Comments tab lists them with a TikTok
-- badge. New comments get a short PUBLIC reply from Alice (TikTok has no private reply via the API).
-- Our own replies (Alice's, staff's from the portal, or typed in the TikTok app) are saved as 'PageReply'.
--
-- Adds:
--   * FacebookPostComments."FromId" widened to varchar(100) (TikTok commenter ids are longer).
--   * TikTokVideos - our TikTok videos and how many comments we last saw on each (so only videos with new
--     comments are re-read).
--   * TikTokSettings."CommentAutoReply" (Alice on/off for TikTok comments, Connect TikTok page),
--     "CommentsSinceUtc" (only comments made after this get an auto-reply; older ones are just listed),
--     "CommentsSyncedAtUtc", "CommentsSyncError".
--   * service_tiktok_comments_synced (Edge Function), admin_tiktok_comment_auto_reply_set (portal),
--     admin_tiktok_biz_status re-created with the comment fields.
--   * cron_sync_tiktok_comments + pg_cron job 'sync-tiktok-comments' (every 5 min, only while TikTok
--     Business is connected).
--
-- Run AFTER supabase_tiktok_business.sql and supabase_gma_comments_post_picture.sql. Safe to re-run
-- (re-running does NOT move CommentsSinceUtc).

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
alter table public."FacebookPostComments" alter column "FromId" type varchar(100);

create table if not exists public."TikTokVideos" (
    "VideoId" varchar(100) primary key,
    "Caption" text,
    "ShareUrl" text,
    "ThumbnailUrl" text,
    "CommentCount" integer not null default 0,
    "SeenCommentCount" integer not null default -1,   -- comment count when we last read its comments
    "PostedAtUtc" timestamptz,
    "UpdatedAtUtc" timestamptz not null default now()
);
alter table public."TikTokVideos" enable row level security;
revoke all on public."TikTokVideos" from public, anon, authenticated;

alter table public."TikTokSettings" add column if not exists "CommentAutoReply" boolean not null default true;
alter table public."TikTokSettings" add column if not exists "CommentsSinceUtc" timestamptz;
alter table public."TikTokSettings" add column if not exists "CommentsSyncedAtUtc" timestamptz;
alter table public."TikTokSettings" add column if not exists "CommentsSyncError" text;
-- First run only: comments from before today are listed but not auto-answered.
update public."TikTokSettings" set "CommentsSinceUtc" = now() where "CommentsSinceUtc" is null;

-- ---------------------------------------------------------------------------
-- 2. Functions
-- ---------------------------------------------------------------------------
create or replace function public.service_tiktok_comments_synced(p_error text)
returns void
language sql
security definer
set search_path = public
as $$
  update public."TikTokSettings"
     set "CommentsSyncedAtUtc" = now(), "CommentsSyncError" = nullif(p_error, '')
   where "SettingsKey" = 'main';
$$;
revoke all on function public.service_tiktok_comments_synced(text) from public, anon, authenticated;

create or replace function public.admin_tiktok_comment_auto_reply_set(p_admin_username text, p_admin_password text, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  update public."TikTokSettings"
     set "CommentAutoReply" = coalesce(p_on, true),
         -- Switching Alice back on never answers the backlog collected while she was off.
         "CommentsSinceUtc" = case when coalesce(p_on, true) and not "CommentAutoReply" then now() else "CommentsSinceUtc" end,
         "UpdatedBy" = p_admin_username, "UpdatedAtUtc" = now()
   where "SettingsKey" = 'main';
end;
$$;
revoke all on function public.admin_tiktok_comment_auto_reply_set(text, text, boolean) from public;
grant execute on function public.admin_tiktok_comment_auto_reply_set(text, text, boolean) to anon, authenticated;

create or replace function public.admin_tiktok_biz_status(p_admin_username text, p_admin_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public."TikTokAccount";
  s public."TikTokSettings";
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  select * into a from public."TikTokAccount" where "AccountKey" = 'business';
  select * into s from public."TikTokSettings" where "SettingsKey" = 'main';
  return jsonb_build_object(
    'connected', a."AccountKey" is not null,
    'display_name', a."DisplayName", 'avatar_url', a."AvatarUrl", 'scopes', a."Scopes",
    'access_expires_at', a."AccessExpiresAtUtc", 'refresh_expires_at', a."RefreshExpiresAtUtc",
    'connected_by', a."ConnectedBy", 'connected_at', a."ConnectedAtUtc",
    'refreshed_at', a."RefreshedAtUtc", 'last_error', a."LastError",
    'media_verified_at', s."BizMediaVerifiedAtUtc",
    'comment_auto_reply', coalesce(s."CommentAutoReply", true),
    'comments_synced_at', s."CommentsSyncedAtUtc",
    'comments_sync_error', s."CommentsSyncError");
end;
$$;
revoke all on function public.admin_tiktok_biz_status(text, text) from public;
grant execute on function public.admin_tiktok_biz_status(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Every 5 minutes
-- ---------------------------------------------------------------------------
create or replace function public.cron_sync_tiktok_comments()
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  -- Public/"publishable" anon key - same value as docs/js/config.js and the other cron wrappers.
  v_anon_key text := 'sb_publishable_QWDFggQ9ce9zm65xFEzmHA_rGaOUFQz';
  v_url text := 'https://hymcmesqgpliyyeghpgq.supabase.co/functions/v1/tiktok-comments';
begin
  if not exists (select 1 from public."TikTokAccount" where "AccountKey" = 'business') then return; end if;
  begin
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    perform extensions.http((
      'POST',
      v_url,
      array[
        extensions.http_header('Authorization', 'Bearer ' || v_anon_key),
        extensions.http_header('apikey', v_anon_key)
      ],
      'application/json',
      '{"action":"sync"}'
    )::extensions.http_request);
  exception when others then
    null; -- the function keeps running after the 5 s timeout; the next tick retries anything missed
  end;
end;
$$;
revoke all on function public.cron_sync_tiktok_comments() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('sync-tiktok-comments') where exists (select 1 from cron.job where jobname = 'sync-tiktok-comments');
end;
$$;
select cron.schedule('sync-tiktok-comments', '*/5 * * * *', $$select public.cron_sync_tiktok_comments();$$);

-- ---------------------------------------------------------------------------
-- Check
-- ---------------------------------------------------------------------------
select 'function' as section, p.proname::text as name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('service_tiktok_comments_synced', 'admin_tiktok_comment_auto_reply_set', 'admin_tiktok_biz_status', 'cron_sync_tiktok_comments')
union all
select 'cron', jobname::text from cron.job where jobname = 'sync-tiktok-comments'
union all
select 'table', 'TikTokVideos' where to_regclass('public."TikTokVideos"') is not null
union all
select 'since', "CommentsSinceUtc"::text from public."TikTokSettings" where "SettingsKey" = 'main'
order by 1, 2;
