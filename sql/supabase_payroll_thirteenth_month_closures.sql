-- 13th Month Pay: unpaid store closure days (docs/thirteenth-month.html "Closure Days" card) - per
-- "we have some closures this december should we deduct that too?" / "yes they are all no work no
-- pay" / "can you add the rest of the closures?" (Roie, 2026-12-16).
--
-- Each closure day an employee was employed for is deducted from their 13th month at the same rate
-- as an absence: days x (monthly rate / 26) / 12 (worked out on the page, js/thirteenthMonthCalc.js).
-- Separate from ChatbotAiSettings.StoreClosures (the bot's/delivery calendar's closed dates) on
-- purpose: that list is about customers, this one is about unpaid days, and they can differ.
--
-- Also replaces admin_get_thirteenth_month_absences so a blank timesheet on a closure day is NOT
-- also counted as an absence (it would otherwise be deducted twice). Otherwise identical to the
-- version in supabase_payroll_thirteenth_month_extra_absences.sql - do NOT re-run that file after
-- this one (it would bring back the old function and re-seed old Extra Absences values).
--
-- Super User only (is_admin_authorized). Run AFTER supabase_payroll_thirteenth_month_extra_absences.sql.
-- Safe to re-run (seed rows are upserts).

create table if not exists public."PayrollClosureDays" (
    "ClosureDate" date primary key,
    "Notes" varchar(500),
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default timezone('utc', now())
);

alter table public."PayrollClosureDays" enable row level security;
revoke all on public."PayrollClosureDays" from anon, authenticated;

comment on table public."PayrollClosureDays" is 'Unpaid store closure days (no work, no pay), deducted from 13th month pay like an absence and skipped when counting timesheet absences.';

-- ---------------------------------------------------------------------------
drop function if exists public.admin_list_payroll_closures(text, text, integer);

create or replace function public.admin_list_payroll_closures(
  p_admin_username text,
  p_admin_password text,
  p_year integer
)
returns table(closure_date date, notes text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return query
    select c."ClosureDate", c."Notes"::text
    from public."PayrollClosureDays" c
    where extract(year from c."ClosureDate") = p_year
    order by c."ClosureDate";
end;
$$;

grant execute on function public.admin_list_payroll_closures(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
-- p_remove = true deletes the day; otherwise adds it or updates its note.
drop function if exists public.admin_save_payroll_closure(text, text, date, text, boolean);

create or replace function public.admin_save_payroll_closure(
  p_admin_username text,
  p_admin_password text,
  p_date date,
  p_notes text,
  p_remove boolean
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;
  if p_date is null then
    return query select false, 'Pick the closure date.'::text;
    return;
  end if;

  if coalesce(p_remove, false) then
    delete from public."PayrollClosureDays" where "ClosureDate" = p_date;
    return query select true, 'Removed.'::text;
    return;
  end if;

  insert into public."PayrollClosureDays" ("ClosureDate", "Notes", "CreatedBy")
  values (p_date, nullif(trim(coalesce(p_notes, '')), ''), p_admin_username)
  on conflict ("ClosureDate") do update
    set "Notes" = excluded."Notes",
        "CreatedBy" = excluded."CreatedBy",
        "CreatedAtUtc" = timezone('utc', now());

  return query select true, 'Saved.'::text;
end;
$$;

grant execute on function public.admin_save_payroll_closure(text, text, date, text, boolean) to anon;

-- ---------------------------------------------------------------------------
-- admin_get_thirteenth_month_absences: same rules as before, but closure days don't count as
-- missed (the 1-day-off-a-week allowance still counts every day in the window).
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
  absent_days numeric,
  extra_absent_days numeric,
  extra_notes text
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
  if v_from is not null then
    v_from := greatest(v_from, make_date(p_year, 1, 1));
  end if;
  if v_from is not null and v_to < v_from then
    v_from := null;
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
      where s."PayCycle" is not null and v_from is not null
    ),
    att as (
      select e.u, e.st, e.en,
             count(*)::integer as n_days,
             count(*) filter (where t."HoursWorked" is null and c."ClosureDate" is null)::integer as n_blank,
             sum(case when c."ClosureDate" is not null then 0
                      when t."HoursWorked" is null then 1
                      else greatest(0, 1 - least(t."HoursWorked", v_std) / v_std) end) as n_missed
      from emp e
      cross join lateral generate_series(e.st, e.en, interval '1 day') g
      left join public."PayrollTimesheetEntries" t on t."Username" = e.u and t."WorkDate" = g::date
      left join public."PayrollClosureDays" c on c."ClosureDate" = g::date
      where e.en is not null and e.en >= e.st
      group by e.u, e.st, e.en
    ),
    ex as (
      select x."Username"::text as u, x."ExtraDays" as d, x."Notes"::text as n
      from public."PayrollExtraAbsences" x
      where x."Year" = p_year
    )
    select coalesce(att.u, ex.u), att.st, att.en,
           coalesce(att.n_days, 0), coalesce(att.n_blank, 0),
           round(coalesce(att.n_missed, 0), 2),
           coalesce(att.n_days / 7, 0)::integer,
           round(greatest(0, coalesce(att.n_missed, 0) - coalesce(att.n_days / 7, 0)), 2),
           coalesce(ex.d, 0),
           ex.n
    from att
    full join ex on ex.u = att.u;
end;
$$;

grant execute on function public.admin_get_thirteenth_month_absences(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
-- Seed: per Roie, 2026-12-16 ("they are all no work no pay", "add the rest of the closures").
-- Apr 3 found from the tender declarations (no EOD at either store).
insert into public."PayrollClosureDays" ("ClosureDate", "Notes", "CreatedBy")
values ('2026-04-03', 'Good Friday - both stores closed', 'admin'),
       ('2026-12-16', 'Holiday break', 'admin'),
       ('2026-12-17', 'Holiday break', 'admin'),
       ('2026-12-24', 'Christmas Eve', 'admin'),
       ('2026-12-25', 'Christmas Day', 'admin'),
       ('2026-12-31', 'New Year''s Eve', 'admin')
on conflict ("ClosureDate") do update
  set "Notes" = excluded."Notes";

select c."ClosureDate", to_char(c."ClosureDate", 'Dy') as "Day", c."Notes"
from public."PayrollClosureDays" c
order by c."ClosureDate";
