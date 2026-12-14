-- Reels: free a Page claim that got stuck because the Edge Function was killed mid-post.
--
-- Why: post_reel claims each Page (ReelQueuePages."ClaimedAtUtc") before calling Facebook and releases it
-- in service_reel_finish_page. On 2026-12-14 the facebook-page-post call for ReelQueue #9 (2026-12-16-sump)
-- ran past Supabase's 150 s request limit (IDLE_TIMEOUT), so finish_page never ran and both Pages stayed
-- "in_progress" forever - every retry answered "being posted right now".
--
-- Fix: a claim older than 10 minutes with no post ("PostedAtUtc" null) counts as abandoned and can be
-- claimed again. Nothing is posted twice: the retry still starts from the saved "VideoId" and first asks
-- Facebook whether that video already went out (publishReelToPage, facebook-page-post/index.ts).
-- Only service_reel_claim_page changes; same signature and grants. Safe to re-run.
-- Run AFTER sql/supabase_reel_queue.sql (already on live).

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
  elsif v_row."ClaimedAtUtc" is not null and v_row."ClaimedAtUtc" > now() - interval '10 minutes' then
    return query select 'in_progress'::text, null::text, v_row."VideoId"::text;
  else
    -- free, or an abandoned claim (> 10 min, never finished): take it
    update public."ReelQueuePages" p set "ClaimedAtUtc" = now(), "Error" = null
     where p."QueueId" = p_queue_id and p."Page" = p_page;
    update public."ReelQueue" q set "Status" = 'publishing', "Error" = null, "UpdatedAtUtc" = now()
     where q."QueueId" = p_queue_id and q."Status" in ('queued', 'failed', 'publishing');
    return query select 'claimed'::text, null::text, v_row."VideoId"::text;
  end if;
end;
$$;

revoke all on function public.service_reel_claim_page(bigint, text) from public, anon, authenticated;
grant execute on function public.service_reel_claim_page(bigint, text) to service_role;

-- Result: the Pages of the latest Reels and whether each claim is now free to retry.
select q."QueueId", q."FolderName", q."Status" as reel_status, p."Page",
       to_char(p."ClaimedAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as claimed_manila,
       to_char(p."PostedAtUtc" at time zone 'Asia/Manila', 'YYYY-MM-DD HH24:MI') as posted_manila,
       p."VideoId",
       case when p."PostedAtUtc" is not null then 'posted'
            when p."ClaimedAtUtc" is null then 'free'
            when p."ClaimedAtUtc" <= now() - interval '10 minutes' then 'stale - retry will take it'
            else 'in progress' end as claim_state,
       left(p."Error", 200) as error
from public."ReelQueue" q
join public."ReelQueuePages" p on p."QueueId" = q."QueueId"
where q."QueueId" >= 7
order by q."QueueId" desc, p."Page";
