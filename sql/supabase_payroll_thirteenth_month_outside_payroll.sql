-- 13th Month Pay: staff paid outside the portal payroll, and per-person "no closure deduction" -
-- per "is jeon chang in the list of employees?" / "dont less her with closure she is not working on
-- the store physically" / "set her up on the page" (Roie, 2026-12-16).
--
-- The 13th Month page lists StaffUsers with a PayCycle (or ledger pay). Giving Chang a PayCycle would
-- also put her into every new payroll run (admin_create_payroll_run picks IsActive + PayCycle), and
-- she's paid outside the portal. So instead:
--   PayrollThirteenthMonthSettings."IncludeOutsidePayroll" - list her on the 13th Month page anyway.
--   PayrollThirteenthMonthSettings."NoClosureDeduction"   - skip the store closure deduction (doesn't
--                                                           work at the store).
-- Her salary / hire date stay on StaffUsers (MonthlySalary, HireDate) like everyone else's; with no
-- PayCycle they're not used by payroll runs.
--
-- Replaces admin_get_thirteenth_month (same as supabase_payroll_thirteenth_month.sql plus the
-- settings join and a new no_closure_deduction column). Do NOT re-run supabase_payroll_thirteenth_month.sql
-- after this one.
--
-- Super User only (is_admin_authorized). Run AFTER supabase_payroll_thirteenth_month_closures.sql.
-- Safe to re-run.

create table if not exists public."PayrollThirteenthMonthSettings" (
    "Username" varchar(100) primary key references public."StaffUsers"("Username") on update cascade on delete cascade,
    "IncludeOutsidePayroll" boolean not null default false,
    "NoClosureDeduction" boolean not null default false,
    "Notes" varchar(500),
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default timezone('utc', now())
);

alter table public."PayrollThirteenthMonthSettings" enable row level security;
revoke all on public."PayrollThirteenthMonthSettings" from anon, authenticated;

comment on table public."PayrollThirteenthMonthSettings" is 'Per-employee 13th Month Pay options: include staff paid outside the portal payroll, skip the store closure deduction.';

-- ---------------------------------------------------------------------------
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
  last_period_end date,
  outside_payroll boolean,
  no_closure_deduction boolean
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
           agg.last_pe,
           (s."PayCycle" is null and coalesce(ts."IncludeOutsidePayroll", false)),
           coalesce(ts."NoClosureDeduction", false)
    from public."StaffUsers" s
    left join agg on agg.u = s."Username"
    left join public."PayrollThirteenthMonthSettings" ts on ts."Username" = s."Username"
    where s."PayCycle" is not null or agg.u is not null or coalesce(ts."IncludeOutsidePayroll", false)
    order by s."IsActive" desc, s."DisplayName", s."Username";
end;
$$;

grant execute on function public.admin_get_thirteenth_month(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
-- Chang (Jeon Chang), per Roie 2026-12-16: started July 2025 at 10,000/month, raised to 15,000 on
-- 2026-10-05 ("she got increased only last october"). Paid outside the portal payroll, doesn't work at the
-- store. Exact July start day not given - 2025-07-01 until confirmed (doesn't change the 2026 amount,
-- only the "Date Signed" on her payslip).
update public."StaffUsers"
   set "MonthlySalary" = 15000,
       "HireDate" = coalesce("HireDate", date '2025-07-01')
 where "Username" = 'chang';

insert into public."PayrollThirteenthMonthSettings" ("Username", "IncludeOutsidePayroll", "NoClosureDeduction", "Notes", "CreatedBy")
values ('chang', true, true, 'Paid outside portal payroll; not at the store, so no closure deduction (per Roie)', 'admin')
on conflict ("Username") do update
  set "IncludeOutsidePayroll" = excluded."IncludeOutsidePayroll",
      "NoClosureDeduction" = excluded."NoClosureDeduction",
      "Notes" = excluded."Notes";

-- Salary history for the 13th month split: 10,000 until Oct 4, 2026, 15,000 from Oct 5, 2026.
-- (A first run of this file wrongly used 2025-10-05; that row is removed here.)
delete from public."PayrollSalaryChanges" where "Username" = 'chang' and "EffectiveFrom" = date '2025-10-05';
insert into public."PayrollSalaryChanges" ("Username", "EffectiveFrom", "PreviousMonthlySalary", "Notes", "CreatedBy")
select 'chang', date '2026-10-05', 10000, '10,000 -> 15,000 (per Roie)', 'admin'
where not exists (select 1 from public."PayrollSalaryChanges" where "Username" = 'chang' and "EffectiveFrom" = date '2026-10-05');

select s."Username", s."DisplayName", s."PayCycle", s."MonthlySalary", s."HireDate",
       t."IncludeOutsidePayroll", t."NoClosureDeduction", c."EffectiveFrom", c."PreviousMonthlySalary"
from public."StaffUsers" s
join public."PayrollThirteenthMonthSettings" t on t."Username" = s."Username"
left join public."PayrollSalaryChanges" c on c."Username" = s."Username";
