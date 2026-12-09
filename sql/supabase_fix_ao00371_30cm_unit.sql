-- One-off fix: AO-00371's custom aquarium line was entered as 30x30x30 CM, but Conversations wrote the size
-- converted to inches ("11.81x11.81x11.81in") before calcEmbedLines.js kept the entered unit everywhere.
-- Swaps the text for "30x30x30cm" on the order line + its AutomatedOrderLines copy. Text only - no prices or
-- amounts change. Safe to re-run. Preview: supabase_fix_ci005_30cm_unit_check.sql
begin;

update public."OnlineOrderLines"
   set "Description" = replace("Description", '11.81x11.81x11.81in', '30x30x30cm')
 where "OrderID" = 'AO-00371' and "Description" like '%11.81x11.81x11.81in%';

update public."AutomatedOrderLines"
   set "ItemName" = left(replace("ItemName", '11.81x11.81x11.81in', '30x30x30cm'), 255)
 where "OrderNo" = 'AO-00371' and "ItemName" like '%11.81x11.81x11.81in%';

update public."AutomatedOrders"
   set "Notes" = replace("Notes", '11.81x11.81x11.81in', '30x30x30cm')
 where "OrderNo" = 'AO-00371' and "Notes" like '%11.81x11.81x11.81in%';

commit;
