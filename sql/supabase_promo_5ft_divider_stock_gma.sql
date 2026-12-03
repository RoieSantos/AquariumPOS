-- Opening stock for the 5ft divider promo item AQ-044: +3 pcs at the GMA branch.
-- Per "add the 3 units your self". Posted the same way the Physical Inventory Journal does (and how AQ-043's
-- clearance unit went in): one 'Positive Adjmt.' item ledger entry, document type 'Phys. Inventory',
-- doc no PHYS-<transaction no>, no variant (matches AQ-043's entry).
--
-- Run AFTER supabase_promo_5ft_divider_sale.sql. Safe to re-run: posts only if AQ-044 has no ledger entry at GMA yet.
-- Ends with ONE result.

do $$
declare
  v_gma text := '97172cc7-8705-4d07-8118-59db5cc39ce5';
  v_tx bigint;
begin
  if not exists (select 1 from public."Items" where "Code" = 'AQ-044') then
    raise exception 'Item AQ-044 not found - run supabase_promo_5ft_divider_sale.sql first.';
  end if;

  if exists (select 1 from public."ItemLedgerEntries" where "ItemCode" = 'AQ-044' and "WarehouseId" = v_gma) then
    raise notice 'AQ-044 already has stock entries at GMA - nothing posted.';
    return;
  end if;

  v_tx := nextval('public.ile_transaction_no_seq');
  perform public._ile_post(
    'Positive Adjmt.', 'AQ-044', null, v_gma, 3,
    public._ile_today(), 'Phys. Inventory', 'PHYS-' || lpad(v_tx::text, 6, '0'),
    'Opening stock - 5ft divider promo (3 pcs)', v_tx, 'sql: promo 5ft divider'
  );
end;
$$;

-- Check - one result.
select 'stock' as section, w."Name" as ref,
       sum(e."Quantity")::text || ' pcs | ' || string_agg(e."DocumentNo", ', ') as info
from public."ItemLedgerEntries" e
join public."Warehouses" w on w."ID"::text = e."WarehouseId"
where e."ItemCode" = 'AQ-044'
group by w."Name";
