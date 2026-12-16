-- 13th Month Pay: Finalize & Release - per "is the payslip saved in the system? ... later we will be
-- sending this as cash then we will be sending the payslips to across all of them" / "yes build
-- finalize and show in my payslips" (Roie, 2026-12-16).
--
-- Finalizing on the 13th Month page (docs/thirteenth-month.html) saves one locked copy per employee
-- for the year: the full payslip as computed then ("Slip" jsonb - the exact object the payslip
-- renderer docs/js/thirteenthMonthSlip.js prints), plus amount, pay date and method. After that the
-- payslip prints from this copy, so later timesheet / absence / salary edits don't change what was paid.
-- Unfinalize deletes the year's copies (to correct and finalize again).
--
-- Employees see their own copy in My Payslips (my_list_thirteenth_month_payslips, scoped server-side
-- to the caller like my_list_payslips).
--
-- Admin functions: Super User only (is_admin_authorized). Self-service: is_staff_authorized.
-- Run AFTER supabase_payroll_thirteenth_month_outside_payroll.sql. Safe to re-run.

create table if not exists public."PayrollThirteenthMonthPayouts" (
    "PayoutID" uuid primary key default gen_random_uuid(),
    "Year" integer not null,
    "Username" varchar(100) not null references public."StaffUsers"("Username") on update cascade on delete cascade,
    "NetAmount" numeric(18, 2) not null check ("NetAmount" >= 0),
    "PayDate" date,
    "PayMethod" varchar(50),
    "Slip" jsonb not null,
    "FinalizedBy" varchar(100),
    "FinalizedAtUtc" timestamptz not null default timezone('utc', now()),
    constraint "UQ_PayrollThirteenthMonthPayouts_Year_User" unique ("Year", "Username")
);

alter table public."PayrollThirteenthMonthPayouts" enable row level security;
revoke all on public."PayrollThirteenthMonthPayouts" from anon, authenticated;

comment on table public."PayrollThirteenthMonthPayouts" is 'Finalized (locked) 13th month payslips, one per employee per year. Slip = the full payslip as computed when finalized.';

-- ---------------------------------------------------------------------------
-- p_slips: jsonb array of slip objects, each with at least username and net (see thirteenthMonthSlip.js).
drop function if exists public.admin_finalize_thirteenth_month(text, text, integer, date, text, jsonb);

create or replace function public.admin_finalize_thirteenth_month(
  p_admin_username text,
  p_admin_password text,
  p_year integer,
  p_pay_date date,
  p_pay_method text,
  p_slips jsonb
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_total numeric;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;
  if p_year is null or p_pay_date is null then
    return query select false, 'Pick the pay date.'::text;
    return;
  end if;
  if exists (select 1 from public."PayrollThirteenthMonthPayouts" where "Year" = p_year) then
    return query select false, format('%s is already finalized. Unfinalize it first to finalize again.', p_year);
    return;
  end if;
  if p_slips is null or jsonb_typeof(p_slips) <> 'array' or jsonb_array_length(p_slips) = 0 then
    return query select false, 'Nothing to finalize.'::text;
    return;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_slips) e
    where not exists (select 1 from public."StaffUsers" s where s."Username" = e->>'username')
       or coalesce((e->>'net')::numeric, -1) < 0
  ) then
    return query select false, 'A payslip has an unknown employee or no amount. Reload the page and try again.'::text;
    return;
  end if;

  insert into public."PayrollThirteenthMonthPayouts" ("Year", "Username", "NetAmount", "PayDate", "PayMethod", "Slip", "FinalizedBy")
  select p_year, e->>'username', round((e->>'net')::numeric, 2), p_pay_date,
         nullif(trim(coalesce(p_pay_method, '')), ''), e, p_admin_username
  from jsonb_array_elements(p_slips) e;

  select count(*), coalesce(sum("NetAmount"), 0) into v_count, v_total
  from public."PayrollThirteenthMonthPayouts" where "Year" = p_year;

  return query select true, format('Finalized %s payslips, total %s.', v_count, to_char(v_total, 'FM999,999,990.00'));
end;
$$;

grant execute on function public.admin_finalize_thirteenth_month(text, text, integer, date, text, jsonb) to anon;

-- ---------------------------------------------------------------------------
drop function if exists public.admin_unfinalize_thirteenth_month(text, text, integer);

create or replace function public.admin_unfinalize_thirteenth_month(
  p_admin_username text,
  p_admin_password text,
  p_year integer
)
returns table(success boolean, message text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;

  delete from public."PayrollThirteenthMonthPayouts" where "Year" = p_year;
  get diagnostics v_count = row_count;
  return query select true, format('Unfinalized %s payslips.', v_count);
end;
$$;

grant execute on function public.admin_unfinalize_thirteenth_month(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
drop function if exists public.admin_list_thirteenth_month_payouts(text, text, integer);

create or replace function public.admin_list_thirteenth_month_payouts(
  p_admin_username text,
  p_admin_password text,
  p_year integer
)
returns table(
  payout_id uuid,
  username text,
  net_amount numeric,
  pay_date date,
  pay_method text,
  slip jsonb,
  finalized_by text,
  finalized_at timestamptz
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
    select p."PayoutID", p."Username"::text, p."NetAmount", p."PayDate", p."PayMethod"::text, p."Slip",
           p."FinalizedBy"::text, p."FinalizedAtUtc"
    from public."PayrollThirteenthMonthPayouts" p
    where p."Year" = p_year
    order by p."Slip"->>'displayName';
end;
$$;

grant execute on function public.admin_list_thirteenth_month_payouts(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
-- Self-service: the caller's own finalized 13th month payslips (any year).
drop function if exists public.my_list_thirteenth_month_payslips(text, text);

create or replace function public.my_list_thirteenth_month_payslips(
  p_username text,
  p_password text
)
returns table(
  payout_id uuid,
  year integer,
  net_amount numeric,
  pay_date date,
  pay_method text,
  slip jsonb
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_staff_authorized(p_username, p_password) then
    raise exception 'Not authorized.';
  end if;

  return query
    select p."PayoutID", p."Year", p."NetAmount", p."PayDate", p."PayMethod"::text, p."Slip"
    from public."PayrollThirteenthMonthPayouts" p
    where p."Username" = p_username
    order by p."Year" desc;
end;
$$;

grant execute on function public.my_list_thirteenth_month_payslips(text, text) to anon;

select count(*) as "FinalizedRows" from public."PayrollThirteenthMonthPayouts";
