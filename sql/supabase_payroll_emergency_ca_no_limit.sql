-- Emergency CA is not capped by the earned-pay limit (Max CA).
-- Run AFTER supabase_payroll_emergency_cash_advance.sql (needs the "IsEmergency" column).
--
-- Payroll officers could not save an Emergency CA: the regular weekly Cash Advance usually already uses up what the
-- employee has earned, so the emergency one always hit "Cash advance limit" and only a super user could override it.
-- An emergency advance now skips this check. It still counts as "not yet deducted" against a later REGULAR advance,
-- the Cash / Digital on-hand check still applies, and the next payroll run deducts it as usual.
-- Safe to re-run.

create or replace function public._cash_advance_limit_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_lim record;
  v_name text;
  fmt text := 'FM999,999,990.00';
begin
  if NEW."Status" not in ('Outstanding', 'Pending') then
    return NEW;
  end if;
  if coalesce(NEW."IsEmergency", false) then
    return NEW; -- Emergency CA: not capped by earned pay
  end if;
  if TG_OP = 'UPDATE' and NEW."Username" = OLD."Username" and coalesce(NEW."Amount", 0) <= coalesce(OLD."Amount", 0) then
    return NEW; -- lowered or unchanged: always fine
  end if;
  if coalesce(current_setting('app.ca_limit_override', true), '') = 'on' then
    return NEW; -- super user override (admin_*_override)
  end if;

  select * into v_lim from public.payroll_cash_advance_limit(NEW."Username", NEW."AdvanceID");
  if coalesce(NEW."Amount", 0) > v_lim.max_advance then
    select coalesce("DisplayName", "Username") into v_name from public."StaffUsers" where "Username" = NEW."Username";
    raise exception 'Cash advance limit: % has earned P% so far (% day(s) logged, not yet paid)%, so the most they can advance now is P%. Log their days worked first, or ask a super user to approve it.',
      coalesce(v_name, NEW."Username"),
      to_char(v_lim.earned, fmt),
      trim(to_char(v_lim.days_logged, 'FM990.##')),
      case when v_lim.undeducted > 0 then ' and already has P' || to_char(v_lim.undeducted, fmt) || ' in advances not yet deducted' else '' end,
      to_char(v_lim.max_advance, fmt);
  end if;
  return NEW;
end;
$function$;
