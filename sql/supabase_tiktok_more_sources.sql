-- TikTok auto-posting: New Arrivals and Quick Post too (after supabase_tiktok_post_queue.sql).
--
--   new_arrival - each New Arrivals announcement (new-arrivals-post, after its Facebook post), as a TikTok
--                 photo post: the New Arrivals banner + the same caption. Key 'new_arrival:<NewArrivalPosts.Id>'.
--                 The banner is a web address, so the queue row uses MediaBucket = 'url' and MediaPath = the
--                 full URL; tiktok-post downloads it and copies it into tiktok-media like any other photo.
--   quick_post  - each Quick Post (quick-post.html only, not Facebook Post Test), as a TikTok photo post at
--                 the same time as the Facebook post (or its scheduled time). Key 'quick:<Facebook post id>'.
--
-- Adds the two sources, their switches (TikTokSettings."PostNewArrivals" / "PostQuickPost", on by default -
-- the master switch still decides), and re-creates service_tiktok_queue_add + the settings RPCs.
-- Run AFTER supabase_tiktok_post_queue.sql. Safe to re-run.

alter table public."TikTokSettings" add column if not exists "PostNewArrivals" boolean not null default true;
alter table public."TikTokSettings" add column if not exists "PostQuickPost" boolean not null default true;

alter table public."TikTokPostQueue" drop constraint if exists "TikTokPostQueue_Source_check";
alter table public."TikTokPostQueue" add constraint "TikTokPostQueue_Source_check"
    check ("Source" in ('reel', 'ship', 'delivery', 'new_arrival', 'quick_post', 'test'));

create or replace function public.service_tiktok_queue_add(
    p_source text, p_source_key text, p_media_type text, p_media_bucket text, p_media_path text,
    p_caption text, p_label text, p_due_at timestamptz, p_force boolean default false)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  s public."TikTokSettings";
  v_id bigint;
begin
  select * into s from public."TikTokSettings" where "SettingsKey" = 'main';
  if not p_force then
    if s is null or not s."Enabled" then return null; end if;
    if (p_source = 'reel' and not s."PostReels") or (p_source = 'ship' and not s."PostShip")
       or (p_source = 'delivery' and not s."PostDelivery") or (p_source = 'new_arrival' and not s."PostNewArrivals")
       or (p_source = 'quick_post' and not s."PostQuickPost") then
      return null;
    end if;
  end if;
  insert into public."TikTokPostQueue" ("Source", "SourceKey", "MediaType", "MediaBucket", "MediaPath", "Caption", "Label", "DueAtUtc")
  values (p_source, p_source_key, p_media_type, p_media_bucket, p_media_path, coalesce(p_caption, ''),
          left(p_label, 300), coalesce(p_due_at, now()))
  on conflict ("SourceKey") do nothing
  returning "PostId" into v_id;
  return v_id;
end;
$$;
revoke all on function public.service_tiktok_queue_add(text, text, text, text, text, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.service_tiktok_queue_add(text, text, text, text, text, text, text, timestamptz, boolean) to service_role;

create or replace function public.admin_tiktok_settings_get(p_admin_username text, p_admin_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s public."TikTokSettings";
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  select * into s from public."TikTokSettings" where "SettingsKey" = 'main';
  return jsonb_build_object(
    'enabled', s."Enabled", 'post_mode', s."PostMode", 'privacy_level', s."PrivacyLevel",
    'post_reels', s."PostReels", 'post_ship', s."PostShip", 'post_delivery', s."PostDelivery",
    'post_new_arrivals', s."PostNewArrivals", 'post_quick_post', s."PostQuickPost",
    'daily_limit', s."DailyLimit", 'updated_by', s."UpdatedBy", 'updated_at', s."UpdatedAtUtc");
end;
$$;
revoke all on function public.admin_tiktok_settings_get(text, text) from public;
grant execute on function public.admin_tiktok_settings_get(text, text) to anon, authenticated;

-- Two new optional switches (default null = leave as is), so the older page (?v=2) still saves fine.
drop function if exists public.admin_tiktok_settings_save(text, text, boolean, text, text, boolean, boolean, boolean, integer);
create or replace function public.admin_tiktok_settings_save(
    p_admin_username text, p_admin_password text, p_enabled boolean, p_post_mode text, p_privacy_level text,
    p_post_reels boolean, p_post_ship boolean, p_post_delivery boolean, p_daily_limit integer,
    p_post_new_arrivals boolean default null, p_post_quick_post boolean default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  update public."TikTokSettings" set
      "Enabled" = p_enabled, "PostMode" = p_post_mode, "PrivacyLevel" = p_privacy_level,
      "PostReels" = p_post_reels, "PostShip" = p_post_ship, "PostDelivery" = p_post_delivery,
      "PostNewArrivals" = coalesce(p_post_new_arrivals, "PostNewArrivals"),
      "PostQuickPost" = coalesce(p_post_quick_post, "PostQuickPost"),
      "DailyLimit" = p_daily_limit, "UpdatedBy" = p_admin_username, "UpdatedAtUtc" = now()
   where "SettingsKey" = 'main';
end;
$$;
revoke all on function public.admin_tiktok_settings_save(text, text, boolean, text, text, boolean, boolean, boolean, integer, boolean, boolean) from public;
grant execute on function public.admin_tiktok_settings_save(text, text, boolean, text, text, boolean, boolean, boolean, integer, boolean, boolean) to anon, authenticated;

-- Check
select 'setting' as kind, concat_ws(' ', 'new_arrivals=' || "PostNewArrivals", 'quick_post=' || "PostQuickPost") as value
from public."TikTokSettings"
union all
select 'constraint', pg_get_constraintdef(oid) from pg_constraint where conname = 'TikTokPostQueue_Source_check';
