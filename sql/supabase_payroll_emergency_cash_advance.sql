-- Emergency Cash Advance (Employee Timesheets weekly grid).
-- Run AFTER supabase_xendit_cash_advance_payouts.sql / supabase_payroll_cash_advance_earned_limit.sql
-- (this replaces the live admin_upsert_cash_advances_bulk and admin_list_cash_advances).
--
-- Next to the regular weekly Cash Advance, each employee can now get ONE Emergency Cash Advance per week.
-- It is a normal PayrollCashAdvances row with "IsEmergency" = true, so everything else treats it like any
-- other advance: same Cash / Digital / Xendit method, same fund-balance check, same earned limit (the two
-- together must fit under Max CA; a super user can still approve above it), deducted by the next payroll
-- run like the regular one. Its ledger line is labelled 'Emergency Cash Advance' (EntryType stays 'CashAdvance').
--
-- p_entries items accept "emergency": true. Without it an entry is the regular advance, as before.
-- Safe to re-run.

alter table public."PayrollCashAdvances"
  add column if not exists "IsEmergency" boolean not null default false;

create or replace function public.admin_upsert_cash_advances_bulk(p_admin_username text, p_admin_password text, p_advance_date date, p_week_start date, p_week_end date, p_entries jsonb)
 returns table(success boolean, message text)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_entry jsonb;
  v_username text;
  v_amount numeric;
  v_method text;
  v_emergency boolean;
  v_existing_id uuid;
  v_new_id uuid;
  v_display_name text;
  v_old_amount numeric;
  v_old_method text;
  v_sim_cash numeric;
  v_sim_digital numeric;
  v_no_account text[] := '{}';
  v_locked text[] := '{}';
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;

  if p_advance_date is null or p_week_start is null or p_week_end is null then
    return query select false, 'A valid advance date and week range are required.'::text;
    return;
  end if;

  -- Pass 1: validate (see supabase_payroll_cash_advance_balance_guard.sql).
  v_sim_cash := public.payroll_fund_balance('Cash');
  v_sim_digital := public.payroll_fund_balance('Digital');

  for v_entry in select * from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb))
  loop
    v_username := v_entry->>'username';
    v_amount := round(coalesce(nullif(v_entry->>'amount', '')::numeric, 0), 2);
    v_method := v_entry->>'method';
    v_emergency := coalesce((v_entry->>'emergency')::boolean, false);
    if coalesce(v_method, '') not in ('Cash', 'Digital', 'Xendit') then
      v_method := 'Cash';
    end if;

    select "DisplayName" into v_display_name from public."StaffUsers" where "Username" = v_username;
    if not found then
      continue;
    end if;

    v_existing_id := null;
    select "AdvanceID", "Amount", "Method" into v_existing_id, v_old_amount, v_old_method
      from public."PayrollCashAdvances"
      where "Username" = v_username and "Status" in ('Outstanding', 'Pending')
        and "IsEmergency" = v_emergency
        and "AdvanceDate" between p_week_start and p_week_end
      order by "AdvanceDate"
      limit 1;

    if v_existing_id is not null and public._cash_advance_payout_locked(v_existing_id) then
      if v_amount <> v_old_amount or v_method <> v_old_method then
        v_locked := v_locked || (coalesce(v_display_name, v_username) || case when v_emergency then ' (emergency)' else '' end);
      end if;
      continue;   -- sent / paid through Xendit: left exactly as it is
    end if;

    if v_amount > 0 and v_method = 'Xendit' and not public._staff_has_payout_account(v_username) then
      v_no_account := v_no_account || coalesce(v_display_name, v_username);
    end if;

    if v_existing_id is not null then
      if v_old_method = 'Cash' then v_sim_cash := v_sim_cash + v_old_amount;
      elsif v_old_method = 'Digital' then v_sim_digital := v_sim_digital + v_old_amount;
      end if;
    end if;
    if v_amount > 0 then
      if v_method = 'Cash' then v_sim_cash := v_sim_cash - v_amount;
      elsif v_method = 'Digital' then v_sim_digital := v_sim_digital - v_amount;
      end if;
    end if;
  end loop;

  if cardinality(v_locked) > 0 then
    return query select false,
      ('Already sent through Xendit, so it can''t be changed: ' || array_to_string(v_locked, ', ') ||
       '. Nothing was saved - put the amount and method back.')::text;
    return;
  end if;
  if cardinality(v_no_account) > 0 then
    return query select false,
      ('No Xendit payout account for: ' || array_to_string(v_no_account, ', ') ||
       '. Add it in Payroll Setup (Edit > Salary Payout) or pick Cash / Digital. Nothing was saved.')::text;
    return;
  end if;
  if v_sim_cash < 0 then
    return query select false,
      ('Insufficient Cash on Hand to save these Cash Advances - short by ' || to_char(-v_sim_cash, 'FM999,999,990.00') ||
       '. This will not go through - log a Cash funding entry first.')::text;
    return;
  end if;
  if v_sim_digital < 0 then
    return query select false,
      ('Insufficient Digital on Hand to save these Cash Advances - short by ' || to_char(-v_sim_digital, 'FM999,999,990.00') ||
       '. This will not go through - log a Digital funding entry first.')::text;
    return;
  end if;

  -- Pass 2: write.
  for v_entry in select * from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb))
  loop
    v_username := v_entry->>'username';
    v_amount := round(coalesce(nullif(v_entry->>'amount', '')::numeric, 0), 2);
    v_method := v_entry->>'method';
    v_emergency := coalesce((v_entry->>'emergency')::boolean, false);
    if coalesce(v_method, '') not in ('Cash', 'Digital', 'Xendit') then
      v_method := 'Cash';
    end if;

    select "DisplayName" into v_display_name from public."StaffUsers" where "Username" = v_username;
    if not found then
      continue;
    end if;

    v_existing_id := null;
    select "AdvanceID" into v_existing_id
      from public."PayrollCashAdvances"
      where "Username" = v_username and "Status" in ('Outstanding', 'Pending')
        and "IsEmergency" = v_emergency
        and "AdvanceDate" between p_week_start and p_week_end
      order by "AdvanceDate"
      limit 1;

    if v_existing_id is not null and public._cash_advance_payout_locked(v_existing_id) then
      continue;
    end if;

    if v_amount > 0 then
      if v_existing_id is not null then
        -- A changed amount / method needs approving again (the SET expressions see the old values).
        update public."PayrollCashAdvances"
           set "Amount" = v_amount, "Method" = v_method,
               "Status" = case when v_method = 'Xendit' then 'Pending' else 'Outstanding' end,
               "SubmittedBy" = case when "Amount" = v_amount and "Method" = v_method then "SubmittedBy" end,
               "SubmittedAtUtc" = case when "Amount" = v_amount and "Method" = v_method then "SubmittedAtUtc" end
         where "AdvanceID" = v_existing_id;
        update public."PayrollLedgerEntries" set "Amount" = v_amount, "Method" = v_method where "SourceAdvanceID" = v_existing_id;
      else
        insert into public."PayrollCashAdvances" ("Username", "AdvanceDate", "Amount", "Method", "Status", "IsEmergency", "CreatedBy")
        values (v_username, p_advance_date, v_amount, v_method,
                case when v_method = 'Xendit' then 'Pending' else 'Outstanding' end, v_emergency, p_admin_username)
        returning "AdvanceID" into v_new_id;

        insert into public."PayrollLedgerEntries"
          ("Username", "DisplayName", "PeriodStart", "PeriodEnd", "PayDate", "EntryType", "Label", "Amount", "Method", "SourceAdvanceID", "PostedBy")
        values (v_username, v_display_name, p_advance_date, p_advance_date, p_advance_date, 'CashAdvance',
                case when v_emergency then 'Emergency Cash Advance' else 'Cash Advance' end,
                v_amount, v_method, v_new_id, p_admin_username);
      end if;
    elsif v_existing_id is not null then
      delete from public."PayrollLedgerEntries" where "SourceAdvanceID" = v_existing_id;
      delete from public."PayrollCashAdvances" where "AdvanceID" = v_existing_id;
    end if;
  end loop;

  return query select true, 'Cash advances saved.'::text;
end;
$function$;

grant execute on function public.admin_upsert_cash_advances_bulk(text, text, date, date, date, jsonb) to anon;

-- admin_list_cash_advances: + is_emergency (new output column, so drop and recreate).
drop function if exists public.admin_list_cash_advances(text, text, text, text, date, date, int, int);

create function public.admin_list_cash_advances(p_admin_username text, p_admin_password text, p_username text default null, p_status text default null, p_date_start date default null, p_date_end date default null, p_page integer default 1, p_page_size integer default 50)
 returns table(advance_id uuid, username text, display_name text, employee_no text, advance_date date, amount numeric, method text, notes text, status text, applied_to_run_id uuid, applied_at_utc timestamp with time zone, created_by text, created_at_utc timestamp with time zone, total_count bigint, is_emergency boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_page_size int := least(greatest(coalesce(p_page_size, 50), 1), 200);
  v_page int := greatest(coalesce(p_page, 1), 1);
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return query
    select a."AdvanceID", a."Username"::text, su."DisplayName"::text, su."EmployeeNo"::text, a."AdvanceDate", a."Amount", a."Method"::text, a."Notes"::text,
           a."Status"::text, a."AppliedToRunID", a."AppliedAtUtc", a."CreatedBy"::text, a."CreatedAtUtc",
           count(*) over(), a."IsEmergency"
    from public."PayrollCashAdvances" a
    join public."StaffUsers" su on su."Username" = a."Username"
    where (p_username is null or a."Username" = p_username)
      and (p_status is null or a."Status" = p_status)
      and (p_date_start is null or a."AdvanceDate" >= p_date_start)
      and (p_date_end is null or a."AdvanceDate" <= p_date_end)
    order by a."AdvanceDate" desc, a."CreatedAtUtc" desc
    limit v_page_size offset (v_page - 1) * v_page_size;
end;
$function$;

grant execute on function public.admin_list_cash_advances(text, text, text, text, date, date, int, int) to anon;
