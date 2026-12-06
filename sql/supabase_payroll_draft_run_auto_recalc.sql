-- Draft payroll runs follow timesheet changes automatically.
--
-- Before: admin_create_payroll_run read the timesheets once; re-saving / editing / deleting hours
-- afterwards left the run on the old numbers (you had to delete + recreate the draft).
-- Now: a trigger on PayrollTimesheetEntries recalculates the employee's line in every DRAFT run whose
-- period covers the changed day. Finalized runs are never touched.
--
-- What is recalculated: Base Pay / Days Worked / Daily Rate (+ breakdown), the auto "Overtime (x hrs)"
-- item and the auto "Paid Rest Day" item. Cash advance deductions and anything added by hand stay.
-- The pay math moved, unchanged, out of admin_create_payroll_run into payroll_apply_timesheet_pay so
-- creating a run and recalculating one can never drift apart.
--
-- Safe to re-run. Run AFTER supabase_payroll_run_skip_already_covered.sql / supabase_payroll_cash_advances.sql
-- (it replaces the latest admin_create_payroll_run - same body apart from the pay block).

-- 1. Mark system-generated items so a recalculation only replaces those (officers add their own
--    "Overtime 3hrs" / "Paid Rest Day (Last Week)" style items by hand - never touch those).
alter table public."PayrollRunLineItems" add column if not exists "IsAuto" boolean not null default false;

-- Backfill: existing DRAFT runs' items that admin_create_payroll_run itself generated (exact labels).
update public."PayrollRunLineItems" i
   set "IsAuto" = true
  from public."PayrollRunLines" l
  join public."PayrollRuns" r on r."RunID" = l."RunID"
 where i."LineID" = l."LineID"
   and r."Status" <> 'Finalized'
   and i."ItemType" = 'Addition'
   and i."IsAuto" = false
   and (i."Label" ~ '^Overtime \([0-9]+\.[0-9]{2} hrs\)$' or i."Label" = 'Paid Rest Day');

-- 2. Shared per-line pay calculation (was inline in admin_create_payroll_run's loop).
create or replace function public.payroll_apply_timesheet_pay(p_line_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_run_id uuid;
  v_status text;
  p_pay_cycle text;
  p_period_start date;
  p_period_end date;
  v_username text;
  v_pay_type text;
  v_daily_rate numeric;
  v_has_paid_rest_day boolean;
  v_monthly_salary numeric;
  v_std_hours_per_day numeric;
  v_std_work_days_per_month numeric;
  v_ot_multiplier numeric;
  v_hourly_rate numeric;
  v_regular_hours numeric;
  v_overtime_hours numeric;
  v_undertime_hours numeric;
  v_undertime_days numeric;
  v_expected_days numeric;
  v_days_worked numeric;
  v_base_pay numeric;
  v_overtime_amount numeric;
  v_daily_rate_breakdown jsonb;
begin
  select r."RunID", r."Status", r."PayCycle", r."PeriodStart", r."PeriodEnd", l."Username",
         su."PayType", su."DailyRate", su."HasPaidRestDay", su."MonthlySalary"
    into v_run_id, v_status, p_pay_cycle, p_period_start, p_period_end, v_username,
         v_pay_type, v_daily_rate, v_has_paid_rest_day, v_monthly_salary
    from public."PayrollRunLines" l
    join public."PayrollRuns" r on r."RunID" = l."RunID"
    join public."StaffUsers" su on su."Username" = l."Username"
   where l."LineID" = p_line_id;

  if v_run_id is null or v_status = 'Finalized' then
    return;
  end if;

  select coalesce("StandardHoursPerDay", 8), coalesce("StandardWorkDaysPerMonth", 26), coalesce("OvertimeMultiplier", 1.25)
    into v_std_hours_per_day, v_std_work_days_per_month, v_ot_multiplier
    from public."PayrollCutoffSettings"
   where "Id" = 1;

  v_std_hours_per_day := coalesce(v_std_hours_per_day, 8);
  v_std_work_days_per_month := coalesce(v_std_work_days_per_month, 26);
  v_ot_multiplier := coalesce(v_ot_multiplier, 1.25);

  -- Replace only what this function generates; cash advances and hand-added items stay.
  delete from public."PayrollRunLineItems" where "LineID" = p_line_id and "IsAuto" = true;

  if v_pay_type = 'Hourly' then
    v_hourly_rate := case when v_std_hours_per_day > 0 then coalesce(v_daily_rate, 0) / v_std_hours_per_day else 0 end;

    select coalesce(sum(least(t."HoursWorked", v_std_hours_per_day)), 0),
           coalesce(sum(greatest(t."HoursWorked" - v_std_hours_per_day, 0)), 0)
      into v_regular_hours, v_overtime_hours
      from public."PayrollTimesheetEntries" t
     where t."Username" = v_username
       and t."WorkDate" between p_period_start and p_period_end;

    v_base_pay := round(v_regular_hours * v_hourly_rate, 2);
    update public."PayrollRunLines"
       set "BasePay" = v_base_pay, "DaysWorked" = v_regular_hours, "DailyRate" = round(v_hourly_rate, 2)
     where "LineID" = p_line_id;

    if v_overtime_hours > 0 and v_hourly_rate > 0 then
      insert into public."PayrollRunLineItems" ("LineID", "ItemType", "Label", "Amount", "IsAuto")
      values (
        p_line_id, 'Addition',
        'Overtime (' || trim(to_char(v_overtime_hours, 'FM999990.00')) || ' hrs)',
        round(v_overtime_hours * v_hourly_rate * v_ot_multiplier, 2),
        true
      );
    end if;
  elsif p_pay_cycle = 'SemiMonthly' then
    -- Fixed per-cutoff Base Pay (seeded as MonthlySalary / 2 when the run was created) - not
    -- recomputed here. Only overtime depends on the timesheets.
    v_daily_rate := case when v_std_work_days_per_month > 0 then round(v_monthly_salary / v_std_work_days_per_month, 2) else 0 end;
    v_hourly_rate := case when v_std_hours_per_day > 0 then v_daily_rate / v_std_hours_per_day else 0 end;

    select coalesce(sum(greatest(t."HoursWorked" - v_std_hours_per_day, 0)), 0)
      into v_overtime_hours
      from public."PayrollTimesheetEntries" t
     where t."Username" = v_username
       and t."WorkDate" between p_period_start and p_period_end;

    if v_overtime_hours > 0 and v_hourly_rate > 0 then
      insert into public."PayrollRunLineItems" ("LineID", "ItemType", "Label", "Amount", "IsAuto")
      values (
        p_line_id, 'Addition',
        'Overtime (' || trim(to_char(v_overtime_hours, 'FM999990.00')) || ' hrs)',
        round(v_overtime_hours * v_hourly_rate * v_ot_multiplier, 2),
        true
      );
    end if;

    update public."PayrollRunLines"
       set "DaysWorked" = null, "DailyRate" = v_daily_rate, "DailyRateBreakdown" = null
     where "LineID" = p_line_id;
  else
    -- Weekly Salary: price every calendar day against that day's own month length.
    with raw_days as (
      select
        date_trunc('month', d.work_date) as month_key,
        greatest(coalesce(t."HoursWorked", 0) - v_std_hours_per_day, 0) as overtime_hours,
        greatest(v_std_hours_per_day - coalesce(t."HoursWorked", 0), 0) as undertime_hours,
        v_monthly_salary / extract(day from (date_trunc('month', d.work_date) + interval '1 month' - interval '1 day')) as daily_rate
      from generate_series(p_period_start, p_period_end, interval '1 day') as d(work_date)
      left join public."PayrollTimesheetEntries" t
        on t."Username" = v_username and t."WorkDate" = d.work_date::date
    ),
    month_grouped as (
      select
        month_key,
        max(daily_rate) as daily_rate,
        count(*) as days_in_period,
        sum(overtime_hours) as overtime_hours,
        sum(undertime_hours) as undertime_hours,
        sum(case when v_std_hours_per_day > 0 then (v_std_hours_per_day - undertime_hours) / v_std_hours_per_day else 0 end) as days_worked,
        sum(overtime_hours * (case when v_std_hours_per_day > 0 then daily_rate / v_std_hours_per_day else 0 end) * v_ot_multiplier) as overtime_amount,
        sum(daily_rate - undertime_hours * (case when v_std_hours_per_day > 0 then daily_rate / v_std_hours_per_day else 0 end)) as subtotal
      from raw_days
      group by month_key
    )
    select
      coalesce(sum(overtime_hours), 0),
      coalesce(sum(undertime_hours), 0),
      coalesce(sum(days_in_period), 0),
      coalesce(sum(overtime_amount), 0),
      coalesce(sum(subtotal), 0),
      coalesce(jsonb_agg(jsonb_build_object(
        'month', to_char(month_key, 'Mon YYYY'),
        'days_worked', round(days_worked, 2),
        'daily_rate', round(daily_rate, 2),
        'subtotal', round(subtotal, 2)
      ) order by month_key), '[]'::jsonb)
      into v_overtime_hours, v_undertime_hours, v_expected_days, v_overtime_amount, v_base_pay, v_daily_rate_breakdown
      from month_grouped;

    if v_overtime_hours > 0 and v_overtime_amount > 0 then
      insert into public."PayrollRunLineItems" ("LineID", "ItemType", "Label", "Amount", "IsAuto")
      values (
        p_line_id, 'Addition',
        'Overtime (' || trim(to_char(v_overtime_hours, 'FM999990.00')) || ' hrs)',
        round(v_overtime_amount, 2),
        true
      );
    end if;

    v_undertime_days := case when v_std_hours_per_day > 0 then v_undertime_hours / v_std_hours_per_day else 0 end;
    v_days_worked := v_expected_days - v_undertime_days;
    v_base_pay := round(v_base_pay, 2);
    v_daily_rate := case when v_days_worked > 0 then round(v_base_pay / v_days_worked, 2) else 0 end;

    update public."PayrollRunLines"
       set "BasePay" = v_base_pay, "DaysWorked" = v_days_worked, "DailyRate" = v_daily_rate,
           "DailyRateBreakdown" = v_daily_rate_breakdown
     where "LineID" = p_line_id;
  end if;

  -- Paid Rest Day: a flat extra day's pay at the "one day" figure resolved above.
  if coalesce(v_has_paid_rest_day, false) and coalesce(v_daily_rate, 0) > 0 then
    insert into public."PayrollRunLineItems" ("LineID", "ItemType", "Label", "Amount", "IsAuto")
    values (p_line_id, 'Addition', 'Paid Rest Day', v_daily_rate, true);
  end if;

  perform public.recompute_payroll_run_line(p_line_id);
end;
$function$;

revoke all on function public.payroll_apply_timesheet_pay(uuid) from public, anon, authenticated;

-- 3. admin_create_payroll_run - same as before, pay block now calls the shared helper.
create or replace function public.admin_create_payroll_run(p_admin_username text, p_admin_password text, p_pay_cycle text, p_period_start date, p_period_end date, p_pay_date date)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_run_id uuid;
  v_inserted int;
  v_line_id uuid;
  v_username text;
  v_advance_id uuid;
  v_advance_date date;
  v_advance_amount numeric;
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  if p_pay_cycle is null or p_pay_cycle not in ('SemiMonthly', 'Weekly') then
    raise exception 'Pay cycle must be Semi-Monthly or Weekly.';
  end if;

  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'A valid period start/end is required.';
  end if;

  if not exists (select 1 from public."StaffUsers" where "IsActive" is true and "PayCycle" = p_pay_cycle) then
    raise exception 'No active employees are enrolled in the % pay cycle.', p_pay_cycle;
  end if;

  insert into public."PayrollRuns" ("PayCycle", "PeriodStart", "PeriodEnd", "PayDate", "CreatedBy")
  values (p_pay_cycle, p_period_start, p_period_end, p_pay_date, p_admin_username)
  returning "RunID" into v_run_id;

  -- Seed lines (Hourly 0, Salary its pay-cycle split); skip anyone with no timesheet entries in the
  -- period and anyone already on another run (Draft or Finalized) overlapping it.
  insert into public."PayrollRunLines" ("RunID", "Username", "DisplayName", "BasePay", "NetPay")
  select
    v_run_id,
    su."Username",
    su."DisplayName",
    case
      when su."PayType" = 'Hourly' then 0
      when p_pay_cycle = 'SemiMonthly' then round(su."MonthlySalary" / 2, 2)
      else round(su."MonthlySalary" * 12 / 52, 2)
    end,
    case
      when su."PayType" = 'Hourly' then 0
      when p_pay_cycle = 'SemiMonthly' then round(su."MonthlySalary" / 2, 2)
      else round(su."MonthlySalary" * 12 / 52, 2)
    end
  from public."StaffUsers" su
  where su."IsActive" is true and su."PayCycle" = p_pay_cycle
    and exists (
      select 1 from public."PayrollTimesheetEntries" t
      where t."Username" = su."Username" and t."WorkDate" between p_period_start and p_period_end
    )
    and not exists (
      select 1
      from public."PayrollRunLines" pl
      join public."PayrollRuns" pr on pr."RunID" = pl."RunID"
      where pl."Username" = su."Username"
        and pr."PeriodStart" <= p_period_end and pr."PeriodEnd" >= p_period_start
    );

  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    delete from public."PayrollRuns" where "RunID" = v_run_id;
    raise exception 'No employees in the % pay cycle need a run for % to % - they either have no timesheet entries in this period or are already covered by another run for it.', p_pay_cycle, p_period_start, p_period_end;
  end if;

  for v_line_id, v_username in
    select l."LineID", l."Username" from public."PayrollRunLines" l where l."RunID" = v_run_id
  loop
    perform public.payroll_apply_timesheet_pay(v_line_id);

    -- Every still-Outstanding Cash Advance, one deduction each; marked Applied so it's never pulled twice.
    for v_advance_id, v_advance_date, v_advance_amount in
      select "AdvanceID", "AdvanceDate", "Amount"
      from public."PayrollCashAdvances"
      where "Username" = v_username and "Status" = 'Outstanding'
      order by "AdvanceDate"
    loop
      insert into public."PayrollRunLineItems" ("LineID", "ItemType", "Label", "Amount")
      values (v_line_id, 'Deduction', 'Cash Advance (' || to_char(v_advance_date, 'Mon DD') || ')', v_advance_amount);

      update public."PayrollCashAdvances"
        set "Status" = 'Applied', "AppliedToRunID" = v_run_id, "AppliedToLineID" = v_line_id, "AppliedAtUtc" = timezone('utc', now())
        where "AdvanceID" = v_advance_id;
    end loop;

    perform public.recompute_payroll_run_line(v_line_id);
  end loop;

  return v_run_id;
end;
$function$;

grant execute on function public.admin_create_payroll_run(text, text, text, date, date, date) to anon;

-- 4. Trigger: any insert / update / delete of a timesheet day recalculates that employee's line in
--    every Draft run covering the old and/or new date.
create or replace function public.trg_timesheet_recalc_draft_runs()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_line_id uuid;
begin
  for v_line_id in
    select distinct l."LineID"
      from public."PayrollRunLines" l
      join public."PayrollRuns" r on r."RunID" = l."RunID"
     where r."Status" <> 'Finalized'
       and (
         (tg_op <> 'DELETE' and l."Username" = new."Username" and new."WorkDate" between r."PeriodStart" and r."PeriodEnd")
         or
         (tg_op <> 'INSERT' and l."Username" = old."Username" and old."WorkDate" between r."PeriodStart" and r."PeriodEnd")
       )
  loop
    perform public.payroll_apply_timesheet_pay(v_line_id);
  end loop;
  return null;
end;
$function$;

revoke all on function public.trg_timesheet_recalc_draft_runs() from public, anon, authenticated;

drop trigger if exists timesheet_recalc_draft_runs on public."PayrollTimesheetEntries";
create trigger timesheet_recalc_draft_runs
after insert or update or delete on public."PayrollTimesheetEntries"
for each row execute function public.trg_timesheet_recalc_draft_runs();
