// Connects the RS Pet Stop TikTok account (sql/supabase_tiktok_auth.sql, docs/tiktok-connect.html,
// marketing/tiktok/SETUP.md). Step 1 of TikTok auto-posting: nothing here posts anything.
//
//   POST { admin_username, admin_password, action: 'start' }        (super users)
//       -> { url }  TikTok's login page. A one-time state (15 min) is saved first, so the callback
//          only accepts a login the portal started.
//   GET  ?code=...&state=...    TikTok's redirect back (the app's Redirect URI is this function's URL).
//       Swaps the code for tokens, reads the display name, saves it all, then sends the browser back
//       to tiktok-connect.html (?tiktok=connected or ?tiktok_error=...).
//   POST { ..., action: 'test' }        refreshes the token now and reads the account name, to prove
//                                       the connection still works -> { display_name, scopes }
//   POST { ..., action: 'disconnect' }  revokes the token at TikTok and deletes it here.
//
// Secrets: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET (required);
//   TIKTOK_REDIRECT_URI (default: this function's URL - must match the app's Login Kit Redirect URI);
//   TIKTOK_RETURN_URL   (default: https://rspetstop.com/tiktok-connect.html);
//   TIKTOK_SCOPES       (default: user.info.basic,video.upload,video.publish).
//
// Deploy: supabase functions deploy tiktok-auth --project-ref hymcmesqgpliyyeghpgq --no-verify-jwt
//   (--no-verify-jwt because TikTok's redirect carries no Supabase key; POST actions check the
//   super-user login themselves.)

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  TIKTOK_AUTHORIZE_URL, tiktokClient, tiktokExchangeCode, tiktokUserInfo, tiktokRevoke,
  saveTikTokTokens, getTikTokAccessToken
} from '../_shared/tiktok.ts';

const DEFAULT_RETURN_URL = 'https://rspetstop.com/tiktok-connect.html';
const DEFAULT_SCOPES = 'user.info.basic,video.upload,video.publish';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

function redirectUri(): string {
  const fromSecret = Deno.env.get('TIKTOK_REDIRECT_URI')?.trim();
  if (fromSecret) return fromSecret;
  return `${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')}/functions/v1/tiktok-auth`;
}

function backToPortal(params: Record<string, string>): Response {
  const url = new URL(Deno.env.get('TIKTOK_RETURN_URL')?.trim() || DEFAULT_RETURN_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v.slice(0, 300));
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: 'tiktok-auth is missing its Supabase secrets.' }, 500);
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // ---- TikTok's redirect back after the login ----
  if (req.method === 'GET') {
    const q = new URL(req.url).searchParams;
    const state = q.get('state') ?? '';
    if (q.get('error')) {
      return backToPortal({ tiktok_error: q.get('error_description') || q.get('error') || 'TikTok login was cancelled.' });
    }
    const code = q.get('code');
    if (!code || !state) return backToPortal({ tiktok_error: 'TikTok did not send a login code.' });

    const { data: used, error: stateError } = await supabase.rpc('service_tiktok_state_use', { p_state: state });
    const stateRow = Array.isArray(used) ? used[0] : used;
    if (stateError || !stateRow) {
      return backToPortal({ tiktok_error: 'This login link expired or was already used. Click Connect TikTok again.' });
    }
    try {
      const tokens = await tiktokExchangeCode(code, redirectUri());
      const info = await tiktokUserInfo(tokens.access_token).catch(() => ({}));
      await saveTikTokTokens(supabase, tokens, info, stateRow.created_by || 'unknown');
      return backToPortal({ tiktok: 'connected' });
    } catch (err) {
      return backToPortal({ tiktok_error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  // ---- Portal actions (super users) ----
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Body must be JSON: { admin_username, admin_password, action }.' }, 400);
  }
  const username = String(body.admin_username ?? '');
  const { data: authorized, error: authError } = await supabase.rpc('is_admin_authorized', {
    p_username: username,
    p_password: String(body.admin_password ?? '')
  });
  if (authError || !authorized) return jsonResponse({ error: 'Not authorized.' }, 401);

  const client = tiktokClient();
  const action = String(body.action ?? '');

  if (action === 'start') {
    if (!client) return jsonResponse({ error: 'TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET are not set in the Supabase Edge Function secrets yet.' }, 400);
    const state = randomState();
    const { error } = await supabase.rpc('service_tiktok_state_add', { p_state: state, p_created_by: username });
    if (error) return jsonResponse({ error: `Saving the login state failed: ${error.message}` }, 500);
    const url = new URL(TIKTOK_AUTHORIZE_URL);
    url.searchParams.set('client_key', client.clientKey);
    url.searchParams.set('scope', Deno.env.get('TIKTOK_SCOPES')?.trim() || DEFAULT_SCOPES);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri());
    url.searchParams.set('state', state);
    return jsonResponse({ url: url.toString() });
  }

  if (action === 'test') {
    try {
      const { accessToken, scopes } = await getTikTokAccessToken(supabase, true);
      const info = await tiktokUserInfo(accessToken);
      return jsonResponse({ ok: true, display_name: info.display_name ?? null, scopes });
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  }

  if (action === 'disconnect') {
    try {
      const { accessToken } = await getTikTokAccessToken(supabase);
      await tiktokRevoke(accessToken);
    } catch {
      // Already expired/revoked or never connected - still clear it here.
    }
    const { error } = await supabase.rpc('service_tiktok_account_delete');
    if (error) return jsonResponse({ error: error.message }, 500);
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: `Unknown action '${action}'.` }, 400);
});
