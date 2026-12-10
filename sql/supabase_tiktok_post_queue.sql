-- TikTok auto-posting queue (step 2 - after supabase_tiktok_auth.sql).
--
-- What goes to TikTok (the one RS Pet Stop TikTok account, both branches):
--   reel     - every Reel from the outbox (stickman, Video Ad Builder...), once per Reel, as a TikTok video,
--              at the Reel's scheduled time (or right away). Queued by facebook-page-post 'post_reel'
--              once Facebook accepted it (so the MP4 is surely uploaded).
--   ship     - Dispatcher "Release / Ship" photo (GMA + Amaya), as a TikTok photo post, with the same
--              caption as Facebook. Queued by facebook-page-post 'post_ship' after the Facebook post.
--   delivery - Delivery "Mark Done" photo, ONCE per stop (Facebook posts it to both Pages), with the GMA
--              caption. Queued by facebook-page-post 'post_stop'.
--
-- The facebook-page-post function only ADDS a row here (service_tiktok_queue_add, never throws there);
-- the tiktok-post Edge Function does the TikTok work: pg_cron calls it every 5 minutes
-- (cron_dispatch_tiktok_posts, only when something is due). It copies the photo/video into the public
-- tiktok-media bucket (TikTok pulls media from a verified URL prefix), starts the post, then checks it
-- until TikTok says it is done, and removes the copy.
--
--   TikTokSettings  - one row: Enabled (master switch, starts OFF), PostMode 'direct' | 'draft'
--                     (draft = lands in the TikTok app's inbox to finish by hand), PrivacyLevel
--                     (SELF_ONLY until TikTok's content audit passes, then PUBLIC_TO_EVERYONE),
--                     per-source switches, DailyLimit (TikTok caps posts per day per account).
--   TikTokPostQueue - one row per thing to post; "SourceKey" (e.g. 'reel:42', 'ship:ORD-1',
--                     'delivery:<stop uuid>') is unique, so nothing is ever queued twice.
--
-- Run AFTER supabase_tiktok_auth.sql. Safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public."TikTokSettings" (
    "SettingsKey" varchar(20) primary key default 'main' check ("SettingsKey" = 'main'),
    "Enabled" boolean not null default false,
    "PostMode" varchar(10) not null default 'direct' check ("PostMode" in ('direct', 'draft')),
    "PrivacyLevel" varchar(40) not null default 'SELF_ONLY'
        check ("PrivacyLevel" in ('SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE')),
    "PostReels" boolean not null default true,
    "PostShip" boolean not null default true,
    "PostDelivery" boolean not null default true,
    "DailyLimit" integer not null default 10 check ("DailyLimit" between 1 and 50),
    "UpdatedBy" varchar(100),
    "UpdatedAtUtc" timestamptz not null default now()
);
insert into public."TikTokSettings" ("SettingsKey") values ('main') on conflict do nothing;

create table if not exists public."TikTokPostQueue" (
    "PostId" bigint generated always as identity primary key,
    "SourceKey" varchar(200) not null unique,
    "Source" varchar(20) not null check ("Source" in ('reel', 'ship', 'delivery', 'test')),
    "MediaType" varchar(10) not null check ("MediaType" in ('video', 'photo')),
    "MediaBucket" varchar(100) not null,
    "MediaPath" varchar(500) not null,
    "Caption" text not null default '',
    "Label" varchar(300),                          -- what it is, for the portal list
    "DueAtUtc" timestamptz not null default now(),
    "Status" varchar(20) not null default 'queued'
        check ("Status" in ('queued', 'posting', 'processing', 'published', 'inbox', 'failed', 'skipped')),
    "Attempts" integer not null default 0,
    "ClaimedAtUtc" timestamptz,
    "PublishId" varchar(200),
    "TikTokPostId" varchar(200),
    "PostMode" varchar(10),
    "PrivacyLevel" varchar(40),
    "CopyPath" varchar(500),                        -- the copy in tiktok-media while TikTok fetches it
    "Error" text,
    "CreatedAtUtc" timestamptz not null default now(),
    "UpdatedAtUtc" timestamptz not null default now(),
    "DoneAtUtc" timestamptz
);
create index if not exists "TikTokPostQueue_Status_Due_idx" on public."TikTokPostQueue" ("Status", "DueAtUtc");

alter table public."TikTokSettings" enable row level security;
alter table public."TikTokPostQueue" enable row level security;
revoke all on public."TikTokSettings" from public, anon, authenticated;
revoke all on public."TikTokPostQueue" from public, anon, authenticated;

-- Public bucket TikTok pulls media from (copies only, removed once TikTok has them).
insert into storage.buckets (id, name, public, file_size_limit)
values ('tiktok-media', 'tiktok-media', true, 104857600)
on conflict (id) do update set public = true;

-- ---------------------------------------------------------------------------
-- 2. Queue (facebook-page-post / tiktok-post, service role)
-- ---------------------------------------------------------------------------

-- Adds one thing to post. Returns the PostId, or null when TikTok posting is off (master switch or that
-- source's switch) or the SourceKey is already queued.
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
       or (p_source = 'delivery' and not s."PostDelivery") then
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

-- Claims up to p_limit due rows to start posting (reels first, then oldest), within today's
-- DailyLimit (Manila day). Also frees rows stuck in 'posting' for 10+ minutes.
create or replace function public.service_tiktok_claim_due(p_limit integer)
returns setof public."TikTokPostQueue"
language plpgsql
security definer
set search_path = public
as $$
declare
  s public."TikTokSettings";
  v_today_start timestamptz := date_trunc('day', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
  v_used integer;
  v_room integer;
begin
  select * into s from public."TikTokSettings" where "SettingsKey" = 'main';
  if s is null or not s."Enabled" then return; end if;

  update public."TikTokPostQueue" set "Status" = 'queued', "ClaimedAtUtc" = null, "UpdatedAtUtc" = now()
   where "Status" = 'posting' and "ClaimedAtUtc" < now() - interval '10 minutes';

  select count(*) into v_used from public."TikTokPostQueue"
   where "PublishId" is not null and "ClaimedAtUtc" >= v_today_start;
  v_room := least(greatest(s."DailyLimit" - v_used, 0), greatest(p_limit, 0));
  if v_room = 0 then return; end if;

  return query
  update public."TikTokPostQueue" q
     set "Status" = 'posting', "ClaimedAtUtc" = now(), "Attempts" = q."Attempts" + 1, "UpdatedAtUtc" = now()
   where q."PostId" in (
     select "PostId" from public."TikTokPostQueue"
      where "Status" = 'queued' and "DueAtUtc" <= now()
      order by case "Source" when 'reel' then 0 when 'test' then 0 else 1 end, "DueAtUtc", "PostId"
      limit v_room
      for update skip locked)
  returning q.*;
end;
$$;
revoke all on function public.service_tiktok_claim_due(integer) from public, anon, authenticated;
grant execute on function public.service_tiktok_claim_due(integer) to service_role;

-- Records what happened. p_status: processing (TikTok accepted, PublishId set) / published / inbox /
-- failed / queued (retry later: p_retry_at). Fields left null keep their value.
create or replace function public.service_tiktok_post_update(
    p_post_id bigint, p_status text, p_publish_id text, p_tiktok_post_id text, p_post_mode text,
    p_privacy_level text, p_copy_path text, p_error text, p_retry_at timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public."TikTokPostQueue" set
      "Status" = p_status,
      "PublishId" = coalesce(p_publish_id, "PublishId"),
      "TikTokPostId" = coalesce(p_tiktok_post_id, "TikTokPostId"),
      "PostMode" = coalesce(p_post_mode, "PostMode"),
      "PrivacyLevel" = coalesce(p_privacy_level, "PrivacyLevel"),
      "CopyPath" = case when p_status in ('published', 'inbox', 'failed') then "CopyPath" else coalesce(p_copy_path, "CopyPath") end,
      "Error" = p_error,
      "DueAtUtc" = coalesce(p_retry_at, "DueAtUtc"),
      "ClaimedAtUtc" = case when p_status = 'queued' then null else "ClaimedAtUtc" end,
      "DoneAtUtc" = case when p_status in ('published', 'inbox', 'failed') then now() else "DoneAtUtc" end,
      "UpdatedAtUtc" = now()
   where "PostId" = p_post_id;
end;
$$;
revoke all on function public.service_tiktok_post_update(bigint, text, text, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.service_tiktok_post_update(bigint, text, text, text, text, text, text, text, timestamptz) to service_role;

create or replace function public.service_tiktok_clear_copy(p_post_id bigint)
returns void
language sql
security definer
set search_path = public
as $$
  update public."TikTokPostQueue" set "CopyPath" = null where "PostId" = p_post_id;
$$;
revoke all on function public.service_tiktok_clear_copy(bigint) from public, anon, authenticated;
grant execute on function public.service_tiktok_clear_copy(bigint) to service_role;

-- ---------------------------------------------------------------------------
-- 3. pg_cron: call tiktok-post every 5 minutes, only when something is due or still processing.
-- ---------------------------------------------------------------------------
create or replace function public.cron_dispatch_tiktok_posts()
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  -- Public/"publishable" anon key - same value as docs/js/config.js and the other cron wrappers.
  v_anon_key text := 'sb_publishable_QWDFggQ9ce9zm65xFEzmHA_rGaOUFQz';
  v_url text := 'https://hymcmesqgpliyyeghpgq.supabase.co/functions/v1/tiktok-post';
begin
  if not exists (select 1 from public."TikTokSettings" where "Enabled") then return; end if;
  if not exists (
    select 1 from public."TikTokPostQueue"
     where ("Status" = 'queued' and "DueAtUtc" <= now())
        or "Status" = 'processing'
        or ("Status" = 'posting' and "ClaimedAtUtc" < now() - interval '10 minutes')
  ) then
    return;
  end if;

  begin
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '25000');
    perform extensions.http((
      'POST',
      v_url,
      array[
        extensions.http_header('Authorization', 'Bearer ' || v_anon_key),
        extensions.http_header('apikey', v_anon_key)
      ],
      'application/json',
      '{"action":"dispatch"}'
    )::extensions.http_request);
  exception when others then
    null; -- best effort; the next tick retries
  end;
end;
$$;

do $$
begin
  perform cron.unschedule('dispatch-tiktok-posts') where exists (select 1 from cron.job where jobname = 'dispatch-tiktok-posts');
end;
$$;
select cron.schedule('dispatch-tiktok-posts', '*/5 * * * *', $$select public.cron_dispatch_tiktok_posts();$$);

-- ---------------------------------------------------------------------------
-- 4. Portal (tiktok-connect.html, super users)
-- ---------------------------------------------------------------------------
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
    'daily_limit', s."DailyLimit", 'updated_by', s."UpdatedBy", 'updated_at', s."UpdatedAtUtc");
end;
$$;
revoke all on function public.admin_tiktok_settings_get(text, text) from public;
grant execute on function public.admin_tiktok_settings_get(text, text) to anon, authenticated;

create or replace function public.admin_tiktok_settings_save(
    p_admin_username text, p_admin_password text, p_enabled boolean, p_post_mode text, p_privacy_level text,
    p_post_reels boolean, p_post_ship boolean, p_post_delivery boolean, p_daily_limit integer)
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
      "DailyLimit" = p_daily_limit, "UpdatedBy" = p_admin_username, "UpdatedAtUtc" = now()
   where "SettingsKey" = 'main';
end;
$$;
revoke all on function public.admin_tiktok_settings_save(text, text, boolean, text, text, boolean, boolean, boolean, integer) from public;
grant execute on function public.admin_tiktok_settings_save(text, text, boolean, text, text, boolean, boolean, boolean, integer) to anon, authenticated;

create or replace function public.admin_tiktok_queue_list(p_admin_username text, p_admin_password text)
returns table (post_id bigint, source text, label text, media_type text, caption text, due_at timestamptz,
               status text, attempts integer, post_mode text, privacy_level text, tiktok_post_id text,
               error text, created_at timestamptz, done_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  return query
  select q."PostId", q."Source"::text, q."Label"::text, q."MediaType"::text, q."Caption", q."DueAtUtc",
         q."Status"::text, q."Attempts", q."PostMode"::text, q."PrivacyLevel"::text, q."TikTokPostId"::text,
         q."Error", q."CreatedAtUtc", q."DoneAtUtc"
  from public."TikTokPostQueue" q
  order by q."PostId" desc
  limit 200;
end;
$$;
revoke all on function public.admin_tiktok_queue_list(text, text) from public;
grant execute on function public.admin_tiktok_queue_list(text, text) to anon, authenticated;

-- Retry (failed -> queued now) or Skip (queued/failed -> skipped).
create or replace function public.admin_tiktok_queue_action(p_admin_username text, p_admin_password text, p_post_id bigint, p_action text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  if p_action = 'retry' then
    update public."TikTokPostQueue" set "Status" = 'queued', "DueAtUtc" = now(), "Error" = null,
           "PublishId" = null, "ClaimedAtUtc" = null, "DoneAtUtc" = null, "UpdatedAtUtc" = now()
     where "PostId" = p_post_id and "Status" in ('failed', 'skipped');
  elsif p_action = 'skip' then
    update public."TikTokPostQueue" set "Status" = 'skipped', "UpdatedAtUtc" = now()
     where "PostId" = p_post_id and "Status" in ('queued', 'failed');
  else
    raise exception 'Unknown action %.', p_action;
  end if;
end;
$$;
revoke all on function public.admin_tiktok_queue_action(text, text, bigint, text) from public;
grant execute on function public.admin_tiktok_queue_action(text, text, bigint, text) to anon, authenticated;

-- Check
select 'function' as kind, p.proname::text as name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and (p.proname like 'service_tiktok_%' or p.proname like 'admin_tiktok_%' or p.proname = 'cron_dispatch_tiktok_posts')
union all
select 'cron', jobname::text from cron.job where jobname = 'dispatch-tiktok-posts'
union all
select 'bucket', id::text from storage.buckets where id = 'tiktok-media'
order by 1, 2;
