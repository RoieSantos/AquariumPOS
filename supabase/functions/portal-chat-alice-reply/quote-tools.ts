// Quote -> order tools for Alice - Portal Chat ONLY (never Messenger / the website widget).
// Per "can you teach alice to read a quote and convert into an order? also you have the ability to
// tag this order into a customer" (2026-12-02). Staff send a photo/screenshot of a filled-in Sales
// Quotation (RS PET STOP QUOTATION FORM), Alice reads it, finds the GMA customer, matches every line
// to the catalog / a portal aquarium set / a CUSTOM-* line, shows a draft, and after a "yes" saves a
// real AO order tagged to that customer - the same order staff would make with GMA Conversations'
// Create Order (admin_create_gma_conversation_order, called with the chatting staff member's own
// login, so its auth + validation still apply).
//
// Decisions (2026-12-02): the QUOTE's prices are used (it is what was agreed with the customer) -
// Alice flags lines that differ from the catalog or don't add up; a bundle ("75g Set Promo Price")
// becomes the matching portal aquarium set when there is one, else one CUSTOM line with its parts in
// the notes; the order must be tagged to a GMA customer (an untagged AO has no page to be seen or
// confirmed on - the order screens list AOs by conversation).
//
// Like any other AO it is saved as 'New' / not confirmed - staff still review it in GMA
// Conversations and click Confirm Order, so a misread quote can't reach production on its own.
// Who gets these tools at all: is_conversations_authorized (super users + Conversations staff),
// checked in index.ts.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Anthropic from 'npm:@anthropic-ai/sdk@0.124.0';
import { buildBotOrderLines } from '../_shared/chatbot-engine.ts';

const PORTAL_BASE_URL = 'https://rspetstop.com';

function conversationLink(psid: string, name: string): string {
  return `${PORTAL_BASE_URL}/gma-conversations.html?psid=${encodeURIComponent(psid)}&name=${encodeURIComponent(name)}`;
}
const CREATE_TOOL = 'quote_create_order';
const CUSTOM_CODES = new Set(['CUSTOM-AQUARIUM', 'CUSTOM-STAND', 'CUSTOM-SUMP', 'CUSTOM-STICKER']);

export const QUOTE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'quote_find_customer',
    description: 'Quote -> order (staff only): find the GMA customer (Messenger conversation) to tag the order to, by part of their name or their phone number. Returns psid, page_id, name, phone, address and their recent orders. Try the surname alone, or the phone digits, if the full name finds nothing.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Part of the customer name (e.g. "ilao") or phone digits (e.g. "09171234567").' } },
      required: ['query']
    }
  },
  {
    name: CREATE_TOOL,
    description: 'Quote -> order (staff only): SAVE a real order (AO-xxxxx, status New - staff still confirm it in GMA Conversations) from a sales quote, tagged to the GMA customer. ONLY call after you showed the full draft (customer, branch, delivery/pickup, every line with qty x unit price = amount, delivery fee, total) and the staff member confirmed it in a LATER message. Never in the same turn you first show the draft.',
    input_schema: {
      type: 'object',
      properties: {
        user_confirmed: { type: 'boolean', description: 'true only if the staff member explicitly confirmed this exact draft in their latest message.' },
        quote_no: { type: 'string', description: 'The quotation number on the quote, e.g. "RS-AQ00-0001". Used to stop the same quote becoming two orders.' },
        psid: { type: 'string', description: 'The customer psid from quote_find_customer.' },
        page_id: { type: 'string', description: 'The customer page_id from quote_find_customer.' },
        customer_name: { type: 'string' },
        customer_phone: { type: 'string', description: 'A valid PH mobile number (09xxxxxxxxx) - from the quote, else the customer record.' },
        location: { type: 'string', enum: ['Amaya', 'GMA'], description: 'Branch - from the quote header (e.g. "RS PET STOP (GMA)") or ask.' },
        fulfillment_type: { type: 'string', enum: ['Pickup', 'Delivery'], description: 'Delivery when the quote has a delivery / installation charge, else ask.' },
        delivery_address: { type: 'string', description: 'Required for Delivery - from the quote, else the customer record, else ask.' },
        delivery_fee: { type: 'number', description: 'The quote\'s "Delivery / installation" amount (0 if none).' },
        notes: { type: 'string', description: 'Optional order note (payment terms, anything staff should know). The quote number is added automatically.' },
        lines: {
          type: 'array',
          description: 'One entry per order line, in quote order.',
          items: {
            type: 'object',
            properties: {
              item_code: { type: 'string', description: 'A catalog code from search_items / list_items_in_category, a SET code from list_aquarium_sets, or "CUSTOM-AQUARIUM" / "CUSTOM-STAND" / "CUSTOM-SUMP" / "CUSTOM-STICKER" for a custom build or a bundle with no matching set.' },
              quantity: { type: 'integer' },
              unit_price: { type: 'number', description: 'The price PER PIECE written on the quote (for a bundle: the bundle price). Never a number you invented.' },
              variant: { type: 'string', description: 'Required when the catalog item has more than one option (e.g. "Black Sealant") - ask if the quote does not say.' },
              notes: { type: 'string', description: 'Required for CUSTOM-* lines: the full spec / every part the quote lists for it (sizes, glass, stand, sump, pipe, filter media with kg, pump, light, sticker). For a SET line: the parts or options the quote lists that differ from or add to the set.' },
              extra_to_set: { type: 'boolean', description: 'true for an ADDITIONAL item that is also a part of a set on this order (e.g. a second 75g tank on top of the 75g set).' }
            },
            required: ['item_code', 'quantity', 'unit_price']
          }
        }
      },
      required: ['user_confirmed', 'quote_no', 'psid', 'customer_name', 'customer_phone', 'location', 'fulfillment_type', 'lines']
    }
  }
];

export const QUOTE_SYSTEM_PROMPT = [
  'SALES QUOTE -> ORDER (REAL - internal Portal Chat only): this staff member can have you turn a filled-in RS Pet Stop Sales Quotation (PDF, photo or screenshot) into a real order tagged to the customer. quote_create_order is LIVE: it saves a real AO order (status New - staff still confirm it in GMA Conversations).',
  'Workflow when someone sends a quote and asks to make it an order:',
  '1. Read it carefully: quotation no., customer name / company / address / contact no., the ITEMIZED QUOTATION (a bundle - its lines share one "Set Promo Price"), ADDITIONAL ITEM/S (each with qty, unit price, amount), Subtotal, Discount, Delivery / installation, GRAND TOTAL. Branch: from the header (e.g. "RS PET STOP (GMA)" -> GMA).',
  '2. CHECK THE MATH before anything else: every qty x unit price = amount, the sections add up to their totals, subtotal - discount + delivery = grand total. List every mismatch plainly (e.g. "Line 3 Additional pipe: 1 x 610.00 = 610.00 but the amount says 605.00 - which is right?") and ask which number to use. Never fix it silently.',
  '3. Customer: quote_find_customer by name (try the surname alone, then the phone). Show who you matched (name, phone, address). Several matches -> ask which. NO match -> do NOT create the order: say this customer has no GMA conversation yet, ask staff for another name/phone to search, or for the customer to message the page first (an order must be tagged to a conversation so staff can see and confirm it).',
  '4. Lines - the QUOTE\'S PRICES are what the customer agreed, use them as unit_price:',
  '   - Bundle / "Set Promo Price": call list_aquarium_sets and look for a set that matches (size and main parts). Match -> ONE line with that SET code at the quote\'s bundle price; put any part that differs from the set in its notes. No match -> ONE CUSTOM-AQUARIUM line at the bundle price with EVERY listed part (with sizes, kg, models) in its notes. Never put the bundle\'s parts on their own priced lines.',
  '   - Additional items: search_items for each. Clearly the same product -> that code, quote price; say when the catalog price differs (e.g. "catalog 2,950, quote 2,780 - using the quote"). Variants (sealant/paint color): ask if the quote does not say. A custom-sized tank/stand/sump with no catalog match -> CUSTOM-AQUARIUM / CUSTOM-STAND / CUSTOM-SUMP with the size in notes. An extra copy of a part the set already has -> extra_to_set true.',
  '   - Discount on the quote: tell staff it cannot go on the order as its own line yet and ask how to handle it (e.g. take it off a line price) - never drop it silently.',
  '5. Phone and address: from the quote, else the customer record; a delivery order needs an address and a valid 09xxxxxxxxx number - ask if missing.',
  '6. Show the DRAFT as plain text (no markdown tables): "Quote: ...", "Customer: ... (tagged to their GMA conversation)", "Branch: ...", "Delivery to: ..." or "Pickup", numbered lines like "1. SET-019 75G Complete Set - 1 x PHP 10,760.00 = PHP 10,760.00", "Delivery fee: PHP 100.00", "Total: PHP ...", whether it matches the quote\'s grand total, then the notes / unsure items / catalog price differences. End with "Reply yes to create the order, or tell me what to change."',
  '7. Only after they confirm in a later message, call quote_create_order with exactly those lines and user_confirmed true. Reply with the order number, total and link from the result, and remind them it still needs Confirm Order (and the 50% down payment) in GMA Conversations. If they change something, show the updated draft and wait for a new yes.',
  'Never invent a line, price, size or customer detail you cannot read - list it as unsure and ask. Never create the same quote twice - if the result says it already exists, give that order number.'
].join('\n');

type Creds = { username: string; password: string };

function fmt(n: number): string {
  return n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).trim();
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

type QuoteLineInput = {
  item_code?: string;
  quantity?: number;
  unit_price?: number;
  variant?: string;
  notes?: string;
  extra_to_set?: boolean;
};

export function makeQuoteToolExecutor(supabase: SupabaseClient, creds: Creds) {
  return async function execute(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'quote_find_customer': {
        const query = str(input.query);
        if (!query) return 'Give part of the name or the phone number.';
        const digits = query.replace(/\D/g, '');
        // Same people as GMA Conversations' customer list (ChatbotConversations). Searched directly
        // (service role) because admin_list_gma_customers is super-user only, while Conversations
        // staff - who can already create orders there - are allowed these tools too.
        const like = `%${query.replace(/[%_,()]/g, ' ').trim()}%`;
        let q = supabase
          .from('ChatbotConversations')
          .select('Psid, PageId, CustomerName, CustomerPhone, CustomerAddress, LastMessageAtUtc')
          .order('LastMessageAtUtc', { ascending: false, nullsFirst: false })
          .limit(10);
        q = digits.length >= 7
          ? q.or(`CustomerPhone.ilike."%${digits.slice(-10)}%",CustomerName.ilike."${like}"`)
          : q.ilike('CustomerName', like);
        const { data, error } = await q;
        if (error) return `Error: ${error.message}`;
        const rows = (data ?? []) as Array<Record<string, unknown>>;
        if (!rows.length) return `No GMA customer matches "${query}". Try the surname alone, another spelling, or the phone number.`;

        const psids = rows.map((r) => String(r.Psid));
        const { data: orderRows } = await supabase
          .from('AutomatedOrders')
          .select('OrderNo, GmaPsid, Status, EstimatedTotal, CreatedAtUtc')
          .in('GmaPsid', psids)
          .order('CreatedAtUtc', { ascending: false })
          .limit(50);
        const ordersByPsid = new Map<string, string[]>();
        for (const o of (orderRows ?? []) as Array<Record<string, unknown>>) {
          const list = ordersByPsid.get(String(o.GmaPsid)) ?? [];
          if (list.length < 3) list.push(`${o.OrderNo} ${o.Status} PHP ${fmt(Number(o.EstimatedTotal) || 0)}`);
          ordersByPsid.set(String(o.GmaPsid), list);
        }
        return JSON.stringify(rows.map((r) => ({
          psid: r.Psid,
          page_id: r.PageId,
          name: r.CustomerName || '(no name saved)',
          phone: r.CustomerPhone || undefined,
          address: r.CustomerAddress || undefined,
          last_message: r.LastMessageAtUtc ? String(r.LastMessageAtUtc).slice(0, 10) : undefined,
          recent_orders: ordersByPsid.get(String(r.Psid)) ?? []
        })));
      }

      case CREATE_TOOL: {
        if (input.user_confirmed !== true) return 'NOT CREATED - show the draft and wait for the staff member to confirm it first.';
        const quoteNo = str(input.quote_no);
        const psid = str(input.psid);
        const lines = Array.isArray(input.lines) ? (input.lines as QuoteLineInput[]) : [];
        if (!quoteNo) return 'NOT CREATED - quote_no is required (the quotation number on the quote).';
        if (!psid) return 'NOT CREATED - the order must be tagged to a GMA customer: find them with quote_find_customer first.';
        if (!lines.length) return 'NOT CREATED - no lines.';
        for (const [i, l] of lines.entries()) {
          const p = num(l.unit_price);
          if (p === null || p < 0) return `NOT CREATED - line ${i + 1} (${str(l.item_code)}) needs the unit price from the quote.`;
          if (!(num(l.quantity)! > 0)) return `NOT CREATED - line ${i + 1} (${str(l.item_code)}) needs a quantity above 0.`;
        }

        const { data: conv } = await supabase
          .from('ChatbotConversations')
          .select('Psid, PageId, CustomerName')
          .eq('Psid', psid)
          .maybeSingle();
        if (!conv) return `NOT CREATED - no GMA customer with psid ${psid}; search again with quote_find_customer.`;

        // One quote -> one order: an earlier, not-cancelled order already carrying this quote no.
        const quoteTag = `Quote ${quoteNo}`;
        const { data: existing } = await supabase
          .from('AutomatedOrders')
          .select('OrderNo, Status, GmaPsid, CustomerName')
          .ilike('Notes', `%${quoteTag.replace(/[%_]/g, '')} -%`)
          .neq('Status', 'Cancelled')
          .limit(1);
        if (existing && existing.length) {
          return `ALREADY CREATED - quote ${quoteNo} is already order ${existing[0].OrderNo} (${existing[0].Status}). Open it: ${conversationLink(String(existing[0].GmaPsid ?? ''), String(existing[0].CustomerName ?? ''))}`;
        }

        // Validate codes / variants / set parts / the 10mm-needs-2x2-stand rule with the same
        // builder Alice's customer orders use; CUSTOM-* lines carry the quote price as custom_price.
        const built = await buildBotOrderLines(supabase, lines.map((l) => ({
          item_code: str(l.item_code),
          quantity: num(l.quantity)!,
          variant: str(l.variant) || undefined,
          notes: str(l.notes) || undefined,
          extra_to_set: l.extra_to_set === true,
          custom_price: CUSTOM_CODES.has(str(l.item_code).toUpperCase()) ? num(l.unit_price)! : undefined
        })));
        if (typeof built === 'string') return `NOT CREATED - ${built.replace(/^Cannot save the order - /, '')}`;

        // The quote's prices replace the catalog ones (same order as `lines`).
        const priceDiffs: string[] = [];
        let total = 0;
        const rpcLines = built.orderLines.map((l, i) => {
          const quotePrice = num(lines[i].unit_price)!;
          if (l.ItemCode && Math.abs(Number(l.Price) - quotePrice) >= 0.01) {
            priceDiffs.push(`${l.ItemCode} catalog PHP ${fmt(Number(l.Price))} -> quote PHP ${fmt(quotePrice)}`);
          }
          total += quotePrice * l.Quantity;
          return {
            category_code: l.CategoryCode,
            item_code: l.ItemCode,
            item_name: l.ItemName,
            price: quotePrice,
            quantity: l.Quantity,
            note: l.Notes,
            variation_id: (l as { VariationId?: string | null }).VariationId ?? null
          };
        });

        const fulfillment = str(input.fulfillment_type) === 'Delivery' ? 'Delivery' : 'Pickup';
        const deliveryFee = fulfillment === 'Delivery' ? Math.max(0, num(input.delivery_fee) ?? 0) : 0;
        const notes = [
          `${quoteTag} - created by Alice from Portal Chat (quote prices)`,
          priceDiffs.length ? `Quote price differs from catalog: ${priceDiffs.join('; ')}` : '',
          str(input.notes)
        ].filter(Boolean).join('\n');

        const { data, error } = await supabase.rpc('admin_create_gma_conversation_order', {
          p_admin_username: creds.username,
          p_admin_password: creds.password,
          p_psid: conv.Psid,
          p_page_id: str(input.page_id) || conv.PageId,
          p_customer_name: str(input.customer_name),
          p_customer_phone: str(input.customer_phone),
          p_customer_email: null,
          p_fulfillment_type: fulfillment,
          p_delivery_address: fulfillment === 'Delivery' ? str(input.delivery_address) : null,
          p_notes: notes,
          p_location: str(input.location),
          p_lines: rpcLines,
          p_delivery_fee: deliveryFee
        });
        if (error) return `NOT CREATED - ${error.message}`;
        const orderNo = String((data as Array<{ order_no: string }>)?.[0]?.order_no ?? '');

        const summary = rpcLines.map((l, i) => `${i + 1}. ${l.item_code ?? l.category_code} ${l.item_name} - ${l.quantity} x PHP ${fmt(l.price)} = PHP ${fmt(l.price * l.quantity)}`);
        return [
          `CREATED - order ${orderNo} (status New, not confirmed yet) from quote ${quoteNo}, tagged to ${conv.CustomerName || str(input.customer_name)}'s GMA conversation.`,
          ...summary,
          ...(deliveryFee ? [`Delivery fee: PHP ${fmt(deliveryFee)}`] : []),
          `Total: PHP ${fmt(total + deliveryFee)}`,
          ...(priceDiffs.length ? [`Kept the quote price (differs from catalog): ${priceDiffs.join('; ')}`] : []),
          `Next: open the customer in GMA Conversations to add the down payment and Confirm Order: ${conversationLink(String(conv.Psid), String(conv.CustomerName || str(input.customer_name)))}`
        ].join('\n');
      }

      default:
        return `Unknown quote tool ${name}.`;
    }
  };
}
