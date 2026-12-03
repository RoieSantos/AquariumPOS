-- Read-only: every row on advance order 11376 (and its Recalculate COD add-on) still showing the converted
-- inches size "7.87x19.69x11.81in" (the customer's 20x50x30 CM). Preview for supabase_fix_ao11376_recalc_unit.sql.
select 'AdvanceOrderLines' as section, "LineNo"::text as k, "Description" as txt
  from public."AdvanceOrderLines" where "TransactionNo" = '11376' and "Description" like '%7.87x19.69x11.81in%'
union all
select 'AdvanceOrderLineOverrides', "LineNo"::text, "Description"
  from public."AdvanceOrderLineOverrides" where "TransactionNo" = '11376' and "Description" like '%7.87x19.69x11.81in%'
union all
select 'OrderLineVariantChanges', "LineNo"::text, "NewDescription"
  from public."OrderLineVariantChanges" where "OrderNo" = '11376' and "NewDescription" like '%7.87x19.69x11.81in%'
union all
select 'AdvanceOrderLineRecalcs', "LineNo"::text, row_to_json(r)::text
  from public."AdvanceOrderLineRecalcs" r where "TransactionNo" = '11376' and row_to_json(r)::text like '%7.87x19.69x11.81in%'
union all
select 'OnlineOrderLines', "OrderID"::text, "Description"
  from public."OnlineOrderLines" where "Description" like '%Advance order 11376%7.87x19.69x11.81in%'
union all
select 'AutomatedOrderLines', "OrderNo"::text, "ItemName"
  from public."AutomatedOrderLines" where "ItemName" like '%Advance order 11376%7.87x19.69x11.81in%'
union all
select 'AutomatedOrders', "OrderNo"::text, "Notes"
  from public."AutomatedOrders" where "Notes" like '%Advance order 11376%7.87x19.69x11.81in%';
