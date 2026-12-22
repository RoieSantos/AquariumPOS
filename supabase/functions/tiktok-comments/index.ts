// TikTok comments -> GMA Conversations, answered by Alice.
//
// Reads the comments on our TikTok videos through the TikTok API for Business (the 'business' login from
// tiktok-auth, scopes comment.list + comment.list.manage) and saves each one in public."FacebookPostComments"
// - the same table as Facebook comments - with "PageId" = 'tiktok' and ids prefixed 'tt:', so GMA
// Conversations' Comments tab lists them with a TikTok badge (sql/supabase_tiktok_comments.sql).
// New comments get a short PUBLIC reply from Alice under the comment. TikTok's API has no private reply,
// so prices/stock/orders are never answered on TikTok: Alice points them to Messenger or rspetstop.com.
// Facebook's version is facebook-messenger-webhook/comments.ts; the rules here follow it.
//
//   POST { action: 'sync' }            pg_cron every 5 min (cron_sync_tiktok_comments). Answers at once
//                                      and works in the background. Add wait: true to get the summary.
//   POST { action: 'staff_reply', admin_username, admin_password, comment_id, message }
//                                      GMA Conversations' Comments tab: staff answer a TikTok comment.
//
// Only comments made after TikTokSettings."CommentsSinceUtc" (and in the last 3 days) are auto-answered;
// older ones are listed only. Alice on/off: TikTokSettings."CommentAutoReply" (Connect TikTok page).
// Deploy with --no-verify-jwt.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk@0.124.0';
import { trackAiUsage } from '../_shared/ai-usage.ts';
import { READ_ONLY_TOOL_NAMES, buildCurrentTimeLine, buildSystemPrompt, runChatbotTurn } from '../_shared/chatbot-engine.ts';
import { getTikTokBizAccessToken, tiktokBizCall } from '../_shared/tiktok.ts';

const PAGE_ID = 'tiktok';
const STORE_TIMEZONE = 'Asia/Manila';
const DEFAULT_MODEL = 'claude-sonnet-5';
const MAX_REPLIES_PER_RUN = 6;           // the rest wait for the next 5-minute run
const MAX_REPLY_AGE_HOURS = 72;          // never answer a comment that sat unanswered for days
const MAX_COMMENT_PAGES = 3;             // 30 comments a page
const PER_PERSON_WINDOW_MINUTES = 10;
const PER_PERSON_MAX_REPLIES = 4;
const REPLYING_STUCK_MINUTES = 15;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const TIKTOK_COMMENT_RULES = [
  'TIKTOK COMMENT MODE - this turn is NOT a chat. Someone commented on one of our TikTok videos (@rspetstop), and you are writing the PUBLIC reply the account posts under their comment. Everything above about the store, products and tone still applies, with these rules on top:',
  '- Sound like a real person from the store, not a bot - short (one or two sentences), warm, casual, in the SAME language/mix the commenter used (English, Tagalog or Taglish). Do NOT start with their name or "Hi [name]!" - just answer. One emoji at most, and not every time. Vary your wording - never a canned template.',
  '- Filipino comment shorthand: "hm", "hm po", "hmp", "hm magkano", "how much", "magkano", "price?", "pr?" all mean "HOW MUCH" - a price question, never "hmm". "pm", "pm po", "pa-pm", "dm" = they want details privately. "avail?", "available pa?", "meron pa?" = stock question. "sold?", "mine", "pa-reserve" = they want to buy it.',
  '- We CANNOT message them privately from TikTok. NEVER put a price, stock count, order detail, phone number or other personal detail in the reply. If they asked about price, availability, ordering, delivery or their order, or want a "pm": tell them (in their language) to message us on Facebook Messenger at m.me/RSPetStop (our Facebook Page "RS Pet Stop") - or to chat with us on rspetstop.com, where we can help right away. Write the link exactly as m.me/RSPetStop (no https://), once per reply. Never say you sent them a message.',
  '- General questions that are fine in public (what fish/tank/filter suits something, how to set up or care for a tank, where we are in general terms, opening days): answer briefly and helpfully, and add the Messenger/website pointer only if they will need a price or an order.',
  '- Compliments, emoji, "nice!", tagging a friend: a short, friendly thank-you that fits what they said.',
  '- Complaints / angry comments: calm and apologetic, never argue in public; ask them to message us on Facebook Messenger at m.me/RSPetStop so we can fix it; set escalate_reason so staff are notified.',
  '- Spam, scams, abusive or meaningless comments: public_reply null.',
  '- If they ask whether the account is a bot, answer honestly that it\'s an automated assistant.',
  '- Keep it under 300 characters.',
  'Your FINAL answer must be ONLY a JSON object, no other text: {"public_reply": string or null, "escalate_reason": string or null}'
].join('\n');

const REEL_COMMENT_RULES = [
  'THIS COMMENT IS ON ONE OF OUR REELS - a short educational video (often a stickman story between a customer and the store owner) that teaches fishkeeping. Its script is given with the comment. On top of the rules above:',
  '- Fishkeeping question about the Reel\'s topic (cycling, how long, acclimating, feeding, water changes, stands, sunlight, filters, which fish...): answer it right in the reply - helpful and specific, up to 2-3 short sentences, so everyone watching learns too. Stay consistent with what the Reel says; you may add well-known general care facts, but never contradict the Reel and never invent product claims. Still no prices or stock.',
  '- Their own problem (sick or dying fish, cloudy/green water, their tank\'s readings): a short, useful pointer, and ask them to message us on Facebook Messenger at m.me/RSPetStop with the details (tank size, how long it\'s been set up, fish, test readings, a photo) so we can help properly. General, cautious guidance only - never a definite diagnosis or a medication dosage.',
  '- Reactions to the story itself ("haha", "relate", "guilty 😂", "that\'s me"): play along briefly and lightly, in the Reel\'s friendly humor - never make fun of the commenter.',
  '- "Part 2?", "next!", "more please": thank them and say to follow @rspetstop so they don\'t miss the next part (the script says what\'s next). Never promise a date or time.',
  '- Someone says the Reel is wrong or gives a different method: thank them, stay gracious and never argue; agree where they have a fair point. If they point out what looks like a real mistake in the Reel, also set escalate_reason so the owner can check it. If they didn\'t say which part is wrong, ask them.',
  '- Never say the video is AI-made or animated by a bot; you\'re the store replying.'
].join('\n');

interface TikTokComment {
  comment_id: string;
  video_id: string;
  parent_comment_id?: string;
  unique_identifier?: string;
  user_id?: string;
  username?: string;
  display_name?: string;
  text?: string;
  image_url?: string;
  create_time?: string | number;
  owner?: boolean;
  status?: string;
  replies?: number;
  reply_list?: TikTokComment[];
}

interface Biz { token: string; openId: string }

const tt = (id: unknown) => `tt:${String(id)}`;

// TikTok sends create_time two ways: epoch seconds ("1797776350") on comments and /comment/reply/list/,
// but "2026-12-21 04:17:18" (UTC) on the 3 replies bundled with each comment. 0 = unknown.
function createdAtMs(v: unknown): number {
  const t = String(v ?? '').trim();
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const ms = Date.parse(t.includes('T') ? t : `${t.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? ms : 0;
}
const raw = (id: string) => id.replace(/^tt:/, '');
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getBiz(supabase: SupabaseClient): Promise<Biz> {
  const t = await getTikTokBizAccessToken(supabase);
  return { token: t.accessToken, openId: t.openId };
}

async function broadcastComments(): Promise<void> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return;
  await fetch(`${url}/realtime/v1/api/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ messages: [{ topic: 'gma-inbox', event: 'comments_changed', payload: { psid: '' }, private: false }] })
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Reading TikTok
// ---------------------------------------------------------------------------
async function listVideos(biz: Biz): Promise<Record<string, any>[]> {
  const data = await tiktokBizCall('/business/video/list/', {
    token: biz.token,
    query: {
      business_id: biz.openId,
      fields: JSON.stringify(['item_id', 'create_time', 'caption', 'share_url', 'thumbnail_url', 'comments']),
      max_count: '20'
    }
  });
  return (data.videos ?? data.list ?? []) as Record<string, any>[];
}

async function listComments(biz: Biz, videoId: string): Promise<TikTokComment[]> {
  const out: TikTokComment[] = [];
  let cursor = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page++) {
    const data = await tiktokBizCall('/business/comment/list/', {
      token: biz.token,
      query: {
        business_id: biz.openId, video_id: videoId, include_replies: 'true',
        sort_field: 'create_time', sort_order: 'desc', max_count: '30', cursor: String(cursor)
      }
    });
    for (const c of (data.comments ?? []) as TikTokComment[]) {
      out.push(c);
      const shown = c.reply_list ?? [];
      for (const r of shown) out.push({ ...r, parent_comment_id: r.parent_comment_id ?? c.comment_id, video_id: r.video_id ?? c.video_id });
      // Only 3 replies come with each comment - read the whole thread when there are more.
      if (Number(c.replies ?? 0) > shown.length) {
        try {
          const rd = await tiktokBizCall('/business/comment/reply/list/', {
            token: biz.token,
            query: { business_id: biz.openId, video_id: videoId, comment_id: String(c.comment_id), sort_field: 'create_time', sort_order: 'desc', max_count: '30' }
          });
          for (const r of (rd.comments ?? []) as TikTokComment[]) {
            out.push({ ...r, parent_comment_id: r.parent_comment_id ?? c.comment_id, video_id: r.video_id ?? c.video_id });
          }
        } catch (err) {
          console.error(`reply list ${c.comment_id}:`, err instanceof Error ? err.message : err);
        }
      }
    }
    if (!data.has_more) break;
    cursor = Number(data.cursor ?? 0);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sync: TikTok -> FacebookPostComments
// ---------------------------------------------------------------------------
async function saveComments(
  supabase: SupabaseClient, video: Record<string, any>, comments: TikTokComment[],
  autoReply: boolean, sinceMs: number
): Promise<number> {
  const byId = new Map<string, TikTokComment>();
  for (const c of comments) if (c?.comment_id) byId.set(tt(c.comment_id), c);
  if (byId.size === 0) return 0;

  const ids = [...byId.keys()];
  const known = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('FacebookPostComments').select('CommentId, ReceivedAtUtc').in('CommentId', ids.slice(i, i + 200));
    for (const r of data ?? []) known.set(String(r.CommentId), new Date(r.ReceivedAtUtc).getTime());
  }
  // Rows saved with a wrong time (before createdAtMs read both formats) - put the real time back.
  for (const [id, savedMs] of known) {
    const realMs = createdAtMs(byId.get(id)?.create_time);
    if (realMs && Math.abs(realMs - savedMs) > 60_000) {
      await supabase.from('FacebookPostComments').update({ ReceivedAtUtc: new Date(realMs).toISOString() }).eq('CommentId', id);
    }
  }

  const now = Date.now();
  const rows = [];
  for (const [id, c] of byId) {
    if (known.has(id)) continue;
    const createdMs = createdAtMs(c.create_time);
    const text = str(c.text);
    // Unknown date: list it, never auto-answer it.
    const eligible = autoReply && !c.owner && c.status !== 'HIDDEN' && !!text && createdMs > 0
      && createdMs >= sinceMs && now - createdMs < MAX_REPLY_AGE_HOURS * 3600 * 1000;
    rows.push({
      CommentId: id,
      PageId: PAGE_ID,
      PostId: String(c.video_id ?? video.item_id),
      ParentId: c.parent_comment_id ? tt(c.parent_comment_id) : null,
      FromId: c.owner ? PAGE_ID : tt(c.unique_identifier || c.user_id || c.username || 'unknown'),
      FromName: str(c.display_name) ?? (c.username ? `@${c.username}` : null),
      Message: text,
      PhotoUrl: str(c.image_url),
      Status: c.owner ? 'PageReply' : eligible ? 'Processing' : 'Received',
      RepliedBy: c.owner ? 'TikTok' : null,
      PostMessage: str(video.caption),
      PostPermalink: str(video.share_url),
      PostPicture: str(video.thumbnail_url),
      ReceivedAtUtc: new Date(createdMs || now).toISOString()
    });
  }
  if (rows.length === 0) return 0;
  // ignoreDuplicates: a staff/Alice reply already saved (with who sent it) is left alone.
  const { error } = await supabase.from('FacebookPostComments').upsert(rows, { onConflict: 'CommentId', ignoreDuplicates: true });
  if (error) throw new Error(`Saving TikTok comments failed: ${error.message}`);
  return rows.length;
}

async function syncComments(supabase: SupabaseClient, biz: Biz, autoReply: boolean, sinceMs: number) {
  const videos = await listVideos(biz);
  const ids = videos.map((v) => String(v.item_id)).filter(Boolean);
  const { data: seenRows } = ids.length
    ? await supabase.from('TikTokVideos').select('VideoId, SeenCommentCount').in('VideoId', ids)
    : { data: [] };
  const seen = new Map((seenRows ?? []).map((r) => [String(r.VideoId), Number(r.SeenCommentCount)]));

  let added = 0;
  const errors: string[] = [];
  for (const v of videos) {
    const videoId = String(v.item_id ?? '');
    if (!videoId) continue;
    const count = Number(v.comments ?? 0);
    const row = {
      VideoId: videoId, Caption: str(v.caption), ShareUrl: str(v.share_url), ThumbnailUrl: str(v.thumbnail_url),
      CommentCount: count, PostedAtUtc: createdAtMs(v.create_time) ? new Date(createdAtMs(v.create_time)).toISOString() : null,
      UpdatedAtUtc: new Date().toISOString()
    };
    if (count === (seen.get(videoId) ?? -1) || (count === 0 && !seen.has(videoId))) {
      await supabase.from('TikTokVideos').upsert({ ...row, SeenCommentCount: count }, { onConflict: 'VideoId' });
      continue;
    }
    try {
      added += await saveComments(supabase, v, await listComments(biz, videoId), autoReply, sinceMs);
      await supabase.from('TikTokVideos').upsert({ ...row, SeenCommentCount: count }, { onConflict: 'VideoId' });
      // TikTok's thumbnail links expire - keep every comment on this video pointing at the fresh one.
      if (row.ThumbnailUrl) {
        await supabase.from('FacebookPostComments').update({ PostPicture: row.ThumbnailUrl })
          .eq('PageId', PAGE_ID).eq('PostId', videoId);
      }
    } catch (err) {
      errors.push(`video ${videoId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { videos: videos.length, added, errors };
}

// ---------------------------------------------------------------------------
// Alice
// ---------------------------------------------------------------------------
async function findOurReel(supabase: SupabaseClient, videoId: string, caption: string | null) {
  try {
    let queueId: string | null = null;
    const { data: q } = await supabase.from('TikTokPostQueue').select('SourceKey').eq('TikTokPostId', videoId).limit(1);
    const key = String(q?.[0]?.SourceKey ?? '');
    const m = key.match(/(?:^|:)reel:(\d+)$/);
    if (m) queueId = m[1];
    const query = supabase.from('ReelQueue').select('*').limit(1);
    const { data: rows } = queueId
      ? await query.eq('QueueId', Number(queueId))
      : caption ? await query.eq('Caption', caption) : { data: null };
    const row = rows?.[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return { caption: str(row.Caption), script: str(row.Script) };
  } catch {
    return null;
  }
}

function parsePlan(text: string): { public_reply: string | null; escalate_reason: string | null } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const r = JSON.parse(match[0]);
    return { public_reply: str(r.public_reply), escalate_reason: str(r.escalate_reason) };
  } catch {
    return null;
  }
}

// Posts under the comment's thread. TikTok threads are one level deep, so a reply to a reply goes under the
// top-level comment, tagged with the person's @username.
async function postReply(biz: Biz, videoId: string, commentId: string, parentId: string | null, text: string): Promise<string | null> {
  const data = await tiktokBizCall('/business/comment/reply/create/', {
    token: biz.token,
    body: { business_id: biz.openId, video_id: videoId, comment_id: raw(parentId ?? commentId), text: text.slice(0, 1200) }
  });
  const id = data.comment_id ?? data.reply_id ?? data.comment?.comment_id ?? null;
  return id ? tt(id) : null;
}

async function answerComments(supabase: SupabaseClient, biz: Biz) {
  // Replies that died mid-way (function stopped) - don't leave them hanging forever.
  await supabase.from('FacebookPostComments')
    .update({ Status: 'Failed', Error: 'Stopped before the reply was sent.' })
    .eq('PageId', PAGE_ID).eq('Status', 'Replying')
    .lt('RepliedAtUtc', new Date(Date.now() - REPLYING_STUCK_MINUTES * 60000).toISOString());

  const { data: pending } = await supabase.from('FacebookPostComments')
    .select('*').eq('PageId', PAGE_ID).eq('Status', 'Processing')
    .order('ReceivedAtUtc', { ascending: true }).limit(MAX_REPLIES_PER_RUN);
  if (!pending?.length) return { replied: 0, skipped: 0, failed: 0 };

  const [{ data: aiSettings }, { data: storeInfo }, { data: companyInfo }, { data: followUpSettings }] = await Promise.all([
    supabase.from('ChatbotAiSettings').select('*').eq('Id', 1).maybeSingle(),
    supabase.from('ChatbotStoreInfo').select('*').eq('Id', 1).maybeSingle(),
    supabase.from('CompanyInfo').select('*').eq('Id', 1).maybeSingle(),
    supabase.from('ChatbotFollowUpSettings').select('*').eq('Id', 1).maybeSingle()
  ]);
  const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set.');
  const anthropic = trackAiUsage(new Anthropic({ apiKey: anthropicKey }), 'tiktok-comments');
  const model = (aiSettings?.AiModel as string | undefined)?.trim() || Deno.env.get('CLAUDE_MODEL') || DEFAULT_MODEL;

  let replied = 0, skipped = 0, failed = 0;
  for (const c of pending) {
    // Claim it, so an overlapping run can't answer the same comment twice.
    const { data: claimed } = await supabase.from('FacebookPostComments')
      .update({ Status: 'Replying', RepliedAtUtc: new Date().toISOString() })
      .eq('CommentId', c.CommentId).eq('Status', 'Processing').select('CommentId');
    if (!claimed?.length) continue;
    const finish = (u: Record<string, unknown>) =>
      supabase.from('FacebookPostComments').update({ ...u, RepliedAtUtc: new Date().toISOString() }).eq('CommentId', c.CommentId);

    const windowStart = new Date(Date.now() - PER_PERSON_WINDOW_MINUTES * 60000).toISOString();
    const { count } = await supabase.from('FacebookPostComments')
      .select('CommentId', { count: 'exact', head: true })
      .eq('FromId', c.FromId).eq('Status', 'Replied').gte('RepliedAtUtc', windowStart);
    if ((count ?? 0) >= PER_PERSON_MAX_REPLIES) {
      await finish({ Status: 'Skipped', Error: 'Too many comments from this person in a short time.' });
      skipped++;
      continue;
    }

    const parent = c.ParentId
      ? (await supabase.from('FacebookPostComments').select('FromId, FromName, Message, Status').eq('CommentId', c.ParentId).maybeSingle()).data
      : null;
    const reel = await findOurReel(supabase, String(c.PostId), str(c.PostMessage));
    const caption = str(c.PostMessage) ?? reel?.caption ?? null;
    const systemBlocks = [
      { type: 'text' as const, text: buildSystemPrompt(storeInfo, companyInfo, aiSettings, followUpSettings), cache_control: { type: 'ephemeral' as const } },
      { type: 'text' as const, text: TIKTOK_COMMENT_RULES },
      ...(reel ? [{ type: 'text' as const, text: REEL_COMMENT_RULES }] : []),
      { type: 'text' as const, text: buildCurrentTimeLine(STORE_TIMEZONE) }
    ];
    const context = [
      reel
        ? `Our TikTok video is one of our Reels. Caption: ${caption ? `"${caption}"` : '(none)'}\nWhat the Reel says (script):\n${reel.script ?? '(script not saved - go by the caption)'}`
        : `Our TikTok post: ${caption ? `"${caption}"` : '(no caption available)'}`,
      parent
        ? `Their comment is a reply in a thread under ${parent.Status === 'PageReply' ? 'OUR earlier reply' : `${parent.FromName || 'someone'}'s comment`}: "${String(parent.Message ?? '').trim()}"`
        : null,
      `Commenter: ${c.FromName || '(name unavailable)'}`,
      `Their comment: ${c.Message ? `"${c.Message}"` : '(no text)'}${c.PhotoUrl ? ' [they attached an image]' : ''}`
    ].filter(Boolean).join('\n');

    let plan = null;
    let rawText = '';
    try {
      rawText = await runChatbotTurn({
        supabase, anthropic, model,
        psid: `tiktok-comment:${raw(String(c.CommentId))}`,
        pageId: PAGE_ID,
        messages: [{ role: 'user', content: context }],
        followUpSettings, aiSettings, systemBlocks,
        simulate: false, pageAccessToken: '', graphVersion: 'v21.0',
        allowedToolNames: READ_ONLY_TOOL_NAMES
      } as never);
      plan = parsePlan(rawText);
    } catch (err) {
      await finish({ Status: 'Failed', Error: `AI error: ${err instanceof Error ? err.message : String(err)}` });
      failed++;
      continue;
    }
    if (!plan) {
      await finish({ Status: 'Failed', Error: `Could not read the AI's reply: ${rawText.slice(0, 500)}` });
      failed++;
      continue;
    }
    if (!plan.public_reply) {
      await finish({ Status: 'Skipped', Error: 'AI chose not to reply (spam/abusive/meaningless).' });
      skipped++;
    } else {
      // Replying to a reply: tag them, since the answer lands under the top-level comment.
      const handle = c.ParentId && typeof c.FromName === 'string' && c.FromName.startsWith('@') ? `${c.FromName} ` : '';
      try {
        const replyId = await postReply(biz, String(c.PostId), String(c.CommentId), c.ParentId ? String(c.ParentId) : null, `${handle}${plan.public_reply}`);
        await finish({ Status: 'Replied', PublicReplyText: plan.public_reply, PublicReplyCommentId: replyId, Error: null });
        replied++;
      } catch (err) {
        await finish({ Status: 'Failed', PublicReplyText: plan.public_reply, Error: `TikTok refused the reply: ${err instanceof Error ? err.message : String(err)}` });
        failed++;
      }
    }
    if (plan.escalate_reason) {
      await supabase.rpc('_telegram_send_message', {
        p_text: `TikTok comment needs attention (${c.FromName || c.FromId}): ${plan.escalate_reason}\nComment: "${c.Message ?? ''}"`
      });
    }
    await sleep(1500);
  }
  return { replied, skipped, failed };
}

async function runSync(supabase: SupabaseClient) {
  const { data: s } = await supabase.from('TikTokSettings').select('*').eq('SettingsKey', 'main').maybeSingle();
  const autoReply = s?.CommentAutoReply !== false;
  const sinceMs = s?.CommentsSinceUtc ? new Date(s.CommentsSinceUtc).getTime() : Date.now();
  try {
    const biz = await getBiz(supabase);
    const synced = await syncComments(supabase, biz, autoReply, sinceMs);
    if (synced.added) await broadcastComments();
    const answered = autoReply ? await answerComments(supabase, biz) : { replied: 0, skipped: 0, failed: 0 };
    if (answered.replied + answered.skipped + answered.failed) await broadcastComments();
    await supabase.rpc('service_tiktok_comments_synced', { p_error: synced.errors.join(' | ') });
    return { ok: true, ...synced, ...answered };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await supabase.rpc('service_tiktok_comments_synced', { p_error: msg });
    return { ok: false, error: msg };
  }
}

// ---------------------------------------------------------------------------
// Staff reply from GMA Conversations
// ---------------------------------------------------------------------------
async function staffReply(supabase: SupabaseClient, body: Record<string, unknown>): Promise<Response> {
  const username = String(body.admin_username ?? '');
  const { data: authorized } = await supabase.rpc('is_conversations_authorized', { p_username: username, p_password: String(body.admin_password ?? '') });
  if (!authorized) return jsonResponse({ error: 'Not authorized.' }, 403);
  const commentId = String(body.comment_id ?? '').trim();
  const message = String(body.message ?? '').trim();
  if (!commentId || !message) return jsonResponse({ error: 'comment_id and message are required.' }, 400);

  const { data: c } = await supabase.from('FacebookPostComments').select('*').eq('CommentId', commentId).eq('PageId', PAGE_ID).maybeSingle();
  if (!c || c.Status === 'PageReply') return jsonResponse({ error: 'TikTok comment not found.' }, 404);
  try {
    const biz = await getBiz(supabase);
    const handle = c.ParentId && typeof c.FromName === 'string' && c.FromName.startsWith('@') ? `${c.FromName} ` : '';
    const replyId = await postReply(biz, String(c.PostId), commentId, c.ParentId ? String(c.ParentId) : null, `${handle}${message}`);
    await supabase.from('FacebookPostComments').upsert({
      CommentId: replyId ?? `tt:staff-${Date.now()}`, PageId: PAGE_ID, PostId: c.PostId, ParentId: commentId,
      FromId: PAGE_ID, Message: message, Status: 'PageReply', RepliedBy: username
    }, { onConflict: 'CommentId' });
    // Alice hadn't answered it yet - she shouldn't now (the comments tab shows "Staff replied").
    if (c.Status === 'Processing') {
      await supabase.from('FacebookPostComments').update({ Status: 'Received' }).eq('CommentId', commentId).eq('Status', 'Processing');
    }
    await broadcastComments();
    return jsonResponse({ ok: true });
  } catch (err) {
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'POST only.' }, 405);
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action ?? 'sync');

  if (action === 'staff_reply') return await staffReply(supabase, body);
  if (action === 'sync') {
    if (body.wait === true) return jsonResponse(await runSync(supabase));
    const work = runSync(supabase).catch((err) => console.error('tiktok-comments sync:', err));
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(work);
    else await work;
    return jsonResponse({ ok: true, started: true }, 202);
  }
  return jsonResponse({ error: `Unknown action: ${action}` }, 400);
});
