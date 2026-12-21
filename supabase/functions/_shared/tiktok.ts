// Shared TikTok helpers (sql/supabase_tiktok_auth.sql): the OAuth token calls and
// getTikTokAccessToken(), which returns a working access token for the connected account and refreshes
// it first when it expires within 10 minutes. Used by tiktok-auth and, later, the posting function.
//
// Secrets: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET (TikTok for Developers > Manage apps > the app).

export const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_API = 'https://open.tiktokapis.com/v2';

export type TikTokTokens = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  open_id: string;
  scope: string;
};

export function tiktokClient(): { clientKey: string; clientSecret: string } | null {
  const clientKey = Deno.env.get('TIKTOK_CLIENT_KEY')?.trim();
  const clientSecret = Deno.env.get('TIKTOK_CLIENT_SECRET')?.trim();
  return clientKey && clientSecret ? { clientKey, clientSecret } : null;
}

async function oauthPost(path: string, form: Record<string, string>): Promise<Record<string, any>> {
  const res = await fetch(`${TIKTOK_API}/oauth/${path}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' },
    body: new URLSearchParams(form).toString()
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const msg = body.error_description || body.error?.message || body.error || `HTTP ${res.status}`;
    throw new Error(`TikTok ${path}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return body;
}

export async function tiktokExchangeCode(code: string, redirectUri: string): Promise<TikTokTokens> {
  const c = tiktokClient();
  if (!c) throw new Error('TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET are not set.');
  return await oauthPost('token', {
    client_key: c.clientKey, client_secret: c.clientSecret,
    code, grant_type: 'authorization_code', redirect_uri: redirectUri
  }) as TikTokTokens;
}

export async function tiktokRefresh(refreshToken: string): Promise<TikTokTokens> {
  const c = tiktokClient();
  if (!c) throw new Error('TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET are not set.');
  return await oauthPost('token', {
    client_key: c.clientKey, client_secret: c.clientSecret,
    grant_type: 'refresh_token', refresh_token: refreshToken
  }) as TikTokTokens;
}

export async function tiktokRevoke(accessToken: string): Promise<void> {
  const c = tiktokClient();
  if (!c) return;
  await oauthPost('revoke', { client_key: c.clientKey, client_secret: c.clientSecret, token: accessToken });
}

// GET /v2/user/info/ - display name + avatar (user.info.basic scope).
export async function tiktokUserInfo(accessToken: string): Promise<{ display_name?: string; avatar_url?: string }> {
  const res = await fetch(`${TIKTOK_API}/user/info/?fields=open_id,display_name,avatar_url`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || (body.error?.code && body.error.code !== 'ok')) {
    throw new Error(`TikTok user info: ${body.error?.message || `HTTP ${res.status}`}`);
  }
  return body.data?.user ?? {};
}

// Adds one thing to the TikTok queue (sql/supabase_tiktok_post_queue.sql) - called by facebook-page-post
// right after a Facebook post succeeds. Never throws: TikTok trouble must never break Facebook posting.
// Returns the new PostId, or null when TikTok posting is off for this source or it is already queued.
export async function queueTikTokPost(supabase: any, item: {
  source: 'reel' | 'ship' | 'delivery' | 'new_arrival' | 'quick_post'; key: string; mediaType: 'video' | 'photo';
  bucket: string; path: string; caption: string; label: string; dueAt?: string | null;
}): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc('service_tiktok_queue_add', {
      p_source: item.source, p_source_key: item.key, p_media_type: item.mediaType,
      p_media_bucket: item.bucket, p_media_path: item.path, p_caption: item.caption,
      p_label: item.label, p_due_at: item.dueAt ?? new Date().toISOString(), p_force: false
    });
    if (error) {
      // Before supabase_tiktok_post_queue.sql is run the function doesn't exist - quietly skip.
      if (!/service_tiktok_queue_add/i.test(error.message)) console.error('TikTok queue add failed:', error.message);
      return null;
    }
    return data == null ? null : Number(data);
  } catch (err) {
    console.error('TikTok queue add failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

const secondsFromNow =(s: number) => new Date(Date.now() + Math.max(0, Number(s) || 0) * 1000).toISOString();

// Saves tokens from a code exchange (connectedBy set) or a refresh (connectedBy null).
export async function saveTikTokTokens(
  supabase: any, t: TikTokTokens, extra: { display_name?: string; avatar_url?: string }, connectedBy: string | null
): Promise<void> {
  const { error } = await supabase.rpc('service_tiktok_account_save', {
    p_open_id: t.open_id,
    p_display_name: extra.display_name ?? '',
    p_avatar_url: extra.avatar_url ?? '',
    p_scopes: t.scope ?? '',
    p_access_token: t.access_token,
    p_access_expires_at: secondsFromNow(t.expires_in),
    p_refresh_token: t.refresh_token,
    p_refresh_expires_at: secondsFromNow(t.refresh_expires_in),
    p_connected_by: connectedBy ?? '',
    p_is_refresh: connectedBy === null
  });
  if (error) throw new Error(`Saving TikTok tokens failed: ${error.message}`);
}

// ---------------------------------------------------------------------------
// TikTok API for Business (Accounts API) - sql/supabase_tiktok_business.sql.
// The approved Business app "RS Pet Stop Portal" posts publicly to @rspetstop. Its login is separate from
// the creator login above (TikTokAccount row 'business').
// Secrets: TIKTOK_BIZ_APP_ID, TIKTOK_BIZ_SECRET (business-api.tiktok.com > My Apps > the app).
// ---------------------------------------------------------------------------
export const TIKTOK_BIZ_API = 'https://business-api.tiktok.com/open_api/v1.3';
export const TIKTOK_BIZ_REDIRECT_URI = 'https://rspetstop.com/tiktok-business/';
// The scopes the approved app holds (Basic Information > TikTok account holder authorization URL).
export const TIKTOK_BIZ_SCOPES = 'user.info.basic,user.info.username,user.info.stats,user.info.profile,user.account.type,' +
  'user.insights,video.list,video.insights,comment.list,comment.list.manage,video.publish,video.upload,biz.spark.auth,discovery.search.words';

export function tiktokBizApp(): { appId: string; secret: string } | null {
  const appId = Deno.env.get('TIKTOK_BIZ_APP_ID')?.trim();
  const secret = Deno.env.get('TIKTOK_BIZ_SECRET')?.trim();
  return appId && secret ? { appId, secret } : null;
}

// Business API calls answer { code: 0, message, data }; any other code is an error.
export async function tiktokBizCall(
  path: string, opts: { token?: string; body?: unknown; query?: Record<string, string> } = {}
): Promise<Record<string, any>> {
  const url = new URL(`${TIKTOK_BIZ_API}${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers['Access-Token'] = opts.token;
  const res = await fetch(url, {
    method: opts.body === undefined ? 'GET' : 'POST', headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || Number(body?.code ?? -1) !== 0) {
    throw new Error(`TikTok ${path.replace(/^\/|\/$/g, '')} ${body?.code ?? `HTTP ${res.status}`}: ${body?.message || res.statusText || 'request failed'}` +
      (body?.request_id ? ` (request_id ${body.request_id})` : ''));
  }
  return body.data ?? {};
}

function bizTokens(d: Record<string, any>): TikTokTokens {
  return {
    access_token: d.access_token, expires_in: Number(d.expires_in) || 86400,
    refresh_token: d.refresh_token, refresh_expires_in: Number(d.refresh_token_expires_in) || 31536000,
    open_id: d.open_id, scope: d.scope ?? ''
  };
}

export async function tiktokBizExchangeCode(authCode: string): Promise<TikTokTokens> {
  const a = tiktokBizApp();
  if (!a) throw new Error('TIKTOK_BIZ_APP_ID / TIKTOK_BIZ_SECRET are not set in the Supabase Edge Function secrets.');
  return bizTokens(await tiktokBizCall('/tt_user/oauth2/token/', {
    body: { client_id: a.appId, client_secret: a.secret, grant_type: 'authorization_code', auth_code: authCode, redirect_uri: TIKTOK_BIZ_REDIRECT_URI }
  }));
}

async function tiktokBizRefresh(refreshToken: string): Promise<TikTokTokens> {
  const a = tiktokBizApp();
  if (!a) throw new Error('TIKTOK_BIZ_APP_ID / TIKTOK_BIZ_SECRET are not set in the Supabase Edge Function secrets.');
  return bizTokens(await tiktokBizCall('/tt_user/oauth2/refresh_token/', {
    body: { client_id: a.appId, client_secret: a.secret, grant_type: 'refresh_token', refresh_token: refreshToken }
  }));
}

export async function tiktokBizRevoke(accessToken: string): Promise<void> {
  const a = tiktokBizApp();
  if (!a) return;
  await tiktokBizCall('/tt_user/oauth2/revoke/', { body: { client_id: a.appId, client_secret: a.secret, access_token: accessToken } });
}

// GET /business/get/ - the account's display name, username and avatar.
export async function tiktokBizAccountInfo(token: string, openId: string): Promise<{ display_name?: string; avatar_url?: string; username?: string }> {
  const d = await tiktokBizCall('/business/get/', {
    token, query: { business_id: openId, fields: JSON.stringify(['display_name', 'username', 'profile_image']) }
  });
  return { display_name: d.display_name || d.username, username: d.username, avatar_url: d.profile_image };
}

export async function saveTikTokBizTokens(
  supabase: any, t: TikTokTokens, extra: { display_name?: string; avatar_url?: string }, connectedBy: string | null
): Promise<void> {
  const { error } = await supabase.rpc('service_tiktok_biz_save', {
    p_open_id: t.open_id, p_display_name: extra.display_name ?? '', p_avatar_url: extra.avatar_url ?? '',
    p_scopes: t.scope ?? '', p_access_token: t.access_token, p_access_expires_at: secondsFromNow(t.expires_in),
    p_refresh_token: t.refresh_token, p_refresh_expires_at: secondsFromNow(t.refresh_expires_in),
    p_connected_by: connectedBy ?? '', p_is_refresh: connectedBy === null
  });
  if (error) throw new Error(`Saving the TikTok Business login failed: ${error.message}`);
}

// A working Business access token (+ open_id = business_id), refreshed first if it expires within 2 hours.
export async function getTikTokBizAccessToken(supabase: any, forceRefresh = false): Promise<{ accessToken: string; openId: string; scopes: string }> {
  const { data, error } = await supabase.rpc('service_tiktok_biz_get');
  if (error) throw new Error(`Reading the TikTok Business login failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('TikTok Business is not connected. Click "Connect TikTok Business" on the portal\'s Connect TikTok page.');

  const fresh = new Date(row.access_expires_at).getTime() - Date.now() > 2 * 60 * 60 * 1000;
  if (fresh && !forceRefresh) return { accessToken: row.access_token, openId: row.open_id, scopes: row.scopes ?? '' };

  if (new Date(row.refresh_expires_at).getTime() <= Date.now()) {
    const msg = 'The TikTok Business login has expired (about once a year). Reconnect it on the Connect TikTok page.';
    await supabase.rpc('service_tiktok_biz_error', { p_error: msg });
    throw new Error(msg);
  }
  try {
    const t = await tiktokBizRefresh(row.refresh_token);
    if (!t.open_id) t.open_id = row.open_id;
    await saveTikTokBizTokens(supabase, t, {}, null);
    return { accessToken: t.access_token, openId: t.open_id, scopes: t.scope || row.scopes || '' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await supabase.rpc('service_tiktok_biz_error', { p_error: msg });
    throw err;
  }
}

// A working access token for the connected account, refreshed first if it expires within 10 minutes.
export async function getTikTokAccessToken(supabase: any, forceRefresh = false): Promise<{ accessToken: string; openId: string; scopes: string }> {
  const { data, error } = await supabase.rpc('service_tiktok_account_get');
  if (error) throw new Error(`Reading the TikTok account failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('No TikTok account is connected. Connect it on the portal\'s Connect TikTok page.');

  const fresh = new Date(row.access_expires_at).getTime() - Date.now() > 10 * 60 * 1000;
  if (fresh && !forceRefresh) return { accessToken: row.access_token, openId: row.open_id, scopes: row.scopes ?? '' };

  if (new Date(row.refresh_expires_at).getTime() <= Date.now()) {
    const msg = 'The TikTok login has expired (about once a year). Reconnect it on the Connect TikTok page.';
    await supabase.rpc('service_tiktok_account_error', { p_error: msg });
    throw new Error(msg);
  }
  try {
    const t = await tiktokRefresh(row.refresh_token);
    await saveTikTokTokens(supabase, t, {}, null);
    return { accessToken: t.access_token, openId: t.open_id, scopes: t.scope ?? row.scopes ?? '' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await supabase.rpc('service_tiktok_account_error', { p_error: msg });
    throw err;
  }
}
