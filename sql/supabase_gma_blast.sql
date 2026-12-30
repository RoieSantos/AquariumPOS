-- GMA Conversations: announcement blast to every customer who messaged in the last 24 hours.
--
-- Facebook only allows a normal (non-tagged) Page message within 24 hours of the customer's last
-- message, so the blast goes only to those conversations. Sent by chatbot-staff-reply's `blast` mode
-- (supabase/functions/chatbot-staff-reply/index.ts), which calls admin_chatbot_blast_recipients below
-- for both the preview list and the actual send, so the 24-hour check is done again at send time.
--
--   * ChatbotMessages."IsBlast": the blast is saved as a normal 'staff' row (shows in the thread, and
--     Alice sees it in her history), flagged so the auto-pause trigger skips it: Alice stays ON and
--     answers anyone who replies to the announcement. A normal staff reply still pauses her.
--   * Super User / Sales User only.
--
-- Run AFTER supabase_gma_bot_auto_resume.sql and supabase_staff_session_tokens.sql. Safe to re-run.

alter table public."ChatbotMessages" add column if not exists "IsBlast" boolean not null default false;

-- Same as supabase_gma_bot_auto_resume.sql, plus the IsBlast skip (that file has it too now).
create or replace function public._chatbot_staff_message_autopause()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_minutes int;
begin
  -- Only live staff messages - not old history pulled in by an import/backfill.
  -- Announcement blasts (IsBlast) leave the AI on, so it can answer anyone who replies.
  if new."Role" <> 'staff' or new."IsBlast" or coalesce(new."CreatedAtUtc", now()) < now() - interval '10 minutes' then
    return new;
  end if;

  select "StaffAutoResumeMinutes" into v_minutes from public."ChatbotAiSettings" where "Id" = 1;
  v_minutes := coalesce(v_minutes, 30);

  update public."ChatbotConversations"
  set "IsPaused" = true,
      "LastStaffMessageAtUtc" = now(),
      "AutoResumeAtUtc" = case when "PausedManually" or v_minutes <= 0 then null
                               else now() + make_interval(mins => v_minutes) end
  where "Psid" = new."Psid";

  return new;
end;
$$;

revoke execute on function public._chatbot_staff_message_autopause() from public, anon, authenticated;

-- Who a blast can reach right now: Messenger conversations whose customer messaged in the last 24
-- hours (a few minutes' margin so a send started at the edge isn't refused mid-blast).
create or replace function public.admin_chatbot_blast_recipients(p_admin_username text, p_admin_password text)
returns table (psid text, page_id text, customer_name text, last_customer_message_at_utc timestamptz)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_active boolean;
  v_super boolean;
  v_sales boolean;
begin
  select "PasswordHash", "IsActive", "SuperUser", "SalesUser"
    into v_hash, v_active, v_super, v_sales
    from public."StaffUsers" where "Username" = p_admin_username;
  if not found or not v_active or not (coalesce(v_super, false) or coalesce(v_sales, false))
     or not public._staff_secret_ok(p_admin_password, v_hash) then
    raise exception 'Not authorized.';
  end if;

  return query
  select c."Psid", c."PageId", coalesce(c."CustomerName", c."FacebookName"), c."LastCustomerMessageAtUtc"
  from public."ChatbotConversations" c
  where c."LastCustomerMessageAtUtc" > now() - interval '23 hours 55 minutes'
    and c."PageId" is not null
    and c."Psid" ~ '^[0-9]+$'
  order by c."LastCustomerMessageAtUtc" desc;
end;
$$;

revoke execute on function public.admin_chatbot_blast_recipients(text, text) from public;
grant execute on function public.admin_chatbot_blast_recipients(text, text) to anon, authenticated;
