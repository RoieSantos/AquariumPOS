-- Adds Wed Dec 30, 2026 (Rizal Day) to the Holiday closures list, so Vic covers all day
-- ("tomorrow is holiday so can you add tomorrow wed december 30 to cover by vic").
-- Keeps the existing closures. Does nothing if Dec 30 is already covered, so it is safe to re-run.
-- Run AFTER supabase_store_closures.sql.
update public."ChatbotAiSettings" s
   set "StoreClosures" = (
     select jsonb_agg(e order by e->>'start')
     from jsonb_array_elements(
       coalesce(s."StoreClosures", '[]'::jsonb)
       || '[{"start":"2026-12-30","end":"2026-12-30","note":"Rizal Day"}]'::jsonb) e
   )
 where s."Id" = 1
   and not public.is_store_closed_date(date '2026-12-30');
