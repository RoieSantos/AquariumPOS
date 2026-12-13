-- 13th Month Pay: absence deduction from timesheets (docs/thirteenth-month.html) - per "can you check
-- if there is no log on the timesheets meaning its absence" / "in per week there is one day off
-- across all of the employees" / "add the absence deduction to the 13th month page".
--
-- Per employee, over the TRACKED window of the year:
--   tracked from  = the first week (Mon-Sun) of p_year where at least half of the active payroll
--                   employees have timesheet entries (before that only 1-2 people were logged, so a
--                   blank day there means "not logged", not "absent")  -> 2026: Sep 7
--   tracked to    = the Sunday before the current week (the current week is still being entered),
--                   capped at Dec 31 of p_year                         -> on 2026-12-13: Dec 6
--   each employee starts at greatest(HireDate, tracked from); inactive employees stop at their last
--   timesheet day in the window (no row at all if they have none).
--   missed days   = blank days (no entry = full day) + short days (hours under the standard day,
--                   e.g. 4h of 8 = 0.5)
--   rest days     = 1 per full week in the employee's window (one day off a week for everyone)
--   absent days   = missed - rest, never below 0
-- The page turns absent days into money: absent days x (monthly rate / 26) / 12.
--
-- Super User only (is_admin_authorized), same as admin_get_thirteenth_month. Read-only function.
-- Run AFTER supabase_payroll_thirteenth_month.sql. Safe to re-run.

drop function if exists public.admin_get_thirteenth_month_absences(text, text, integer);

create or replace function public.admin_get_thirteenth_month_absences(
  p_admin_username text,
  p_admin_password text,
  p_year integer
)
returns table(
  username text,
  tracked_from date,
  tracked_to date,
  days integer,
  blank_days integer,
  missed_days numeric,
  rest_days integer,
  absent_days numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_std numeric;
  v_active integer;
  v_from date;
  v_to date;
  v_today date := (timezone('Asia/Manila', now()))::date;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  select coalesce((select c."StandardHoursPerDay" from public."PayrollCutoffSettings" c limit 1), 8) into v_std;
  if v_std is null or v_std <= 0 then v_std := 8; end if;

  select count(*) into v_active
  from public."StaffUsers" s
  where s."IsActive" and s."PayCycle" is not null;

  select min(w.wk) into v_from
  from (
    select date_trunc('week', t."WorkDate")::date as wk, count(distinct t."Username") as people
    from public."PayrollTimesheetEntries" t
    where extract(year from t."WorkDate") = p_year
    group by 1
  ) w
  where w.people * 2 >= greatest(v_active, 1);

  v_to := least(make_date(p_year, 12, 31), (date_trunc('week', v_today)::date - 1));
  if v_from is null then
    return;
  end if;
  v_from := greatest(v_from, make_date(p_year, 1, 1));
  if v_to < v_from then
    return;
  end if;

  return query
    with emp as (
      select s."Username"::text as u,
             greatest(coalesce(s."HireDate", v_from), v_from) as st,
             -- (a plain least(v_to, max(...)) would ignore the null of someone with no timesheets)
             case when s."IsActive" then v_to
                  else (select max(t."WorkDate") from public."PayrollTimesheetEntries" t
                        where t."Username" = s."Username" and t."WorkDate" between v_from and v_to)
             end as en
      from public."StaffUsers" s
      where s."PayCycle" is not null
    ),
    att as (
      select e.u, e.st, e.en,
             count(*)::integer as n_days,
             count(*) filter (where t."HoursWorked" is null)::integer as n_blank,
             sum(case when t."HoursWorked" is null then 1
                      else greatest(0, 1 - least(t."HoursWorked", v_std) / v_std) end) as n_missed
      from emp e
      cross join lateral generate_series(e.st, e.en, interval '1 day') g
      left join public."PayrollTimesheetEntries" t on t."Username" = e.u and t."WorkDate" = g::date
      where e.en is not null and e.en >= e.st
      group by e.u, e.st, e.en
    )
    select att.u, att.st, att.en, att.n_days, att.n_blank,
           round(att.n_missed, 2),
           (att.n_days / 7)::integer,
           round(greatest(0, att.n_missed - (att.n_days / 7)), 2)
    from att;
end;
$$;

grant execute on function public.admin_get_thirteenth_month_absences(text, text, integer) to anon;
