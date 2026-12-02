-- Advance Orders: line changes made on the PORTAL flow down to the desktop POS - per "i want if the online order
-- change the local POS will be changed as well".
--
-- Recalculate (supabase_advance_order_recalculate_custom_line.sql) and Change Item
-- (supabase_advance_order_change_item_production_manager.sql) keep their change in AdvanceOrderLineOverrides, which
-- holds it on the portal through every POS push - but the POS's own dbo.AdvanceOrderLines kept the old
-- description / variant. Now the POS (5-minute advance order sync, updated build) asks first:
--   pos_get_advance_order_line_changes()  -> overrides it hasn't applied yet (POS lines only - a portal "-X" line
--                                            from Exchange / a split doesn't exist on the POS)
--   ... writes Description + VariationId onto its local line, then ...
--   pos_ack_advance_order_line_changes(p_rows) -> marks them applied (PosAppliedAtUtc) and sets PosVariationId to
--                                            the new variant, since that's what the POS now sends. Only rows
--                                            the POS actually has are acked, so another branch's POS still gets
--                                            its own. A change made after the POS read it stays un-acked.
-- Quantity / amount overrides (Exchange, split) are NOT pulled - the POS's totals and balance stay its own.
-- Older POS builds don't ask: nothing changes for them (the portal keeps showing the change as before).
--
-- Same no-login access as pos_get_advance_order_portal_payments. Run AFTER
-- supabase_advance_order_recalculate_custom_line.sql. Safe to re-run. No data changes. Needs the POS build with
-- PullAdvanceOrderLineChangesFromPortalAsync (OnlinefunctionsEvents.cs).

alter table public."AdvanceOrderLineOverrides" add column if not exists "PosAppliedAtUtc" timestamptz;

-- ============================================================================
-- 1. What the POS hasn't applied yet
-- ============================================================================
drop function if exists public.pos_get_advance_order_line_changes();

create or replace function public.pos_get_advance_order_line_changes()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'transaction_no', o."TransactionNo",
           'line_no', o."LineNo",
           'variation_id', nullif(trim(o."VariationId"), ''),
           'description', o."Description",
           'changed_at', o."ChangedAtUtc")
         order by o."ChangedAtUtc"), '[]'::jsonb)
  from (
    select o.*
    from public."AdvanceOrderLineOverrides" o
    join public."AdvanceOrders" a on a."TransactionNo" = o."TransactionNo"
    where o."LineNo" !~ '-'                                   -- POS lines only
      and nullif(trim(coalesce(o."Description", '')), '') is not null
      and (o."PosAppliedAtUtc" is null or o."PosAppliedAtUtc" < o."ChangedAtUtc")
      and coalesce(a."IsVoid", false) = false
      and a."Date" >= (now() at time zone 'Asia/Manila')::date - 180
    order by o."ChangedAtUtc"
    limit 500
  ) o;
$$;

grant execute on function public.pos_get_advance_order_line_changes() to anon;

-- ============================================================================
-- 2. The POS applied these
-- ============================================================================
drop function if exists public.pos_ack_advance_order_line_changes(jsonb);

create or replace function public.pos_ack_advance_order_line_changes(p_rows jsonb)   -- [{transaction_no, line_no, changed_at}]
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return 0;
  end if;
  update public."AdvanceOrderLineOverrides" o
     set "PosAppliedAtUtc" = now(),
         -- the POS now sends this variant, so it's the new "POS original" for the override trigger
         "PosVariationId" = nullif(trim(o."VariationId"), '')
    from jsonb_to_recordset(p_rows) as x(transaction_no text, line_no text, changed_at timestamptz)
   where o."TransactionNo" = trim(x.transaction_no)
     and o."LineNo" = trim(x.line_no)
     and o."ChangedAtUtc" <= x.changed_at + interval '1 millisecond';   -- a newer change stays pending
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

grant execute on function public.pos_ack_advance_order_line_changes(jsonb) to anon;

notify pgrst, 'reload schema';

-- Result: one row - changes waiting for the POS right now.
select
  (select count(*) from pg_proc where proname in ('pos_get_advance_order_line_changes', 'pos_ack_advance_order_line_changes')) as functions,
  jsonb_array_length(public.pos_get_advance_order_line_changes()) as changes_waiting_for_pos;
