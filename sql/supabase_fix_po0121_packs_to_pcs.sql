-- One-off fix: PO-0121 (Jeycery, created by Alice 2026-12-08) has two lines entered as PACKS but
-- stored as if they were pieces, so receiving would add 2 + 5 to stock instead of 40 + 60:
--   AQS-015 JTC Small Grass 5-8cm      2 x PHP 140  -> 2 PACK of 20 = 40 PCS @ PHP 7.00
--   PL-007  Small Weeds 12cm (JTC)     5 x PHP 160  -> 5 PACK of 12 = 60 PCS @ PHP 13.3333
-- Line totals are unchanged (280 / 800).
--
-- Also gives both new items the units they were missing (same result as Item Setup > Units of
-- Measure): base PCS, PACK = 20 / 12 PCS, buy unit PACK - so the next PO can order them in packs.
--
-- PurchaseOrderLines."Quantity"/"UnitCost" are in BASE units, the PACK is remembered in
-- UnitOfMeasureCode / QtyPerUnitOfMeasure / QuantityUom (see supabase_units_of_measure.sql).
-- Refuses if anything on PO-0121 was already received. Safe to re-run (only touches lines still
-- without a unit).

do $$
begin
  if exists (select 1 from public."PurchaseOrderLines" where "PONo" = 'PO-0121' and coalesce("QtyReceived", 0) <> 0) then
    raise exception 'PO-0121 already has received quantities - fix it by hand instead.';
  end if;
end $$;

-- Item units: base PCS (qty 1), PACK, buy unit PACK.
insert into public."ItemUnitsOfMeasure" ("ItemCode", "UnitOfMeasureCode", "QtyPerUnitOfMeasure")
values ('AQS-015', 'PCS', 1), ('AQS-015', 'PACK', 20),
       ('PL-007', 'PCS', 1), ('PL-007', 'PACK', 12)
on conflict ("ItemCode", "UnitOfMeasureCode") do update set "QtyPerUnitOfMeasure" = excluded."QtyPerUnitOfMeasure";

update public."Items" set "BaseUnitOfMeasure" = 'PCS', "PurchUnitOfMeasure" = 'PACK'
 where "Code" in ('AQS-015', 'PL-007');

-- PO lines: packs -> pieces.
update public."PurchaseOrderLines"
   set "Quantity" = 40, "UnitCost" = 7, "UnitOfMeasureCode" = 'PACK', "QtyPerUnitOfMeasure" = 20, "QuantityUom" = 2
 where "PONo" = 'PO-0121' and "ItemCode" = 'AQS-015' and "UnitOfMeasureCode" is null and "Quantity" = 2;

update public."PurchaseOrderLines"
   set "Quantity" = 60, "UnitCost" = round(160 / 12.0, 4), "UnitOfMeasureCode" = 'PACK', "QtyPerUnitOfMeasure" = 12, "QuantityUom" = 5
 where "PONo" = 'PO-0121' and "ItemCode" = 'PL-007' and "UnitOfMeasureCode" is null and "Quantity" = 5;

select l."ItemCode", l."ItemName", l."UnitOfMeasureCode" as uom, l."QuantityUom" as qty_in_uom,
       l."QtyPerUnitOfMeasure" as per_uom, l."Quantity" as qty_pcs, l."UnitCost" as cost_per_pcs,
       round(l."Quantity" * l."UnitCost", 2) as line_total
  from public."PurchaseOrderLines" l
 where l."PONo" = 'PO-0121'
 order by l."EntryNo";
