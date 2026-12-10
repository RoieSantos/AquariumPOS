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
