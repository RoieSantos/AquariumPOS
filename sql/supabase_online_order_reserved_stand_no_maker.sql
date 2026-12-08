-- A stock stand already reserved for the order doesn't need a Stand Maker - per "if you check the stand
-- in the order there is already a serial reserved from a production order" (AO-00339: custom overflow box
-- -> Tank Maker emmanuel, done; the set's AST-013 DUALSTAND-75G was already built on PRD-000196 and its
-- serial 103439 reserved for the order, but the order still waited on a Stand Maker).
--
-- _online_order_production_roles (supabase_walkin_order_portal_status.sql + supabase_online_order_sticker_no_maker.sql):
-- when an order needs a Tank Maker, ANY stand / top cover line also needs a Stand Maker. Now a stand line
-- only counts when its units aren't all covered by serials held for the order: per item code, the
-- serials RESERVED for it (ReservedForOrderId) or already SOLD to it (SoldOnlineOrderId, so a shipped
-- order's roles don't change afterwards) must be >= the stand lines' total quantity. Partly covered
-- (2 stands, 1 reserved), a line with no item code, or a released reservation -> still needs a Stand
-- Maker, same as before. A CUSTOM stand / top cover line (custom_stand) always needs one - unchanged.
-- Tank rules unchanged. Both serial lookups use existing indexes (IX_ItemSerialTracking_ReservedForOrderId,
-- IX_ItemSerialTracking_SoldOnlineOrderId).
--
-- Everything that decides makers calls this function (Assign popup / card, list columns, Production Done,
-- My Assignments, To Ship gate, walk-in stages), so this covers all of them. Advance orders don't use it.
--
-- Run AFTER supabase_online_order_sticker_no_maker.sql. Function only - safe to re-run. If
-- supabase_walkin_order_portal_status.sql, supabase_online_order_thick_glass_tank_maker.sql or
-- supabase_online_order_sticker_no_maker.sql is ever re-run, run this one again afterwards.
-- Check: supabase_check_order_AO-00339_serials.sql / supabase_check_order_AO-00339_maker.sql.

create or replace function public._online_order_production_roles(p_order_id text)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with thick as (
    -- Which lines mention 10mm / 12mm (same text test as the GlassThickness flag), split by sticker / not.
    select
      coalesce(bool_or(not public._online_order_is_sticker_line(ol."Description", ol."ItemCode", ol."product_display_id")), false) as on_other,
      coalesce(bool_or(public._online_order_is_sticker_line(ol."Description", ol."ItemCode", ol."product_display_id")), false) as on_sticker
    from public."OnlineOrderLines" ol
    where ol."OrderID" = p_order_id
      and regexp_replace(coalesce(ol."Description", '') || coalesce(ol."Note", '') || coalesce(ol."ItemCode", ''), '[[:space:]]+', '', 'g') ~* '1[02]mm'
  ),
  stand_lines as (
    -- Stand / top cover lines per item code, with how many serials are held for this order.
    select sl.item_code, sl.qty,
      (select count(*) from public."ItemSerialTracking" s
        where s."ReservedForOrderId" = p_order_id and s."Status" = 'RESERVED' and s."ItemCode" = sl.item_code)
      + (select count(*) from public."ItemSerialTracking" s
        where s."SoldOnlineOrderId" = p_order_id and s."Status" = 'SOLD' and s."ItemCode" = sl.item_code) as held
    from (
      select nullif(trim(ol."ItemCode"), '') as item_code, sum(coalesce(ol."Quantity", 1)) as qty
      from public."OnlineOrderLines" ol
      where ol."OrderID" = p_order_id and public._online_order_is_stand_line(ol."Description", ol."ItemCode")
      group by 1
    ) sl
  ),
  f as (
    select
      exists (
        select 1 from public."OnlineOrderLines" ol
        where ol."OrderID" = p_order_id and public._online_order_line_part(ol."Description", ol."ItemCode", ol."product_display_id") = 'tank'
      ) or exists (
        -- 10mm / 12mm orders always need a Tank Maker - unless only sticker lines mention it.
        select 1 from public."OnlineOrders" o, thick t
        where o."OrderID" = p_order_id and public._online_order_thick_glass(o."GlassThickness")
          and not (t.on_sticker and not t.on_other)
      ) as tank,
      exists (
        select 1 from public."OnlineOrderLines" ol
        where ol."OrderID" = p_order_id and public._online_order_line_part(ol."Description", ol."ItemCode", ol."product_display_id") = 'stand'
      ) as custom_stand,
      -- This file: a stand whose units all have a serial held for the order is already built.
      exists (
        select 1 from stand_lines sl
        where sl.item_code is null or sl.held < sl.qty
      ) as any_stand
  )
  select (case when f.tank then array['tank'] else array[]::text[] end)
      || (case when f.custom_stand or (f.tank and f.any_stand) then array['stand'] else array[]::text[] end)
  from f;
$$;
