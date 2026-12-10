-- New Staff Role "Livestock: Log Only" - per "tina - dont let him reverse.. just logging" (2026-12-10).
-- Staff with this role can log Livestock Losses but can never reverse (Undo) a report, not even
-- their own within 3 days. Store Manager / Summary rights are otherwise unchanged.
--
-- 1. LivestockLogOnly added to the allowed Staff Roles (User Setup > Employee > Roles).
-- 2. staff_list_livestock_losses: can_reverse is false for this role (hides the Undo button).
-- 3. staff_reverse_livestock_loss: refuses this role server-side.
-- 4. Gives the role to tina.
--
-- Run AFTER supabase_sales_manager_role.sql (current role list) and supabase_livestock_losses.sql.
-- Any future file that adds a role must keep 'SalesManager' and 'LivestockLogOnly' in the list.
-- Do NOT re-run supabase_livestock_losses.sql after this one without re-running this file.
-- Safe to re-run. Needs js/userSetup.js ?v=livelog1.

-- ---------------------------------------------------------------------------
-- 1. Allowed roles (+ LivestockLogOnly)

alter table public."StaffUsers" drop constraint if exists "CK_StaffUsers_StaffRoles";
alter table public."StaffUsers"
  add constraint "CK_StaffUsers_StaffRoles"
  check ("StaffRoles" <@ array['StandMaker', 'TankMaker', 'Dispatcher', 'Cashier', 'ProductionManager', 'AllBranchFabrication', 'CatalogEditor', 'SalesManager', 'LivestockLogOnly']::text[]);

create or replace function public.admin_set_staff_user_roles(
  p_admin_username text,
  p_admin_password text,
  p_target_username text,
  p_roles text[]
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_roles text[] := coalesce(
    (select array_agg(distinct r order by r) from unnest(coalesce(p_roles, '{}')) r where nullif(trim(r), '') is not null),
    '{}'
  );
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;

  if not (v_roles <@ array['StandMaker', 'TankMaker', 'Dispatcher', 'Cashier', 'ProductionManager', 'AllBranchFabrication', 'CatalogEditor', 'SalesManager', 'LivestockLogOnly']::text[]) then
    return query select false, 'Roles must be Stand Maker, Tank Maker, Dispatcher, Cashier, Production Manager, All-Branch Fabrication, Catalog Editor, Sales Manager, or Livestock: Log Only.'::text;
    return;
  end if;

  update public."StaffUsers"
  set "StaffRoles" = v_roles,
      -- A Sales Manager is a Sales User plus extra rights.
      "SalesUser" = case when 'SalesManager' = any(v_roles) then true else "SalesUser" end
  where "Username" = p_target_username;

  if not found then
    return query select false, 'That user no longer exists.'::text;
    return;
  end if;

  return query select true, 'Roles updated.'::text;
end;
$$;

grant execute on function public.admin_set_staff_user_roles(text, text, text, text[]) to anon;

-- ---------------------------------------------------------------------------
-- Helper: caller has the Livestock: Log Only role (Super Users never do).

create or replace function public._livestock_log_only(p_username text)
returns boolean
language sql
security definer
set search_path = public, extensions
stable
as $$
  select coalesce((select 'LivestockLogOnly' = any(coalesce(u."StaffRoles", '{}')) and not coalesce(u."SuperUser", false)
                     from public."StaffUsers" u where u."Username" = p_username), false);
$$;

revoke execute on function public._livestock_log_only(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. List (can_reverse off for log-only)

create or replace function public.staff_list_livestock_losses(
  p_admin_username text,
  p_admin_password text,
  p_status text default null,
  p_search text default null,
  p_page int default 1,
  p_page_size int default 25
)
returns table(
  id int, report_no text, warehouse_id text, warehouse_name text, loss_date date, note text, photo_url text,
  status text, reported_by text, reported_at_utc timestamptz, reversed_by text, reversed_at_utc timestamptz,
  reverse_reason text, total_qty numeric, lines jsonb, can_reverse boolean, total_count bigint
)
language plpgsql
security definer
set search_path = public, extensions
stable
as $$
declare
  v_is_super boolean;
  v_is_manager boolean;
  v_caller_warehouse text;
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_size int := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_search text := nullif(trim(coalesce(p_search, '')), '');
begin
  select c.is_super, c.is_store_manager, c.warehouse_name into v_is_super, v_is_manager, v_caller_warehouse
    from public._livestock_caller(p_admin_username, p_admin_password) c;

  return query
    select
      r."Id", r."ReportNo"::text, r."WarehouseId"::text, w."Name"::text, r."LossDate", r."Note"::text, r."PhotoUrl"::text,
      r."Status"::text, r."ReportedBy"::text, r."ReportedAtUtc", r."ReversedBy"::text, r."ReversedAtUtc", r."ReverseReason"::text,
      (select coalesce(sum(l."Quantity"), 0) from public."LivestockLossLines" l where l."ReportId" = r."Id"),
      (select coalesce(jsonb_agg(jsonb_build_object(
                'line_no', l."LineNo", 'item_code', l."ItemCode", 'item_name', i."Name",
                'variant_id', l."VariantId", 'variant_name', v."VariantName",
                'quantity', l."Quantity", 'cause', l."Cause", 'note', l."Note",
                'unit_cost', case when v_is_super then l."UnitCost" end,
                'on_hand_before', l."OnHandBefore"
              ) order by l."LineNo"), '[]'::jsonb)
         from public."LivestockLossLines" l
         left join public."Items" i on i."Code" = l."ItemCode"
         left join public."Variants" v on v."VariationId" = l."VariantId"
        where l."ReportId" = r."Id"),
      (r."Status" = 'Posted' and not public._livestock_log_only(p_admin_username) and (v_is_super
        or ((r."ReportedBy" = p_admin_username or v_is_manager) and r."ReportedAtUtc" > now() - interval '3 days'))),
      count(*) over ()
    from public."LivestockLossReports" r
    left join public."Warehouses" w on w."ID" = r."WarehouseId"
    where (nullif(trim(coalesce(p_status, '')), '') is null or r."Status" = trim(p_status))
      and (v_is_super or lower(trim(coalesce(w."Name", ''))) = lower(trim(coalesce(v_caller_warehouse, '~none~'))))
      and (v_search is null
           or r."ReportNo" ilike '%' || v_search || '%'
           or exists (select 1 from public."LivestockLossLines" l
                      left join public."Items" i on i."Code" = l."ItemCode"
                      where l."ReportId" = r."Id"
                        and (l."ItemCode" ilike '%' || v_search || '%' or i."Name" ilike '%' || v_search || '%')))
    order by r."LossDate" desc, r."Id" desc
    limit v_size offset (v_page - 1) * v_size;
end;
$$;

grant execute on function public.staff_list_livestock_losses(text, text, text, text, int, int) to anon;

-- ---------------------------------------------------------------------------
-- 3. Reverse (refused for log-only)

create or replace function public.staff_reverse_livestock_loss(
  p_admin_username text,
  p_admin_password text,
  p_id int,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_is_super boolean;
  v_is_manager boolean;
  v_caller_warehouse text;
  v_report record;
  v_warehouse_name text;
  v_entry record;
  v_transaction_no bigint;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  select c.is_super, c.is_store_manager, c.warehouse_name into v_is_super, v_is_manager, v_caller_warehouse
    from public._livestock_caller(p_admin_username, p_admin_password) c;

  if v_reason is null then
    raise exception 'Give a reason for reversing this report.';
  end if;

  if public._livestock_log_only(p_admin_username) then
    raise exception 'Your account can log livestock losses but not reverse them - ask a Super User.';
  end if;

  select * into v_report from public."LivestockLossReports" where "Id" = p_id for update;
  if not found then
    raise exception 'Livestock loss report not found.';
  end if;
  if v_report."Status" <> 'Posted' then
    raise exception 'This report is already reversed.';
  end if;

  if not v_is_super then
    select w."Name" into v_warehouse_name from public."Warehouses" w where w."ID" = v_report."WarehouseId";
    if lower(trim(coalesce(v_warehouse_name, ''))) <> lower(trim(coalesce(v_caller_warehouse, '~none~'))) then
      raise exception 'You can only reverse reports at your own location.';
    end if;
    if v_report."ReportedBy" <> p_admin_username and not v_is_manager then
      raise exception 'Only the person who reported it, a Store Manager or a Super User can reverse it.';
    end if;
    if v_report."ReportedAtUtc" <= now() - interval '3 days' then
      raise exception 'Reports older than 3 days can only be reversed by a Super User.';
    end if;
  end if;

  v_transaction_no := nextval('public.ile_transaction_no_seq');

  -- Mirror each original entry back in; ReversesEntryNo's unique index stops a double reversal.
  for v_entry in
    select e.* from public."ItemLedgerEntries" e
    where e."TransactionNo" = v_report."TransactionNo"
      and e."DocumentType" = 'Livestock Loss'
      and e."DocumentNo" = v_report."ReportNo"
    order by e."EntryNo"
  loop
    perform public._ile_post(
      'Positive Adjmt.', v_entry."ItemCode", v_entry."VariantId", v_entry."WarehouseId", -v_entry."Quantity",
      public._ile_today(), 'Livestock Loss Reversal', v_report."ReportNo",
      left('Reversed livestock loss - ' || v_reason || ' (by ' || p_admin_username || ')', 500),
      v_transaction_no, p_admin_username, v_entry."EntryNo", false
    );
  end loop;

  update public."LivestockLossReports"
     set "Status" = 'Reversed', "ReversedBy" = p_admin_username, "ReversedAtUtc" = now(),
         "ReverseReason" = v_reason, "ReverseTransactionNo" = v_transaction_no
   where "Id" = p_id;
end;
$$;

grant execute on function public.staff_reverse_livestock_loss(text, text, int, text) to anon;

-- ---------------------------------------------------------------------------
-- 4. tina: log only

update public."StaffUsers"
   set "StaffRoles" = (select array_agg(distinct r order by r) from unnest(coalesce("StaffRoles", '{}') || array['LivestockLogOnly']) r)
 where "Username" = 'tina';
