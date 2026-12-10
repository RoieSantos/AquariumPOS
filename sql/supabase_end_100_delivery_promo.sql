-- End the "Complete Setup = only PHP 100 delivery fee (NCR & Cavite)" promo. Last day is 2026-12-10, so it
-- switches off at 2026-12-11 00:00 Manila time (2026-12-10 16:00 UTC) through a one-time pg_cron job.
--
-- The promo lived only in data, not code:
--   1. PromotionSettings  - the promo banner on rspetstop.com -> IsActive = false (text kept, re-enable on General Setup).
--   2. ChatbotAiSettings.CustomDirections - Alice's "For 100 pesos we deliver to NCR and Cavite..." line -> removed,
--      so she quotes the normal delivery fee again.
-- (The inactive AQ-043 75G clearance item also mentions it, but that item is sold out and inactive - left alone.)
--
-- Safe to re-run: re-scheduling replaces the job; if run after the cutoff, call public._end_100_delivery_promo() directly.
-- Ends with ONE result.

create or replace function public._end_100_delivery_promo()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public."PromotionSettings"
     set "IsActive" = false, "UpdatedBy" = 'sql: end 100 delivery promo', "UpdatedAtUtc" = now()
   where "PromoText" ilike '%100 Delivery Fee%' and "IsActive";

  update public."ChatbotAiSettings"
     set "CustomDirections" = regexp_replace(
           "CustomDirections",
           '\n*For 100 pesos we deliver to NCR and Cavite area[^\n]*\n*',
           E'\n\n'),
         "UpdatedBy" = 'sql: end 100 delivery promo', "UpdatedAtUtc" = now()
   where "CustomDirections" ilike '%For 100 pesos we deliver%';

  -- one-time job: remove itself once it has run
  perform cron.unschedule(jobid) from cron.job where jobname = 'end-100-delivery-promo';
end;
$$;

revoke all on function public._end_100_delivery_promo() from public, anon, authenticated;

-- 16:00 UTC on Dec 10 = 00:00 Manila on Dec 11
select cron.schedule('end-100-delivery-promo', '0 16 10 12 *', 'select public._end_100_delivery_promo();');

-- Check - one result.
select j.jobname, j.schedule, j.active,
       (select "IsActive" from public."PromotionSettings" limit 1) as banner_active_now,
       (select "CustomDirections" ilike '%For 100 pesos we deliver%' from public."ChatbotAiSettings" limit 1) as bot_still_has_promo_now
from cron.job j where j.jobname = 'end-100-delivery-promo';
