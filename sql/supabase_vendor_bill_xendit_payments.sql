-- Pay a vendor bill through Xendit (Vendors > Manage > Bills > Pay via Xendit) - per "my user wrongly used online
-- payment it supposed to be xendit" ... "not paid yet, build pay via xendit for bills" (PO-0126 / VB-000092).
--
-- The PO card's Xendit Payments only work while the PO is open; once posted, its bill can't be paid through Xendit.
-- This adds the same money-out flow for any open vendor bill (posted-PO bills and bills keyed in by hand):
--
--   1. Vendors > Manage > Bills > Pay via Xendit (super users): the bill's balance or part of it, to the vendor's
--      Xendit Payout Account (same account the PO payments use). The page makes one request id per payment; it is
--      the payout row's PayoutID and Xendit's Idempotency-key, so a double click or a retry can't pay twice.
--      Only one payout per bill can be going at a time.
--   2. When Xendit says SUCCEEDED (webhook or Refresh Status), the trigger below records the vendor payment
--      (Method 'Xendit', Reference = RSPS-PAY-VB-..., dated the day it arrived; Dr Accounts Payable, Cr Digital /
--      Bank). FAILED / CANCELLED records nothing. A REVERSED payout voids that payment again (G/L reversed).
--      A posted PO whose bill is then paid only through Xendit gets Payment Method 'Xendit' on Posted Purchase Orders.
--   3. While a payout for a bill is going, the bill can't get a hand-recorded payment and can't be voided.
--   Test-mode payouts never count as paid (no real money).
--
-- Same XenditPayouts table, key, webhook (matches by reference) and _payroll_payout_record as the other payouts.
-- Kind 'VendorBill'. Needs the xendit-vendor-payout Edge Function (actions bill-send / bill-refresh) and
-- js/vendorSetup.js ?v=vendorbillxendit1.
--
-- Run AFTER supabase_purchase_order_xendit_payments.sql, supabase_purchase_order_paid_on_post.sql and
-- supabase_business_bill_xendit_payments.sql (replaces CK_XenditPayouts_Kind again, keeping every kind).
-- Safe to re-run. Ends with ONE result.

-- ---------------------------------------------------------------------------
-- 1. XenditPayouts: also holds vendor bill payments.

alter table public."XenditPayouts" add column if not exists "VendorBillNo" text;
alter table public."XenditPayouts" add column if not exists "VendorPaymentNo" text;   -- the VendorPayments row it made

alter table public."XenditPayouts" drop constraint if exists "CK_XenditPayouts_Kind";
alter table public."XenditPayouts"
  add constraint "CK_XenditPayouts_Kind" check (
    ("Kind" = 'Salary' and "RunID" is not null and "LineID" is not null)
    or "Kind" = 'Advance'
    or ("Kind" = 'Owner' and "OwnerAccountKey" is not null)
    or ("Kind" = 'Vendor' and "PONo" is not null and "VendorCode" is not null)
    or ("Kind" = 'Bill' and "BillID" is not null and "BillDueDate" is not null)
    or ("Kind" = 'VendorBill' and "VendorBillNo" is not null and "VendorCode" is not null));

-- One payout per bill going at a time (and one test). Paid / failed ones don't block the next part payment.
create unique index if not exists "UX_XenditPayouts_GoingVendorBill" on public."XenditPayouts" ("VendorBillNo", "IsTest")
  where "VendorBillNo" is not null and "Status" in ('Creating', 'ACCEPTED', 'REQUESTED');
create index if not exists "IX_XenditPayouts_VendorBill" on public."XenditPayouts" ("VendorBillNo", "CreatedAtUtc" desc)
  where "VendorBillNo" is not null;

-- ---------------------------------------------------------------------------
-- 2. Service-role helpers for the xendit-vendor-payout Edge Function (super user checked there).

-- The row for this payment. A new request id makes a new row (send = true). The same id again returns the existing
-- row: send = true only while it is stuck at 'Creating' (re-sent with the SAME Idempotency-key); otherwise
-- send = false and the Edge Function reports its status instead of paying again.
create or replace function public._vendor_bill_payout_prepare(
  p_request_id uuid,
  p_is_test boolean,
  p_sent_by text,
  p_bill_no text,
  p_amount numeric,
  p_note text
)
returns table(payout_id uuid, reference_id text, amount numeric, channel_code text, account_number text, account_name text,
              description text, email_to text, email_cc text, status text, is_new boolean, send boolean)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public."XenditPayouts"%rowtype;
  v_bill public."VendorBills"%rowtype;
  v_vendor record;
  v_amount numeric(18, 2) := round(coalesce(p_amount, 0), 2);
  v_balance numeric;
  v_desc text;
  v_cc text;
  v_email text;
  v_ref text;
begin
  if p_request_id is null then
    raise exception 'Missing request id - reload the page and try again.';
  end if;

  perform pg_advisory_xact_lock(hashtext('vendor-bill-payout'));

  select * into v_row from public."XenditPayouts" where "PayoutID" = p_request_id for update;
  if found then
    if v_row."Kind" <> 'VendorBill' then
      raise exception 'That request id belongs to another payout - reload the page and try again.';
    end if;
    select * into v_bill from public."VendorBills" where "BillNo" = v_row."VendorBillNo";
    return query select v_row."PayoutID", v_row."ReferenceID", v_row."Amount", v_row."ChannelCode", v_row."AccountNumber",
                        v_row."AccountName",
                        left('RS Pet Stop payment ' || coalesce(v_bill."PONo", v_row."VendorBillNo"), 100),
                        v_row."ReceiptEmailTo", v_row."ReceiptEmailCc", v_row."Status", false, v_row."Status" = 'Creating';
    return;
  end if;

  select * into v_bill from public."VendorBills" where "BillNo" = p_bill_no for update;
  if not found then
    raise exception 'Bill % not found.', p_bill_no;
  end if;
  if v_bill."IsVoid" then
    raise exception 'Bill % is void.', p_bill_no;
  end if;
  if v_amount <= 0 then
    raise exception 'Enter an amount above zero.';
  end if;

  select v_bill."Amount" - coalesce(sum(p."Amount"), 0) into v_balance
    from public."VendorPayments" p where p."BillNo" = p_bill_no and not p."IsVoid";
  if v_balance <= 0 then
    raise exception 'Bill % is already fully paid. If a payment on it is wrong (e.g. recorded as Online but nothing was sent), void that payment first.', p_bill_no;
  end if;
  if v_amount > v_balance then
    raise exception 'That is more than the bill''s balance (%).', to_char(v_balance, 'FM999,999,990.00');
  end if;

  if exists (select 1 from public."XenditPayouts" x
             where x."VendorBillNo" = p_bill_no and x."IsTest" = p_is_test and x."Status" in ('Creating', 'ACCEPTED', 'REQUESTED')) then
    raise exception 'A Xendit payment for bill % is already going - press Refresh Status.', p_bill_no;
  end if;

  select * into v_vendor from public."Vendors" where "VendorCode" = v_bill."VendorCode";
  if v_vendor."PayoutChannelCode" is null or v_vendor."PayoutAccountNumber" is null or v_vendor."PayoutAccountName" is null then
    raise exception '% has no Xendit payout account - add it under Xendit Payout Account above.', coalesce(v_vendor."Name", v_bill."VendorCode");
  end if;

  -- Xendit's emailed proof: to the vendor's Email, CC the records address (or the records address alone).
  select nullif(trim(ps."SettingValue"), '') into v_cc from public."PortalSettings" ps where ps."SettingKey" = 'XENDIT_PAYOUT_RECEIPT_CC';
  v_email := nullif(lower(trim(coalesce(v_vendor."Email", ''))), '');
  if v_email is not null and v_email !~ '^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$' then
    v_email := null;
  end if;

  v_desc := left('RS Pet Stop payment ' || coalesce(v_bill."PONo", p_bill_no), 100);
  v_ref := 'RSPS-PAY-VB-' || replace(p_request_id::text, '-', '');

  insert into public."XenditPayouts" ("PayoutID", "ReferenceID", "Kind", "VendorBillNo", "VendorCode", "PONo",
                                      "Username", "DisplayName", "Amount", "ChannelCode", "ChannelName", "AccountNumber", "AccountName",
                                      "IsTest", "SentBy", "Note", "ReceiptEmailTo", "ReceiptEmailCc")
  values (p_request_id, v_ref, 'VendorBill', p_bill_no, v_bill."VendorCode", v_bill."PONo",
          p_sent_by, left(coalesce(v_vendor."Name", v_bill."VendorCode"), 100), v_amount,
          v_vendor."PayoutChannelCode", v_vendor."PayoutChannelName", v_vendor."PayoutAccountNumber", v_vendor."PayoutAccountName",
          p_is_test, p_sent_by, left(nullif(trim(coalesce(p_note, '')), ''), 200),
          coalesce(v_email, v_cc), case when v_email is null then null else v_cc end);

  return query select p_request_id, v_ref, v_amount, v_vendor."PayoutChannelCode", v_vendor."PayoutAccountNumber",
                      v_vendor."PayoutAccountName", v_desc, coalesce(v_email, v_cc), case when v_email is null then null else v_cc end,
                      'Creating'::text, true, true;
end;
$$;

revoke all on function public._vendor_bill_payout_prepare(uuid, boolean, text, text, numeric, text) from public, anon, authenticated;
grant execute on function public._vendor_bill_payout_prepare(uuid, boolean, text, text, numeric, text) to service_role;

-- This vendor's bill payouts still waiting on Xendit (for "Refresh Status").
create or replace function public._vendor_bill_payouts_open(p_vendor_code text)
returns table(payout_id uuid, reference_id text, xendit_payout_id text, is_test boolean, status text, age_seconds numeric)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select "PayoutID", "ReferenceID", "XenditPayoutID", "IsTest", "Status", extract(epoch from now() - "CreatedAtUtc")::numeric
  from public."XenditPayouts"
  where "Kind" = 'VendorBill' and "VendorCode" = p_vendor_code and "Status" in ('Creating', 'ACCEPTED', 'REQUESTED');
$$;

revoke all on function public._vendor_bill_payouts_open(text) from public, anon, authenticated;
grant execute on function public._vendor_bill_payouts_open(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Page list: this vendor's bill payouts (account number masked to the last 4).

create or replace function public.admin_list_vendor_bill_xendit_payouts(
  p_admin_username text,
  p_admin_password text,
  p_vendor_code text,
  p_limit int default 50
)
returns table(payout_id uuid, reference_id text, bill_no text, po_no text, amount numeric, paid_to text, is_test boolean,
              status text, failure text, sent_by text, created_at timestamptz, paid_at timestamptz, note text, payment_no text)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  return query
    select x."PayoutID", x."ReferenceID", x."VendorBillNo", x."PONo", x."Amount",
           (coalesce(x."ChannelName", x."ChannelCode") || ' ••' || right(x."AccountNumber", 4) || ' (' || x."AccountName" || ')')::text,
           x."IsTest", x."Status", coalesce(x."FailureCode", x."Error")::text, coalesce(su."DisplayName", x."SentBy")::text,
           x."CreatedAtUtc", x."PaidAtUtc", x."Note", x."VendorPaymentNo"
    from public."XenditPayouts" x
    left join public."StaffUsers" su on su."Username" = x."SentBy"
    where x."Kind" = 'VendorBill' and x."VendorCode" = p_vendor_code
    order by x."CreatedAtUtc" desc
    limit least(greatest(coalesce(p_limit, 50), 1), 500);
end;
$$;

grant execute on function public.admin_list_vendor_bill_xendit_payouts(text, text, text, int) to anon;

-- ---------------------------------------------------------------------------
-- 4. SUCCEEDED -> record the vendor payment. REVERSED after that -> void it again.
--    A trigger, so it works whichever path saves the status (webhook, Refresh Status, Send's own answer).

create or replace function public._vendor_bill_payout_status_changed()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_paid_date date;
  v_payment_no text;
  v_balance numeric;
  v_gl bigint;
begin
  if new."Kind" <> 'VendorBill' or new."IsTest" or new."Status" is not distinct from old."Status" then
    return new;
  end if;

  -- Money arrived: one payment per payout.
  if new."Status" = 'SUCCEEDED' and new."VendorPaymentNo" is null then
    begin
      v_paid_date := (coalesce(new."PaidAtUtc", now()) at time zone 'Asia/Manila')::date;
      select b."Amount" - coalesce((select sum(p."Amount") from public."VendorPayments" p where p."BillNo" = b."BillNo" and not p."IsVoid"), 0)
        into v_balance
        from public."VendorBills" b where b."BillNo" = new."VendorBillNo";

      perform set_config('rsps.vendor_bill_xendit_record', '1', true);
      v_payment_no := public._create_vendor_payment(
        new."VendorCode", new."VendorBillNo", v_paid_date, new."Amount", 'Xendit', new."ReferenceID",
        left(concat_ws(' · ', 'Paid via Xendit to ' || coalesce(new."ChannelName", new."ChannelCode") || ' ••' || right(new."AccountNumber", 4),
                       new."Note"), 1000),
        new."SentBy");
      perform set_config('rsps.vendor_bill_xendit_record', '', true);
      new."VendorPaymentNo" := v_payment_no;

      -- A posted PO whose bill is now paid only through Xendit shows Payment Method 'Xendit' (e.g. PO-0126, posted as
      -- Online by mistake, its Online payment voided, then paid here).
      if new."PONo" is not null and not exists (
           select 1 from public."VendorPayments" p
           where p."BillNo" = new."VendorBillNo" and not p."IsVoid" and coalesce(p."Method", '') <> 'Xendit') then
        update public."PostedPurchaseOrders" set "PaymentMethod" = 'Xendit'
         where "PONo" = new."PONo" and "PaymentMethod" is distinct from 'Xendit';
      end if;
    exception when others then
      v_payment_no := null;
      new."VendorPaymentNo" := null;
      perform set_config('rsps.vendor_bill_xendit_record', '', true);
      -- Never lose Xendit's status over this: save it, and tell the super users to record the payment by hand.
      perform public._telegram_send_message(
        'Vendors: Xendit paid bill ' || new."VendorBillNo" || ' (' || coalesce(new."DisplayName", new."VendorCode") || ', PHP '
        || to_char(new."Amount", 'FM999,999,990.00') || ', ' || new."ReferenceID" || E'), but the payment could not be recorded: '
        || sqlerrm || E'\nRecord it on Vendors > Manage > Record Payment with Method Xendit.');
    end;

    if v_payment_no is not null then
      perform public._telegram_send_message(
        'Vendors: bill ' || new."VendorBillNo" || coalesce(' (' || new."PONo" || ')', '') || ' paid via Xendit - PHP '
        || to_char(new."Amount", 'FM999,999,990.00') || ' to ' || coalesce(new."DisplayName", new."VendorCode") || ', '
        || coalesce(new."ChannelName", new."ChannelCode") || ' ••' || right(new."AccountNumber", 4) || ' (' || new."AccountName" || ').'
        || case when coalesce(v_balance, 0) < new."Amount" then E'\nCHECK: the bill''s balance was only PHP '
                || to_char(coalesce(v_balance, 0), 'FM999,999,990.00') || ' - it may be paid twice.' else '' end);
    end if;
  end if;

  -- Reversed by the bank after it was paid: void the payment, the bill is owed again.
  if new."Status" = 'REVERSED' and old."Status" = 'SUCCEEDED' and new."VendorPaymentNo" is not null then
    update public."VendorPayments" set "IsVoid" = true
     where "PaymentNo" = new."VendorPaymentNo" and not "IsVoid"
     returning "GLTransactionNo" into v_gl;
    if v_gl is not null then
      perform public._gl_reverse(v_gl, (now() at time zone 'Asia/Manila')::date,
                                 'Void of payment ' || new."VendorPaymentNo" || ' (Xendit reversed)', 'Xendit');
    end if;
    perform public._telegram_send_message(
      'Vendors: the Xendit payment of bill ' || new."VendorBillNo" || ' (PHP ' || to_char(new."Amount", 'FM999,999,990.00')
      || E') was REVERSED - the money came back to Xendit and the bill is owed again.');
  end if;

  return new;
end;
$$;

drop trigger if exists "TR_XenditPayouts_VendorBillStatus" on public."XenditPayouts";
create trigger "TR_XenditPayouts_VendorBillStatus"
before update of "Status" on public."XenditPayouts"
for each row
when (new."Kind" = 'VendorBill')
execute function public._vendor_bill_payout_status_changed();

-- ---------------------------------------------------------------------------
-- 5. While a payout for a bill is going: no hand-recorded payment on it, and no voiding it.

create or replace function public._vendor_payment_xendit_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if coalesce(current_setting('rsps.vendor_bill_xendit_record', true), '') = '1' or new."BillNo" is null then
    return new;
  end if;
  if exists (select 1 from public."XenditPayouts" x
             where x."Kind" = 'VendorBill' and x."VendorBillNo" = new."BillNo" and not x."IsTest"
               and x."Status" in ('Creating', 'ACCEPTED', 'REQUESTED')) then
    raise exception 'Bill % has a Xendit payment going - wait for it (Refresh Status under Xendit Payments) before recording another payment.', new."BillNo";
  end if;
  return new;
end;
$$;

drop trigger if exists "TR_VendorPayments_XenditGuard" on public."VendorPayments";
create trigger "TR_VendorPayments_XenditGuard"
before insert on public."VendorPayments"
for each row execute function public._vendor_payment_xendit_guard();

create or replace function public._vendor_bill_void_xendit_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new."IsVoid" and not old."IsVoid" and exists (
       select 1 from public."XenditPayouts" x
       where x."Kind" = 'VendorBill' and x."VendorBillNo" = new."BillNo" and not x."IsTest"
         and x."Status" in ('Creating', 'ACCEPTED', 'REQUESTED')) then
    raise exception 'Bill % has a Xendit payment going, so it can''t be voided.', new."BillNo";
  end if;
  return new;
end;
$$;

drop trigger if exists "TR_VendorBills_XenditVoidGuard" on public."VendorBills";
create trigger "TR_VendorBills_XenditVoidGuard"
before update of "IsVoid" on public."VendorBills"
for each row execute function public._vendor_bill_void_xendit_guard();

notify pgrst, 'reload schema';

-- Check - one result.
select 'kind check' as section,
       case when pg_get_constraintdef((select oid from pg_constraint where conname = 'CK_XenditPayouts_Kind')) like '%VendorBill%'
             and pg_get_constraintdef((select oid from pg_constraint where conname = 'CK_XenditPayouts_Kind')) like '%''Bill''%'
             and pg_get_constraintdef((select oid from pg_constraint where conname = 'CK_XenditPayouts_Kind')) like '%Owner%'
            then 'VendorBill + all old kinds allowed' else 'MISSING' end as value
union all
select 'functions', case when to_regprocedure('public._vendor_bill_payout_prepare(uuid, boolean, text, text, numeric, text)') is not null
                           and to_regprocedure('public._vendor_bill_payouts_open(text)') is not null
                           and to_regprocedure('public.admin_list_vendor_bill_xendit_payouts(text, text, text, integer)') is not null
                          then 'ready' else 'MISSING' end
union all
select 'triggers', (select string_agg(tgname, ', ' order by tgname) from pg_trigger
                    where tgname in ('TR_XenditPayouts_VendorBillStatus', 'TR_VendorPayments_XenditGuard', 'TR_VendorBills_XenditVoidGuard'));
