-- Holiday closures ("we are planning on closing for holidays .. how can we teach aibot that he can
-- cover our shift while we are away"). A list of closed date ranges, edited on the "Holiday closures"
-- box of docs/ai-bot-setup.html (super users), stored on the bot settings row so every bot function
-- that already loads ChatbotAiSettings picks it up:
--   - Alice is told the dates (buildSystemPrompt, _shared/chatbot-engine.ts): stores closed, online
--     orders still taken, nothing dispatched / delivered / picked up on those dates.
--   - The Messenger bot answers all day on a closed date, even outside its schedule hours
--     (_shared/bot-schedule.ts).
--   - Closed dates are never offered or booked for delivery by the bot (the three functions below +
--     nextDeliveryDates in chatbot-engine.ts), and show as "Closed" on docs/delivery.html.
--
-- StoreClosures = jsonb array of { "start": "YYYY-MM-DD", "end": "YYYY-MM-DD", "note": "..." }.
-- Run AFTER supabase_chatbot_bot_cover.sql. Safe to re-run.

alter table public."ChatbotAiSettings" add column if not exists "StoreClosures" jsonb not null default '[]'::jsonb;

comment on column public."ChatbotAiSettings"."StoreClosures" is 'Holiday closures: [{start, end, note}] (dates inclusive, Philippine time). Stores closed, bot covers all day, no delivery/dispatch. Set on docs/ai-bot-setup.html.';

-- True when p_date falls inside any closure range.
create or replace function public.is_store_closed_date(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1
    from public."ChatbotAiSettings" s,
         jsonb_array_elements(coalesce(s."StoreClosures", '[]'::jsonb)) c
    where s."Id" = 1
      and p_date between (c->>'start')::date and coalesce((c->>'end')::date, (c->>'start')::date)
  );
$$;

grant execute on function public.is_store_closed_date(date) to anon, authenticated;

-- Replaces the whole list. Each entry needs a start; end defaults to start; end before start is rejected.
create or replace function public.admin_set_store_closures(
  p_admin_username text,
  p_admin_password text,
  p_closures jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean jsonb := '[]'::jsonb;
  c jsonb;
  v_start date;
  v_end date;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  if p_closures is null or jsonb_typeof(p_closures) <> 'array' then
    raise exception 'Closures must be a list.';
  end if;

  for c in select * from jsonb_array_elements(p_closures) loop
    begin
      v_start := nullif(c->>'start', '')::date;
      v_end := coalesce(nullif(c->>'end', '')::date, v_start);
    exception when others then
      raise exception 'Invalid date in a closure.';
    end;
    if v_start is null then
      raise exception 'Every closure needs a start date.';
    end if;
    if v_end < v_start then
      raise exception 'A closure ends (%) before it starts (%).', v_end, v_start;
    end if;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'start', to_char(v_start, 'YYYY-MM-DD'),
      'end', to_char(v_end, 'YYYY-MM-DD'),
      'note', left(coalesce(trim(c->>'note'), ''), 300)
    ));
  end loop;

  -- Keep them in date order.
  select coalesce(jsonb_agg(e order by e->>'start'), '[]'::jsonb) into v_clean
  from jsonb_array_elements(v_clean) e;

  update public."ChatbotAiSettings" set "StoreClosures" = v_clean where "Id" = 1;
  if not found then
    raise exception 'AI settings row not found.';
  end if;

  return v_clean;
end;
$$;

grant execute on function public.admin_set_store_closures(text, text, jsonb) to anon;

-- Same as the live version (supabase_chatbot_delivery_scheduling_rpc.sql), plus: closed dates are skipped.
create or replace function public.public_get_delivery_scheduling_options(p_order_id text)
 returns table(eligible boolean, reason text, order_id text, customer_name text, delivery_fee numeric, warehouse_name text, shipping_address text, candidate_date date)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_order_id text := trim(p_order_id);
  v_status text;
  v_for_delivery boolean;
  v_received_at_shop boolean;
  v_customer_name text;
  v_delivery_fee numeric;
  v_warehouse_name text;
  v_shipping_address text;
  v_date date;
  v_offered int := 0;
begin
  select o."Status", o."ForDelivery", o."ReceivedAtShop", o."CustomerName"::text, o."DeliveryFee",
         w."Name"::text, o."ShippingAddress"::text
    into v_status, v_for_delivery, v_received_at_shop, v_customer_name, v_delivery_fee,
         v_warehouse_name, v_shipping_address
  from public."OnlineOrders" o
  left join public."Warehouses" w on w."ID" = o."LocationID"
  where o."OrderID" = v_order_id;

  if not found then
    eligible := false;
    reason := 'No order found with that number.';
    order_id := v_order_id;
    return next;
    return;
  end if;

  if v_received_at_shop is true then
    eligible := false;
    reason := 'This order was recorded as an in-store sale, not an online delivery order.';
    order_id := v_order_id;
    customer_name := v_customer_name;
    return next;
    return;
  end if;

  if v_for_delivery is true then
    eligible := false;
    reason := 'This order already has a delivery date scheduled.';
    order_id := v_order_id;
    customer_name := v_customer_name;
    return next;
    return;
  end if;

  if lower(coalesce(v_status, '')) not in ('confirmed', 'printed', 'to ship', 'shipped') then
    eligible := false;
    reason := 'This order is not yet ready to schedule a delivery date for (current status: ' || coalesce(v_status, 'unknown') || ').';
    order_id := v_order_id;
    customer_name := v_customer_name;
    return next;
    return;
  end if;

  v_date := current_date + 2;
  while v_offered < 5 and v_date < current_date + 60 loop
    if extract(dow from v_date) <> 1 and not public.is_store_closed_date(v_date) then
      eligible := true;
      reason := null;
      order_id := v_order_id;
      customer_name := v_customer_name;
      delivery_fee := v_delivery_fee;
      warehouse_name := v_warehouse_name;
      shipping_address := v_shipping_address;
      candidate_date := v_date;
      return next;
      v_offered := v_offered + 1;
    end if;
    v_date := v_date + 1;
  end loop;
end;
$function$;

-- Same as the live version, plus the closed-date check.
create or replace function public.service_book_delivery_from_pin(p_order_no text, p_delivery_date date, p_latitude numeric, p_longitude numeric, p_address text, p_notes text, p_delivery_fee numeric)
 returns table(stop_id uuid, moved boolean, fee_note text)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
begin
  if p_delivery_date < (now() at time zone 'Asia/Manila')::date + 2 then
    raise exception 'Delivery dates need at least 2 days notice.';
  end if;
  if extract(dow from p_delivery_date) = 1 then
    raise exception 'Mondays are not available for delivery.';
  end if;
  if public.is_store_closed_date(p_delivery_date) then
    raise exception 'The store is closed on % (holiday) - no deliveries that day. Offer the next open day.', p_delivery_date;
  end if;
  return query select * from public._book_delivery_stop_core(
    p_order_no, p_delivery_date, p_latitude, p_longitude, p_address, p_notes, p_delivery_fee, 'AI Assistant (Messenger)');
end;
$function$;

-- Same as the live version, plus the closed-date check.
create or replace function public.public_schedule_online_order_delivery(p_order_id text, p_delivery_date date)
 returns table(order_id text, delivery_date date, route_name text)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_order_id text := trim(p_order_id);
  v_status text;
  v_for_delivery boolean;
  v_received_at_shop boolean;
  v_truck_id uuid;
  v_next_sequence int;
  v_route_name text;
begin
  if p_delivery_date is null then
    raise exception 'A delivery date is required.';
  end if;

  if p_delivery_date < current_date + 2 then
    raise exception 'Delivery dates need at least 2 days notice.';
  end if;

  if extract(dow from p_delivery_date) = 1 then
    raise exception 'Mondays are not available for delivery.';
  end if;

  if public.is_store_closed_date(p_delivery_date) then
    raise exception 'The store is closed on % (holiday) - no deliveries that day. Offer the next open day.', p_delivery_date;
  end if;

  select o."Status", o."ForDelivery", o."ReceivedAtShop"
    into v_status, v_for_delivery, v_received_at_shop
  from public."OnlineOrders" o
  where o."OrderID" = v_order_id;

  if not found then
    raise exception 'No order found with that number.';
  end if;

  if v_received_at_shop is true then
    raise exception 'This order was recorded as an in-store sale, not an online delivery order.';
  end if;

  if v_for_delivery is true then
    raise exception 'This order already has a delivery date scheduled.';
  end if;

  if lower(coalesce(v_status, '')) not in ('confirmed', 'printed', 'to ship', 'shipped') then
    raise exception 'This order is not yet ready to schedule a delivery date for.';
  end if;

  select "RouteName" into v_route_name
  from public."DeliveryRouteSchedule"
  where "DayOfWeek" = extract(dow from p_delivery_date);

  select "TruckID" into v_truck_id from public."DeliveryTrucks" where "IsActive" is true order by "CreatedAtUtc" limit 1;
  if v_truck_id is null then
    raise exception 'No active delivery truck is configured - ask the customer to contact staff directly.';
  end if;

  select coalesce(max("StopSequence") + 1, 0) into v_next_sequence
  from public."DeliveryStops"
  where "DeliveryDate" = p_delivery_date and "TruckID" = v_truck_id;

  begin
    insert into public."DeliveryStops" ("OrderID", "TruckID", "DeliveryDate", "StopSequence", "Notes", "CreatedBy", "RouteName")
    values (
      v_order_id, v_truck_id, p_delivery_date, v_next_sequence,
      'Self-scheduled by customer via Messenger AI assistant.', 'AI Assistant (Messenger)', v_route_name
    );
  exception when unique_violation then
    raise exception 'This order is already scheduled for that date.';
  end;

  update public."OnlineOrders" set "ForDelivery" = true where "OrderID" = v_order_id;

  order_id := v_order_id;
  delivery_date := p_delivery_date;
  route_name := v_route_name;
  return next;
end;
$function$;

-- Seed the December 2026 holiday breaks (from the Holiday Announcement post) - only when the list is still empty.
update public."ChatbotAiSettings"
   set "StoreClosures" = '[
     {"start":"2026-12-16","end":"2026-12-17","note":"Holiday break"},
     {"start":"2026-12-24","end":"2026-12-25","note":"Christmas"},
     {"start":"2026-12-31","end":"2027-01-01","note":"New Year"}
   ]'::jsonb
 where "Id" = 1 and "StoreClosures" = '[]'::jsonb;
