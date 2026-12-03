-- One-off fix: advance order 11376 line 1 was Recalculated (2026-12-02) before Recalculate kept the entered
-- unit, so its new description says "7.87x19.69x11.81in" instead of the customer's 20x50x30 CM.
-- Swaps that size text for "20x50x30cm" on the line, its POS override, the change log / recalc log and the
-- linked COD add-on AO-00337's SERVICES line + notes. Text only - no prices or amounts change. Safe to re-run.
-- Preview: supabase_fix_ao11376_recalc_unit_check.sql
begin;

-- Override FIRST: TR_AdvanceOrderLines_VariantOverride copies its Description onto the line on update.
update public."AdvanceOrderLineOverrides"
   set "Description" = replace("Description", '7.87x19.69x11.81in', '20x50x30cm')
 where "TransactionNo" = '11376' and "LineNo" = '1' and "Description" like '%7.87x19.69x11.81in%';

update public."AdvanceOrderLines"
   set "Description" = replace("Description", '7.87x19.69x11.81in', '20x50x30cm')
 where "TransactionNo" = '11376' and "LineNo" = '1' and "Description" like '%7.87x19.69x11.81in%';

update public."OrderLineVariantChanges"
   set "NewDescription" = replace("NewDescription", '7.87x19.69x11.81in', '20x50x30cm')
 where "OrderNo" = '11376' and "LineNo" = '1' and "NewDescription" like '%7.87x19.69x11.81in%';

update public."AdvanceOrderLineRecalcs"
   set "NewDescription" = replace("NewDescription", '7.87x19.69x11.81in', '20x50x30cm')
 where "TransactionNo" = '11376' and "LineNo" = '1' and "NewDescription" like '%7.87x19.69x11.81in%';

update public."OnlineOrderLines"
   set "Description" = replace("Description", '7.87x19.69x11.81in', '20x50x30cm')
 where "OrderID" = 'AO-00337' and "Description" like '%7.87x19.69x11.81in%';

update public."AutomatedOrderLines"
   set "ItemName" = left(replace("ItemName", '7.87x19.69x11.81in', '20x50x30cm'), 255)
 where "OrderNo" = 'AO-00337' and "ItemName" like '%7.87x19.69x11.81in%';

update public."AutomatedOrders"
   set "Notes" = replace("Notes", '7.87x19.69x11.81in', '20x50x30cm')
 where "OrderNo" = 'AO-00337' and "Notes" like '%7.87x19.69x11.81in%';

commit;
