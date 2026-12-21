-- TikTok API for Business (Accounts API): fully automatic public posting to @rspetstop.
-- Run AFTER supabase_tiktok_auth.sql, supabase_tiktok_post_queue.sql and supabase_tiktok_more_sources.sql.
--
-- The Business app "RS Pet Stop Portal" (App ID 7717602642045714440) was approved 2026-12-21 with the
-- TikTok accounts scope. It has its own login, kept apart from the creator (Content Posting API) login:
--
--   TikTokAccount row AccountKey = 'business' - the Business login's tokens (access ~24 h, refresh ~1 year),
--       saved by tiktok-auth after the account holder approves (redirect https://rspetstop.com/tiktok-business/).
--       The creator login stays in AccountKey = 'main' (Draft mode keeps working until we switch over).
--   TikTokSettings.PostMode = 'business' - tiktok-post publishes through /business/video|photo/publish/
--       (public, labelled "Promotional content", Reel covers from cover.jpg).
--   TikTokSettings.BizMediaVerifiedAtUtc - when the tiktok-media URL prefix was verified for the Business app.
--
--   service_tiktok_biz_*      - service role only (tiktok-auth / tiktok-post Edge Functions).
--   admin_tiktok_biz_status   - tiktok-connect.html (super users), never returns tokens.
--
-- Safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
alter table public."TikTokAccount" drop constraint if exists "TikTokAccount_AccountKey_check";
alter table public."TikTokAccount" add constraint "TikTokAccount_AccountKey_check"
  check ("AccountKey" in ('main', 'business'));

alter table public."TikTokSettings" drop constraint if exists "TikTokSettings_PostMode_check";
alter table public."TikTokSettings" add constraint "TikTokSettings_PostMode_check"
  check ("PostMode" in ('direct', 'draft', 'business'));

alter table public."TikTokSettings" add column if not exists "BizMediaVerifiedAtUtc" timestamptz;

-- ---------------------------------------------------------------------------
-- 2. Service functions (Edge Functions only)
-- ---------------------------------------------------------------------------
create or replace function public.service_tiktok_biz_save(
    p_open_id text, p_display_name text, p_avatar_url text, p_scopes text,
    p_access_token text, p_access_expires_at timestamptz,
    p_refresh_token text, p_refresh_expires_at timestamptz,
    p_connected_by text, p_is_refresh boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public."TikTokAccount" as a (
      "AccountKey", "OpenId", "DisplayName", "AvatarUrl", "Scopes",
      "AccessToken", "AccessExpiresAtUtc", "RefreshToken", "RefreshExpiresAtUtc",
      "ConnectedBy", "ConnectedAtUtc", "RefreshedAtUtc", "LastError")
  values ('business', p_open_id, nullif(p_display_name, ''), nullif(p_avatar_url, ''), nullif(p_scopes, ''),
      p_access_token, p_access_expires_at, p_refresh_token, p_refresh_expires_at,
      nullif(p_connected_by, ''), now(), case when p_is_refresh then now() end, null)
  on conflict ("AccountKey") do update set
      "OpenId" = excluded."OpenId",
      "DisplayName" = coalesce(excluded."DisplayName", a."DisplayName"),
      "AvatarUrl" = coalesce(excluded."AvatarUrl", a."AvatarUrl"),
      "Scopes" = coalesce(excluded."Scopes", a."Scopes"),
      "AccessToken" = excluded."AccessToken",
      "AccessExpiresAtUtc" = excluded."AccessExpiresAtUtc",
      "RefreshToken" = excluded."RefreshToken",
      "RefreshExpiresAtUtc" = excluded."RefreshExpiresAtUtc",
      "ConnectedBy" = case when p_is_refresh then a."ConnectedBy" else excluded."ConnectedBy" end,
      "ConnectedAtUtc" = case when p_is_refresh then a."ConnectedAtUtc" else now() end,
      "RefreshedAtUtc" = case when p_is_refresh then now() else null end,
      "LastError" = null;
end;
$$;
revoke all on function public.service_tiktok_biz_save(text, text, text, text, text, timestamptz, text, timestamptz, text, boolean) from public, anon, authenticated;
grant execute on function public.service_tiktok_biz_save(text, text, text, text, text, timestamptz, text, timestamptz, text, boolean) to service_role;

create or replace function public.service_tiktok_biz_get()
returns table (open_id text, scopes text, access_token text, access_expires_at timestamptz,
               refresh_token text, refresh_expires_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select "OpenId"::text, "Scopes", "AccessToken", "AccessExpiresAtUtc", "RefreshToken", "RefreshExpiresAtUtc"
  from public."TikTokAccount" where "AccountKey" = 'business';
$$;
revoke all on function public.service_tiktok_biz_get() from public, anon, authenticated;
grant execute on function public.service_tiktok_biz_get() to service_role;

create or replace function public.service_tiktok_biz_error(p_error text)
returns void
language sql
security definer
set search_path = public
as $$
  update public."TikTokAccount" set "LastError" = p_error where "AccountKey" = 'business';
$$;
revoke all on function public.service_tiktok_biz_error(text) from public, anon, authenticated;
grant execute on function public.service_tiktok_biz_error(text) to service_role;

create or replace function public.service_tiktok_biz_delete()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public."TikTokAccount" where "AccountKey" = 'business';
$$;
revoke all on function public.service_tiktok_biz_delete() from public, anon, authenticated;
grant execute on function public.service_tiktok_biz_delete() to service_role;

-- Stamps (or clears, p_verified = false) the Business media-folder verification.
create or replace function public.service_tiktok_biz_media_verified(p_verified boolean)
returns void
language sql
security definer
set search_path = public
as $$
  update public."TikTokSettings"
     set "BizMediaVerifiedAtUtc" = case when p_verified then now() end
   where "SettingsKey" = 'main';
$$;
revoke all on function public.service_tiktok_biz_media_verified(boolean) from public, anon, authenticated;
grant execute on function public.service_tiktok_biz_media_verified(boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Portal status (super users) - never returns the tokens. connected = false when not connected yet.
-- ---------------------------------------------------------------------------
create or replace function public.admin_tiktok_biz_status(p_admin_username text, p_admin_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public."TikTokAccount";
  v_verified timestamptz;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  select * into a from public."TikTokAccount" where "AccountKey" = 'business';
  select "BizMediaVerifiedAtUtc" into v_verified from public."TikTokSettings" where "SettingsKey" = 'main';
  return jsonb_build_object(
    'connected', a."AccountKey" is not null,
    'display_name', a."DisplayName", 'avatar_url', a."AvatarUrl", 'scopes', a."Scopes",
    'access_expires_at', a."AccessExpiresAtUtc", 'refresh_expires_at', a."RefreshExpiresAtUtc",
    'connected_by', a."ConnectedBy", 'connected_at', a."ConnectedAtUtc",
    'refreshed_at', a."RefreshedAtUtc", 'last_error', a."LastError",
    'media_verified_at', v_verified);
end;
$$;
revoke all on function public.admin_tiktok_biz_status(text, text) from public;
grant execute on function public.admin_tiktok_biz_status(text, text) to anon, authenticated;

-- Check
select p.proname::text as function_name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like any (array['service_tiktok_biz_%', 'admin_tiktok_biz_status'])
order by 1;
