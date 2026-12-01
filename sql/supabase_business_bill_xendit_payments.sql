-- Pay a Bills & Dues bill through Xendit (e.g. rent to the landlord's bank / GCash) - per "in the bills and dues we
-- also pay to example rent.. can we use xendit to pay that too?" ... "yes build it".
--
-- Same Payouts API, key, webhook and XenditPayouts table as salary / cash advance / owner / Purchase Order payouts
-- (Kind 'Bill', reference RSPS-PAY-BILL-...). Only for bills paid by transfer to an account - Meralco, water, BIR,
-- SSS etc. need a biller payment, which Xendit payouts can't do.
--
--   1. Bills & Dues > Edit Bill > Xendit Payout Account (super users): GCash / Maya / bank, account number, account
--      name, and the payee's email for Xendit's proof of payment. Every change sends a Telegram alert.
--   2. Pay > Pay via Xendit (super users): one period of one bill. The page makes one request id per payment; it is
--      the payout row's PayoutID and Xendit's Idempotency-key, so a double click or a retry can't pay twice. Only
--      one live payout per bill period can be going or paid.
--   3. When Xendit says SUCCEEDED (webhook or Refresh Status), the trigger below records the period as paid on
--      BusinessBillPayments (Method 'Xendit', Reference = RSPS-PAY-BILL-..., paid date = the day it arrived), and
--      logs the Expense Journal entry when an Expense Category was picked. FAILED / CANCELLED leaves it unpaid.
--      A REVERSED payout voids that payment again. Test-mode payouts never count as paid (no real money).
--   4. While a live payout for a period is going or paid, that period can't also be recorded by hand.
--
-- Run AFTER supabase_business_bills.sql and supabase_purchase_order_xendit_payments.sql (replaces the
-- CK_XenditPayouts_Kind check, keeping every kind). Safe to re-run. Needs the xendit-bill-payout Edge Function and
-- js/businessBills.js ?v=billxendit1. Ends with ONE result.

-- ---------------------------------------------------------------------------
-- 1. Payout account on each bill.

alter table public."BusinessBills" add column if not exists "PayoutChannelCode" text;
alter table public."BusinessBills" add column if not exists "PayoutChannelName" text;
alter table public."BusinessBills" add column if not exists "PayoutAccountNumber" text;
alter table public."BusinessBills" add column if not exists "PayoutAccountName" text;
alter table public."BusinessBills" add column if not exists "PayoutEmail" text;
alter table public."BusinessBills" add column if not exists "PayoutEmailCc" text;  -- extra CC(s) for this payee, comma-separated (2026-12-01)
alter table public."BusinessBills" add column if not exists "PayoutUpdatedBy" text;
alter table public."BusinessBills" add column if not exists "PayoutUpdatedAtUtc" timestamptz;

drop function if exists public.admin_get_business_bill_payout_account(text, text, uuid);

create or replace function public.admin_get_business_bill_payout_account(p_admin_username text, p_admin_password text, p_bill_id uuid)
returns table(channel_code text, channel_name text, account_number text, account_name text, email text, email_cc text,
              updated_by text, updated_at timestamptz)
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
    select b."PayoutChannelCode", b."PayoutChannelName", b."PayoutAccountNumber", b."PayoutAccountName", b."PayoutEmail",
           b."PayoutEmailCc", b."PayoutUpdatedBy", b."PayoutUpdatedAtUtc"
    from public."BusinessBills" b where b."BillID" = p_bill_id;
end;
$$;

grant execute on function public.admin_get_business_bill_payout_account(text, text, uuid) to anon;

-- All blank = remove the account. Same checks as the vendor payout account (admin_set_vendor_payout_account).
-- p_email_cc: extra CC(s) for this payee's proof of payment, comma-separated (on top of XENDIT_PAYOUT_RECEIPT_CC).
drop function if exists public.admin_set_business_bill_payout_account(text, text, uuid, text, text, text, text, text);

create or replace function public.admin_set_business_bill_payout_account(
  p_admin_username text,
  p_admin_password text,
  p_bill_id uuid,
  p_channel_code text,
  p_channel_name text,
  p_account_number text,
  p_account_name text,
  p_email text,
  p_email_cc text default null
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code text := upper(nullif(trim(coalesce(p_channel_code, '')), ''));
  v_number text := nullif(regexp_replace(coalesce(p_account_number, ''), '[\s-]', '', 'g'), '');
  v_name text := nullif(left(regexp_replace(trim(coalesce(p_account_name, '')), '\s+', ' ', 'g'), 100), '');
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_cc text;
  v_bad text;
  v_channel_name text;
  v_old record;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Only a super user can change a bill''s payout account.'::text;
    return;
  end if;

  -- CC list: split on commas / semicolons / spaces, lower-case, no repeats.
  select string_agg(distinct e, ', '), min(e) filter (where e !~ '^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$')
    into v_cc, v_bad
    from (select lower(trim(x)) as e from regexp_split_to_table(coalesce(p_email_cc, ''), '[,;\s]+') as x) t
   where e <> '';
  if v_bad is not null then
    return query select false, ('The CC email "' || v_bad || '" doesn''t look right.')::text;
    return;
  end if;

  select b."Name", b."PayoutChannelCode", b."PayoutChannelName", b."PayoutAccountNumber", b."PayoutAccountName", b."PayoutEmail",
         b."PayoutEmailCc"
    into v_old
    from public."BusinessBills" b where b."BillID" = p_bill_id
    for update;
  if not found then
    return query select false, 'Bill not found.'::text;
    return;
  end if;

  if v_code is not null or v_number is not null or v_name is not null then
    if v_code is null or v_number is null or v_name is null then
      return query select false, 'Pick where to pay, and enter the account number and the account name.'::text;
      return;
    end if;
    if v_code !~ '^[A-Z0-9_]{3,40}$' then
      return query select false, 'Unknown payout channel.'::text;
      return;
    end if;
    if v_code in ('PH_GCASH', 'PH_PAYMAYA', 'PH_GRABPAY', 'PH_SHOPEEPAY') then
      v_number := regexp_replace(v_number, '^(\+?63)', '0');
      if v_number !~ '^09[0-9]{9}$' then
        return query select false, 'Enter the 11-digit mobile number of the wallet, e.g. 09171234567.'::text;
        return;
      end if;
    elsif v_number !~ '^[0-9]{6,20}$' then
      return query select false, 'A bank account number is 6 to 20 digits.'::text;
      return;
    end if;
  else
    v_email := null;
    v_cc := null;
  end if;

  if v_email is not null and v_email !~ '^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$' then
    return query select false, 'That email doesn''t look right.'::text;
    return;
  end if;

  v_channel_name := case when v_code is null then null else coalesce(nullif(left(trim(coalesce(p_channel_name, '')), 120), ''), v_code) end;

  if v_old."PayoutChannelCode" is not distinct from v_code
     and v_old."PayoutAccountNumber" is not distinct from v_number
     and v_old."PayoutAccountName" is not distinct from v_name
     and v_old."PayoutEmail" is not distinct from v_email
     and v_old."PayoutEmailCc" is not distinct from v_cc then
    return query select true, 'No change.'::text;
    return;
  end if;

  update public."BusinessBills"
     set "PayoutChannelCode" = v_code,
         "PayoutChannelName" = v_channel_name,
         "PayoutAccountNumber" = v_number,
         "PayoutAccountName" = v_name,
         "PayoutEmail" = v_email,
         "PayoutEmailCc" = v_cc,
         "PayoutUpdatedBy" = p_admin_username,
         "PayoutUpdatedAtUtc" = now()
   where "BillID" = p_bill_id;

  -- Only the account itself is alerted (an email-only change isn't where money goes).
  if v_old."PayoutChannelCode" is distinct from v_code
     or v_old."PayoutAccountNumber" is distinct from v_number
     or v_old."PayoutAccountName" is distinct from v_name then
    perform public._telegram_send_message(
      'Bills & Dues: ' || p_admin_username || ' changed the Xendit payout account of ' || coalesce(v_old."Name", 'a bill') || E'.\n'
      || 'Was: ' || case when v_old."PayoutChannelCode" is null then 'none'
                         else coalesce(v_old."PayoutChannelName", v_old."PayoutChannelCode") || ' ••' || right(coalesce(v_old."PayoutAccountNumber", ''), 4)
                              || ' (' || coalesce(v_old."PayoutAccountName", '') || ')' end || E'\n'
      || 'Now: ' || case when v_code is null then 'none'
                         else v_channel_name || ' ••' || right(v_number, 4) || ' (' || v_name || ')' end || E'\n'
      || 'Xendit payments of this bill go to this account.');
  end if;

  return query select true, case when v_code is null then 'Payout account removed.' else 'Payout account saved.' end::text;
end;
$$;

grant execute on function public.admin_set_business_bill_payout_account(text, text, uuid, text, text, text, text, text, text) to anon;

-- ---------------------------------------------------------------------------
-- 2. XenditPayouts: also holds bill payments.

alter table public."XenditPayouts" add column if not exists "BillID" uuid;
alter table public."XenditPayouts" add column if not exists "BillDueDate" date;
alter table public."XenditPayouts" add column if not exists "BillExpenseCategory" text;
alter table public."XenditPayouts" add column if not exists "BillPaymentID" uuid;   -- the BusinessBillPayments row it made

alter table public."XenditPayouts" drop constraint if exists "CK_XenditPayouts_Kind";
alter table public."XenditPayouts"
  add constraint "CK_XenditPayouts_Kind" check (
    ("Kind" = 'Salary' and "RunID" is not null and "LineID" is not null)
    or "Kind" = 'Advance'
    or ("Kind" = 'Owner' and "OwnerAccountKey" is not null)
    or ("Kind" = 'Vendor' and "PONo" is not null and "VendorCode" is not null)
    or ("Kind" = 'Bill' and "BillID" is not null and "BillDueDate" is not null));

-- One live payout per bill period going or paid (and one test). A failed / cancelled one doesn't count.
create unique index if not exists "UX_XenditPayouts_ActiveBillPeriod" on public."XenditPayouts" ("BillID", "BillDueDate", "IsTest")
  where "BillID" is not null and "Status" not in ('FAILED', 'CANCELLED', 'REVERSED', 'Error');
create index if not exists "IX_XenditPayouts_Bill" on public."XenditPayouts" ("BillID", "CreatedAtUtc" desc) where "BillID" is not null;

-- ---------------------------------------------------------------------------
-- 3. Service-role helpers for the xendit-bill-payout Edge Function.

-- The row for this payment request. A new request id makes a new row (send = true). The same id again returns the
-- existing row: send = true only while it is stuck at 'Creating' (re-sent with the SAME Idempotency-key);
-- otherwise send = false and the Edge Function reports its status instead of paying again.
create or replace function public._bill_payout_prepare(
  p_request_id uuid,
  p_is_test boolean,
  p_sent_by text,
  p_bill_id uuid,
  p_due_date date,
  p_amount numeric,
  p_expense_category text,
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
  v_bill public."BusinessBills"%rowtype;
  v_amount numeric(18, 2) := round(coalesce(p_amount, 0), 2);
  v_desc text;
  v_cc text;
  v_email text;
  v_ref text;
begin
  if p_request_id is null then
    raise exception 'Missing request id - reload the page and try again.';
  end if;

  perform pg_advisory_xact_lock(hashtext('bill-payout'));

  select * into v_row from public."XenditPayouts" where "PayoutID" = p_request_id for update;
  if found then
    if v_row."Kind" <> 'Bill' then
      raise exception 'That request id belongs to another payout - reload the page and try again.';
    end if;
    select * into v_bill from public."BusinessBills" where "BillID" = v_row."BillID";
    return query select v_row."PayoutID", v_row."ReferenceID", v_row."Amount", v_row."ChannelCode", v_row."AccountNumber",
                        v_row."AccountName",
                        left('RS Pet Stop ' || coalesce(v_bill."Name", 'bill') || ' - due ' || to_char(v_row."BillDueDate", 'Mon DD, YYYY'), 100),
                        v_row."ReceiptEmailTo", v_row."ReceiptEmailCc", v_row."Status", false, v_row."Status" = 'Creating';
    return;
  end if;

  select * into v_bill from public."BusinessBills" where "BillID" = p_bill_id;
  if not found then
    raise exception 'Bill not found.';
  end if;
  if not v_bill."IsActive" then
    raise exception '% is inactive - make it active first.', v_bill."Name";
  end if;
  if p_due_date is null then
    raise exception 'Pick the due date this payment is for.';
  end if;
  if v_amount <= 0 then
    raise exception 'Enter an amount above zero.';
  end if;
  if v_bill."PayoutChannelCode" is null or v_bill."PayoutAccountNumber" is null or v_bill."PayoutAccountName" is null then
    raise exception '% has no Xendit payout account - add it on Edit Bill.', v_bill."Name";
  end if;
  if exists (select 1 from public."BusinessBillPayments" p
             where p."BillID" = p_bill_id and p."DueDate" = p_due_date and not p."IsVoid") then
    raise exception '% due % is already recorded as paid.', v_bill."Name", to_char(p_due_date, 'Mon DD, YYYY');
  end if;
  if exists (select 1 from public."XenditPayouts" x
             where x."BillID" = p_bill_id and x."BillDueDate" = p_due_date and x."IsTest" = p_is_test
               and x."Status" not in ('FAILED', 'CANCELLED', 'REVERSED', 'Error')) then
    raise exception 'A Xendit payment for % due % is already going or paid - see Xendit Payments below.',
      v_bill."Name", to_char(p_due_date, 'Mon DD, YYYY');
  end if;

  -- Xendit's emailed proof: to the payee's email, CC this bill's own CC(s) + the records address (or, with no payee
  -- email, to all of those).
  select nullif(trim(ps."SettingValue"), '') into v_cc from public."PortalSettings" ps where ps."SettingKey" = 'XENDIT_PAYOUT_RECEIPT_CC';
  v_cc := nullif(concat_ws(', ', nullif(trim(coalesce(v_bill."PayoutEmailCc", '')), ''), v_cc), '');
  v_email := nullif(lower(trim(coalesce(v_bill."PayoutEmail", ''))), '');

  v_desc := left('RS Pet Stop ' || v_bill."Name" || ' - due ' || to_char(p_due_date, 'Mon DD, YYYY'), 100);
  v_ref := 'RSPS-PAY-BILL-' || replace(p_request_id::text, '-', '');

  insert into public."XenditPayouts" ("PayoutID", "ReferenceID", "Kind", "BillID", "BillDueDate", "BillExpenseCategory",
                                      "Username", "DisplayName", "Amount", "ChannelCode", "ChannelName", "AccountNumber", "AccountName",
                                      "IsTest", "SentBy", "Note", "ReceiptEmailTo", "ReceiptEmailCc")
  values (p_request_id, v_ref, 'Bill', p_bill_id, p_due_date, nullif(trim(coalesce(p_expense_category, '')), ''),
          p_sent_by, left(v_bill."Name", 100), v_amount,
          v_bill."PayoutChannelCode", v_bill."PayoutChannelName", v_bill."PayoutAccountNumber", v_bill."PayoutAccountName",
          p_is_test, p_sent_by, left(nullif(trim(coalesce(p_note, '')), ''), 200),
          coalesce(v_email, v_cc), case when v_email is null then null else v_cc end);

  return query select p_request_id, v_ref, v_amount, v_bill."PayoutChannelCode", v_bill."PayoutAccountNumber",
                      v_bill."PayoutAccountName", v_desc, coalesce(v_email, v_cc), case when v_email is null then null else v_cc end,
                      'Creating'::text, true, true;
end;
$$;

revoke all on function public._bill_payout_prepare(uuid, boolean, text, uuid, date, numeric, text, text) from public, anon, authenticated;
grant execute on function public._bill_payout_prepare(uuid, boolean, text, uuid, date, numeric, text, text) to service_role;

-- Bill payouts still waiting on Xendit (for "Refresh Status").
create or replace function public._bill_payouts_open()
returns table(payout_id uuid, reference_id text, xendit_payout_id text, is_test boolean, status text, age_seconds numeric)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select "PayoutID", "ReferenceID", "XenditPayoutID", "IsTest", "Status", extract(epoch from now() - "CreatedAtUtc")::numeric
  from public."XenditPayouts"
  where "Kind" = 'Bill' and "Status" in ('Creating', 'ACCEPTED', 'REQUESTED');
$$;

revoke all on function public._bill_payouts_open() from public, anon, authenticated;
grant execute on function public._bill_payouts_open() to service_role;

-- ---------------------------------------------------------------------------
-- 4. Page list: recent bill payouts (account number masked to the last 4).

create or replace function public.admin_list_business_bill_xendit_payouts(
  p_admin_username text,
  p_admin_password text,
  p_bill_id uuid default null,
  p_limit int default 50
)
returns table(payout_id uuid, reference_id text, bill_id uuid, bill_name text, due_date date, amount numeric,
              paid_to text, is_test boolean, status text, failure text, sent_by text, created_at timestamptz,
              paid_at timestamptz, note text, payment_id uuid, xendit_payout_id text)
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
    select x."PayoutID", x."ReferenceID", x."BillID", coalesce(b."Name", x."DisplayName")::text, x."BillDueDate", x."Amount",
           (coalesce(x."ChannelName", x."ChannelCode") || ' ••' || right(x."AccountNumber", 4) || ' (' || x."AccountName" || ')')::text,
           x."IsTest", x."Status", coalesce(x."FailureCode", x."Error")::text, coalesce(su."DisplayName", x."SentBy")::text,
           x."CreatedAtUtc", x."PaidAtUtc", x."Note", x."BillPaymentID", x."XenditPayoutID"
    from public."XenditPayouts" x
    left join public."BusinessBills" b on b."BillID" = x."BillID"
    left join public."StaffUsers" su on su."Username" = x."SentBy"
    where x."Kind" = 'Bill' and (p_bill_id is null or x."BillID" = p_bill_id)
    order by x."CreatedAtUtc" desc
    limit least(greatest(coalesce(p_limit, 50), 1), 500);
end;
$$;

grant execute on function public.admin_list_business_bill_xendit_payouts(text, text, uuid, int) to anon;

-- ---------------------------------------------------------------------------
-- 5. SUCCEEDED -> record the period as paid. REVERSED after that -> void it again.
--    A trigger, so it works whichever path saves the status (webhook, Refresh Status, Send's own answer).

create or replace function public._bill_payout_status_changed()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_bill public."BusinessBills"%rowtype;
  v_paid_date date;
  v_entry uuid;
  v_receipt text;
  v_payment uuid;
  v_already boolean;
  v_entry_old uuid;
begin
  if new."Kind" <> 'Bill' or new."IsTest" or new."Status" is not distinct from old."Status" then
    return new;
  end if;

  select * into v_bill from public."BusinessBills" where "BillID" = new."BillID";

  -- Money arrived: one payment row per payout.
  if new."Status" = 'SUCCEEDED' and new."BillPaymentID" is null then
    begin
      v_paid_date := (coalesce(new."PaidAtUtc", now()) at time zone 'Asia/Manila')::date;
      select exists (select 1 from public."BusinessBillPayments" p
                     where p."BillID" = new."BillID" and p."DueDate" = new."BillDueDate" and not p."IsVoid") into v_already;

      if new."BillExpenseCategory" is not null then
        v_receipt := 'EXP-' || lpad(nextval('public."ExpenseJournalReceiptNoSeq"')::text, 9, '0');
        insert into public."ExpenseJournalEntries" ("ReceiptNo", "EntryDate", "ExpenseCategory", "Description", "Amount", "Warehouse", "CreatedBy")
        values (v_receipt, v_paid_date, new."BillExpenseCategory",
                coalesce(v_bill."Name", new."DisplayName") || ' - due ' || to_char(new."BillDueDate", 'Mon DD, YYYY') || ' (Xendit ' || new."ReferenceID" || ')',
                new."Amount", nullif(trim(coalesce(v_bill."Warehouse", '')), ''), new."SentBy")
        returning "EntryID" into v_entry;
      end if;

      perform set_config('rsps.bill_xendit_record', '1', true);
      insert into public."BusinessBillPayments"
        ("BillID", "DueDate", "PaidDate", "Amount", "Method", "ReferenceNo", "Notes", "ExpenseJournalEntryID", "PaidBy", "CreatedBy")
      values (new."BillID", new."BillDueDate", v_paid_date, new."Amount", 'Xendit', new."ReferenceID",
              left(concat_ws(' · ', 'Paid via Xendit to ' || coalesce(new."ChannelName", new."ChannelCode") || ' ••' || right(new."AccountNumber", 4),
                             new."Note"), 1000),
              v_entry, 'Business', new."SentBy")
      returning "PaymentID" into v_payment;
      perform set_config('rsps.bill_xendit_record', '', true);

      new."BillPaymentID" := v_payment;
    exception when others then
      v_payment := null;
      new."BillPaymentID" := null;
      -- Never lose Xendit's status over this: save it, and tell the super users to record the payment by hand.
      perform set_config('rsps.bill_xendit_record', '', true);
      perform public._telegram_send_message(
        'Bills & Dues: Xendit paid ' || coalesce(v_bill."Name", new."DisplayName") || ' due ' || to_char(new."BillDueDate", 'Mon DD, YYYY')
        || ' (PHP ' || to_char(new."Amount", 'FM999,999,990.00') || ', ' || new."ReferenceID" || E'), but the payment could not be recorded: '
        || sqlerrm || E'\nRecord it on Bills & Dues > Pay with Method Xendit.');
    end;

    if v_payment is not null then
      perform public._telegram_send_message(
        'Bills & Dues: ' || coalesce(v_bill."Name", new."DisplayName") || ' due ' || to_char(new."BillDueDate", 'Mon DD, YYYY')
        || ' paid via Xendit - PHP ' || to_char(new."Amount", 'FM999,999,990.00') || ' to '
        || coalesce(new."ChannelName", new."ChannelCode") || ' ••' || right(new."AccountNumber", 4) || ' (' || new."AccountName" || ').'
        || case when v_already then E'\nCHECK: this period was already recorded as paid another way - it may be paid twice.' else '' end);
    end if;
  end if;

  -- Reversed by the bank after it was paid: the period goes back to unpaid.
  if new."Status" = 'REVERSED' and old."Status" = 'SUCCEEDED' and new."BillPaymentID" is not null then
    update public."BusinessBillPayments" set "IsVoid" = true
     where "PaymentID" = new."BillPaymentID" and not "IsVoid"
     returning "ExpenseJournalEntryID" into v_entry_old;
    if v_entry_old is not null then
      delete from public."ExpenseJournalEntries" where "EntryID" = v_entry_old;
    end if;
    perform public._telegram_send_message(
      'Bills & Dues: the Xendit payment of ' || coalesce(v_bill."Name", new."DisplayName") || ' due ' || to_char(new."BillDueDate", 'Mon DD, YYYY')
      || ' (PHP ' || to_char(new."Amount", 'FM999,999,990.00') || E') was REVERSED - the money came back to Xendit and the period is unpaid again.');
  end if;

  return new;
end;
$$;

drop trigger if exists "TR_XenditPayouts_BillStatus" on public."XenditPayouts";
create trigger "TR_XenditPayouts_BillStatus"
before update of "Status" on public."XenditPayouts"
for each row
when (new."Kind" = 'Bill')
execute function public._bill_payout_status_changed();

-- ---------------------------------------------------------------------------
-- 6. No recording a period by hand while a live Xendit payment for it is going or paid.

create or replace function public._business_bill_payment_xendit_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if coalesce(current_setting('rsps.bill_xendit_record', true), '') = '1' then
    return new;
  end if;
  -- Going: blocked. Paid: blocked while its recorded payment stands (voided by hand, or never recorded because
  -- the trigger failed and Telegram said to record it by hand = may be recorded now).
  if exists (select 1 from public."XenditPayouts" x
             left join public."BusinessBillPayments" p on p."PaymentID" = x."BillPaymentID"
             where x."Kind" = 'Bill' and x."BillID" = new."BillID" and x."BillDueDate" = new."DueDate" and not x."IsTest"
               and (x."Status" in ('Creating', 'ACCEPTED', 'REQUESTED')
                    or (x."Status" = 'SUCCEEDED' and p."PaymentID" is not null and not p."IsVoid"))) then
    raise exception 'This period has a Xendit payment going or paid - see Xendit Payments on Bills & Dues (Stop it there first if it should be paid another way).';
  end if;
  return new;
end;
$$;

drop trigger if exists "TR_BusinessBillPayments_XenditGuard" on public."BusinessBillPayments";
create trigger "TR_BusinessBillPayments_XenditGuard"
before insert on public."BusinessBillPayments"
for each row execute function public._business_bill_payment_xendit_guard();

notify pgrst, 'reload schema';

-- Check - one result.
select 'kind check' as section,
       case when pg_get_constraintdef((select oid from pg_constraint where conname = 'CK_XenditPayouts_Kind')) like '%Bill%'
             and pg_get_constraintdef((select oid from pg_constraint where conname = 'CK_XenditPayouts_Kind')) like '%Vendor%'
            then 'Bill + Vendor allowed' else 'MISSING' end as value
union all
select 'functions', case when to_regprocedure('public._bill_payout_prepare(uuid, boolean, text, uuid, date, numeric, text, text)') is not null
                           and to_regprocedure('public._bill_payouts_open()') is not null
                           and to_regprocedure('public.admin_set_business_bill_payout_account(text, text, uuid, text, text, text, text, text, text)') is not null
                           and to_regprocedure('public.admin_list_business_bill_xendit_payouts(text, text, uuid, integer)') is not null
                          then 'ready' else 'MISSING' end
union all
select 'triggers', (select string_agg(tgname, ', ' order by tgname) from pg_trigger
                    where tgname in ('TR_XenditPayouts_BillStatus', 'TR_BusinessBillPayments_XenditGuard'));
