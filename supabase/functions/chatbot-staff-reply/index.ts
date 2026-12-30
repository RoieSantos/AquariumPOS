// Sends a staff-authored reply to a customer on the GMA Conversations page (docs/gma-conversations.
// html) - the "own inbox instead of Pancake" feature: still Facebook Messenger underneath (same
// page/webhook as supabase/functions/facebook-messenger-webhook), just our own interface for staff
// to reply directly rather than a third-party CRM.
//
// Split into its own function (rather than folded into facebook-messenger-webhook) because that
// function's POST handler verifies Facebook's X-Hub-Signature-256 on every request - a
// browser-originated staff reply has no such signature and was never meant to carry one. This
// function is a plain CORS-enabled endpoint instead, called directly from the browser like
// delivery-toll-price/delivery-lalamove-* already are (see docs/js/deliveryQuote.js).
//
// For each item to send (one per photo, then the text, if any - see `images` below):
// admin_send_chatbot_message (supabase_chatbot_staff_attachment_upload.sql, latest definition)
// validates the admin session, logs it, and returns its new Id; then the actual Messenger delivery
// via sendWithFallback (tries the normal 'RESPONSE' type first, falling back to a tagged
// 'HUMAN_AGENT' message if the conversation is outside the 24h window), reusing
// FACEBOOK_PAGE_ACCESS_TOKEN/FACEBOOK_GRAPH_API_VERSION - already set as secrets for
// facebook-messenger-webhook; Supabase secrets are project-wide, so nothing new to configure. This
// function then writes the resulting DeliveryStatus ('Sent'/'Failed') directly onto that message row
// by Id - the one place it touches ChatbotMessages outside the RPC, since delivery is only known
// AFTER the RPC has already returned.
//
// Image/video support (a Quick Reply/Product List pick, or now an ad-hoc staff-attached photo OR
// video, can include one or more sent automatically): the caller passes an optional `images` array
// of {url, path, type} (each url already directly fetchable by Facebook; path is only set for an
// ad-hoc attachment - see docs/js/gmaConversations.js's onAttachmentFileChange - and gets recorded
// as ChatbotMessages.AttachmentPath so the existing 60-day cleanup cron can delete that Storage
// object later; a Quick Reply/Product List image has no path, since those live in permanent/
// external storage the cron has no business touching; type is 'image' (default) or 'video', and
// decides the actual Facebook Send API attachment type used below). `image_urls`/`image_url` (plain
// URL, no path/type - always treated as an image) are still accepted for any caller that only ever
// dealt in URLs. The Send API can't combine more than one item (an attachment or text) into a
// single call, so each photo/video becomes its own Messenger message (and its own ChatbotMessages
// row/bubble in the GMA thread), followed by the text as one final message if present - this is
// also literally how Facebook delivers it to the customer regardless, as separate messages one
// after another.
//
// Like support (per direct request replacing the old text "Send" button - Enter now sends typed
// text/images, and a filled thumbs-up button in that same toolbar slot sends a like on its own): the
// caller passes `like: true` (ignoring message/images entirely when set) and this sends Messenger's
// own native thumbs-up sticker via LIKE_STICKER_ID below, logging it as a plain thumbs-up-emoji text
// message (so it renders as a normal bubble in the GMA thread, same as if staff had typed the emoji)
// even though what the customer actually receives is the real animated Messenger sticker.
//
// Reply-to support (GMA Conversations' "Reply" on a bubble, supabase_chatbot_message_reply_to.sql):
// the caller passes `reply_to_message_id` (a ChatbotMessages.Id in this conversation); its Facebook
// mid is sent as the Send API's `reply_to: { mid }` on the FIRST item, so the customer sees it as a
// quoted reply in Messenger, and saved as that row's ReplyToMid. If Facebook refuses the reply_to
// itself, the item is resent as a plain message (never lost over a quote) and `replyNotQuoted` is
// returned so staff knows it went out without the quote.
//
// Deploy: supabase functions deploy chatbot-staff-reply --project-ref hymcmesqgpliyyeghpgq

import { createClient } from 'npm:@supabase/supabase-js@2';
import { getPageAccessToken, hasAnyPageAccessToken } from '../_shared/page-tokens.ts';

const DEFAULT_GRAPH_VERSION = 'v21.0';

// Messenger's own well-known "big thumbs up" sticker id - sent via the Send API as an image-type
// attachment carrying sticker_id instead of a url (a documented Messenger Platform quirk: stickers
// are sent through the same "image" attachment type as a real photo, just with sticker_id in place
// of url). This is the exact sticker the native composer's like button sends.
const LIKE_STICKER_ID = 369239263222822;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

// Facebook's Send API rejects a text message over 2000 characters ("(#100) Length of param
// message[text] must be less than or equal to 2000") - a long Quick Reply/auto reply hit this. Long
// text is split into several messages, breaking at a paragraph, then a line, then a sentence, then a
// word, so nothing is cut mid-word. 1900 leaves margin for emoji, which Facebook may count as 2.
const MAX_TEXT_LENGTH = 1900;

// Staff can choose the break themselves: a line with only [split] on it (in a Quick Reply or typed)
// ends one message and starts the next. Not "---", which already separates entries in the Quick
// Reply bulk import. A part still over the limit is split automatically on top of that.
const SPLIT_MARKER = /^[ \t]*\[split\][ \t]*$/im;

function splitMessage(text: string): string[] {
  return text.split(SPLIT_MARKER).flatMap((part) => splitLongText(part));
}

function splitLongText(text: string, max = MAX_TEXT_LENGTH): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const sentenceEnd = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
    // Only accept a break in the second half, so one chunk is never left tiny.
    const cut = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), sentenceEnd >= 0 ? sentenceEnd + 1 : -1, window.lastIndexOf(' ')]
      .find((i) => i >= max / 2) ?? max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

// Live-updates docs/gma-conversations.html for any OTHER open staff tab (the sender's own tab
// already refreshes locally on a successful send) - same channel/pattern as facebook-messenger-
// webhook's broadcastGmaEvent, duplicated here rather than shared since these are two independent
// Edge Functions. See that file's comment for why Broadcast (not postgres_changes).
async function broadcastGmaEvent(supabase: ReturnType<typeof createClient>, psid: string, event = 'new_message'): Promise<void> {
  // Fast path: Realtime's REST broadcast endpoint - one plain HTTP call, no websocket handshake/
  // subscribe wait (the old path below took up to a few seconds per call). Falls back to the
  // subscribe-and-send path if the endpoint ever rejects it, so live updates never silently stop.
  try {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (url && key) {
      const res = await fetch(`${url}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
        body: JSON.stringify({ messages: [{ topic: 'gma-inbox', event, payload: { psid }, private: false }] })
      });
      if (res.ok) return;
      console.error('REST broadcast failed, falling back to channel send:', res.status, await res.text());
    }
  } catch (err) {
    console.error('REST broadcast error, falling back to channel send:', err instanceof Error ? err.message : err);
  }

  try {
    const channel = supabase.channel('gma-inbox');
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(finish, 3000);
      channel.subscribe((status: string) => {
        if (status === 'SUBSCRIBED' && !settled) {
          clearTimeout(timer);
          channel.send({ type: 'broadcast', event, payload: { psid } }).finally(finish);
        }
      });
    });
    await channel.unsubscribe();
  } catch (err) {
    console.error('Failed to broadcast GMA inbox event:', err instanceof Error ? err.message : err);
  }
}

async function callSendApi(
  psid: string,
  messageBody: Record<string, unknown>,
  pageAccessToken: string,
  graphVersion: string,
  payloadExtra: Record<string, unknown>
): Promise<{ ok: boolean; bodyText: string; bodyJson: { message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } } | null }> {
  const res = await fetch(`https://graph.facebook.com/${graphVersion}/me/messages?access_token=${pageAccessToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient: { id: psid }, message: messageBody, ...payloadExtra })
  });
  const bodyText = await res.text();
  let bodyJson = null;
  try {
    bodyJson = JSON.parse(bodyText);
  } catch {
    // non-JSON body - bodyText alone is still shown to staff below
  }
  return { ok: res.ok, bodyText, bodyJson };
}

// One Send API call for one message body, translating Facebook's raw error JSON into something a
// non-technical staff member can actually act on, instead of a wall of OAuthException JSON in the
// portal.
//
// Tries the normal 'RESPONSE' type first (works whenever the customer messaged within the last 24
// hours, needs no special Meta approval). Per direct report, customers sometimes go quiet for more
// than a day - Facebook then rejects 'RESPONSE' with error code 10, and the only way to still
// deliver the reply is a tagged 'HUMAN_AGENT' message (a Meta Feature requiring Business
// Verification + separate App Review approval - see App Dashboard > Permissions and Features). This
// function attempts that fallback automatically; if the tag itself isn't approved yet (error_subcode
// 2018276), it returns a plain-language explanation rather than that raw rejection.
//
// forceHumanAgent skips straight to the tagged send - only used by GMA Conversations' SuperUser-only
// "Test Human Agent" button, to make the App Dashboard's required Human Agent test call without
// waiting 24h for the normal fallback to kick in. Its error keeps Facebook's raw code/subcode.
async function sendWithFallback(
  psid: string,
  messageBody: Record<string, unknown>,
  pageAccessToken: string,
  graphVersion: string,
  forceHumanAgent = false,
  quoteMid: string | null = null
): Promise<{ ok: true; mid: string | null } | { ok: false; friendlyError: string }> {
  // reply_to goes beside recipient/message in the request, not inside message (Facebook answers that
  // with "(#100) Invalid keys "reply_to" were found in param "message"").
  const replyTo = quoteMid ? { reply_to: { mid: quoteMid } } : {};
  if (forceHumanAgent) {
    const forced = await callSendApi(psid, messageBody, pageAccessToken, graphVersion, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', ...replyTo });
    if (forced.ok) return { ok: true, mid: forced.bodyJson?.message_id ?? null };
    const e = forced.bodyJson?.error;
    return { ok: false, friendlyError: `HUMAN_AGENT send rejected (code ${e?.code ?? '?'}, subcode ${e?.error_subcode ?? '?'}): ${e?.message || forced.bodyText}` };
  }

  const first = await callSendApi(psid, messageBody, pageAccessToken, graphVersion, { messaging_type: 'RESPONSE', ...replyTo });
  if (first.ok) return { ok: true, mid: first.bodyJson?.message_id ?? null };

  const firstCode = first.bodyJson?.error?.code;
  const firstSubcode = first.bodyJson?.error?.error_subcode;
  const isOutsideWindow = firstCode === 10 && (firstSubcode === 2018278 || firstSubcode === 2534022);

  if (!isOutsideWindow) {
    return { ok: false, friendlyError: `Facebook rejected the message: ${first.bodyJson?.error?.message || first.bodyText}` };
  }

  const tagged = await callSendApi(psid, messageBody, pageAccessToken, graphVersion, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', ...replyTo });
  if (tagged.ok) return { ok: true, mid: tagged.bodyJson?.message_id ?? null };

  if (tagged.bodyJson?.error?.error_subcode === 2018276) {
    return {
      ok: false,
      friendlyError:
        "This customer hasn't messaged in over 24 hours, so Facebook is blocking this reply. Sending after that window requires Meta's Human Agent feature, which isn't approved yet (it needs Business Verification first - see App Dashboard > Permissions and Features). For now, reply to them directly through Meta Business Suite or the native Facebook Page inbox instead."
    };
  }

  return { ok: false, friendlyError: `Facebook rejected the message: ${tagged.bodyJson?.error?.message || tagged.bodyText}` };
}

// Staff reaction on a customer's message (GMA Conversations' hover emoji picker). Sends Messenger's
// sender_action 'react' / 'unreact' with the message's Facebook mid. Meta's docs only clearly cover
// this for Instagram, so whether a Facebook Page may do it is being tested - Facebook's raw error is
// returned as-is so staff can see exactly why it was refused. StaffReaction is only saved when
// Facebook accepted it.
const REACTION_EMOJI: Record<string, string> = { love: '❤️', like: '👍', smile: '😆', wow: '😮', sad: '😢', angry: '😠' };
let acceptedReactionForm: number | null = null;

// Supabase's Edge runtime global - lets the other-tabs broadcast finish after the response is sent.
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

async function handleReact(
  supabase: ReturnType<typeof createClient>,
  adminUsername: string,
  adminPassword: string,
  psid: string,
  react: { messageId: number; reaction: string | null },
  pageAccessToken: string,
  graphVersion: string
): Promise<Response> {
  const { data: authorized } = await supabase.rpc('is_conversations_authorized', { p_username: adminUsername, p_password: adminPassword });
  if (!authorized) return jsonResponse({ error: 'Not authorized.' }, 403);
  if (react.reaction && !REACTION_EMOJI[react.reaction]) return jsonResponse({ error: 'Unknown reaction.' }, 400);

  const { data: row } = await supabase
    .from('ChatbotMessages')
    .select('FacebookMessageId, Role')
    .eq('Id', react.messageId)
    .eq('Psid', psid)
    .maybeSingle();
  // Extra photos of one message are saved as "<mid>#2", "#3" - the real Facebook mid is the part before '#'.
  const mid = String(row?.FacebookMessageId ?? '').split('#')[0];
  if (!row || row.Role !== 'user' || !mid || mid.startsWith('comment:')) {
    return jsonResponse({ error: 'This message has no Facebook message id to react to.' }, 400);
  }

  // Facebook answered the name form ("love") with "(#100) The reaction provided is invalid", so the
  // request shape is right but the value format isn't - try the emoji itself (with and without the
  // U+FE0F variation selector) before the name. The log line shows which form was accepted.
  const send = (payload: Record<string, unknown>, action: string) =>
    fetch(`https://graph.facebook.com/${graphVersion}/me/messages?access_token=${pageAccessToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: psid }, sender_action: action, payload })
    });
  let res!: Response;
  let bodyText = '';
  if (react.reaction) {
    const emoji = REACTION_EMOJI[react.reaction];
    const forms = [(e: string) => e, (e: string) => e.replace(/️/g, ''), () => react.reaction as string];
    // Once a form has worked, try it first (kept while this function instance stays warm).
    const order = acceptedReactionForm === null ? [0, 1, 2] : [acceptedReactionForm, ...[0, 1, 2].filter((i) => i !== acceptedReactionForm)];
    const tried = new Set<string>();
    for (const i of order) {
      const value = forms[i](emoji);
      if (tried.has(value)) continue;
      tried.add(value);
      res = await send({ message_id: mid, reaction: value }, 'react');
      bodyText = await res.text();
      console.log('Staff reaction', JSON.stringify({ tried: value, form: i, status: res.status, body: bodyText.slice(0, 300) }));
      if (res.ok) acceptedReactionForm = i;
      if (res.ok || !/reaction provided is invalid/i.test(bodyText)) break;
    }
  } else {
    res = await send({ message_id: mid }, 'unreact');
    bodyText = await res.text();
    console.log('Staff unreact', JSON.stringify({ status: res.status, body: bodyText.slice(0, 300) }));
  }
  if (!res.ok) {
    let fbMessage = bodyText;
    try { fbMessage = JSON.parse(bodyText)?.error?.message || bodyText; } catch { /* raw text */ }
    return jsonResponse({ ok: false, error: `Facebook refused the reaction: ${fbMessage}` }, 502);
  }

  await supabase.from('ChatbotMessages').update({ StaffReaction: react.reaction ? REACTION_EMOJI[react.reaction] : null }).eq('Id', react.messageId);
  // The reacting tab already shows it - other tabs don't need to hold up this response.
  const broadcast = broadcastGmaEvent(supabase, psid);
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime) EdgeRuntime.waitUntil(broadcast);
  else await broadcast;
  return jsonResponse({ ok: true });
}

// GMA Conversations' Comments tab (sql/supabase_gma_comments_calls_inbox.sql): staff answer a Facebook
// post comment - body `comment_reply: { comment_id, message, private }`.
//   public  - a reply under the comment, saved as a 'PageReply' row with RepliedBy (the webhook's echo
//             of it is then a no-op, see facebook-messenger-webhook/comments.ts).
//   private - a Messenger "private reply" tied to the comment. Facebook allows ONE per comment, within
//             7 days, so it's refused here once a DM went out (Alice's or staff's). Once sent, the comment
//             and the message are logged as a normal conversation under the PSID Facebook returns.
async function handleCommentReply(
  supabase: ReturnType<typeof createClient>,
  adminUsername: string,
  adminPassword: string,
  reply: Record<string, unknown>,
  graphVersion: string
): Promise<Response> {
  const { data: authorized } = await supabase.rpc('is_conversations_authorized', { p_username: adminUsername, p_password: adminPassword });
  if (!authorized) return jsonResponse({ error: 'Not authorized.' }, 403);

  const commentId = String(reply.comment_id ?? '').trim();
  const message = String(reply.message ?? '').trim();
  const isPrivate = reply.private === true;
  if (!commentId || !message) return jsonResponse({ error: 'comment_id and message are required.' }, 400);

  const { data: comment } = await supabase
    .from('FacebookPostComments')
    .select('PageId, PostId, FromName, Message, PhotoUrl, PostMessage, DmStatus, Status')
    .eq('CommentId', commentId)
    .maybeSingle();
  if (!comment || comment.Status === 'PageReply') return jsonResponse({ error: 'Comment not found.' }, 404);
  const pageId = String(comment.PageId);
  const pageAccessToken = getPageAccessToken(pageId);
  if (!pageAccessToken) return jsonResponse({ error: `No Facebook token configured for Page ${pageId}.` }, 500);
  if (isPrivate && comment.DmStatus === 'Sent') {
    return jsonResponse({ error: 'A private message was already sent for this comment - Facebook allows only one. Continue in their Messenger conversation once they reply.' }, 409);
  }

  const res = await fetch(
    `https://graph.facebook.com/${graphVersion}/${isPrivate ? `${pageId}/messages` : `${commentId}/comments`}?access_token=${pageAccessToken}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isPrivate ? { recipient: { comment_id: commentId }, message: { text: message } } : { message })
    }
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    return jsonResponse({ ok: false, error: `Facebook refused the ${isPrivate ? 'private message' : 'reply'}: ${data?.error?.message || res.status}` }, 502);
  }

  let psid: string | null = null;
  if (!isPrivate) {
    const replyId = String(data?.id ?? '');
    if (replyId) {
      await supabase.from('FacebookPostComments').upsert(
        { CommentId: replyId, PageId: pageId, PostId: comment.PostId, ParentId: commentId, FromId: pageId, Message: message, Status: 'PageReply', RepliedBy: adminUsername },
        { onConflict: 'CommentId' }
      );
    }
  } else {
    psid = data?.recipient_id ? String(data.recipient_id) : null;
    await supabase.from('FacebookPostComments')
      .update({ DmText: message, DmStatus: 'Sent', RepliedBy: adminUsername, ...(psid ? { Psid: psid } : {}) })
      .eq('CommentId', commentId);
    if (psid) {
      await supabase.from('ChatbotConversations').upsert({ Psid: psid, PageId: pageId }, { onConflict: 'Psid', ignoreDuplicates: true });
      if (comment.FromName) {
        await supabase.from('ChatbotConversations').update({ CustomerName: comment.FromName }).eq('Psid', psid).is('CustomerName', null);
      }
      const postSnippet = comment.PostMessage ? ` (post: "${String(comment.PostMessage).slice(0, 120)}")` : '';
      await supabase.from('ChatbotMessages').insert({
        Psid: psid,
        Role: 'user',
        Content: `[Commented on our Facebook post${postSnippet}] ${comment.Message || ''}${comment.PhotoUrl ? ' [Photo]' : ''}`.trim(),
        FacebookMessageId: `comment:${commentId}`
      });
      await supabase.from('ChatbotMessages').insert({
        Psid: psid,
        Role: 'staff',
        Content: message,
        SentByUsername: adminUsername,
        DeliveryStatus: 'Sent',
        ...(data?.message_id ? { FacebookMessageId: String(data.message_id) } : {})
      });
      await supabase.from('ChatbotConversations').update({ LastMessageAtUtc: new Date().toISOString() }).eq('Psid', psid);
    }
  }

  const broadcasts = Promise.all([
    broadcastGmaEvent(supabase, '', 'comments_changed'),
    ...(psid ? [broadcastGmaEvent(supabase, psid)] : [])
  ]);
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime) EdgeRuntime.waitUntil(broadcasts);
  else await broadcasts;
  return jsonResponse({ ok: true, psid });
}

// Comments tab: the post a comment was made on (caption, main photo, link), fetched from Facebook when
// it isn't saved yet - comments from before comments.ts saved posts, or a lookup that failed then.
// Saved on every comment of that post (sql/supabase_gma_comments_post_picture.sql). Facebook's own
// error is returned as-is, so a missing Page permission (pages_read_engagement) is visible to staff.
async function handlePostInfo(
  supabase: ReturnType<typeof createClient>,
  adminUsername: string,
  adminPassword: string,
  commentId: string,
  graphVersion: string
): Promise<Response> {
  const { data: authorized } = await supabase.rpc('is_conversations_authorized', { p_username: adminUsername, p_password: adminPassword });
  if (!authorized) return jsonResponse({ error: 'Not authorized.' }, 403);

  const { data: comment } = await supabase.from('FacebookPostComments').select('PageId, PostId').eq('CommentId', commentId).maybeSingle();
  if (!comment) return jsonResponse({ error: 'Comment not found.' }, 404);
  const pageId = String(comment.PageId);
  const pageAccessToken = getPageAccessToken(pageId);
  if (!pageAccessToken) return jsonResponse({ error: `No Facebook token configured for Page ${pageId}.` }, 500);

  // The webhook's post_id is "<pageId>_<postId>"; without it, ask the comment which post it's on.
  let postId = comment.PostId ? String(comment.PostId) : '';
  const get = async (path: string, fields: string) => {
    const res = await fetch(`https://graph.facebook.com/${graphVersion}/${path}?fields=${fields}&access_token=${pageAccessToken}`);
    const data = await res.json().catch(() => null);
    return { ok: res.ok, data, error: data?.error?.message || `HTTP ${res.status}` };
  };
  if (!postId) {
    const c = await get(commentId, 'parent_id,object{id}');
    postId = c.ok ? String(c.data?.object?.id ?? '') : '';
    if (!postId) return jsonResponse({ ok: false, error: `Facebook: ${c.ok ? 'no post id on this comment' : c.error}` }, 502);
  }

  const post = await get(postId, 'message,permalink_url,full_picture');
  if (!post.ok) return jsonResponse({ ok: false, error: `Facebook: ${post.error}` }, 502);
  const info = {
    post_message: typeof post.data?.message === 'string' && post.data.message.trim() ? post.data.message.trim() : null,
    post_permalink: typeof post.data?.permalink_url === 'string' ? post.data.permalink_url : null,
    post_picture: typeof post.data?.full_picture === 'string' ? post.data.full_picture : null
  };
  const match = comment.PostId ? { col: 'PostId', val: postId } : { col: 'CommentId', val: commentId };
  await supabase.from('FacebookPostComments')
    .update({ PostMessage: info.post_message, PostPermalink: info.post_permalink, PostPicture: info.post_picture, ...(comment.PostId ? {} : { PostId: postId }) })
    .eq(match.col, match.val);
  return jsonResponse({ ok: true, ...info });
}

// GMA Conversations' "Blast" (sql/supabase_gma_blast.sql): one announcement to every Messenger
// customer who messaged in the last 24 hours - body `blast: { preview: true }` returns the list,
// `blast: { message, psids }` sends to those psids that are STILL in the window (re-checked here).
//   * Plain 'RESPONSE' sends only - no HUMAN_AGENT fallback: Meta allows that tag only for answering a
//     customer's own question, never for announcements.
//   * Saved as 'staff' rows with IsBlast = true, so the auto-pause trigger skips them: Alice stays on
//     and answers anyone who replies. Conversation timestamps are left alone, so the inbox order
//     doesn't jump.
//   * A few sends at a time (BLAST_CONCURRENCY) to stay well inside the Edge Function time limit.
const BLAST_CONCURRENCY = 4;
const BLAST_MAX_RECIPIENTS = 1000;

async function handleBlast(
  supabase: ReturnType<typeof createClient>,
  adminUsername: string,
  adminPassword: string,
  blast: Record<string, unknown>,
  graphVersion: string
): Promise<Response> {
  const { data: recipients, error } = await supabase.rpc('admin_chatbot_blast_recipients', {
    p_admin_username: adminUsername,
    p_admin_password: adminPassword
  });
  if (error) return jsonResponse({ error: error.message }, 403);
  const list = (recipients ?? []) as { psid: string; page_id: string; customer_name: string | null; last_customer_message_at_utc: string }[];

  if (blast.preview === true) return jsonResponse({ ok: true, recipients: list });

  const message = String(blast.message ?? '').trim();
  if (!message) return jsonResponse({ error: 'Message is required.' }, 400);
  const wanted = new Set(Array.isArray(blast.psids) ? (blast.psids as unknown[]).map(String) : []);
  const targets = list.filter((r) => wanted.has(r.psid));
  const skipped = wanted.size - targets.length; // left the 24h window since the preview
  if (targets.length === 0) return jsonResponse({ error: 'None of the selected customers are still within the 24-hour window.' }, 400);
  if (targets.length > BLAST_MAX_RECIPIENTS) return jsonResponse({ error: `Too many recipients (max ${BLAST_MAX_RECIPIENTS}).` }, 400);

  const parts = splitMessage(message);
  const failed: { psid: string; name: string | null; error: string }[] = [];
  let sent = 0;

  const sendOne = async (r: (typeof targets)[number]) => {
    const pageAccessToken = getPageAccessToken(r.page_id);
    if (!pageAccessToken) {
      failed.push({ psid: r.psid, name: r.customer_name, error: `No Facebook token for Page ${r.page_id}.` });
      return;
    }
    for (const part of parts) {
      const { data: row, error: insertError } = await supabase
        .from('ChatbotMessages')
        .insert({ Psid: r.psid, Role: 'staff', Content: part, SentByUsername: adminUsername, IsBlast: true })
        .select('Id')
        .single();
      if (insertError) {
        failed.push({ psid: r.psid, name: r.customer_name, error: insertError.message });
        return;
      }
      let result: Awaited<ReturnType<typeof callSendApi>>;
      try {
        result = await callSendApi(r.psid, { text: part }, pageAccessToken, graphVersion, { messaging_type: 'RESPONSE' });
      } catch (err) {
        result = { ok: false, bodyText: err instanceof Error ? err.message : 'Could not reach Facebook.', bodyJson: null };
      }
      await supabase.from('ChatbotMessages').update({
        DeliveryStatus: result.ok ? 'Sent' : 'Failed',
        ...(result.ok && result.bodyJson?.message_id ? { FacebookMessageId: result.bodyJson.message_id } : {})
      }).eq('Id', row.Id);
      if (!result.ok) {
        failed.push({ psid: r.psid, name: r.customer_name, error: result.bodyJson?.error?.message || result.bodyText });
        return; // don't send the rest of a split message to someone who missed the first part
      }
    }
    sent++;
  };

  const queue = [...targets];
  await Promise.all(Array.from({ length: Math.min(BLAST_CONCURRENCY, queue.length) }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) await sendOne(r);
  }));

  // One REST call tells every open GMA tab which conversations got a new message.
  try {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key!, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ messages: targets.map((r) => ({ topic: 'gma-inbox', event: 'new_message', payload: { psid: r.psid }, private: false })) })
    });
  } catch (err) {
    console.error('Blast broadcast failed:', err instanceof Error ? err.message : err);
  }

  console.log('Blast', JSON.stringify({ by: adminUsername, targets: targets.length, sent, failed: failed.length, skipped }));
  return jsonResponse({ ok: true, sent, failed, skipped });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Use POST.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const graphVersion = Deno.env.get('FACEBOOK_GRAPH_API_VERSION') || DEFAULT_GRAPH_VERSION;

  if (!supabaseUrl || !serviceRoleKey || !hasAnyPageAccessToken()) {
    return jsonResponse({ error: 'chatbot-staff-reply is missing one or more required secrets.' }, 500);
  }

  let body: Record<string, any>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Body must be JSON.' }, 400);
  }
  if (body?.post_info && typeof body.post_info === 'object') {
    return await handlePostInfo(
      createClient(supabaseUrl, serviceRoleKey),
      String(body.admin_username ?? ''),
      String(body.admin_password ?? ''),
      String(body.post_info.comment_id ?? ''),
      graphVersion
    );
  }
  if (body?.blast && typeof body.blast === 'object') {
    return await handleBlast(
      createClient(supabaseUrl, serviceRoleKey),
      String(body.admin_username ?? ''),
      String(body.admin_password ?? ''),
      body.blast,
      graphVersion
    );
  }
  if (body?.comment_reply && typeof body.comment_reply === 'object') {
    return await handleCommentReply(
      createClient(supabaseUrl, serviceRoleKey),
      String(body.admin_username ?? ''),
      String(body.admin_password ?? ''),
      body.comment_reply,
      graphVersion
    );
  }

  let adminUsername: string;
  let adminPassword: string;
  let psid: string;
  let message: string;
  let images: { url: string; path: string | null; kind: 'image' | 'video' }[];
  let isLike: boolean;
  let forceHumanAgent: boolean;
  let react: { messageId: number; reaction: string | null } | null = null;
  let replyToMessageId: number | null = null;
  try {
    adminUsername = String(body.admin_username ?? '');
    adminPassword = String(body.admin_password ?? '');
    psid = String(body.psid ?? '');
    message = String(body.message ?? '').trim();
    isLike = body.like === true;
    forceHumanAgent = body.force_human_agent === true;
    if (body.reply_to_message_id != null && Number.isFinite(Number(body.reply_to_message_id))) {
      replyToMessageId = Number(body.reply_to_message_id);
    }
    // { react: { message_id, reaction } } - react to a customer's message (reaction null = remove).
    if (body.react && typeof body.react === 'object') {
      const id = Number(body.react.message_id);
      if (!Number.isFinite(id)) throw new Error('bad react');
      react = { messageId: id, reaction: typeof body.react.reaction === 'string' && body.react.reaction ? body.react.reaction : null };
    }
    // images (array of {url, path, type}) is the current shape - path is the Storage object path
    // for a one-off ad-hoc attachment (see supabase_chatbot_staff_attachment_upload.sql), so it can
    // be recorded as ChatbotMessages.AttachmentPath and picked up by the existing 60-day cleanup
    // cron; null/omitted for a Quick Reply or Product List image, which live in permanent/external
    // storage that cron has no business touching. type is 'image' (default) or 'video' - per direct
    // follow-up request to also allow attaching a video, not just a photo - and decides which
    // Facebook Send API attachment type this gets sent as (see LIKE_STICKER_ID's sibling comment
    // below). image_urls (plain string array) and image_url (single string) are still accepted for
    // any caller that only ever dealt in plain image URLs.
    if (Array.isArray(body.images)) {
      images = (body.images as unknown[])
        .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object')
        .map((it) => ({
          url: String(it.url ?? '').trim(),
          path: typeof it.path === 'string' && it.path.trim() ? it.path.trim() : null,
          kind: it.type === 'video' ? 'video' as const : 'image' as const
        }))
        .filter((it) => it.url.length > 0);
    } else {
      const rawUrls: unknown = Array.isArray(body.image_urls)
        ? body.image_urls
        : (typeof body.image_url === 'string' && body.image_url.trim() ? [body.image_url] : []);
      images = (rawUrls as unknown[])
        .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
        .map((u) => ({ url: u.trim(), path: null, kind: 'image' as const }));
    }
    if (!adminUsername || !adminPassword || !psid || (!message && images.length === 0 && !isLike && !react)) {
      throw new Error('missing field');
    }
  } catch {
    return jsonResponse({ error: 'Body must be JSON: { admin_username, admin_password, psid, message } (message, images, or like required).' }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // Send with the token of the Page this conversation belongs to (multi-Page support, see
  // _shared/page-tokens.ts) - unmapped/unknown Pages fall back to FACEBOOK_PAGE_ACCESS_TOKEN.
  const { data: conv } = await supabase.from('ChatbotConversations').select('PageId').eq('Psid', psid).maybeSingle();
  const pageAccessToken = getPageAccessToken((conv?.PageId as string | null) ?? null);
  if (!pageAccessToken) {
    return jsonResponse({ error: `No Facebook token configured for this conversation's Page (${conv?.PageId ?? 'unknown'}).` }, 500);
  }

  if (react) return await handleReact(supabase, adminUsername, adminPassword, psid, react, pageAccessToken, graphVersion);

  // One item per photo/video (logged + sent as its own message/bubble), then the text last, if
  // present - see the file header comment for why this can't be combined into a single Send API
  // call/DB row. A like send is always exactly one item on its own (message/images are ignored when
  // isLike).
  const items: { message: string; attachmentUrl: string | null; attachmentPath: string | null; attachmentKind: 'image' | 'video'; isLike: boolean }[] = isLike
    ? [{ message: '👍', attachmentUrl: null, attachmentPath: null, attachmentKind: 'image', isLike: true }]
    : [
        ...images.map((img) => ({ message: '', attachmentUrl: img.url, attachmentPath: img.path, attachmentKind: img.kind, isLike: false })),
        ...(message ? splitMessage(message).map((part) => ({ message: part, attachmentUrl: null, attachmentPath: null, attachmentKind: 'image' as const, isLike: false })) : [])
      ];

  // Quoted reply: the Facebook mid of the message staff is replying to (extra photos of one message
  // are saved as "<mid>#2", "#3" - the real mid is the part before '#'). A message with no mid (old
  // row, comment, failed send) just goes out as a normal message.
  let replyToMid: string | null = null;
  if (replyToMessageId !== null && !isLike) {
    const { data: target } = await supabase
      .from('ChatbotMessages')
      .select('FacebookMessageId')
      .eq('Id', replyToMessageId)
      .eq('Psid', psid)
      .maybeSingle();
    const mid = String(target?.FacebookMessageId ?? '').split('#')[0];
    if (mid && !mid.startsWith('comment:')) replyToMid = mid;
  }
  let replyNotQuoted = false;
  let replyNotQuotedReason: string | null = null;

  let friendlyError: string | null = null;

  for (const [index, item] of items.entries()) {
    const { data: messageId, error: dbError } = await supabase.rpc('admin_send_chatbot_message', {
      p_admin_username: adminUsername,
      p_admin_password: adminPassword,
      p_psid: psid,
      p_message: item.message,
      p_attachment_url: item.attachmentUrl,
      p_attachment_type: item.attachmentUrl ? item.attachmentKind : null,
      p_attachment_path: item.attachmentPath
    });

    if (dbError) {
      // Covers both "not authorized" and "no conversation found" - the RPC's own exception message
      // is safe to relay as-is, same as every other admin_* RPC's error handling in the portal JS.
      // Bails out immediately (rather than continuing with remaining items) since this almost always
      // means every item would fail the same way (bad credentials/psid).
      await broadcastGmaEvent(supabase, psid);
      return jsonResponse({ error: dbError.message }, 400);
    }

    try {
      const messageBody: Record<string, unknown> = item.isLike
        ? { attachment: { type: 'image', payload: { sticker_id: LIKE_STICKER_ID } } }
        : item.attachmentUrl
          ? { attachment: { type: item.attachmentKind, payload: { url: item.attachmentUrl, is_reusable: true } } }
          : { text: item.message };
      const useForce = !item.isLike && !item.attachmentUrl && forceHumanAgent;
      const quoteMid = index === 0 ? replyToMid : null;

      let sendResult = await sendWithFallback(psid, messageBody, pageAccessToken, graphVersion, useForce, quoteMid);
      let quoted = !!quoteMid && sendResult.ok;
      if (quoteMid && !sendResult.ok) {
        // Facebook may refuse the reply_to itself (message too old/deleted, or not supported for
        // this Page) - the message matters more than the quote, so it's resent plain.
        console.log('reply_to send refused, retrying without quote:', sendResult.friendlyError);
        const quoteError = sendResult.friendlyError;
        sendResult = await sendWithFallback(psid, messageBody, pageAccessToken, graphVersion, useForce);
        if (sendResult.ok) {
          replyNotQuoted = true;
          replyNotQuotedReason = quoteError;
        }
        quoted = false;
      }

      // DeliveryStatus can't be known by admin_send_chatbot_message itself (it runs before this Send
      // API attempt), so it's set here directly - this is the one place chatbot-staff-reply touches
      // ChatbotMessages outside the RPC, and only for this operational field.
      // FacebookMessageId too, so a customer's reaction to this message can be matched
      // (facebook-messenger-webhook's handleReaction).
      if (messageId) {
        await supabase.from('ChatbotMessages').update({
          DeliveryStatus: sendResult.ok ? 'Sent' : 'Failed',
          ...(sendResult.ok && sendResult.mid ? { FacebookMessageId: sendResult.mid } : {}),
          ...(quoted ? { ReplyToMid: quoteMid } : {})
        }).eq('Id', messageId);
      }

      if (!sendResult.ok && !friendlyError) {
        friendlyError = sendResult.friendlyError;
      }
    } catch (err) {
      if (!friendlyError) {
        friendlyError = err instanceof Error ? err.message : 'Could not reach Facebook.';
      }
    }
  }

  // Broadcast ONCE after every item is fully logged/sent, not per item - per direct report, a
  // multi-item send (several Quick Reply photos, or several picked products) was taking many
  // seconds because broadcastGmaEvent opens its own Realtime channel and waits (up to a 3s timeout)
  // for it to subscribe before sending, and this loop used to call it up to twice per item. The
  // sender's own tab already refreshes locally on a successful response (see sendMessageToCustomer
  // in docs/js/gmaConversations.js) - this broadcast only matters for OTHER open staff tabs, which
  // don't need per-item granularity, just to know something changed once it's all done.
  await broadcastGmaEvent(supabase, psid);

  if (friendlyError) {
    // Everything attempted is already logged in ChatbotMessages at this point (staff really did say
    // it) - this failure only means Facebook itself rejected DELIVERY for at least one item, which
    // the customer needs to be reached about some other way (native Messenger/Business Suite) until
    // it's resolved.
    return jsonResponse({ ok: false, loggedOnly: true, error: friendlyError }, 502);
  }

  return jsonResponse({ ok: true, ...(replyNotQuoted ? { replyNotQuoted: true, replyNotQuotedReason } : {}) });
});
