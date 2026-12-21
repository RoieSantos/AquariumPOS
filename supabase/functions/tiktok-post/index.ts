// Posts the TikTok queue (sql/supabase_tiktok_post_queue.sql) to the connected RS Pet Stop TikTok account
// (sql/supabase_tiktok_auth.sql). Reels go up as TikTok videos; Shipped and Delivery Done photos as
// TikTok photo posts. facebook-page-post adds the rows; this function does all the TikTok calls.
//
//   POST { action: 'dispatch' }   (pg_cron every 5 min via cron_dispatch_tiktok_posts; anyone may call it -
//       it only ever posts what is already queued, each row once)
//       1. Checks every 'processing' row with TikTok (status/fetch) -> published / inbox / failed, and removes
//          its media copy once TikTok is done with it.
//       2. Claims up to 3 due rows (within TikTokSettings.DailyLimit) and starts each: copies the photo/video
//          into the public tiktok-media bucket, then calls TikTok with source PULL_FROM_URL
//          (Direct Post with TikTokSettings.PrivacyLevel, or 'draft' = the TikTok app's inbox).
//
//   Super users (admin_username / admin_password), from tiktok-connect.html:
//   { action: 'creator_info' }       what TikTok allows this account right now (privacy options...).
//   { action: 'queue_latest_reel' }  queues the newest Facebook-published Reel (even with posting off) and
//                                    dispatches right away - the "send a test post" button.
//   { action: 'dispatch_now' }       runs dispatch now.
//
// Media URLs: TikTok only pulls from a URL prefix verified in the TikTok developer app. The prefix is the
// tiktok-media bucket's public folder: https://<project>.supabase.co/storage/v1/object/public/tiktok-media/
// (its signature file sits at the bucket root). Override with TIKTOK_MEDIA_BASE_URL if that changes.
//
// Business mode (TikTokSettings.PostMode = 'business', sql/supabase_tiktok_business.sql): the approved TikTok
// API for Business app publishes straight to @rspetstop - public, no drafts, labelled "Promotional content"
// (is_brand_organic). Videos: POST /business/video/publish/ with the caption and the Reel's cover.jpg as
// custom_thumbnail_url. Photos: POST /business/photo/publish/ (title + caption, PUBLIC_TO_EVERYONE).
// Status: GET /business/publish/status/. TikTok allows 15 video + 15 photo posts a day per account.
//   { action: 'verify_media_business' }  (super users) registers + verifies the tiktok-media URL prefix
//       with the Business app (property add -> signature file at the bucket root -> property verify).
//   { action: 'business_settings' }      (super users) /business/video/settings/ for the account.
//
// Deploy: supabase functions deploy tiktok-post --project-ref hymcmesqgpliyyeghpgq --no-verify-jwt

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { getTikTokAccessToken, getTikTokBizAccessToken, tiktokBizApp, tiktokBizCall } from '../_shared/tiktok.ts';
import { Image } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';

const TIKTOK_API = 'https://open.tiktokapis.com/v2';
const MEDIA_BUCKET = 'tiktok-media';
const STARTS_PER_RUN = 3;
const MAX_ATTEMPTS = 3;
const PROCESSING_GIVE_UP_MS = 3 * 60 * 60 * 1000;
// TikTok errors worth trying again later (rate limits, daily cap, TikTok-side trouble).
const RETRYABLE = /rate_limit|spam_risk_too_many|too_many|internal|timeout|temporarily|unavailable|HTTP 5\d\d/i;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

type QueueRow = {
  PostId: number; Source: string; SourceKey: string; PostMode: string | null; MediaType: 'video' | 'photo'; MediaBucket: string; MediaPath: string;
  Caption: string; Label: string | null; Attempts: number; PublishId: string | null; CopyPath: string | null;
  ClaimedAtUtc: string | null; Status: string;
};
type Settings = { Enabled: boolean; PostMode: 'direct' | 'draft' | 'business'; PrivacyLevel: string };
type Biz = { token: string; openId: string };

async function tiktokPost(path: string, token: string, payload: unknown): Promise<Record<string, any>> {
  const res = await fetch(`${TIKTOK_API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(payload ?? {})
  });
  const body = await res.json().catch(() => ({}));
  const code = body?.error?.code;
  if (!res.ok || (code && code !== 'ok')) {
    throw new Error(`TikTok ${code || `HTTP ${res.status}`}: ${body?.error?.message || res.statusText || 'request failed'}`);
  }
  return body.data ?? {};
}

function mediaBaseUrl(): string {
  const fromSecret = Deno.env.get('TIKTOK_MEDIA_BASE_URL')?.trim();
  if (fromSecret) return fromSecret.endsWith('/') ? fromSecret : `${fromSecret}/`;
  return `${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')}/storage/v1/object/public/${MEDIA_BUCKET}/`;
}

// TikTok counts characters as UTF-16 units; keep whole lines where possible.
function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

async function updateRow(supabase: SupabaseClient, id: number, fields: {
  status: string; publishId?: string | null; postId?: string | null; mode?: string | null; privacy?: string | null;
  copyPath?: string | null; error?: string | null; retryAt?: string | null;
}) {
  const { error } = await supabase.rpc('service_tiktok_post_update', {
    p_post_id: id, p_status: fields.status, p_publish_id: fields.publishId ?? null, p_tiktok_post_id: fields.postId ?? null,
    p_post_mode: fields.mode ?? null, p_privacy_level: fields.privacy ?? null, p_copy_path: fields.copyPath ?? null,
    p_error: fields.error ?? null, p_retry_at: fields.retryAt ?? null
  });
  if (error) console.error(`service_tiktok_post_update(${id}) failed:`, error.message);
}

async function removeCopy(supabase: SupabaseClient, row: { PostId: number; CopyPath: string | null }) {
  // Everything copied for this post sits in tiktok-media/<PostId>/ (the media and, for Reels, the cover).
  const { data: files } = await supabase.storage.from(MEDIA_BUCKET).list(String(row.PostId)).catch(() => ({ data: null }));
  const paths = (files ?? []).map((f: { name: string }) => `${row.PostId}/${f.name}`);
  if (row.CopyPath && !paths.includes(row.CopyPath)) paths.push(row.CopyPath);
  if (paths.length) await supabase.storage.from(MEDIA_BUCKET).remove(paths).catch(() => null);
  if (row.CopyPath) await supabase.rpc('service_tiktok_clear_copy', { p_post_id: row.PostId });
}

// TikTok photos and video covers: JPG within 1080 x 1920 (portrait) / 1920 x 1080 (landscape).
async function toTikTokJpeg(bytes: Uint8Array): Promise<Blob> {
  const img = await Image.decode(bytes);
  const [maxW, maxH] = img.width > img.height ? [1920, 1080] : [1080, 1920];
  const scale = Math.min(1, maxW / img.width, maxH / img.height);
  if (scale < 1) img.resize(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale)));
  return new Blob([await img.encodeJPEG(88)], { type: 'image/jpeg' });
}

// A Reel's cover.jpg (ReelQueue.CoverPath), copied next to the video for custom_thumbnail_url. Null if none.
async function copyReelCover(supabase: SupabaseClient, row: QueueRow): Promise<string | null> {
  const m = row.SourceKey.match(/^(?:test:)?reel:(\d+)/);
  if (!m || row.MediaType !== 'video') return null;
  try {
    const { data: reel } = await supabase.from('ReelQueue').select('"CoverPath"').eq('QueueId', Number(m[1])).maybeSingle();
    if (!reel?.CoverPath) return null;
    const { data } = await supabase.storage.from('video-ad-media').download(reel.CoverPath);
    if (!data) return null;
    const jpg = await toTikTokJpeg(new Uint8Array(await data.arrayBuffer()));
    const path = `${row.PostId}/cover-${Date.now()}.jpg`;
    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, jpg, { contentType: 'image/jpeg', upsert: true });
    return error ? null : `${mediaBaseUrl()}${path}`;
  } catch (err) {
    console.error(`Reel cover for TikTok #${row.PostId} skipped: ${errorText(err)}`);
    return null;
  }
}

// Once TikTok has the post: a source file kept only for TikTok (Shipped photos, src/ in tiktok-media) goes too.
async function removeSourceIfOurs(supabase: SupabaseClient, row: QueueRow) {
  if (row.MediaBucket === MEDIA_BUCKET && row.MediaPath.startsWith('src/')) {
    await supabase.storage.from(MEDIA_BUCKET).remove([row.MediaPath]).catch(() => null);
  }
}

// Copies the source photo/video into the public tiktok-media bucket; returns its path + public URL.
async function copyMedia(supabase: SupabaseClient, row: QueueRow): Promise<{ path: string; url: string }> {
  let blob: Blob;
  if (row.MediaBucket === 'url') {
    // A web address (e.g. the New Arrivals banner): download it.
    const res = await fetch(row.MediaPath);
    if (!res.ok) throw new Error(`Could not download ${row.MediaPath}: HTTP ${res.status}`);
    blob = await res.blob();
  } else {
    const { data, error } = await supabase.storage.from(row.MediaBucket).download(row.MediaPath);
    if (error || !data) throw new Error(`Could not read ${row.MediaBucket}/${row.MediaPath}: ${error?.message ?? 'not found'}`);
    blob = data;
  }
  const cleanPath = row.MediaPath.split(/[?#]/)[0];
  let ext = (cleanPath.match(/\.([a-z0-9]{2,4})$/i)?.[1] ?? (row.MediaType === 'video' ? 'mp4' : 'jpg')).toLowerCase();
  if (row.MediaType === 'photo') {
    // TikTok photo posts take JPG / WEBP only, at most 1080p (picture_size_check_failed otherwise).
    // Every photo is re-encoded as JPG and shrunk to fit 1080 x 1920 (portrait) / 1920 x 1080 (landscape).
    try {
      blob = await toTikTokJpeg(new Uint8Array(await blob.arrayBuffer()));
      ext = 'jpg';
    } catch (err) {
      throw new Error(`Could not prepare the photo for TikTok (JPG, max 1080p): ${errorText(err)}`);
    }
  }
  const path = `${row.PostId}/${row.Source}-${Date.now()}.${ext}`;
  const contentType = row.MediaType === 'video' ? 'video/mp4' : (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
  const { error: upError } = await supabase.storage.from(MEDIA_BUCKET).upload(path, blob, { contentType, upsert: true });
  if (upError) throw new Error(`Could not copy the media for TikTok: ${upError.message}`);
  return { path, url: `${mediaBaseUrl()}${path}` };
}

async function creatorInfo(token: string): Promise<Record<string, any>> {
  return await tiktokPost('/post/publish/creator_info/query/', token, {});
}

// Business mode: publishes straight to @rspetstop (public). Returns the share_id as publish_id.
async function startBusinessPost(supabase: SupabaseClient, biz: Biz, row: QueueRow, settings: Settings, mediaUrl: string) {
  const caption = row.Caption || row.Label || 'RS Pet Stop';
  if (row.MediaType === 'video') {
    const cover = await copyReelCover(supabase, row);
    const d = await tiktokBizCall('/business/video/publish/', {
      token: biz.token,
      body: {
        business_id: biz.openId, video_url: mediaUrl, ...(cover ? { custom_thumbnail_url: cover } : {}),
        post_info: {
          caption: clip(caption, 2200), is_brand_organic: true, is_branded_content: false,
          disable_comment: false, disable_duet: false, disable_stitch: false
        }
      }
    });
    return { publishId: String(d.share_id), mode: 'business', privacy: 'PUBLIC_TO_EVERYONE' };
  }
  const privacy = settings.PrivacyLevel || 'PUBLIC_TO_EVERYONE';
  // As documented. Since 2026-12-21 TikTok answers 40002 "request parameter type is incorrect" to every
  // photo body (even a bare draft) for our account; dispatch() then sends the photo to the TikTok drafts
  // with the creator login instead (PHOTO_BIZ_REJECTED), so photos go public again by themselves once fixed.
  const d = await tiktokBizCall('/business/photo/publish/', {
    token: biz.token,
    body: {
      business_id: biz.openId, photo_images: [mediaUrl], photo_cover_index: 0,
      post_info: {
        title: clip(caption.split('\n')[0] || 'RS Pet Stop', 90), caption: clip(caption, 4000),
        privacy_level: privacy, auto_add_music: true, is_brand_organic: true, is_branded_content: false,
        disable_comment: false
      }
    }
  });
  return { publishId: String(d.share_id), mode: 'business', privacy };
}

const PHOTO_BIZ_REJECTED = /photo\/publish 40002\b/;

// Starts one post at TikTok. Returns the publish_id plus the mode/privacy used.
async function startPost(token: string, row: QueueRow, settings: Settings, mediaUrl: string) {
  const caption = row.Caption || row.Label || 'RS Pet Stop';
  if (settings.PostMode === 'draft') {
    if (row.MediaType === 'video') {
      const d = await tiktokPost('/post/publish/inbox/video/init/', token, { source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl } });
      return { publishId: String(d.publish_id), mode: 'draft', privacy: null };
    }
    const d = await tiktokPost('/post/publish/content/init/', token, {
      post_info: { title: clip(caption.split('\n')[0] || 'RS Pet Stop', 90), description: clip(caption, 4000) },
      source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: [mediaUrl] },
      post_mode: 'MEDIA_UPLOAD', media_type: 'PHOTO'
    });
    return { publishId: String(d.publish_id), mode: 'draft', privacy: null };
  }

  // Direct Post: TikTok requires asking which privacy levels this account may use right now.
  const info = await creatorInfo(token);
  const options: string[] = Array.isArray(info.privacy_level_options) ? info.privacy_level_options : [];
  if (options.length && !options.includes(settings.PrivacyLevel)) {
    throw new Error(`TikTok does not allow "${settings.PrivacyLevel}" for this account right now (allowed: ${options.join(', ')}). ` +
      'Until the app passes TikTok\'s content audit only SELF_ONLY works - change it on the Connect TikTok page, or use Draft mode.');
  }
  if (row.MediaType === 'video') {
    const d = await tiktokPost('/post/publish/video/init/', token, {
      post_info: {
        title: clip(caption, 2200), privacy_level: settings.PrivacyLevel,
        disable_comment: Boolean(info.comment_disabled), disable_duet: Boolean(info.duet_disabled), disable_stitch: Boolean(info.stitch_disabled)
      },
      source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl }
    });
    return { publishId: String(d.publish_id), mode: 'direct', privacy: settings.PrivacyLevel };
  }
  const d = await tiktokPost('/post/publish/content/init/', token, {
    post_info: {
      title: clip(caption.split('\n')[0] || 'RS Pet Stop', 90), description: clip(caption, 4000),
      privacy_level: settings.PrivacyLevel, disable_comment: Boolean(info.comment_disabled), auto_add_music: true
    },
    source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: [mediaUrl] },
    post_mode: 'DIRECT_POST', media_type: 'PHOTO'
  });
  return { publishId: String(d.publish_id), mode: 'direct', privacy: settings.PrivacyLevel };
}

async function checkProcessing(supabase: SupabaseClient, getToken: () => Promise<string>, getBiz: () => Promise<Biz>) {
  const { data: rows } = await supabase.from('TikTokPostQueue').select('*').eq('Status', 'processing').order('PostId').limit(20);
  const results: Array<{ post_id: number; status: string; error?: string }> = [];
  for (const row of (rows ?? []) as QueueRow[]) {
    try {
      let d: Record<string, any>;
      if (row.PostMode === 'business') {
        const biz = await getBiz();
        d = await tiktokBizCall('/business/publish/status/', { token: biz.token, query: { business_id: biz.openId, publish_id: String(row.PublishId) } });
        d = { ...d, fail_reason: d.reason, publicaly_available_post_id: d.post_ids };
      } else {
        d = await tiktokPost('/post/publish/status/fetch/', await getToken(), { publish_id: row.PublishId });
      }
      const status = String(d.status ?? '');
      if (status === 'PUBLISH_COMPLETE') {
        const ids = Array.isArray(d.publicaly_available_post_id) ? d.publicaly_available_post_id : [];
        await updateRow(supabase, row.PostId, { status: 'published', postId: ids.length ? String(ids[0]) : null });
        await removeCopy(supabase, row);
        await removeSourceIfOurs(supabase, row);
        results.push({ post_id: row.PostId, status: 'published' });
      } else if (status === 'SEND_TO_USER_INBOX') {
        await updateRow(supabase, row.PostId, { status: 'inbox' });
        await removeCopy(supabase, row);
        await removeSourceIfOurs(supabase, row);
        results.push({ post_id: row.PostId, status: 'inbox' });
      } else if (status === 'FAILED') {
        await updateRow(supabase, row.PostId, { status: 'failed', error: `TikTok: ${d.fail_reason || 'failed'}` });
        await removeCopy(supabase, row);
        results.push({ post_id: row.PostId, status: 'failed', error: d.fail_reason });
      } else if (row.ClaimedAtUtc && Date.now() - new Date(row.ClaimedAtUtc).getTime() > PROCESSING_GIVE_UP_MS) {
        await updateRow(supabase, row.PostId, { status: 'failed', error: `TikTok never finished (last status ${status || 'unknown'}).` });
        await removeCopy(supabase, row);
        results.push({ post_id: row.PostId, status: 'failed' });
      } else {
        results.push({ post_id: row.PostId, status: `processing (${status})` });
      }
    } catch (err) {
      results.push({ post_id: row.PostId, status: 'check_failed', error: errorText(err) });
    }
  }
  return results;
}

async function dispatch(supabase: SupabaseClient) {
  const { data: s } = await supabase.from('TikTokSettings').select('*').eq('SettingsKey', 'main').maybeSingle();
  const settings = s as Settings | null;
  if (!settings?.Enabled) return { enabled: false, checked: [], started: [] };

  // Logins are fetched only when needed: Business mode never touches the creator login and vice versa
  // (rows still 'processing' from the other mode are checked with their own login).
  let tokenP: Promise<string> | null = null;
  let bizP: Promise<Biz> | null = null;
  const getToken = () => (tokenP ??= getTikTokAccessToken(supabase).then((t) => t.accessToken));
  const getBiz = () => (bizP ??= getTikTokBizAccessToken(supabase).then((t) => ({ token: t.accessToken, openId: t.openId })));
  try {
    if (settings.PostMode === 'business') await getBiz(); else await getToken();
  } catch (err) {
    return { enabled: true, error: errorText(err), checked: [], started: [] };
  }

  const checked = await checkProcessing(supabase, getToken, getBiz);

  const { data: claimed, error: claimError } = await supabase.rpc('service_tiktok_claim_due', { p_limit: STARTS_PER_RUN });
  if (claimError) return { enabled: true, error: `Claim failed: ${claimError.message}`, checked, started: [] };

  const started: Array<{ post_id: number; status: string; error?: string }> = [];
  for (const row of (claimed ?? []) as QueueRow[]) {
    let copyPath: string | null = null;
    try {
      const copy = await copyMedia(supabase, row);
      copyPath = copy.path;
      let r: { publishId: string; mode: string; privacy: string | null };
      if (settings.PostMode !== 'business') {
        r = await startPost(await getToken(), row, settings, copy.url);
      } else {
        try {
          r = await startBusinessPost(supabase, await getBiz(), row, settings, copy.url);
        } catch (err) {
          if (row.MediaType !== 'photo' || !PHOTO_BIZ_REJECTED.test(errorText(err))) throw err;
          // Business photo posts rejected (see startBusinessPost): drafts via the creator login instead.
          r = await startPost(await getToken(), row, { ...settings, PostMode: 'draft' }, copy.url);
        }
      }
      await updateRow(supabase, row.PostId, { status: 'processing', publishId: r.publishId, mode: r.mode, privacy: r.privacy, copyPath });
      started.push({ post_id: row.PostId, status: 'processing' });
    } catch (err) {
      const msg = errorText(err);
      if (copyPath) await supabase.storage.from(MEDIA_BUCKET).remove([copyPath]).catch(() => null);
      const retry = RETRYABLE.test(msg) && row.Attempts < MAX_ATTEMPTS;
      await updateRow(supabase, row.PostId, retry
        ? { status: 'queued', error: msg, retryAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() }
        : { status: 'failed', error: msg });
      started.push({ post_id: row.PostId, status: retry ? 'retry_later' : 'failed', error: msg });
    }
  }
  return { enabled: true, checked, started };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: 'tiktok-post is missing its Supabase secrets.' }, 500);
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    // empty body = dispatch
  }
  const action = String(body.action ?? 'dispatch');

  if (action === 'dispatch') return jsonResponse(await dispatch(supabase));

  // Everything else: super users only.
  const { data: authorized, error: authError } = await supabase.rpc('is_admin_authorized', {
    p_username: String(body.admin_username ?? ''),
    p_password: String(body.admin_password ?? '')
  });
  if (authError || !authorized) return jsonResponse({ error: 'Not authorized.' }, 401);

  if (action === 'creator_info') {
    try {
      const { accessToken } = await getTikTokAccessToken(supabase);
      return jsonResponse({ ok: true, info: await creatorInfo(accessToken) });
    } catch (err) {
      return jsonResponse({ error: errorText(err) }, 502);
    }
  }

  // TikTok's URL-prefix check for the media folder: puts tiktok<code>.txt (content derived from the name,
  // the same pattern TikTok uses) at the root of the tiktok-media bucket.
  if (action === 'put_verification_file') {
    const name = String(body.file_name ?? '').trim();
    const m = name.match(/^tiktok([A-Za-z0-9]{10,64})\.txt$/);
    if (!m) return jsonResponse({ error: 'File name must look like tiktokXXXXXXXX.txt (as TikTok shows it).' }, 400);
    const content = new TextEncoder().encode(`tiktok-developers-site-verification=${m[1]}`);
    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(name, content, { contentType: 'text/plain', upsert: true });
    if (error) return jsonResponse({ error: `Could not save it: ${error.message}` }, 500);
    return jsonResponse({ ok: true, url: `${mediaBaseUrl()}${name}` });
  }

  // Registers the tiktok-media folder with the Business app and verifies it: property/add returns a file
  // name + signature, the file goes to the bucket root, then property/verify. Safe to repeat.
  if (action === 'verify_media_business') {
    const app = tiktokBizApp();
    if (!app) return jsonResponse({ error: 'TIKTOK_BIZ_APP_ID / TIKTOK_BIZ_SECRET are not set in the Supabase Edge Function secrets yet.' }, 400);
    const meta = { property_type: 2, url: mediaBaseUrl() };
    const steps: string[] = [];
    try {
      try {
        const added = await tiktokBizCall('/business/property/add/', { body: { app_id: app.appId, secret: app.secret, url_property_meta: meta } });
        const info = added.url_property_info ?? {};
        const name = String(info.file_name ?? '').replace(/(\.txt)+$/i, '') + '.txt';
        if (!info.signature || name === '.txt') throw new Error('TikTok sent no signature file.');
        const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(name, new TextEncoder().encode(String(info.signature)),
          { contentType: 'text/plain', upsert: true });
        if (error) throw new Error(`Could not save ${name}: ${error.message}`);
        steps.push(`added; signature file ${name} saved`);
      } catch (err) {
        // Already added earlier (its file should already be in place) - go straight to verify.
        steps.push(`add skipped: ${errorText(err)}`);
      }
      const v = await tiktokBizCall('/business/property/verify/', { body: { app_id: app.appId, secret: app.secret, url_property_meta: meta } });
      const ok = Number(v.url_property_info?.property_status) === 1;
      await supabase.rpc('service_tiktok_biz_media_verified', { p_verified: ok });
      return jsonResponse(ok ? { ok: true, url: meta.url, steps } : { error: `TikTok did not verify ${meta.url} yet (status ${v.url_property_info?.property_status}).`, steps }, ok ? 200 : 502);
    } catch (err) {
      return jsonResponse({ error: errorText(err), steps }, 502);
    }
  }

  if (action === 'business_settings') {
    try {
      const biz = await getTikTokBizAccessToken(supabase);
      return jsonResponse({ ok: true, info: await tiktokBizCall('/business/video/settings/', { token: biz.accessToken, query: { business_id: biz.openId } }) });
    } catch (err) {
      return jsonResponse({ error: errorText(err) }, 502);
    }
  }

  if (action === 'dispatch_now') {
    const { data: s } = await supabase.from('TikTokSettings').select('"Enabled"').eq('SettingsKey', 'main').maybeSingle();
    if (!s?.Enabled) return jsonResponse({ error: 'TikTok posting is switched off. Turn it on (and Save) first.' }, 400);
    return jsonResponse({ ok: true, ...(await dispatch(supabase)) });
  }

  if (action === 'queue_latest_reel') {
    const { data: s } = await supabase.from('TikTokSettings').select('"Enabled"').eq('SettingsKey', 'main').maybeSingle();
    if (!s?.Enabled) return jsonResponse({ error: 'TikTok posting is switched off. Turn it on (and Save) first.' }, 400);
    const { data: reel } = await supabase.from('ReelQueue').select('"QueueId", "FolderName", "Caption", "VideoPath"')
      .in('Status', ['published', 'scheduled']).order('QueueId', { ascending: false }).limit(1).maybeSingle();
    if (!reel) return jsonResponse({ error: 'No Facebook-published Reel found to send.' }, 404);
    const { data: id, error } = await supabase.rpc('service_tiktok_queue_add', {
      p_source: 'test', p_source_key: `test:reel:${reel.QueueId}:${Date.now()}`, p_media_type: 'video',
      p_media_bucket: 'video-ad-media', p_media_path: reel.VideoPath, p_caption: reel.Caption,
      p_label: `Test - Reel ${reel.FolderName}`, p_due_at: new Date().toISOString(), p_force: true
    });
    if (error) return jsonResponse({ error: error.message }, 500);
    return jsonResponse({ ok: true, post_id: id, ...(await dispatch(supabase)) });
  }

  return jsonResponse({ error: `Unknown action '${action}'.` }, 400);
});
