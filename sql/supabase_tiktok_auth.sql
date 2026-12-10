-- TikTok account connection (step 1 of TikTok auto-posting).
--
-- The RS Pet Stop TikTok account is connected once from tiktok-connect.html (super users): the
-- tiktok-auth Edge Function sends the browser to TikTok's login, TikTok sends it back with a code, and
-- the function swaps the code for tokens and saves them here. The access token lasts ~24 hours and the
-- refresh token ~365 days; the posting code refreshes the access token by itself
-- (supabase/functions/_shared/tiktok.ts), so the account only has to be reconnected about once a year.
--
--   TikTokAuthState - one row per "Connect TikTok" click: a random state, valid 15 min, used once.
--                     Stops anyone from linking an account the portal didn't ask for.
--   TikTokAccount   - the connected account: one row (AccountKey = 'main'). Tokens never leave the
--                     database except to the Edge Functions (service role); the portal only sees the
--                     name, scopes and expiry dates through admin_tiktok_account_status.
--
--   service_tiktok_*            - service role only (tiktok-auth / later tiktok-post Edge Functions).
--   admin_tiktok_account_status - tiktok-connect.html (super users).
--
-- Safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public."TikTokAuthState" (
    "State" varchar(100) primary key,
    "CreatedBy" varchar(100),
    "CreatedAtUtc" timestamptz not null default now(),
    "UsedAtUtc" timestamptz
);

create table if not exists public."TikTokAccount" (
    "AccountKey" varchar(20) primary key default 'main' check ("AccountKey" = 'main'),
    "OpenId" varchar(200) not null,
    "DisplayName" varchar(200),
    "AvatarUrl" text,
    "Scopes" text,
    "AccessToken" text not null,
    "AccessExpiresAtUtc" timestamptz not null,
    "RefreshToken" text not null,
    "RefreshExpiresAtUtc" timestamptz not null,
    "ConnectedBy" varchar(100),
    "ConnectedAtUtc" timestamptz not null default now(),
    "RefreshedAtUtc" timestamptz,
    "LastError" text
);

alter table public."TikTokAuthState" enable row level security;
alter table public."TikTokAccount" enable row level security;
revoke all on public."TikTokAuthState" from public, anon, authenticated;
revoke all on public."TikTokAccount" from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Service functions (Edge Functions only)
-- ---------------------------------------------------------------------------

-- Saves a new login attempt; also clears attempts older than a day.
create or replace function public.service_tiktok_state_add(p_state text, p_created_by text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public."TikTokAuthState" where "CreatedAtUtc" < now() - interval '1 day';
  insert into public."TikTokAuthState" ("State", "CreatedBy")
  values (p_state, nullif(p_created_by, ''));
end;
$$;
revoke all on function public.service_tiktok_state_add(text, text) from public, anon, authenticated;
grant execute on function public.service_tiktok_state_add(text, text) to service_role;

-- Uses a state once: returns who started it, or no row if it is unknown, already used or older
-- than 15 minutes.
create or replace function public.service_tiktok_state_use(p_state text)
returns table (created_by text)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public."TikTokAuthState" s
     set "UsedAtUtc" = now()
   where s."State" = p_state
     and s."UsedAtUtc" is null
     and s."CreatedAtUtc" > now() - interval '15 minutes'
  returning s."CreatedBy"::text;
end;
$$;
revoke all on function public.service_tiktok_state_use(text) from public, anon, authenticated;
grant execute on function public.service_tiktok_state_use(text) to service_role;

-- Saves (or replaces) the connected account's tokens. p_is_refresh = a token refresh, which keeps
-- who connected the account and when.
create or replace function public.service_tiktok_account_save(
    p_open_id text, p_display_name text, p_avatar_url text, p_scopes text,
    p_access_token text, p_access_expires_at timestamptz,
    p_refresh_token text, p_refresh_expires_at timestamptz,
    p_connected_by text, p_is_refresh boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public."TikTokAccount" as a (
      "AccountKey", "OpenId", "DisplayName", "AvatarUrl", "Scopes",
      "AccessToken", "AccessExpiresAtUtc", "RefreshToken", "RefreshExpiresAtUtc",
      "ConnectedBy", "ConnectedAtUtc", "RefreshedAtUtc", "LastError")
  values ('main', p_open_id, nullif(p_display_name, ''), nullif(p_avatar_url, ''), nullif(p_scopes, ''),
      p_access_token, p_access_expires_at, p_refresh_token, p_refresh_expires_at,
      nullif(p_connected_by, ''), now(), case when p_is_refresh then now() end, null)
  on conflict ("AccountKey") do update set
      "OpenId" = excluded."OpenId",
      "DisplayName" = coalesce(excluded."DisplayName", a."DisplayName"),
      "AvatarUrl" = coalesce(excluded."AvatarUrl", a."AvatarUrl"),
      "Scopes" = coalesce(excluded."Scopes", a."Scopes"),
      "AccessToken" = excluded."AccessToken",
      "AccessExpiresAtUtc" = excluded."AccessExpiresAtUtc",
      "RefreshToken" = excluded."RefreshToken",
      "RefreshExpiresAtUtc" = excluded."RefreshExpiresAtUtc",
      "ConnectedBy" = case when p_is_refresh then a."ConnectedBy" else excluded."ConnectedBy" end,
      "ConnectedAtUtc" = case when p_is_refresh then a."ConnectedAtUtc" else now() end,
      "RefreshedAtUtc" = case when p_is_refresh then now() else null end,
      "LastError" = null;
end;
$$;
revoke all on function public.service_tiktok_account_save(text, text, text, text, text, timestamptz, text, timestamptz, text, boolean) from public, anon, authenticated;
grant execute on function public.service_tiktok_account_save(text, text, text, text, text, timestamptz, text, timestamptz, text, boolean) to service_role;

-- Reads the connected account, tokens included (no row = not connected).
create or replace function public.service_tiktok_account_get()
returns table (open_id text, scopes text, access_token text, access_expires_at timestamptz,
               refresh_token text, refresh_expires_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select "OpenId"::text, "Scopes", "AccessToken", "AccessExpiresAtUtc", "RefreshToken", "RefreshExpiresAtUtc"
  from public."TikTokAccount" where "AccountKey" = 'main';
$$;
revoke all on function public.service_tiktok_account_get() from public, anon, authenticated;
grant execute on function public.service_tiktok_account_get() to service_role;

create or replace function public.service_tiktok_account_error(p_error text)
returns void
language sql
security definer
set search_path = public
as $$
  update public."TikTokAccount" set "LastError" = p_error where "AccountKey" = 'main';
$$;
revoke all on function public.service_tiktok_account_error(text) from public, anon, authenticated;
grant execute on function public.service_tiktok_account_error(text) to service_role;

create or replace function public.service_tiktok_account_delete()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public."TikTokAccount" where "AccountKey" = 'main';
$$;
revoke all on function public.service_tiktok_account_delete() from public, anon, authenticated;
grant execute on function public.service_tiktok_account_delete() to service_role;

-- ---------------------------------------------------------------------------
-- 3. Portal status (super users) - never returns the tokens. No row = not connected.
-- ---------------------------------------------------------------------------
create or replace function public.admin_tiktok_account_status(p_admin_username text, p_admin_password text)
returns table (display_name text, avatar_url text, scopes text,
               access_expires_at timestamptz, refresh_expires_at timestamptz,
               connected_by text, connected_at timestamptz, refreshed_at timestamptz, last_error text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin_authorized(p_admin_username, p_admin_password) then
    raise exception 'Not authorized.';
  end if;
  return query
  select a."DisplayName"::text, a."AvatarUrl", a."Scopes",
         a."AccessExpiresAtUtc", a."RefreshExpiresAtUtc",
         a."ConnectedBy"::text, a."ConnectedAtUtc", a."RefreshedAtUtc", a."LastError"
  from public."TikTokAccount" a where a."AccountKey" = 'main';
end;
$$;
revoke all on function public.admin_tiktok_account_status(text, text) from public;
grant execute on function public.admin_tiktok_account_status(text, text) to anon, authenticated;

-- Check
select p.proname::text as function_name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like any (array['service_tiktok_%', 'admin_tiktok_account_status'])
order by 1;
