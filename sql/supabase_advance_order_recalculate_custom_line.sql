-- Advance Orders: "Recalculate" a custom aquarium / stand line - per "i want to change description or
-- recalculate the new custom aquarium... the item need to change but its the same item custom aquarium and need
-- recomputation" / "the description only then we will be adding new line for Service 150 pesos + the gap of the
-- changed order. make sure that the description of services will be very informative".
--
-- staff_recalculate_advance_order_line(p_no, p_line_no, p_new_description, p_new_amount, p_build_note, ...):
--   1. The line keeps its item, quantity and price - only its Description becomes the new build (kept through
--      the POS push by AdvanceOrderLineOverrides, same as Change Item). The makers see the new spec.
--   2. The charge = P150 order-change fee + the price gap (new build price - current build price). The current
--      build price is the line's Net Amount, or the last Recalculate's new price if it was recalculated before
--      (so a second change only charges the gap from the last one).
--   3. The charge goes on a NEW linked COD add-on order as one SERVICES line with a full description (what
--      changed, old/new price, fee + gap) - same as + Add COD Items (staff_create_advance_order_cod_addon).
--      Not on the advance order itself: the POS owns its Net Amount / Balance and POS Pay In Full collects its
--      own balance, so a line added there would never be collected.
--      Charge 0 or less (the new build is P150+ cheaper) -> no COD order; the reply says what the customer is
--      owed, to be refunded by hand.
--   Delivery / pickup of the COD order: the advance order's delivery stop address (else its customer address),
--   Pickup when there's no address - same defaults as the Add COD Items dialog.
--   Same rules as Change Item: Super User / Sales User / Production Manager, before To Ship, ITEM lines only.
--   Logged in AdvanceOrderLineRecalcs (+ OrderLineVariantChanges for the "Changed" badge).
--
-- Run AFTER supabase_advance_order_cod_addon.sql, supabase_advance_order_change_item_production_manager.sql
-- and supabase_advance_order_exchange.sql. Safe to re-run. Needs js/onlineOrders.js ?v=advrecalc1.

set lock_timeout = '10s';

create table if not exists public."AdvanceOrderLineRecalcs" (
  "Id" bigserial primary key,
  "TransactionNo" varchar(100) not null,
  "LineNo" text not null,
  "OldDescription" text,
  "NewDescription" text not null,
  "OldAmount" numeric(18, 2) not null,       -- the build price before (line Net Amount or the last recalc's)
  "NewAmount" numeric(18, 2) not null,       -- the calculator's price for the new build (whole line)
  "Fee" numeric(18, 2) not null,
  "Charge" numeric(18, 2) not null,          -- Fee + (NewAmount - OldAmount); <= 0 = nothing charged
  "BuildNote" text,                          -- the calculator's full build sheet (+ drawing link)
  "AddOnOrderID" text,                       -- the COD add-on order the charge went on
  "ClientKey" text not null unique,          -- one per click, so a retry can't charge twice
  "CreatedBy" text not null,
  "CreatedAtUtc" timestamptz not null default now()
);

create index if not exists "IX_AdvanceOrderLineRecalcs_Line" on public."AdvanceOrderLineRecalcs" ("TransactionNo", "LineNo");

alter table public."AdvanceOrderLineRecalcs" enable row level security;   -- no policies: RPCs only
revoke all on public."AdvanceOrderLineRecalcs" from anon, authenticated;

-- The order-change service fee (pesos). Change it here.
create or replace function public._advance_order_change_fee()
returns numeric
language sql
immutable
as $$ select 150::numeric $$;

-- ============================================================================
-- 1. Preview (what the confirm prompt shows)
-- ============================================================================
drop function if exists public.staff_get_advance_order_line_build_price(text, text, text, text);

create or replace function public.staff_get_advance_order_line_build_price(
  p_admin_username text,
  p_admin_password text,
  p_no text,
  p_line_no text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_line public."AdvanceOrderLines";
  v_last numeric;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password)
     or not public._can_change_advance_order_line_item(p_admin_username) then
    raise exception 'Only a Super User, Sales User or Production Manager can recalculate an advance order line.';
  end if;
  select * into v_line from public."AdvanceOrderLines" where "TransactionNo" = p_no and "LineNo" = p_line_no;
  if not found then
    raise exception 'Line % is no longer on advance order % - close and reopen the order.', p_line_no, p_no;
  end if;
  select r."NewAmount" into v_last from public."AdvanceOrderLineRecalcs" r
  where r."TransactionNo" = p_no and r."LineNo" = p_line_no order by r."Id" desc limit 1;
  return jsonb_build_object(
    'current_amount', coalesce(v_last, v_line."NetAmount", 0),
    'recalculated_before', v_last is not null,
    'quantity', v_line."Quantity",
    'fee', public._advance_order_change_fee());
end;
$$;

grant execute on function public.staff_get_advance_order_line_build_price(text, text, text, text) to anon;

-- ============================================================================
-- 2. Recalculate
-- ============================================================================
drop function if exists public.staff_recalculate_advance_order_line(text, text, text, text, text, numeric, text, text);

create or replace function public.staff_recalculate_advance_order_line(
  p_admin_username text,
  p_admin_password text,
  p_no text,
  p_line_no text,
  p_new_description text,     -- the calculator's line name(s), e.g. "Custom Aquarium (24x12x14in, 8mm)"
  p_new_amount numeric,       -- the calculator's price for the whole line (all units)
  p_build_note text,          -- the calculator's build sheet
  p_client_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '30000'
set lock_timeout = '10000'
as $$
declare
  v_no text := trim(coalesce(p_no, ''));
  v_key text := nullif(trim(coalesce(p_client_key, '')), '');
  v_new_desc text := nullif(trim(coalesce(p_new_description, '')), '');
  v_done public."AdvanceOrderLineRecalcs";
  v_advance public."AdvanceOrders"%rowtype;
  v_line public."AdvanceOrderLines";
  v_ov public."AdvanceOrderLineOverrides";
  v_has_ov boolean;
  v_variation text;
  v_old_amount numeric(18, 2);
  v_new_amount numeric(18, 2) := round(coalesce(p_new_amount, -1), 2);
  v_fee numeric(18, 2) := public._advance_order_change_fee();
  v_gap numeric(18, 2);
  v_charge numeric(18, 2);
  v_sealant text;
  v_by text;
  v_service record;
  v_service_desc text;
  v_stop record;
  v_address text;
  v_phone text;
  v_addon jsonb;
  v_order_id text;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password)
     or not public._can_change_advance_order_line_item(p_admin_username) then
    raise exception 'Only a Super User, Sales User or Production Manager can recalculate an advance order line.';
  end if;
  if v_key is null then
    raise exception 'Close the calculator and try again.';
  end if;

  -- A retry of the same click: just say what was done.
  select * into v_done from public."AdvanceOrderLineRecalcs" where "ClientKey" = v_key;
  if found then
    return jsonb_build_object('old_description', v_done."OldDescription", 'new_description', v_done."NewDescription",
      'old_amount', v_done."OldAmount", 'new_amount', v_done."NewAmount", 'fee', v_done."Fee",
      'gap', v_done."NewAmount" - v_done."OldAmount", 'charge', v_done."Charge", 'order_id', v_done."AddOnOrderID");
  end if;

  if v_new_desc is null then
    raise exception 'The new build has no description - press Calculate in the calculator.';
  end if;
  if v_new_amount < 0 then
    raise exception 'The new build has no price - press Calculate in the calculator.';
  end if;

  begin
    select * into v_advance from public."AdvanceOrders" where "TransactionNo" = v_no for update;
  exception when lock_not_available then
    raise exception 'Advance order % is busy. Wait a moment and try again.', v_no;
  end;
  if v_advance."TransactionNo" is null then
    raise exception 'Advance order % not found.', v_no;
  end if;
  if v_advance."IsVoid" is true then
    raise exception 'Advance order % was voided.', v_no;
  end if;
  if exists (select 1 from public."AdvanceOrderProduction" p where p."TransactionNo" = v_no and p."ToShipAtUtc" is not null) then
    raise exception 'Advance order % is already at To Ship or later - Undo Stage back before To Ship first, then recalculate.', v_no;
  end if;

  select * into v_line from public."AdvanceOrderLines" where "TransactionNo" = v_no and "LineNo" = p_line_no for update;
  if not found then
    raise exception 'Line % is no longer on advance order % - close and reopen the order.', p_line_no, v_no;
  end if;
  if upper(coalesce(v_line."Type", '')) <> 'ITEM' then
    raise exception 'Only item lines can be recalculated.';
  end if;

  -- The sealant colour isn't a calculator field - keep it from the old description.
  if v_new_desc !~* 'sealant' then
    v_sealant := substring(coalesce(v_line."Description", '') from '(?i)(?:black|clear|white)[[:space:]]+sealant');
    if v_sealant is not null then
      v_new_desc := v_new_desc || ' | ' || v_sealant;
    end if;
  end if;
  v_new_desc := left(v_new_desc, 500);
  if v_new_desc = trim(coalesce(v_line."Description", '')) then
    raise exception 'The line already says exactly that.';
  end if;

  select r."NewAmount" into v_old_amount from public."AdvanceOrderLineRecalcs" r
  where r."TransactionNo" = v_no and r."LineNo" = p_line_no order by r."Id" desc limit 1;
  v_old_amount := coalesce(v_old_amount, v_line."NetAmount", 0);
  v_gap := v_new_amount - v_old_amount;
  v_charge := v_fee + v_gap;

  -- ---- 1. The line's description (variant, quantity and price untouched).
  v_variation := coalesce(nullif(trim(v_line."VariationId"), ''), '');
  select * into v_ov from public."AdvanceOrderLineOverrides" where "TransactionNo" = v_no and "LineNo" = p_line_no;
  v_has_ov := found;
  if p_line_no like '%-X%' then
    null;   -- a portal line: the POS never sends it, so no override is needed
  elsif v_has_ov then
    update public."AdvanceOrderLineOverrides"
       set "Description" = v_new_desc, "ChangedBy" = p_admin_username, "ChangedAtUtc" = now()
     where "TransactionNo" = v_no and "LineNo" = p_line_no;
  else
    insert into public."AdvanceOrderLineOverrides"
      ("TransactionNo", "LineNo", "PosVariationId", "VariationId", "Description", "ChangedBy", "ChangedAtUtc")
    values (v_no, p_line_no, nullif(v_variation, ''), v_variation, v_new_desc, p_admin_username, now());
  end if;

  update public."AdvanceOrderLines" set "Description" = v_new_desc
   where "TransactionNo" = v_no and "LineNo" = p_line_no;

  insert into public."OrderLineVariantChanges"
    ("OrderKind", "OrderNo", "LineNo", "OldVariationId", "OldDescription", "NewVariationId", "NewDescription", "ChangedBy")
  values ('Advance', v_no, p_line_no, nullif(v_variation, ''), v_line."Description", coalesce(nullif(v_variation, ''), '-'),
          left('Recalculated: ' || v_new_desc || ' (build ' || to_char(v_old_amount, 'FM999,999,990.00') || ' -> '
               || to_char(v_new_amount, 'FM999,999,990.00') || ')', 1000),
          p_admin_username);

  -- ---- 2. The charge: one SERVICES line on a linked COD add-on order.
  if v_charge > 0 then
    select * into v_service from public._order_line_variant_candidates() c
     where upper(c.item_code) = 'SERVICES' or upper(c.main_item_code) = 'SERVICES'
     order by (upper(c.item_code) = 'SERVICES') desc limit 1;
    if not found then
      raise exception 'The SERVICES item isn''t set up as a product - add it on Item Setup first.';
    end if;

    select coalesce(nullif(trim("DisplayName"), ''), "Username") into v_by
      from public."StaffUsers" where "Username" = p_admin_username;
    v_service_desc := format(
      'ORDER CHANGE SERVICE - Advance order %s, line %s. Change fee P%s %s price difference P%s = P%s. '
      || 'Was: %s (P%s). Now: %s (P%s). Changed by %s on %s.',
      v_no, p_line_no,
      to_char(v_fee, 'FM999,999,990.00'),
      case when v_gap < 0 then '-' else '+' end,
      to_char(abs(v_gap), 'FM999,999,990.00'),
      to_char(v_charge, 'FM999,999,990.00'),
      coalesce(nullif(trim(v_line."Description"), ''), '-'), to_char(v_old_amount, 'FM999,999,990.00'),
      v_new_desc, to_char(v_new_amount, 'FM999,999,990.00'),
      coalesce(v_by, p_admin_username),
      to_char(now() at time zone 'Asia/Manila', 'Mon DD, YYYY HH12:MI AM'));

    select s."DeliveryDate", nullif(trim(s."ManualAddress"), '') as address, nullif(trim(s."ManualContactNumber"), '') as phone
      into v_stop
      from public."DeliveryStops" s
     where s."AdvanceTransactionNo" = v_no
     order by s."DeliveryDate" desc
     limit 1;
    v_address := coalesce(v_stop.address, nullif(trim(v_advance."CustomerAddress"), ''));
    v_phone := coalesce(v_stop.phone, nullif(trim(v_advance."CustomerMobile"), ''));

    v_addon := public.staff_create_advance_order_cod_addon(
      p_admin_username, p_admin_password, v_no,
      case when v_address is null then 'Pickup' else 'Delivery' end,
      v_address, v_phone, 'RECALC-' || v_key,
      jsonb_build_array(jsonb_build_object('variation_id', v_service.variation_id, 'quantity', 1,
                                           'price', v_charge, 'note', left(v_service_desc, 1000))),
      null);
    v_order_id := v_addon->>'order_id';

    -- The line itself says what the charge is (not just "SERVICES").
    update public."OnlineOrderLines" set "Description" = left(v_service_desc, 500) where "OrderID" = v_order_id;
    update public."AutomatedOrderLines" set "ItemName" = left(v_service_desc, 255) where "OrderNo" = v_order_id;
    update public."AutomatedOrders"
       set "Notes" = left(coalesce(nullif(trim("Notes"), '') || E'\n', '') || v_service_desc, 1000)
     where "OrderNo" = v_order_id;
  end if;

  insert into public."AdvanceOrderLineRecalcs"
    ("TransactionNo", "LineNo", "OldDescription", "NewDescription", "OldAmount", "NewAmount", "Fee", "Charge",
     "BuildNote", "AddOnOrderID", "ClientKey", "CreatedBy")
  values (v_no, p_line_no, v_line."Description", v_new_desc, v_old_amount, v_new_amount, v_fee, v_charge,
          nullif(left(trim(coalesce(p_build_note, '')), 8000), ''), v_order_id, v_key, p_admin_username);

  return jsonb_build_object('old_description', v_line."Description", 'new_description', v_new_desc,
    'old_amount', v_old_amount, 'new_amount', v_new_amount, 'fee', v_fee, 'gap', v_gap, 'charge', v_charge,
    'order_id', v_order_id, 'fulfillment', case when v_order_id is null then null
                                                 when v_address is null then 'Pickup' else 'Delivery' end);
end;
$$;

grant execute on function public.staff_recalculate_advance_order_line(text, text, text, text, text, numeric, text, text) to anon;

notify pgrst, 'reload schema';

-- Result: one row - the pieces this needs.
select
  (select count(*) from pg_proc where proname = 'staff_recalculate_advance_order_line') as recalc_function,
  (select count(*) from pg_proc where proname = 'staff_create_advance_order_cod_addon') as cod_addon_function,
  (select count(*) from public."Items" where upper("Code") = 'SERVICES' and "IsActive") as services_item,
  public._advance_order_change_fee() as change_fee;
