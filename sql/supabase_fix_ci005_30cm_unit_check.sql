-- Read-only: every place the text "11.81x11.81x11.81in" (30x30x30 cm shown in inches) appears.
select 'AdvanceOrderLines' as section, "TransactionNo"::text as ref, "LineNo"::text as line_no, "Description" as text from public."AdvanceOrderLines" where "Description" like '%11.81%11.81%11.81%'
union all select 'AdvanceOrderLineOverrides', "TransactionNo"::text, "LineNo"::text, "Description" from public."AdvanceOrderLineOverrides" where "Description" like '%11.81%11.81%11.81%'
union all select 'OrderLineVariantChanges', "OrderNo"::text, "LineNo"::text, "NewDescription" from public."OrderLineVariantChanges" where "NewDescription" like '%11.81%11.81%11.81%'
union all select 'AdvanceOrderLineRecalcs', "TransactionNo"::text, "LineNo"::text, "NewDescription" from public."AdvanceOrderLineRecalcs" where "NewDescription" like '%11.81%11.81%11.81%'
union all select 'OnlineOrderLines', "OrderID"::text, null, "Description" from public."OnlineOrderLines" where "Description" like '%11.81%11.81%11.81%'
union all select 'AutomatedOrderLines', "OrderNo"::text, null, "ItemName" from public."AutomatedOrderLines" where "ItemName" like '%11.81%11.81%11.81%'
union all select 'AutomatedOrders', "OrderNo"::text, null, left("Notes", 300) from public."AutomatedOrders" where "Notes" like '%11.81%11.81%11.81%';
