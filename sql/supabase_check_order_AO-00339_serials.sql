-- Read-only check: serials reserved / sold for AO-00339 and the Production Orders built for it.
-- One result. Safe to run any time.
select 'serial' as section, s."RunningSerialNo"::text as ref, s."ItemCode"::text as item_code,
       s."Status"::text as status,
       concat('reserved ', s."ReservedAtUtc", ' by ', s."ReservedBy", ' | source ', s."SourceDocumentNo", ' | created ', s."CreatedAtUtc", ' by ', s."CreatedBy", ' @ ', s."Location", ' | built on PRD ', (select string_agg(o2."ProdOrderNo" || ' (for ' || coalesce(po2."SourceOnlineOrderId", '-') || ', maker ' || coalesce(po2."StandMaker", po2."TankMaker", '-') || ')', ', ') from public."ProductionOrderOutputSerials" os2 join public."ProductionOrderOutputs" o2 on o2."EntryNo" = os2."EntryNo" join public."ProductionOrders" po2 on po2."No" = o2."ProdOrderNo" where os2."RunningSerialNo" = s."RunningSerialNo"))::text as detail
from public."ItemSerialTracking" s
where s."ReservedForOrderId" = 'AO-00339' or s."SoldOnlineOrderId" = 'AO-00339'
union all
select 'prod_order', po."No"::text, null, po."Status"::text,
       concat('TankMaker ', po."TankMaker", ' done ', po."TankDoneAtUtc", ' | StandMaker ', po."StandMaker", ' done ', po."StandDoneAtUtc")::text
from public."ProductionOrders" po
where po."SourceOnlineOrderId" = 'AO-00339'
union all
select 'prod_line', pl."ProdOrderNo"::text, pl."ItemCode"::text, pl."Quantity"::text, left(pl."Description", 120)::text
from public."ProductionOrderLines" pl
join public."ProductionOrders" po on po."No" = pl."ProdOrderNo"
where po."SourceOnlineOrderId" = 'AO-00339'
union all
select 'output_serial', os."RunningSerialNo"::text, (select s2."ItemCode" from public."ItemSerialTracking" s2 where s2."RunningSerialNo" = os."RunningSerialNo")::text, o."ProdOrderNo"::text, concat('posted ', o."PostedAtUtc", ' by ', o."PostedBy")::text
from public."ProductionOrderOutputSerials" os
join public."ProductionOrderOutputs" o on o."EntryNo" = os."EntryNo"
join public."ProductionOrders" po on po."No" = o."ProdOrderNo"
where po."SourceOnlineOrderId" = 'AO-00339'
union all
select 'done', d."OrderID"::text, d."Role"::text, null, concat('done by ', d."DoneBy", ' at ', d."DoneAtUtc")::text
from public."OnlineOrderProductionDone" d where d."OrderID" = 'AO-00339'
union all
select 'rework', r."OrderID"::text, r."Role"::text, null, concat(r."Reason", ' | by ', r."SentBackBy", ' at ', r."SentBackAtUtc")::text
from public."OnlineOrderProductionRework" r where r."OrderID" = 'AO-00339';
