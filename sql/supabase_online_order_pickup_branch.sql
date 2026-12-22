-- Online Orders: Pickup Branch - per "this order they want to ship to warehouse GMA" / "the stocks coming
-- from Amaya then they will deliver it to GMA branch because customer wants to pick it up there".
--
-- Warehouse (OnlineOrders."LocationID") stays where the stock comes from: stock check, serials, Item Ledger
-- sale. The new Pickup Branch is only where the customer collects it.
--   * OnlineOrders."PickupWarehouseId": blank = same as the warehouse (the default, and it follows a
--     warehouse move). Set it only when the customer wants to collect at another branch; picking the
--     order's own warehouse again clears it.
--   * Pickup branches = the selling branches only: active, not a stock-only warehouse, with a store
--     address (today Amaya and GMA - not "Warehouse" or the TESTING rows). staff_list_pickup_branches.
--   * staff_set_online_order_pickup_branch: Super User, Sales User, Store Manager, Production Manager,
--     Conversations Staff or Online Order Staff. Not walk-ins; any open status up to To Ship. For
--     Delivery orders too (the branch delivers it to the pickup branch, the customer collects there).
--     Every change is logged in OnlineOrderPickupChanges.
--   * admin_list_online_orders returns pickup_location_id / pickup_warehouse_name, and its branch scope
--     (and admin_get_online_order_status_summary's) also shows an order to the pickup branch's staff, so
--     GMA sees an Amaya order the customer collects at GMA and can hand it over.
--
-- Run AFTER supabase_online_order_change_branch.sql. Safe to re-run. Needs js/onlineOrders.js ?v=pickup1.

alter table public."OnlineOrders" add column if not exists "PickupWarehouseId" varchar(50);

create table if not exists public."OnlineOrderPickupChanges" (
  "Id" bigint generated always as identity primary key,
  "OrderID" varchar(50) not null,
  "FromWarehouseId" varchar(50),
  "ToWarehouseId" varchar(50),
  "ChangedBy" varchar(100) not null,
  "ChangedAtUtc" timestamptz not null default now()
);
create index if not exists "IX_OnlineOrderPickupChanges_Order" on public."OnlineOrderPickupChanges" ("OrderID");
alter table public."OnlineOrderPickupChanges" enable row level security;
revoke all on public."OnlineOrderPickupChanges" from anon, authenticated;

-- The selling branches a customer can collect at.
create or replace function public._is_pickup_branch(p_warehouse_id text)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1 from public."Warehouses" w
    where w."ID" = p_warehouse_id and w."IsActive"
      and not coalesce(w."IsStockWarehouse", false)
      and nullif(trim(coalesce(w."Address", '')), '') is not null);
$$;

create or replace function public.staff_list_pickup_branches(p_admin_username text, p_admin_password text)
returns table(id text, name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  return query
    select w."ID"::text, w."Name"::text from public."Warehouses" w
    where public._is_pickup_branch(w."ID")
    order by w."Name";
end;
$$;

grant execute on function public.staff_list_pickup_branches(text, text) to anon, authenticated;

create or replace function public.staff_set_online_order_pickup_branch(
  p_admin_username text,
  p_admin_password text,
  p_order_id text,
  p_warehouse_id text
)
returns table(pickup_location_id text, pickup_warehouse_name text)
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '30000'
set lock_timeout = '10000'
as $$
declare
  v_order_id text := trim(coalesce(p_order_id, ''));
  v_to text := nullif(trim(coalesce(p_warehouse_id, '')), '');
  v_order public."OnlineOrders"%rowtype;
  v_new text;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  if not exists (
    select 1 from public."StaffUsers" s
    where s."Username" = p_admin_username and s."IsActive"
      and (s."SuperUser" or coalesce(s."SalesUser", false) or coalesce(s."StoreManager", false)
           or coalesce(s."ConversationsStaff", false) or coalesce(s."OnlineOrderStaff", false)
           or 'ProductionManager' = any(coalesce(s."StaffRoles", '{}')))
  ) then
    raise exception 'Your account can''t change the pickup branch.';
  end if;

  begin
    select * into v_order from public."OnlineOrders" where "OrderID" = v_order_id for update;
  exception when lock_not_available then
    raise exception 'Order % is busy (another update is still running on it). Wait a minute, refresh and try again.', v_order_id;
  end;
  if not found then
    raise exception 'Order % not found.', v_order_id;
  end if;
  if v_order."ReceivedAtShop" is true then
    raise exception 'Order % is a walk-in - it''s collected at the store that sold it.', v_order_id;
  end if;
  -- For Delivery orders allowed too: e.g. AO-00396, Amaya delivers it to GMA and the customer collects there.
  if lower(trim(coalesce(v_order."Status", ''))) in ('shipped', 'delivered', 'completed', 'received', 'canceled',
                                                       'cancelled', 'returned', 'returning', '2', '3') then
    raise exception 'Order % is %, its pickup branch can no longer be changed.', v_order_id, v_order."Status";
  end if;
  if v_to is null or not public._is_pickup_branch(v_to) then
    raise exception 'Pick a branch the customer can collect at.';
  end if;

  -- The order's own warehouse = back to the default (blank).
  v_new := case when v_to = v_order."LocationID" then null else v_to end;
  if v_new is not distinct from v_order."PickupWarehouseId" then
    return query select coalesce(v_new, v_order."LocationID")::text, (select w."Name"::text from public."Warehouses" w where w."ID" = v_to);
    return;
  end if;

  update public."OnlineOrders"
     set "PickupWarehouseId" = v_new, "Last_Updated_At" = now()
   where "OrderID" = v_order_id;

  insert into public."OnlineOrderPickupChanges" ("OrderID", "FromWarehouseId", "ToWarehouseId", "ChangedBy")
  values (v_order_id, coalesce(v_order."PickupWarehouseId", v_order."LocationID"), v_to, p_admin_username);

  return query select v_to::text, (select w."Name"::text from public."Warehouses" w where w."ID" = v_to);
end;
$$;

grant execute on function public.staff_set_online_order_pickup_branch(text, text, text, text) to anon, authenticated;

-- Order list: + pickup_location_id / pickup_warehouse_name, and the pickup branch's staff see the order.
-- New result columns, so the old function has to go first.
drop function if exists public.admin_list_online_orders(text, text, text, text, text, text, boolean, integer, integer, text, text[], boolean, boolean, jsonb, text, text);

create or replace function public.admin_list_online_orders(p_admin_username text, p_admin_password text, p_search text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_order_id text DEFAULT NULL::text, p_period text DEFAULT NULL::text, p_walkin_only boolean DEFAULT false, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50, p_confirmed_by text DEFAULT NULL::text, p_status_in text[] DEFAULT NULL::text[], p_assigned_to_me boolean DEFAULT false, p_branch_scoped boolean DEFAULT false, p_filters jsonb DEFAULT NULL::jsonb, p_sort_column text DEFAULT NULL::text, p_sort_dir text DEFAULT 'asc'::text)
 RETURNS TABLE(order_id text, order_date date, order_time text, status text, customer_name text, location_id text, warehouse_name text, money_to_collect numeric, amount_paid numeric, discount numeric, balance numeric, for_delivery boolean, shipping_address text, estimated_delivery_date date, last_updated_at timestamp with time zone, synced_at_utc timestamp with time zone, glass_thickness text, created_by text, confirmed_by text, note_print text, delivery_fee numeric, has_custom_line boolean, assigned_production_member text, assigned_production_member_name text, has_aquarium_line boolean, has_stand_line boolean, assigned_tank_maker text, assigned_tank_maker_name text, assigned_stand_maker text, assigned_stand_maker_name text, is_gma_order boolean, gma_order_no text, received_at_shop boolean, walkin_stage text, walkin_customer_name text, walkin_customer_phone text, picked_up_at timestamp with time zone, picked_up_by_name text, dispatched_at timestamp with time zone, confirmed_at_utc timestamp with time zone, delivery_date date, delivery_route text, pickup_location_id text, pickup_warehouse_name text, total_count bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_month_start date;
  v_month_end date;
  v_today date;
  v_prev_month_start date;
  v_page_size int := least(greatest(coalesce(p_page_size, 50), 1), 200);
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_mine boolean := coalesce(p_assigned_to_me, false);
  v_is_dispatcher boolean := false;
  v_my_warehouse text;
  v_all_branch_fab boolean := false;
  -- Field filters (p_filters), blank = not set.
  v_f_order_id text := nullif(trim(coalesce(p_filters ->> 'order_id', '')), '');
  v_f_customer text := nullif(trim(coalesce(p_filters ->> 'customer', '')), '');
  v_f_warehouse text := nullif(trim(coalesce(p_filters ->> 'warehouse', '')), '');
  v_f_date_from date;
  v_f_date_to date;
  v_f_created_by text := nullif(trim(coalesce(p_filters ->> 'created_by', '')), '');
  v_f_confirmed_by text := nullif(trim(coalesce(p_filters ->> 'confirmed_by', '')), '');
  v_f_tank_maker text := nullif(trim(coalesce(p_filters ->> 'tank_maker', '')), '');
  v_f_stand_maker text := nullif(trim(coalesce(p_filters ->> 'stand_maker', '')), '');
  v_f_dispatcher text := nullif(trim(coalesce(p_filters ->> 'dispatcher', '')), '');
  v_f_note text := nullif(trim(coalesce(p_filters ->> 'note', '')), '');
  v_f_tag text := lower(nullif(trim(coalesce(p_filters ->> 'tag', '')), ''));
  v_f_for_delivery text := lower(nullif(trim(coalesce(p_filters ->> 'for_delivery', '')), ''));
  -- Header sort (this file), blank = latest update first.
  v_sort text := lower(nullif(trim(coalesce(p_sort_column, '')), ''));
  v_desc boolean := lower(coalesce(p_sort_dir, 'asc')) = 'desc';
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  -- Staff whose only access is a maker role can only ever list their own assignments.
  if public._is_order_maker_only(p_admin_username) then
    v_mine := true;
  end if;

  select coalesce('Dispatcher' = any(s."StaffRoles"), false), nullif(trim(coalesce(s."WarehouseName", '')), ''),
         coalesce('AllBranchFabrication' = any(s."StaffRoles"), false)
    into v_is_dispatcher, v_my_warehouse, v_all_branch_fab
  from public."StaffUsers" s where s."Username" = p_admin_username;

  -- A half-typed date is ignored rather than failing the whole list.
  begin v_f_date_from := nullif(trim(coalesce(p_filters ->> 'date_from', '')), '')::date; exception when others then v_f_date_from := null; end;
  begin v_f_date_to := nullif(trim(coalesce(p_filters ->> 'date_to', '')), '')::date; exception when others then v_f_date_to := null; end;

  if p_period in ('month', 'today', 'prevmonth') then
    v_month_start := date_trunc('month', (now() at time zone 'Asia/Manila')::date)::date;
    v_month_end := (v_month_start + interval '1 month')::date;
    v_today := (now() at time zone 'Asia/Manila')::date;
    v_prev_month_start := (v_month_start - interval '1 month')::date;
  end if;

  return query
    select o."OrderID"::text, o."Date", o."Time"::text, o."Status"::text,
           -- WALK-IN: the portal customer name once filled in (POS walk-ins are all "POS WALKIN ORDERS").
           coalesce(nullif(trim(o."WalkinCustomerName"), ''), o."CustomerName")::text,
           o."LocationID"::text, w."Name"::text,
           o."MoneyToCollect", o."AmountPaid", o."Discount", o."Balance", o."ForDelivery", o."ShippingAddress"::text,
           -- WALK-IN: portal-only due date (the Pancake sync overwrites EstimatedDeliveryDate).
           case when o."ReceivedAtShop" is true then coalesce(o."WalkinDueDate", o."EstimatedDeliveryDate") else o."EstimatedDeliveryDate" end,
           o."Last_Updated_At", o."SyncedAtUtc", o."GlassThickness"::text,
           o."CreatedBy"::text, o."ConfirmedBy"::text, o."NotePrint"::text, o."DeliveryFee",
           exists (
             select 1 from public."OnlineOrderLines" ol
             where ol."OrderID" = o."OrderID"
               and (ol."Description" ilike '%custom%' or ol."ItemCode" ilike '%custom%' or ol."product_display_id" ilike '%custom%')
           ),
           o."AssignedProductionMember"::text, spm."DisplayName"::text,
           -- has_aquarium_line / has_stand_line = needs a Tank / Stand Maker - the one shared rule
           -- (custom lines, 10mm / 12mm glass, any stand on a maker order).
           'tank' = any(public._online_order_production_roles(o."OrderID")),
           'stand' = any(public._online_order_production_roles(o."OrderID")),
           o."AssignedTankMaker"::text, tank."DisplayName"::text,
           o."AssignedStandMaker"::text, stand."DisplayName"::text,
           -- GMA-conversation-originated flag: joined by matching this AutomatedOrders row's own
           -- captured receipt_no (supabase_gma_conversation_orders.sql - same field Pancake gives
           -- back on order creation, no live Pancake call needed here) against this synced order's
           -- OrderID, rather than anything derived from OnlineOrders.Page_ID/Conversation_ID -
           -- those are always the Pancake-connected page's own ids regardless of an order's real
           -- origin, since GMA runs on a separate, unconnected Facebook Page.
           (select ao."GmaPsid" is not null from public."AutomatedOrders" ao where ao."PancakeReceiptNo" = o."OrderID" limit 1),
           (select ao."OrderNo"::text from public."AutomatedOrders" ao where ao."PancakeReceiptNo" = o."OrderID" and ao."GmaPsid" is not null limit 1),
           coalesce(o."ReceivedAtShop", false),
           case when o."ReceivedAtShop" is true then public._walkin_order_stage(o."OrderID") end,
           o."WalkinCustomerName"::text, o."WalkinCustomerPhone"::text,
           o."PickedUpAtUtc", coalesce(pu."DisplayName", o."PickedUpBy")::text,
           dsp.dispatched,
           o."ConfirmedAtUtc",
           nxt.delivery_date, nxt.delivery_route,
           -- Pickup Branch (supabase_online_order_pickup_branch.sql): blank = same as the warehouse.
           coalesce(o."PickupWarehouseId", o."LocationID")::text, coalesce(pw."Name", w."Name")::text,
           count(*) over()
    from public."OnlineOrders" o
    left join public."Warehouses" w on w."ID" = o."LocationID"
    left join public."Warehouses" pw on pw."ID" = o."PickupWarehouseId"
    left join public."StaffUsers" pu on pu."Username" = o."PickedUpBy"
    left join public."StaffUsers" spm on spm."Username" = o."AssignedProductionMember"
    left join public."StaffUsers" tank on tank."Username" = o."AssignedTankMaker"
    left join public."StaffUsers" stand on stand."Username" = o."AssignedStandMaker"
    left join public."StaffUsers" disp on disp."Username" = o."AssignedDispatcher"
    -- Dispatch Date (this file): shipped > latest partial release > walk-in pick-up.
    cross join lateral (
      select coalesce(
               (select sh."ShippedAtUtc" from public."OnlineOrderShipments" sh where sh."OrderID" = o."OrderID"),
               (select max(rl."ReleasedAtUtc") from public."OnlineOrderLineReleases" rl where rl."OrderID" = o."OrderID"),
               case when o."ReceivedAtShop" is true then o."PickedUpAtUtc" end) as dispatched
    ) dsp
    -- Delivery tag (this file): the earliest stop on the calendar not Marked Done yet.
    left join lateral (
      select s."DeliveryDate" as delivery_date, s."RouteName"::text as delivery_route
      from public."DeliveryStops" s
      where s."OrderID" = o."OrderID"
        and not exists (select 1 from public."DeliveryStopCompletions" c where c."StopID" = s."StopID")
      order by s."DeliveryDate"
      limit 1
    ) nxt on true
    -- Sort keys (this file): one numeric, one date/time, one text - only the picked column fills one.
    cross join lateral (
      select
        case v_sort
          when 'order_id' then case when o."OrderID" ~ '^\d+$' then o."OrderID"::numeric end
          when 'delivery_fee' then o."DeliveryFee"
          when 'for_delivery' then case when o."ForDelivery" is true then 1 else 0 end
        end as n,
        case v_sort
          when 'order_date' then o."Date"::timestamptz
          when 'estimated_delivery_date' then
            (case when o."ReceivedAtShop" is true then coalesce(o."WalkinDueDate", o."EstimatedDeliveryDate") else o."EstimatedDeliveryDate" end)::timestamptz
          when 'last_updated_at' then o."Last_Updated_At"
          when 'dispatched_at' then dsp.dispatched
          when 'confirmed_at' then o."ConfirmedAtUtc"
          when 'delivery_date' then nxt.delivery_date::timestamptz
        end as t,
        case v_sort
          when 'order_id' then lower(o."OrderID")
          when 'order_date' then o."Time"   -- same day: by time
          when 'order_time' then o."Time"
          when 'customer_name' then lower(nullif(trim(coalesce(nullif(trim(o."WalkinCustomerName"), ''), o."CustomerName")), ''))
          when 'warehouse_name' then lower(coalesce(w."Name", o."LocationID"))
          -- Walk-in tab shows the portal stage; CASE so the stage function only runs when sorting by it there.
          when 'status' then lower(case when p_walkin_only and o."ReceivedAtShop" is true
                                        then coalesce(public._walkin_order_stage(o."OrderID"), o."Status")
                                        else o."Status" end)
          when 'confirmed_by' then lower(nullif(trim(o."ConfirmedBy"), ''))
          when 'created_by' then lower(nullif(trim(o."CreatedBy"), ''))
          when 'tank_maker' then lower(coalesce(tank."DisplayName", nullif(trim(o."AssignedTankMaker"), '')))
          when 'stand_maker' then lower(coalesce(stand."DisplayName", nullif(trim(o."AssignedStandMaker"), '')))
          when 'dispatcher' then lower(coalesce(disp."DisplayName", nullif(trim(o."AssignedDispatcher"), '')))
          when 'note_print' then lower(nullif(trim(o."NotePrint"), ''))
        end as x
    ) sk
    where (
        not v_mine
        or (
          -- CASE so the done check only runs for the caller's own open assignments. Orders where every
          -- part of theirs is already marked done drop out of their list
          -- (supabase_online_order_my_assignments_hide_done.sql).
          case
            -- Dispatchers see every To Ship order (their own branch's, if their account has one) so they
            -- can Mark Shipped what they deliver - they're recorded as its Dispatcher then
            -- (supabase_online_order_dispatcher_on_ship.sql).
            when coalesce(v_is_dispatcher, false)
              and lower(trim(coalesce(o."Status", ''))) in ('to ship', 'packing', 'packed')
              and (v_my_warehouse is null or w."Name" = v_my_warehouse)
              then true
            when coalesce(p_admin_username in (o."AssignedTankMaker", o."AssignedStandMaker"), false)
              -- WALK-IN: Shipped in Pancake from the start - open while its portal stage is.
              and (case when o."ReceivedAtShop" is true
                     then public._walkin_order_stage(o."OrderID") in ('To Assign', 'Assigned', 'Production Done')
                     else lower(trim(coalesce(o."Status", ''))) not in ('shipped', 'delivered', '2', 'received', '3', 'canceled', 'cancelled') end)
              then (
                not public._online_order_my_parts_done(o."OrderID", p_admin_username)
                -- The order's Dispatcher keeps its To Ship orders so they can Mark Shipped once delivered
                -- (supabase_online_order_mark_shipped.sql), even after their own part is done.
                or (o."AssignedDispatcher" = p_admin_username
                    and lower(trim(coalesce(o."Status", ''))) in ('to ship', 'packing', 'packed'))
              )
            else false
          end
        )
      )
      -- Branch scope (this file). My Assignments keeps its own rules above. Orders with no resolved
      -- warehouse stay hidden while scoped (same as the page's old browser-side filter).
      and (
        not coalesce(p_branch_scoped, false) or v_mine or v_my_warehouse is null
        or w."Name" = v_my_warehouse
        -- The branch the customer picks it up at sees it too (supabase_online_order_pickup_branch.sql).
        or pw."Name" = v_my_warehouse
        -- CASE so the fabrication check only runs for open orders (see the timeout note below).
        -- Walk-ins: same cheap tests as _walkin_order_stage (not picked up; on/after go-live or a maker set)
        -- so the 2,500+ old walk-ins never reach the function.
        or (case when coalesce(v_all_branch_fab, false)
                   and ((o."ReceivedAtShop" is true and o."PickedUpAtUtc" is null
                         and (o."Date" >= public._walkin_flow_start()
                              or nullif(trim(coalesce(o."AssignedTankMaker", '')), '') is not null
                              or nullif(trim(coalesce(o."AssignedStandMaker", '')), '') is not null))
                        or (o."ReceivedAtShop" is not true
                            and lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted', 'printed', 'assigned', 'to ship', 'packing', 'packed')))
              then public._online_order_open_fabrication(o."OrderID") else false end)
      )
      -- WALK-IN: My Assignments shows every order assigned to the caller, walk-in or online.
      and (v_mine or (case when p_walkin_only then o."ReceivedAtShop" is true else o."ReceivedAtShop" is not true end))
      and (p_period is distinct from 'month' or (o."Date" >= v_month_start and o."Date" < v_month_end))
      and (
        p_period is distinct from 'today'
        or (
          -- Widens "today" to the same ConfirmedAtUtc-based rule used by
          -- admin_get_sales_by_confirmed_by's daily_sales AND admin_get_online_order_financial_
          -- summary's today_online_sales - i.e. whenever this list is scoped to online orders
          -- (p_walkin_only false, the default) or to a specific staff member's Daily drill-down
          -- (p_confirmed_by set - always online-only anyway, per that function's own join). The
          -- Today's Walk-In Sales card (p_walkin_only true, no p_confirmed_by) keeps the plain
          -- Date = today behavior its own total is still computed with, so that figure and its
          -- drill-down list still always match.
          case
            when (p_confirmed_by is not null and trim(p_confirmed_by) <> '') or not p_walkin_only
              then coalesce((o."ConfirmedAtUtc" at time zone 'Asia/Manila')::date, o."Date") = v_today
            else o."Date" = v_today
          end
        )
      )
      and (p_period is distinct from 'prevmonth' or (o."Date" >= v_prev_month_start and o."Date" < v_month_start))
      and (p_confirmed_by is null or trim(p_confirmed_by) = '' or lower(trim(o."ConfirmedBy")) = lower(trim(p_confirmed_by)))
      -- Field filters (this file).
      and (v_f_order_id is null or o."OrderID" ilike '%' || v_f_order_id || '%')
      and (v_f_customer is null or o."CustomerName" ilike '%' || v_f_customer || '%'
           or o."WalkinCustomerName" ilike '%' || v_f_customer || '%' or o."WalkinCustomerPhone" ilike '%' || v_f_customer || '%')
      and (v_f_warehouse is null or w."Name" ilike '%' || v_f_warehouse || '%' or o."LocationID" ilike '%' || v_f_warehouse || '%')
      and (v_f_date_from is null or o."Date" >= v_f_date_from)
      and (v_f_date_to is null or o."Date" <= v_f_date_to)
      and (v_f_created_by is null or o."CreatedBy" ilike '%' || v_f_created_by || '%')
      and (v_f_confirmed_by is null or o."ConfirmedBy" ilike '%' || v_f_confirmed_by || '%')
      and (v_f_tank_maker is null or o."AssignedTankMaker" ilike '%' || v_f_tank_maker || '%' or tank."DisplayName" ilike '%' || v_f_tank_maker || '%')
      and (v_f_stand_maker is null or o."AssignedStandMaker" ilike '%' || v_f_stand_maker || '%' or stand."DisplayName" ilike '%' || v_f_stand_maker || '%')
      and (v_f_dispatcher is null or exists (
             select 1 from public."StaffUsers" d
             where d."Username" = o."AssignedDispatcher"
               and (d."Username" ilike '%' || v_f_dispatcher || '%' or d."DisplayName" ilike '%' || v_f_dispatcher || '%'))
           or o."AssignedDispatcher" ilike '%' || v_f_dispatcher || '%')
      and (v_f_note is null or o."NotePrint" ilike '%' || v_f_note || '%' or o."Note" ilike '%' || v_f_note || '%')
      and (v_f_tag is null
           or (v_f_tag = '10mm' and o."GlassThickness" = '10mm')
           or (v_f_tag = '12mm' and o."GlassThickness" = '12mm')
           or (v_f_tag = 'custom' and exists (
                 select 1 from public."OnlineOrderLines" ol
                 where ol."OrderID" = o."OrderID"
                   and (ol."Description" ilike '%custom%' or ol."ItemCode" ilike '%custom%' or ol."product_display_id" ilike '%custom%')))
           or (v_f_tag = 'gma' and exists (
                 select 1 from public."AutomatedOrders" ao where ao."PancakeReceiptNo" = o."OrderID" and ao."GmaPsid" is not null)))
      and (v_f_for_delivery is null
           or (v_f_for_delivery = 'yes' and o."ForDelivery" is true)
           or (v_f_for_delivery = 'no' and o."ForDelivery" is not true))
      and (
        (p_order_id is not null and trim(p_order_id) <> '' and o."OrderID" = p_order_id)
        or (
          (p_order_id is null or trim(p_order_id) = '')
          and (p_search is null or trim(p_search) = '' or o."OrderID" ilike '%' || p_search || '%' or o."CustomerName" ilike '%' || p_search || '%'
               or o."WalkinCustomerName" ilike '%' || p_search || '%' or o."WalkinCustomerPhone" ilike '%' || p_search || '%'
               -- POS receipt no. (this file): direct walk-ins' PosReceiptNo, or the receipt that starts a POS note
               or o."PosReceiptNo" ilike '%' || trim(p_search) || '%'
               or (o."Note" ~* '^\s*\S+\s+-\s+Customer:' and split_part(trim(o."Note"), ' ', 1) ilike '%' || trim(p_search) || '%'))
          and (
            case
              when p_status_in is not null and array_length(p_status_in, 1) > 0 then o."Status" = any(p_status_in)
              -- WALK-IN tab: its tabs are portal stages; Shipped = walk-ins not in the flow.
              when p_walkin_only and p_status is not null
                   and lower(trim(p_status)) in ('to assign', 'assigned', 'production done', 'completed') then
                lower(coalesce(public._walkin_order_stage(o."OrderID"), '')) = lower(trim(p_status))
              when p_walkin_only and p_status is not null and lower(trim(p_status)) = 'shipped' then
                case when lower(trim(coalesce(o."Status", ''))) in ('shipped', 'delivered', '2')
                  then public._walkin_order_stage(o."OrderID") is null else false end
              -- 'Assigned' isn't a real Status value (Status must keep mirroring Pancake - see
              -- supabase_online_order_production_assignment.sql's header comment) - it's the
              -- status-summary pill/grouped-tab's derived label for a Printed order whose every
              -- needed maker (Tank for an aquarium line, Stand for a stand line - an order can
              -- need one, the other, or both) is now assigned, so the filter is expressed in terms
              -- of the real columns instead. Same split admin_get_online_order_status_summary
              -- below now makes; an order with neither line type never has anything to assign, so
              -- it can never land in 'Assigned' - it just stays 'Printed'.
              -- 'Production Done' (supabase_online_order_production_done_tab.sql): every needed part
              -- marked done by its current assignee, order not moved on yet. Such orders leave the
              -- Assigned / other status filters so each order sits under exactly one tab.
              -- CASE (not AND/OR) so _online_order_production_all_done only runs for rows that already
              -- passed the cheap status test - Postgres doesn't guarantee AND/OR evaluation order, and
              -- running it for every order in the table hit "canceling statement due to statement timeout".
              when p_status is not null and lower(trim(p_status)) = 'production done' then
                case when lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted', 'printed', 'assigned')
                  then public._online_order_production_all_done(o."OrderID")
                  else false end
              -- (this file) Confirmed = Confirmed + Printed orders not fully assigned yet - there's no
              -- Printed tab any more. Same CASE-gating as above (cheap status test first).
              when p_status is not null and lower(trim(p_status)) = 'confirmed' then
                case
                  when o."Status" ilike '%confirmed%' then not public._online_order_production_all_done(o."OrderID")
                  when lower(trim(coalesce(o."Status", ''))) = 'printed' then
                    case when public._online_order_assignment_complete(o."OrderID") then false
                         else not public._online_order_production_all_done(o."OrderID") end
                  else false
                end
              -- (this file) For Delivery = To Ship + an open stop on the delivery calendar; To Ship = the rest.
              when p_status is not null and lower(trim(p_status)) = 'for delivery' then
                lower(trim(coalesce(o."Status", ''))) in ('to ship', 'packing', 'packed') and nxt.delivery_date is not null
              when p_status is not null and lower(trim(p_status)) = 'to ship' then
                lower(trim(coalesce(o."Status", ''))) in ('to ship', 'packing', 'packed') and nxt.delivery_date is null
              when p_status is not null and lower(trim(p_status)) = 'assigned' then
                case when (
                  lower(trim(coalesce(o."Status", ''))) = 'assigned'
                  -- Printed + every needed maker set (same roles rule as everywhere else).
                  -- CASE so the roles check only runs for Printed orders (see the timeout note above).
                  or (case when o."Status" ilike '%printed%' then public._online_order_assignment_complete(o."OrderID") else false end))
                  then not public._online_order_production_all_done(o."OrderID")
                  else false end
              else
                case
                  when p_status is null or trim(p_status) = '' then true
                  when o."Status" not ilike '%' || p_status || '%' then false
                  when lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted', 'printed', 'assigned') then not public._online_order_production_all_done(o."OrderID")
                  else true
                end
            end
          )
        )
      )
    order by case when not v_desc then sk.n end asc nulls last,
             case when v_desc then sk.n end desc nulls last,
             case when not v_desc then sk.t end asc nulls last,
             case when v_desc then sk.t end desc nulls last,
             case when not v_desc then sk.x end asc nulls last,
             case when v_desc then sk.x end desc nulls last,
             o."Last_Updated_At" desc nulls last, o."Date" desc nulls last, o."OrderID" desc
    limit v_page_size offset (v_page - 1) * v_page_size;
end;
$function$;


-- Status pills: same pickup-branch scope.
create or replace function public.admin_get_online_order_status_summary(p_admin_username text, p_admin_password text, p_warehouse_name text DEFAULT NULL::text, p_walkin_only boolean DEFAULT false, p_branch_scoped boolean DEFAULT false)
 RETURNS TABLE(status_label text, order_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_all_branch_fab boolean := false;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  if coalesce(p_branch_scoped, false) then
    select coalesce('AllBranchFabrication' = any(s."StaffRoles"), false) into v_all_branch_fab
    from public."StaffUsers" s where s."Username" = p_admin_username;
    v_all_branch_fab := coalesce(v_all_branch_fab, false);
  end if;

  if coalesce(p_walkin_only, false) then
    return query
      with buckets(status_label, sort_order) as (
        values ('To Assign', 1), ('Assigned', 2), ('Production Done', 3), ('Completed', 4), ('Shipped', 5), ('Cancelled', 6)
      ),
      order_buckets as (
        select
          case
            when lower(trim(coalesce(o."Status", ''))) in ('canceled', 'cancelled') then 'Cancelled'
            else coalesce(public._walkin_order_stage(o."OrderID"),
                   case when lower(trim(coalesce(o."Status", ''))) in ('shipped', 'delivered', '2') then 'Shipped' end)
          end as status_label
        from public."OnlineOrders" o
        left join public."Warehouses" w on w."ID" = o."LocationID"
        where o."ReceivedAtShop" is true
          and (p_warehouse_name is null or trim(p_warehouse_name) = '' or w."Name" = p_warehouse_name
               or (case when v_all_branch_fab and o."PickedUpAtUtc" is null
                          and (o."Date" >= public._walkin_flow_start()
                               or nullif(trim(coalesce(o."AssignedTankMaker", '')), '') is not null
                               or nullif(trim(coalesce(o."AssignedStandMaker", '')), '') is not null)
                        then public._online_order_open_fabrication(o."OrderID") else false end))
      )
      select b.status_label, count(ob.status_label)::int as order_count
      from buckets b
      left join order_buckets ob on ob.status_label = b.status_label
      group by b.status_label, b.sort_order
      order by b.sort_order;
    return;
  end if;

  return query
    with buckets(status_label, sort_order) as (
      values ('Confirmed', 1), ('Assigned', 2), ('Production Done', 3), ('To Ship', 4), ('For Delivery', 5), ('Shipped', 6), ('Delivered', 7), ('Cancelled', 8)
    ),
    order_flags as (
      select
        o.*,
        -- Needed makers - only worked out for Printed orders, the one bucket that uses them.
        case when lower(trim(coalesce(o."Status", ''))) = 'printed'
          then public._online_order_assignment_complete(o."OrderID") else false end as all_assigned
      from public."OnlineOrders" o
      left join public."Warehouses" w on w."ID" = o."LocationID"
      left join public."Warehouses" pw on pw."ID" = o."PickupWarehouseId"
      where o."ReceivedAtShop" is not true
        and (p_warehouse_name is null or trim(p_warehouse_name) = '' or w."Name" = p_warehouse_name
             or pw."Name" = p_warehouse_name  -- picked up at this branch (supabase_online_order_pickup_branch.sql)
             or (case when v_all_branch_fab
                        and lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted', 'printed', 'assigned', 'to ship', 'packing', 'packed')
                   then public._online_order_open_fabrication(o."OrderID") else false end))
    ),
    order_buckets as (
      select
        case
          -- CASE-gated so the done check only runs for open orders (see the list function).
          when case when lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted', 'printed', 'assigned')
                 then public._online_order_production_all_done(o."OrderID") else false end then 'Production Done'
          when lower(trim(coalesce(o."Status", ''))) in ('confirmed', 'submitted') then 'Confirmed'
          when lower(trim(coalesce(o."Status", ''))) = 'assigned' then 'Assigned'
          when lower(trim(coalesce(o."Status", ''))) = 'printed' then
            case when o.all_assigned then 'Assigned' else 'Confirmed' end  -- no Printed bucket any more
          -- For Delivery (this file): To Ship + on the delivery calendar, stop not done yet.
          when lower(trim(coalesce(o."Status", ''))) in ('to ship', 'packing', 'packed') then
            case when public._online_order_open_delivery_stop(o."OrderID") then 'For Delivery' else 'To Ship' end
          when lower(trim(coalesce(o."Status", ''))) in ('shipped', '2') then 'Shipped'
          when lower(trim(coalesce(o."Status", ''))) = 'delivered' then 'Delivered'
          when lower(trim(coalesce(o."Status", ''))) in ('canceled', 'cancelled') then 'Cancelled'
          else null
        end as status_label
      from order_flags o
    )
    select b.status_label, count(ob.status_label)::int as order_count
    from buckets b
    left join order_buckets ob on ob.status_label = b.status_label
    group by b.status_label, b.sort_order
    order by b.sort_order;
end;
$function$;

grant execute on function public.admin_list_online_orders(text, text, text, text, text, text, boolean, integer, integer, text, text[], boolean, boolean, jsonb, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- Verification - one result.
select 'function' as section, p.proname::text as item, pg_get_function_identity_arguments(p.oid) as detail
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('staff_list_pickup_branches', 'staff_set_online_order_pickup_branch', 'admin_list_online_orders', 'admin_get_online_order_status_summary')
union all
select 'pickup branch', w."Name"::text, w."ID"::text from public."Warehouses" w where public._is_pickup_branch(w."ID")
union all
select 'column', column_name::text, data_type::text from information_schema.columns
where table_schema = 'public' and table_name = 'OnlineOrders' and column_name = 'PickupWarehouseId';
