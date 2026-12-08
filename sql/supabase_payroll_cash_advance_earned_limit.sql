-- Cash advance limit: an employee can only advance what they've already earned.
-- Per "they are advancing the amount that they did not work on yet ... sometimes they advance then they do absent".
--
-- Max CA = pay for the days already logged in Timesheets that no Finalized payroll run has paid yet
--          minus every advance not yet deducted (Outstanding / Pending, or Applied to a run that is still Draft).
--
-- Day pay uses the same rates as the payroll run: Hourly = DailyRate / std hours per hour (+ overtime);
-- Weekly salary = MonthlySalary / days in that month; Semi-Monthly salary = MonthlySalary / std work days.
-- Hours past the standard day count as overtime x OT multiplier. Paid Rest Day is NOT counted (it is only
-- earned once the week is complete).
--
-- Enforced by a trigger on PayrollCashAdvances, so the Timesheets grid (admin_upsert_cash_advances_bulk),
-- Payroll Setup's log form (admin_add_cash_advance) and anything added later all go through it. Only a NEW
-- advance or a RAISED amount is checked - lowering, deleting, status changes (Applied, Xendit Pending ->
-- Outstanding) are never blocked.
--
-- Super users can override: the *_override wrappers below set a transaction flag and call the normal function.
-- Payroll officers get the error.
--
-- Run AFTER supabase_xendit_cash_advance_payouts.sql. Safe to re-run. Needs js/payrollTimesheets.js ?v=calimit1
-- and js/payrollSetup.js ?v=calimit1. Ends with ONE result.

-- ---------------------------------------------------------------------------
-- What an employee has earned (unpaid) and already advanced. p_exclude_advance_id: the advance being saved.

create or replace function public.payroll_cash_advance_limit(p_username text, p_exclude_advance_id uuid default null)
returns table(earned numeric, days_logged numeric, undeducted numeric, max_advance numeric)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_pay_type text;
  v_pay_cycle text;
  v_daily_rate numeric;
  v_monthly numeric;
  v_std_hours numeric;
  v_std_days numeric;
  v_ot numeric;
  v_earned numeric;
  v_days numeric;
  v_undeducted numeric;
begin
  select su."PayType", su."PayCycle", coalesce(su."DailyRate", 0), coalesce(su."MonthlySalary", 0)
    into v_pay_type, v_pay_cycle, v_daily_rate, v_monthly
    from public."StaffUsers" su
   where su."Username" = p_username;

  select coalesce("StandardHoursPerDay", 8), coalesce("StandardWorkDaysPerMonth", 26), coalesce("OvertimeMultiplier", 1.25)
    into v_std_hours, v_std_days, v_ot
    from public."PayrollCutoffSettings" where "Id" = 1;
  v_std_hours := coalesce(nullif(v_std_hours, 0), 8);
  v_std_days := coalesce(nullif(v_std_days, 0), 26);
  v_ot := coalesce(v_ot, 1.25);

  -- Logged days not inside the period of a Finalized run this employee is on (last 62 days only).
  with days as (
    select t."WorkDate" as d, t."HoursWorked" as h,
           case
             when v_pay_type = 'Hourly' then v_daily_rate
             when v_pay_cycle = 'SemiMonthly' then v_monthly / v_std_days
             else v_monthly / extract(day from (date_trunc('month', t."WorkDate") + interval '1 month' - interval '1 day'))
           end as day_rate
      from public."PayrollTimesheetEntries" t
     where t."Username" = p_username
       and t."HoursWorked" > 0
       and t."WorkDate" >= current_date - 62
       and not exists (
         select 1
           from public."PayrollRunLines" l
           join public."PayrollRuns" r on r."RunID" = l."RunID"
          where l."Username" = p_username
            and r."Status" = 'Finalized'
            and t."WorkDate" between r."PeriodStart" and r."PeriodEnd")
  )
  select coalesce(sum(least(h, v_std_hours) / v_std_hours * day_rate
                    + greatest(h - v_std_hours, 0) * (day_rate / v_std_hours) * v_ot), 0),
         coalesce(sum(least(h, v_std_hours) / v_std_hours), 0)
    into v_earned, v_days
    from days;

  select coalesce(sum(a."Amount"), 0)
    into v_undeducted
    from public."PayrollCashAdvances" a
    left join public."PayrollRuns" r on r."RunID" = a."AppliedToRunID"
   where a."Username" = p_username
     and (p_exclude_advance_id is null or a."AdvanceID" <> p_exclude_advance_id)
     and (a."Status" in ('Outstanding', 'Pending')
          or (a."Status" = 'Applied' and coalesce(r."Status", '') <> 'Finalized'));

  v_earned := round(v_earned, 2);
  return query select v_earned, round(v_days, 2), round(v_undeducted, 2), greatest(v_earned - v_undeducted, 0);
end;
$$;

revoke all on function public.payroll_cash_advance_limit(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The guard.

create or replace function public._cash_advance_limit_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_lim record;
  v_name text;
  fmt text := 'FM999,999,990.00';
begin
  if NEW."Status" not in ('Outstanding', 'Pending') then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and NEW."Username" = OLD."Username" and coalesce(NEW."Amount", 0) <= coalesce(OLD."Amount", 0) then
    return NEW; -- lowered or unchanged: always fine
  end if;
  if coalesce(current_setting('app.ca_limit_override', true), '') = 'on' then
    return NEW; -- super user override (admin_*_override)
  end if;

  select * into v_lim from public.payroll_cash_advance_limit(NEW."Username", NEW."AdvanceID");
  if coalesce(NEW."Amount", 0) > v_lim.max_advance then
    select coalesce("DisplayName", "Username") into v_name from public."StaffUsers" where "Username" = NEW."Username";
    raise exception 'Cash advance limit: % has earned P% so far (% day(s) logged, not yet paid)%, so the most they can advance now is P%. Log their days worked first, or ask a super user to approve it.',
      coalesce(v_name, NEW."Username"),
      to_char(v_lim.earned, fmt),
      trim(to_char(v_lim.days_logged, 'FM990.##')),
      case when v_lim.undeducted > 0 then ' and already has P' || to_char(v_lim.undeducted, fmt) || ' in advances not yet deducted' else '' end,
      to_char(v_lim.max_advance, fmt);
  end if;
  return NEW;
end;
$$;

drop trigger if exists cash_advance_limit_guard on public."PayrollCashAdvances";
create trigger cash_advance_limit_guard
  before insert or update of "Amount", "Username", "Status" on public."PayrollCashAdvances"
  for each row execute function public._cash_advance_limit_guard();

-- ---------------------------------------------------------------------------
-- Timesheets grid: each employee's numbers (the grid works out the row's max itself, adding back the
-- week's own saved advance).

create or replace function public.admin_list_cash_advance_limits(p_admin_username text, p_admin_password text)
returns table(username text, earned numeric, days_logged numeric, undeducted numeric, max_advance numeric)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  return query
    select su."Username"::text, l.earned, l.days_logged, l.undeducted, l.max_advance
      from public."StaffUsers" su
      cross join lateral public.payroll_cash_advance_limit(su."Username", null) l
     where su."IsActive" is true and su."PayCycle" is not null;
end;
$$;

grant execute on function public.admin_list_cash_advance_limits(text, text) to anon;

-- ---------------------------------------------------------------------------
-- Super user override wrappers: same inputs and result as the normal functions.

create or replace function public.admin_upsert_cash_advances_bulk_override(
  p_admin_username text,
  p_admin_password text,
  p_advance_date date,
  p_week_start date,
  p_week_end date,
  p_entries jsonb
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password)
     or not public._is_active_super_user(p_admin_username) then
    return query select false, 'Only a super user can approve a cash advance above the limit.'::text;
    return;
  end if;
  perform set_config('app.ca_limit_override', 'on', true);
  return query select * from public.admin_upsert_cash_advances_bulk(
    p_admin_username, p_admin_password, p_advance_date, p_week_start, p_week_end, p_entries);
end;
$$;

grant execute on function public.admin_upsert_cash_advances_bulk_override(text, text, date, date, date, jsonb) to anon;

create or replace function public.admin_add_cash_advance_override(
  p_admin_username text,
  p_admin_password text,
  p_username text,
  p_advance_date date,
  p_amount numeric,
  p_notes text default null,
  p_method text default 'Cash'
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password)
     or not public._is_active_super_user(p_admin_username) then
    return query select false, 'Only a super user can approve a cash advance above the limit.'::text;
    return;
  end if;
  perform set_config('app.ca_limit_override', 'on', true);
  return query select * from public.admin_add_cash_advance(
    p_admin_username, p_admin_password, p_username, p_advance_date, p_amount, p_notes, p_method);
end;
$$;

grant execute on function public.admin_add_cash_advance_override(text, text, text, date, numeric, text, text) to anon;

-- ---------------------------------------------------------------------------
-- Result: today's limit per active employee.
select su."DisplayName" as employee, su."PayType" as pay_type, su."PayCycle" as pay_cycle, l.*
  from public."StaffUsers" su
  cross join lateral public.payroll_cash_advance_limit(su."Username", null) l
 where su."IsActive" is true and su."PayCycle" is not null
 order by su."DisplayName";
