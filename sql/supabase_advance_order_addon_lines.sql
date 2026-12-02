-- Advance Order card: show the linked COD add-on orders' LINES under the advance order's own lines - per "it
-- recalculate but where is the service that we talked ?". The Recalculate service charge (and + Add COD Items)
-- lives on a separate COD order (AO-...), which only showed in the card's "COD Add-on Orders" FastTab.
-- Shown below the order's lines, marked with the AO number; not counted in the advance order's totals.
--
-- Same access as staff_get_advance_order_cod_addons. Run AFTER supabase_advance_order_cod_addon.sql.
-- Safe to re-run. Read-only function. Needs js/onlineOrders.js ?v=advrecalc2.

drop function if exists public.staff_list_advance_order_addon_lines(text, text, text);

create or replace function public.staff_list_advance_order_addon_lines(
  p_admin_username text,
  p_admin_password text,
  p_no text
)
returns table(order_id text, order_status text, order_balance numeric, line_id text, item_code text,
              description text, quantity numeric, price numeric, net_amount numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password)
     or not (public._can_open_order_return(p_admin_username) or public._production_is_manager(p_admin_username)) then
    raise exception 'Not authorized.';
  end if;
  return query
    select a."OnlineOrderID"::text, o."Status"::text, o."Balance"::numeric, l."LineID"::text,
           coalesce(l."ItemCode", l."product_display_id")::text, l."Description"::text,
           l."Quantity"::numeric, l."Price"::numeric, l."NetAmount"::numeric
    from public."AdvanceOrderAddOns" a
    join public."OnlineOrders" o on o."OrderID" = a."OnlineOrderID"
    join public."OnlineOrderLines" l on l."OrderID" = a."OnlineOrderID"
    where a."TransactionNo" = trim(coalesce(p_no, ''))
    order by a."CreatedAtUtc", l."LineID";
end;
$$;

grant execute on function public.staff_list_advance_order_addon_lines(text, text, text) to anon;

notify pgrst, 'reload schema';

-- Result: add-on lines per advance order (count of advance orders that have any).
select count(distinct "TransactionNo") as advance_orders_with_addons from public."AdvanceOrderAddOns";
