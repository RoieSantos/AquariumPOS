-- One-off: Xendit payout account for vendor V016 "BSU Alluminum Glass Supply", 2026-12-11.
-- PNB 149170003177, Laila Urmatam. PNB isn't a v3-confirmed bank, so it is sent through Xendit v2 (PH_PNB),
-- same as supabase_bill_amaya_rent_payout_setup.sql.
-- Same fields and Telegram alert as admin_set_vendor_payout_account (Vendors > Manage > Xendit Payout Account).
-- Run AFTER supabase_purchase_order_xendit_payments.sql. Safe to re-run (only alerts again). Ends with ONE result.

do $$
declare
  v record;
begin
  select "Name", "PayoutChannelCode", "PayoutChannelName", "PayoutAccountNumber", "PayoutAccountName"
    into v
    from public."Vendors" where "VendorCode" = 'V016'
    for update;
  if not found then
    raise exception 'Vendor V016 not found.';
  end if;

  update public."Vendors"
     set "PayoutChannelCode" = 'PH_PNB',
         "PayoutChannelName" = 'Philippine National Bank (PNB)',
         "PayoutAccountNumber" = '149170003177',
         "PayoutAccountName" = 'Laila Urmatam',
         "PayoutUpdatedBy" = 'Roie (SQL)',
         "PayoutUpdatedAtUtc" = now()
   where "VendorCode" = 'V016';

  perform public._telegram_send_message(
    'Vendors: Roie (SQL) changed the Xendit payout account of ' || v."Name" || E'.\n'
    || 'Was: ' || case when v."PayoutChannelCode" is null then 'none'
                       else coalesce(v."PayoutChannelName", v."PayoutChannelCode") || ' ••' || right(coalesce(v."PayoutAccountNumber", ''), 4)
                            || ' (' || coalesce(v."PayoutAccountName", '') || ')' end || E'\n'
    || E'Now: Philippine National Bank (PNB) ••3177 (Laila Urmatam)\n'
    || 'Purchase Order payments to this vendor go to this account.');
end;
$$;

select "VendorCode", "Name", "PayoutChannelCode", "PayoutChannelName", "PayoutAccountNumber", "PayoutAccountName", "PayoutUpdatedBy", "PayoutUpdatedAtUtc"
from public."Vendors"
where "VendorCode" = 'V016';
