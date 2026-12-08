-- Read-only check: why does AO-00339 still ask for a maker?
-- One result: each order line (raw text the maker rules look at), the order's flags, and the live
-- definitions of the rule functions (so the line tests can be compared against what is deployed).
-- Safe to run any time (inlined - the read-only role can't execute the private helpers).
select 'line' as section, l."LineID"::text as ref, l."ItemCode"::text as item_code,
       l."product_display_id"::text as pdid,
       left(l."Description", 200)::text as description, left(l."Note", 200)::text as note
from public."OnlineOrderLines" l
where l."OrderID" = 'AO-00339'
union all
select 'order', o."OrderID"::text, o."Status"::text, coalesce(o."GlassThickness", '-'),
       ('Tank/Stand maker: ' || coalesce(o."AssignedTankMaker", '-') || ' / ' || coalesce(o."AssignedStandMaker", '-'))::text,
       null
from public."OnlineOrders" o
where o."OrderID" = 'AO-00339'
union all
select 'fn', p.proname, null, null, null, pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('_online_order_line_part', '_online_order_production_roles', '_online_order_is_sticker_line');
