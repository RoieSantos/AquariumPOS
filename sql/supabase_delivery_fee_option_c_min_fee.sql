-- Delivery fee increase - "Option C" (2026-12-04).
-- Old: P56 base + P56/km + toll.  New: P300 base + P75/km, minimum P600 (before toll), + toll.
-- Why: November truck deliveries cost ~P2,070 per stop (truck loan + gas + driver) but collected
-- ~P540 on average; 25 of 40 paid stops were charged ~P76. Re-pricing November's stops under this
-- formula gives ~P44.7k vs P21.9k.
--
-- DELIVERY_MIN_FEE is new: the floor applied to (base + rate x km), BEFORE the toll is added (the
-- toll is a pass-through cost). Read by docs/js/deliveryQuote.js, docs/js/orderNow.js and
-- computeDeliveryQuote in supabase/functions/_shared/chatbot-engine.ts (Alice + delivery-fee-from-pin).
-- Safe to re-run.

insert into public."PortalSettings" ("SettingKey", "SettingValue", "Description", "IsPublicToStaff", "UpdatedBy", "UpdatedAtUtc")
values ('DELIVERY_MIN_FEE', '600', 'Minimum own-truck delivery fee (applied to base fee + per-km charge, before toll).', true, 'system', now())
on conflict ("SettingKey") do update
  set "SettingValue" = excluded."SettingValue", "Description" = excluded."Description",
      "IsPublicToStaff" = true, "UpdatedBy" = 'system', "UpdatedAtUtc" = now();

update public."PortalSettings" set "SettingValue" = '300', "UpdatedBy" = 'system', "UpdatedAtUtc" = now()
 where "SettingKey" = 'DELIVERY_BASE_FEE';
update public."PortalSettings" set "SettingValue" = '75', "UpdatedBy" = 'system', "UpdatedAtUtc" = now()
 where "SettingKey" = 'DELIVERY_RATE_PER_KM';

-- Public (anon) settings read used by Order Now and the AI bot - now also returns DELIVERY_MIN_FEE.
create or replace function public.public_get_delivery_quote_settings()
returns table(setting_key text, setting_value text)
language sql
security definer
set search_path = public, extensions
stable
as $$
  select "SettingKey"::text, "SettingValue"::text
  from public."PortalSettings"
  where "IsPublicToStaff" is true
    and "SettingKey" in ('GOOGLE_MAPS_API_KEY', 'DELIVERY_BASE_FEE', 'DELIVERY_RATE_PER_KM', 'DELIVERY_TOLL_FEE', 'DELIVERY_MIN_FEE');
$$;
grant execute on function public.public_get_delivery_quote_settings() to anon;

notify pgrst, 'reload schema';

-- Check - one result.
select setting_key, setting_value from public.public_get_delivery_quote_settings()
where setting_key <> 'GOOGLE_MAPS_API_KEY'
order by 1;
