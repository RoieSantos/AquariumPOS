-- Automatic Facebook Reel publishing (cloud only - no laptop needed at publish time).
--
-- Flow: a folder pushed to marketing/reels/outbox/<name>/ (reel.mp4, optional cover.jpg, post.json)
-- starts the GitHub Action .github/workflows/publish-reel.yml. It calls the facebook-page-post Edge
-- Function: 'queue_reel' (adds a ReelQueue row + gives signed upload URLs into video-ad-media), uploads
-- the files, then 'post_reel' (Page Reels API: start -> rupload file_url -> finish PUBLISHED/SCHEDULED).
-- reel-queue.html (super users) lists the queue with links to the live Reels.
--
--   ReelQueue      - one row per reel: folder, page (gma / rspetstop / both), caption, when, status
--                    (queued / publishing / published / scheduled / failed), Facebook URL, error.
--                    "ContentHash" (sha256 of reel.mp4 + post.json, from the Action) makes a re-run of
--                    the same folder return the SAME row, so a reel is never queued twice.
--   ReelQueuePages - one row per (reel, Page) - the "post at most ONCE" claim, the same rule as
--                    OnlineOrderShipPosts (supabase_online_order_ship_post.sql): the function claims a
--                    Page BEFORE calling Facebook; a successful post keeps the claim for good, a failed
--                    one releases it (retry). "VideoId" is saved right after Facebook's start call, so a
--                    retry first asks Facebook whether that video already went out.
--
--   service_reel_queue_add / service_reel_claim_page / service_reel_set_video_id /
--   service_reel_finish_page / service_reel_refresh_status  - service role only (Edge Function).
--   admin_reel_queue_list                                       - reel-queue.html (super users).
--
-- Run AFTER supabase_video_ads.sql (video-ad-media bucket). Safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public."ReelQueue" (
    "QueueId" bigint generated always as identity primary key,
    "FolderName" varchar(200) not null,
    "ContentHash" varchar(100),
    "SourceCommit" varchar(64),
    "Page" varchar(20) not null check ("Page" in ('gma', 'rspetstop', 'both')),
    "Caption" text not null default '',
    "VideoPath" varchar(500) not null,
    "CoverPath" varchar(500),
    "ScheduledAtUtc" timestamptz,                 -- null = publish now
    "Status" varchar(20) not null default 'queued'
        check ("Status" in ('queued', 'publishing', 'published', 'scheduled', 'failed')),
    "FacebookUrl" varchar(500),
    "Error" text,
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default now(),
    "UpdatedAtUtc" timestamptz not null default now(),
    "PublishedAtUtc" timestamptz
);

-- A re-run of the Action for the same folder + same files finds the existing row.
create unique index if not exists "ReelQueue_Folder_Content_uq"
    on public."ReelQueue" ("FolderName", "ContentHash") where "ContentHash" is not null;

create table if not exists public."ReelQueuePages" (
    "QueueId" bigint not null references public."ReelQueue"("QueueId") on delete cascade,
    "Page" varchar(20) not null check ("Page" in ('gma', 'rspetstop')),
    "ClaimedAtUtc" timestamptz,
    "VideoId" varchar(100),
    "FacebookUrl" varchar(500),
    "PostedAtUtc" timestamptz,
    "Scheduled" boolean not null default false,
    "CoverSet" boolean,
    "Error" text,
    primary key ("QueueId", "Page")
);

alter table public."ReelQueue" enable row level security;
alter table public."ReelQueuePages" enable row level security;
-- No policies: only the service role (Edge Function) and the security-definer functions below use them.

-- ---------------------------------------------------------------------------
-- 2. Add to the queue (or find the existing row for the same folder + content).
-- ---------------------------------------------------------------------------
create or replace function public.service_reel_queue_add(
  p_folder text, p_content_hash text, p_commit text, p_page text, p_caption text,
  p_video_path text, p_cover_path text, p_scheduled_at timestamptz, p_created_by text
)
returns table(queue_id bigint, status text, is_new boolean)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public."ReelQueue";
begin
  if nullif(trim(coalesce(p_content_hash, '')), '') is not null then
    select * into v_row from public."ReelQueue" q
     where q."FolderName" = p_folder and q."ContentHash" = p_content_hash;
    if found then
      return query select v_row."QueueId", v_row."Status"::text, false;
      return;
    end if;
  end if;

  insert into public."ReelQueue"("FolderName", "ContentHash", "SourceCommit", "Page", "Caption",
                                 "VideoPath", "CoverPath", "ScheduledAtUtc", "CreatedBy")
  values (p_folder, nullif(trim(coalesce(p_content_hash, '')), ''), p_commit, p_page, coalesce(p_caption, ''),
          p_video_path, nullif(trim(coalesce(p_cover_path, '')), ''), p_scheduled_at, p_created_by)
  on conflict ("FolderName", "ContentHash") where "ContentHash" is not null do nothing
  returning * into v_row;

  if v_row."QueueId" is null then
    -- Lost a race with a parallel run: return the winner's row.
    select * into v_row from public."ReelQueue" q
     where q."FolderName" = p_folder and q."ContentHash" = p_content_hash;
    return query select v_row."QueueId", v_row."Status"::text, false;
    return;
  end if;

  insert into public."ReelQueuePages"("QueueId", "Page")
  select v_row."QueueId", pg
  from unnest(case when p_page = 'both' then array['gma', 'rspetstop'] else array[p_page] end) as pg;

  return query select v_row."QueueId", v_row."Status"::text, true;
end;
$$;

revoke all on function public.service_reel_queue_add(text, text, text, text, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.service_reel_queue_add(text, text, text, text, text, text, text, timestamptz, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Claim one Page of a reel. status: 'claimed' (go ahead) / 'posted' / 'in_progress' / 'not_found'.
--    video_id: the video Facebook already created on an earlier, interrupted try (check it first).
-- ---------------------------------------------------------------------------
create or replace function public.service_reel_claim_page(p_queue_id bigint, p_page text)
returns table(status text, facebook_url text, video_id text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public."ReelQueuePages";
begin
  select * into v_row from public."ReelQueuePages" p
   where p."QueueId" = p_queue_id and p."Page" = p_page
   for update;
  if not found then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;

  if v_row."PostedAtUtc" is not null then
    return query select 'posted'::text, v_row."FacebookUrl"::text, v_row."VideoId"::text;
  elsif v_row."ClaimedAtUtc" is not null then
    return query select 'in_progress'::text, null::text, v_row."VideoId"::text;
  else
    update public."ReelQueuePages" p set "ClaimedAtUtc" = now(), "Error" = null
     where p."QueueId" = p_queue_id and p."Page" = p_page;
    update public."ReelQueue" q set "Status" = 'publishing', "Error" = null, "UpdatedAtUtc" = now()
     where q."QueueId" = p_queue_id and q."Status" in ('queued', 'failed');
    return query select 'claimed'::text, null::text, v_row."VideoId"::text;
  end if;
end;
$$;

revoke all on function public.service_reel_claim_page(bigint, text) from public, anon, authenticated;
grant execute on function public.service_reel_claim_page(bigint, text) to service_role;

-- Saved right after Facebook's start call, before the upload.
create or replace function public.service_reel_set_video_id(p_queue_id bigint, p_page text, p_video_id text)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  update public."ReelQueuePages" set "VideoId" = p_video_id
   where "QueueId" = p_queue_id and "Page" = p_page;
$$;

revoke all on function public.service_reel_set_video_id(bigint, text, text) from public, anon, authenticated;
grant execute on function public.service_reel_set_video_id(bigint, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Outcome of a claimed Page: p_error null = posted (claim kept for good); else failed (claim
--    released for a retry). Then rolls the Pages up into ReelQueue.Status / FacebookUrl / Error.
-- ---------------------------------------------------------------------------
create or replace function public.service_reel_finish_page(
  p_queue_id bigint, p_page text, p_video_id text, p_url text, p_scheduled boolean, p_cover_set boolean, p_error text
)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_total int;
  v_done int;
  v_failed int;
  v_scheduled int;
  v_status text;
begin
  if nullif(trim(coalesce(p_error, '')), '') is null then
    update public."ReelQueuePages"
       set "VideoId" = coalesce(p_video_id, "VideoId"), "FacebookUrl" = p_url, "PostedAtUtc" = now(),
           "Scheduled" = coalesce(p_scheduled, false), "CoverSet" = p_cover_set, "Error" = null
     where "QueueId" = p_queue_id and "Page" = p_page;
  else
    update public."ReelQueuePages"
       set "ClaimedAtUtc" = null, "Error" = left(p_error, 1000), "VideoId" = coalesce(p_video_id, "VideoId")
     where "QueueId" = p_queue_id and "Page" = p_page;
  end if;

  select count(*),
         count(*) filter (where "PostedAtUtc" is not null),
         count(*) filter (where "PostedAtUtc" is null and "ClaimedAtUtc" is null and "Error" is not null),
         count(*) filter (where "PostedAtUtc" is not null and "Scheduled")
    into v_total, v_done, v_failed, v_scheduled
    from public."ReelQueuePages" where "QueueId" = p_queue_id;

  v_status := case
    when v_done = v_total and v_scheduled > 0 then 'scheduled'
    when v_done = v_total then 'published'
    when v_failed > 0 then 'failed'
    else 'publishing'
  end;

  update public."ReelQueue" q
     set "Status" = v_status,
         "FacebookUrl" = (select p."FacebookUrl" from public."ReelQueuePages" p
                           where p."QueueId" = p_queue_id and p."FacebookUrl" is not null
                           order by p."Page" limit 1),
         "Error" = (select string_agg(case p."Page" when 'gma' then 'GMA' else 'RS Pet Stop' end || ' Page: ' || p."Error", ' ')
                      from public."ReelQueuePages" p where p."QueueId" = p_queue_id and p."Error" is not null),
         "PublishedAtUtc" = case when v_status in ('published', 'scheduled') then coalesce(q."PublishedAtUtc", now()) else q."PublishedAtUtc" end,
         "UpdatedAtUtc" = now()
   where q."QueueId" = p_queue_id;

  return v_status;
end;
$$;

revoke all on function public.service_reel_finish_page(bigint, text, text, text, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.service_reel_finish_page(bigint, text, text, text, boolean, boolean, text) to service_role;

-- Facebook's processing can still fail AFTER the finish call. 'reel_status' (reel-queue.html "Check")
-- reports what Facebook says now: a processing error marks the Page failed (not re-claimable - the
-- video exists; delete it in Meta Business Suite and re-push the folder under a new name), and a
-- scheduled reel whose publish time has passed and Facebook says published becomes 'published'.
create or replace function public.service_reel_refresh_status(p_queue_id bigint, p_page text, p_fb_status text, p_error text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_status text;
begin
  if nullif(trim(coalesce(p_error, '')), '') is not null then
    update public."ReelQueuePages" set "Error" = left(p_error, 1000)
     where "QueueId" = p_queue_id and "Page" = p_page;
  elsif p_fb_status = 'published' then
    update public."ReelQueuePages" set "Scheduled" = false, "Error" = null
     where "QueueId" = p_queue_id and "Page" = p_page;
  end if;

  select case
           when bool_or(p."Error" is not null) then 'failed'
           when bool_and(p."PostedAtUtc" is not null) and bool_or(p."Scheduled") then 'scheduled'
           when bool_and(p."PostedAtUtc" is not null) then 'published'
           else 'publishing'
         end
    into v_status
    from public."ReelQueuePages" p where p."QueueId" = p_queue_id;

  update public."ReelQueue" q
     set "Status" = v_status,
         "Error" = (select string_agg(case p."Page" when 'gma' then 'GMA' else 'RS Pet Stop' end || ' Page: ' || p."Error", ' ')
                      from public."ReelQueuePages" p where p."QueueId" = p_queue_id and p."Error" is not null),
         "UpdatedAtUtc" = now()
   where q."QueueId" = p_queue_id;
  return v_status;
end;
$$;

revoke all on function public.service_reel_refresh_status(bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.service_reel_refresh_status(bigint, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. reel-queue.html - super users only.
-- ---------------------------------------------------------------------------
create or replace function public.admin_reel_queue_list(p_admin_username text, p_admin_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'queue_id', q."QueueId",
      'folder', q."FolderName",
      'commit', q."SourceCommit",
      'page', q."Page",
      'caption', q."Caption",
      'video_path', q."VideoPath",
      'cover_path', q."CoverPath",
      'scheduled_at', q."ScheduledAtUtc",
      'status', q."Status",
      'facebook_url', q."FacebookUrl",
      'error', q."Error",
      'created_by', q."CreatedBy",
      'created_at', q."CreatedAtUtc",
      'updated_at', q."UpdatedAtUtc",
      'published_at', q."PublishedAtUtc",
      'pages', (select coalesce(jsonb_agg(jsonb_build_object(
                   'page', p."Page", 'video_id', p."VideoId", 'url', p."FacebookUrl",
                   'posted_at', p."PostedAtUtc", 'scheduled', p."Scheduled", 'cover_set', p."CoverSet",
                   'claimed_at', p."ClaimedAtUtc", 'error', p."Error") order by p."Page"), '[]'::jsonb)
                from public."ReelQueuePages" p where p."QueueId" = q."QueueId")
    ) order by q."CreatedAtUtc" desc)
    from (select * from public."ReelQueue" order by "CreatedAtUtc" desc limit 300) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.admin_reel_queue_list(text, text) from public;
grant execute on function public.admin_reel_queue_list(text, text) to anon, authenticated;

-- Result: confirms the tables and functions exist.
select 'ReelQueue' as object, count(*)::text as detail from public."ReelQueue"
union all
select 'ReelQueuePages', count(*)::text from public."ReelQueuePages"
union all
select 'functions', string_agg(p.proname, ', ' order by p.proname)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like any (array['service_reel_%', 'admin_reel_queue_list']);
