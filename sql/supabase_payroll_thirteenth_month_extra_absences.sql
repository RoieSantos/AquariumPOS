-- DO NOT RE-RUN (2026-12-16): admin_get_thirteenth_month_absences is now defined by
-- supabase_payroll_thirteenth_month_closures.sql, and the seed below would reset Emmanuel/Laurence's
-- Extra Absences to old values (they're now 59 / 23.5, set from the page).
--
-- 13th Month Pay: extra absent days entered by hand (docs/thirteenth-month.html "Extra Absences" card) -
-- per "add more absence for [employees]". Timesheets only exist from Aug/Sep 2026, so
-- absences before that (Mar - Aug) can't be counted from them; these are added on top of the
-- timesheet-based absent days from admin_get_thirteenth_month_absences.
--
-- One row per employee per year. Saving 0 days removes the row.
-- Also replaces admin_get_thirteenth_month_absences (new extra_absent_days / extra_notes columns, and
-- employees with only extra days still get a row).
--
-- Super User only (is_admin_authorized). Run AFTER supabase_payroll_thirteenth_month_absences.sql.
-- Safe to re-run (seed rows are upserts).

create table if not exists public."PayrollExtraAbsences" (
    "Username" varchar(100) not null references public."StaffUsers"("Username") on update cascade on delete cascade,
    "Year" integer not null,
    "ExtraDays" numeric(6, 2) not null check ("ExtraDays" > 0),
    "Notes" varchar(500),
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default timezone('utc', now()),
    primary key ("Username", "Year")
);

alter table public."PayrollExtraAbsences" enable row level security;
revoke all on public."PayrollExtraAbsences" from anon, authenticated;

comment on table public."PayrollExtraAbsences" is 'Hand-entered absent days for the 13th Month Pay page (e.g. before timesheets were kept), added to the timesheet-based absences.';

-- ---------------------------------------------------------------------------
drop function if exists public.admin_save_extra_absence(text, text, text, integer, numeric, text);

create or replace function public.admin_save_extra_absence(
  p_admin_username text,
  p_admin_password text,
  p_username text,
  p_year integer,
  p_days numeric,
  p_notes text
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
  if p_year is null then
    return query select false, 'Pick the year.'::text;
    return;
  end if;
  if p_days is null or p_days < 0 then
    return query select false, 'Enter the number of absent days (0 removes it).'::text;
    return;
  end if;
  if not exists (select 1 from public."StaffUsers" where "Username" = p_username) then
    return query select false, 'That employee no longer exists.'::text;
    return;
  end if;

  if p_days = 0 then
    delete from public."PayrollExtraAbsences" where "Username" = p_username and "Year" = p_year;
    return query select true, 'Removed.'::text;
    return;
  end if;

  insert into public."PayrollExtraAbsences" ("Username", "Year", "ExtraDays", "Notes", "CreatedBy")
  values (p_username, p_year, round(p_days, 2), nullif(trim(coalesce(p_notes, '')), ''), p_admin_username)
  on conflict ("Username", "Year") do update
    set "ExtraDays" = excluded."ExtraDays",
        "Notes" = excluded."Notes",
        "CreatedBy" = excluded."CreatedBy",
        "CreatedAtUtc" = timezone('utc', now());

  return query select true, 'Saved.'::text;
end;
$$;

grant execute on function public.admin_save_extra_absence(text, text, text, integer, numeric, text) to anon;

-- ---------------------------------------------------------------------------
-- admin_get_thirteenth_month_absences, now with the extra days. Same rules as
-- supabase_payroll_thirteenth_month_absences.sql; absent_days stays timesheet-only, the page adds
-- extra_absent_days on top.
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
             count(*) filter (where t."HoursWorked" is null)::integer as n_blank,
             sum(case when t."HoursWorked" is null then 1
                      else greatest(0, 1 - least(t."HoursWorked", v_std) / v_std) end) as n_missed
      from emp e
      cross join lateral generate_series(e.st, e.en, interval '1 day') g
      left join public."PayrollTimesheetEntries" t on t."Username" = e.u and t."WorkDate" = g::date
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
-- Seed: per Roie, 2026-12-13 (absences before the timesheets started).
insert into public."PayrollExtraAbsences" ("Username", "Year", "ExtraDays", "Notes", "CreatedBy")
values ('emmanuel', 2026, 25, 'Absences before timesheets (per Roie)', 'admin'),
       ('Lau',      2026, 15, 'Absences before timesheets (per Roie)', 'admin')
on conflict ("Username", "Year") do update
  set "ExtraDays" = excluded."ExtraDays", "Notes" = excluded."Notes";

select x."Username", s."DisplayName", x."Year", x."ExtraDays", x."Notes"
from public."PayrollExtraAbsences" x
join public."StaffUsers" s on s."Username" = x."Username"
order by x."Username";
