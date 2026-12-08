// Real "create a new item" tools for Alice - Portal Chat ONLY (never Messenger / the website widget).
// Per "can you teach alice to create an item in our portal automatically" (2026-12-08). Passed to
// runChatbotTurn as extraTools/extraToolExecutor (like po-tools.ts), so they are NOT in the shared
// TOOLS list and `simulate` doesn't apply - item_create_items makes real catalog items.
//
// Creation goes through admin_create_item - the same RPC as Item Setup's "New Item" button - with
// the chatting staff member's own username + session token, so its own checks apply (Super User or
// Catalog Editor, items portal-owned, category + prefix + next free code). Who gets these tools at
// all is is_item_catalog_authorized (sql/supabase_catalog_editor_role.sql), checked in index.ts.
// Unit cost / wholesale price / vendor are Super User only, exactly like Item Setup (the RPCs
// re-check is_admin_authorized anyway).
//
// Deliberately NOT here: editing or deactivating existing items, changing prices later, variants,
// units of measure, BOM - those stay on the Item Setup page.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Anthropic from 'npm:@anthropic-ai/sdk@0.124.0';
import { ensurePackUnit } from './po-tools.ts';

const PORTAL_BASE_URL = 'https://rspetstop.com';
const CREATE_TOOL = 'item_create_items';
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

export const ITEM_TOOLS: Anthropic.Tool[] = [
  {
    name: 'item_list_categories',
    description: 'Item Setup (staff only): list the item categories a new item can go in - code, name, code_prefix and next_code (the code the next item in that category will get). A category with no code_prefix needs one (1-6 letters, e.g. FD) on its first item.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'item_find_existing',
    description: 'Item Setup (staff only): check whether an item already exists before creating it. Matches item code or name containing the keyword (one short keyword works best - brand or main word). Returns code, name, category, price and active flag.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Item code or part of the name.' } },
      required: ['query']
    }
  },
  {
    name: 'item_search_vendors',
    description: 'Item Setup (Super Users only): find a supplier/vendor by name to tag on a new item. Returns vendor_code and name.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Part of the vendor name. Empty = all.' } }
    }
  },
  {
    name: CREATE_TOOL,
    description: 'Item Setup (staff only): CREATE real new catalog items (active, sellable right away). ONLY call this after you have shown the full draft (for every item: category, name, selling price, and any brand / description / picture / cost / wholesale / vendor) and the staff member has replied confirming it in a LATER message (e.g. "yes", "go", "create"). Never call it in the same turn you first show the draft. Returns each new item code and a link.',
    input_schema: {
      type: 'object',
      properties: {
        user_confirmed: { type: 'boolean', description: 'true only if the staff member explicitly confirmed this exact draft in their latest message.' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category_code: { type: 'string', description: 'Category code from item_list_categories.' },
              name: { type: 'string', description: 'Item name as it should show on receipts / the website.' },
              price: { type: 'number', description: 'Selling price in PHP (0 or more).' },
              brand: { type: 'string' },
              description: { type: 'string', description: 'Optional. Blank = same as the name.' },
              code_prefix: { type: 'string', description: 'Only when the category has no code_prefix yet: 1-6 letters (e.g. FD). Saved on the category.' },
              photo_number: { type: 'integer', description: 'Use a photo staff sent in this chat as the item picture: 1 = the most recent photo, 2 = the one before, etc. Omit for no picture.' },
              unit_cost: { type: 'number', description: 'Super Users only: purchase cost per piece.' },
              wholesale_price: { type: 'number', description: 'Super Users only.' },
              vendor_code: { type: 'string', description: 'Super Users only: default vendor from item_search_vendors.' },
              pack_size: { type: 'number', description: 'Super Users only: when the item is bought in packs, how many pieces are in one pack (e.g. 20). Adds base unit PCS + the pack unit so POs order packs and stock counts pieces.' },
              pack_unit: { type: 'string', description: 'With pack_size: PACK (default), BOX, BAG, CTN, DOZ...' }
            },
            required: ['category_code', 'name', 'price']
          }
        }
      },
      required: ['user_confirmed', 'items']
    }
  }
];

export function itemSystemPrompt(isSuperUser: boolean): string {
  return [
    'NEW ITEMS (REAL - internal Portal Chat only): this staff member is allowed to have you create new catalog items. Unlike everything else in this chat, item_create_items is LIVE: it creates real, active items (same as Item Setup > New Item) that can be sold right away.',
    'Workflow when someone asks you to add/create an item (typed, or a photo of the product / a supplier list):',
    '1. Category: call item_list_categories and pick the matching one. If it is unclear, ask with your best 2-3 options. If the category has no code_prefix, propose one (short letters, e.g. FD for Fish Food) and say so in the draft.',
    '2. Duplicates: call item_find_existing with the brand or main word. If something very similar exists, show it and ask whether they still want a new item.',
    '3. Selling price is REQUIRED - never guess it; ask if it is not given. Name: clean and consistent with the existing items you saw (brand + product + size, e.g. "Seachem Prime 250ml").',
    isSuperUser
      ? '4. Optional extras you may set (only if given): brand, description, unit cost, wholesale price, vendor (find it with item_search_vendors). PACKS: when the item is bought in packs (supplier receipt says e.g. "20pcs", "12pcs", "pack of 10"), the item is a PIECE - name and selling price per piece, unit_cost per piece (pack price / pieces) - and set pack_size (e.g. 20) so it gets a PACK unit and a PO can order it in packs. Show "bought in PACK of 20" in the draft.'
      : '4. Optional extras: brand and description. This staff member is a Catalog Editor, not a Super User - you CANNOT set unit cost, wholesale price, vendor or a pack size for them; if they give one, say a Super User has to set it in Item Setup.',
    '5. Picture: if they sent a photo of the product, offer to use it (photo_number 1 = most recent photo). Never use a photo of a price list or receipt as an item picture.',
    '6. Show the DRAFT as plain text (no markdown tables), one numbered line per item, e.g. "1. FISH FOOD (next code FD-014) - Tetra Bits 100g - PHP 250.00 - brand Tetra - picture: your latest photo". Then "Reply yes to create, or tell me what to change."',
    '7. Only after they confirm in a later message, call item_create_items with exactly the confirmed items and user_confirmed true. Reply with each new item code and the link from the tool result. If they change something, show the updated draft and wait for a new yes.',
    'You CANNOT edit, rename, re-price, deactivate or delete existing items, or add variants / units of measure - send them to Item Setup for that. Never create the same item twice; if it was already created, give its code.'
  ].join('\n');
}

type Creds = { username: string; password: string };

type ItemInput = {
  category_code?: string;
  name?: string;
  price?: number;
  brand?: string;
  description?: string;
  code_prefix?: string;
  photo_number?: number;
  unit_cost?: number;
  wholesale_price?: number;
  vendor_code?: string;
  pack_size?: number;
  pack_unit?: string;
};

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

function itemKey(i: ItemInput): string {
  return [str(i.category_code).toUpperCase(), str(i.name).toLowerCase().replace(/\s+/g, ' ')].join('|');
}

export function makeItemToolExecutor(
  supabase: SupabaseClient,
  creds: Creds,
  conversationId: string,
  psid: string,
  isSuperUser: boolean
) {
  const auth = { p_admin_username: creds.username, p_admin_password: creds.password };

  return async function execute(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'item_list_categories': {
        const { data, error } = await supabase.rpc('admin_list_item_categories', auth);
        if (error) return `Error: ${error.message}`;
        return JSON.stringify(((data ?? []) as Array<Record<string, unknown>>).map((c) => ({
          code: c.code,
          name: c.description,
          code_prefix: c.code_prefix || null,
          next_code: c.next_code || null
        })));
      }

      case 'item_find_existing': {
        const query = str(input.query).replace(/[%_,()]/g, ' ').trim();
        if (!query) return 'Give a keyword to search for.';
        const { data, error } = await supabase
          .from('Items')
          .select('Code, Name, CategoryCode, Price, IsActive')
          .or(`Name.ilike.%${query}%,Code.ilike.%${query}%`)
          .order('Name')
          .limit(15);
        if (error) return `Error: ${error.message}`;
        const rows = (data ?? []) as Array<Record<string, unknown>>;
        if (!rows.length) return `No existing item matches "${query}".`;
        return JSON.stringify(rows.map((r) => ({ code: r.Code, name: r.Name, category: r.CategoryCode, price: r.Price, active: r.IsActive })));
      }

      case 'item_search_vendors': {
        if (!isSuperUser) return 'Only Super Users can tag a vendor on an item.';
        const { data, error } = await supabase.rpc('staff_search_vendors', { ...auth, p_search: str(input.query) || null, p_limit: 20 });
        if (error) return `Error: ${error.message}`;
        const rows = (data ?? []) as Array<Record<string, unknown>>;
        if (!rows.length) return 'No active vendor matches that name.';
        return JSON.stringify(rows.map((v) => ({ vendor_code: v.vendor_code, name: v.name })));
      }

      case CREATE_TOOL: {
        if (input.user_confirmed !== true) {
          return 'NOT CREATED - show the draft and wait for the staff member to confirm it first.';
        }
        const items = Array.isArray(input.items) ? (input.items as ItemInput[]) : [];
        if (!items.length) return 'NOT CREATED - no items.';

        for (const [i, it] of items.entries()) {
          const label = `item ${i + 1}${str(it.name) ? ` (${str(it.name)})` : ''}`;
          if (!str(it.category_code)) return `NOT CREATED - ${label} has no category_code.`;
          if (!str(it.name)) return `NOT CREATED - ${label} has no name.`;
          const p = num(it.price);
          if (p === null || p < 0) return `NOT CREATED - ${label} needs a selling price of 0 or more.`;
          if (!isSuperUser && (num(it.unit_cost) !== null || num(it.wholesale_price) !== null || str(it.vendor_code) || num(it.pack_size) !== null)) {
            return `NOT CREATED - ${label}: only Super Users can set unit cost, wholesale price, vendor or pack size. Remove them and confirm again.`;
          }
          const ps = num(it.pack_size);
          if (it.pack_size !== undefined && it.pack_size !== null && (ps === null || ps <= 1)) {
            return `NOT CREATED - ${label}: pack_size must be more than 1 (pieces in one pack).`;
          }
          for (const [field, v] of [['unit_cost', it.unit_cost], ['wholesale_price', it.wholesale_price]] as const) {
            const n = num(v);
            if (v !== undefined && v !== null && (n === null || n < 0)) return `NOT CREATED - ${label}: ${field} must be 0 or more.`;
          }
        }

        // Guard against creating the same item twice (a re-sent "yes", a retried request): same
        // category + name created from this chat in the last 15 minutes is skipped.
        const { data: recent } = await supabase
          .from('ChatbotToolCalls')
          .select('Input, Result')
          .eq('Psid', psid)
          .eq('ToolName', CREATE_TOOL)
          .eq('Simulated', false)
          .gte('CreatedAtUtc', new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString());
        // Only items whose result line says "N. CREATED <code>" count - failed / skipped ones can be retried.
        const recentKeys = new Set<string>();
        for (const r of (recent ?? []) as Array<{ Input: Record<string, unknown>; Result: string }>) {
          const createdIdx = new Set(
            Array.from((r.Result || '').matchAll(/^(\d+)\. CREATED /gm)).map((m) => Number(m[1]) - 1)
          );
          ((r.Input?.items as ItemInput[]) || []).forEach((prev, idx) => {
            if (createdIdx.has(idx)) recentKeys.add(itemKey(prev));
          });
        }

        // Photos staff sent in this conversation, newest first (public portal-chat-photos URLs).
        let photos: string[] | null = null;
        const photoUrl = async (n: number): Promise<string | null> => {
          if (!photos) {
            const { data } = await supabase
              .from('ChatMessages')
              .select('AttachmentUrl, SenderUsername')
              .eq('ConversationID', conversationId)
              .not('AttachmentUrl', 'is', null)
              .neq('SenderUsername', 'alice')
              .order('CreatedAtUtc', { ascending: false })
              .limit(20);
            photos = ((data ?? []) as Array<{ AttachmentUrl: string }>)
              .map((m) => m.AttachmentUrl)
              .filter((u) => !/\.pdf(\?|$)/i.test(u));
          }
          return photos[n - 1] ?? null;
        };

        const out: string[] = [];
        let created = 0;
        for (const [i, it] of items.entries()) {
          const nm = str(it.name);
          if (recentKeys.has(itemKey(it))) {
            out.push(`${i + 1}. ALREADY CREATED a few minutes ago - ${nm} (skipped).`);
            continue;
          }

          let imageUrl: string | null = null;
          const pn = num(it.photo_number);
          if (pn !== null) {
            imageUrl = await photoUrl(Math.max(1, Math.floor(pn)));
            if (!imageUrl) {
              out.push(`${i + 1}. NOT CREATED - ${nm}: photo #${pn} not found in this chat. Nothing else was changed for this item.`);
              continue;
            }
          }

          const { data: code, error } = await supabase.rpc('admin_create_item', {
            ...auth,
            p_category_code: str(it.category_code),
            p_name: nm,
            p_description: str(it.description) || null,
            p_brand: str(it.brand) || null,
            p_price: num(it.price),
            p_image_url: imageUrl,
            p_code_prefix: str(it.code_prefix) || null
          });
          if (error) {
            out.push(`${i + 1}. NOT CREATED - ${nm}: ${error.message}`);
            continue;
          }
          created++;
          recentKeys.add(itemKey(it));

          // Super-User extras: the item exists either way; report any that failed.
          const extraNotes: string[] = [];
          const warn: string[] = [];
          if (isSuperUser) {
            const cost = num(it.unit_cost);
            if (cost !== null) {
              const { error: e } = await supabase.rpc('admin_set_item_cost', { ...auth, p_item_code: code, p_cost: cost });
              e ? warn.push(`cost not saved (${e.message})`) : extraNotes.push(`cost PHP ${fmt(cost)}`);
            }
            const wholesale = num(it.wholesale_price);
            if (wholesale !== null) {
              const { error: e } = await supabase.rpc('admin_set_item_wholesale_price', { ...auth, p_item_code: code, p_wholesale_price: wholesale });
              e ? warn.push(`wholesale not saved (${e.message})`) : extraNotes.push(`wholesale PHP ${fmt(wholesale)}`);
            }
            const vendor = str(it.vendor_code);
            if (vendor) {
              const { error: e } = await supabase.rpc('admin_set_item_vendor', { ...auth, p_item_code: code, p_vendor_code: vendor });
              e ? warn.push(`vendor not saved (${e.message})`) : extraNotes.push(`vendor ${vendor}`);
            }
            const packSize = num(it.pack_size);
            if (packSize !== null) {
              const res = await ensurePackUnit(supabase, auth, String(code), str(it.pack_unit) || 'PACK', packSize);
              res.ok ? extraNotes.push(`bought in ${(str(it.pack_unit) || 'PACK').toUpperCase()} of ${packSize} pcs`) : warn.push(`pack unit not saved (${res.message})`);
            }
          }

          const link = `${PORTAL_BASE_URL}/item-setup.html?search=${encodeURIComponent(String(code))}`;
          out.push(
            `${i + 1}. CREATED ${code} - ${nm} - PHP ${fmt(num(it.price)!)}` +
              (imageUrl ? ' - with picture' : '') +
              (extraNotes.length ? ` - ${extraNotes.join(', ')}` : '') +
              (warn.length ? ` - WARNING: ${warn.join('; ')}` : '') +
              `\n   Open it: ${link}`
          );
        }

        return `${created ? 'CREATED' : 'NOTHING CREATED'} - ${created} of ${items.length} item(s).\n${out.join('\n')}`;
      }

      default:
        return `Unknown item tool ${name}.`;
    }
  };
}
