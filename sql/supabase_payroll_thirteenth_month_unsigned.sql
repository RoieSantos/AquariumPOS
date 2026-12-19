-- 13th Month Pay: who hasn't signed their finalized payslip yet, for the reminder badge on the Payroll Run
-- page - per "if the employee hasn't sign yet on their 13th month ... can this be controlled?" and
-- "yes build the login prompt and payroll reminder" (Roie, 2026-12-19).
--
-- REMINDER ONLY. Regular pay is never held back for this: Labor Code Art. 116 forbids withholding
-- wages and Art. 103 requires paying on schedule, so the badge just tells whoever releases the pay
-- to remind the employee to sign.
--
-- Payroll officers and super users (is_payroll_authorized), since the payroll officer runs payroll.
-- Returns usernames + names only, no amounts.
--
-- Run AFTER supabase_payroll_thirteenth_month_signatures.sql. Safe to re-run.

drop function if exists public.payroll_list_thirteenth_month_unsigned(text, text);

create or replace function public.payroll_list_thirteenth_month_unsigned(
  p_admin_username text,
  p_admin_password text
)
returns table(username text, display_name text, year integer)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_payroll_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;

  return query
    select p."Username"::text, coalesce(p."Slip"->>'displayName', p."Username")::text, p."Year"
    from public."PayrollThirteenthMonthPayouts" p
    where p."SignedAtUtc" is null
    order by p."Year", 2;
end;
$$;

grant execute on function public.payroll_list_thirteenth_month_unsigned(text, text) to anon;

select count(*) as "UnsignedNow"
from public."PayrollThirteenthMonthPayouts"
where "SignedAtUtc" is null;
