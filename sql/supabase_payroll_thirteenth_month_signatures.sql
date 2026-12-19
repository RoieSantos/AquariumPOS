-- 13th Month Pay: employees sign their own payslip online (draw signature), per "can they sign it
-- online?" / "yes build the draw signature and push" (Roie, 2026-12-19).
--
-- The employee opens their slip from My Payslips (my-payslip-print.html?tm=<payout id>), draws a
-- signature and confirms they received the amount. The signature (PNG data URL) and the time are saved
-- on their PayrollThirteenthMonthPayouts row and printed on the "Received By" line. One signature per
-- slip, only by the employee it belongs to, and it can't be changed after signing.
--
-- Amounts are untouched (the Slip jsonb is not modified).
-- Unfinalize now refuses once anyone has signed, so signatures can't be wiped by accident.
--
-- Run AFTER supabase_payroll_thirteenth_month_payouts.sql. Safe to re-run.

alter table public."PayrollThirteenthMonthPayouts"
  add column if not exists "SignatureImage" text,
  add column if not exists "SignedAtUtc" timestamptz;

-- ---------------------------------------------------------------------------
-- Self-service: sign the caller's own slip.
drop function if exists public.my_sign_thirteenth_month(text, text, uuid, text);
create or replace function public.my_sign_thirteenth_month(
  p_username text,
  p_password text,
  p_payout_id uuid,
  p_signature text
)
returns table(success boolean, message text, signed_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public."PayrollThirteenthMonthPayouts"%rowtype;
  v_signed timestamptz;
begin
  if not public.is_staff_authorized(p_username, p_password) then
    return query select false, 'Not authorized.'::text, null::timestamptz;
    return;
  end if;

  select * into v_row from public."PayrollThirteenthMonthPayouts" where "PayoutID" = p_payout_id;
  if not found or v_row."Username" <> p_username then
    return query select false, 'Payslip not found.'::text, null::timestamptz;
    return;
  end if;
  if v_row."SignedAtUtc" is not null then
    return query select false, 'This payslip is already signed.'::text, v_row."SignedAtUtc";
    return;
  end if;
  if p_signature is null or p_signature not like 'data:image/png;base64,%'
     or length(p_signature) < 200 or length(p_signature) > 400000 then
    return query select false, 'Please draw your signature first.'::text, null::timestamptz;
    return;
  end if;

  update public."PayrollThirteenthMonthPayouts"
     set "SignatureImage" = p_signature,
         "SignedAtUtc" = timezone('utc', now())
   where "PayoutID" = p_payout_id
   returning "SignedAtUtc" into v_signed;

  return query select true, 'Signed. Thank you!'::text, v_signed;
end;
$$;

grant execute on function public.my_sign_thirteenth_month(text, text, uuid, text) to anon;

-- ---------------------------------------------------------------------------
-- Self-service list: now also returns the signature.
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
  slip jsonb,
  signature_image text,
  signed_at timestamptz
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
    select p."PayoutID", p."Year", p."NetAmount", p."PayDate", p."PayMethod"::text, p."Slip",
           p."SignatureImage", p."SignedAtUtc"
    from public."PayrollThirteenthMonthPayouts" p
    where p."Username" = p_username
    order by p."Year" desc;
end;
$$;

grant execute on function public.my_list_thirteenth_month_payslips(text, text) to anon;

-- ---------------------------------------------------------------------------
-- Admin list: now also returns the signature (printed slips + Signed status on the 13th Month page).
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
  finalized_at timestamptz,
  signature_image text,
  signed_at timestamptz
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
           p."FinalizedBy"::text, p."FinalizedAtUtc", p."SignatureImage", p."SignedAtUtc"
    from public."PayrollThirteenthMonthPayouts" p
    where p."Year" = p_year
    order by p."Slip"->>'displayName';
end;
$$;

grant execute on function public.admin_list_thirteenth_month_payouts(text, text, integer) to anon;

-- ---------------------------------------------------------------------------
-- Unfinalize: refuse once anyone has signed (would delete their signature).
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
  v_signed integer;
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    return query select false, 'Not authorized.'::text;
    return;
  end if;

  select count(*) into v_signed
  from public."PayrollThirteenthMonthPayouts"
  where "Year" = p_year and "SignedAtUtc" is not null;
  if v_signed > 0 then
    return query select false, format('%s employee(s) already signed their %s payslip, so it can''t be unfinalized.', v_signed, p_year);
    return;
  end if;

  delete from public."PayrollThirteenthMonthPayouts" where "Year" = p_year;
  get diagnostics v_count = row_count;
  return query select true, format('Unfinalized %s payslips.', v_count);
end;
$$;

grant execute on function public.admin_unfinalize_thirteenth_month(text, text, integer) to anon;

select count(*) as "Rows", count("SignedAtUtc") as "Signed"
from public."PayrollThirteenthMonthPayouts";
