// Facebook Page posting for the portal. Actions:
//
//   { action: 'caption', image_base64, media_type, notes?, context? }
//       Claude looks at the photo (plus any staff notes - price, promo, stock) and writes a
//       Facebook caption, following the standing FacebookPostSettings.CaptionDirections set in
//       AI Bot Setup. Nothing is sent to Facebook. (Quick Post / Facebook Post Test.)
//
//   { action: 'post', image_base64, media_type, caption, scheduled_at_unix? }
//       Uploads the photo to the GMA Page via POST /{page-id}/photos. With scheduled_at_unix it is
//       a SCHEDULED post (published=false + scheduled_publish_time) - it shows in Meta Business
//       Suite > Planner, where it can be reviewed or deleted before it goes out. Without it the
//       post is published immediately. (Quick Post / Facebook Post Test.)
//
//   Delivery route "Mark Done" (delivery.html) - two steps, so a delivery is recorded as Done even
//   when Facebook is down or the posting token breaks (supabase_delivery_stop_done_post.sql):
//   { action: 'mark_done', stop_id, image_base64, media_type }
//       Saves the watermarked photo to the online-order-status-photos bucket and marks the stop
//       Done / its order Delivered. No Facebook call. Already-done stops are left as they are.
//   { action: 'post_stop', stop_id }
//       Posts a Done stop to BOTH Pages - GMA and RS Pet Stop (Amaya) - ONCE each: claims each Page
//       first (service_claim_delivery_stop_post_page, supabase_delivery_stop_post_amaya.sql), so a
//       double tap, a second phone or a retry can never post the same stop to a Page twice - a retry
//       only posts the Page that failed. Uses the STORED photo and writes each Page's Delivery Done
//       caption itself (naming that Page's branch), so it can be retried any time from the stop card
//       ("Post to Facebook") even after the app was closed.
//
//   Dispatcher "Release / Ship" on a GMA- or Amaya-branch online order (online-orders.html,
//   supabase_online_order_ship_post.sql + supabase_online_order_ship_post_amaya.sql):
//   { action: 'post_ship', order_id, image_base64, media_type }
//       Posts the watermarked ship photo with the Dispatch caption (the item only), ONCE per order:
//       claims the order first (service_claim_order_ship_post), which also checks it is Shipped and
//       picks the Page by its branch - GMA -> GMA Page, Amaya -> RS Pet Stop Page. The order is
//       already Shipped before this is called. An advance order is order_id 'ADV-<TransactionNo>'
//       (supabase_advance_order_ship_post.sql): its branch is AdvanceOrders."Warehouse", and a
//       Production Manager (who marks advance orders Shipped) may post it too.
//
//   Automatic Reels (sql/supabase_reel_queue.sql, .github/workflows/publish-reel.yml, reel-queue.html):
//   { action: 'queue_reel', folder, content_hash?, commit?, page, caption, script?, publish: 'now' | scheduled_at_unix, has_cover? }
//       Adds a ReelQueue row (the same folder + content_hash returns the existing row, so a re-run
//       never queues twice) and returns signed upload URLs into video-ad-media for reel.mp4 / cover.jpg.
//   { action: 'post_reel', queue_id }   or   { action: 'post_reel', video_path, cover_path?, caption, page, publish | scheduled_at_unix }
//       Publishes the MP4 (already in video-ad-media) to the Page(s) with the Page Reels API: start ->
//       rupload with file_url = a signed URL (falls back to sending the bytes if Facebook can't fetch
//       it) -> cover as the preferred thumbnail (POST /{video-id}/thumbnails; a failure there doesn't
//       stop the post) -> finish with video_state PUBLISHED or SCHEDULED. Each Page is claimed ONCE
//       (service_reel_claim_page) before Facebook is called; the video id is saved right after start
//       so a retry first checks whether that video already went out.
//   { action: 'reel_status', queue_id }
//       Asks Facebook for each Page's video status (processing can still fail after finish) and
//       updates the queue.
//   page: 'GMA' | 'RSPETSTOP' | 'both'. Super Users, or the GitHub Action with the
//   x-reel-service-token header = the REEL_PUBLISH_TOKEN secret (Reel actions only).
//
// Facebook is only ever called by 'post', 'post_stop', 'post_ship', 'post_reel' and 'reel_status',
// once per request, with no automatic retry - and nothing calls this function on a timer; every call
// is a staff tap, or the Reel GitHub Action reacting to a push.
//
// Uses its own secrets, NOT the Messenger bot's FACEBOOK_PAGE_ACCESS_TOKEN, so a posting token
// problem can never break Alice:
//   FACEBOOK_GMA_POST_TOKEN - never-expiring Page token with pages_manage_posts + pages_read_engagement
//   FACEBOOK_GMA_PAGE_ID    - the RSPetStop GMA Page id
//   FACEBOOK_RSPETSTOP_POST_TOKEN / FACEBOOK_RSPETSTOP_PAGE_ID - the same pair for the RS Pet Stop
//                             Page (Amaya ship posts + every delivery Done post; the rest go to GMA)
//
// Staff-gated: the caller passes admin_username/admin_password, re-verified via
// is_staff_authorized() on every call, and must be a Super User or on the Delivery Team
// (the Delivery Team uses Mark Done) - or, for post_ship only, a Dispatcher.
//
// Deploy: supabase functions deploy facebook-page-post --project-ref hymcmesqgpliyyeghpgq

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk@0.124.0';
import { trackAiUsage } from '../_shared/ai-usage.ts';

const DEFAULT_MODEL = 'claude-sonnet-5';
// Small, cheap model for pulling just the city out of a delivery address (deliveryCity).
const CITY_MODEL = 'claude-haiku-4-5-20251001';
const DEFAULT_GRAPH_VERSION = 'v21.0';
const ALLOWED_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const PHOTO_BUCKET = 'online-order-status-photos';
// Facebook only accepts a scheduled_publish_time between 10 minutes and 30 days from now.
const MIN_SCHEDULE_SECONDS = 10 * 60;
const MAX_SCHEDULE_SECONDS = 30 * 24 * 60 * 60;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

const CAPTION_SYSTEM_PROMPT = `You write Facebook Page posts for RS Pet Stop GMA, an aquarium and pet supply store in the Philippines (custom aquariums, stands, fish, and aquarium/pet supplies).

Write ONE ready-to-post caption for the photo you are given. It must be about BOTH what is in the photo AND this business - a post this store would make about something it sells, builds or offers.

Keep it HIGH LEVEL - do not over-describe the photo:
- Name what it is in a few words only (e.g. "Custom aquarium set with stand and sump"). Do NOT describe backgrounds, decorations, colors, tiles, covers, filter media, parts or what is lying around.
- 2-3 short lines in total, then a call to action to message the Page to order or ask.
- If the photo is unclear or unrelated to the store, keep it general rather than guessing what it is.

Style:
- Friendly, upbeat, natural - English with light, casual Taglish is fine. Sound like a local shop, not an ad agency.
- Use the staff notes for facts (prices, promos, stock, sizes). NEVER invent a price, discount, size or stock count that is not in the notes.
- A few relevant emojis (not one per line) and 2-4 hashtags on the last line, including #RSPetStop.
- Keep it under about 300 characters.

Example of the right level of detail:
Bagong gawa! 🐟 Custom aquarium set with stand and built-in sump filter - ready for its new home.
Message us to order yours! 📩
#RSPetStop #CustomAquarium #AquariumPH

Reply with the caption text only - no preamble, no quotes, no options.`;

// Caption angle by who took the photo (StaffUsers flags/roles), checked in this order. Production
// staff photograph freshly built tanks, store staff photograph what's on display at their branch,
// delivery staff photograph orders going out - each reads best framed that way.
// `openings`, when set, is enforced after generation - the caption must start with one of them.
type PostAngle = { label: string; instruction: string; openings?: string[] };
type Staff = Record<string, unknown> | null;

const DELIVERY_ANGLE: PostAngle = { label: 'Delivery', openings: ['Delivery Done! ✅', 'Setup Done! ✅'], instruction: 'Taken by our delivery team at the customer\'s place: open with "Delivery Done! ✅" (or "Setup Done! ✅" if the photo shows the tank installed/set up in a home or office), then thank the customer and invite others to order. If the staff notes give a "Delivered to" city, mention it naturally (e.g. "delivered to our customer in Marikina") - the city only. Never give customer names, streets, barangays, subdivisions or house numbers, and never name a place that is not in the notes. Mention that we deliver and set up.' };

const DISPATCH_ANGLE: PostAngle = { label: 'Dispatch', instruction: 'Taken by our dispatcher as an order is sent out: frame it as an order on its way / ready for delivery. Do NOT mention any customer, name, address, city or destination - only the item. Mention that we deliver.' };

// `context: 'delivery_done'` (Mark Done on a delivery stop, delivery.html) always uses the
// Delivery angle, and `context: 'ship'` (post_ship) the Dispatch angle, whoever is logged in.
function posterAngle(staff: Staff, context: string): PostAngle {
  const roles = (staff?.StaffRoles as string[] | null) ?? [];
  if (context === 'ship') return DISPATCH_ANGLE;
  if (context === 'delivery_done' || staff?.DeliveryTeam) return DELIVERY_ANGLE;
  if (roles.includes('Dispatcher')) return DISPATCH_ANGLE;
  if (staff?.ProductionMember || roles.some((r) => ['TankMaker', 'StandMaker', 'ProductionManager'].includes(r))) {
    return { label: 'Production', instruction: 'Taken by our production team: frame it as freshly built in our own workshop, made to order in any size.' };
  }
  if (staff?.StoreManager || staff?.SalesUser) {
    return { label: 'Store', instruction: 'Taken by our store staff: frame it as available now at the branch below - invite people to visit or message to reserve.' };
  }
  return { label: 'General', instruction: 'General store post: frame it as something we offer.' };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// Per "if the order is custom tank say aquarium with the dimension, if custom stand then say the
// dimension with layers, standard aquarium say the Description (not the long one)": the order's own
// item lines, so ship / delivery captions say what was actually ordered. Only the line's item name
// (Pancake / POS / order-now line name - custom builds already carry size, glass and layers in it)
// plus, for a custom stand whose name has no top size, the "stand top" size from its spec note.
// Per "can we include the Sku or the sealant and paint color": the sealant / paint colour, read from
// the name, the SKU (standard items, e.g. "AQ-029-BlackSealant") or the spec note ("Sealant: Black",
// "BLACK PAINT") - passed as plain words, never the raw SKU code.
// Never prices or anything else from the order. '' when there are no lines or the lookup fails.
type OrderRef = { orderId?: string | null; advanceNo?: string | null; automatedNo?: string | null };
// "36x18x18in", "36 x 18 in", "16L x 10W x 11H inches".
const SIZE_PATTERN = /\d+(\.\d+)?\s*(in|"|cm|[LWH])?\s*[x×]\s*\d+(\.\d+)?/i;

// Per AO-00079 ("CUSTOM-AQUARIUM (CI-005 - ...)" with the size only in the note "16L x 10W x 11H
// inches 3mm CLEAR SEALANT , RIMLESS additional note : pakilinis po..."): the build spec from a line's
// note, for lines whose name has no size. Cut at the customer's own instructions (additional note /
// remarks / special instructions) so those never reach the caption; Drawing links and URLs dropped.
function noteSpec(note: string): string {
  const spec = note
    .split(/\b(?:additional\s+notes?|special\s+(?:notes?|instructions?)|customer\s+notes?|remarks?)\b/i)[0]
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !/^drawing:/i.test(s) && !/https?:\/\//i.test(s) && !/^custom (aquarium|stand)/i.test(s))
    .join(' / ')
    .replace(/\s+,/g, ',')
    .trim();
  return spec.length > 220 ? `${spec.slice(0, 220)}...` : spec;
}
const SEALANT_COLORS = 'clear|black|white';
const PAINT_COLORS = 'black|white|gr[ae]y|silver|gold|brown|blue|red|green';

// "Black sealant" / "BlackSealant" / "Sealant: Black" / "Sealant color - Black" -> "black".
function specColor(text: string, word: string, colors: string): string | null {
  const m = text.match(new RegExp(`(${colors})[\\s_-]*${word}`, 'i'))
    || text.match(new RegExp(`${word}\\s*(?:colou?r)?\\s*[:=-]?\\s*(${colors})\\b`, 'i'));
  return m ? m[1].toLowerCase() : null;
}

async function orderItemsText(supabase: SupabaseClient, ref: OrderRef): Promise<string> {
  let lines: Array<{ name: string; sku: string; note: string; qty: number }> = [];
  const toLine = (name: unknown, sku: unknown, note: unknown, qty: unknown) =>
    ({ name: String(name ?? '').trim(), sku: String(sku ?? ''), note: String(note ?? ''), qty: Number(qty) || 1 });
  try {
    if (ref.orderId) {
      const { data } = await supabase.from('OnlineOrderLines').select('"Description", "ItemCode", "Note", "Quantity"').eq('OrderID', ref.orderId);
      lines = (data ?? []).map((r) => toLine(r.Description, r.ItemCode, r.Note, r.Quantity));
    } else if (ref.advanceNo) {
      const { data } = await supabase.from('AdvanceOrderLines').select('"Description", "No", "Quantity"').eq('TransactionNo', ref.advanceNo);
      lines = (data ?? []).map((r) => toLine(r.Description, r.No, '', r.Quantity));
    } else if (ref.automatedNo) {
      // select('*'): "Notes" only exists once supabase_gma_conversation_order_line_notes.sql has been run.
      const { data } = await supabase.from('AutomatedOrderLines').select('*').eq('OrderNo', ref.automatedNo);
      lines = (data ?? []).map((r) => toLine(r.ItemName, r.ItemCode, r.Notes, r.Quantity));
    }
  } catch (err) {
    console.error(`Order items lookup failed: ${errorText(err)}`);
    return '';
  }

  return lines
    .filter((l) => l.name && l.qty > 0)
    .slice(0, 8)
    .map((l) => {
      // The POS keeps a custom tank's glass / sealant / low-iron / rimless on an "Aquarium Build" line.
      const isCustom = /custom|aquarium build/i.test(l.name);
      const isStand = /stand(?!ard)/i.test(l.name);
      const isTank = /aquarium|tank/i.test(l.name);
      let kind = 'Item';
      let name = l.name.slice(0, 140);
      // Repair Calculator lines ("Repair - Panel Replacement (...)", "Repair - Resealing/Leak Repair
      // (...)") and the POS's "CUSTOM REPAIR - GLASS" - checked first, so a repair is never a new build.
      if (/repair|reseal|panel replacement/i.test(l.name)) {
        kind = 'Repair';
      } else if (isCustom && isStand) {
        kind = 'Custom stand';
        // Aquarium + stand orders name the stand without its top size - it's in the note.
        const top = l.note.match(/(?:stand top =|Top size \(L x W\):)\s*([\d.]+\s*x\s*[\d.]+\s*in)/i)?.[1];
        if (top && !SIZE_PATTERN.test(name)) name += ` - top ${top}`;
      } else if (isCustom && isTank) {
        kind = 'Custom aquarium';
      } else if (isTank && !isStand) {
        kind = 'Standard aquarium';
      }
      // A tank (custom or standard) whose name has no size: its spec is in the note.
      if (kind !== 'Item' && kind !== 'Custom stand' && !SIZE_PATTERN.test(name)) {
        const spec = noteSpec(l.note);
        if (spec) name += ` - spec: ${spec}`;
      }
      const specText = `${l.name} ${l.sku} ${noteSpec(l.note)}`;
      const extras: string[] = [];
      const sealant = isStand ? null : specColor(specText, 'sealant', SEALANT_COLORS);
      const paint = /stainless/i.test(specText) ? null : specColor(specText, 'paint', PAINT_COLORS);
      if (sealant) extras.push(`sealant: ${sealant}`);
      if (paint) extras.push(`paint: ${paint}`);
      return `- [${kind}] ${name}${extras.length ? ` (${extras.join(', ')})` : ''}${l.qty > 1 ? ` (qty ${l.qty})` : ''}`;
    })
    .join('\n');
}

// Every caption is grounded in the real business (General Setup's CompanyInfo + AI Bot Setup's
// Store Info, the same facts Alice uses) AND the photo. Standing caption directions come from
// AI Bot Setup > Facebook Posts (supabase_facebook_post_settings.sql) - optional, the table may not
// exist yet. Throws on failure.
// `branchOverride` (post_ship): the order's branch instead of the poster's own StaffUsers branch.
// `items` (post_ship / post_stop): orderItemsText - what the order actually is.
async function writeCaption(
  supabase: SupabaseClient, staff: Staff, context: string, notes: string, imageBase64: string, mediaType: string,
  branchOverride?: string | null, items?: string
): Promise<{ caption: string; angle: string; branch: string | null }> {
  const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!anthropicApiKey) throw new Error('Missing the ANTHROPIC_API_KEY secret.');
  const model = Deno.env.get('CLAUDE_MODEL') || DEFAULT_MODEL;

  const [{ data: company }, { data: storeInfo }, { data: postSettings }] = await Promise.all([
    supabase.from('CompanyInfo').select('*').eq('Id', 1).maybeSingle(),
    supabase.from('ChatbotStoreInfo').select('*').eq('Id', 1).maybeSingle(),
    supabase.from('FacebookPostSettings').select('"CaptionDirections"').eq('Id', 1).maybeSingle()
  ]);
  const branchName = branchOverride?.trim() || (staff?.WarehouseName as string | undefined)?.trim() || null;
  const { data: branch } = branchName
    ? await supabase.from('Warehouses').select('"Name", "Address", "ContactNo"').eq('Name', branchName).maybeSingle()
    : { data: null };
  const angle = posterAngle(staff, context);
  const businessFacts = [
    ['Business name', company?.CompanyName],
    ['Address', company?.Address],
    ['Contact number', company?.ContactNo],
    ['Facebook', company?.FacebookUrl],
    ['Business hours', storeInfo?.BusinessHours],
    ['Delivery', storeInfo?.DeliveryPolicy],
    ['Payment methods', storeInfo?.PaymentMethods],
    ['Pickup locations', storeInfo?.PickupLocations],
    ['Other store info', storeInfo?.AdditionalNotes]
  ]
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([label, value]) => `- ${label}: ${(value as string).trim()}`)
    .join('\n');
  const directions = (postSettings?.CaptionDirections as string | undefined)?.trim();

  let systemPrompt = CAPTION_SYSTEM_PROMPT;
  if (businessFacts) {
    systemPrompt += `\n\nAbout the business (real facts - use the ones that fit this post, e.g. delivery or how to order; never contradict them or invent others):\n${businessFacts}`;
  }
  if (branchName) {
    const branchFacts = [`- Branch: RS Pet Stop ${branch?.Name || branchName}`];
    if (branch?.Address) branchFacts.push(`- Branch address: ${branch.Address}`);
    if (branch?.ContactNo) branchFacts.push(`- Branch contact: ${branch.ContactNo}`);
    systemPrompt += `\nThe photo was taken at this branch - mention the branch name, and prefer its contact number over the main one:\n${branchFacts.join('\n')}`;
  }
  if (items) {
    systemPrompt += `\n\nItems in this order (from the order record - use them to say exactly what this is instead of guessing from the photo; this is the one exception to keeping it high level):\n${items}\nHow to name them - short and informative, in the first line or two:
- Custom aquarium: say it is a custom aquarium with its size, e.g. "36x18x18in custom aquarium" (glass thickness may be added).
- Custom stand: say it is a custom stand with its size and number of layers, e.g. "36x18in 2-layer custom stand".
- Standard aquarium or other item: its name as given, shortened - drop item codes; no long descriptions.
- Repair: say it is a repair of the customer's aquarium with the tank size and what was done, e.g. "Repaired! 36x18x18in aquarium - front panel replaced" or "36x18x18in aquarium resealed - leak fixed". NEVER call a repair new, freshly built, made to order or "bagong gawa" - this overrides the example caption and the angle below. Invite others to message us for aquarium repairs.
- When a sealant or paint colour is listed, include it in plain words, e.g. "with black sealant", "white-painted stand".
- An item's "spec" is its build sheet - take the size and options from it (e.g. "16L x 10W x 11H inches 3mm CLEAR SEALANT, RIMLESS" -> "16x10x11in rimless custom aquarium with clear sealant"). Drop item codes like "CI-005".
- Always include these when the item's name or spec has them: for a stand - stainless steel (instead of a paint colour), cabinet, canopy; for an aquarium - rimless, low-iron, tempered. E.g. "36x18x18in rimless low-iron custom aquarium with black sealant, on a 2-layer stainless steel stand with cabinet".
- Leave out the smaller build details (holes, dividers, high strip, filtration parts, stickers, tubular size, height).
- Name only the main items (aquariums, stands, sumps); skip small accessories unless nothing else is listed. Never give prices.`;
  }
  if (directions) {
    systemPrompt += `\n\nStore owner's standing directions (always follow these; they override the style rules above):\n${directions}`;
  }
  // Last, so neither the example caption nor the standing directions can override it.
  systemPrompt += `\n\nREQUIRED angle for this post, based on who took the photo (this overrides the example caption and any opening line above):\n${angle.instruction}${items && /\[Repair\]/.test(items) ? '\nThis order is a REPAIR: keep this angle\'s opening and framing, but describe the work as a repair of the customer\'s tank - never as new or freshly built.' : ''}`;

  const anthropic = trackAiUsage(new Anthropic({ apiKey: anthropicApiKey }), 'facebook-page-post');
  const response = await anthropic.messages.create({
    model,
    max_tokens: 1024,
    system: systemPrompt,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType as 'image/jpeg', data: imageBase64 } },
        {
          type: 'text',
          text: [
            `Photo taken by: ${angle.label} staff.${angle.openings ? ` The caption MUST start with ${angle.openings.map((o) => `"${o}"`).join(' or ')}.` : ''}`,
            notes ? `Staff notes: ${notes}` : 'No staff notes - describe only what is visible, with no prices.'
          ].join('\n')
        }
      ]
    }]
  });
  let caption = response.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n')
    .trim();
  // Safety net: if the model skipped the required opening (e.g. "Delivery Done! ✅"), add it.
  // Leading emoji/punctuation is ignored, so "✅ Delivery Done!" also counts.
  const captionStart = caption.replace(/^[^\p{L}]+/u, '').toLowerCase();
  if (angle.openings && !angle.openings.some((o) => captionStart.startsWith(o.toLowerCase().replace(/[!✅ ]+$/u, '')))) {
    caption = `${angle.openings[0]}\n${caption}`;
  }
  return { caption, angle: angle.label, branch: branchName };
}

// Per "can you include the main address (dont include the complete address) ... the city only":
// the stop's address as the driver sees it (stop's manual address, else the order's / draft AO's
// shipping address, else the map address for a walk-in), reduced to just the city / municipality
// by a separate text-only call - so the caption writer only ever sees the city, never the full
// address. null when there's no usable address or the city isn't clear (caption leaves it out).
async function deliveryCity(supabase: SupabaseClient, stop: Record<string, unknown>): Promise<string | null> {
  const clean = (v: unknown) => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && s.toLowerCase() !== 'walkin' ? s : null;
  };
  let address = clean(stop.ManualAddress);
  if (!address && stop.OrderID) {
    const { data } = await supabase.from('OnlineOrders').select('"ShippingAddress"').eq('OrderID', stop.OrderID).maybeSingle();
    address = clean(data?.ShippingAddress);
  }
  if (!address && stop.AutomatedOrderNo) {
    const { data } = await supabase.from('AutomatedOrders').select('"DeliveryAddress"').eq('OrderNo', stop.AutomatedOrderNo).maybeSingle();
    address = clean(data?.DeliveryAddress);
  }
  address = address || clean(stop.GeocodedAddress);
  const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!address || !anthropicApiKey) return null;

  try {
    const anthropic = trackAiUsage(new Anthropic({ apiKey: anthropicApiKey }), 'facebook-page-post');
    const response = await anthropic.messages.create({
      model: CITY_MODEL,
      max_tokens: 20,
      system: 'You are given a delivery address in the Philippines. Reply with ONLY the city or municipality name, in its usual short form (e.g. "Marikina", "Malabon", "Dasmariñas", "General Trias", "Quezon City"). No barangay, street, subdivision, province or country. If you cannot tell, reply NONE.',
      messages: [{ role: 'user', content: address }]
    });
    const city = response.content
      .filter((block) => block.type === 'text')
      .map((block) => (block as { text: string }).text)
      .join(' ')
      .trim()
      .replace(/^["']|["'.]$/g, '');
    // Only a plain place name gets through - never anything that looks like part of an address.
    if (!city || /^none$/i.test(city) || city.length > 40 || /\d|,|\b(brgy|barangay|street|st\.|blk|lot|purok|subd)\b/i.test(city)) return null;
    return city;
  } catch (err) {
    console.error(`Delivery city lookup failed: ${errorText(err)}`);
    return null;
  }
}

// Which Page to post to: 'gma' (default - Quick Post, Mark Done, GMA ship posts) or 'amaya'
// (Amaya ship posts -> RS Pet Stop Page). Each has its own secret pair.
type PostPage = 'gma' | 'amaya';
const PAGE_SECRETS: Record<PostPage, { token: string; id: string }> = {
  gma: { token: 'FACEBOOK_GMA_POST_TOKEN', id: 'FACEBOOK_GMA_PAGE_ID' },
  amaya: { token: 'FACEBOOK_RSPETSTOP_POST_TOKEN', id: 'FACEBOOK_RSPETSTOP_PAGE_ID' }
};

// One POST /{page-id}/photos - the only place this code publishes to Facebook. No retry. Throws on
// failure; returns Facebook's ids and the post link.
async function postPhotoToFacebook(
  bytes: Uint8Array, mediaType: string, caption: string, scheduledAt: number | null, page: PostPage = 'gma'
): Promise<{ photoId: string | null; postId: string | null; postUrl: string | null }> {
  const secrets = PAGE_SECRETS[page];
  const pageToken = Deno.env.get(secrets.token);
  const pageId = Deno.env.get(secrets.id);
  const graphVersion = Deno.env.get('FACEBOOK_GRAPH_API_VERSION') || DEFAULT_GRAPH_VERSION;
  if (!pageToken || !pageId) {
    throw new Error(`Missing the ${secrets.token} and/or ${secrets.id} secret (Supabase > Edge Functions > Secrets).`);
  }

  const form = new FormData();
  form.append('source', new Blob([bytes], { type: mediaType }), 'photo');
  form.append('caption', caption);
  form.append('access_token', pageToken);
  if (scheduledAt != null) {
    form.append('published', 'false');
    form.append('scheduled_publish_time', String(scheduledAt));
  }

  let res: Response;
  try {
    res = await fetch(`https://graph.facebook.com/${graphVersion}/${pageId}/photos`, { method: 'POST', body: form });
  } catch (err) {
    throw new Error(`Could not reach Facebook: ${errorText(err)}`);
  }
  const result = await res.json().catch(() => ({}));
  if (!res.ok || result.error) throw new Error(`Facebook: ${result?.error?.message || `HTTP ${res.status}`}`);
  return {
    photoId: result.id ?? null,
    postId: result.post_id ?? null,
    postUrl: result.post_id ? `https://www.facebook.com/${result.post_id}` : null
  };
}

// ---------------------------------------------------------------------------
// Reels (queue_reel / post_reel / reel_status)
// ---------------------------------------------------------------------------
const REEL_BUCKET = 'video-ad-media';
const REEL_ACTIONS = ['queue_reel', 'post_reel', 'reel_status'];
// The Reels API allows scheduling from 10 minutes up to 29 days ahead (1 day less than photos).
const MAX_REEL_SCHEDULE_SECONDS = 29 * 24 * 60 * 60;
// How long to wait for Facebook to finish fetching the video before the finish call.
const REEL_UPLOAD_WAIT_MS = 60_000;
type ReelPage = 'gma' | 'rspetstop';
// The RS Pet Stop Page's secrets are the existing FACEBOOK_RSPETSTOP_* pair ('amaya' above).
const REEL_SECRET_PAGE: Record<ReelPage, PostPage> = { gma: 'gma', rspetstop: 'amaya' };
const REEL_PAGE_LABEL: Record<ReelPage, string> = { gma: 'GMA', rspetstop: 'RS Pet Stop' };

// 'GMA' / 'RSPETSTOP' / 'both' (any case) -> the queue's page value. null = not valid.
function reelPageValue(value: unknown): 'gma' | 'rspetstop' | 'both' | null {
  const v = String(value ?? '').trim().toLowerCase().replace(/[\s_-]/g, '');
  if (v === 'gma') return 'gma';
  if (v === 'rspetstop' || v === 'amaya') return 'rspetstop';
  if (v === 'both') return 'both';
  return null;
}

// publish: 'now' -> null; scheduled_at_unix -> that time. Throws with a readable message.
function reelScheduleFromBody(body: Record<string, unknown>): number | null {
  const raw = body.scheduled_at_unix;
  if (raw == null || raw === '') {
    if (String(body.publish ?? '').toLowerCase() !== 'now') throw new Error('Give either publish: "now" or scheduled_at_unix.');
    return null;
  }
  const at = Number(raw);
  checkReelSchedule(at);
  return at;
}

function checkReelSchedule(at: number) {
  const ahead = at - Math.floor(Date.now() / 1000);
  if (!Number.isFinite(at) || ahead < MIN_SCHEDULE_SECONDS || ahead > MAX_REEL_SCHEDULE_SECONDS) {
    throw new Error('Reel schedule time must be between 10 minutes and 29 days from now.');
  }
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function cleanBucketPath(value: unknown): string {
  const path = String(value ?? '').trim().replace(/^\/+/, '');
  if (!path || path.includes('..') || path.length > 400) throw new Error('Invalid storage path.');
  return path;
}

function pageCredentials(page: PostPage): { token: string; pageId: string; graph: string; graphVersion: string } {
  const secrets = PAGE_SECRETS[page];
  const token = Deno.env.get(secrets.token);
  const pageId = Deno.env.get(secrets.id);
  if (!token || !pageId) throw new Error(`Missing the ${secrets.token} and/or ${secrets.id} secret (Supabase > Edge Functions > Secrets).`);
  const graphVersion = Deno.env.get('FACEBOOK_GRAPH_API_VERSION') || DEFAULT_GRAPH_VERSION;
  return { token, pageId, graphVersion, graph: `https://graph.facebook.com/${graphVersion}` };
}

async function readGraph(res: Response, step: string): Promise<Record<string, any>> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.error || json?.debug_info?.type === 'Error') {
    const msg = json?.error?.message || json?.debug_info?.message || `HTTP ${res.status}`;
    throw new Error(`Facebook (${step}): ${msg}`);
  }
  return json;
}

async function fetchReelStatus(videoId: string, token: string, graph: string): Promise<Record<string, any> | null> {
  const res = await fetch(`${graph}/${videoId}?fields=status&access_token=${encodeURIComponent(token)}`);
  const json = await readGraph(res, 'status');
  return json?.status ?? null;
}

// A readable error if Facebook says the video failed at any phase, else null.
function reelStatusError(status: Record<string, any> | null): string | null {
  if (!status) return null;
  const phaseError = (phase: string) => {
    const p = status[`${phase}_phase`];
    if (p?.status !== 'error') return null;
    const e = p.error ?? p.errors;
    return `${phase}: ${(Array.isArray(e) ? e.map((x: any) => x?.message).join('; ') : e?.message) || 'error'}`;
  };
  const found = phaseError('uploading') || phaseError('processing') || phaseError('publishing');
  if (found) return found;
  if (['error', 'upload_failed', 'expired'].includes(status.video_status)) return `video status: ${status.video_status}`;
  return null;
}

const reelUrl = (videoId: string) => `https://www.facebook.com/reel/${videoId}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One Reel to one Page. Throws on failure. existingVideoId: a video created by an earlier try that
// was interrupted - if Facebook already has it published or scheduled, nothing is posted again.
async function publishReelToPage(
  supabase: SupabaseClient, queueId: number, page: ReelPage, videoPath: string, coverPath: string | null,
  caption: string, scheduledAt: number | null, existingVideoId: string | null
): Promise<{ videoId: string; url: string; scheduled: boolean; coverSet: boolean | null; coverError?: string; recovered?: boolean }> {
  const { token, pageId, graph, graphVersion } = pageCredentials(REEL_SECRET_PAGE[page]);

  if (existingVideoId) {
    const earlier = await fetchReelStatus(existingVideoId, token, graph).catch(() => null);
    const publishStatus = earlier?.publishing_phase?.publish_status;
    if (publishStatus === 'published' || publishStatus === 'scheduled') {
      return { videoId: existingVideoId, url: reelUrl(existingVideoId), scheduled: publishStatus === 'scheduled', coverSet: null, recovered: true };
    }
  }

  // 1. Start - Facebook creates the video and returns its id.
  const start = await readGraph(await fetch(`${graph}/${pageId}/video_reels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ upload_phase: 'start', access_token: token })
  }), 'start');
  const videoId = String(start.video_id ?? '');
  if (!videoId) throw new Error('Facebook (start): no video_id returned.');
  await supabase.rpc('service_reel_set_video_id', { p_queue_id: queueId, p_page: page, p_video_id: videoId });

  // 2. Upload - Facebook fetches the file from a signed URL. If it can't (e.g. the host refuses its
  //    crawler), send the bytes ourselves.
  const uploadUrl = `https://rupload.facebook.com/video-upload/${graphVersion}/${videoId}`;
  const { data: signed, error: signError } = await supabase.storage.from(REEL_BUCKET).createSignedUrl(videoPath, 60 * 60);
  if (signError || !signed?.signedUrl) throw new Error(`Video not found in ${REEL_BUCKET}/${videoPath}: ${signError?.message ?? 'no URL'}`);
  try {
    await readGraph(await fetch(uploadUrl, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, file_url: signed.signedUrl }
    }), 'upload');
  } catch (hostedErr) {
    console.error(`Reel file_url upload failed, sending bytes instead: ${errorText(hostedErr)}`);
    const { data: blob, error: downloadError } = await supabase.storage.from(REEL_BUCKET).download(videoPath);
    if (downloadError || !blob) throw new Error(`Could not load the video: ${downloadError?.message ?? 'not found'}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await readGraph(await fetch(uploadUrl, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(bytes.length) },
      body: bytes
    }), 'upload');
  }

  // 3. Wait (briefly) until Facebook has the whole file.
  const waitUntil = Date.now() + REEL_UPLOAD_WAIT_MS;
  while (Date.now() < waitUntil) {
    const status = await fetchReelStatus(videoId, token, graph).catch(() => null);
    const failed = reelStatusError(status);
    if (failed) throw new Error(`Facebook ${failed}`);
    if (/^complete/.test(String(status?.uploading_phase?.status ?? ''))) break;
    await sleep(3000);
  }

  // 4. Cover - optional. A cover failure is recorded but never stops the Reel.
  let coverSet: boolean | null = null;
  let coverError: string | undefined;
  if (coverPath) {
    try {
      const { data: cover, error: coverDownloadError } = await supabase.storage.from(REEL_BUCKET).download(coverPath);
      if (coverDownloadError || !cover) throw new Error(`cover not found: ${coverDownloadError?.message ?? coverPath}`);
      const form = new FormData();
      form.append('source', new Blob([await cover.arrayBuffer()], { type: cover.type || 'image/jpeg' }), 'cover.jpg');
      form.append('is_preferred', 'true');
      form.append('access_token', token);
      await readGraph(await fetch(`${graph}/${videoId}/thumbnails`, { method: 'POST', body: form }), 'cover');
      coverSet = true;
    } catch (err) {
      coverSet = false;
      coverError = errorText(err);
      console.error(`Reel cover not set: ${coverError}`);
    }
  }

  // 5. Finish - publish now or schedule.
  const finish = new URLSearchParams({
    access_token: token,
    video_id: videoId,
    upload_phase: 'finish',
    video_state: scheduledAt != null ? 'SCHEDULED' : 'PUBLISHED',
    description: caption
  });
  if (scheduledAt != null) finish.set('scheduled_publish_time', String(scheduledAt));
  const done = await readGraph(await fetch(`${graph}/${pageId}/video_reels`, { method: 'POST', body: finish }), 'finish');
  if (done.success === false) throw new Error('Facebook (finish): success = false.');

  return { videoId, url: reelUrl(videoId), scheduled: scheduledAt != null, coverSet, coverError };
}

async function handleReelAction(supabase: SupabaseClient, action: string, body: Record<string, unknown>, actor: string): Promise<Response> {
  if (action === 'queue_reel') {
    const folder = String(body.folder ?? '').trim();
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(folder)) return jsonResponse({ error: 'folder must be 1-100 letters, numbers, dots, dashes or underscores.' }, 400);
    const page = reelPageValue(body.page);
    if (!page) return jsonResponse({ error: 'page must be GMA, RSPETSTOP or both.' }, 400);
    const caption = String(body.caption ?? '').trim();
    if (!caption) return jsonResponse({ error: 'caption is empty.' }, 400);
    let scheduledAt: number | null;
    try {
      scheduledAt = reelScheduleFromBody(body);
    } catch (err) {
      return jsonResponse({ error: errorText(err) }, 400);
    }
    const contentHash = String(body.content_hash ?? '').trim().toLowerCase();
    if (contentHash && !/^[a-f0-9]{16,64}$/.test(contentHash)) return jsonResponse({ error: 'content_hash must be hex.' }, 400);
    const month = new Date().toISOString().slice(0, 7);
    const dir = `reels/${month}/${folder}-${contentHash ? contentHash.slice(0, 10) : Date.now()}`;

    const { data: rows, error } = await supabase.rpc('service_reel_queue_add', {
      p_folder: folder,
      p_content_hash: contentHash || null,
      p_commit: String(body.commit ?? '').slice(0, 64) || null,
      p_page: page,
      p_caption: caption,
      p_video_path: `${dir}/reel.mp4`,
      p_cover_path: body.has_cover ? `${dir}/cover.jpg` : null,
      p_scheduled_at: scheduledAt != null ? new Date(scheduledAt * 1000).toISOString() : null,
      p_created_by: actor
    });
    if (error) return jsonResponse({ error: `Could not queue the reel: ${error.message}` }, 500);
    const added = (rows as Array<{ queue_id: number; status: string; is_new: boolean }> | null)?.[0];
    if (!added) return jsonResponse({ error: 'Could not queue the reel.' }, 500);

    // What the Reel says (post.json "script"), so Alice can answer comments about it
    // (facebook-messenger-webhook/comments.ts). Optional; a failure here never blocks publishing.
    const script = typeof body.script === 'string' ? body.script.trim().slice(0, 20000) : '';
    if (script) {
      const { error: scriptError } = await supabase.rpc('service_reel_set_script', { p_queue_id: added.queue_id, p_script: script });
      if (scriptError) console.error('service_reel_set_script failed:', scriptError.message);
    }

    const { data: row } = await supabase.from('ReelQueue').select('*').eq('QueueId', added.queue_id).maybeSingle();
    if (!row) return jsonResponse({ error: 'Queued row not found.' }, 500);
    if (['published', 'scheduled'].includes(row.Status)) {
      return jsonResponse({ ok: true, queue_id: row.QueueId, status: row.Status, already: true, facebook_url: row.FacebookUrl });
    }
    // Signed upload URLs (upsert, so a re-run can upload again). PUT the file to each.
    const uploads: Record<string, string> = {};
    for (const [name, path] of [['video', row.VideoPath], ['cover', row.CoverPath]] as const) {
      if (!path) continue;
      const { data: up, error: upError } = await supabase.storage.from(REEL_BUCKET).createSignedUploadUrl(path, { upsert: true });
      if (upError || !up?.signedUrl) return jsonResponse({ error: `Could not create the ${name} upload URL: ${upError?.message ?? 'unknown'}` }, 500);
      uploads[name] = up.signedUrl;
    }
    return jsonResponse({
      ok: true, queue_id: row.QueueId, status: row.Status, is_new: added.is_new,
      video_path: row.VideoPath, cover_path: row.CoverPath, upload_urls: uploads
    });
  }

  if (action === 'post_reel') {
    let queueId = Number(body.queue_id ?? 0);
    if (!queueId) {
      // Direct call (no queue_reel first): the MP4 is already in the bucket. Still goes through the
      // queue, so the once-only claim and reel-queue.html cover it.
      const page = reelPageValue(body.page);
      const caption = String(body.caption ?? '').trim();
      let videoPath: string;
      let coverPath: string | null = null;
      let scheduledAt: number | null;
      try {
        videoPath = cleanBucketPath(body.video_path);
        if (body.cover_path) coverPath = cleanBucketPath(body.cover_path);
        scheduledAt = reelScheduleFromBody(body);
      } catch (err) {
        return jsonResponse({ error: errorText(err) }, 400);
      }
      if (!page) return jsonResponse({ error: 'page must be GMA, RSPETSTOP or both.' }, 400);
      if (!caption) return jsonResponse({ error: 'caption is empty.' }, 400);
      if (!/\.mp4$/i.test(videoPath)) return jsonResponse({ error: 'video_path must be an .mp4 file.' }, 400);
      const { data: rows, error } = await supabase.rpc('service_reel_queue_add', {
        p_folder: String(body.folder ?? 'portal').slice(0, 100), p_content_hash: null, p_commit: null, p_page: page,
        p_caption: caption, p_video_path: videoPath, p_cover_path: coverPath,
        p_scheduled_at: scheduledAt != null ? new Date(scheduledAt * 1000).toISOString() : null, p_created_by: actor
      });
      if (error) return jsonResponse({ error: `Could not queue the reel: ${error.message}` }, 500);
      queueId = Number((rows as Array<{ queue_id: number }> | null)?.[0]?.queue_id ?? 0);
      if (!queueId) return jsonResponse({ error: 'Could not queue the reel.' }, 500);
    }

    const { data: row } = await supabase.from('ReelQueue').select('*').eq('QueueId', queueId).maybeSingle();
    if (!row) return jsonResponse({ error: `Reel ${queueId} not found.` }, 404);
    const scheduledAt = row.ScheduledAtUtc ? Math.floor(new Date(row.ScheduledAtUtc).getTime() / 1000) : null;

    const { data: pageRows } = await supabase.from('ReelQueuePages').select('"Page"').eq('QueueId', queueId).order('Page');
    const results: Array<{ page: ReelPage; status: string; url?: string | null; video_id?: string; cover_set?: boolean | null; cover_error?: string; error?: string }> = [];
    let finalStatus: string = row.Status;
    for (const { Page: page } of (pageRows ?? []) as Array<{ Page: ReelPage }>) {
      const { data: claimRows, error: claimError } = await supabase.rpc('service_reel_claim_page', { p_queue_id: queueId, p_page: page });
      if (claimError) {
        results.push({ page, status: 'failed', error: `Could not start the post: ${claimError.message}` });
        continue;
      }
      const claim = (claimRows as Array<{ status: string; facebook_url: string | null; video_id: string | null }> | null)?.[0];
      if (!claim || claim.status !== 'claimed') {
        results.push({ page, status: claim?.status ?? 'not_found', url: claim?.facebook_url ?? null });
        continue;
      }
      try {
        // Checked here, not only at queue time: a delayed run must not schedule into the past.
        if (scheduledAt != null) checkReelSchedule(scheduledAt);
        const posted = await publishReelToPage(supabase, queueId, page, row.VideoPath, row.CoverPath, row.Caption, scheduledAt, claim.video_id);
        const { data: status } = await supabase.rpc('service_reel_finish_page', {
          p_queue_id: queueId, p_page: page, p_video_id: posted.videoId, p_url: posted.url,
          p_scheduled: posted.scheduled, p_cover_set: posted.coverSet, p_error: null
        });
        finalStatus = String(status ?? finalStatus);
        results.push({ page, status: posted.scheduled ? 'scheduled' : 'published', url: posted.url, video_id: posted.videoId, cover_set: posted.coverSet, cover_error: posted.coverError });
      } catch (err) {
        const { data: status } = await supabase.rpc('service_reel_finish_page', {
          p_queue_id: queueId, p_page: page, p_video_id: null, p_url: null, p_scheduled: null, p_cover_set: null, p_error: errorText(err)
        });
        finalStatus = String(status ?? 'failed');
        results.push({ page, status: 'failed', error: errorText(err) });
      }
    }

    const failed = results.filter((r) => r.status === 'failed');
    const busy = results.filter((r) => r.status === 'in_progress');
    const firstUrl = results.find((r) => r.url)?.url ?? null;
    const body200 = { queue_id: queueId, status: finalStatus, facebook_url: firstUrl, results };
    if (failed.length || busy.length) {
      return jsonResponse({
        ok: false, ...body200,
        error: [
          ...failed.map((r) => `${REEL_PAGE_LABEL[r.page]} Page: ${r.error}`),
          ...busy.map((r) => `${REEL_PAGE_LABEL[r.page]} Page is being posted right now.`)
        ].join(' ')
      }, failed.length ? 502 : 409);
    }
    return jsonResponse({ ok: true, ...body200 });
  }

  // action === 'reel_status'
  const queueId = Number(body.queue_id ?? 0);
  if (!queueId) return jsonResponse({ error: 'Missing queue_id.' }, 400);
  const { data: pageRows } = await supabase.from('ReelQueuePages').select('*').eq('QueueId', queueId).order('Page');
  if (!pageRows?.length) return jsonResponse({ error: `Reel ${queueId} not found.` }, 404);
  const results: Array<{ page: ReelPage; video_status?: string; publish_status?: string; error?: string | null }> = [];
  let status = '';
  for (const p of pageRows as Array<Record<string, any>>) {
    const page = p.Page as ReelPage;
    if (!p.VideoId) {
      results.push({ page, error: p.Error ?? null });
      continue;
    }
    try {
      const { token, graph } = pageCredentials(REEL_SECRET_PAGE[page]);
      const fb = await fetchReelStatus(p.VideoId, token, graph);
      const fbError = reelStatusError(fb);
      const publishStatus = fb?.publishing_phase?.publish_status ?? '';
      // Only a Page that was posted can turn failed / published here; one still being claimed is left alone.
      if (p.PostedAtUtc) {
        const { data } = await supabase.rpc('service_reel_refresh_status', {
          p_queue_id: queueId, p_page: page, p_fb_status: publishStatus, p_error: fbError ? `Facebook ${fbError}` : null
        });
        status = String(data ?? status);
      }
      results.push({ page, video_status: fb?.video_status, publish_status: publishStatus, error: fbError });
    } catch (err) {
      results.push({ page, error: errorText(err) });
    }
  }
  return jsonResponse({ ok: true, queue_id: queueId, status: status || undefined, results });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Use POST.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'facebook-page-post is missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.' }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Body must be JSON.' }, 400);
  }

  const adminUsername = String(body.admin_username ?? '');
  const adminPassword = String(body.admin_password ?? '');
  const action = String(body.action ?? '');
  const imageBase64 = String(body.image_base64 ?? '');
  const mediaType = String(body.media_type ?? 'image/jpeg');
  const stopId = String(body.stop_id ?? '').trim();
  const orderId = String(body.order_id ?? '').trim();

  // Reels: Super Users, or the GitHub Action (publish-reel.yml) with the REEL_PUBLISH_TOKEN secret in
  // the x-reel-service-token header. The token only opens the Reel actions, never the others.
  if (REEL_ACTIONS.includes(action)) {
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const serviceToken = Deno.env.get('REEL_PUBLISH_TOKEN') ?? '';
    const givenToken = req.headers.get('x-reel-service-token') ?? '';
    let actor = 'github-action';
    if (!(serviceToken.length >= 32 && givenToken && safeEqual(givenToken, serviceToken))) {
      if (!adminUsername || !adminPassword) return jsonResponse({ error: 'Not authorized.' }, 401);
      const { data: ok, error: reelAuthError } = await supabase.rpc('is_staff_authorized', { p_username: adminUsername, p_password: adminPassword });
      if (reelAuthError || !ok) return jsonResponse({ error: 'Not authorized.' }, 401);
      const { data: reelStaff } = await supabase.from('StaffUsers').select('"SuperUser"').eq('Username', adminUsername).maybeSingle();
      if (!reelStaff?.SuperUser) return jsonResponse({ error: 'Only Super Users can post Reels.' }, 403);
      actor = adminUsername;
    }
    try {
      return await handleReelAction(supabase, action, body, actor);
    } catch (err) {
      return jsonResponse({ error: errorText(err) }, 500);
    }
  }

  if (!adminUsername || !adminPassword) return jsonResponse({ error: 'Missing admin_username / admin_password.' }, 400);
  if (!['caption', 'post', 'mark_done', 'post_stop', 'post_ship'].includes(action)) {
    return jsonResponse({ error: "action must be 'caption', 'post', 'mark_done', 'post_stop' or 'post_ship'." }, 400);
  }
  if (action === 'post_ship' && !orderId) return jsonResponse({ error: 'Missing order_id.' }, 400);
  // post_stop uses the photo already stored by mark_done.
  if (action !== 'post_stop') {
    if (!imageBase64) return jsonResponse({ error: 'Missing image_base64.' }, 400);
    if (!ALLOWED_MEDIA_TYPES.includes(mediaType)) return jsonResponse({ error: `Unsupported image type ${mediaType}.` }, 400);
  }
  if ((action === 'mark_done' || action === 'post_stop') && !stopId) return jsonResponse({ error: 'Missing stop_id.' }, 400);

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const { data: authorized, error: authError } = await supabase.rpc('is_staff_authorized', {
    p_username: adminUsername,
    p_password: adminPassword
  });
  if (authError || !authorized) return jsonResponse({ error: 'Not authorized.' }, 401);

  // Who is posting - read from StaffUsers by the username that just passed is_staff_authorized,
  // never from anything the browser claims (not verify_login, which bumps login counters).
  const { data: staff } = await supabase.from('StaffUsers')
    .select('"SuperUser", "WarehouseName", "StaffRoles", "ProductionMember", "StoreManager", "SalesUser", "DeliveryTeam"')
    .eq('Username', adminUsername).maybeSingle();
  const isDispatcher = ((staff?.StaffRoles as string[] | null) ?? []).includes('Dispatcher');
  const isProductionManager = ((staff?.StaffRoles as string[] | null) ?? []).includes('ProductionManager');
  const allowed = action === 'post_ship'
    ? (staff?.SuperUser || isDispatcher || (/^ADV-/i.test(orderId) && isProductionManager))
    : (staff?.SuperUser || staff?.DeliveryTeam);
  if (!allowed) return jsonResponse({ error: 'Not authorized to post.' }, 403);

  let bytes: Uint8Array | null = null;
  if (imageBase64) {
    try {
      bytes = Uint8Array.from(atob(imageBase64), (c) => c.charCodeAt(0));
    } catch {
      return jsonResponse({ error: 'image_base64 is not valid base64.' }, 400);
    }
  }

  if (action === 'caption') {
    try {
      // Facebook Post Test "Test with an order": order_id + context 'ship' / 'delivery_done' writes the
      // caption those auto-posts would write for that order (same orderItemsText), without posting.
      // Returns `items` so the tester can see exactly what the caption writer was given.
      let items = '';
      if (orderId) {
        const advanceNo = /^ADV-/i.test(orderId) ? orderId.slice(4) : null;
        items = await orderItemsText(supabase, advanceNo ? { advanceNo } : { orderId });
        // A draft order-now order (not yet confirmed into Online Orders) only has AutomatedOrderLines.
        if (!items && /^AO-/i.test(orderId)) items = await orderItemsText(supabase, { automatedNo: orderId });
      }
      const result = await writeCaption(supabase, staff, String(body.context ?? ''), String(body.notes ?? '').trim(), imageBase64, mediaType, null, items);
      return jsonResponse({ ok: true, ...result, items: orderId ? items : undefined });
    } catch (err) {
      return jsonResponse({ error: `Caption failed: ${errorText(err)}` }, 500);
    }
  }

  if (action === 'post') {
    const caption = String(body.caption ?? '').trim();
    if (!caption) return jsonResponse({ error: 'Caption is empty.' }, 400);

    const scheduledAt = body.scheduled_at_unix == null || body.scheduled_at_unix === '' ? null : Number(body.scheduled_at_unix);
    if (scheduledAt != null) {
      const secondsAhead = scheduledAt - Math.floor(Date.now() / 1000);
      if (!Number.isFinite(scheduledAt) || secondsAhead < MIN_SCHEDULE_SECONDS || secondsAhead > MAX_SCHEDULE_SECONDS) {
        return jsonResponse({ error: 'Schedule time must be between 10 minutes and 30 days from now.' }, 400);
      }
    }

    // `pages` (Facebook Post Test's Page picker): 'gma', 'amaya', or both. Missing = GMA only, so
    // Quick Post is unchanged. Each Page gets its own POST; one failing doesn't stop the other.
    const requested = Array.isArray(body.pages) ? body.pages.map((p) => String(p).toLowerCase()) : ['gma'];
    const pages = (['gma', 'amaya'] as PostPage[]).filter((p) => requested.includes(p));
    if (!pages.length) return jsonResponse({ error: 'Pick at least one Page (gma / amaya).' }, 400);

    const results: { page: PostPage; ok: boolean; photo_id?: string | null; post_id?: string | null; post_url?: string | null; error?: string }[] = [];
    for (const page of pages) {
      try {
        const posted = await postPhotoToFacebook(bytes!, mediaType, caption, scheduledAt, page);
        results.push({ page, ok: true, photo_id: posted.photoId, post_id: posted.postId, post_url: posted.postUrl });
      } catch (err) {
        results.push({ page, ok: false, error: errorText(err) });
      }
    }

    const first = results.find((r) => r.ok);
    if (!first) {
      return jsonResponse({ error: results.map((r) => `${r.page === 'amaya' ? 'Amaya' : 'GMA'} Page: ${r.error}`).join(' '), results }, 502);
    }
    return jsonResponse({
      ok: true, scheduled: scheduledAt != null, results,
      photo_id: first.photo_id, post_id: first.post_id, post_url: first.post_url
    });
  }

  if (action === 'mark_done') {
    // Already done (second phone, double tap): leave it - nothing uploaded, nothing changed.
    const { data: done } = await supabase.from('DeliveryStopCompletions').select('"StopID"').eq('StopID', stopId).maybeSingle();
    if (done) return jsonResponse({ ok: true, already_done: true });

    // select('*'): AutomatedOrderNo (a draft AO stop) only exists once
    // supabase_delivery_assign_automated_order_search.sql has been run.
    const { data: stop } = await supabase.from('DeliveryStops').select('*').eq('StopID', stopId).maybeSingle();
    const refId = (stop?.OrderID ?? stop?.AdvanceTransactionNo ?? stop?.AutomatedOrderNo) as string | undefined;
    if (!refId) return jsonResponse({ error: 'Delivery stop not found - it may have been removed or moved.' }, 404);

    // Same bucket/path layout as the Shipped proof photos (<order or advance no>/<timestamp>_<name>),
    // so it shows in the order's Photos as "Delivered" - and post_stop posts this stored copy.
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17);
    const path = `${refId}/${stamp}_delivered.jpg`;
    const { error: uploadError } = await supabase.storage.from(PHOTO_BUCKET).upload(path, bytes!, { contentType: mediaType, upsert: false });
    if (uploadError) return jsonResponse({ error: `Could not save the photo: ${uploadError.message}` }, 500);
    const photoUrl = supabase.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;

    const { data: newlyDone, error } = await supabase.rpc('service_mark_delivery_stop_done', {
      p_stop_id: stopId,
      p_username: adminUsername,
      p_photo_storage_path: path,
      p_photo_url: photoUrl
    });
    if (error) {
      // Not recorded - remove the photo so a retry starts clean.
      await supabase.storage.from(PHOTO_BUCKET).remove([path]);
      return jsonResponse({ error: `Could not mark the stop done: ${error.message}` }, 500);
    }
    return jsonResponse({ ok: true, already_done: newlyDone === false, photo_url: photoUrl });
  }

  if (action === 'post_ship') {
    // Claim first - also refuses an order that isn't Shipped or isn't a GMA / Amaya order, and
    // says which Page it goes to.
    const { data: shipRows, error: shipClaimError } = await supabase.rpc('service_claim_order_ship_post', {
      p_order_id: orderId,
      p_username: adminUsername
    });
    if (shipClaimError) return jsonResponse({ error: `Could not start the post: ${shipClaimError.message}` }, 500);
    const shipClaim = (shipRows as Array<{ status: string; facebook_post_url: string | null; page?: string | null; warehouse_name?: string | null }> | null)?.[0];
    if (!shipClaim || shipClaim.status !== 'claimed') {
      const status = shipClaim?.status ?? 'not_shipped';
      return jsonResponse({
        ok: false,
        status,
        post_url: shipClaim?.facebook_post_url ?? null,
        error: status === 'posted' ? 'Already posted to Facebook.'
          : status === 'in_progress' ? 'This order is being posted right now.'
            : status === 'not_posting_branch' || status === 'not_gma' ? 'Only GMA and Amaya branch orders are posted.'
              : 'The order is not Shipped.'
      }, 409);
    }

    const finishShip = (fields: { postId?: string | null; postUrl?: string | null; caption?: string | null; error?: string | null }) =>
      supabase.rpc('service_finish_order_ship_post', {
        p_order_id: orderId,
        p_post_id: fields.postId ?? null,
        p_post_url: fields.postUrl ?? null,
        p_caption: fields.caption ?? null,
        p_error: fields.error ?? null
      });

    // No page column = the older GMA-only claim function (SQL not run yet) - GMA, as before.
    const shipPage: PostPage = shipClaim.page === 'amaya' ? 'amaya' : 'gma';
    let shipCaption = '';
    try {
      // Only the order's item names go to the AI (orderItemsText) - no customer, address or price -
      // plus the order's branch name/contact, so an Amaya post names Amaya.
      const advanceNo = /^ADV-/i.test(orderId) ? orderId.slice(4) : null;
      const shipItems = await orderItemsText(supabase, advanceNo ? { advanceNo } : { orderId });
      shipCaption = (await writeCaption(supabase, staff, 'ship', '', imageBase64, mediaType, shipClaim.warehouse_name, shipItems)).caption;
      const posted = await postPhotoToFacebook(bytes!, mediaType, shipCaption, null, shipPage);
      await finishShip({ postId: posted.postId ?? posted.photoId, postUrl: posted.postUrl, caption: shipCaption });
      return jsonResponse({ ok: true, status: 'posted', page: shipPage, caption: shipCaption, post_url: posted.postUrl });
    } catch (err) {
      await finishShip({ caption: shipCaption || null, error: errorText(err) });
      return jsonResponse({ ok: false, status: 'failed', caption: shipCaption || null, error: errorText(err) }, 502);
    }
  }

  // action === 'post_stop'
  // Posted to BOTH Pages - GMA and RS Pet Stop (Amaya) - per "can we post to Amaya and Gma both?"
  // (supabase_delivery_stop_post_amaya.sql). Each Page is claimed separately before anything is sent:
  // a Page already posted (or being posted right now) is skipped, so a retry only posts the Page(s)
  // that didn't go out, never one twice. Uses the photo stored by mark_done.
  const photoForPost = { bytes: null as Uint8Array | null, path: '' };
  const { data: stopRow } = await supabase.from('DeliveryStops').select('*').eq('StopID', stopId).maybeSingle();
  // City only (deliveryCity) - the caption writer never sees the full address.
  const city = stopRow ? await deliveryCity(supabase, stopRow) : null;
  const stopItems = stopRow
    ? await orderItemsText(supabase, {
      orderId: stopRow.OrderID as string | null,
      advanceNo: stopRow.AdvanceTransactionNo as string | null,
      automatedNo: stopRow.AutomatedOrderNo as string | null
    })
    : '';

  const results: Array<{ page: PostPage; status: string; post_url?: string | null; caption?: string | null; error?: string }> = [];
  for (const page of ['gma', 'amaya'] as PostPage[]) {
    let { data: claimRows, error: claimError } = await supabase.rpc('service_claim_delivery_stop_post_page', { p_stop_id: stopId, p_page: page });
    // Before supabase_delivery_stop_post_amaya.sql is run: GMA only, with the older claim function.
    const pageFnMissing = Boolean(claimError && /service_claim_delivery_stop_post_page/i.test(claimError.message));
    if (pageFnMissing) {
      if (page === 'amaya') break;
      ({ data: claimRows, error: claimError } = await supabase.rpc('service_claim_delivery_stop_post', { p_stop_id: stopId }));
    }
    if (claimError) {
      results.push({ page, status: 'failed', error: `Could not start the post: ${claimError.message}` });
      continue;
    }
    const claim = (claimRows as Array<{ photo_storage_path: string | null; facebook_post_url: string | null; status: string }> | null)?.[0];
    if (!claim || claim.status === 'not_done') {
      return jsonResponse({ ok: false, status: 'not_done', error: 'Mark the stop Done first.' }, 409);
    }
    if (claim.status !== 'claimed') {
      results.push({ page, status: claim.status, post_url: claim.facebook_post_url });
      continue;
    }

    const finish = (fields: { postId?: string | null; postUrl?: string | null; caption?: string | null; error?: string | null }) =>
      pageFnMissing
        ? supabase.rpc('service_finish_delivery_stop_post', {
          p_stop_id: stopId, p_post_id: fields.postId ?? null, p_post_url: fields.postUrl ?? null,
          p_caption: fields.caption ?? null, p_error: fields.error ?? null
        })
        : supabase.rpc('service_finish_delivery_stop_post_page', {
          p_stop_id: stopId, p_page: page, p_post_id: fields.postId ?? null, p_post_url: fields.postUrl ?? null,
          p_caption: fields.caption ?? null, p_error: fields.error ?? null
        });

    let caption = '';
    try {
      if (!claim.photo_storage_path) throw new Error('No saved photo for this stop.');
      if (!photoForPost.bytes || photoForPost.path !== claim.photo_storage_path) {
        const { data: blob, error: downloadError } = await supabase.storage.from(PHOTO_BUCKET).download(claim.photo_storage_path);
        if (downloadError || !blob) throw new Error(`Could not load the saved photo: ${downloadError?.message ?? 'not found'}`);
        photoForPost.bytes = new Uint8Array(await blob.arrayBuffer());
        photoForPost.path = claim.photo_storage_path;
      }
      // Each Page's caption names its own branch (same as the Amaya ship posts).
      const { data: branchRow } = await supabase.from('Warehouses').select('"Name"')
        .ilike('Name', page === 'amaya' ? '%Amaya%' : '%GMA%').order('Name').limit(1).maybeSingle();
      caption = (await writeCaption(supabase, staff, 'delivery_done', city ? `Delivered to: ${city}` : '',
        bytesToBase64(photoForPost.bytes), 'image/jpeg', (branchRow?.Name as string | undefined) ?? null, stopItems)).caption;
      const posted = await postPhotoToFacebook(photoForPost.bytes, 'image/jpeg', caption, null, page);
      // Record the post right away - this is what stops a second post to this Page.
      await finish({ postId: posted.postId ?? posted.photoId, postUrl: posted.postUrl, caption });
      results.push({ page, status: 'posted', post_url: posted.postUrl, caption });
    } catch (err) {
      // Releases this Page's claim so "Post to Facebook" can try it again.
      await finish({ caption: caption || null, error: errorText(err) });
      results.push({ page, status: 'failed', caption: caption || null, error: errorText(err) });
    }
  }

  const pageLabel = (p: PostPage) => (p === 'amaya' ? 'Amaya' : 'GMA');
  const failed = results.filter((r) => r.status === 'failed');
  const busy = results.filter((r) => r.status === 'in_progress');
  const newCaption = results.find((r) => r.status === 'posted' && r.caption)?.caption ?? '';
  const urls = Object.fromEntries(results.map((r) => [r.page, r.post_url ?? null]));
  if (failed.length || busy.length) {
    return jsonResponse({
      ok: false,
      status: failed.length ? 'failed' : 'in_progress',
      results,
      caption: newCaption || null,
      post_url: urls.gma ?? null,
      amaya_post_url: urls.amaya ?? null,
      error: [
        ...failed.map((r) => `${pageLabel(r.page)} Page: ${r.error}`),
        ...busy.map((r) => `${pageLabel(r.page)} Page is being posted right now.`)
      ].join(' ')
    }, failed.length ? 502 : 409);
  }
  return jsonResponse({
    ok: true,
    status: results.every((r) => r.status === 'posted') ? 'posted' : 'already_posted',
    results,
    caption: newCaption,
    post_url: urls.gma ?? null,
    amaya_post_url: urls.amaya ?? null
  });
});
