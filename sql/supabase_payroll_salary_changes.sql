-- Salary changes for 13th Month Pay (docs/thirteenth-month.html) - per "can you check [an employee] just got
-- increase recently.. can we adjust" / "it did start only on september for the increase".
--
-- The portal only keeps an employee's CURRENT salary (StaffUsers.MonthlySalary), so a raise mid-year
-- would count the new rate for the whole year. One row here = "from EffectiveFrom the salary changed;
-- before that date it was PreviousMonthlySalary". The 13th Month page then rates each day as:
--   the PreviousMonthlySalary of the first change AFTER that day, else the salary on file.
-- e.g. EffectiveFrom 2026-09-01, Previous 20,000, now 25,000 -> Jan-Aug at 20,000, Sep-Dec at 25,000.
--
-- Doesn't touch pay runs or Payroll Setup - only the 13th month calculation reads it.
-- Super User only (is_admin_authorized), same as the 13th Month page. RLS on, no policies.
-- Safe to re-run.

create table if not exists public."PayrollSalaryChanges" (
    "ChangeID" uuid primary key default gen_random_uuid(),
    "Username" varchar(100) not null references public."StaffUsers"("Username") on update cascade on delete cascade,
    "EffectiveFrom" date not null,
    "PreviousMonthlySalary" numeric(18, 2) not null check ("PreviousMonthlySalary" >= 0),
    "Notes" varchar(500),
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default timezone('utc', now()),
    constraint "UQ_PayrollSalaryChanges_User_Date" unique ("Username", "EffectiveFrom")
);

alter table public."PayrollSalaryChanges" enable row level security;
revoke all on public."PayrollSalaryChanges" from anon, authenticated;

comment on table public."PayrollSalaryChanges" is 'Mid-year salary changes for the 13th Month Pay page: before EffectiveFrom the employee earned PreviousMonthlySalary.';

drop function if exists public.admin_list_salary_changes(text, text);

create or replace function public.admin_list_salary_changes(p_admin_username text, p_admin_password text)
returns table(
  change_id uuid,
  username text,
  display_name text,
  effective_from date,
  previous_monthly_salary numeric,
  current_monthly_salary numeric,
  notes text,
  created_by text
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
    select c."ChangeID",
           c."Username"::text,
           regexp_replace(trim(coalesce(nullif(trim(s."DisplayName"), ''), c."Username")), '\s+', ' ', 'g')::text,
           c."EffectiveFrom",
           c."PreviousMonthlySalary",
           coalesce(s."MonthlySalary", 0),
           c."Notes"::text,
           c."CreatedBy"::text
    from public."PayrollSalaryChanges" c
    left join public."StaffUsers" s on s."Username" = c."Username"
    order by c."EffectiveFrom" desc, 3;
end;
$$;

grant execute on function public.admin_list_salary_changes(text, text) to anon;

drop function if exists public.admin_save_salary_change(text, text, text, date, numeric, text);

-- Same employee + date again updates that row instead of adding a second one.
create or replace function public.admin_save_salary_change(
  p_admin_username text,
  p_admin_password text,
  p_username text,
  p_effective_from date,
  p_previous_monthly_salary numeric,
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
  if p_effective_from is null then
    return query select false, 'Pick the date the new salary started.'::text;
    return;
  end if;
  if p_previous_monthly_salary is null or p_previous_monthly_salary < 0 then
    return query select false, 'Enter the monthly salary before the change.'::text;
    return;
  end if;
  if not exists (select 1 from public."StaffUsers" where "Username" = p_username) then
    return query select false, 'That employee no longer exists.'::text;
    return;
  end if;

  insert into public."PayrollSalaryChanges" ("Username", "EffectiveFrom", "PreviousMonthlySalary", "Notes", "CreatedBy")
  values (p_username, p_effective_from, round(p_previous_monthly_salary, 2), nullif(trim(coalesce(p_notes, '')), ''),
          p_admin_username)
  on conflict ("Username", "EffectiveFrom") do update
    set "PreviousMonthlySalary" = excluded."PreviousMonthlySalary",
        "Notes" = excluded."Notes",
        "CreatedBy" = excluded."CreatedBy",
        "CreatedAtUtc" = timezone('utc', now());

  return query select true, 'Saved.'::text;
end;
$$;

grant execute on function public.admin_save_salary_change(text, text, text, date, numeric, text) to anon;

drop function if exists public.admin_delete_salary_change(text, text, uuid);

create or replace function public.admin_delete_salary_change(p_admin_username text, p_admin_password text, p_change_id uuid)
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

  delete from public."PayrollSalaryChanges" where "ChangeID" = p_change_id;
  return query select true, 'Removed.'::text;
end;
$$;

grant execute on function public.admin_delete_salary_change(text, text, uuid) to anon;
