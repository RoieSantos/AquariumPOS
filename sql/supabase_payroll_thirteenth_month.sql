-- 13th Month Pay (docs/thirteenth-month.html) - per "help me see how much is my employee's 13th
-- month pay? only available for super user for now".
--
-- PH rule (PD 851): 13th month pay = total BASIC salary earned in the calendar year / 12, paid on or
-- before Dec 24. Overtime, allowances, reimbursements etc. don't count.
--
-- Payroll only started in the portal on 2026-09-07, so the ledger alone can't give a full year. This
-- returns, per payroll employee, the profile (salary / daily rate / hire date) plus what the Payroll
-- Ledger already holds for the year (finalized runs only, by PeriodEnd):
--   ledger_base       - BasePay
--   ledger_rest_day   - "Paid Rest Day" additions
--   ledger_absences   - deductions labelled Absent... / Half day...
--   first/last period - where the portal actuals start and stop
-- The page estimates the months before the portal and projects the rest of the year from those.
--
-- Super User only (is_admin_authorized) - not Payroll Officer, for now.
-- Run AFTER supabase_payroll_ledger_funding_merge.sql. Safe to re-run. Read-only function.

drop function if exists public.admin_get_thirteenth_month(text, text, integer);

create or replace function public.admin_get_thirteenth_month(
  p_admin_username text,
  p_admin_password text,
  p_year integer
)
returns table(
  username text,
  display_name text,
  employee_no text,
  branch text,
  is_active boolean,
  pay_type text,
  pay_cycle text,
  monthly_salary numeric,
  daily_rate numeric,
  hire_date date,
  has_paid_rest_day boolean,
  ledger_base numeric,
  ledger_rest_day numeric,
  ledger_absences numeric,
  run_count integer,
  first_period_start date,
  last_period_end date
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return query
    with le as (
      select e."Username" as u, e."EntryType" as t, coalesce(e."Label", '') as l, e."Amount" as a,
             e."RunID" as r, e."PeriodStart" as ps, e."PeriodEnd" as pe
      from public."PayrollLedgerEntries" e
      where e."EntryType" in ('BasePay', 'Addition', 'Deduction')
        and extract(year from e."PeriodEnd") = p_year
    ),
    agg as (
      select le.u,
             sum(le.a) filter (where le.t = 'BasePay') as base,
             sum(le.a) filter (where le.t = 'Addition' and le.l ilike 'paid rest day%') as rest,
             sum(le.a) filter (where le.t = 'Deduction' and (le.l ilike '%absent%' or le.l ilike 'half day%')) as absent,
             count(distinct le.r) filter (where le.t = 'BasePay')::integer as runs,
             min(le.ps) filter (where le.t = 'BasePay') as first_ps,
             max(le.pe) filter (where le.t = 'BasePay') as last_pe
      from le
      group by le.u
    )
    select s."Username"::text,
           regexp_replace(trim(coalesce(nullif(trim(s."DisplayName"), ''), s."Username")), '\s+', ' ', 'g')::text,
           s."EmployeeNo"::text,
           nullif(trim(coalesce(s."WarehouseName", '')), '')::text,
           s."IsActive",
           coalesce(s."PayType", 'Salary')::text,
           s."PayCycle"::text,
           coalesce(s."MonthlySalary", 0),
           coalesce(s."DailyRate", 0),
           s."HireDate",
           coalesce(s."HasPaidRestDay", false),
           coalesce(agg.base, 0),
           coalesce(agg.rest, 0),
           coalesce(agg.absent, 0),
           coalesce(agg.runs, 0),
           agg.first_ps,
           agg.last_pe
    from public."StaffUsers" s
    left join agg on agg.u = s."Username"
    where s."PayCycle" is not null or agg.u is not null
    order by s."IsActive" desc, s."DisplayName", s."Username";
end;
$$;

grant execute on function public.admin_get_thirteenth_month(text, text, integer) to anon;
