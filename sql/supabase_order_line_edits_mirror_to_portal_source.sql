-- Order Confirmation / Invoice showed old line notes and old products after a line was edited.
-- Per "i add a new product ... when we send new order confirmation the product did not show but price is
-- updated" (AO-00417: the PLANTS note added to the aquarium line was missing, the new price was there).
--
-- The confirmation/invoice (public_get_order_receipt -> public_get_automated_order_receipt) reads the portal
-- source lines in AutomatedOrderLines. Editing a line (staff_edit_online_order_line) only copied Price and
-- Quantity there, and swapping the product (admin_change_online_order_line_variant) copied nothing. Now:
--   1. staff_edit_online_order_line also copies the Description (ItemName) and Note (Notes).
--   2. admin_change_online_order_line_variant also copies the new VariationId / ItemCode / ItemName.
--   3. Backfill: every portal source line whose note or name/item differs from its Online Order line is
--      brought in line with it (the Online Order line is what staff edited). AutomatedOrderLines has no
--      triggers, so nothing else (stock, ledger, totals) is touched.
--
-- Both functions are the live bodies (2026-12-23) with only the AutomatedOrderLines update added.
-- Replaces staff_edit_online_order_line from supabase_online_order_line_qty_to_ship_sales_manager.sql and
-- admin_change_online_order_line_variant from supabase_order_line_change_variant.sql - don't re-run those
-- older files after this one. Safe to re-run.

-- 1.
CREATE OR REPLACE FUNCTION public.staff_edit_online_order_line(p_admin_username text, p_admin_password text, p_order_id text, p_line_id text, p_description text, p_note text, p_price numeric DEFAULT NULL::numeric, p_quantity numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET statement_timeout TO '45000'
 SET lock_timeout TO '10000'
AS $function$
declare
  v_order_id text := trim(coalesce(p_order_id, ''));
  v_line_id text := trim(coalesce(p_line_id, ''));
  v_new_desc text := nullif(trim(coalesce(p_description, '')), '');
  v_new_note text := nullif(trim(coalesce(p_note, '')), '');
  v_new_price numeric(18, 2) := round(p_price, 2);
  v_new_qty numeric := p_quantity;
  v_qty_changed boolean;
  v_disc_each numeric := 0;
  v_variation text;
  v_item_code text;
  v_serial text;
  v_portal boolean;
  v_found boolean;
  v_status text;
  v_old_desc text;
  v_old_note text;
  v_old_price numeric(18, 2);
  v_qty numeric;
  v_desc_changed boolean;
  v_note_changed boolean;
  v_price_changed boolean;
  v_desc_kept boolean := true;
  v_price_kept boolean := true;
  v_delta numeric(18, 2) := 0;
  v_url text;
  v_get_response extensions.http_response;
  v_get_body jsonb;
  v_order_obj jsonb;
  v_bank_payments jsonb;
  v_items jsonb;
  v_body jsonb;
  v_patch_response extensions.http_response;
  v_put_response extensions.http_response;
  v_resp jsonb;
  v_resp_item jsonb;
  v_resynced boolean := true;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password)
     or not exists (select 1 from public."StaffUsers" s
                    where s."Username" = p_admin_username and s."IsActive"
                      and (coalesce(s."SuperUser", false) or coalesce(s."SalesUser", false))) then
    raise exception 'Only a Super User or Sales User can edit an order line.';
  end if;
  if v_new_price is not null and v_new_price < 0 then
    raise exception 'Unit Price can''t be negative.';
  end if;
  if v_new_qty is not null and v_new_qty <= 0 then
    raise exception 'Quantity must be more than 0.';
  end if;

  begin
    select "Status", true into v_status, v_found from public."OnlineOrders" where "OrderID" = v_order_id for update;
  exception when lock_not_available then
    raise exception 'Order % is busy (another update is still running on it). Wait a moment and try again.', v_order_id;
  end;
  if not coalesce(v_found, false) then
    raise exception 'Order % not found.', v_order_id;
  end if;
  if lower(trim(coalesce(v_status, ''))) in ('shipped', 'delivered', 'completed', 'received', 'canceled', 'cancelled',
                                             'returned', 'returning', 'deleted') then
    raise exception 'Order % is % - its lines can no longer be edited.', v_order_id, v_status;
  end if;

  v_portal := public._is_portal_only_online_order(v_order_id);

  if v_portal then
    -- ---- Portal-only order: edit the line here.
    select l."Description", l."Note", l."Price", l."Quantity", nullif(trim(l."VariationId"), ''), l."ItemCode"
      into v_old_desc, v_old_note, v_old_price, v_qty, v_variation, v_item_code
    from public."OnlineOrderLines" l where l."OrderID" = v_order_id and l."LineID" = v_line_id;
    if not found then
      raise exception 'Line % is no longer on order % - close and reopen the order.', v_line_id, v_order_id;
    end if;
  else
    -- ---- Pancake order: rebuild ALL items from Pancake's own copy with this one line changed.
    v_url := 'https://pos.pages.fm/api/v1/shops/1328301944/orders/' || v_order_id
      || '?api_key=' || public._pancake_api_key() || '&page_size=1000';
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
    perform extensions.http_set_curlopt('CURLOPT_USERAGENT', 'RSPetStopPortal/1.0');

    v_get_response := extensions.http_get(v_url);
    if v_get_response.status < 200 or v_get_response.status >= 300 then
      raise exception 'Could not read order % from Pancake (HTTP %). Please try again.', v_order_id, v_get_response.status;
    end if;
    v_get_body := v_get_response.content::jsonb;
    v_order_obj := case
      when jsonb_typeof(v_get_body -> 'data') = 'object' then v_get_body -> 'data'
      when jsonb_typeof(v_get_body -> 'order') = 'object' then v_get_body -> 'order'
      else v_get_body
    end;
    if jsonb_typeof(v_order_obj -> 'items') <> 'array' or jsonb_array_length(v_order_obj -> 'items') = 0 then
      raise exception 'Pancake returned no items for order % - nothing was changed.', v_order_id;
    end if;
    if jsonb_typeof(v_order_obj -> 'bank_payments') = 'object' then
      v_bank_payments := v_order_obj -> 'bank_payments';
    end if;

    create temp table if not exists _line_edit_items (
      ord int, line_id text, variation_id text, item_code text, name text, detail text,
      quantity numeric, price numeric, note text,
      discount jsonb, is_bonus jsonb, is_discount_percent jsonb, is_wholesale jsonb
    ) on commit drop;
    truncate _line_edit_items;

    insert into _line_edit_items
    select
      e.ord::int,
      nullif(coalesce(it ->> 'line_id', it ->> 'id', it ->> 'order_line_id', it ->> 'order_item_id', it ->> 'item_id'), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'variation_id', it ->> 'variation_id', it ->> 'variationId', '')), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'product_display_id', it ->> 'product_display_id',
                           it -> 'variation_info' ->> 'display_id', '')), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'name', it ->> 'name', '')), ''),
      coalesce(it -> 'variation_info' ->> 'detail', it -> 'variation_info' ->> 'name', it ->> 'name'),
      public.pancake_parse_decimal(it ->> 'quantity'),
      public.pancake_parse_decimal(coalesce(it -> 'variation_info' ->> 'retail_price', it ->> 'retail_price')),
      it ->> 'note',
      case when jsonb_typeof(it -> 'discount_each_product') = 'number' then it -> 'discount_each_product' else '0'::jsonb end,
      case when jsonb_typeof(it -> 'is_bonus_product') = 'boolean' then it -> 'is_bonus_product' else 'false'::jsonb end,
      case when jsonb_typeof(it -> 'is_discount_percent') = 'boolean' then it -> 'is_discount_percent' else 'false'::jsonb end,
      case when jsonb_typeof(it -> 'is_wholesale') = 'boolean' then it -> 'is_wholesale' else 'false'::jsonb end
    from jsonb_array_elements(v_order_obj -> 'items') with ordinality as e(it, ord);

    select name, note, price, quantity, variation_id, item_code,
           case when jsonb_typeof(discount) = 'number' and is_discount_percent = 'false'::jsonb
                then (discount #>> '{}')::numeric else 0 end
      into v_old_desc, v_old_note, v_old_price, v_qty, v_variation, v_item_code, v_disc_each
    from _line_edit_items where line_id = v_line_id;
    if not found then
      raise exception 'Line % is no longer on order % in Pancake - close and reopen the order, then try again.', v_line_id, v_order_id;
    end if;
  end if;

  v_new_desc := coalesce(v_new_desc, v_old_desc); -- the Description can't be blanked
  v_new_price := coalesce(v_new_price, v_old_price);
  v_new_qty := coalesce(v_new_qty, v_qty);
  v_qty_changed := v_new_qty is distinct from v_qty;
  v_desc_changed := v_new_desc is distinct from v_old_desc;
  v_note_changed := v_new_note is distinct from nullif(trim(coalesce(v_old_note, '')), '');
  v_price_changed := v_new_price is distinct from v_old_price;
  if not v_desc_changed and not v_note_changed and not v_price_changed and not v_qty_changed then
    raise exception 'Nothing changed.';
  end if;

  if v_qty_changed then
    if lower(trim(coalesce(v_status, ''))) in ('packing', 'packed', 'in-transit', 'pending transfer') then
      raise exception 'Order % is % - the quantity can only be changed up to To Ship.', v_order_id, v_status;
    end if;
    if lower(trim(coalesce(v_status, ''))) = 'to ship' then
      -- To Ship: Sales Manager / Super User only, portal orders, not a SET or serial item, not below released.
      if not exists (select 1 from public."StaffUsers" s
                     where s."Username" = p_admin_username and s."IsActive"
                       and (coalesce(s."SuperUser", false) or 'SalesManager' = any(coalesce(s."StaffRoles", '{}'::text[])))) then
        raise exception 'Order % is at To Ship - only a Sales Manager or Super User can change the quantity now.', v_order_id;
      end if;
      if not v_portal then
        raise exception 'Order % is an old Pancake order - its quantity can only be changed before To Ship.', v_order_id;
      end if;
      if upper(coalesce(public._online_order_line_category(v_variation, v_item_code), '')) = 'SET' then
        raise exception 'Order % is at To Ship - a SET''s quantity can only be changed before To Ship (it is already assembled).', v_order_id;
      end if;
      if public._order_line_item_needs_serial(v_variation, v_item_code) then
        raise exception 'This item takes a serial and order % is at To Ship (serials were picked at Ready to Ship) - its quantity can''t change now.', v_order_id;
      end if;
      if v_new_qty < (select coalesce(sum(r."Quantity"), 0) from public."OnlineOrderLineReleases" r
                      where r."OrderID" = v_order_id and r."LineID" = v_line_id) then
        raise exception 'Some of this line was already released - the quantity can''t go below what already went out.';
      end if;
    end if;
    select s."SerialNo" into v_serial from public."ItemSerialTracking" s
    where s."SoldOnlineOrderId" = v_order_id and s."Status" = 'SOLD'
      and ((v_variation is not null and coalesce(s."VariantCode", '') = v_variation)
           or (v_item_code is not null and s."ItemCode" = v_item_code))
    limit 1;
    if v_serial is not null then
      raise exception 'Serial % is already tagged to this line''s item - untag it before changing the quantity.', v_serial;
    end if;
  end if;

  if v_portal then
    update public."OnlineOrderLines"
       set "Description" = left(v_new_desc, 500),
           "Note" = v_new_note,
           "Price" = v_new_price,
           "Quantity" = v_new_qty,
           "GrossAmount" = v_new_price * v_new_qty,
           "NetAmount" = v_new_price * v_new_qty - coalesce("Discount", 0),
           "SyncedAtUtc" = now()
     where "OrderID" = v_order_id and "LineID" = v_line_id;
    -- The Order Confirmation / Invoice (public_get_automated_order_receipt) reads AutomatedOrderLines,
    -- so the note and description go there too, not only price and quantity.
    update public."AutomatedOrderLines"
       set "ItemName" = left(v_new_desc, 255),
           "Notes" = v_new_note
     where "OrderNo" = v_order_id and "EntryNo"::text = v_line_id;
  else
    update _line_edit_items
       set name = case when v_desc_changed then left(v_new_desc, 500) else name end,
           detail = case when v_desc_changed then left(v_new_desc, 500) else detail end,
           note = v_new_note,
           price = v_new_price,
           quantity = v_new_qty
     where line_id = v_line_id;

    select jsonb_agg(jsonb_build_object(
      'line_id', line_id,
      'discount_each_product', discount,
      'is_bonus_product', is_bonus,
      'is_discount_percent', is_discount_percent,
      'is_wholesale', is_wholesale,
      'one_time_product', variation_id is null,
      'quantity', case when coalesce(abs(quantity), 0) = 0 then 1 else abs(quantity) end,
      'variation_id', variation_id,
      'note', nullif(note, ''),
      'variation_info', jsonb_build_object(
        'detail', coalesce(detail, name),
        'fields', null,
        'display_id', item_code,
        'name', coalesce(name, item_code, 'Online Item'),
        'product_display_id', item_code,
        'retail_price', coalesce(price, 0),
        'weight', 100
      )
    ) order by ord)
    into v_items
    from _line_edit_items;

    v_body := jsonb_build_object('items', v_items);

    v_patch_response := extensions.http((
      'PATCH', v_url,
      array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
      'application/json', v_body::text
    )::extensions.http_request);

    if v_patch_response.status = 404 or v_patch_response.status = 405 then
      v_put_response := extensions.http((
        'PUT', v_url,
        array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
        'application/json', v_body::text
      )::extensions.http_request);
      if v_put_response.status < 200 or v_put_response.status >= 300 then
        raise exception 'Pancake rejected the items update (PATCH %: % / PUT %: %)',
          v_patch_response.status, left(v_patch_response.content, 300),
          v_put_response.status, left(v_put_response.content, 300);
      end if;
      v_patch_response := v_put_response;
    elsif v_patch_response.status < 200 or v_patch_response.status >= 300 then
      raise exception 'Pancake rejected the items update (HTTP %): %', v_patch_response.status, left(v_patch_response.content, 300);
    end if;

    -- Did Pancake keep the new name / price? (It may put a stocked product's own values back.)
    if v_desc_changed or v_price_changed then
      begin
        v_resp := v_patch_response.content::jsonb;
        v_resp := case when jsonb_typeof(v_resp -> 'data') = 'object' then v_resp -> 'data' else v_resp end;
        select it into v_resp_item
        from jsonb_array_elements(case when jsonb_typeof(v_resp -> 'items') = 'array' then v_resp -> 'items' else '[]'::jsonb end) it
        where coalesce(it ->> 'line_id', it ->> 'id', it ->> 'order_line_id', it ->> 'order_item_id', it ->> 'item_id') = v_line_id
        limit 1;
        if v_resp_item is not null then
          if v_desc_changed and trim(coalesce(v_resp_item -> 'variation_info' ->> 'name', v_resp_item ->> 'name', '')) <> left(v_new_desc, 500) then
            v_desc_kept := false;
          end if;
          if v_price_changed and round(public.pancake_parse_decimal(coalesce(v_resp_item -> 'variation_info' ->> 'retail_price',
                                                                              v_resp_item ->> 'retail_price')), 2) is distinct from v_new_price then
            v_price_kept := false;
          end if;
        end if;
      exception when others then
        null; -- can't tell - assume it was kept
      end;
    end if;

    -- Pancake wipes bank_payments on any PATCH unless re-sent.
    if v_bank_payments is not null then
      begin
        perform extensions.http((
          'PATCH', v_url,
          array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
          'application/json', jsonb_build_object('bank_payments', v_bank_payments)::text
        )::extensions.http_request);
      exception when others then
        null;
      end;
    end if;

    begin
      perform public._sync_online_order_detail(v_order_id);
    exception when others then
      v_resynced := false;
    end;
  end if;

  -- Money follows price / quantity: (new price x new qty) - (old price x old qty) onto Money to Collect / Balance.
  if not v_price_kept then
    v_new_price := v_old_price;
  end if;
  if (v_price_changed and v_price_kept) or v_qty_changed then
    v_delta := round(v_new_price * v_new_qty - coalesce(v_old_price, 0) * coalesce(v_qty, 0)
                     - coalesce(v_disc_each, 0) * (v_new_qty - coalesce(v_qty, 0)), 2);
    if v_portal then
      update public."AutomatedOrderLines" set "Price" = v_new_price, "Quantity" = v_new_qty
       where "OrderNo" = v_order_id and "EntryNo"::text = v_line_id;
    end if;
    if v_delta <> 0 then
      update public."OnlineOrders"
         set "MoneyToCollect" = coalesce("MoneyToCollect", 0) + v_delta,
             "Balance" = coalesce("Balance", 0) + v_delta
       where "OrderID" = v_order_id;
      if v_portal then
        update public."AutomatedOrders" set "EstimatedTotal" = coalesce("EstimatedTotal", 0) + v_delta
         where "OrderNo" = v_order_id;
      end if;
    end if;
  end if;

  if v_desc_changed and v_desc_kept then
    insert into public."OrderLineEditHistory" ("OrderKind", "OrderNo", "LineNo", "Field", "OldValue", "NewValue", "ChangedBy")
    values ('Online', v_order_id, v_line_id, 'Description', v_old_desc, v_new_desc, p_admin_username);
  end if;
  if v_price_changed and v_price_kept then
    insert into public."OrderLineEditHistory" ("OrderKind", "OrderNo", "LineNo", "Field", "OldValue", "NewValue", "ChangedBy")
    values ('Online', v_order_id, v_line_id, 'Unit Price', to_char(v_old_price, 'FM999,999,990.00'),
            to_char(v_new_price, 'FM999,999,990.00'), p_admin_username);
  end if;
  if v_qty_changed then
    insert into public."OrderLineEditHistory" ("OrderKind", "OrderNo", "LineNo", "Field", "OldValue", "NewValue", "ChangedBy")
    values ('Online', v_order_id, v_line_id, 'Quantity', rtrim(to_char(v_qty, 'FM999,999,990.####'), '.'),
            rtrim(to_char(v_new_qty, 'FM999,999,990.####'), '.'), p_admin_username);
  end if;
  if v_note_changed then
    insert into public."OrderLineEditHistory" ("OrderKind", "OrderNo", "LineNo", "Field", "OldValue", "NewValue", "ChangedBy")
    values ('Online', v_order_id, v_line_id, 'Note', nullif(trim(coalesce(v_old_note, '')), ''), v_new_note, p_admin_username);
  end if;

  return jsonb_build_object(
    'description_changed', v_desc_changed,
    'description_kept', v_desc_kept,
    'price_changed', v_price_changed,
    'price_kept', v_price_kept,
    'quantity_changed', v_qty_changed,
    'note_changed', v_note_changed,
    'money_delta', v_delta,
    'resynced', v_resynced);
end;
$function$;

-- 2.
CREATE OR REPLACE FUNCTION public.admin_change_online_order_line_variant(p_admin_username text, p_admin_password text, p_order_id text, p_line_id text, p_variation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET statement_timeout TO '45000'
AS $function$
declare
  v_order_id text := trim(coalesce(p_order_id, ''));
  v_status text;
  v_new record;
  v_old_variation text;
  v_old_desc text;
  v_old_item text;
  v_old_note text;
  v_to_ship boolean;
  v_serial text;
  v_url text;
  v_get_response extensions.http_response;
  v_get_body jsonb;
  v_order_obj jsonb;
  v_bank_payments jsonb;
  v_items jsonb;
  v_body jsonb;
  v_patch_response extensions.http_response;
  v_put_response extensions.http_response;
  v_resynced boolean := true;
begin
  if not public.is_staff_authorized(p_admin_username, p_admin_password)
     or not public._can_change_order_line_item(p_admin_username) then
    raise exception 'Only a Super User or Sales User can change an order line''s item.';
  end if;

  select "Status" into v_status from public."OnlineOrders" where "OrderID" = v_order_id;
  if not found then
    raise exception 'Order % not found.', v_order_id;
  end if;
  -- To Ship is allowed (per "can we also change the to-ship but ... cannot change the items that has tagged
  -- serials already") - guarded below: no tagged serial, no SET line, no swap to a serial-tracked item.
  if lower(trim(coalesce(v_status, ''))) in ('packing', 'packed', 'shipped', 'delivered', 'completed',
                                             'received', 'canceled', 'cancelled', 'returned', 'returning', 'deleted') then
    raise exception 'Order % is % - the item can only be changed up to To Ship.', v_order_id, v_status;
  end if;
  v_to_ship := lower(trim(coalesce(v_status, ''))) = 'to ship';

  select * into v_new from public._order_line_variant_candidates() c where c.variation_id = trim(coalesce(p_variation_id, '')) limit 1;
  if not found then
    raise exception 'That product isn''t linked to a Pancake variant - pick another one.';
  end if;

  -- ---- Portal-only order: no Pancake order, edit the line here.
  if public._is_portal_only_online_order(v_order_id) then
    select nullif(trim(l."VariationId"), ''), l."Description",
           coalesce(nullif(trim(l."ItemCode"), ''), nullif(trim(l."product_display_id"), '')), l."Note"
      into v_old_variation, v_old_desc, v_old_item, v_old_note
    from public."OnlineOrderLines" l where l."OrderID" = v_order_id and l."LineID" = p_line_id;
    if not found then
      raise exception 'Line % is no longer on order % - close and reopen the order.', p_line_id, v_order_id;
    end if;
  else
    -- ---- Pancake order: rebuild ALL items from Pancake's own copy with this one line swapped.
    v_url := 'https://pos.pages.fm/api/v1/shops/1328301944/orders/' || v_order_id
      || '?api_key=' || public._pancake_api_key() || '&page_size=1000';
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
    perform extensions.http_set_curlopt('CURLOPT_USERAGENT', 'RSPetStopPortal/1.0');

    v_get_response := extensions.http_get(v_url);
    if v_get_response.status < 200 or v_get_response.status >= 300 then
      raise exception 'Could not read order % from Pancake (HTTP %). Please try again.', v_order_id, v_get_response.status;
    end if;
    v_get_body := v_get_response.content::jsonb;
    v_order_obj := case
      when jsonb_typeof(v_get_body -> 'data') = 'object' then v_get_body -> 'data'
      when jsonb_typeof(v_get_body -> 'order') = 'object' then v_get_body -> 'order'
      else v_get_body
    end;
    if jsonb_typeof(v_order_obj -> 'items') <> 'array' or jsonb_array_length(v_order_obj -> 'items') = 0 then
      raise exception 'Pancake returned no items for order % - nothing was changed.', v_order_id;
    end if;
    if jsonb_typeof(v_order_obj -> 'bank_payments') = 'object' then
      v_bank_payments := v_order_obj -> 'bank_payments';
    end if;

    create temp table if not exists _variant_swap_items (
      ord int, line_id text, variation_id text, item_code text, name text, detail text,
      quantity numeric, price numeric, note text,
      discount jsonb, is_bonus jsonb, is_discount_percent jsonb, is_wholesale jsonb
    ) on commit drop;
    truncate _variant_swap_items;

    insert into _variant_swap_items
    select
      e.ord::int,
      nullif(coalesce(it ->> 'line_id', it ->> 'id', it ->> 'order_line_id', it ->> 'order_item_id', it ->> 'item_id'), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'variation_id', it ->> 'variation_id', it ->> 'variationId', '')), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'product_display_id', it ->> 'product_display_id',
                           it -> 'variation_info' ->> 'display_id', '')), ''),
      nullif(trim(coalesce(it -> 'variation_info' ->> 'name', it ->> 'name', '')), ''),
      coalesce(it -> 'variation_info' ->> 'detail', it -> 'variation_info' ->> 'name', it ->> 'name'),
      public.pancake_parse_decimal(it ->> 'quantity'),
      public.pancake_parse_decimal(coalesce(it -> 'variation_info' ->> 'retail_price', it ->> 'retail_price')),
      it ->> 'note',
      case when jsonb_typeof(it -> 'discount_each_product') = 'number' then it -> 'discount_each_product' else '0'::jsonb end,
      case when jsonb_typeof(it -> 'is_bonus_product') = 'boolean' then it -> 'is_bonus_product' else 'false'::jsonb end,
      case when jsonb_typeof(it -> 'is_discount_percent') = 'boolean' then it -> 'is_discount_percent' else 'false'::jsonb end,
      case when jsonb_typeof(it -> 'is_wholesale') = 'boolean' then it -> 'is_wholesale' else 'false'::jsonb end
    from jsonb_array_elements(v_order_obj -> 'items') with ordinality as e(it, ord);

    select variation_id, coalesce(name, detail), item_code, note into v_old_variation, v_old_desc, v_old_item, v_old_note
    from _variant_swap_items where line_id = p_line_id;
    if not found then
      raise exception 'Line % is no longer on order % in Pancake - close and reopen the order, then try again.', p_line_id, v_order_id;
    end if;
  end if;

  if v_old_variation = v_new.variation_id then
    raise exception 'The line is already %.', v_new.label;
  end if;

  -- A serial tagged to the order for this line's item (by variant, or by item code for items without
  -- variants) locks the line - untag it first.
  select s."SerialNo" into v_serial from public."ItemSerialTracking" s
  where s."SoldOnlineOrderId" = v_order_id and s."Status" = 'SOLD'
    and ((v_old_variation is not null and coalesce(s."VariantCode", '') = v_old_variation)
         or (v_old_item is not null and s."ItemCode" = v_old_item
             and (v_old_variation is null or coalesce(s."VariantCode", '') = '')))
  limit 1;
  if v_serial is not null then
    raise exception 'Serial % is already tagged to this line''s item - the item can''t be changed now.', v_serial;
  end if;

  if v_to_ship then
    -- SET lines / SET parts: assembled and their serials reserved at Ready to Ship.
    if p_line_id like '%~SETMAT~%' or trim(coalesce(v_old_note, '')) like 'SET Material for %'
       or upper(coalesce(public._online_order_line_category(v_old_variation, v_old_item), '')) = 'SET' then
      raise exception 'Order % is at To Ship and this line is part of an assembled SET - it can only be changed before To Ship.', v_order_id;
    end if;
    -- The serial pick happened at Ready to Ship, so the new item would ship with no serial.
    if public._order_line_item_needs_serial(v_new.variation_id, v_new.item_code) then
      raise exception '% takes a serial and order % is already at To Ship (serials were picked at Ready to Ship) - it can only be changed to it before To Ship.', v_new.label, v_order_id;
    end if;
  end if;

  if public._is_portal_only_online_order(v_order_id) then
    update public."OnlineOrderLines"
       set "VariationId" = v_new.variation_id,
           "ItemCode" = v_new.item_code,
           "product_display_id" = v_new.item_code,
           "Description" = left(v_new.label, 500),
           "SyncedAtUtc" = now()
     where "OrderID" = v_order_id and "LineID" = p_line_id;
    -- Same swap on the portal source line, which the Order Confirmation / Invoice reads.
    update public."AutomatedOrderLines"
       set "VariationId" = v_new.variation_id,
           "ItemCode" = v_new.item_code,
           "ItemName" = left(v_new.label, 255)
     where "OrderNo" = v_order_id and "EntryNo"::text = p_line_id;
  else
    update _variant_swap_items
       set variation_id = v_new.variation_id, item_code = v_new.item_code, name = v_new.name, detail = v_new.label
     where line_id = p_line_id;

    select jsonb_agg(jsonb_build_object(
      'line_id', line_id,
      'discount_each_product', discount,
      'is_bonus_product', is_bonus,
      'is_discount_percent', is_discount_percent,
      'is_wholesale', is_wholesale,
      'one_time_product', variation_id is null,
      'quantity', case when coalesce(abs(quantity), 0) = 0 then 1 else abs(quantity) end,
      'variation_id', variation_id,
      'note', nullif(note, ''),
      'variation_info', jsonb_build_object(
        'detail', coalesce(detail, name),
        'fields', null,
        'display_id', item_code,
        'name', coalesce(name, item_code, 'Online Item'),
        'product_display_id', item_code,
        'retail_price', coalesce(price, 0),   -- the price agreed on the order stays
        'weight', 100
      )
    ) order by ord)
    into v_items
    from _variant_swap_items;

    v_body := jsonb_build_object('items', v_items);

    v_patch_response := extensions.http((
      'PATCH', v_url,
      array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
      'application/json', v_body::text
    )::extensions.http_request);

    if v_patch_response.status = 404 or v_patch_response.status = 405 then
      v_put_response := extensions.http((
        'PUT', v_url,
        array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
        'application/json', v_body::text
      )::extensions.http_request);
      if v_put_response.status < 200 or v_put_response.status >= 300 then
        raise exception 'Pancake rejected the items update (PATCH %: % / PUT %: %)',
          v_patch_response.status, left(v_patch_response.content, 300),
          v_put_response.status, left(v_put_response.content, 300);
      end if;
    elsif v_patch_response.status < 200 or v_patch_response.status >= 300 then
      raise exception 'Pancake rejected the items update (HTTP %): %', v_patch_response.status, left(v_patch_response.content, 300);
    end if;

    -- Pancake wipes bank_payments on any PATCH unless re-sent.
    if v_bank_payments is not null then
      begin
        perform extensions.http((
          'PATCH', v_url,
          array[extensions.http_header('Accept', 'application/json'), extensions.http_header('Expect', '')],
          'application/json', jsonb_build_object('bank_payments', v_bank_payments)::text
        )::extensions.http_request);
      exception when others then
        null;
      end;
    end if;

    begin
      perform public._sync_online_order_detail(v_order_id);
    exception when others then
      v_resynced := false;
    end;
  end if;

  insert into public."OrderLineVariantChanges"
    ("OrderKind", "OrderNo", "LineNo", "OldVariationId", "OldDescription", "NewVariationId", "NewDescription", "ChangedBy")
  values ('Online', v_order_id, p_line_id, v_old_variation, v_old_desc, v_new.variation_id, v_new.label, p_admin_username);

  return jsonb_build_object('old_description', v_old_desc, 'new_description', v_new.label, 'resynced', v_resynced);
end;
$function$;

-- 3. Backfill.
update public."AutomatedOrderLines" al
   set "Notes" = nullif(trim(coalesce(ol."Note", '')), ''),
       "ItemName" = left(ol."Description", 255),
       "ItemCode" = coalesce(nullif(trim(ol."ItemCode"), ''), al."ItemCode"),
       "VariationId" = coalesce(nullif(trim(ol."VariationId"), ''), al."VariationId")
  from public."OnlineOrderLines" ol
 where ol."OrderID" = al."OrderNo" and ol."LineID" = al."EntryNo"::text
   and nullif(trim(coalesce(ol."Description", '')), '') is not null
   and (coalesce(nullif(trim(al."Notes"), ''), '') is distinct from coalesce(nullif(trim(ol."Note"), ''), '')
        or coalesce(al."ItemName", '') is distinct from coalesce(left(ol."Description", 255), '')
        or coalesce(nullif(trim(ol."VariationId"), ''), al."VariationId") is distinct from al."VariationId");

-- Result: AO-00417 as the confirmation now shows it.
select line_no, line_code, line_description, line_amount, line_note
  from public.public_get_order_receipt('AO-00417');
