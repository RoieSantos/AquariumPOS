// Online Orders page logic (any active staff).
//
// Reads straight from the persisted public."OnlineOrders" table via admin_list_online_orders() -
// no live Pancake calls for LISTING orders, since the background cron job
// (cron_sync_online_orders_from_pancake, runs every minute) already keeps that table fresh on
// its own. This makes the page load instantly regardless of backlog size, with no
// throttling/incremental-catch-up/chunked-paging complexity needed.
//
// Status IS writable from here though (see the To Ship action / handleToShipClick below) -
// admin_update_online_order_status (supabase_online_order_portal_status_update.sql) pushes the
// change live to Pancake, mirroring the desktop app's OnlineOrdersForm grid instead of just
// reading whatever the last sync happened to pull in.
//
// Deliberately NOT a free-form status editor - per direct request, staff can't manually set an
// order to an arbitrary status from here. The only manual action offered is a "To Ship" button
// for the common packed-and-ready workflow (with a confirm() prompt before it fires); every other
// status transition (Shipped, Pending Transfer, In-Transit, Received, Production Done) only ever
// happens via the background Pancake sync, same as before this status-write feature existed.
//
// No password re-unlock prompt here (unlike the super-user-only setup pages) - since this page
// is open to any active staff member, it reuses the password captured at login (session.password,
// see auth.js) to satisfy the RPC's re-verification requirement without asking again.
let currentSession = null;
let orderSearchDebounceHandle = null;
let loadGeneration = 0;
let currentPage = 1;
let currentPageSize = 50;

// Deep-link filters from a Dashboard finance card (?period=month|today|prevmonth, ?scope=walkin,
// ?filter=outstanding) or a Sales by Staff figure (?confirmedBy=...&period=...) - set once in
// init() from the URL, then applied on every load/reload for the rest of this page view
// (search/status typed afterward combine with these, they don't replace them). See the
// finance-card hrefs in dashboard.html and staffStatLinkHtml in js/dashboard.js.
let currentPeriod = null;
let currentScope = null;
let outstandingOnly = false;
let currentConfirmedBy = null;

// ?filter=outstanding - unpaid orders still in progress. Per "why are we still showing the status of
// canceled / delivered / shipped? in the outstanding balance view" these statuses are left out (same
// rule as the Dashboard My View's "Customers still owe you"), unless that status was picked on purpose.
const OUTSTANDING_EXCLUDED_STATUSES = ['canceled', 'cancelled', 'delivered', 'shipped', 'new'];
function isOutstandingRow(o, pickedStatus) {
  if (!(Number(o.balance) > 0)) return false;
  if (pickedStatus) return true;
  return !OUTSTANDING_EXCLUDED_STATUSES.includes(String(o.status || '').trim().toLowerCase());
}

// Per "if the user is a online order staff They can only see Confirmed / Printed / To Ship" -
// applied as an exact-match IN-list server-side (see admin_list_online_orders' p_status_in in
// supabase_online_order_staff_status_scope.sql), not just a client-side hide, so the restriction
// holds even against a direct RPC call. "Please be aware that they dont need to see price" -
// hidePriceColumns strips the Delivery Fee column here (see orderRowsHtml) and every price column
// on the Online Order Lines drill-down (js/onlineOrderLines.js).
// 'Assigned' is now a real status too (supabase_online_order_assigned_status.sql), so it's fetched
// alongside Printed.
// Narrowed to Confirmed only - per "for online order staff .. can you only show confirmed orders". The
// Printed / Assigned / To Ship tabs are hidden for them (init below). NOTE: the page sends this list, so
// it's a page-level limit; admin_list_online_orders doesn't force it per account.
// + 'Printed': no Printed tab any more - a Printed order not yet fully assigned reads as Confirmed
// (orderDisplayStatus), so it's fetched too and lands on the Confirmed tab.
const ONLINE_ORDER_STAFF_STATUS_SCOPE = ['Confirmed', 'Printed'];
let hidePriceColumns = false;

// Per "if an order has been assigned to the user.. can you show it to their access?" - the My
// Assignments tab lists only the open orders where the logged-in user is the Tank Maker, Stand
// Maker or Dispatcher (admin_list_online_orders' p_assigned_to_me, supabase_online_order_my_
// assignments.sql). Staff whose only access is one of those roles (isOrderMakerOnly, js/auth.js)
// are locked to it - the server forces it for them too.
let myAssignmentsOnly = false;
let myAssignmentsLocked = false;

// Per "i want to show the online order per category: Confirmed / Printed / To-Ship... built it as
// a mobile GUI friendly. I want button style Confirmed Printed and ToShip, make it very Mobile
// friendly" - Online Order Staff get a tab per status (docs/online-orders.html's #groupedTabs)
// over a stacked card list (#groupedOrdersList) instead of the wide flat table, since this role
// works off a phone in the warehouse. Everyone else keeps the original flat table (#flatOrdersView)
// - see the isOnlineOrderStaff branch in loadOrders/init below.
const GROUP_COUNT_IDS = {
  'Confirmed': 'groupCountConfirmed',
  'Assigned': 'groupCountAssigned',
  'To Ship': 'groupCountToShip'
};

// Tab/count order for the grouped view - includes 'Assigned', unlike ONLINE_ORDER_STAFF_STATUS_
// SCOPE above, which stays the real Status values sent server-side (p_status_in). 'Assigned' is
// never a real Status value (see orderDisplayStatus below) - the server-side fetch already covers
// it by asking for 'Printed', which orderDisplayStatus then splits client-side.
const GROUP_TAB_STATUSES = ['Confirmed', 'Assigned', 'To Ship'];

// 'Assigned' isn't a real OnlineOrders.Status value - Status must keep mirroring Pancake (see
// supabase_online_order_production_assignment.sql's header comment), so this is a derived
// display-only split: a 'Printed' order whose every NEEDED maker is set reads as 'Assigned'
// everywhere a status is shown/grouped, positioned right after Printed in the workflow
// (Confirmed > Printed > Assigned > To Ship > Shipped). An order needs a Tank Maker when it has
// an aquarium line, a Stand Maker when it has a stand line, one/the other/both/neither - an order
// needing neither (has_aquarium_line and has_stand_line both false) never becomes 'Assigned', it
// just stays 'Printed' (nothing to assign). Same split admin_get_online_order_status_summary/
// admin_list_online_orders' own p_status = 'Assigned' case make server-side (supabase_orders_
// sync_tables.sql).
function orderDisplayStatus(o) {
  // Walk-in in production: its portal-only stage (To Assign / Assigned / Production Done / Completed -
  // supabase_walkin_order_portal_status.sql). Pancake keeps saying Shipped.
  if (o.walkin_stage) return o.walkin_stage;
  const status = (o.status || '').trim();
  if (status.toLowerCase() === 'printed' && (o.has_aquarium_line || o.has_stand_line)) {
    const tankOk = !o.has_aquarium_line || !!o.assigned_tank_maker;
    const standOk = !o.has_stand_line || !!o.assigned_stand_maker;
    if (tankOk && standOk) return 'Assigned';
  }
  // Per "remove the printed status on the orders" - no Printed stage on screen any more: a Printed
  // order not (fully) assigned yet still reads as Confirmed (Confirmed > Assigned > To Ship). Pancake's
  // own Status stays 'Printed' (To Ship is still allowed from it - isPrintedOrder).
  if (status.toLowerCase() === 'printed') return 'Confirmed';
  return status;
}

// To Ship / Shipped / Delivered / Completed (walk-in picked up): the units are packed or out, so the Stock
// FactBox shows the serials tagged (or "No serial tagged" + Tag serial) instead of on-hand / "(n out)"
// (ItemStockFactbox.setFulfilled). To Ship too - an untagged order can't print its Delivery Receipt
// (sql/supabase_delivery_receipt_serial_gate.sql), so it must be fixable before it leaves. null = not yet.
// Same list as sql/supabase_delivery_receipt_serial_gate.sql's _order_status_past_to_ship.
const FULFILLED_STATUSES = ['to ship', 'packing', 'packed', 'in-transit', 'shipped', 'delivered', 'received', 'completed'];
function orderFulfilledStatus(o) {
  const s = o ? orderDisplayStatus(o) : '';
  return FULFILLED_STATUSES.includes(String(s).trim().toLowerCase()) ? s : null;
}
function advanceFulfilledStatus(o) {
  const s = o ? advanceStatus(o) : '';
  return FULFILLED_STATUSES.includes(String(s).trim().toLowerCase()) ? s : null;
}

// Which tab is currently showing in the grouped (Online Order Staff) view, and the last set of
// rows fetched for it - switching tabs just re-renders from this, no server round-trip needed
// since loadOrders already fetches all 3 statuses (up to the 200-row cap) in one call.
let activeGroupStatus = 'Confirmed';
let lastGroupedRows = [];

// Whether the logged-in staff's own warehouse is flagged Production - gates whether "To Ship"
// needs to check for serial-tracked lines at all (see EnsureOrderSerialTrackingAsync's own gate in
// OnlineOrdersForm.cs - a non-production store never needed this). Resolved once at init, same
// pattern (and duplicated for the same "no shared module system between these plain <script>
// pages" reason) as transferOrders.js/serialTracker.js's own resolveIsProductionWarehouse.
let currentSessionIsProductionWarehouse = true;

// Roster for the Tank/Stand Maker dropdowns - active staff with the TankMaker and/or StandMaker
// Staff Role (User Setup, see supabase_online_order_maker_by_role.sql) - fetched once at init()
// via staff_list_order_makers, since it rarely changes and every row's dropdown needs it. Each
// dropdown filters this by its own role (makerSelectHtml).
let productionMembers = [];
let productionMembersError = null; // last load failure, shown in the Assign popup instead of "no one has the role"

async function loadProductionMembers() {
  const { data, error } = await supabaseClient.rpc('staff_list_order_makers', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  if (error || !data) {
    console.error('staff_list_order_makers failed:', error);
    productionMembersError = error?.message || 'No data returned.';
    return;
  }
  productionMembersError = null;
  productionMembers = data;
}

// Per direct request: "To Ship" is temporarily taken out of service on the portal (still being
// shaken out) - staff are told to finish shipping the order through the local POS/desktop app
// instead. Flip this back to true to restore the real flow (serial check, notify prompt, status
// change) once it's ready again; see handleToShipClick below. The "Send Photo" button is
// unaffected - it was detached from this flow so it keeps working either way.
const TO_SHIP_ENABLED = false;

// Ready to Ship skips the photo prompt for now (see handleToShipClick) - set true to bring it back.
const READY_TO_SHIP_ASKS_PHOTO = false;

async function resolveIsProductionWarehouse(session) {
  if (!session?.warehouseName) return true;

  const { data, error } = await supabaseClient.rpc('staff_search_warehouses', {
    p_admin_username: session.username,
    p_admin_password: session.password,
    p_search: session.warehouseName
  });
  if (error || !data) return true;

  const match = data.find((w) => (w.name || '').trim().toLowerCase() === session.warehouseName.trim().toLowerCase());
  return match ? !!match.is_production_warehouse : true;
}

// Warehouse-scoped staff (StaffUsers.WarehouseName set) only see orders for their own
// warehouse - same convention as Transfer Orders (js/transferOrders.js). Orders with no
// resolved warehouse_name (e.g. LocationID didn't match any synced Warehouses row) are
// hidden while scoped, since we can't confirm they belong to this user's warehouse.
// All-Branch Fabrication staff role (supabase_online_order_all_branch_fabrication.sql) also sees other
// branches' OPEN orders that need a maker (custom line, 10mm / 12mm glass, stand) - same rule as the
// server's _online_order_open_fabrication.
function matchesWarehouseFilter(order) {
  if (!currentSession.warehouseName) return true;
  if ((order.warehouse_name || '') === currentSession.warehouseName) return true;
  if ((order.pickup_warehouse_name || '') === currentSession.warehouseName) return true; // collected here
  return canSeeAllBranchFabrication() && isOpenFabricationOrder(order);
}

function canSeeAllBranchFabrication() {
  return (currentSession?.staffRoles || []).includes('AllBranchFabrication');
}

function isOpenFabricationOrder(order) {
  if (!(order.has_aquarium_line || order.has_stand_line)) return false;
  if (order.received_at_shop) return ['To Assign', 'Assigned', 'Production Done'].includes(order.walkin_stage);
  return ['confirmed', 'submitted', 'printed', 'assigned', 'to ship', 'packing', 'packed']
    .includes(String(order.status || '').trim().toLowerCase());
}

// An order from another branch, shown here only because it needs fabrication (see above).
function otherBranchBadgeHtml(order) {
  if (!currentSession?.warehouseName || !order.warehouse_name || order.warehouse_name === currentSession.warehouseName) return '';
  return `<span class="badge badge-neutral" title="From another branch - shown because it needs fabrication or production was requested (All-Branch Fabrication role).">${escapeHtml(order.warehouse_name)}</span>`;
}

// Once the server does the branch filter (p_branch_scoped), it also returns other branches' orders with a
// production request / build (supabase_online_order_production_request.sql) - the browser can't tell
// those apart before attachProductionRequests, so its own filter only runs as the old fallback.
function branchFilterRows(rows) {
  return branchScopedUnsupported.has('admin_list_online_orders') ? rows.filter(matchesWarehouseFilter) : rows;
}

// p_branch_scoped (supabase_online_order_all_branch_fabrication.sql) does the branch filter above
// server-side, before paging. Until that file is run the RPC doesn't know the param (PGRST202) - retry
// without it; matchesWarehouseFilter still filters in the browser either way.
const branchScopedUnsupported = new Set();
async function rpcBranchScoped(fnName, params) {
  if (!branchScopedUnsupported.has(fnName)) {
    const result = await supabaseClient.rpc(fnName, { ...params, p_branch_scoped: true });
    // With field filters, a missing signature is p_filters' (its SQL not run), not p_branch_scoped's.
    if (result.error?.code !== 'PGRST202' || params.p_filters) return result;
    branchScopedUnsupported.add(fnName);
  }
  return supabaseClient.rpc(fnName, params);
}

const STATUS_SUMMARY_ELEMENT_IDS = {
  'Confirmed': 'statusCountConfirmed',
  'Assigned': 'statusCountAssigned',
  // Every part marked done, waiting for the POS Production Done (supabase_online_order_production_done_tab.sql).
  'Production Done': 'statusCountProductionDone',
  // Walk-in tab only (supabase_walkin_order_portal_status.sql).
  'To Assign': 'statusCountToAssign',
  'Completed': 'statusCountCompleted',
  'To Ship': 'statusCountToShip',
  // To Ship + on the delivery calendar (supabase_online_order_for_delivery_status.sql).
  'For Delivery': 'statusCountForDelivery',
  'Shipped': 'statusCountShipped',
  // Portal-only, set by Mark Done on the Delivery route view (supabase_delivery_stop_done_post.sql).
  'Delivered': 'statusCountDelivered',
  'Cancelled': 'statusCountCancelled'
};

// Exact per-status record counts, from the persisted OnlineOrders table (kept fresh by the
// background cron sync) - fast/instant since it's a simple grouped count on a local table (see
// admin_get_online_order_status_summary in supabase_orders_sync_tables.sql).
async function loadStatusSummary() {
  if (!currentSession.password) return;

  const { data, error } = await rpcBranchScoped('admin_get_online_order_status_summary', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_warehouse_name: currentSession.warehouseName || null,
    p_walkin_only: currentScope === 'walkin'
  });

  if (error || !data) {
    console.error('admin_get_online_order_status_summary failed:', error);
    return;
  }

  data.forEach((row) => {
    const elementId = STATUS_SUMMARY_ELEMENT_IDS[row.status_label];
    if (elementId) {
      document.getElementById(elementId).textContent = row.order_count;
    }
  });
}

// Per "put a flag in the online header to show if an order has 10mm glass or 12mm glass custom
// aquarium it may need or require an attachment" - o.glass_thickness comes from
// admin_list_online_orders() (see supabase_orders_sync_tables.sql), which scans that order's
// synced lines for a 10mm/12mm mention. Blank when no such line was found.
//
// Clickable per direct request - "if there is an 10mm or 12mm glass can you make that field
// clickable and show the cut glass for that glass order, this way we can see the glass cut and
// from there we can convert it to PO". Links to glass-cut-list.html, which fetches this order's
// live lines itself and parses the tank dimensions back out of the custom aquarium line's spec
// text (see GlassCutList.parseAquariumLineSpec and buildCustomAquariumSpecText in orderNow.js).
function glassBadgeHtml(order) {
  if (!order.glass_thickness) return '';
  return `<a class="badge badge-glass" href="glass-cut-list.html?order=${encodeURIComponent(order.order_id)}" title="This order has a ${order.glass_thickness} glass custom aquarium line - click to see its glass cut list.">${order.glass_thickness} glass</a>`;
}

// Flags an order with a "custom" line (custom aquarium/stand/sump/etc - see
// admin_list_online_orders' has_custom_line comment in supabase_orders_sync_tables.sql) so it's
// obvious at a glance which orders need production work assigned via assignSelectHtml below.
function customBadgeHtml(order) {
  if (!order.has_custom_line) return '';
  return `<span class="badge badge-custom" title="This order has a custom-built line - it may need a Production Member assigned.">Custom</span>`;
}

// Flags an order that was created from a GMA conversation (docs/gma-conversations.html's "+ New
// Order", see admin_list_online_orders' is_gma_order comment in supabase_orders_sync_tables.sql) -
// links back to the originating Automated Order request for the full conversation/line detail.
// Plus an "AI Bot" tag when Vic / website Alice placed it (OnlineOrders.CreatedBy = 'AI Bot', set by
// admin_confirm_bot_order). No link - the old Automated Orders page it pointed to was removed.
//
// The label is the actual Facebook Page the conversation came in on (o.gma_page_id, attachGmaPages
// below) - one Messenger app now serves several Pages. Same Page IDs as PAGE_LABELS in
// gmaConversations.js; an unknown/not-yet-loaded Page falls back to the old "GMA Page" label.
const GMA_PAGE_BADGES = {
  '1272627559275402': { label: 'GMA Page', cls: 'badge-purple' },
  '195716644410829': { label: 'RS Pet Stop Page', cls: 'badge-success' }
};

function gmaBadgeHtml(order) {
  if (!order.is_gma_order) return '';
  // 'AI Bot' = older orders from before the bot was saved by name (supabase_bot_staff_name_vic.sql).
  const botName = order.created_by === 'AI Bot' ? 'Vic' : order.created_by;
  const fromBot = botName === 'Vic' || botName === 'Alice';
  const page = GMA_PAGE_BADGES[order.gma_page_id] || GMA_PAGE_BADGES['1272627559275402'];
  return `<span class="badge ${page.cls}" title="Created from a ${escapeHtml(page.label)} conversation (${escapeHtml(order.gma_order_no || '')})">${escapeHtml(page.label)}</span>`
    + (fromBot ? ` <span class="badge badge-neutral" title="Placed by the AI bot">${escapeHtml(botName)}</span>` : '');
}

// Production Order(s) built for this order (ProductionOrders.SourceOnlineOrderId - attachProductionOrders,
// sql/supabase_online_order_production_order_tag.sql) - per "in the online order.. can we tag the
// production order no. created?". Links to that production order in the SAME tab: the portal login is
// in sessionStorage (auth.js), which a target="_blank" link (noopener) doesn't carry over, so a new tab
// landed on the login page.
function prodOrderBadgeHtml(order) {
  return productionRequestBadgeHtml(order) + (order.production_orders || []).map((p) => `<a class="badge ${p.status === 'Finished' ? 'badge-success' : 'badge-neutral'}" href="production-orders.html?no=${encodeURIComponent(p.production_order_no)}" title="Production Order ${escapeHtml(p.production_order_no)} (${escapeHtml(p.status || '')}) was created for this order - click to open it.">${escapeHtml(p.production_order_no)}</a>`).join(' ');
}

// Branch staff asked for a build (attachProductionRequests, sql/supabase_online_order_production_request.sql).
// Only until a Production Order is linked - its own badge takes over then.
function productionRequestBadgeHtml(order) {
  const r = order.production_request;
  if (!r || (order.production_orders || []).length) return '';
  return `<span class="badge badge-warning" title="Production requested by ${escapeHtml(r.requested_by_name || r.requested_by || '-')} on ${escapeHtml(formatRequestedAt(r.requested_at))} - not enough in stock at ${escapeHtml(order.warehouse_name || 'the branch')}.">Production Requested</span> `;
}

function formatRequestedAt(ts) {
  return ts ? new Date(ts).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) : '-';
}

// Dispatcher partial release (attachReleaseSummary, sql/supabase_online_order_partial_release.sql) -
// "Released 2/5" while some units are still pending. Nothing once fully shipped.
function releaseBadgeHtml(order) {
  const r = order.release;
  if (!r || Number(r.released_qty) >= Number(r.ordered_qty)) return '';
  return `<span class="oo-released" title="Partially released in ${r.batches} batch${r.batches === 1 ? '' : 'es'} - the rest is still pending">Released ${Number(r.released_qty)}/${Number(r.ordered_qty)}</span>`;
}

function orderBadgesHtml(order) {
  return `${pickupBranchSuffixHtml(order)} ${codBadgeHtml(order)} ${otherBranchBadgeHtml(order)} ${glassBadgeHtml(order)} ${customBadgeHtml(order)} ${gmaBadgeHtml(order)} ${prodOrderBadgeHtml(order)} ${releaseBadgeHtml(order)}`;
}

// Cash on delivery (attachCod, sql/supabase_automated_order_cod.sql) - the rider collects the balance.
function codBadgeHtml(order) {
  if (!order.is_cod) return '';
  return `<span class="badge badge-warning" title="Cash on delivery - collect the balance on delivery${order.cod_set_by ? ` (marked by ${escapeHtml(order.cod_set_by)})` : ''}">COD</span>`;
}

async function attachCod(rows) {
  rows.forEach((o) => { o.is_cod = false; o.cod_set_by = null; });
  const ids = rows.filter((o) => /^AO-/i.test(String(o.order_id))).map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_cod', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_list_online_order_cod:', error.message);
    return;
  }
  const byOrder = new Map((data || []).map((r) => [String(r.order_id), r.cod_set_by]));
  rows.forEach((o) => {
    if (byOrder.has(String(o.order_id))) { o.is_cod = true; o.cod_set_by = byOrder.get(String(o.order_id)); }
  });
}

// "Assigned To" dropdown(s) - per "maybe each order can be assign a tank maker and a stand maker.
// if an order has Aquarium order assign tank maker, if stand then we can assign stand maker": one
// order can need a Tank Maker (has_aquarium_line), a Stand Maker (has_stand_line), both, or
// neither, so this renders 0-2 maker dropdowns, plus a Dispatcher dropdown on every order
// (supabase_online_order_dispatcher.sql). Each lists only the staff holding that Staff Role
// (TankMaker / StandMaker / Dispatcher) from the shared roster
// (loadProductionMembers) - change is handled by the delegated listener wired to
// .assign-maker-select in init() below (data-role tells it which column to write via
// admin_assign_online_order_maker).
const MAKER_ROLES = {
  tank: { staffRole: 'TankMaker', label: 'Tank Maker', field: 'tank_maker' },
  stand: { staffRole: 'StandMaker', label: 'Stand Maker', field: 'stand_maker' },
  dispatcher: { staffRole: 'Dispatcher', label: 'Dispatcher', field: 'dispatcher' }
};

// ---------------------------------------------------------------- Production Done (per person)
// Per "can you give them a button where they can do production done on their side.. be careful
// because an order can be assigned to multiple user/employee" - each assignee marks only their own
// part (supabase_online_order_production_done.sql). Same parts rule as the server's
// _online_order_production_roles: tank / stand for custom aquarium / stand lines, dispatcher for a
// custom order with neither, nothing for a normal order.
function neededProductionRoles(o) {
  // No has_custom_line gate: a 10mm / 12mm glass order needs a Tank Maker without a custom line
  // (supabase_online_order_thick_glass_tank_maker.sql) - has_aquarium_line already covers both.
  if (!o) return [];
  const roles = [];
  if (o.has_aquarium_line) roles.push('tank');
  if (o.has_stand_line) roles.push('stand');
  // No dispatcher part any more (the dispatcher is recorded at shipping) - a custom order with neither
  // an aquarium nor a stand has nothing to make here and follows the POS like a normal order.
  return roles;
}

function myProductionRoles(o) {
  const me = currentSession?.username;
  return neededProductionRoles(o).filter((role) => me && o[`assigned_${MAKER_ROLES[role].field}`] === me);
}

function isProductionDone(o) {
  const needed = neededProductionRoles(o);
  return needed.length > 0 && needed.every((role) => o.production_done?.[role]);
}

function isProductionOpen(o) {
  // Walk-ins are Shipped in Pancake from the start - open while their portal stage is.
  if (o?.walkin_stage) return ['To Assign', 'Assigned', 'Production Done'].includes(o.walkin_stage);
  return ['confirmed', 'submitted', 'printed', 'assigned'].includes((o?.status || '').trim().toLowerCase());
}

// After-sales rework (supabase_online_order_after_sales_rework.sql): a Shipped / Delivered / Received
// order (never Cancelled) can still be sent back, and is reopened for its maker while that rework is open.
function isClosedForReworkOnly(o) {
  return !isProductionOpen(o) && ['shipped', 'delivered', '2', 'received', '3'].includes((o?.status || '').trim().toLowerCase());
}

function hasOpenAfterSalesRework(o) {
  return isClosedForReworkOnly(o) && Object.keys(o.rework || {}).some((role) => !o.production_done?.[role]);
}

function canChangeProduction(o) {
  return isProductionOpen(o) || hasOpenAfterSalesRework(o);
}

// Status shown in the list / card: 'Production Done' once every part is done (display only - the
// real status stays Assigned until the Production Manager / POS moves it on).
function listDisplayStatus(o) {
  if (o?.walkin_stage) return o.walkin_stage;
  if (isProductionDone(o) && canChangeProduction(o)) return 'Production Done';
  const status = orderDisplayStatus(o);
  // For Delivery (sql/supabase_online_order_for_delivery_status.sql): built (To Ship) and on the
  // delivery calendar with a stop not Marked Done yet. Display only - the real status stays To Ship.
  if (o?.delivery_date && ['to ship', 'packing', 'packed'].includes(String(status).trim().toLowerCase())) return 'For Delivery';
  return status;
}

// How many days a scheduled order that isn't built yet gets flagged before its delivery date.
const DELIVERY_NOT_BUILT_WARN_DAYS = 2;

// Delivery tag shown beside the status on every order that's on the delivery calendar
// (delivery_date / delivery_route from admin_list_online_orders - its next stop not Marked Done).
// The status keeps showing production; the tag shows when it goes out. Red when the date is close
// (or past) and the order is still in production, or when the date has passed.
function deliveryTagHtml(o) {
  if (!o?.delivery_date) return '';
  const [y, m, d] = String(o.delivery_date).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return '';
  const due = new Date(y, m - 1, d);
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
  today.setHours(0, 0, 0, 0);
  const days = Math.round((due - today) / 86400000);
  const label = due.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const status = String(listDisplayStatus(o) || '').trim().toLowerCase();
  const notBuilt = ['confirmed', 'assigned', 'to assign', 'printed'].includes(status);
  const warn = (notBuilt && days <= DELIVERY_NOT_BUILT_WARN_DAYS) || days < 0;
  const suffix = notBuilt && warn ? ' – not built' : days < 0 ? ' – overdue' : '';
  const route = o.delivery_route ? ` · ${o.delivery_route}` : '';
  const title = `On the delivery calendar for ${label}${route}${notBuilt ? ' - still in production' : ''}`;
  return ` <span class="oo-deliv-tag${warn ? ' warn' : ''}" title="${escapeHtml(title)}">${warn ? '&#9888;' : '&#128197;'} ${escapeHtml(label + route + suffix)}</span>`;
}

// Open "send back for rework" notes (supabase_online_order_production_rework.sql) - one per part,
// until that part is marked done again.
async function attachRework(rows, ids) {
  const [, { data, error }] = await Promise.all([
    attachReworkCounts(rows, ids),
    supabaseClient.rpc('staff_get_online_order_rework', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_ids: ids
    })
  ]);
  if (error) {
    console.error('staff_get_online_order_rework failed:', error);
    return;
  }
  const byOrder = new Map(rows.map((o) => [String(o.order_id), o]));
  (data || []).forEach((w) => {
    const o = byOrder.get(String(w.order_id));
    if (o) o.rework[w.role] = w;
  });
}

// How many times each order was sent back (supabase_online_order_rework_history.sql) - one Send
// Back click counts once however many parts it covered.
async function attachReworkCounts(rows, ids) {
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_rework_counts', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.error('staff_get_online_order_rework_counts failed:', error);
    return;
  }
  const byOrder = new Map(rows.map((o) => [String(o.order_id), o]));
  (data || []).forEach((c) => {
    const o = byOrder.get(String(c.order_id));
    if (o) o.rework_count = c.send_back_count;
  });
}

function reworkCountBadgeHtml(o) {
  const n = Number(o.rework_count) || 0;
  if (!n) return '';
  return ` <span class="oo-rework-count" title="Sent back for rework ${n} time${n === 1 ? '' : 's'}">&#8634; ${n}</span>`;
}

// Order card: every send-back of this order, newest first.
async function loadOrderCardReworkHistory(orderId) {
  const tab = document.getElementById('orderCardReworkTab');
  const o = findFlatOrder(orderId);
  const n = Number(o?.rework_count) || 0;
  tab.classList.toggle('hidden', !n);
  if (!n) return;
  document.getElementById('orderCardReworkSummary').textContent = `Sent back ${n} time${n === 1 ? '' : 's'}`;
  const body = document.getElementById('ocReworkBody');
  body.innerHTML = '<tr><td colspan="5" class="cell-msg">Loading...</td></tr>';
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_rework_history', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  if (openCardOrderId !== String(orderId)) return;
  if (error) {
    body.innerHTML = `<tr><td colspan="5" class="cell-msg error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }
  const fmt = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  body.innerHTML = (data || []).map((r) => `
    <tr>
      <td>${escapeHtml(fmt(r.sent_back_at))}<small class="oo-rh-sub">by ${escapeHtml(r.sent_back_by_name || '')}</small></td>
      <td>${escapeHtml(MAKER_ROLES[r.role]?.label || r.role)}</td>
      <td>${escapeHtml(r.reason || '')}</td>
      <td>${escapeHtml(r.prev_done_by_name || '')}<small class="oo-rh-sub">${escapeHtml(fmt(r.prev_done_at))}</small></td>
      <td>${r.fixed_at
        ? `<span class="oo-done">&#10003; Fixed</span><small class="oo-rh-sub">${escapeHtml(r.fixed_by_name || '')} · ${escapeHtml(fmt(r.fixed_at))}</small>`
        : '<span class="oo-rework">&#8634; Open</span>'}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="cell-msg">No send-backs.</td></tr>';
}

function reworkNoteText(o) {
  return Object.entries(o.rework || {})
    .map(([role, w]) => `${MAKER_ROLES[role].label}: ${w.reason}`)
    .join(' · ');
}

function productionDoneTickHtml(o, role) {
  const w = o.rework?.[role];
  if (w && !o.production_done?.[role]) {
    return ` <span class="oo-rework" title="Sent back by ${escapeHtml(w.sent_back_by_name || w.sent_back_by)}: ${escapeHtml(w.reason)}">&#8634; Rework</span>`;
  }
  const d = o.production_done?.[role];
  if (!d) return '';
  const when = d.done_at ? new Date(d.done_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  return ` <span class="oo-done" title="Production done by ${escapeHtml(d.done_by_name || d.done_by)}${when ? ' · ' + when : ''}">&#10003; Done</span>`;
}

async function attachProductionDone(rows) {
  const ids = rows.filter((o) => neededProductionRoles(o).length).map((o) => String(o.order_id));
  rows.forEach((o) => { o.production_done = {}; o.rework = {}; });
  if (!ids.length) return;
  const [, { data, error }] = await Promise.all([
    attachRework(rows, ids),
    supabaseClient.rpc('staff_get_online_order_production_done', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_ids: ids
    })
  ]);
  if (error) {
    console.error('staff_get_online_order_production_done failed:', error);
    return;
  }
  const byOrder = new Map(rows.map((o) => [String(o.order_id), o]));
  (data || []).forEach((d) => {
    const o = byOrder.get(String(d.order_id));
    if (o) o.production_done[d.role] = d;
  });
}

// Sets both Production Done buttons (list + card) for an order: hidden for non-makers, "Undo" once
// all of this user's parts are done, disabled when they have no part or the order has moved on.
function updateProductionDoneButton(btnId, o) {
  const btn = document.getElementById(btnId);
  if (!currentSession?.isOrderMaker) { btn.classList.add('hidden'); return; }
  const mine = o ? myProductionRoles(o) : [];
  // Maker focus: hidden only when the maker has no part on this order (e.g. a dispatcher's To Ship
  // order shows Mark Shipped instead). With a part, it always shows - disabled with the reason in its
  // label when production can't change - per "in the maker view.. i want them to be able to click
  // production done as well.. right now i cannot see production done button".
  btn.classList.toggle('hidden', isMakerFocus() && !mine.length);
  const allMineDone = mine.length > 0 && mine.every((role) => o.production_done?.[role]);
  const locked = !!o && mine.length > 0 && !canChangeProduction(o);
  // Phones have no tooltips - the maker view says why on the button itself.
  btn.querySelector('.pd-label').textContent = (allMineDone ? 'Undo Production Done' : 'Production Done')
    + (locked && isMakerFocus() ? ` (order is ${listDisplayStatus(o) || o.status})` : '');
  btn.classList.toggle('is-undo', allMineDone);
  btn.disabled = !mine.length || !canChangeProduction(o);
  btn.title = !o ? 'Select an order'
    : !mine.length ? 'You are not assigned to a production part of this order'
    : !canChangeProduction(o) ? `This order is already ${o.status}`
    : `Your part: ${mine.map((r) => MAKER_ROLES[r].label).join(' + ')}`;
}

// Phone view of My Assignments - see #myAssignmentCards in online-orders.html. Rendered on every
// My Assignments load; CSS decides whether it or the grid shows.
// Est. Delivery for makers - per "in the mobile show the estimated delivery date": a friendly date plus
// how long is left, e.g. "Mon, Oct 5 · in 7 days" / "Overdue 2 days". Dates are Manila calendar days.
function etaHtml(dateStr) {
  if (!dateStr) return '<span class="oo-eta none">Not set</span>';
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return `<span class="oo-eta">${escapeHtml(dateStr)}</span>`;
  const due = new Date(y, m - 1, d);
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
  today.setHours(0, 0, 0, 0);
  const days = Math.round((due - today) / 86400000);
  const label = due.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) });
  const left = days < 0 ? `Overdue ${-days} day${days === -1 ? '' : 's'}`
    : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`;
  const tone = days < 0 ? 'late' : days <= 1 ? 'soon' : '';
  return `<span class="oo-eta ${tone}"><b>${escapeHtml(label)}</b> <i>${escapeHtml(left)}</i></span>`;
}

function renderMyAssignmentCards(rows) {
  const box = document.getElementById('myAssignmentCards');
  if (!rows.length) {
    box.innerHTML = '<div class="oo-mc-empty">Nothing to do right now - no open work is assigned to you.</div>';
    return;
  }
  const me = currentSession.username;
  box.innerHTML = rows.map((o) => {
    const status = listDisplayStatus(o);
    const mine = myProductionRoles(o);
    const allMineDone = mine.length > 0 && mine.every((role) => o.production_done?.[role]);
    const canChange = canChangeProduction(o);
    const partChips = neededProductionRoles(o).map((role) => {
      const field = MAKER_ROLES[role].field;
      const who = o[`assigned_${field}_name`] || o[`assigned_${field}`];
      const done = !!o.production_done?.[role];
      const rework = !done && !!o.rework?.[role];
      const isMe = o[`assigned_${field}`] === me;
      return `<span class="oo-mc-part${done ? ' done' : ''}${rework ? ' rework' : ''}${isMe ? ' me' : ''}">
        <b>${escapeHtml(MAKER_ROLES[role].label)}</b> ${isMe ? 'You' : escapeHtml(who || 'Not assigned')}
        <i>${done ? '&#10003; Done' : rework ? '&#8634; Rework' : 'To do'}</i></span>`;
    }).join('');
    // Dispatcher is only known once someone has shipped it (recorded by Mark Shipped).
    const dispatcher = !o.assigned_dispatcher ? ''
      : `<div class="oo-mc-line"><span>Dispatcher</span>${o.assigned_dispatcher === me ? 'You' : escapeHtml(o.assigned_dispatcher_name || o.assigned_dispatcher)}</div>`;
    // The assigned Dispatcher marks a To Ship order Shipped once it's delivered; otherwise the
    // maker's Production Done (hidden once the order has moved on).
    const pdBtn = canMarkShipped(o)
      ? `<button type="button" class="oo-mc-btn primary" data-shipped-order="${escapeHtml(o.order_id)}">&#128666; ${o.release ? 'Release Remaining' : 'Release / Ship'}</button>`
      : mine.length && canChange ? `<button type="button" class="oo-mc-btn ${allMineDone ? 'undo' : 'primary'}" data-pd-order="${escapeHtml(o.order_id)}">
        ${allMineDone ? 'Undo Production Done' : '&#10003; Production Done'}</button>`
      // Their part, but production is closed - shown greyed out with the reason rather than hidden.
      : mine.length ? `<button type="button" class="oo-mc-btn" disabled>Production Done (order is ${escapeHtml(status)})</button>` : '';
    return `
      <article class="oo-mc is-clickable" data-order-id="${escapeHtml(o.order_id)}" data-open-order="${escapeHtml(o.order_id)}" role="button" tabindex="0" aria-label="Open order ${escapeHtml(o.order_id)}">
        <header class="oo-mc-head">
          <span class="oo-mc-id">#${escapeHtml(o.order_id)}</span>
          <span class="oo-mc-status ${status === 'Production Done' ? 'done' : ''}">${escapeHtml(status)}</span>${reworkCountBadgeHtml(o)}${deliveryTagHtml(o)} ${prodOrderBadgeHtml(o)} ${releaseBadgeHtml(o)}
          <span class="oo-mc-chevron" aria-hidden="true">&rsaquo;</span>
        </header>
        <div class="oo-mc-customer">${escapeHtml(o.customer_name || '')}</div>
        ${o.received_at_shop ? `<div class="oo-mc-line"><span>Walk-in</span>${escapeHtml(o.walkin_customer_phone || 'No contact no.')}</div>` : ''}
        <div class="oo-mc-line oo-mc-eta"><span>Est. Delivery</span>${etaHtml(o.estimated_delivery_date)}</div>
        <div class="oo-mc-line"><span>Handover</span>${o.for_delivery ? 'Delivery' : 'Pickup'}</div>
        <div class="oo-mc-line"><span>Branch</span>${escapeHtml(o.warehouse_name || o.location_id || '-')} ${glassBadgeHtml(o)}${pickupBranchSuffixHtml(o)}</div>
        ${dispatcher}
        <div class="oo-mc-parts">${partChips}</div>
        ${reworkNoteText(o) ? `<div class="oo-mc-rework"><b>Sent back for rework</b> ${escapeHtml(reworkNoteText(o))}</div>` : ''}
        ${o.note_print ? `<div class="oo-mc-note">${escapeHtml(o.note_print)}</div>` : ''}
        ${posNoteListHtml(o) ? `<div class="oo-mc-note"><b>POS:</b> ${posNoteListHtml(o)}</div>` : ''}
        ${pdBtn ? `<div class="oo-mc-actions">${pdBtn}</div>` : ''}
      </article>`;
  }).join('');
}

// Restock Production Orders (production-orders.html, supabase_production_orders.sql) the user is a
// Tank / Stand Maker on, whose part isn't done yet - shown under My Assignments on every width.
// Each card opens the order on the Production Orders page, where the maker marks it done.
async function loadMyProductionOrderCards() {
  const box = document.getElementById('myProductionOrderCards');
  if (!box) return;
  if (!myAssignmentsOnly || !currentSession.isOrderMaker) {
    box.classList.add('hidden');
    return;
  }
  const me = currentSession.username;
  const { data, error } = await supabaseClient.rpc('staff_list_production_orders', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_search: null,
    p_status: 'Released',
    p_assigned_to_me: true,
    p_page: 1,
    p_page_size: 50
  });
  // Quietly skipped until supabase_production_orders.sql has been run.
  if (error) { console.warn('staff_list_production_orders:', error.message); box.classList.add('hidden'); return; }
  const myOpenParts = (o) => ['tank', 'stand'].filter((p) => o[`${p}_maker`] === me && o[`needs_${p}`] && !o[`${p}_done_at`]);
  const open = (data || []).filter((o) => myOpenParts(o).length);
  myProductionOrderCount = open.length;
  setMyAssignmentsCount(null);
  if (!myAssignmentsOnly || !open.length) { box.classList.add('hidden'); return; }
  // Production work waiting - drop the "Nothing to do right now" line the online-order list left.
  document.querySelectorAll('#myAssignmentCards .oo-mc-empty, #orderTableBody .cell-msg').forEach((el) => {
    el.textContent = 'No online orders assigned to you - see your Production Orders below.';
  });

  // Per "i want the maker to see only the lines of what needs to be done together with the color
  // variant, Qty, and the button production done.. same as the online orders": each card lists just
  // this maker's part of the order (Tank or Stand lines), with a big Production Done button.
  const linesByOrder = new Map();
  const reworkByOrder = new Map();
  await Promise.all(open.map(async (o) => {
    const { data: lines, error: linesError } = await supabaseClient.rpc('staff_list_production_order_lines', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_no: o.order_no
    });
    linesByOrder.set(o.order_no, linesError ? null : (lines || []));
    // Undone Production Done = rework (supabase_production_order_rework.sql) - none until it's run.
    const { data: rework } = await supabaseClient.rpc('staff_list_production_order_rework', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_no: o.order_no
    });
    reworkByOrder.set(o.order_no, (rework || []).filter((r) => !r.fixed_at));
  }));
  if (!myAssignmentsOnly) { box.classList.add('hidden'); return; }

  prodCardData.clear();
  box.innerHTML = `<h3 class="oo-prod-cards-title">Production Orders (restock)</h3>` + open.map((o) => {
    const parts = myOpenParts(o);
    const lines = linesByOrder.get(o.order_no);
    const mine = (lines || []).filter((l) => parts.includes(l.part) && Number(l.quantity) > Number(l.qty_output || 0));
    const total = mine.reduce((n, l) => n + Number(l.quantity) - Number(l.qty_output || 0), 0);
    const partLabel = parts.map((p) => (p === 'tank' ? 'Tank Maker' : 'Stand Maker')).join(' + ');
    const rework = (reworkByOrder.get(o.order_no) || []).filter((r) => parts.includes(r.part));
    prodCardData.set(o.order_no, { o, lines: lines === null ? null : mine, partLabel, rework });
    return `
      <article class="oo-mc oo-prod-mc is-clickable" data-prod-no="${escapeHtml(o.order_no)}" data-prod-parts="${escapeHtml(parts.join(','))}" role="button" tabindex="0" aria-label="Open production order ${escapeHtml(o.order_no)}">
        <header class="oo-mc-head">
          <span class="oo-mc-id">${escapeHtml(o.order_no)}</span>
          <span class="oo-mc-status">${escapeHtml(partLabel)}</span>${rework.length ? '<span class="oo-rework">&#8634; Rework</span>' : ''}
          <span class="oo-mc-chevron" aria-hidden="true">&rsaquo;</span>
        </header>
        ${rework.map((r) => `<div class="oo-mc-rework"><b>Sent back for rework</b> ${escapeHtml(r.reason || '')}</div>`).join('')}
        ${o.description ? `<div class="oo-mc-customer">${escapeHtml(o.description)}</div>` : ''}
        <div class="oo-mc-line oo-mc-eta"><span>Due</span>${etaHtml(o.due_date)}</div>
        <div class="oo-mc-line"><span>Branch</span>${escapeHtml(o.warehouse_name || '')}</div>
        ${lines === null
          ? '<div class="oo-mc-note">Could not load the lines - open the order to see them.</div>'
          : `<table class="oo-prod-lines">
              <thead><tr><th>Build</th><th>Color</th><th class="num">Qty</th></tr></thead>
              <tbody>${mine.map((l) => {
                const colour = prodLineColour(l);
                return `<tr>
                  <td>${escapeHtml(prodLineName(l))}</td>
                  <td>${colour ? `<span class="oo-prod-colour ${colour.toLowerCase()}"><i></i>${escapeHtml(colour)}</span>` : `<span class="oo-prod-variant">${escapeHtml(l.variant_name && !l.variant_name.startsWith(l.item_code) ? l.variant_name : '-')}</span>`}</td>
                  <td class="num"><b>${formatProdQty(Number(l.quantity) - Number(l.qty_output || 0))}</b></td>
                </tr>`;
              }).join('') || '<tr><td colspan="3" class="oo-prod-none">Nothing left to build.</td></tr>'}</tbody>
              ${mine.length > 1 ? `<tfoot><tr><td colspan="2">Total</td><td class="num"><b>${formatProdQty(total)}</b></td></tr></tfoot>` : ''}
            </table>`}
        ${o.notes ? `<div class="oo-mc-note">${escapeHtml(o.notes)}</div>` : ''}
        <div class="oo-mc-actions">
          <button type="button" class="oo-mc-btn primary" data-prod-done="${escapeHtml(o.order_no)}">&#10003; Production Done</button>
        </div>
      </article>`;
  }).join('');
  box.classList.remove('hidden');

  if (!box.dataset.wired) {
    box.dataset.wired = '1';
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-prod-done]');
      if (btn) { handleProdOrderDoneClick(btn); return; }
      // Per "Production order cannot open the card" - the whole card opens its lines, same as the
      // online order cards above.
      const card = event.target.closest('.oo-prod-mc[data-prod-no]');
      if (card) openProdOrderCard(card.dataset.prodNo);
    });
    box.addEventListener('keydown', (event) => {
      const card = event.target.closest('.oo-prod-mc[data-prod-no]');
      if (!card || event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      openProdOrderCard(card.dataset.prodNo);
    });
  }
}

// Production Order card for a maker (#prodOrderCardModal): Item / Description / SKU / Qty left to
// build for each of their lines, plus Production Done. Built from what loadMyProductionOrderCards
// already fetched - no extra calls.
const prodCardData = new Map();
let openProdCardNo = null;

function openProdOrderCard(orderNo) {
  const entry = prodCardData.get(orderNo);
  if (!entry) return;
  const { o, lines, partLabel, rework } = entry;
  openProdCardNo = orderNo;
  document.getElementById('prodCardTitle').textContent = orderNo;
  document.getElementById('prodCardPart').textContent = partLabel;
  document.getElementById('prodCardSummary').innerHTML = `
    ${o.description ? `<div class="oc-ms-row"><span>Order</span>${escapeHtml(o.description)}</div>` : ''}
    <div class="oc-ms-row"><span>Due</span>${etaHtml(o.due_date)}</div>
    <div class="oc-ms-row"><span>Branch</span>${escapeHtml(o.warehouse_name || '-')}</div>
    <div class="oc-ms-row"><span>Your part</span>${escapeHtml(partLabel)}</div>
    ${o.notes ? `<div class="oo-mc-note">${escapeHtml(o.notes)}</div>` : ''}
    ${rework.map((r) => `<div class="oo-mc-rework"><b>Sent back for rework</b> ${escapeHtml(r.reason || '')}</div>`).join('')}`;
  document.getElementById('prodCardLines').innerHTML = lines === null
    ? '<div class="oo-mc-empty">Could not load the lines - close and refresh the page.</div>'
    : lines.map((l) => {
      const colour = prodLineColour(l);
      return makerLineCardHtml({
        item: prodLineName(l),
        description: l.description,
        sku: l.sku || l.item_code,
        qty: formatProdQty(Number(l.quantity) - Number(l.qty_output || 0)),
        tag: colour ? `<span class="oo-prod-colour ${colour.toLowerCase()}"><i></i>${escapeHtml(colour)}</span>` : ''
      });
    }).join('') || '<div class="oo-mc-empty">Nothing left to build.</div>';
  document.getElementById('prodCardModal').classList.remove('hidden');
}

function closeProdOrderCard() {
  openProdCardNo = null;
  document.getElementById('prodCardModal').classList.add('hidden');
}

function wireProdOrderCard() {
  document.getElementById('closeProdCardBtn').addEventListener('click', closeProdOrderCard);
  document.getElementById('prodCardDoneBtn').addEventListener('click', async (e) => {
    if (!openProdCardNo) return;
    const card = document.querySelector(`#myProductionOrderCards [data-prod-no="${CSS.escape(openProdCardNo)}"] [data-prod-done]`);
    if (!card) return;
    if (await handleProdOrderDoneClick(card)) closeProdOrderCard();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.getElementById('prodCardModal').classList.contains('hidden')) return;
    if (!document.getElementById('confirmActionDialog').classList.contains('hidden')) return;
    closeProdOrderCard();
  });
}

// Same colour rule as the Production Orders page (supabase_production_variant_colour.sql's colour,
// else black|BLK / clear|CLR in the variant or description).
function prodLineColour(l) {
  if (l.colour) return l.colour;
  for (const t of [l.variant_name, l.description]) {
    if (/black|\bblk\b/i.test(t || '')) return 'Black';
    if (/clear|\bclr\b/i.test(t || '')) return 'Clear';
  }
  return null;
}

// The item's plain name - not the generated "name - Black - variant" description.
function prodLineName(l) {
  const desc = (l.description || '').trim();
  const name = (l.item_name || '').trim();
  if (name && (!desc || desc.toLowerCase().startsWith(name.toLowerCase()))) return name;
  return desc || l.item_code || '';
}

function formatProdQty(n) {
  return Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 4 });
}

async function handleProdOrderDoneClick(btn) {
  const card = btn.closest('[data-prod-no]');
  const orderNo = card.dataset.prodNo;
  const parts = card.dataset.prodParts.split(',').filter(Boolean);
  const partText = parts.map((p) => (p === 'tank' ? 'tank' : 'stand')).join(' and ');
  const ok = await confirmWithPhoto({
    caption: 'PRODUCTION DONE',
    title: orderNo,
    message: `Is your part (${partText}) completely finished?\n\nTake a photo of the finished ${partText} first. The order will leave your list.`,
    confirmLabel: 'Yes, Production Done',
    tone: 'is-done',
    refId: orderNo,
    label: `Production Done (${partText})`
  });
  if (!ok) return false;

  btn.disabled = true;
  for (const part of parts) {
    const { error } = await supabaseClient.rpc('staff_set_production_order_part_done', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_no: orderNo,
      p_part: part,
      p_done: true
    });
    if (error) {
      btn.disabled = false;
      window.alert(`Could not mark ${orderNo} Production Done: ${error.message}`);
      return false;
    }
  }
  loadMyProductionOrderCards();
  return true;
}

function wireMyAssignmentCards() {
  document.getElementById('myAssignmentCards').addEventListener('click', (event) => {
    const pd = event.target.closest('[data-pd-order]');
    if (pd) { handleProductionDoneClick(pd.dataset.pdOrder, pd); return; }
    const shipped = event.target.closest('[data-shipped-order]');
    if (shipped) { markOrderShipped(shipped.dataset.shippedOrder, shipped); return; }
    // The whole card opens the order (per "allow the user to click the card to open the details
    // instead of the open button") - the action buttons above are handled first and return.
    const open = event.target.closest('[data-open-order]');
    if (open) {
      event.preventDefault();
      selectedOrderId = open.dataset.openOrder;
      openOrderCard(open.dataset.openOrder);
    }
  });
  document.getElementById('myAssignmentCards').addEventListener('keydown', (event) => {
    const card = event.target.closest('.oo-mc.is-clickable');
    if (!card || event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    selectedOrderId = card.dataset.openOrder;
    openOrderCard(card.dataset.openOrder);
  });
}

// ---------------------------------------------------------------- Next step (status-based)
// Per "once the order is in production done status.. should we add a button there 'Ready to ship'
// ... i want the button to change base on the status" - one Production Manager / Super User button
// whose label follows the custom order's stage:
//   Confirmed / Printed, not fully assigned  -> Assign        (opens the Assign popup)
//   Assigned, parts still being made         -> In Production 1/2 (disabled, shows progress)
//   Production Done (every part done)        -> Ready to Ship (To Ship in the portal + Pancake,
//                                               asks to message the customer - handleToShipClick)
//   To Ship (any order, custom or normal)    -> Mark Shipped (Pancake status 2 + portal 'Shipped',
//                                               admin_mark_online_order_shipped - no customer message)
// Other normal-order stages and anything already Shipped get no button (the POS carries on as before).
function isToShipOrder(o) {
  return ['to ship', 'packing', 'packed'].includes((o?.status || '').trim().toLowerCase());
}

// Per "i want that dispatcher assigned to mark it as shipped" - the Production Manager / Super User
// on any To Ship order, or the order's own assigned Dispatcher (admin_mark_online_order_shipped
// checks the same server-side).
function canMarkShipped(o) {
  if (!isToShipOrder(o)) return false;
  // Any Dispatcher - they're recorded as the order's dispatcher when they mark it Shipped.
  return canAssignOrders() || (currentSession?.staffRoles || []).includes('Dispatcher');
}

// ---- Stock tank / stand / sump orders - per "if the orders is tank / stand or sump can we check the
// serials if there are no serials available is it possible we can assign the order? then if there is an
// serial can we to-ship the order directly?" (supabase_online_order_stock_ship.sql). For an order whose
// serial-tracked lines are STOCK items (no custom line), counted at the order's own branch:
//   every unit has an In Stock serial           -> Ready to Ship now (pick the serials, To Ship)
//   some don't, no build yet                    -> Assign: creates a Production Order for the missing
//                                                  units with the chosen makers, linked to this order
//   that Production Order is Open / Released    -> "In Production PRD-..." (opens it)
// Loaded per selected / opened order and cached until the list reloads.
const stockStatusCache = new Map(); // order_id -> row of staff_get_online_order_stock_status, or 'loading'
const shipFromStockOrderIds = new Set();
const storeManagerShipOrderIds = new Set(); // To Ship by a Store Manager - see handleToShipClick
const portalShipOrderIds = new Set(); // To Ship of a portal-only order - see handleToShipClick

// Portal-only order: an AI bot order confirmed straight into Online Orders, with no Pancake order and
// no POS (sql/supabase_bot_orders_portal_confirm.sql). Their Order ID is the AO number; Pancake IDs are
// numeric. They never get a POS "Print", so To Ship is allowed from Confirmed (admin_portal_order_to_ship).
function isPortalOnlyOrder(o) {
  return /^AO-/i.test(String(o?.order_id || ''));
}
let shipSerialWarehouse = null; // order's branch while picking serials for a ship-from-stock order
// Serials RESERVED for the order being shipped (sql/supabase_serial_order_reservation.sql) - pre-filled in
// the picker, and the only reserved ones its search offers. Link = OrderID, or 'ADV-<TransactionNo>'.
let shipReservedLink = null;
let shipReservedSerials = [];

function stockStatusFor(o) {
  const s = o ? stockStatusCache.get(String(o.order_id)) : null;
  return s && s !== 'loading' ? s : null;
}

// 'assigned' too: a stock build moves the order to Assigned (supabase_online_order_stock_build_assigned.sql)
// and it still needs this check for In Production / Ready to Ship.
function isStockCheckCandidate(o) {
  if (!o || !(canAssignOrders() || canRequestProduction(o)) || neededProductionRoles(o).length) return false;
  return ['confirmed', 'submitted', 'printed', 'assigned'].includes((o.status || '').trim().toLowerCase());
}

// Request Production (sql/supabase_online_order_production_request.sql): branch staff who can't build
// themselves ask the Production Manager to. Their own branch's online orders only (server checks too).
function canRequestProduction(o) {
  if (!o || o.received_at_shop || canAssignOrders() || myAssignmentsOnly || isOrderMakerOnly(currentSession)) return false;
  return !currentSession.warehouseName || (o.warehouse_name || '') === currentSession.warehouseName;
}

// Next step for branch staff on a stock order that's short at their branch.
function nextStepForRequest(o) {
  if (!canRequestProduction(o) || neededProductionRoles(o).length) return null;
  const s = stockStatusFor(o);
  if (!s || s.has_custom_line || s.set_pending || !s.needs_serial || s.all_available) return null;
  if (s.production_order_no && ['Open', 'Released'].includes(s.production_order_status)) {
    return { action: 'none', label: `In Production ${s.production_order_no}`, icon: 'ico-done', disabled: true, title: `Being built on ${s.production_order_no} (${s.production_order_status}). It can ship once its output is posted.\n${stockLinesSummary(s)}` };
  }
  const r = o.production_request;
  if (r) {
    return { action: 'cancel-request', label: 'Production Requested', icon: 'ico-done', title: `Requested by ${r.requested_by_name || r.requested_by || '-'} on ${formatRequestedAt(r.requested_at)} - waiting for the Production Manager to assign makers. Click to cancel the request.\n${stockLinesSummary(s)}` };
  }
  return { action: 'request-prod', label: 'Request Production', icon: 'ico-assign', title: `Not enough in stock at ${s.warehouse_name || 'this branch'} - ask the Production Manager to build the missing units.\n${stockLinesSummary(s)}` };
}

// One stock-status call for a whole card list (Online Order Staff), so every card can show its Ready to
// Ship / Request Production button straight away instead of one lookup per order.
async function prefetchStockStatus(rows) {
  const ids = rows.filter(isStockCheckCandidate).map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_stock_status', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_get_online_order_stock_status:', error.message);
    return;
  }
  const byId = new Map((data || []).map((r) => [String(r.order_id), r]));
  // Only orders the check actually returned - a missing one stays unknown (no button), never "no serials".
  ids.forEach((id) => { if (byId.has(id)) stockStatusCache.set(id, byId.get(id)); });
}

async function ensureStockStatus(o) {
  if (!isStockCheckCandidate(o)) return;
  const key = String(o.order_id);
  if (stockStatusCache.has(key)) return;
  stockStatusCache.set(key, 'loading');
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_stock_status', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: [key]
  });
  if (error) {
    // Quietly nothing until supabase_online_order_stock_ship.sql is run.
    console.warn('staff_get_online_order_stock_status:', error.message);
    stockStatusCache.delete(key);
    return;
  }
  stockStatusCache.set(key, (data || [])[0] || { order_id: key, needs_serial: false });
  if (String(selectedOrderId) === key) updateOrderActionState();
  if (String(openCardOrderId) === key) updateNextStepButton('cardNextStepBtn', o);
}

// Same as stockLinesSummary, as HTML with the SKU in bold so the picker notices it (sku from
// supabase_online_order_stock_status_sku.sql; Item Code until that's run).
function stockLinesHtml(s) {
  return (s?.lines || []).map((l) => `${escapeHtml(l.description || l.item_code)} - SKU <b>${escapeHtml(l.sku || l.item_code || '-')}</b>: ${l.available}/${l.needed} in stock${reservedNote(l)}`).join('\n');
}

function stockLinesSummary(s) {
  return (s?.lines || []).map((l) => `${l.description || l.item_code}${l.variant_name ? ` (${l.variant_name})` : ''}: ${l.available}/${l.needed} in stock${reservedNote(l)}`).join('\n');
}

// Units RESERVED for this order count as its stock (sql/supabase_serial_order_reservation.sql).
function reservedNote(l) {
  return Number(l.reserved) > 0 ? ` (${l.reserved} reserved for this order)` : '';
}

function reservedSerialBadge(s) {
  return s.status === 'RESERVED' ? ' <span class="badge badge-warning" title="Held for this order - nobody else can pick it">Reserved</span>' : '';
}

function nextStepForStock(o) {
  const s = stockStatusFor(o);
  if (!s || s.has_custom_line) return null;
  // SET orders (supabase_online_order_stock_status_set.sql): Assemble first - staff pick the package's
  // parts (variant / sealant colour / qty) and they're added to the order. After that the parts are real
  // order lines and the normal stock check below gives Ready to Ship or Assign (build the short ones).
  if (s.set_pending) {
    return { action: 'set-assemble', label: 'Assemble', icon: 'ico-assign', title: s.set_unmapped
      ? 'SET order - pick its package and the parts that go into it (adds them to the order).'
      : `SET order - choose the parts that go into it (adds them to the order).\n${stockLinesSummary(s)}` };
  }
  // Assembled SET with no production part (nothing serial-tracked) - nothing to count, ship it.
  if (s.has_set_line && !s.needs_serial) {
    return { action: 'ship-stock', label: 'Ready to Ship', icon: 'ico-ship', title: 'SET order, assembled - move it to To Ship.' };
  }
  if (!s.needs_serial) return null;
  if (s.all_available) {
    return { action: 'ship-stock', label: 'Ready to Ship', icon: 'ico-ship', title: `In stock at ${s.warehouse_name || 'this branch'} - pick the serial(s) and move it to To Ship.\n${stockLinesSummary(s)}` };
  }
  // Being built but not Assigned yet - the status update to Pancake failed, or it was linked before
  // stock builds moved the order to Assigned. Retries just that (and the customer message).
  if (s.production_order_no && ['Open', 'Released'].includes(s.production_order_status)
      && (o.status || '').trim().toLowerCase() !== 'assigned') {
    return { action: 'stock-assigned', label: 'Set Assigned', icon: 'ico-assign', title: `Being built on ${s.production_order_no}, but the order isn't Assigned yet. Moves it to Assigned and sends the customer the "in production" message.` };
  }
  if (s.production_order_no && ['Open', 'Released'].includes(s.production_order_status)) {
    return { action: 'open-prod', label: `In Production ${s.production_order_no}`, icon: 'ico-done', title: `Being built on ${s.production_order_no} (${s.production_order_status}). It can ship once its output is posted.\n${stockLinesSummary(s)}` };
  }
  const r = o.production_request;
  const requested = r ? `\nProduction requested by ${r.requested_by_name || r.requested_by || '-'} on ${formatRequestedAt(r.requested_at)}.` : '';
  return { action: 'build', label: 'Assign', icon: 'ico-assign', title: `Not enough in stock at ${s.warehouse_name || 'this branch'} - assign makers to build the missing units (creates a Production Order).${requested}\n${stockLinesSummary(s)}` };
}

// Request Production / cancel it (branch staff - nextStepForRequest). The Production Manager and
// All-Branch Fabrication users get a push and then see the order from any branch.
async function handleProductionRequestClick(o, btn) {
  const cancel = btn.dataset.action === 'cancel-request';
  const s = stockStatusFor(o);
  const ok = await confirmAction({
    caption: cancel ? 'CANCEL PRODUCTION REQUEST' : 'REQUEST PRODUCTION',
    title: orderLabel(o),
    messageHtml: cancel
      ? 'Cancel the production request for this order?\n\nThe Production Manager will no longer see it as requested.'
      : `Not enough in stock at <b>${escapeHtml(s?.warehouse_name || 'this branch')}</b>:\n${stockLinesHtml(s)}\n\nAsk the Production Manager to build the missing units? They get a notification and assign the makers.`,
    confirmLabel: cancel ? 'Yes, Cancel Request' : 'Yes, Request Production',
    tone: cancel ? 'is-undo' : ''
  });
  if (!ok) return;
  btn.disabled = true;
  const creds = { p_admin_username: currentSession.username, p_admin_password: currentSession.password, p_order_id: String(o.order_id) };
  const { data, error } = await supabaseClient.rpc(cancel ? 'staff_cancel_online_order_production_request' : 'staff_request_online_order_production', creds);
  btn.disabled = false;
  if (error) {
    alert(error.code === 'PGRST202' ? 'Request Production needs sql/supabase_online_order_production_request.sql to be run first.' : error.message);
    return;
  }
  stockStatusCache.delete(String(o.order_id));
  await refreshCurrentOrders();
  refreshOpenOrderCardHeader();
  if (String(selectedOrderId) === String(o.order_id)) updateOrderActionState();
  alert(cancel ? `Production request for order ${o.order_id} cancelled.` : (data || 'Production requested.'));
}

// "Assign" for a stock order with missing units: a Production Order for just the shortfall, with the
// makers picked here, linked to the online order, Released so the makers see it right away.
async function openStockBuildDialog(o) {
  const s = stockStatusFor(o);
  if (!s) return;
  const missing = (s.lines || []).filter((l) => l.available < l.needed)
    .map((l) => ({ ...l, qty: l.needed - l.available, part: /(stand(?!ard)|top[\s_-]*cover)/i.test(`${l.description || ''} ${l.item_code || ''}`) ? 'stand' : 'tank' }));
  if (!missing.length) return;
  // A SET part whose package line has several variants and no default can't be built - which variant?
  const noVariant = missing.filter((m) => m.choose_variant);
  if (noVariant.length) {
    alert(`Can't build ${noVariant.map((m) => m.description || m.item_code).join(', ')}: its SET package line doesn't name one exact variant. Set the package line's Item No to the exact variant code on the Customer Aquarium page, then try again.`);
    return;
  }
  await loadProductionMembers();
  const parts = [...new Set(missing.map((m) => m.part))];
  const makerOptions = (role) => '<option value="">(Not assigned)</option>' + productionMembers
    .filter((m) => (m.staff_roles || []).includes(role))
    .map((m) => `<option value="${escapeHtml(m.username)}">${escapeHtml(m.display_name)}</option>`).join('');

  let dialog = document.getElementById('stockBuildDialog');
  if (!dialog) {
    dialog = document.createElement('div');
    dialog.id = 'stockBuildDialog';
    dialog.className = 'modal-backdrop hidden';
    document.body.appendChild(dialog);
  }
  dialog.innerHTML = `
    <div class="modal-panel" style="max-width:560px;" role="dialog" aria-modal="true">
      <div class="bc-doc-caption" style="font-size:11px; letter-spacing:.06em; color:var(--text-muted);">ASSIGN - BUILD MISSING UNITS</div>
      <h3 style="margin:2px 0 6px;">${escapeHtml(orderLabel(o))}</h3>
      <p class="muted" style="margin:0 0 10px;">Not enough in stock at <b>${escapeHtml(s.warehouse_name || 'this branch')}</b>. This creates a Production Order for the missing units and hands it to the makers. Once its output is posted, the new serials are in stock and this order can go Ready to Ship.</p>
      <table class="bc-grid" style="width:100%; margin-bottom:12px;">
        <thead><tr><th>Build</th><th>Variant</th><th class="num">Need</th><th class="num">In stock</th><th class="num">To build</th></tr></thead>
        <tbody>${missing.map((m, i) => `<tr><td>${escapeHtml(m.description || m.item_code)}</td><td>${m.sealant_any
          ? `<select class="sb-sealant" data-idx="${i}"><option value="">Sealant?</option>${(m.sealant_options || []).map((opt, k) => `<option value="${k}">${escapeHtml(opt.colour)}</option>`).join('')}</select>`
          : escapeHtml(m.variant_name || '-')}</td><td class="num">${m.needed}</td><td class="num">${m.available}</td><td class="num"><b>${m.qty}</b></td></tr>`).join('')}</tbody>
      </table>
      ${parts.includes('tank') ? `<label style="display:block; margin-bottom:8px;">Tank Maker<select id="sbTankMaker" style="width:100%;">${makerOptions('TankMaker')}</select></label>` : ''}
      ${parts.includes('stand') ? `<label style="display:block; margin-bottom:8px;">Stand Maker<select id="sbStandMaker" style="width:100%;">${makerOptions('StandMaker')}</select></label>` : ''}
      <label style="display:block; margin-bottom:8px;">Due date<input type="date" id="sbDueDate" value="${escapeHtml(o.estimated_delivery_date || '')}" /></label>
      <div id="sbError" class="error-text hidden"></div>
      <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:12px;">
        <button class="btn btn-secondary" type="button" id="sbCancelBtn">Cancel</button>
        <button class="btn btn-primary" type="button" id="sbCreateBtn">Create &amp; Assign</button>
      </div>
    </div>`;
  dialog.classList.remove('hidden');
  const close = () => dialog.classList.add('hidden');
  dialog.querySelector('#sbCancelBtn').addEventListener('click', close);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

  dialog.querySelector('#sbCreateBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const errEl = dialog.querySelector('#sbError');
    const fail = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); btn.disabled = false; btn.textContent = 'Create & Assign'; };
    errEl.classList.add('hidden');
    const tankMaker = dialog.querySelector('#sbTankMaker')?.value || null;
    const standMaker = dialog.querySelector('#sbStandMaker')?.value || null;
    if ((parts.includes('tank') && !tankMaker) || (parts.includes('stand') && !standMaker)) {
      fail('Pick a maker for every part to build.');
      return;
    }
    // SET sealant parts: build the colour picked here (the order's colour is chosen at Ready to Ship).
    const buildLines = missing.map((m, i) => {
      if (!m.sealant_any) return m;
      const sel = dialog.querySelector(`.sb-sealant[data-idx="${i}"]`);
      const opt = sel && sel.value !== '' ? m.sealant_options[Number(sel.value)] : null;
      return opt ? { ...m, item_code: opt.item_code || m.item_code, variation_id: opt.variation_id, variant_name: opt.sku || `${opt.colour} sealant` } : null;
    });
    if (buildLines.some((m) => !m)) {
      fail('Pick Black or Clear sealant for every aquarium / sump to build.');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Creating...';
    const creds = { p_admin_username: currentSession.username, p_admin_password: currentSession.password };
    const { data: prodNo, error } = await supabaseClient.rpc('staff_save_production_order', {
      ...creds,
      p_no: null,
      p_description: `For online order ${o.order_id}${o.customer_name ? ' · ' + o.customer_name : ''}`,
      p_warehouse_id: o.location_id,
      p_due_date: dialog.querySelector('#sbDueDate').value || null,
      p_notes: `Built for online order ${o.order_id} - not enough in stock at ${s.warehouse_name || 'the branch'}.`,
      p_tank_maker: tankMaker,
      p_stand_maker: standMaker,
      p_lines: buildLines.map((m) => ({
        line_no: null, item_code: m.item_code, variant_id: m.variation_id || null,
        description: [m.description || m.item_code, m.variant_name].filter(Boolean).join(' - '), quantity: m.qty
      }))
    });
    if (error) { fail(error.message); return; }
    const link = await supabaseClient.rpc('staff_link_production_order_to_online_order', { ...creds, p_no: prodNo, p_order_id: String(o.order_id) });
    if (link.error) { fail(`Created ${prodNo}, but could not link it to this order: ${link.error.message}`); return; }
    const rel = await supabaseClient.rpc('staff_set_production_order_released', { ...creds, p_no: prodNo, p_released: true });
    // The link copied the makers onto the order; now it goes Assigned (portal + Pancake) and the
    // customer gets the "in production" message, same as a custom order.
    btn.textContent = 'Updating status...';
    const assigned = await syncAssignedStatus(o, btn);
    close();
    o.production_orders = [{ order_id: String(o.order_id), production_order_no: prodNo, status: rel.error ? 'Open' : 'Released' }, ...(o.production_orders || [])];
    refreshOpenOrderCardHeader();
    await refreshCurrentOrders();
    if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
    stockStatusCache.delete(String(o.order_id));
    await ensureStockStatus(findFlatOrder(o.order_id) || o);
    alert([
      rel.error
        ? `Created ${prodNo} for order ${o.order_id}, but it couldn't be Released (${rel.error.message}) - release it on Production Orders so the makers see it.`
        : `Created and released ${prodNo} for order ${o.order_id}. The makers can see it now; once its output is posted, this order can go Ready to Ship.`,
      assignedStatusNote(o, assigned)
    ].filter(Boolean).join('\n\n'));
  });
}

// Moves the order to 'Assigned' in the portal + Pancake once every needed maker is set (or a stock build
// is linked), or back if one was cleared - admin_sync_online_order_assigned_status. First time Assigned,
// the customer gets the "in production" message (supabase_online_order_assigned_message.sql); for a GMA
// Page order the SQL can't reach the GMA Page's Send API, so it hands back the psid + text and it's sent
// here (supabase_online_order_assigned_message_gma.sql). Returns { error } or { sync }.
async function syncAssignedStatus(o, btn) {
  const { data, error } = await supabaseClient.rpc('admin_sync_online_order_assigned_status', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: o.order_id
  });
  if (error) return { error };
  const sync = Array.isArray(data) ? data[0] : data;
  if (sync?.gma_psid && sync.gma_message) {
    if (btn) btn.textContent = 'Messaging customer...';
    const gma = await sendGmaAssignedMessage(o.order_id, sync.gma_psid, sync.gma_message);
    sync.message_sent = gma.sent;
    sync.message_error = gma.error;
  }
  return { sync };
}

// What to tell the user after syncAssignedStatus - '' when there's nothing to say.
function assignedStatusNote(o, { error, sync } = {}) {
  if (error) return `The order wasn't moved to Assigned: ${error.message}`;
  if (!sync?.changed || sync.new_status !== 'Assigned') return '';
  const eta = sync.estimated_delivery_date ? `Estimated delivery date: ${sync.estimated_delivery_date}.` : 'No estimated delivery date was set (check the glass turnaround days).';
  if (sync.message_sent) return `Order ${o.order_id} is now Assigned. The customer was sent the "in production" message.\n${eta}`;
  if (sync.message_error) return `Order ${o.order_id} is now Assigned, but the customer message failed: ${sync.message_error}\n${eta}`;
  return `Order ${o.order_id} is now Assigned.`;
}

// Walk-in in production (portal-only stage, supabase_walkin_order_portal_status.sql):
//   To Assign        -> Assign (Production Manager)
//   Assigned         -> In Production 1/2 (progress only)
//   Production Done  -> Mark Picked Up (any staff except maker-only accounts - whoever hands it over)
//   Completed        -> Undo Picked Up (in case it was tapped by mistake)
// Nothing goes to Pancake - the sale stays Shipped there.
function nextStepForWalkin(o) {
  const canHandOver = !myAssignmentsLocked;
  const needed = neededProductionRoles(o);
  switch (o.walkin_stage) {
    case 'To Assign':
      return canAssignOrders() ? { action: 'assign', label: 'Assign', icon: 'ico-assign', title: 'Assign the Tank Maker / Stand Maker' } : null;
    case 'Assigned': {
      const done = needed.filter((role) => o.production_done?.[role]).length;
      return { action: 'none', label: `In Production ${done}/${needed.length}`, icon: 'ico-done', disabled: true, title: 'Waiting for the makers to mark their parts done' };
    }
    case 'Production Done':
      return canHandOver ? { action: 'pickup', label: 'Mark Picked Up', icon: 'ico-ship', title: 'The customer has collected it - moves to Completed (portal only)' } : null;
    case 'Completed':
      return canHandOver ? { action: 'unpickup', label: 'Undo Picked Up', icon: 'ico-done', title: 'Move it back to Production Done' } : null;
    default:
      return null;
  }
}

// Online Order Staff - per "Confirmed orders they can Ready-to Ship but the serial step need still. If an
// order is custom they cannot Ready-to ship". Stock orders get Ready to Ship (serial picker, then
// admin_ship_online_order_from_stock, supabase_online_order_staff_ready_to_ship.sql) or Assemble for a
// SET; a custom order (Tank / Stand Maker work) shows why it can't ship; short stock -> Request Production.
function nextStepForOnlineOrderStaff(o) {
  const block = toShipProductionBlock(o);
  if (block) return { action: 'none', label: 'Custom - needs production', icon: 'ico-done', disabled: true, title: block };
  const stock = nextStepForStock(o);
  if (stock && ['ship-stock', 'set-assemble'].includes(stock.action)) return stock;
  // No serial-tracked items at all (accessories / normal items) - per "can we allow the online staff
  // orders to to-ship products no need serials?". The server re-checks there really are none.
  if (isNoSerialStockOrder(stockStatusFor(o))) {
    return { action: 'ship-stock', label: 'Ready to Ship', icon: 'ico-ship', title: 'No serial-tracked items - move it to To Ship.' };
  }
  return nextStepForRequest(o);
}

// Stock check says: nothing serial-tracked, nothing custom, no SET still to assemble.
function isNoSerialStockOrder(s) {
  return !!s && !s.needs_serial && !s.has_custom_line && !s.set_pending;
}

function nextStepFor(o) {
  if (!o) return null;
  if (o.walkin_stage) return nextStepForWalkin(o);
  if (canMarkShipped(o)) {
    return o.release
      ? { action: 'shipped', label: 'Release Remaining', icon: 'ico-ship', title: 'Partly released - release the rest (or another batch). The last batch marks it Shipped' }
      : { action: 'shipped', label: 'Release / Ship', icon: 'ico-ship', title: 'Release all or some items. Releasing everything marks it Shipped' };
  }
  if (currentSession?.isOnlineOrderStaff && !canAssignOrders()) return nextStepForOnlineOrderStaff(o);
  if (!canAssignOrders()) {
    // Per "store manager can see the assemble too" - a SET order at their own branch (canRequestProduction)
    // gets Assemble before anything else. Then To Ship / Request Production as before.
    if (isStoreManagerShipper() && canRequestProduction(o)) {
      const stock = nextStepForStock(o);
      if (stock?.action === 'set-assemble') return stock;
    }
    return nextStepForRequest(o);
  }
  const status = (o.status || '').trim().toLowerCase();
  const needed = neededProductionRoles(o);
  if (!needed.length) return nextStepForStock(o);
  const display = orderDisplayStatus(o);

  if (isProductionDone(o) && canChangeProduction(o)) {
    return ['printed', 'assigned'].includes(status)
      ? { action: 'ship', label: 'Ready to Ship', icon: 'ico-ship', title: 'Move to To Ship, then choose whether to message the customer' }
      : { action: 'ship', label: 'Ready to Ship', icon: 'ico-ship', disabled: true, title: 'Assign the order first - it has to be Assigned before it can ship' };
  }
  if (['confirmed', 'submitted', 'printed'].includes(status) && display !== 'Assigned') {
    return { action: 'assign', label: 'Assign', icon: 'ico-assign', title: 'Assign the Tank Maker / Stand Maker' };
  }
  if (status === 'assigned' || display === 'Assigned') {
    const done = needed.filter((role) => o.production_done?.[role]).length;
    return { action: 'none', label: `In Production ${done}/${needed.length}`, icon: 'ico-done', disabled: true, title: 'Waiting for the makers to mark their parts done' };
  }
  return null;
}

function updateNextStepButton(btnId, o) {
  const btn = document.getElementById(btnId);
  const step = nextStepFor(o);
  // When this button already reads "Assign", hide the regular Assign button next to it so there
  // aren't two (it comes back at later stages, for changing who's assigned).
  const assignBtn = document.getElementById(btnId === 'listNextStepBtn' ? 'listAssignBtn' : 'cardAssignBtn');
  if (canAssignOrders()) assignBtn.classList.toggle('hidden', step?.action === 'assign' || step?.action === 'build');
  btn.classList.toggle('hidden', !step);
  if (!step) return;
  btn.dataset.action = step.action;
  btn.disabled = !!step.disabled;
  btn.title = step.title || '';
  btn.classList.toggle('is-ship', (step.action === 'ship' || step.action === 'ship-stock') && !step.disabled);
  btn.innerHTML = `<svg class="bc-ico"><use href="#${step.icon}"/></svg>${escapeHtml(step.label)}`;
}

// Confirmation dialog for the actions that are easy to tap by accident (Production Done, Mark Shipped,
// Ready to Ship) - per "on the production done and mark shipped can you put a confirmation message so
// it will not accedentally clicked? this is for both mobile and portal". A real dialog (#confirmActionDialog)
// rather than the browser's small confirm(): names the order and customer, Cancel has focus, and the
// confirm button only becomes tappable after a moment so a double-tap on the original button can't
// land on it. Resolves true only on the confirm button; Cancel, Escape or tapping outside -> false.
// messageHtml (already escaped) instead of message when part of it needs formatting, e.g. bold SKUs.
// altLabel adds a middle button that resolves 'alt' (e.g. To Ship without messaging the customer).
function confirmAction({ caption = 'PLEASE CONFIRM', title, message, messageHtml, confirmLabel, altLabel = '', tone = '' }) {
  const dialog = document.getElementById('confirmActionDialog');
  const panel = dialog.querySelector('.oo-confirm-dialog');
  const okBtn = document.getElementById('confirmActionOkBtn');
  const altBtn = document.getElementById('confirmActionAltBtn');
  const cancelBtn = document.getElementById('confirmActionCancelBtn');
  altBtn.textContent = altLabel;
  altBtn.classList.toggle('hidden', !altLabel);
  document.getElementById('confirmActionCaption').textContent = caption;
  document.getElementById('confirmActionTitle').textContent = title;
  if (messageHtml != null) document.getElementById('confirmActionMessage').innerHTML = messageHtml;
  else document.getElementById('confirmActionMessage').textContent = message;
  okBtn.textContent = confirmLabel;
  panel.classList.remove('is-done', 'is-ship', 'is-undo');
  if (tone) panel.classList.add(tone);

  return new Promise((resolve) => {
    const finish = (answer) => {
      dialog.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      altBtn.removeEventListener('click', onAlt);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey, true);
      resolve(answer);
    };
    const onOk = () => finish(true);
    const onAlt = () => finish('alt');
    const onCancel = () => finish(false);
    const onBackdrop = (e) => { if (e.target === dialog) finish(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); finish(false); }
    };
    okBtn.addEventListener('click', onOk);
    altBtn.addEventListener('click', onAlt);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey, true);

    okBtn.disabled = true;
    altBtn.disabled = true;
    dialog.classList.remove('hidden');
    cancelBtn.focus();
    setTimeout(() => { okBtn.disabled = false; altBtn.disabled = false; }, 700);
  });
}

// Same as confirmAction, plus a mandatory proof photo - per "can we mandatory ask them for picture once
// they clicked Production done? same goes to release/ship". The confirm button stays disabled until a
// photo is picked (confirmWithPhotoDialog / proofPhotoRequired in js/proofPhoto.js); on confirm it's uploaded and
// recorded against refId with `label` (staff_record_online_order_proof_photo,
// sql/supabase_online_order_proof_photos.sql). Not sent to the customer. Resolves true only once the
// photo is saved; Cancel / Escape / backdrop -> false.
// General Setup can switch the photo off (proofPhotoRequired) - then it's the plain confirmAction, minus
// the "Take a photo of ... first." sentence.
async function confirmWithPhoto(opts) {
  const kind = /^Production Done/.test(opts.label || '') ? 'production' : 'release';
  lastProofPhoto = null; // only a photo taken in THIS dialog may be posted (postShipPhotoToFacebook)
  // Release / Ship may use a photo from the gallery (per "release/ship for dispatchers"); Production Done can't.
  if (await proofPhotoRequired(kind)) return confirmWithPhotoDialog({ ...opts, allowGallery: kind === 'release' });
  const { caption, title, message, confirmLabel, tone } = opts;
  return confirmAction({ caption, title, message: message.replace(/Take a photo of [^.]*first\.\s*/, '').trim(), confirmLabel, tone });
}

function orderLabel(o) {
  return `Order ${o.order_id}${o.customer_name ? ` · ${o.customer_name}` : ''}`;
}

async function handleNextStepClick(orderId, btn) {
  const o = findFlatOrder(orderId);
  if (!o) return;
  if (btn.dataset.action === 'assign') {
    openAssignDialog(orderId);
  } else if (btn.dataset.action === 'ship') {
    const ok = await confirmAction({
      caption: 'READY TO SHIP',
      title: orderLabel(o),
      message: 'Mark this order as Ready to Ship?\n\nIt moves to To Ship.',
      confirmLabel: 'Yes, Ready to Ship',
      tone: 'is-ship'
    });
    if (!ok) return;
    await handleToShipClick(String(o.order_id), btn, { readyToShip: true });
  } else if (btn.dataset.action === 'set-assemble') {
    // SET order: pick the parts and add them to the order (Pancake too). No status change - afterwards the
    // stock check sees the parts as normal lines and offers Ready to Ship or Assign.
    const result = await runSetAssemblyStep(String(o.order_id), btn, { confirmLabel: 'Assemble' });
    if (result !== 'done') return;
    stockStatusCache.delete(String(o.order_id));
    await refreshCurrentOrders();
    if (openCardOrderId === String(o.order_id)) loadOrderCardLines(String(o.order_id));
    await ensureStockStatus(findFlatOrder(o.order_id) || o);
    const s = stockStatusFor(findFlatOrder(o.order_id) || o);
    // A Store Manager has no Ready to Ship / Assign - they To Ship, or Request Production.
    const manager = !canAssignOrders() && isStoreManagerShipper();
    alert(!s || !s.needs_serial
      ? `Order ${o.order_id} is assembled.`
      : s.all_available
        ? `Order ${o.order_id} is assembled and every part is in stock at ${s.warehouse_name || 'this branch'} - it can go ${manager ? 'To Ship' : 'Ready to Ship'}.\n${stockLinesSummary(s)}`
        : `Order ${o.order_id} is assembled, but not everything is in stock at ${s.warehouse_name || 'this branch'} - ${manager ? 'use Request Production to have the missing parts built' : 'use Assign to build the missing parts'}.\n${stockLinesSummary(s)}`);
  } else if (btn.dataset.action === 'ship-stock') {
    // Fresh lines from Pancake first, then re-check stock - the cached check / saved lines can still
    // hold old copies of the lines (order 105852 asked for 2 + 2).
    btn.disabled = true;
    const refreshError = await refreshOrderLinesFromPancake(o.order_id);
    btn.disabled = false;
    if (refreshError) {
      alert(refreshError);
      return;
    }
    stockStatusCache.delete(String(o.order_id));
    await ensureStockStatus(o);
    const s = stockStatusFor(o);
    // Assembled SET with no production part: nothing to count.
    // Same for an order with no serial-tracked items at all (Online Order Staff, nextStepForOnlineOrderStaff).
    const setUnchecked = (!!s?.has_set_line && !s.set_pending && !s.needs_serial) || isNoSerialStockOrder(s);
    if (!s?.all_available && !setUnchecked) {
      alert(s ? `Not everything is in stock at ${s.warehouse_name || 'this branch'} any more:\n${stockLinesSummary(s)}` : 'Could not check the stock for this order - try again.');
      return;
    }
    const ok = await confirmAction({
      caption: 'READY TO SHIP - FROM STOCK',
      title: orderLabel(o),
      messageHtml: setUnchecked
        ? (s?.has_set_line ? 'This SET order is assembled and has no serial-tracked parts.' : 'This order has no serial-tracked items - nothing to pick.') + ' Move it to To Ship?'
        : `Everything is in stock at ${escapeHtml(s?.warehouse_name || 'this branch')}:\n${stockLinesHtml(s)}\n\nPick the serial(s) and move this order to To Ship?`,
      confirmLabel: 'Yes, Ready to Ship',
      tone: 'is-ship'
    });
    if (!ok) return;
    await handleToShipClick(String(o.order_id), btn, { readyToShip: true, fromStock: true, linesRefreshed: true });
    stockStatusCache.delete(String(o.order_id));
  } else if (btn.dataset.action === 'build') {
    await openStockBuildDialog(o);
  } else if (btn.dataset.action === 'request-prod' || btn.dataset.action === 'cancel-request') {
    await handleProductionRequestClick(o, btn);
  } else if (btn.dataset.action === 'stock-assigned') {
    const s = stockStatusFor(o);
    const ok = await confirmAction({
      caption: 'SET ASSIGNED',
      title: orderLabel(o),
      message: `${s?.production_order_no || 'A Production Order'} is building this order.\n\nMove it to Assigned? The customer gets the "in production" message (once per order).`,
      confirmLabel: 'Yes, Set Assigned'
    });
    if (!ok) return;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Updating status...';
    const result = await syncAssignedStatus(o, btn);
    btn.disabled = false;
    btn.textContent = label;
    await refreshCurrentOrders();
    if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
    stockStatusCache.delete(String(o.order_id));
    await ensureStockStatus(findFlatOrder(o.order_id) || o);
    alert(assignedStatusNote(o, result) || `Order ${o.order_id} wasn't changed - refresh and check its status.`);
  } else if (btn.dataset.action === 'open-prod') {
    // Same tab - a new tab has no portal login (per-tab sessionStorage).
    const s = stockStatusFor(o);
    if (s?.production_order_no) window.location.href = `production-orders.html?no=${encodeURIComponent(s.production_order_no)}`;
  } else if (btn.dataset.action === 'shipped') {
    await markOrderShipped(String(o.order_id), btn);
  } else if (btn.dataset.action === 'pickup' || btn.dataset.action === 'unpickup') {
    await markWalkinPickedUp(String(o.order_id), btn, btn.dataset.action === 'pickup');
  }
}

// Walk-in Mark Picked Up / Undo (admin_mark_walkin_order_picked_up) - portal only, nothing to Pancake.
async function markWalkinPickedUp(orderId, btn, pickedUp) {
  const o = findFlatOrder(orderId);
  if (!o) return;
  const ok = await confirmAction(pickedUp
    ? {
      caption: 'MARK PICKED UP',
      title: orderLabel(o),
      message: 'Has the customer collected this order?\n\nIt moves to Completed.',
      confirmLabel: 'Yes, Picked Up',
      tone: 'is-ship'
    }
    : {
      caption: 'UNDO PICKED UP',
      title: orderLabel(o),
      message: 'Move this order back to Production Done?',
      confirmLabel: 'Yes, Undo',
      tone: 'is-undo'
    });
  if (!ok) return;
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('admin_mark_walkin_order_picked_up', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_picked_up: pickedUp
  });
  btn.disabled = false;
  if (error) {
    alert(error.message);
    return;
  }
  await refreshCurrentOrders();
  if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
}

// Walk-in customer name / contact no. on the order card (admin_set_walkin_order_customer) - portal only.
async function saveWalkinCustomer() {
  const orderId = openCardOrderId;
  if (!orderId) return;
  const btn = document.getElementById('ocWalkinSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await supabaseClient.rpc('admin_set_walkin_order_customer', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_name: document.getElementById('ocWalkinName').value.trim() || null,
    p_phone: document.getElementById('ocWalkinPhone').value.trim() || null
  });
  btn.disabled = false;
  btn.textContent = 'Save';
  if (error) {
    alert(error.message);
    return;
  }
  await refreshCurrentOrders();
}

// Delivery Fee on the order card - per "can we allow delivery fee to edit even if the status is confirmed".
// Portal orders only (AO- numbers, made by Confirm Order - a Pancake order's fee comes from Pancake), for
// delivery, while still open. The server checks all of it again (Source = 'Portal').
// Any open delivery order, Pancake ones included - per "if an order id is detected in the portal..
// change the details to the portal directly no need to change the pancake". The portal's value is kept
// over every Pancake sync (supabase_online_order_shipping_details_sync.sql step 0); Pancake isn't changed.
// Walk-ins too, For Delivery or not - per "on the order card.. can we add it there?" They're Shipped in
// Pancake from the start, so they stay editable until picked up / delivered / cancelled / returned
// (sql/supabase_order_card_delivery_fee_walkin_advance.sql re-checks).
function canEditCardDeliveryFee(o) {
  if (!o || hidePrices() || myAssignmentsLocked) return false;
  const status = (o.status || '').trim().toLowerCase();
  if (o.received_at_shop) {
    return !o.picked_up_at && !['delivered', 'cancelled', 'canceled', 'returned', 'returning'].includes(status);
  }
  if (canEditCardShippingDetails(o)) return true;
  // A pickup order that still carries a fee (e.g. AO-00251) - editable so it can be lowered / cleared,
  // same open statuses (sql/supabase_pickup_order_delivery_fee_remove.sql re-checks).
  return !o.for_delivery && Number(o.delivery_fee) > 0
    && !['shipped', 'delivered', 'completed', 'cancelled', 'canceled', 'returned', 'returning'].includes(status);
}

// Shipping Address / Contact No. keep the original rule: open online delivery orders only.
function canEditCardShippingDetails(o) {
  if (!o || hidePrices() || myAssignmentsLocked || !o.for_delivery) return false;
  return !['shipped', 'delivered', 'completed', 'cancelled', 'canceled', 'returned', 'returning']
    .includes((o.status || '').trim().toLowerCase());
}

// Warehouse on the card - per "can you also allow the confirmed order edit the warehouse". Portal (AO-)
// orders while still Confirmed (before makers / stock / serials are tied to the branch); the server
// re-checks. Branch = Amaya / GMA, like the order's original Location.
// Move an order to another branch - per "sometimes the location is changing so the origin of orders will
// be moved to different branch" (sql/supabase_online_order_change_branch.sql): Super User, Production
// Manager, Sales User or Store Manager, any open online order (portal or Pancake) before To Ship, never a
// walk-in. Other accounts keep the older rule: a Confirmed portal (AO-) order, Amaya / GMA only.
function canMoveOrderBranch() {
  const s = currentSession || {};
  return !!(s.isSuperUser || s.isProductionManager || s.isSalesUser || s.isStoreManager);
}

function canEditCardBranch(o) {
  if (!o || myAssignmentsLocked || o.received_at_shop) return false;
  const status = (o.status || '').trim().toLowerCase();
  if (canMoveOrderBranch()) {
    return !['to ship', 'shipped', 'delivered', 'completed', 'canceled', 'cancelled', 'returned', 'returning'].includes(status);
  }
  return String(o.order_id || '').startsWith('AO-') && status === 'confirmed';
}

// Cancel Order (sql/supabase_online_order_cancel.sql): same accounts as moving the branch, open orders
// before To Ship, never a walk-in (already a POS sale - refund it there).
function canCancelOrder(o) {
  if (!o || myAssignmentsLocked || o.received_at_shop || !canMoveOrderBranch()) return false;
  return !['to ship', 'pending transfer', 'in-transit', 'shipped', 'delivered', 'received', 'completed',
    'canceled', 'cancelled', 'returned', 'returning'].includes((o.status || '').trim().toLowerCase());
}

async function cancelCardOrder(orderId, btn) {
  const args = {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  };
  btn.disabled = true;
  try {
    // Dry run: what staff should know first (makers, Production Order, payments, reserved serials).
    const { data: check, error: checkError } = await supabaseClient.rpc('staff_cancel_online_order', { ...args, p_reason: null, p_dry_run: true });
    if (checkError) {
      alert(/could not find the function|schema cache/i.test(checkError.message)
        ? 'Cancelling orders isn\'t set up yet - run sql/supabase_online_order_cancel.sql.' : checkError.message);
      return;
    }
    const warnings = check?.[0]?.warnings || [];
    const reason = window.prompt(`Cancel order ${orderId}? The customer is NOT messaged.`
      + (warnings.length ? `\n\nHeads up:\n- ${warnings.join('\n- ')}` : '')
      + '\n\nReason for cancelling (required):');
    if (reason === null) return;
    if (!reason.trim()) { alert('A reason is required to cancel an order.'); return; }

    const { error } = await supabaseClient.rpc('staff_cancel_online_order', { ...args, p_reason: reason.trim(), p_dry_run: false });
    if (error) { alert(error.message); return; }
    stockStatusCache.delete(String(orderId));
    alert(`Order ${orderId} cancelled.`);
    await refreshCurrentOrders();
  } finally {
    btn.disabled = false;
  }
}

// ---- Pickup Branch (sql/supabase_online_order_pickup_branch.sql) - per "the stocks coming from Amaya then
// they will deliver it to GMA branch because customer wants to pick it up there". The Warehouse stays where
// the stock comes from; the Pickup Branch is where the customer collects it. Blank on the server = same as
// the warehouse, so it defaults to the warehouse until someone changes it.

// The pickup branch's name, only when it differs from the warehouse ('' = collected at the warehouse).
function otherPickupBranch(o) {
  if (!o || o.received_at_shop || !o.pickup_location_id) return '';
  return String(o.pickup_location_id) !== String(o.location_id || '') ? (o.pickup_warehouse_name || '') : '';
}

// Online list's Pickup Branch column: plain when collected at the warehouse, orange badge when not.
function pickupCellHtml(o) {
  const other = otherPickupBranch(o);
  if (other) {
    return `<span class="badge badge-pickup" title="The customer collects this order at ${escapeHtml(other)} - the stock still comes from ${escapeHtml(o.warehouse_name || 'the warehouse')}.">${escapeHtml(other)}</span>`
      + (o.pickup_arrived_at ? ` <span class="badge badge-success" title="Arrived at ${escapeHtml(other)} ${escapeHtml(new Date(o.pickup_arrived_at).toLocaleString())}${o.pickup_arrived_by_name ? ' by ' + escapeHtml(o.pickup_arrived_by_name) : ''}">&#10003; Arrived</span>` : '');
  }
  return escapeHtml(o.pickup_warehouse_name || o.warehouse_name || o.location_id || '');
}

function pickupBranchSuffixHtml(o) {
  const b = otherPickupBranch(o);
  return b ? ` <span class="badge badge-pickup" title="The customer collects this order at ${escapeHtml(b)} - the stock still comes from ${escapeHtml(o.warehouse_name || 'the warehouse')}.">Pick up at ${escapeHtml(b)}</span>` : '';
}

// Same accounts as the server: Super User, Sales User, Store Manager, Production Manager, Conversations
// Staff, Online Order Staff. Any open online order up to To Ship (delivery orders too: the branch delivers
// it to the pickup branch). Never a walk-in.
function canEditCardPickup(o) {
  if (!o || myAssignmentsLocked || o.received_at_shop || o.pickup_location_id === undefined) return false;
  const s = currentSession || {};
  if (!(s.isSuperUser || s.isSalesUser || s.isStoreManager || s.isProductionManager || s.isConversationsStaff || s.isOnlineOrderStaff)) return false;
  return !['shipped', 'delivered', 'completed', 'received', 'canceled', 'cancelled', 'returned', 'returning', '2', '3']
    .includes((o.status || '').trim().toLowerCase());
}

let pickupBranches = null;
async function ensurePickupBranches() {
  if (!pickupBranches) {
    const { data, error } = await supabaseClient.rpc('staff_list_pickup_branches', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password
    });
    pickupBranches = error ? [] : (data || []);
  }
  return pickupBranches;
}

// ---- Arrived at the branch (sql/supabase_branch_drop_list.sql) - per "how can they see if the order has been
// delivered to GMA?". Same people as the server: that branch's own staff, Super User, Store Manager,
// Production Manager. Also ticked from the Delivery calendar's "Drop at <branch>" panel.
function canMarkBranchArrived(branchName) {
  const s = currentSession || {};
  if (s.isSuperUser || s.isStoreManager || s.isProductionManager) return true;
  return !!branchName && (s.warehouseName || '').trim().toLowerCase() === String(branchName).trim().toLowerCase();
}

function branchArrivedHtml(kind, ref, branch, arrivedAt, arrivedBy) {
  const can = canMarkBranchArrived(branch);
  if (arrivedAt) {
    return `<span class="badge badge-success">&#10003; Arrived at ${escapeHtml(branch)}</span> <span class="muted">${escapeHtml(new Date(arrivedAt).toLocaleString())}${arrivedBy ? ' by ' + escapeHtml(arrivedBy) : ''}</span>`
      + (can ? ` <button type="button" class="bc-cmd" data-branch-arrived="0" data-kind="${kind}" data-ref="${escapeHtml(ref)}">Undo</button>` : '');
  }
  return `<span class="badge badge-warning">Not yet at ${escapeHtml(branch)}</span>`
    + (can ? ` <button type="button" class="bc-cmd" data-branch-arrived="1" data-kind="${kind}" data-ref="${escapeHtml(ref)}">Mark arrived at ${escapeHtml(branch)}</button>` : '');
}

async function onBranchArrivedClick(e) {
  const btn = e.target.closest('[data-branch-arrived]');
  if (!btn) return;
  const arrived = btn.dataset.branchArrived === '1';
  if (!arrived && !confirm(`Undo "arrived" for ${btn.dataset.ref}?`)) return;
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('staff_set_branch_drop_arrived', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_kind: btn.dataset.kind,
    p_ref: btn.dataset.ref,
    p_arrived: arrived
  });
  btn.disabled = false;
  if (error) {
    alert(/could not find the function|schema cache/i.test(error.message) ? 'Not set up yet - run sql/supabase_branch_drop_list.sql.' : error.message);
    return;
  }
  if (btn.dataset.kind === 'advance') { if (openAdvanceNo) loadAdvanceCardBranchDrop(openAdvanceNo); }
  else await refreshCurrentOrders();
}

// Advance card: Built at (blank = the assigned makers' branch) + arrived back at the order's branch.
function canSetAdvanceBuiltAt() {
  const s = currentSession || {};
  return !!(s.isSuperUser || s.isProductionManager || s.isStoreManager || s.isSalesUser);
}

async function loadAdvanceCardBranchDrop(transactionNo) {
  const field = document.getElementById('acBuiltAtField');
  if (!field) return;
  const o = advanceRowsByNo.get(String(transactionNo));
  const { data, error } = await supabaseClient.rpc('staff_get_advance_order_branch_drop', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_transaction_no: String(transactionNo)
  });
  if (openAdvanceNo !== String(transactionNo)) return;
  field.classList.toggle('hidden', !!error);
  if (error) return;
  const d = data?.[0] || {};
  const builtName = d.built_at_name || '';
  setCardText('acBuiltAt', builtName ? `${builtName}${d.built_at_is_set ? '' : ' (makers\' branch)'}` : '');
  const editable = canSetAdvanceBuiltAt();
  document.getElementById('acBuiltAt').classList.toggle('hidden', editable);
  document.getElementById('acBuiltAtEdit').classList.toggle('hidden', !editable);
  if (editable) {
    const branches = await ensurePickupBranches();
    const select = document.getElementById('acBuiltAtSelect');
    select.innerHTML = `<option value="">${escapeHtml(d.built_at_is_set || !builtName ? 'Makers\' branch (auto)' : `Makers' branch (${builtName})`)}</option>`
      + branches.map((b) => `<option value="${escapeHtml(String(b.id))}">${escapeHtml(b.name || b.id)}</option>`).join('');
    select.value = d.built_at_is_set ? String(d.built_at_id || '') : '';
  }
  const branch = o?.warehouse || '';
  const elsewhere = builtName && branch && builtName.trim().toLowerCase() !== branch.trim().toLowerCase();
  const arrEl = document.getElementById('acBranchArrived');
  arrEl.classList.toggle('hidden', !elsewhere);
  arrEl.innerHTML = elsewhere ? branchArrivedHtml('advance', `ADV-${transactionNo}`, branch, d.arrived_at, d.arrived_by) : '';
}

async function saveAdvanceBuiltAt() {
  const no = openAdvanceNo;
  if (!no) return;
  const btn = document.getElementById('acBuiltAtSaveBtn');
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('staff_set_advance_order_built_at', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_transaction_no: no,
    p_warehouse_id: document.getElementById('acBuiltAtSelect').value || null
  });
  btn.disabled = false;
  if (error) {
    alert(/could not find the function|schema cache/i.test(error.message) ? 'Not set up yet - run sql/supabase_branch_drop_list.sql.' : error.message);
    return;
  }
  loadAdvanceCardBranchDrop(no);
}

async function fillPickupSelect(o) {
  const select = document.getElementById('ocPickupSelect');
  await ensurePickupBranches();
  const list = [...pickupBranches];
  const current = String(o.pickup_location_id || o.location_id || '');
  if (current && !list.some((b) => String(b.id) === current)) {
    list.unshift({ id: current, name: o.pickup_warehouse_name || o.warehouse_name || current });
  }
  select.innerHTML = list.map((b) => `<option value="${escapeHtml(String(b.id))}">${escapeHtml(b.name || b.id)}</option>`).join('');
  select.value = current;
}

async function saveCardPickup() {
  const orderId = openCardOrderId;
  const o = findFlatOrder(orderId);
  if (!o) return;
  const select = document.getElementById('ocPickupSelect');
  const btn = document.getElementById('ocPickupSaveBtn');
  const to = select.value;
  const toName = select.options[select.selectedIndex]?.text || to;
  if (String(to) === String(o.pickup_location_id || o.location_id || '')) { alert(`Order ${orderId} is already picked up at ${toName}.`); return; }
  const sameAsWarehouse = String(to) === String(o.location_id || '');
  if (!confirm(`Customer picks up order ${orderId} at ${toName}?`
    + (sameAsWarehouse ? '' : `\n\nThe stock still comes from ${o.warehouse_name || 'the warehouse'} - bring it to ${toName} for the customer. ${toName} staff will see this order too.`))) return;
  btn.disabled = true;
  try {
    const { error } = await supabaseClient.rpc('staff_set_online_order_pickup_branch', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: String(orderId),
      p_warehouse_id: to
    });
    if (error) {
      alert(/could not find the function|schema cache/i.test(error.message)
        ? 'Pickup Branch isn\'t set up yet - run sql/supabase_online_order_pickup_branch.sql.' : error.message);
      return;
    }
    delete document.getElementById('ocPickupEdit').dataset.orderId;
    await refreshCurrentOrders();
  } finally {
    btn.disabled = false;
  }
}

// Every active warehouse, loaded once, for the branch picker (value = warehouse ID).
let branchWarehouses = null;
async function fillBranchSelect(o) {
  const select = document.getElementById('ocBranchSelect');
  if (!canMoveOrderBranch()) {
    // Older AO- rule: the two bot branches by name (admin_set_portal_order_branch).
    select.innerHTML = '<option value="Amaya">Amaya</option><option value="GMA">GMA</option>';
    select.value = /gma/i.test(o.warehouse_name || '') ? 'GMA' : 'Amaya';
    return;
  }
  if (!branchWarehouses) {
    const { data, error } = await supabaseClient.rpc('staff_search_warehouses', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_search: null,
      p_limit: 100
    });
    branchWarehouses = error ? [] : (data || []);
  }
  const list = [...branchWarehouses];
  if (o.location_id && !list.some((w) => String(w.id) === String(o.location_id))) {
    list.unshift({ id: o.location_id, name: o.warehouse_name || o.location_id });
  }
  select.innerHTML = list.map((w) => `<option value="${escapeHtml(String(w.id))}">${escapeHtml(w.name || w.id)}</option>`).join('');
  select.value = String(o.location_id || '');
}

async function saveCardBranch() {
  const orderId = openCardOrderId;
  const o = findFlatOrder(orderId);
  if (!o) return;
  const select = document.getElementById('ocBranchSelect');
  const btn = document.getElementById('ocBranchSaveBtn');

  if (!canMoveOrderBranch()) {
    const branch = select.value;
    if (!confirm(`Move order ${orderId} to the ${branch} warehouse?`)) return;
    btn.disabled = true;
    const { error } = await supabaseClient.rpc('admin_set_portal_order_branch', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: String(orderId),
      p_location: branch
    });
    btn.disabled = false;
    if (error) { alert(error.message); return; }
    delete document.getElementById('ocBranchEdit').dataset.orderId;
    await refreshCurrentOrders();
    return;
  }

  const warehouseId = select.value;
  if (String(warehouseId) === String(o.location_id || '')) { alert(`Order ${orderId} is already at this branch.`); return; }
  const args = {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId),
    p_warehouse_id: warehouseId
  };
  btn.disabled = true;
  btn.textContent = 'Checking...';
  try {
    // Dry run first: the warnings (reserved units / a Production Order at the old branch) before confirming.
    const { data: check, error: checkError } = await supabaseClient.rpc('staff_change_online_order_branch', { ...args, p_dry_run: true });
    if (checkError) {
      alert(/could not find the function|schema cache/i.test(checkError.message)
        ? 'Moving orders isn\'t set up yet - run sql/supabase_online_order_change_branch.sql.' : checkError.message);
      return;
    }
    const info = check?.[0] || {};
    const warnings = info.warnings || [];
    if (!confirm(`Move order ${orderId} from ${info.from_warehouse || 'its branch'} to ${info.to_warehouse}?`
      + (warnings.length ? `\n\nHeads up - kept with the order:\n- ${warnings.join('\n- ')}` : ''))) return;

    btn.textContent = 'Moving...';
    const { error } = await supabaseClient.rpc('staff_change_online_order_branch', { ...args, p_dry_run: false });
    if (error) { alert(error.message); return; }
    delete document.getElementById('ocBranchEdit').dataset.orderId;
    stockStatusCache.delete(String(orderId)); // re-checked at the new branch
    await refreshCurrentOrders();
  } finally {
    btn.disabled = false;
    btn.textContent = canMoveOrderBranch() ? 'Move' : 'Save';
  }
}

// A portal order (AO-, made by Confirm Order) on an account that sees prices, whose payments can still
// be added / fixed - every status except Cancelled / Returned. Per "once the order is shipped or delivered ... there are floating payments that not yet
// fulfilled can a user manually fulfill it?" - a balance collected on delivery (COD) or paid after
// shipping has to be recordable, so Shipped / Delivered / Completed stay open here
// (sql/supabase_ao_order_payment_closed_orders.sql relaxes the server check to match).
function isPayablePortalOrder(o) {
  if (!o || hidePrices() || myAssignmentsLocked) return false;
  if (!String(o.order_id || '').startsWith('AO-')) return false;
  return !['cancelled', 'canceled', 'returned', 'returning'].includes((o.status || '').trim().toLowerCase());
}

// Payment tab: the AO order's payments with Edit / Delete / Add (renderAoPayments, js/onlineNewOrders.js) -
// per "can we also let the user to modify the payment in the order even though its new and confirmed".
// getBalance feeds the "Settle balance" shortcut (records the remaining balance in one click).
function renderOrderCardAoPayments(o) {
  const show = isPayablePortalOrder(o) && typeof renderAoPayments === 'function';
  document.getElementById('ocAoPaymentsBlock').classList.toggle('hidden', !show);
  if (!show) return;
  const orderId = String(o.order_id);
  renderAoPayments(document.getElementById('ocAoPayments'), orderId, async () => {
    await refreshCurrentOrders();
    if (openCardOrderId === orderId) loadOrderCardPaymentMethods(orderId);
  }, { getBalance: () => Number(findFlatOrder(orderId)?.balance) || 0 });
}

async function saveCardDeliveryFee() {
  const orderId = openCardOrderId;
  if (!orderId) return;
  const raw = document.getElementById('ocDeliveryFeeInput').value.trim();
  const fee = raw === '' ? 0 : parseFloat(raw);
  if (!(fee >= 0)) {
    alert('Enter a delivery fee of 0 or more.');
    return;
  }
  const btn = document.getElementById('ocDeliveryFeeSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await supabaseClient.rpc('admin_set_portal_order_delivery_fee', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId),
    p_delivery_fee: fee
  });
  btn.disabled = false;
  btn.textContent = 'Save';
  if (error) {
    alert(error.message);
    return;
  }
  // Let the refresh re-prefill the box with the saved value.
  delete document.getElementById('ocDeliveryFeeEdit').dataset.orderId;
  await refreshCurrentOrders();
}

// Delivery tab's Shipping Address / Shipping Contact Number - per "can we apply that to the Address
// too? add a new field Shipping address, Shipping contact number". Read via
// admin_get_order_shipping_details (ShippingPhone isn't in the list); editable on the same orders as the
// fee (canEditCardShippingDetails - any open delivery order, Pancake ones included). Hidden from maker-only accounts.
// The inputs aren't refilled on a refresh of the same order, so typing isn't wiped (same as the fee).
async function fillShippingFields(o) {
  const show = !hidePrices();
  document.getElementById('ocShippingAddressRow').classList.toggle('hidden', !show);
  document.getElementById('ocShippingPhoneRow').classList.toggle('hidden', !show);
  if (!show) return;

  const key = String(o.order_id);
  const editable = canEditCardShippingDetails(o);
  const addressEdit = document.getElementById('ocShippingAddressEdit');
  document.getElementById('ocShippingAddress').classList.toggle('hidden', editable);
  document.getElementById('ocShippingPhone').classList.toggle('hidden', editable);
  addressEdit.classList.toggle('hidden', !editable);
  document.getElementById('ocShippingPhoneEdit').classList.toggle('hidden', !editable);
  if (addressEdit.dataset.orderId === key) return;
  addressEdit.dataset.orderId = key;

  setCardText('ocShippingAddress', o.shipping_address);
  setCardText('ocShippingPhone', '');
  document.getElementById('ocShippingAddressInput').value = o.shipping_address || '';
  document.getElementById('ocShippingPhoneInput').value = '';

  const { data, error } = await supabaseClient.rpc('admin_get_order_shipping_details', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: key
  });
  const row = !error && data && data[0];
  if (error) console.error('admin_get_order_shipping_details failed:', error);
  if (!row || addressEdit.dataset.orderId !== key) return;
  setCardText('ocShippingAddress', row.shipping_address);
  setCardText('ocShippingPhone', row.shipping_phone);
  document.getElementById('ocShippingAddressInput').value = row.shipping_address || '';
  document.getElementById('ocShippingPhoneInput').value = row.shipping_phone || '';
}

// Also copies the new address / number onto the order's Delivery calendar stops (server side), which
// re-plot on the map the next time that day is opened.
async function saveCardShippingDetails() {
  const orderId = openCardOrderId;
  if (!orderId) return;
  const btn = document.getElementById('ocShippingSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await supabaseClient.rpc('admin_set_portal_order_shipping_details', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId),
    p_shipping_address: document.getElementById('ocShippingAddressInput').value.trim(),
    p_shipping_phone: document.getElementById('ocShippingPhoneInput').value.trim()
  });
  btn.disabled = false;
  btn.textContent = 'Save';
  if (error) {
    alert(error.message);
    return;
  }
  delete document.getElementById('ocShippingAddressEdit').dataset.orderId;
  await refreshCurrentOrders();
}

// Shared by the next-step button (list / card) and the Dispatcher's phone card. Per "in the dispatcher..
// can they do partial release only": opens the Release dialog (openReleaseDialog) - all or some lines.
// Orders with no lines on file fall back to the plain whole-order Mark Shipped below.
async function markOrderShipped(orderId, btn) {
  const o = findFlatOrder(orderId);
  if (!o || !canMarkShipped(o)) return;
  btn.disabled = true;
  const { data: lines, error } = await supabaseClient.rpc('staff_get_online_order_release_lines', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(o.order_id)
  });
  btn.disabled = false;
  // Quietly the old whole-order flow until supabase_online_order_partial_release.sql is run.
  if (error) console.warn('staff_get_online_order_release_lines:', error.message);
  if (!error && lines?.length) {
    openReleaseDialog(o, lines);
    return;
  }
  await markOrderShippedWhole(o, btn);
}

// Balance guard - per "is it possible to put a guard there checking if the order has a balance?": a
// Dispatcher can't ship (Mark Shipped / the last release) while the order still has a balance; a Super
// User / Production Manager can, after a warning (COD, credit customers). Partial releases aren't checked.
// The server enforces the same (_online_order_ship_balance_block,
// supabase_online_order_mark_shipped_any_dispatcher.sql + supabase_online_order_partial_release.sql).
function shipBalanceDue(o) {
  const b = Number(o?.balance) || 0;
  return b > 0.009 ? b : 0;
}

function canShipWithBalance() {
  return !!(currentSession?.isSuperUser || currentSession?.isProductionManager);
}

function pesoText(n) {
  return '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Prefix for a manager's ship confirmation when there is still money to collect.
function shipBalanceWarning(o) {
  const due = shipBalanceDue(o);
  return due ? `⚠ This order still has a balance of ${pesoText(due)}.\n\n` : '';
}

// Per "put a link for the order if they have a conversations": the GMA Conversations thread of a
// conversation-created order (gma-conversations.html?psid=..., opened in a new tab), for staff who can
// open that page - never a Dispatcher ("no need to show conversations to the dispatcher"), unless they're
// also a Super User. Pancake-page orders have no portal conversation - null.
function canOpenConversations() {
  if (currentSession?.isSuperUser) return true;
  if ((currentSession?.staffRoles || []).includes('Dispatcher')) return false;
  return !!currentSession?.isConversationsStaff;
}

async function conversationLinkFor(o) {
  if (!o?.is_gma_order || !canOpenConversations()) return null;
  const psid = await getGmaPsid(String(o.order_id));
  if (!psid) return null;
  const params = new URLSearchParams({ psid });
  if (o.customer_name) params.set('name', o.customer_name);
  return `gma-conversations.html?${params}`;
}

function shipBalanceText(due) {
  return `This order still has a balance of ${pesoText(due)}. Double-check the payment with the team first before shipping out.`;
}

async function markOrderShippedWhole(o, btn) {
  const due = shipBalanceDue(o);
  if (due && !canShipWithBalance()) {
    const link = await conversationLinkFor(o);
    const ok = await confirmAction({
      caption: 'BALANCE DUE',
      title: orderLabel(o),
      message: shipBalanceText(due) + (link ? '\n\nOpen the customer\'s conversation to check what they sent.' : ''),
      confirmLabel: link ? 'View Conversation' : 'OK'
    });
    if (ok && link) window.open(link, '_blank');
    return;
  }
  const ok = await confirmWithPhoto({
    caption: 'MARK SHIPPED',
    title: orderLabel(o),
    message: `${shipBalanceWarning(o)}Has this order been shipped / handed to the customer?\n\nTake a photo of what is leaving first. It changes to Shipped${(currentSession?.staffRoles || []).includes('Dispatcher') ? ', and you are recorded as its dispatcher' : ''}. No message is sent to the customer.`,
    confirmLabel: 'Yes, Mark Shipped',
    tone: 'is-ship',
    refId: o.order_id,
    label: 'Released - Shipped'
  });
  if (!ok) return;
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('admin_mark_online_order_shipped', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(o.order_id)
  });
  btn.disabled = false;
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) {
    alert(error?.message || result?.message || 'Could not mark as shipped.');
    return;
  }
  if (openCardOrderId === String(o.order_id) && myAssignmentsLocked) closeOrderCard();
  await refreshCurrentOrders();
  if (!myAssignmentsLocked && !document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
  await postShipPhotoToFacebook(o);
}

// ---------------------------------------------------------------- Ship photo -> branch Facebook Page
// Per "can we apply this auto post to facebook for dispatchers if the location/warehouse is GMA ?"
// and "... to RSPetStop Page too? this is for amaya warehouse": once a Dispatcher's order is fully
// Shipped (not a partial release), the proof photo they just took is watermarked (AI Bot Setup >
// Facebook Posts defaults, js/facebookPostShared.js) and posted by facebook-page-post 'post_ship'
// with the Dispatch caption (the item only - no customer, address or city): GMA orders to the GMA
// Page, Amaya orders to the RS Pet Stop Page. The server re-checks Shipped + branch and posts each
// order at most ONCE (supabase_online_order_ship_post.sql, supabase_online_order_ship_post_amaya.sql).
// Facebook failing never undoes the Shipped status. No photo (Proof Photos switched off in General
// Setup) -> no post.
// Advance orders too (per "i want it to advance orders too if possible"): `advance` = o is an advance
// row, posted as order_id 'ADV-<no>' by its "Warehouse" branch - by a Dispatcher or whoever may mark it
// Shipped (Super User / Production Manager) - sql/supabase_advance_order_ship_post.sql.
function shipPostPageName(branch) {
  if (/gma/i.test(branch || '')) return 'GMA Facebook Page';
  if (/amaya/i.test(branch || '')) return 'RS Pet Stop Facebook Page';
  return null;
}

async function postShipPhotoToFacebook(o, advance = false) {
  const photo = lastProofPhoto;
  lastProofPhoto = null;
  const refId = String(advance ? o.transaction_no : o.order_id);
  const pageName = shipPostPageName(advance ? o.warehouse : o.warehouse_name);
  const canPost = (currentSession?.staffRoles || []).includes('Dispatcher')
    || (advance && (currentSession?.isSuperUser || currentSession?.isProductionManager));
  if (!canPost || !pageName) return;
  if (!photo || photo.refId !== refId || photo.label !== 'Released - Shipped') return;

  let imageBase64;
  showSendStatusBanner(`Shipped! Posting the photo to the ${pageName}...`);
  try {
    const [settings] = await Promise.all([loadFacebookPostSettings(), logoImg ? null : loadCompanyLogo()]);
    const objectUrl = URL.createObjectURL(photo.file);
    try {
      const img = await loadImage(objectUrl, false);
      imageBase64 = renderWatermarkedPhoto(img, watermarkOptionsFromSettings(settings)).split(',')[1];
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch (err) {
    hideSendStatusBanner();
    alert(`Shipped, but the photo could not be prepared for Facebook: ${err.message}`);
    return;
  }

  // Try Again only re-sends this request; the server refuses a second post of the same order.
  for (;;) {
    try {
      await callFacebookPostFunction(currentSession, imageBase64, { action: 'post_ship', order_id: advance ? `ADV-${refId}` : refId });
      showSendStatusBanner(`✅ Posted to the ${pageName}.`);
      setTimeout(hideSendStatusBanner, 3000);
      return;
    } catch (err) {
      hideSendStatusBanner();
      if (/already posted|being posted|only gma|not shipped/i.test(err.message)) return;
      if (!confirm(`The order is Shipped, but the Facebook post did not go out:\n${err.message}\n\nTry posting again?`)) return;
      showSendStatusBanner(`Posting the photo to the ${pageName}...`);
    }
  }
}

// ---------------------------------------------------------------- Release (partial / full shipping)
// Each line: tick + how many leave now (defaults to everything left). Untouched lines stay pending.
// admin_release_online_order_lines re-checks the remaining quantities server-side; the batch that
// releases the last unit marks the order Shipped in the portal and Pancake.
let releaseOrderId = null;
let releaseConversationLink = null; // conversationLinkFor - shown in the balance note

function openReleaseDialog(o, lines) {
  releaseOrderId = String(o.order_id);
  releaseConversationLink = null;
  if (shipBalanceDue(o)) {
    conversationLinkFor(o).then((link) => {
      if (releaseOrderId !== String(o.order_id)) return;
      releaseConversationLink = link;
      updateReleaseDialogState();
    });
  }
  document.getElementById('releaseTitle').textContent = orderLabel(o);
  document.getElementById('releaseLines').innerHTML = lines.map((l) => {
    const left = Number(l.remaining_qty) || 0;
    const released = Number(l.released_qty) || 0;
    const sub = `Ordered ${Number(l.ordered_qty)}${released ? ` · ${released} already released` : ''}${left ? ` · ${left} left` : ''}`;
    return `<div class="oo-rl-line${left ? '' : ' is-done'}" data-line-id="${escapeHtml(l.line_id)}" data-left="${left}">
      <input type="checkbox" ${left ? 'checked' : 'disabled'} aria-label="Release ${escapeHtml(l.description || l.item_code || '')}" />
      <span class="oo-rl-info"><b>${escapeHtml(l.description || l.item_code || l.line_id)}</b><small>${left ? escapeHtml(sub) : '&#10003; All released'}</small></span>
      ${left ? `<span class="oo-rl-qtywrap">Qty <input type="number" class="oo-rl-qty" min="1" max="${left}" step="1" value="${left}" inputmode="numeric" aria-label="Quantity to release" /> of ${left}</span>` : ''}
    </div>`;
  }).join('');
  document.getElementById('releaseNote').value = '';
  document.getElementById('releaseError').classList.add('hidden');
  updateReleaseDialogState();
  document.getElementById('releaseDialog').classList.remove('hidden');
}

function closeReleaseDialog() {
  releaseOrderId = null;
  document.getElementById('releaseDialog').classList.add('hidden');
}

function releaseSelection() {
  return [...document.querySelectorAll('#releaseLines .oo-rl-line')].map((row) => {
    const left = Number(row.dataset.left) || 0;
    const qtyInput = row.querySelector('.oo-rl-qty');
    const picked = !!row.querySelector('input[type="checkbox"]')?.checked && left > 0;
    return { line_id: row.dataset.lineId, left, quantity: picked ? Number(qtyInput?.value) || 0 : 0 };
  });
}

// Keeps "Release everything left" and the button label in step with the picks: the label says whether
// this batch ships the order or leaves part of it pending.
function updateReleaseDialogState() {
  document.querySelectorAll('#releaseLines .oo-rl-line').forEach((row) => {
    row.classList.toggle('is-picked', !!row.querySelector('input[type="checkbox"]')?.checked && Number(row.dataset.left) > 0);
  });
  const sel = releaseSelection().filter((s) => s.left > 0);
  const all = sel.length > 0 && sel.every((s) => s.quantity >= s.left);
  const any = sel.some((s) => s.quantity > 0);
  document.getElementById('releaseAll').checked = all;
  // Balance guard (see shipBalanceDue): a Dispatcher may release part of it, not the last of it.
  const due = shipBalanceDue(findFlatOrder(releaseOrderId));
  const blocked = all && due > 0 && !canShipWithBalance();
  const note = document.getElementById('releaseBalanceNote');
  note.classList.toggle('hidden', !due);
  const noteText = !due ? ''
    : canShipWithBalance() ? `Balance ${pesoText(due)} is still due. Releasing everything ships the order anyway.`
    : `${shipBalanceText(due)} You can still release some items now.`;
  note.innerHTML = escapeHtml(noteText)
    + (due && releaseConversationLink ? ` <a href="${escapeHtml(releaseConversationLink)}" target="_blank" rel="noopener">View conversation &rsaquo;</a>` : '');
  const btn = document.getElementById('saveReleaseBtn');
  btn.textContent = blocked ? 'Release All - Balance Due' : all ? 'Release All - Mark Shipped' : 'Release Selected (Partial)';
  btn.disabled = !any || blocked;
}

async function saveRelease() {
  const o = findFlatOrder(releaseOrderId);
  const errorEl = document.getElementById('releaseError');
  const fail = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const sel = releaseSelection().filter((s) => s.quantity > 0);
  if (!o) return closeReleaseDialog();
  if (!sel.length) return fail('Tick at least one item to release.');
  const bad = sel.find((s) => !Number.isInteger(s.quantity) || s.quantity < 1 || s.quantity > s.left);
  if (bad) return fail(`Quantity must be a whole number from 1 to ${bad.left}.`);
  const full = releaseSelection().every((s) => s.quantity >= s.left);

  const count = sel.reduce((n, s) => n + s.quantity, 0);
  const ok = await confirmWithPhoto(full
    ? {
      caption: 'RELEASE ALL - MARK SHIPPED',
      title: orderLabel(o),
      message: `${shipBalanceWarning(o)}Release everything that is left?\n\nTake a photo of what is leaving first. The order changes to Shipped${(currentSession?.staffRoles || []).includes('Dispatcher') ? ', and you are recorded as its dispatcher' : ''}. No message is sent to the customer.`,
      confirmLabel: 'Yes, Mark Shipped',
      tone: 'is-ship',
      refId: o.order_id,
      label: 'Released - Shipped'
    }
    : {
      caption: 'PARTIAL RELEASE',
      title: orderLabel(o),
      message: `Release ${count} item(s) now?\n\nTake a photo of what is leaving first. The rest stays pending - the order stays in To Ship until everything is released.`,
      confirmLabel: 'Yes, Release',
      tone: 'is-ship',
      refId: o.order_id,
      label: `Released (partial, ${count} item${count === 1 ? '' : 's'})`
    });
  if (!ok) return;

  const btn = document.getElementById('saveReleaseBtn');
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('admin_release_online_order_lines', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: releaseOrderId,
    p_lines: sel.map((s) => ({ line_id: s.line_id, quantity: s.quantity })),
    p_note: document.getElementById('releaseNote').value.trim() || null
  });
  btn.disabled = false;
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) return fail(error?.message || result?.message || 'Could not release.');

  const orderId = releaseOrderId;
  closeReleaseDialog();
  if (result.fully_shipped && openCardOrderId === orderId && myAssignmentsLocked) closeOrderCard();
  await refreshCurrentOrders();
  if (openCardOrderId === orderId) loadOrderCardReleaseHistory(orderId);
  if (!myAssignmentsLocked && !document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
  if (!result.fully_shipped) {
    // Partial batch: offer the Partial Delivery Slip (what's in this delivery + what's still to come).
    if (confirm(`${result.message}\n\nPrint the Partial Delivery Slip for this batch now?`)) {
      window.open(partialDeliverySlipUrl(orderId, result.batch_no), '_blank', 'noopener');
    }
  } else await postShipPhotoToFacebook(o);
}

function wireReleaseDialog() {
  const box = document.getElementById('releaseLines');
  box.addEventListener('change', (e) => {
    const row = e.target.closest('.oo-rl-line');
    // Typing a quantity ticks the line; clearing it to 0 unticks it.
    if (row && e.target.classList.contains('oo-rl-qty')) {
      row.querySelector('input[type="checkbox"]').checked = Number(e.target.value) > 0;
    }
    updateReleaseDialogState();
  });
  box.addEventListener('input', updateReleaseDialogState);
  // Tapping anywhere on a row toggles its tick (bigger target than the checkbox on a phone).
  box.addEventListener('click', (e) => {
    const row = e.target.closest('.oo-rl-line');
    if (!row || row.classList.contains('is-done') || e.target.closest('input')) return;
    const cb = row.querySelector('input[type="checkbox"]');
    cb.checked = !cb.checked;
    if (cb.checked && !(Number(row.querySelector('.oo-rl-qty').value) > 0)) row.querySelector('.oo-rl-qty').value = row.dataset.left;
    updateReleaseDialogState();
  });
  document.getElementById('releaseAll').addEventListener('change', (e) => {
    document.querySelectorAll('#releaseLines .oo-rl-line').forEach((row) => {
      const left = Number(row.dataset.left) || 0;
      if (!left) return;
      row.querySelector('input[type="checkbox"]').checked = e.target.checked;
      if (e.target.checked) row.querySelector('.oo-rl-qty').value = left;
    });
    updateReleaseDialogState();
  });
  document.getElementById('saveReleaseBtn').addEventListener('click', saveRelease);
  document.getElementById('cancelReleaseBtn').addEventListener('click', closeReleaseDialog);
  document.getElementById('closeReleaseBtn').addEventListener('click', closeReleaseDialog);
  document.addEventListener('keydown', (e) => {
    // The confirm dialog on top handles its own Escape (capture phase) first.
    if (e.key === 'Escape' && !document.getElementById('releaseDialog').classList.contains('hidden')
      && document.getElementById('confirmActionDialog').classList.contains('hidden')) closeReleaseDialog();
  });
}

// Order card: every release batch, newest first. Hidden until something has been released.
async function loadOrderCardReleaseHistory(orderId) {
  const tab = document.getElementById('orderCardReleaseTab');
  const r = findFlatOrder(orderId)?.release;
  tab.classList.toggle('hidden', !r);
  if (!r) return;
  document.getElementById('orderCardReleaseSummary').textContent =
    `${Number(r.released_qty)} of ${Number(r.ordered_qty)} released in ${r.batches} batch${r.batches === 1 ? '' : 'es'}`;
  const body = document.getElementById('ocReleaseBody');
  body.innerHTML = '<tr><td colspan="6" class="cell-msg">Loading...</td></tr>';
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_release_history', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  if (openCardOrderId !== String(orderId)) return;
  if (error) {
    body.innerHTML = `<tr><td colspan="6" class="cell-msg error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }
  const fmt = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  // Print (Partial Delivery Slip, partial-delivery.html) on the first row of each batch.
  const seen = new Set();
  body.innerHTML = (data || []).map((h) => {
    const first = !seen.has(h.batch_no);
    seen.add(h.batch_no);
    return `
    <tr>
      <td>#${h.batch_no}</td>
      <td>${escapeHtml(fmt(h.released_at))}<small class="oo-rh-sub">by ${escapeHtml(h.released_by_name || '')}</small></td>
      <td>${escapeHtml(h.description || '')}</td>
      <td class="num">${Number(h.quantity)}</td>
      <td>${escapeHtml(h.note || '')}</td>
      <td>${first ? `<a class="btn" style="padding:2px 8px;font-size:12px;white-space:nowrap;" target="_blank" rel="noopener" title="Print the delivery slip for batch #${h.batch_no}: this delivery, delivered before, still to deliver" href="${partialDeliverySlipUrl(orderId, h.batch_no)}">&#128424; Print</a>` : ''}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="cell-msg">Nothing released yet.</td></tr>';
}

function partialDeliverySlipUrl(orderId, batchNo) {
  const pickup = otherPickupBranch(findFlatOrder(orderId)); // "Pick up at" line (Pickup Branch)
  return `partial-delivery.html?order=${encodeURIComponent(orderId)}${batchNo ? `&batch=${batchNo}` : ''}${pickup ? `&pickup=${encodeURIComponent(pickup)}` : ''}`;
}

function wireNextStepButtons() {
  // Wired for everyone: walk-in Mark Picked Up is for any staff, not just Production Managers / makers
  // (the button stays hidden whenever nextStepFor has nothing for this user).
  document.getElementById('listNextStepBtn').addEventListener('click', (e) => selectedOrderId && handleNextStepClick(selectedOrderId, e.currentTarget));
  document.getElementById('cardNextStepBtn').addEventListener('click', (e) => openCardOrderId && handleNextStepClick(openCardOrderId, e.currentTarget));
}

// ---------------------------------------------------------------- Send back for rework
// Per "a production manager can click a button reassign after production done so it will go back to
// the maker has issue or if needed to rework" - clears the chosen parts' done marks with a reason
// (admin_send_back_online_order_production), so they return to that maker's My Assignments.
let sendBackOrderId = null;

function doneParts(o) {
  return neededProductionRoles(o).filter((role) => o.production_done?.[role]);
}

// Parts the Send Back dialog offers: in production, the parts marked done (as before). After-sales
// (Shipped / Delivered...), any part with a maker assigned and no open rework yet - older orders may
// never have had a done mark.
function sendBackParts(o) {
  if (!o) return [];
  if (isProductionOpen(o)) return doneParts(o);
  if (!isClosedForReworkOnly(o)) return [];
  return neededProductionRoles(o).filter((role) => o[`assigned_${MAKER_ROLES[role].field}`]
    && !(o.rework?.[role] && !o.production_done?.[role]));
}

function updateSendBackButton(btnId, o) {
  const btn = document.getElementById(btnId);
  btn.classList.toggle('hidden', !canAssignOrders());
  const parts = sendBackParts(o);
  btn.disabled = !parts.length;
  btn.title = !o ? 'Select an order'
    : parts.length ? (isProductionOpen(o) ? 'Send finished parts back to the maker for rework'
      : `After-sales rework - send a part back to its maker (the order stays ${o.status})`)
    : isClosedForReworkOnly(o) ? 'Every part is already sent back, or has no maker assigned'
    : !isProductionOpen(o) ? `This order is already ${o.status}`
    : 'No part of this order has been marked done yet';
}

function openSendBackDialog(orderId) {
  const o = findFlatOrder(orderId);
  const parts = sendBackParts(o);
  if (!parts.length) return;
  sendBackOrderId = String(o.order_id);
  document.getElementById('sendBackTitle').textContent = `${o.order_id}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  document.getElementById('sendBackAfterSalesNote').classList.toggle('hidden', isProductionOpen(o));
  document.getElementById('sendBackAfterSalesStatus').textContent = o.status || '';
  document.getElementById('sendBackParts').innerHTML = parts.map((role) => {
    const d = o.production_done?.[role];
    const field = MAKER_ROLES[role].field;
    const who = d ? (d.done_by_name || d.done_by) : (o[`assigned_${field}_name`] || o[`assigned_${field}`]);
    const when = d?.done_at ? new Date(d.done_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    return `<label class="oo-sb-part"><input type="checkbox" value="${role}" />
      <span><b>${escapeHtml(MAKER_ROLES[role].label)}</b> - ${escapeHtml(who || '')}<small>${when ? 'Done ' + escapeHtml(when) : d ? '' : 'Not marked done'}</small></span></label>`;
  }).join('');
  document.getElementById('sendBackReason').value = '';
  document.getElementById('sendBackError').classList.add('hidden');
  document.getElementById('sendBackDialog').classList.remove('hidden');
  document.getElementById('sendBackReason').focus();
}

function closeSendBackDialog() {
  sendBackOrderId = null;
  document.getElementById('sendBackDialog').classList.add('hidden');
}

async function saveSendBack() {
  const cardOrderId = openCardOrderId;
  const errorEl = document.getElementById('sendBackError');
  const roles = [...document.querySelectorAll('#sendBackParts input:checked')].map((i) => i.value);
  const reason = document.getElementById('sendBackReason').value.trim();
  const fail = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  if (!roles.length) return fail('Pick at least one part to send back.');
  if (!reason) return fail('Please give a reason so the maker knows what to fix.');

  const btn = document.getElementById('saveSendBackBtn');
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('admin_send_back_online_order_production', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: sendBackOrderId,
    p_roles: roles,
    p_reason: reason
  });
  btn.disabled = false;
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) return fail(error?.message || result?.message || 'Could not send back.');

  closeSendBackDialog();
  await refreshCurrentOrders();
  if (cardOrderId && openCardOrderId === cardOrderId) loadOrderCardReworkHistory(cardOrderId);
  if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
}

function wireSendBackDialog() {
  if (!canAssignOrders()) return;
  document.getElementById('listSendBackBtn').addEventListener('click', () => selectedOrderId && openSendBackDialog(selectedOrderId));
  document.getElementById('cardSendBackBtn').addEventListener('click', () => openCardOrderId && openSendBackDialog(openCardOrderId));
  document.getElementById('saveSendBackBtn').addEventListener('click', saveSendBack);
  document.getElementById('cancelSendBackBtn').addEventListener('click', closeSendBackDialog);
  document.getElementById('closeSendBackBtn').addEventListener('click', closeSendBackDialog);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('sendBackDialog').classList.contains('hidden')) closeSendBackDialog();
  });
}

async function handleProductionDoneClick(orderId, btn) {
  const o = findFlatOrder(orderId);
  if (!o) return;
  const mine = myProductionRoles(o);
  if (!mine.length) return;
  const undo = mine.every((role) => o.production_done?.[role]);
  const parts = mine.map((r) => MAKER_ROLES[r].label.replace(' Maker', '').toLowerCase()).join(' and ');
  const ok = undo
    ? await confirmAction({
      caption: 'UNDO PRODUCTION DONE',
      title: orderLabel(o),
      message: `Undo Production Done for your part (${parts})?\n\nIt goes back to being in production.`,
      confirmLabel: 'Yes, Undo',
      tone: 'is-undo'
    })
    : await confirmWithPhoto({
      caption: 'PRODUCTION DONE',
      title: orderLabel(o),
      message: `Is your part (${parts}) completely finished?\n\nTake a photo of the finished ${parts} first.${myAssignmentsOnly ? ' The order will leave your list.' : ''}`,
      confirmLabel: 'Yes, Production Done',
      tone: 'is-done',
      refId: o.order_id,
      label: `Production Done (${parts})`
    });
  if (!ok) return;

  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('staff_set_online_order_production_done', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(o.order_id),
    p_done: !undo
  });
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) {
    alert(error?.message || result?.message || 'Could not update production.');
  } else if (!undo && myAssignmentsOnly) {
    // Done orders drop out of My Assignments (supabase_online_order_my_assignments_hide_done.sql),
    // so close the order card and land the maker back on their list.
    if (openCardOrderId === orderId) closeOrderCard();
    alert(`Order ${o.order_id}: your part is marked done and it's now off your list.${result.all_done ? ' Every part is done - the Production Manager will finish it.' : ''}`);
  } else if (!undo && result.all_done) {
    alert(`Order ${o.order_id}: every part is done - it now shows as Production Done.`);
  }
  await refreshCurrentOrders();
  if (!myAssignmentsLocked && !document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
}

// Staff for one maker dropdown. Per "can you mix it for stand maker and tank maker": a top cover
// (CUSTOM-TOPCOVER) lands in the Stand slot and either maker can build it, so the Stand dropdown also
// lists Tank Makers in their own group. The server only accepts one there when the order's only stand
// work is a top cover (supabase_maker_top_cover_either_maker.sql).
function makerPoolOptionsHtml(role, currentUsername) {
  const own = productionMembers.filter((m) => (m.staff_roles || []).includes(MAKER_ROLES[role].staffRole));
  const extra = role === 'stand'
    ? productionMembers.filter((m) => (m.staff_roles || []).includes('TankMaker') && !own.includes(m))
    : [];
  const optionsHtml = (list) => list
    .map((m) => `<option value="${escapeHtml(m.username)}" ${currentUsername === m.username ? 'selected' : ''}>${escapeHtml(m.display_name)}</option>`)
    .join('');
  return {
    members: own.concat(extra),
    html: optionsHtml(own) + (extra.length ? `<optgroup label="Tank Makers (top cover only)">${optionsHtml(extra)}</optgroup>` : '')
  };
}

function makerSelectHtml(order, role, currentUsername) {
  const { members, html } = makerPoolOptionsHtml(role, currentUsername);
  let options = html;
  // An assignment made before roles existed (or to someone whose role was since removed) stays
  // visible instead of the dropdown silently showing blank - it just can't be re-picked.
  if (currentUsername && !members.some((m) => m.username === currentUsername)) {
    const name = order[`assigned_${MAKER_ROLES[role].field}_name`] || currentUsername;
    options += `<option value="${escapeHtml(currentUsername)}" selected disabled>${escapeHtml(name)} (no role)</option>`;
  }
  const label = MAKER_ROLES[role].label;
  // Assigning Tank Maker / Stand Maker / Dispatcher is the Production Manager's call (or a Super
  // User's) - supabase_production_manager_role.sql enforces the same server-side. Everyone else
  // sees who's assigned, read-only.
  const locked = !canAssignOrders();
  return `
    <select class="assign-maker-select" data-order-id="${escapeHtml(order.order_id)}" data-role="${role}" title="${locked ? label + ' - assigned by the Production Manager' : label}" style="max-width:150px;" ${locked ? 'disabled' : ''}>
      <option value="" ${!currentUsername ? 'selected' : ''}>&mdash; ${label} &mdash;</option>
      ${options}
    </select>
  `;
}

// Read-only "Tank: Juan · Stand: Pedro" for staff who can't assign (Online Order Staff cards).
function assignedNamesText(order) {
  const parts = [];
  if (order.has_aquarium_line) parts.push(`Tank: ${order.assigned_tank_maker ? escapeHtml(order.assigned_tank_maker_name || order.assigned_tank_maker) : '-'}`);
  if (order.has_stand_line) parts.push(`Stand: ${order.assigned_stand_maker ? escapeHtml(order.assigned_stand_maker_name || order.assigned_stand_maker) : '-'}`);
  return parts.length ? parts.join(' &middot; ') : '<span class="muted">-</span>';
}

function assignSelectHtml(order) {
  const parts = [];
  if (order.has_aquarium_line) parts.push(makerSelectHtml(order, 'tank', order.assigned_tank_maker));
  if (order.has_stand_line) parts.push(makerSelectHtml(order, 'stand', order.assigned_stand_maker));
  // No Dispatcher dropdown - per "dispatcher's dont need to be assigned. any dispatcher can mark an order
  // shipped". Whoever marks it Shipped is recorded as its Dispatcher (shown read-only once known).
  if (order.assigned_dispatcher) {
    parts.push(`<span class="muted" title="Recorded when the order was marked Shipped">Dispatcher: ${escapeHtml(order.assigned_dispatcher_name || order.assigned_dispatcher)}</span>`);
  }
  if (!parts.length) return '<span class="muted">-</span>';
  return `<div style="display:flex; flex-direction:column; gap:4px; align-items:flex-start;">${parts.join('')}</div>`;
}

function escapeHtml(value) {
  return (value ?? '').toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Pancake times come as 24-hour "HH:MM:SS" - shown as standard time ("4:17:00 PM").
function formatTime12(time) {
  const m = String(time || '').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return time || '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]}${m[3] ? ':' + m[3] : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

// Plain-text assignee for the list columns - '' when the order doesn't need that maker at all
// (no aquarium/stand line), so an empty cell reads differently from "needed but unassigned" (-).
function assigneeCellHtml(o, needed, username, name) {
  if (!needed) return '';
  return username ? escapeHtml(name || username) : '<span class="muted">-</span>';
}

// Makers assigned on the order's linked Production Order(s) for one part ('tank' / 'stand'), grouped
// by maker, each tagged with its PRD no(s) and a tick once that part is done on every one of them.
// skipUsername = the maker already shown from the order itself. Empty until
// sql/supabase_online_order_production_order_makers.sql has been run.
function prodMakersHtml(o, part, skipUsername) {
  const byMaker = new Map();
  (o.production_orders || []).forEach((p) => {
    const user = p[`${part}_maker`];
    if (!user || user === skipUsername) return;
    if (!byMaker.has(user)) byMaker.set(user, { name: p[`${part}_maker_name`] || user, nos: [], done: true });
    const m = byMaker.get(user);
    m.nos.push(p.production_order_no);
    if (!p[`${part}_done_at_utc`]) m.done = false;
  });
  return [...byMaker.values()].map((m) => `<span class="oo-prod-maker" title="${part === 'tank' ? 'Tank' : 'Stand'} Maker on ${escapeHtml(m.nos.join(', '))}">${escapeHtml(m.name)} <span class="muted">· ${escapeHtml(m.nos.join(', '))}</span>${m.done ? ' <span class="oo-done">&#10003; Done</span>' : ''}</span>`).join('<br>');
}

// List cell: the order's own assignee (+ done tick), plus any maker building it on a Production Order.
function makerCellHtml(o, part, needed, username, name) {
  const own = needed && username ? assigneeCellHtml(o, needed, username, name) + productionDoneTickHtml(o, part) : '';
  const prod = prodMakersHtml(o, part, own ? username : null);
  if (own || prod) return [own, prod].filter(Boolean).join('<br>');
  return needed ? assigneeCellHtml(o, needed, username, name) + productionDoneTickHtml(o, part) : '';
}

// Per "can you write it per field/column" - on the Walk-in list the POS note is split into its own
// columns (POS Receipt / Customer / Description / Items / Cashier), so the note column there is the
// print note only. The Online list hides these columns (css .oo-grid:not(.oo-walkin)) and keeps the
// combined POS cell, since most online orders have no POS note.
function isWalkinListLayout() {
  return !!document.querySelector('.oo-grid.oo-walkin');
}

// part: 'all' (Online list: Receipt / Customer / Description / Items / Cashier, hidden by css),
// 'desc' (Walk-in: Description + Items, shown beside Status) or 'rest' (Walk-in: Receipt / Customer
// / Cashier, after Print Note) - see WALKIN_LIST_LAYOUT.
function posFieldCellsHtml(o, part = 'all') {
  const rows = o?.pos_note ? parsePosDescription(o.pos_note) : [];
  const val = (label) => rows.find((r) => r.label === label)?.value || '';
  const items = val('Details').split(/\s*\|\|\s*/).filter(Boolean);
  // Anything else in the note (POS Discount, Discount Type, unlabelled text) rides along under Cashier.
  const extra = rows
    .filter((r) => !['Receipt', 'Customer', 'Description', 'Details', 'Cashier'].includes(r.label))
    .map((r) => (r.label ? `${r.label}: ${r.value}` : r.value));
  const receipt = `<td>${escapeHtml(val('Receipt'))}</td>` + `<td>${escapeHtml(val('Customer'))}</td>`;
  const desc = `<td>${escapeHtml(val('Description'))}</td>`
    + `<td class="oo-pos-items-cell"${items.length ? ` title="${escapeHtml(items.join('\n'))}"` : ''}>${items.map((d) => `<div class="oo-pos-item">${escapeHtml(d)}</div>`).join('')}</td>`;
  const cashier = `<td>${escapeHtml(val('Cashier'))}${extra.length ? `<div class="muted">${escapeHtml(extra.join(' · '))}</div>` : ''}</td>`;
  if (part === 'desc') return desc;
  if (part === 'rest') return receipt + cashier;
  return receipt + desc + cashier;
}

// List note cell: the print note and the POS description (posNoteListHtml), both when both exist.
// On the Walk-in list the POS parts have their own columns (posFieldCellsHtml), so print note only.
function noteCellHtml(o) {
  if (isWalkinListLayout()) return o.note_print ? escapeHtml(o.note_print) : '';
  const posHtml = posNoteListHtml(o);
  const pos = posHtml ? `${o.received_at_shop ? '' : '<b>POS:</b>'}${posHtml}` : '';
  const print = o.note_print ? `<div>${pos ? '<b>Print:</b> ' : ''}${escapeHtml(o.note_print)}</div>` : '';
  return (o.received_at_shop ? [pos, print] : [print, pos]).filter(Boolean).join('');
}

// Dispatch Date column (sql/supabase_online_orders_list_sort.sql dispatched_at / advance shipped_at):
// the date in the cell, the full date + time on hover. Blank until it's shipped / released / picked up.
function dispatchDateHtml(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return escapeHtml(value);
  return `<span title="${escapeHtml(d.toLocaleString())}">${escapeHtml(d.toLocaleDateString())}</span>`;
}

// BC list rows: data only, no buttons. Every action (Open / Send Photo / To-Ship Message / To Ship)
// lives on the action bar and works on the selected row (see wireOrderListActions), and the
// Order ID drills into the Online Order document (openOrderCard) the way a BC "No." field does.
// Assignments are edited on that document, not in the list.
function orderRowsHtml(orders) {
  // Walk-in list: no Confirmed By / Confirmed Date / Created By, and POS Description + Items sit
  // beside Status (WALKIN_LIST_LAYOUT reorders the header the same way).
  const walkin = isWalkinListLayout();
  return orders
    .map((o) => `
      <tr data-order-id="${escapeHtml(o.order_id)}" class="${String(o.order_id) === String(selectedOrderId) ? 'selected' : ''}">
        <td>${currentSession?.isSuperUser ? `<input type="checkbox" class="oo-row-check" data-check-order="${escapeHtml(o.order_id)}" ${checkedOrderIds.has(String(o.order_id)) ? 'checked' : ''} aria-label="Select order ${escapeHtml(o.order_id)}" />` : ''}<a class="bc-doc-no" href="#" data-open-order="${escapeHtml(o.order_id)}" title="Open this order">${escapeHtml(o.order_id)}</a></td>
        <td>${o.order_date || ''}</td>
        <td>${formatTime12(o.order_time)}</td>
        <td>${escapeHtml(o.customer_name)}</td>
        <td>${escapeHtml(o.warehouse_name || o.location_id)}</td>
        ${walkin ? '' : `<td>${pickupCellHtml(o)}</td>`}
        <td>${escapeHtml(listDisplayStatus(o))}${reworkCountBadgeHtml(o)}${deliveryTagHtml(o)}</td>
        ${walkin ? posFieldCellsHtml(o, 'desc') : `
        <td>${escapeHtml(o.confirmed_by)}</td>
        <td>${dispatchDateHtml(o.confirmed_at_utc)}</td>
        <td>${escapeHtml(o.created_by)}</td>`}
        <td>${makerCellHtml(o, 'tank', o.has_aquarium_line, o.assigned_tank_maker, o.assigned_tank_maker_name)}</td>
        <td>${makerCellHtml(o, 'stand', o.has_stand_line, o.assigned_stand_maker, o.assigned_stand_maker_name)}</td>
        <td>${assigneeCellHtml(o, true, o.assigned_dispatcher, o.assigned_dispatcher_name)}${productionDoneTickHtml(o, 'dispatcher')}</td>
        <td>${codBadgeHtml(o)} ${otherBranchBadgeHtml(o)} ${glassBadgeHtml(o)} ${customBadgeHtml(o)} ${gmaBadgeHtml(o)}</td>
        <td>${prodOrderBadgeHtml(o)}</td>
        <td>${noteCellHtml(o)}</td>
        ${posFieldCellsHtml(o, walkin ? 'rest' : 'all')}
        ${hidePrices() ? '' : `<td class="num">${o.delivery_fee ? Number(o.delivery_fee).toFixed(2) : ''}</td>`}
        <td>${o.for_delivery ? 'Yes' : 'No'}</td>
        <td>${o.estimated_delivery_date || ''}</td>
        <td>${dispatchDateHtml(o.dispatched_at)}</td>
        <td>${o.last_updated_at ? new Date(o.last_updated_at).toLocaleString() : ''}</td>
      </tr>
    `)
    .join('');
}

// Phone view of the Online / Walk-in list (#orderPhoneCards) - per "i want a better view on my order
// list in my phone.. can see all statuses of orders and the details of orders". Same rows as the grid,
// one tappable card each (status colour, customer, handover + due date, makers, payment); css/bc-list.css
// shows it instead of the 25-column grid below 760px. Tap opens the Online Order document.
function phonePeso(value) {
  return '₱' + (Number(value) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function phoneStatusTone(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'cancelled' || s === 'canceled' || s === 'returned' || s === 'voided') return 'cancel';
  if (s === 'delivered' || s === 'completed') return 'done';
  if (s === 'shipped') return 'shipped';
  if (s === 'to ship' || s === 'for delivery') return 'ship';
  if (s === 'production done') return 'pdone';
  if (s === 'assigned') return 'assigned';
  if (s === 'to assign') return 'todo';
  return 'open';
}

function orderPhoneCardsHtml(orders) {
  return orders.map((o) => {
    const id = escapeHtml(o.order_id);
    const status = listDisplayStatus(o);
    const tone = phoneStatusTone(status);
    const closed = ['done', 'shipped', 'cancel'].includes(tone);
    const when = [o.order_date, formatTime12(o.order_time)].filter(Boolean).join(' · ');
    // Open orders count down to the due date; once it's out the door, when it left.
    const due = closed
      ? (o.dispatched_at ? `<span class="oo-eta"><b>${dispatchDateHtml(o.dispatched_at)}</b> <i>dispatched</i></span>` : '<span class="oo-eta none">-</span>')
      : etaHtml(o.estimated_delivery_date);
    const parts = neededProductionRoles(o).map((role) => {
      const field = MAKER_ROLES[role].field;
      const who = o[`assigned_${field}_name`] || o[`assigned_${field}`];
      const done = !!o.production_done?.[role];
      return `<span class="oo-pc-part${done ? ' done' : ''}${who ? '' : ' none'}"><b>${role === 'tank' ? 'Tank' : 'Stand'}</b> ${escapeHtml(who || 'Not assigned')}${done ? ' &#10003;' : ''}</span>`;
    });
    if (o.assigned_dispatcher) {
      parts.push(`<span class="oo-pc-part"><b>Dispatch</b> ${escapeHtml(o.assigned_dispatcher_name || o.assigned_dispatcher)}</span>`);
    }
    const balance = Number(o.balance) || 0;
    const pay = hidePrices() ? '' : `
        <div class="oo-pc-pay">
          <div><span>Total</span><b>${phonePeso(o.money_to_collect)}</b></div>
          <div><span>Paid</span><b>${phonePeso(o.amount_paid)}</b></div>
          <div class="${balance > 0.005 && tone !== 'cancel' ? 'due' : 'clear'}"><span>Balance</span><b>${balance > 0.005 ? phonePeso(balance) : 'Paid'}</b></div>
        </div>`;
    const badges = [codBadgeHtml(o), otherBranchBadgeHtml(o), glassBadgeHtml(o), customBadgeHtml(o), gmaBadgeHtml(o), prodOrderBadgeHtml(o), releaseBadgeHtml(o)].filter((b) => b && b.trim()).join(' ');
    const note = noteCellHtml(o);
    return `
      <article class="oo-pc tone-${tone}" data-open-order="${id}" role="button" tabindex="0" aria-label="Open order ${id}">
        <header class="oo-pc-head">
          <span class="oo-pc-id">#${id}</span>
          <span class="oo-pc-status">${escapeHtml(status)}</span>${reworkCountBadgeHtml(o)}${deliveryTagHtml(o)}
          <span class="oo-mc-chevron" aria-hidden="true">&rsaquo;</span>
        </header>
        <div class="oo-pc-customer">${escapeHtml(o.customer_name || 'No name on order')}</div>
        <div class="oo-pc-meta">${escapeHtml(when)}${o.warehouse_name || o.location_id ? ` · ${escapeHtml(o.warehouse_name || o.location_id)}` : ''}</div>
        <div class="oo-pc-due"><span class="oo-pc-handover">${o.for_delivery ? '&#128666; Delivery' : '&#127978; Pickup'}${otherPickupBranch(o) ? ` at ${escapeHtml(otherPickupBranch(o))}` : ''}</span>${due}</div>
        ${badges ? `<div class="oo-pc-badges">${badges}</div>` : ''}
        ${parts.length ? `<div class="oo-pc-parts">${parts.join('')}</div>` : ''}
        ${pay}
        ${note ? `<div class="oo-pc-note">${note}</div>` : ''}
      </article>`;
  }).join('');
}

// Stacked card for the grouped (Online Order Staff / mobile) view - one order's info as
// label/value rows instead of a wide table, so nothing gets clipped or forces horizontal
// scrolling on a phone. The "To Ship" button is only shown once an order is 'Printed' (same rule
// as the desktop list's To Ship action, see updateOrderActionState). "Send Photo" is detached from that gate entirely - it's always
// offered, independent of To Ship's status/enabled state (see handleSendPhotoClick).
function orderCardHtml(o) {
  const status = o.status || '';
  // Mirrors the desktop app's IsPrintedStatusForRow gate on MarkRowAsToShipAsync (OnlineOrdersForm.cs)
  // and admin_update_online_order_status' matching server-side check.
  // Custom orders still in production get no To Ship button at all (toShipProductionBlock).
  // Online Order Staff's next step (Ready to Ship / Assemble / Request Production / "Custom - needs
  // production") - see nextStepForOnlineOrderStaff. Stock status is prefetched for every card in loadOrders.
  const step = currentSession?.isOnlineOrderStaff ? nextStepFor(o) : null;
  const showToShipBtn = !toShipProductionBlock(o) && step?.action !== 'ship-stock'
    && (isPrintedOrder(o) || canToShipOrder(o));
  const stepBtn = step
    ? `<button type="button" class="btn ${step.action === 'ship-stock' && !step.disabled ? 'btn-primary' : 'btn-secondary'} btn-sm status-next-step-btn" data-action="${escapeHtml(step.action)}" title="${escapeHtml(step.title || '')}"${step.disabled ? ' disabled' : ''}>${escapeHtml(step.label)}</button>`
    : '';

  return `
    <div class="order-card" data-order-id="${o.order_id}">
      <div class="order-card-top">
        <span class="order-card-id">#${o.order_id || ''}</span>
        ${orderBadgesHtml(o)}
      </div>
      <div class="order-card-customer">${o.customer_name || 'No name on order'}</div>
      <div class="order-card-grid">
        <span class="order-card-label">Date</span><span>${o.order_date || ''} ${formatTime12(o.order_time)}</span>
        <span class="order-card-label">Warehouse</span><span>${o.warehouse_name || o.location_id || ''}</span>
        <span class="order-card-label">Delivery</span><span><span class="badge ${o.for_delivery ? 'badge-success' : 'badge-neutral'}">${o.for_delivery ? 'Yes' : 'No'}</span> ${o.estimated_delivery_date ? '&middot; ' + o.estimated_delivery_date : ''}</span>
        <span class="order-card-label">Confirmed By</span><span>${o.confirmed_by || '-'}</span>
        ${o.confirmed_at_utc ? `<span class="order-card-label">Confirmed Date</span><span>${escapeHtml(new Date(o.confirmed_at_utc).toLocaleString())}</span>` : ''}
        ${o.note_print ? `<span class="order-card-label">Print Note</span><span>${o.note_print}</span>` : ''}
        <span class="order-card-label">Assigned To</span><span>${canAssignOrders() ? assignSelectHtml(o) : assignedNamesText(o)}</span>
      </div>
      <div class="order-card-actions">
        <a class="btn btn-secondary btn-sm" href="online-order-lines.html?order=${encodeURIComponent(o.order_id)}">View Order Lines</a>
        <button type="button" class="btn btn-secondary btn-sm status-send-photo-btn">Send Photo</button>
        <button type="button" class="btn btn-secondary btn-sm status-send-message-btn">TO-SHIP</button>
        ${showToShipBtn ? '<button type="button" class="btn btn-primary status-to-ship-btn">To Ship</button>' : ''}
        ${stepBtn}
      </div>
      ${step?.disabled && step.title ? `<div class="muted" style="font-size:12px; margin-top:4px;">${escapeHtml(step.title)}</div>` : ''}
    </div>
  `;
}

// Filters the last-fetched rows down to whichever status tab is active and renders them as cards
// - called both after a fresh fetch (loadOrders) and on a plain tab click (no re-fetch needed,
// see wireGroupedTabs below).
function renderActiveGroupTab() {
  const list = document.getElementById('groupedOrdersList');
  const bucket = lastGroupedRows.filter((o) => orderDisplayStatus(o).toLowerCase() === activeGroupStatus.toLowerCase());
  list.innerHTML = bucket.length === 0
    ? `<p class="muted">No ${activeGroupStatus} orders.</p>`
    : bucket.map(orderCardHtml).join('');
}

// Splits rows into the Confirmed/Assigned/Printed/To Ship counts (see GROUP_COUNT_IDS/GROUP_TAB_
// STATUSES above), stores them for tab switching, and renders whichever tab is currently active.
// fetchedCount/totalCount come straight from the server response (BEFORE the client-side
// warehouse/outstanding post-filters loadOrders applies) - used only to flag when the 200-row
// fetch cap might be hiding older matching orders, not to decide what's actually shown.
function renderGroupedOrders(rows, fetchedCount, totalCount) {
  lastGroupedRows = rows;

  GROUP_TAB_STATUSES.forEach((status) => {
    const count = rows.filter((o) => orderDisplayStatus(o).toLowerCase() === status.toLowerCase()).length;
    document.getElementById(GROUP_COUNT_IDS[status]).textContent = count;
  });

  renderActiveGroupTab();

  const note = document.getElementById('groupedOrdersNote');
  if (fetchedCount < totalCount) {
    note.textContent = `Showing the most recent ${fetchedCount} of ${totalCount} matching orders. Use search to find an older one if it's not listed below.`;
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }
}

function refreshCurrentOrders() {
  return loadOrders(document.getElementById('orderSearchInput').value.trim(), document.getElementById('statusFilterInput').value.trim());
}

// Friendly "please hold on" banner shown while applyStatusChange's RPCs are in flight - per direct
// request, so staff have some indication of progress instead of a disabled button with no feedback
// while the photo send in particular can take several seconds across its retries (see
// admin_send_online_order_status_photo's statement_timeout/retry-loop comments). Built dynamically
// rather than static markup, same pattern as pwa.js's install banner.
let sendStatusBannerEl = null;

function showSendStatusBanner(text) {
  if (!sendStatusBannerEl) {
    sendStatusBannerEl = document.createElement('div');
    sendStatusBannerEl.className = 'send-status-banner';
    sendStatusBannerEl.innerHTML = '<span class="send-status-spinner"></span><span class="send-status-text"></span>';
    document.body.appendChild(sendStatusBannerEl);
  }
  sendStatusBannerEl.querySelector('.send-status-text').textContent = text;
}

function hideSendStatusBanner() {
  if (sendStatusBannerEl) {
    sendStatusBannerEl.remove();
    sendStatusBannerEl = null;
  }
}

// Shared apply step for the "To Ship" button. admin_update_online_order_status re-validates the
// transition server-side regardless of what's offered here (blocked-from-'new', 'To Ship' only).
// serialRunningNos (from the serial picker modal, production warehouses only - see
// handleToShipClick/supabase_online_order_to_ship_serials.sql) are claimed inside the same RPC
// call, atomically with the Pancake status PATCH - null/empty when no serial pick was needed.
//
// The photo (if any) is sent as its OWN separate call (admin_send_online_order_status_photo),
// per direct instruction - AFTER the status change/text message above has already gone through,
// never bundled into that RPC. This keeps admin_update_online_order_status's own runtime short
// (it used to chain a status PATCH + bank_payments snapshot/restore + text message + photo POST
// all in one request, long enough to occasionally hit the authenticator role's statement_timeout)
// and means a slow/failing photo attach can never roll back the actual status change.
async function applyStatusChange(orderId, newStatus, notifyCustomer, photoUrl, photoStoragePath, serialRunningNos, triggerEl) {
  triggerEl.disabled = true;
  showSendStatusBanner("Hey there! Updating this order's status, please hold on...");

  // The serial picker resolves { running, fresh }: existing serials to claim and new ones to create
  // (supabase_online_order_ship_new_serials.sql). A plain array (older callers) is just "running".
  const running = Array.isArray(serialRunningNos) ? serialRunningNos : (serialRunningNos?.running || []);
  const fresh = Array.isArray(serialRunningNos) ? [] : (serialRunningNos?.fresh || []);

  try {
    // Ship-from-stock orders may still be Confirmed - admin_ship_online_order_from_stock allows that
    // (supabase_online_order_stock_ship.sql); same parameters and result as the regular RPC.
    // Store Manager To Ship (may still be Confirmed; own branch, no new serials off-production -
    // supabase_online_order_store_manager_to_ship.sql).
    const rpcName = storeManagerShipOrderIds.has(String(orderId)) ? 'admin_store_manager_to_ship_online_order'
      : shipFromStockOrderIds.has(String(orderId)) ? 'admin_ship_online_order_from_stock'
      : portalShipOrderIds.has(String(orderId)) ? 'admin_portal_order_to_ship' : 'admin_update_online_order_status';
    const { data, error } = await supabaseClient.rpc(rpcName, {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId,
      p_new_status: newStatus,
      p_notify_customer: notifyCustomer,
      p_serial_running_nos: running.length > 0 ? running : null,
      p_new_serials: fresh.length > 0 ? fresh : null
    });

    if (error) {
      // "Failed to fetch" = the connection dropped (e.g. the API gateway's ~60s limit while Pancake was
      // slow), NOT a rejection - the server may have finished anyway. Ask for the order's status
      // before telling staff anything (supabase_online_order_stock_ship.sql).
      if (/failed to fetch|network|load failed/i.test(error.message || '')) {
        showSendStatusBanner('The connection dropped - checking whether the order went through...');
        const { data: nowStatus } = await supabaseClient.rpc('staff_get_online_order_current_status', {
          p_admin_username: currentSession.username,
          p_admin_password: currentSession.password,
          p_order_id: orderId
        });
        if (String(nowStatus || '').trim().toLowerCase() === String(newStatus).trim().toLowerCase()) {
          alert(`Order ${orderId} is now ${newStatus} - the connection dropped before the reply came back, but it went through.`
            + (notifyCustomer ? ' Check the customer got the message.' : '')
            + (fresh.length ? ' Reprint any new serial labels with Print Serial Labels on the order card.' : ''));
          await refreshCurrentOrders();
          return;
        }
        alert(`Could not update status - the connection dropped and order ${orderId} is still ${nowStatus || 'unchanged'}. `
          + 'The server may be slow right now; wait a minute and try again.');
        triggerEl.disabled = false;
        return;
      }
      alert('Could not update status: ' + error.message);
      triggerEl.disabled = false;
      return;
    }

    const result = data && data[0];

    // New serials were created - print their labels now, same as the desktop's To Ship.
    const created = Array.isArray(result?.created_serials) ? result.created_serials : [];
    if (created.length) {
      printSerialLabels(created.map((s) => ({ serialNo: s.serial_no, itemCode: s.item_code, description: s.description })));
    }
    // GMA Page order: the SQL hands back the psid + text instead of sending
    // (supabase_online_order_status_message_gma.sql) - send it through the GMA Page here.
    if (result?.gma_psid && result.gma_message) {
      showSendStatusBanner("Messaging the customer on the GMA Page...");
      const gma = await sendGmaMessage(result.gma_psid, result.gma_message);
      result.message_sent = gma.sent;
      result.message_error = gma.error;
    }
    // The message goes last in that call, so a slow Pancake can run it out of time ("HTTP request
    // cancelled") after the status already changed - re-send it as its own call, and if that fails too
    // open the To-Ship Message dialog prefilled so staff can just press Send
    // (supabase_online_order_message_timeout.sql).
    const isToShip = String(newStatus).trim().toLowerCase() === 'to ship';
    if (notifyCustomer && result && !result.message_sent && !isToShip) {
      alert('Status updated, but the customer notification failed to send: ' + (result.message_error || 'unknown error'));
    } else if (notifyCustomer && result && !result.message_sent) {
      let resent = false;
      if (!result.gma_psid) {
        showSendStatusBanner('Status updated - sending the customer message again...');
        resent = await resendToShipMessage(orderId);
      }
      if (!resent) {
        alert(`Status updated, but the customer message didn't go (${result.message_error || 'unknown error'}).\n\nThe To-Ship Message window opens next - check the text and press Send.`);
        openSendMessageModal(orderId);
      }
    }

    const gmaPhotoPsid = photoUrl ? (result?.gma_psid || await getGmaPsid(orderId)) : null;
    if (photoUrl && gmaPhotoPsid) {
      showSendStatusBanner("Sending the photo to the customer on the GMA Page...");
      const gmaPhoto = await sendGmaOrderPhoto(orderId, gmaPhotoPsid, photoUrl, photoStoragePath);
      if (!gmaPhoto.sent) alert('Status updated, but the photo could not be attached: ' + (gmaPhoto.error || 'unknown error'));
    } else if (photoUrl) {
      // The retry loop inside admin_send_online_order_status_photo can take several seconds (up to
      // 8 attempts with a short pause between each) - update the banner text so it's clear this
      // specific step, not the whole action, is what's still working.
      showSendStatusBanner("Hang tight, sending the photo to the customer's conversation - this can take a few tries...");

      const { data: photoData, error: photoError } = await supabaseClient.rpc('admin_send_online_order_status_photo', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_order_id: orderId,
        p_photo_url: photoUrl,
        p_photo_storage_path: photoStoragePath
      });

      const photoResult = photoData && photoData[0];
      // attempts_used/elapsed_ms are new diagnostic fields from admin_send_online_order_status_photo
      // - per direct request, so we can actually see how long the retries take and whether a send
      // succeeds/fails consistently, not just a pass/fail alert. Always logged; also surfaced to
      // staff so they don't have to ask a developer to check the console.
      const attempts = photoResult?.attempts_used;
      const elapsedSeconds = photoResult?.elapsed_ms != null ? (photoResult.elapsed_ms / 1000).toFixed(1) : null;
      console.log('[online order photo send]', { orderId, sent: photoResult?.photo_sent, attempts, elapsedMs: photoResult?.elapsed_ms, error: photoResult?.photo_error || photoError?.message });

      if (photoError || (photoResult && photoResult.photo_sent === false)) {
        // Status change (and text message, if requested) already went through fine - only the
        // photo attachment failed. Surface it so staff know to just describe the item to the
        // customer instead, without implying the whole notification failed.
        const detail = photoError ? photoError.message : (photoResult?.photo_error || 'unknown error');
        const timingNote = elapsedSeconds != null ? ` (gave up after ${attempts} attempt(s), ${elapsedSeconds}s)` : '';
        alert('Status updated, but the photo could not be attached: ' + detail + timingNote);
      } else if (photoResult && photoResult.photo_sent) {
        // Brief success flash with timing, then the finally block below hides the banner as usual.
        showSendStatusBanner(`Photo sent! (${attempts} attempt(s), ${elapsedSeconds}s)`);
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }

    await refreshCurrentOrders();
    if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
  } finally {
    hideSendStatusBanner();
  }
}

// Serial labels - per "is it possible to move the printout of serials": the same 100x30mm label the
// desktop prints (MainForm.DrawSerialNumberLabel): serial in bold, item code, description (2 lines max),
// Code128 barcode of the serial. One label per page, printed through the browser's print dialog - pick
// the label printer there. Rendered in a hidden iframe so it isn't blocked as a popup.
//
// Now goes through js/labelPrinter.js first: with QZ Tray running and General Setup's Barcode Printer
// set, labels print straight to the barcode printer (no dialog); otherwise LabelPrinter falls back to
// the same dialog printing as below. printSerialLabelsDialog is kept only for a page without it loaded.
function printSerialLabels(labels) {
  if (!labels || !labels.length) return;
  if (window.LabelPrinter) {
    LabelPrinter.init(currentSession);
    LabelPrinter.printSerialLabels(labels).then((r) => { if (r.via !== 'qz') console.info('Serial labels:', r.message); });
    return;
  }
  printSerialLabelsDialog(labels);
}

function printSerialLabelsDialog(labels) {
  if (!labels || !labels.length) return;
  document.getElementById('serialLabelFrame')?.remove();
  const body = labels.map((l) => `
    <div class="label">
      <div class="sn">${escapeHtml(l.serialNo)}</div>
      ${l.itemCode ? `<div class="ic">${escapeHtml(l.itemCode)}</div>` : ''}
      ${l.description ? `<div class="desc">${escapeHtml(l.description)}</div>` : ''}
      <svg class="bc" data-value="${escapeHtml(l.serialNo)}"></svg>
    </div>`).join('');
  const frame = document.createElement('iframe');
  frame.id = 'serialLabelFrame';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>Serial labels</title><style>
    @page { size: 100mm 30mm; margin: 0; }
    html, body { margin: 0; padding: 0; background: #fff; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; }
    .label { width: 100mm; height: 30mm; box-sizing: border-box; padding: 1.5mm 2mm 1mm; display: flex; flex-direction: column;
             align-items: center; overflow: hidden; break-after: page; page-break-after: always; }
    .label:last-child { break-after: auto; page-break-after: auto; }
    .sn { font-size: 9pt; font-weight: 700; line-height: 1.15; }
    .ic { font-size: 7pt; font-weight: 700; line-height: 1.15; }
    .desc { font-size: 6.5pt; line-height: 1.15; text-align: center; max-height: 2.3em; overflow: hidden; }
    .bc { width: 92mm; flex: 1 1 auto; min-height: 6mm; margin-top: .5mm; }
  </style></head><body>${body}
  <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"><\/script>
  <script>
    window.onload = function () {
      try {
        document.querySelectorAll('svg.bc').forEach(function (el) {
          JsBarcode(el, el.getAttribute('data-value'), { format: 'CODE128', displayValue: false, margin: 0, height: 60, width: 2 });
          el.setAttribute('preserveAspectRatio', 'none');
          el.removeAttribute('width'); el.removeAttribute('height');
        });
      } catch (e) { /* labels still print, without the barcode */ }
      setTimeout(function () { window.focus(); window.print(); }, 200);
    };
  <\/script></body></html>`;
  document.body.appendChild(frame);
}

// "Print Serial Labels" on the order card: every serial tied to the order (picked or created at Ready
// to Ship) - for reprints (staff_get_online_order_serial_labels).
async function printOrderSerialLabels(orderId, btn) {
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_serial_labels', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  btn.disabled = false;
  if (error) {
    alert('Could not load this order\'s serials: ' + error.message);
    return;
  }
  if (!data || !data.length) {
    alert(`Order ${orderId} has no serials yet - they're picked or created at Ready to Ship.`);
    return;
  }
  printSerialLabels(data.map((s) => ({ serialNo: s.serial_no, itemCode: s.item_code, description: s.description })));
}

// "Show Serials" on the order cards (Online / Walk-in and Advance) - the serials linked to the order,
// from the same RPCs as Print Serial Labels, in a view-only popup (#linkedSerialsModal) that can also
// print their labels. load() returns the RPC's { data, error }.
let linkedSerialsRows = [];

async function showLinkedSerials({ caption, orderLabel, load }, btn) {
  btn.disabled = true;
  const { data, error } = await load();
  btn.disabled = false;
  if (error) {
    alert('Could not load this order\'s serials: ' + error.message);
    return;
  }
  linkedSerialsRows = data || [];
  const count = linkedSerialsRows.length;
  document.getElementById('linkedSerialsModalCaption').textContent = caption;
  document.getElementById('linkedSerialsModalTitle').textContent = `Linked Serials · ${orderLabel}`;
  document.getElementById('linkedSerialsModalNote').textContent = count
    ? `${count} serial${count === 1 ? '' : 's'} linked to this order.`
    : 'No serials linked to this order yet - they\'re picked or created at Ready to Ship.';
  document.getElementById('linkedSerialsModalGrid').classList.toggle('hidden', !count);
  document.getElementById('linkedSerialsModalPrintBtn').disabled = !count;
  document.getElementById('linkedSerialsModalBody').innerHTML = linkedSerialsRows
    .map((s) => `<tr><td><strong>${escapeHtml(s.serial_no || '')}</strong>${reservedSerialBadge(s)}</td><td>${escapeHtml(s.item_code || '')}</td><td>${escapeHtml(s.description || '')}</td></tr>`)
    .join('');
  document.getElementById('linkedSerialsModal').classList.remove('hidden');
}

function showOrderSerials(orderId, btn) {
  return showLinkedSerials({
    caption: currentScope === 'walkin' ? 'WALK-IN ORDER' : 'ONLINE ORDER',
    orderLabel: String(orderId),
    load: () => supabaseClient.rpc('staff_get_online_order_serial_labels', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: String(orderId)
    })
  }, btn);
}

function showAdvanceSerials(no, btn) {
  return showLinkedSerials({
    caption: 'ADVANCE ORDER',
    orderLabel: String(no),
    load: () => advanceRpc('staff_get_advance_order_serial_labels', { p_no: no })
  }, btn);
}

// Serials FactBox on the right of the Online / Walk-in and Advance order cards - same rows as Show Serials.
// prefix: 'orderCard' or 'advanceCard' (the #<prefix>SerialsList / Empty / Count elements).
function renderSerialsFactbox(prefix, rows, errorMessage, emptyText = 'No serials linked yet.') {
  document.getElementById(`${prefix}SerialsList`).innerHTML = rows
    .map((s) => `<li data-serial="${escapeHtml(s.serial_no || '')}"><div class="oc-serial-no">${escapeHtml(s.serial_no || '')}${reservedSerialBadge(s)}</div>
      <div class="oc-serial-item muted">${escapeHtml(s.item_code || '')}${s.description && s.description !== s.item_code ? ` · ${escapeHtml(s.description)}` : ''}</div>
      <div class="oc-serial-maker hidden"></div></li>`)
    .join('');
  const empty = document.getElementById(`${prefix}SerialsEmpty`);
  empty.textContent = !errorMessage ? emptyText
    : /schema cache|could not find the function|does not exist/i.test(errorMessage)
      ? `Serial lookup isn't set up in the database yet - run sql/${prefix.startsWith('advance') ? 'supabase_advance_order_serials.sql' : 'supabase_online_order_serial_labels.sql'}.`
      : `Could not load serials: ${errorMessage}`;
  empty.classList.toggle('hidden', rows.length > 0);
  document.getElementById(`${prefix}SerialsCount`).textContent = rows.length ? `(${rows.length})` : '';
  if (rows.length) fillSerialMakers(prefix, rows.map((s) => s.serial_no).filter(Boolean));
}

// "Made by <maker>" under each serial - per "in the serials on orders can you show who is the maker for that
// serial". Same lookup as the Serial Tracker's Maker column (sql/supabase_serial_tracker_maker.sql): the
// Production Order's Tank / Stand Maker, or the order's Assigned maker for a "+ New serial". Serials with
// no known maker (desktop-created, purchased) show nothing. Filled in after the list renders, so it never
// holds the list up; matched by data-serial, so a newer list rendered meanwhile is left alone.
async function fillSerialMakers(prefix, serialNos) {
  const { data, error } = await supabaseClient.rpc('staff_get_serial_makers', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_serial_nos: serialNos
  });
  if (error) { console.warn('staff_get_serial_makers:', error.message); return; }
  const list = document.getElementById(`${prefix}SerialsList`);
  (data || []).forEach((m) => {
    const li = [...list.querySelectorAll('li[data-serial]')].find((el) => el.dataset.serial === m.serial_no);
    const cell = li?.querySelector('.oc-serial-maker');
    if (!cell) return;
    cell.innerHTML = `${m.part === 'stand' ? 'Stand' : 'Tank'} maker: <b>${escapeHtml(m.maker_name || 'Not assigned')}</b>`;
    cell.classList.remove('hidden');
  });
}

async function loadOrderCardSerials(orderId) {
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_serial_labels', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  if (String(orderId) !== String(openCardOrderId)) return;
  renderSerialsFactbox('orderCard', error ? [] : data || [], error?.message);
  // Stock box: items with a serial already tagged here read "Serial assigned to this order".
  ItemStockFactbox.setAssigned(document.getElementById('orderCardStockPart'), orderId, error ? null : data);
}

async function loadAdvanceCardSerials(no) {
  if (!canAssignOrders()) { // view-only Store Managers: the FactBox is hidden (updateAdvanceCardActions)
    ItemStockFactbox.setAssigned(document.getElementById('advanceCardStockPart'), no, null); // Stock: "Serials not checked"
    return;
  }
  const { data, error } = await advanceRpc('staff_get_advance_order_serial_labels', { p_no: no });
  if (openAdvanceNo !== String(no)) return;
  renderSerialsFactbox('advanceCard', error ? [] : data || [], error?.message);
  ItemStockFactbox.setAssigned(document.getElementById('advanceCardStockPart'), no, error ? null : data);
}

// Payment part of the list FactBox - per "in the factbox can we show if the order has balance?". Read
// straight off the selected row (no fetch), so it follows every list refresh. Hidden with the prices
// (hidePrices - Maker focus / price columns hidden).
function showListPayment(kind, id) {
  const prefix = kind === 'advance' ? 'advanceList' : 'orderList';
  const fact = document.getElementById(`${prefix}PaymentFact`);
  if (!fact) return;
  fact.classList.toggle('hidden', hidePrices());
  const body = document.getElementById(`${prefix}PaymentBody`);
  const status = document.getElementById(`${prefix}PaymentStatus`);
  const o = !id ? null : kind === 'advance' ? advanceRowsByNo.get(String(id)) : findFlatOrder(id);
  if (!o) {
    status.textContent = '';
    status.className = 'muted';
    body.innerHTML = '<p class="bc-fact-empty">Select an order to see its balance.</p>';
    return;
  }
  const known = o.balance !== null && o.balance !== undefined && o.balance !== '';
  const balance = Number(o.balance) || 0;
  status.textContent = !known ? '' : balance > 0 ? '· With Balance' : '· Paid in full';
  status.className = balance > 0 ? 'oc-fact-balance-due' : 'muted';
  const rows = kind === 'advance'
    ? [['Net Amount', o.net_amount], ['Downpayment', o.downpayment]]
    : [['To Collect', o.money_to_collect], ['Discount', o.discount], ['Amount Paid', o.amount_paid]];
  rows.push(['Balance', o.balance]);
  body.innerHTML = `<dl class="bc-facts">${rows.map(([label, v]) => {
    const text = v === null || v === undefined || v === '' ? '<span class="muted">-</span>' : `₱${Number(v).toFixed(2)}`;
    return `<dt>${label}</dt><dd${label === 'Balance' && balance > 0 ? ' class="oc-fact-balance-due"' : ''}>${text}</dd>`;
  }).join('')}${kind === 'online' && o.is_cod ? '<dt>Payment</dt><dd><span class="badge badge-warning">COD</span> collect on delivery</dd>' : ''}</dl>`;
  if (kind === 'online' && !hidePrices() && Number(o.amount_paid) > 0) {
    body.insertAdjacentHTML('beforeend', '<dl class="bc-facts" id="orderListPaidVia"><dt>Paid Via</dt><dd class="muted">...</dd></dl>');
    showListPaidVia(o);
  }
}

// "Paid Via" in the list FactBox's Payment part - per "can you show what tender type did they use for
// paying?". Same RPC as the order card's Paid Via (admin_get_online_order_payment_methods: portal
// orders read AutomatedOrderPayments, older ones read live from Pancake). Cached per order + Amount
// Paid so list refreshes don't refetch, and a new payment does; 250ms settle like the Serials part.
const listPaidViaCache = new Map();
let listPaidViaTimer = null;

function showListPaidVia(o) {
  const orderId = String(o.order_id);
  const key = `${orderId}|${o.amount_paid}`;
  const render = (rows, errorText) => {
    const el = document.getElementById('orderListPaidVia');
    if (!el || el.dataset.key !== key) return;
    if (errorText || !rows.length) {
      el.innerHTML = `<dt>Paid Via</dt><dd class="muted">${errorText || 'Not recorded'}</dd>`;
      return;
    }
    el.innerHTML = rows.map((r, i) =>
      `<dt>${i === 0 ? 'Paid Via' : ''}</dt><dd title="${escapeHtml(r.code || '')}">${escapeHtml(r.method)} ₱${money(r.amount)}</dd>`
    ).join('');
  };
  document.getElementById('orderListPaidVia').dataset.key = key;
  clearTimeout(listPaidViaTimer);
  if (listPaidViaCache.has(key)) { render(listPaidViaCache.get(key)); return; }
  listPaidViaTimer = setTimeout(async () => {
    const { data, error } = await supabaseClient.rpc('admin_get_online_order_payment_methods', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId
    });
    if (!error) listPaidViaCache.set(key, data || []);
    render(data || [], error ? 'Could not load' : '');
  }, 250);
}

// Stock part of the list FactBox - the selected row's lines with their on-hand per warehouse
// (js/itemStockFactbox.js loadDocument, staff_get_document_stock_by_warehouse). Same 250ms settle and
// hidden-FactBox skip as the Serials part below.
let listStockKey = null;
let listStockTimer = null;

function showListStock(kind, id, forceReload = false) {
  const prefix = kind === 'advance' ? 'advanceList' : 'orderList';
  const box = document.getElementById(`${prefix}StockFact`);
  const key = id ? `${kind}:${id}` : null;
  if (!box || (key === listStockKey && !forceReload)) return;
  clearTimeout(listStockTimer);
  if (!box.offsetParent) { listStockKey = null; return; }
  listStockKey = key;
  if (!id) { ItemStockFactbox.clear(box, 'Select an order to see its stock.'); return; }
  // the online row's branch name, so the badge never shows its LocationID (advance rows store the name)
  const warehouseName = kind === 'online' ? findFlatOrder(id)?.warehouse_name : null;
  ItemStockFactbox.setFulfilled(box, id, kind === 'advance'
    ? advanceFulfilledStatus(advanceRowsByNo.get(String(id)))
    : orderFulfilledStatus(findFlatOrder(id)));
  listStockTimer = setTimeout(() => {
    ItemStockFactbox.loadDocument(box, kind, id, warehouseName);
    if (kind === 'online') ItemStockFactbox.loadSets(box, id); // SET lines: package parts + serials
  }, 250);
}

// Serials FactBox on the lists (#orderListFactbox / #advanceListFactbox) - the selected row's serials.
// One small call per selection, after it settles for 250ms (arrowing through rows doesn't fire one per
// row); skipped while the FactBox is hidden (narrow screens). kind: 'online' (Online / Walk-in) or
// 'advance'. Called on every action-state refresh - only a new selection (or forceReload after a list
// reload, e.g. serials just tagged at To Ship) fetches.
let listSerialsKey = null;
let listSerialsTimer = null;

function showListSerials(kind, id, forceReload = false) {
  showListPayment(kind, id);
  showListStock(kind, id, forceReload);
  if (kind === 'advance' && !canAssignOrders()) { // view-only Store Managers: Serials part hidden, Stock only
    if (id) ItemStockFactbox.setAssigned(document.getElementById('advanceListStockFact'), id, null);
    return;
  }
  const prefix = kind === 'advance' ? 'advanceList' : 'orderList';
  const box = document.getElementById(`${prefix}Factbox`);
  const key = id ? `${kind}:${id}` : null;
  if (key === listSerialsKey && !forceReload) return;
  clearTimeout(listSerialsTimer);
  if (!box.offsetParent) { listSerialsKey = null; return; } // hidden - fetch when it's on screen and a row is picked
  listSerialsKey = key;
  document.getElementById(`${prefix}SerialsOrder`).textContent = id ? `${kind === 'advance' ? 'Transaction' : 'Order'} ${id}` : '';
  if (!id) {
    renderSerialsFactbox(prefix, [], null, 'Select an order to see its serials.');
    return;
  }
  if (!forceReload) renderSerialsFactbox(prefix, [], null, 'Loading...');
  listSerialsTimer = setTimeout(async () => {
    const { data, error } = kind === 'advance'
      ? await advanceRpc('staff_get_advance_order_serial_labels', { p_no: id })
      : await supabaseClient.rpc('staff_get_online_order_serial_labels', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_order_id: String(id)
      });
    if (listSerialsKey !== key) return; // another row picked meanwhile
    renderSerialsFactbox(prefix, error ? [] : data || [], error?.message);
    ItemStockFactbox.setAssigned(document.getElementById(`${prefix}StockFact`), id, error ? null : data);
  }, 250);
}

function closeLinkedSerialsModal() {
  document.getElementById('linkedSerialsModal').classList.add('hidden');
}

function wireLinkedSerialsModal() {
  document.getElementById('linkedSerialsModalCloseBtn').addEventListener('click', closeLinkedSerialsModal);
  document.getElementById('linkedSerialsModalPrintBtn').addEventListener('click', () => {
    if (linkedSerialsRows.length) printSerialLabels(linkedSerialsRows.map((s) => ({ serialNo: s.serial_no, itemCode: s.item_code, description: s.description })));
  });
  document.getElementById('linkedSerialsModal').addEventListener('click', (e) => { if (e.target.id === 'linkedSerialsModal') closeLinkedSerialsModal(); });
  // Capture phase: Escape closes this popup only, not the order card underneath it.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.getElementById('linkedSerialsModal').classList.contains('hidden')) return;
    e.stopImmediatePropagation();
    closeLinkedSerialsModal();
  }, true);
}

// Fetches which of this order's lines need a serial pick before shipping, and how many - see
// supabase_online_order_to_ship_serials.sql (resolves Pancake's item_code/category server-side and
// applies the same prefix/IsProductionCategory rule OnlineOrdersForm.cs uses, so the client doesn't
// need to duplicate that logic).
// Re-reads the order's lines from Pancake right now (supabase_online_order_refresh_lines_before_ship.sql)
// - Pancake gives lines new IDs when an order is saved again, and until the background sync catches up
// the saved lines can hold old + new copies (Ready to Ship asked for 4 serials on a 2-line order).
// Returns null when done (or the SQL isn't run yet), else the error message.
async function refreshOrderLinesFromPancake(orderId) {
  const { error } = await supabaseClient.rpc('staff_refresh_online_order_lines', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  if (!error) return null;
  if (/could not find the function|does not exist/i.test(error.message || '')) return null;
  return error.message || 'unknown error';
}

// --- SET package explosion (#setAssemblyModal) -------------------------------------------------
// The portal's version of the desktop's PrepareSetAssemblyForOrder (OnlineOrdersForm.cs), run at the
// start of To Ship: each SET line is matched to its Customer Aquarium BOM package (staff pick it once
// per product, it's remembered), staff check the components (variant, qty, drop one), and
// staff_save_online_order_set_materials adds them to the Pancake order at price 0 - see
// sql/supabase_online_order_set_explode.sql. Phase 1: no accessory slots (light/media/pump/...) yet.

let setAssemblyModalResolve = null;
let setAssemblyState = null; // { orderId, sets: [{ ...set, chosenPackage, resolvedPackage, components }] }

// Returns 'none' (no SET lines), 'done' (materials saved), 'skipped' (SQL not deployed) or null
// (cancelled / failed - stop To Ship). 'none' and 'done' mean the lines were just re-read from Pancake.
// pendingOnly (To Ship): skip SETs already assembled (via the Assemble button or the POS). The Assemble
// button passes false so an assembled SET can be redone.
async function runSetAssemblyStep(orderId, triggerBtn, { pendingOnly = false, confirmLabel = 'Confirm & Continue' } = {}) {
  triggerBtn.disabled = true;
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_set_assembly', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  triggerBtn.disabled = false;

  if (error) {
    // Not deployed yet - keep To Ship working exactly as before.
    if (/could not find the function|does not exist/i.test(error.message || '')) return 'skipped';
    alert('Could not check this order for SET items: ' + (error.message || 'unknown error'));
    return null;
  }

  const sets = (data?.sets || []).filter((s) => !pendingOnly || !s.exploded);
  if (sets.length === 0) return 'none';

  const packages = data?.packages || [];
  if (packages.length === 0) {
    alert('This order contains SET item(s), but no aquarium set packages with BOM lines are set up yet (Customer Aquarium page). Please set up the package first, or To Ship through the local POS.');
    return null;
  }

  setAssemblyState = {
    orderId: String(orderId),
    packages,
    sets: sets.map((s) => ({
      ...s,
      resolvedPackage: s.package_name || null,
      chosenPackage: s.package_name || '',
      components: s.components || [],
      extras: [] // add-ons not in the package: { kind, pick, qty }
    }))
  };

  return new Promise((resolve) => {
    setAssemblyModalResolve = resolve;
    document.getElementById('setAssemblyModalConfirmBtn').textContent = confirmLabel;
    document.getElementById('setAssemblyModalError').classList.add('hidden');
    renderSetAssemblyModal();
    document.getElementById('setAssemblyModal').classList.remove('hidden');
  });
}

function isWholeSetQuantity(qty) {
  const n = parseFloat(qty);
  return Number.isFinite(n) && n > 0 && Number.isInteger(n);
}

// Description / Variant / SKU of the item picked for a SET part (or a prompt while none is picked).
function setCompDetailHtml(pick, comp) {
  if (!pick) {
    return `<div class="muted" style="font-size:12px;">${comp.sealant_choice ? 'Pick Black or Clear sealant above.' : 'Pick a variant above.'}</div>`;
  }
  const row = (label, value) => `<div style="display:flex; gap:8px;"><span class="muted" style="flex:0 0 78px;">${label}</span><span style="min-width:0; overflow-wrap:anywhere;">${value}</span></div>`;
  return [
    row('Description', escapeHtml(pick.description || pick.name || pick.item_code || '-')),
    row('Variant', escapeHtml(pick.variant_name || '-')),
    row('SKU', `<b>${escapeHtml(pick.sku || pick.item_code || '-')}</b>`),
    typeof pick.in_stock === 'number'
      ? row('In stock', pick.in_stock > 0 ? `${pick.in_stock} serial(s) at this branch` : '<span class="error-text">none at this branch - Assign will build it</span>')
      : ''
  ].join('');
}

// Dropdown text: SKU first - variants of one product often share the same name (e.g. Black / Clear
// sealant), the SKU is what tells them apart.
function setVariantOptionText(v) {
  const sku = v.sku || v.item_code || '';
  let label = v.variant_name || v.name || v.item_code || '';
  // Variant names often repeat the code ("P-013 - A1100-SUBMERSIBLE-PUMP") - don't show it twice.
  [v.item_code, v.sku].filter(Boolean).forEach((code) => {
    if (label.toLowerCase().startsWith(`${code.toLowerCase()} - `)) label = label.slice(code.length + 3);
  });
  const text = sku && label && sku !== label ? `${sku} - ${label}` : (sku || label);
  return typeof v.in_stock === 'number' ? `${text} (${v.in_stock} in stock)` : text;
}

// Row title: the product's Description only - the package line's own name is a variant SKU
// ("AQ-021-BlackSealant") and read as if the colour were already decided. Variant / SKU live in the
// dropdown and the detail box below it.
function setComponentTitle(comp) {
  const variants = comp.variants || [];
  return (comp.default && comp.default.description)
    || (variants.find((v) => v.description) || {}).description
    || comp.bom_item_name;
}

let setVariantGroupSeq = 0; // unique radio-group name per part row

// The variant's name without the code it repeats ("P-013 - A1100-..." -> "A1100-...").
function setVariantRowName(v) {
  let label = v.variant_name || v.name || '';
  [v.item_code, v.sku].filter(Boolean).forEach((code) => {
    if (label.toLowerCase().startsWith(`${code.toLowerCase()} - `)) label = label.slice(code.length + 3);
  });
  return label && label !== (v.sku || v.item_code) ? label : (v.description || '');
}

function setComponentRowHtml(comp, compIdx) {
  const def = comp.default || null;
  const variants = comp.variants || [];
  let picker = '';
  let pick = def;
  if (variants.length > 0) {
    // Serial-tracked parts (aquarium / sump / stand): only the variants with serials in stock at the
    // order's branch (in_stock from _set_components_add_stock). None in stock -> all of them, flagged, so
    // staff can still pick what to build.
    const inStock = variants.map((v, i) => i).filter((i) => (variants[i].in_stock || 0) > 0);
    const filterToStock = comp.serial_tracked && inStock.length > 0;
    const shown = filterToStock ? inStock : variants.map((v, i) => i);
    let defIdx = def ? variants.findIndex((v) => v.variation_id === def.variation_id) : -1;
    if (!shown.includes(defIdx)) defIdx = -1;
    // Only one in-stock choice and nothing else to decide - pick it.
    if (defIdx < 0 && filterToStock && shown.length === 1 && !comp.sealant_choice) defIdx = shown[0];
    pick = defIdx >= 0 ? variants[defIdx] : null;
    const noneNote = comp.serial_tracked && !filterToStock
      ? '<div class="error-text" style="font-size:12px; margin-top:2px;">None in stock at this branch - pick the one to build (Assign builds it after Assemble).</div>'
      : '';
    // A list of clickable rows (SKU / name / stock) instead of a long dropdown - per "this is not very
    // user friendly". The <select> stays (hidden) as the value the rest of the dialog reads.
    const groupName = `setvar-${++setVariantGroupSeq}`;
    picker = `
      <select class="set-comp-variant hidden" aria-hidden="true" tabindex="-1">
        <option value=""${defIdx < 0 ? ' selected' : ''}></option>
        ${shown.map((i) => `<option value="${i}"${i === defIdx ? ' selected' : ''}></option>`).join('')}
      </select>
      <div class="set-variant-head">${comp.sealant_choice ? 'Pick the sealant colour' : shown.length === 1 ? 'Variant' : 'Pick the variant'}</div>
      <div class="set-variant-list">${shown.map((i) => {
        const v = variants[i];
        const stock = typeof v.in_stock === 'number'
          ? `<span class="badge ${v.in_stock > 0 ? 'badge-success' : 'badge-danger'}">${v.in_stock > 0 ? `${v.in_stock} in stock` : 'none in stock'}</span>` : '';
        return `
        <label class="set-variant-row${i === defIdx ? ' is-picked' : ''}">
          <input type="radio" name="${groupName}" class="set-variant-pick" value="${i}"${i === defIdx ? ' checked' : ''} />
          <span class="set-variant-text"><b>${escapeHtml(v.sku || v.item_code || '')}</b><span class="muted">${escapeHtml(setVariantRowName(v))}</span></span>
          ${stock}
        </label>`;
      }).join('')}</div>${noneNote}`;
  } else if (def && !def.variation_id) {
    picker = '<div class="error-text" style="font-size:12px; margin-top:2px;">This part is not linked to an item in the portal - fix its item code on the Customer Aquarium package, or untick it.</div>';
  }
  return `
    <div class="set-comp" data-comp-idx="${compIdx}">
      <input type="checkbox" class="set-comp-include" checked style="margin-top:4px;" aria-label="Include ${escapeHtml(setComponentTitle(comp))}" />
      <div style="flex:1; min-width:0;">
        <div style="font-weight:600;">${escapeHtml(setComponentTitle(comp))}</div>
        <div class="muted" style="font-size:12px;">${escapeHtml(String(comp.qty_per))} per set</div>
        ${picker}
        <div class="set-comp-detail" style="font-size:12.5px; margin-top:6px; padding:6px 8px; border-radius:6px; background:var(--surface-2, rgba(127,127,127,.08));">${setCompDetailHtml(pick, comp)}</div>
        ${comp.serial_tracked ? '<div class="set-comp-serials"></div>' : ''}
      </div>
      <input type="number" class="set-comp-qty" min="0" step="1" value="${escapeHtml(String(comp.quantity))}" style="width:72px;" aria-label="Quantity" />
    </div>`;
}

// ---- SET Assemble: pick the serials of each serial-tracked part, reserved for the order on Assemble -
// per "for set serials should be picked at assemble so the serials should be reserved and cannot pick"
// (staff_list_set_part_serials / staff_assemble_online_order_set, sql/supabase_set_assemble_reserve_serials.sql).
// Required = min(qty, serials in stock at the branch); the rest is built by Assign. Oldest pre-ticked.
function setCompRowState(row) {
  const s = setAssemblyState?.sets[Number(row.closest('.set-assembly-set').dataset.setIdx)];
  const comp = s?.components[Number(row.dataset.compIdx)];
  const sel = row.querySelector('.set-comp-variant');
  const pick = sel ? (sel.value === '' ? null : comp.variants[Number(sel.value)]) : (comp?.default || null);
  const qty = parseInt(row.querySelector('.set-comp-qty').value, 10);
  const included = row.querySelector('.set-comp-include').checked;
  return { comp, pick, qty: Number.isFinite(qty) ? qty : 0, included };
}

// Serials already ticked on OTHER rows - the same unit can't go into two parts.
function setSerialsPickedElsewhere(row) {
  const taken = new Set();
  document.querySelectorAll('#setAssemblyModalSets .set-comp').forEach((r) => {
    if (r !== row && r._picked) r._picked.forEach((sn) => taken.add(sn));
  });
  return taken;
}

async function refreshSetCompSerials(row) {
  const box = row.querySelector('.set-comp-serials');
  if (!box || !setAssemblyState) return;
  const { pick, qty, included } = setCompRowState(row);
  row._serialRequired = 0;
  row._serialError = false;
  if (!included || qty <= 0 || !pick || !pick.item_code) {
    row._picked = null;
    box.innerHTML = '';
    return;
  }
  const cacheKey = `${pick.item_code}|${pick.variation_id || ''}`;
  setAssemblyState.serialCache = setAssemblyState.serialCache || new Map();
  let serials = setAssemblyState.serialCache.get(cacheKey);
  if (!serials) {
    box.innerHTML = '<div class="muted" style="font-size:12px; margin-top:6px;">Loading serials...</div>';
    const { data, error } = await supabaseClient.rpc('staff_list_set_part_serials', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: setAssemblyState.orderId,
      p_item_code: pick.item_code,
      p_variation_id: pick.variation_id || null
    });
    if (!setAssemblyState || !row.isConnected) return;
    if (error) {
      const missing = /could not find the function|does not exist|schema cache/i.test(error.message || '');
      box.innerHTML = `<div class="error-text" style="font-size:12px; margin-top:6px;">${missing
        ? 'Serial picking is not set up yet - run sql/supabase_set_assemble_reserve_serials.sql.'
        : 'Could not load serials: ' + escapeHtml(error.message || '')}</div>`;
      row._serialError = true;
      return;
    }
    serials = data || [];
    setAssemblyState.serialCache.set(cacheKey, serials);
    if (setCompRowState(row).pick !== pick) return; // variant changed while loading
  }

  const taken = setSerialsPickedElsewhere(row);
  const free = serials.filter((x) => !taken.has(x.serial_no));
  const required = Math.min(qty, free.length);
  row._serialRequired = required;
  // Nothing pre-ticked - per "default it to none so it become mandatory": staff tick the unit that's
  // actually going out. Only what they already ticked (before a qty / include change) is kept.
  const picked = (row._picked || []).filter((sn) => free.some((x) => x.serial_no === sn)).slice(0, required);
  row._picked = picked;

  const short = qty - required;
  const sku = pick.sku || pick.item_code;
  if (!free.length) {
    box.innerHTML = `<div class="set-serial-box"><div class="set-serial-head error-text">No serials of <b>${escapeHtml(sku)}</b> in stock at this branch - Assign builds ${qty === 1 ? 'it' : `all ${qty}`} after Assemble.</div></div>`;
    return;
  }
  // One serial per row, with a line between each, under a heading naming this part - so picks for
  // different parts can't be mixed up.
  box.innerHTML = `
    <div class="set-serial-box">
      <div class="set-serial-head">
        <span>Serial${required === 1 ? '' : 's'} for <b>${escapeHtml(sku)}</b> - tick ${required}</span>
        <span class="badge set-serial-count"></span>
      </div>
      <div class="set-serial-list">${free.map((x) => `
        <label class="set-serial-row">
          <input type="checkbox" class="set-serial-pick" value="${escapeHtml(x.serial_no)}"${picked.includes(x.serial_no) ? ' checked' : ''} />
          <span class="set-serial-no">${escapeHtml(x.serial_no)}</span>
          ${x.reserved ? '<span class="badge badge-warning" style="font-size:10px;">already reserved for this order</span>' : ''}
        </label>`).join('')}</div>
      <div class="set-serial-foot muted">Reserved for this order on Assemble${short > 0 ? ` &middot; <span class="error-text">${short} more to build (Assign)</span>` : ''}</div>
    </div>`;

  const sync = () => {
    const boxes = [...box.querySelectorAll('.set-serial-pick')];
    row._picked = boxes.filter((b) => b.checked).map((b) => b.value);
    const full = row._picked.length >= required;
    boxes.forEach((b) => {
      b.disabled = !b.checked && full;
      b.closest('.set-serial-row').classList.toggle('is-picked', b.checked);
    });
    const countEl = box.querySelector('.set-serial-count');
    countEl.textContent = `${row._picked.length} / ${required} picked`;
    countEl.classList.toggle('badge-success', full);
    countEl.classList.toggle('badge-danger', !full);
  };
  box.querySelectorAll('.set-serial-pick').forEach((b) => b.addEventListener('change', sync));
  sync();
}

function renderSetAssemblyModal() {
  const container = document.getElementById('setAssemblyModalSets');
  const { sets, packages } = setAssemblyState;
  container.innerHTML = sets.map((s, setIdx) => {
    const qtyOk = isWholeSetQuantity(s.quantity);
    const body = !qtyOk
      ? `<p class="error-text" style="margin:6px 0 0;">SET quantity "${escapeHtml(String(s.quantity))}" is not a whole number - fix the order's quantity first.</p>`
      : !s.chosenPackage
        ? '<p class="muted" style="margin:6px 0 0;">Pick the BOM package for this SET - it\'s remembered for this product next time.</p>'
        : (s.components.length
          ? s.components.map((c, i) => setComponentRowHtml(c, i)).join('')
          : '<p class="muted" style="margin:6px 0 0;">Loading parts...</p>');
    return `
      <div class="set-assembly-set" data-set-idx="${setIdx}" style="margin-bottom:20px;">
        <div style="font-weight:700; margin-bottom:6px;">${escapeHtml(s.description)} <span class="muted">&times; ${escapeHtml(String(s.quantity))}</span></div>
        <div class="bc-field" style="margin-bottom:6px;">
          <label>BOM Package</label>
          <select class="set-package-select" style="width:100%;">
            <option value=""${s.chosenPackage ? '' : ' selected'}>- select package -</option>
            ${packages.map((p) => `<option value="${escapeHtml(p)}"${p === s.chosenPackage ? ' selected' : ''}>${escapeHtml(p)}</option>`).join('')}
          </select>
        </div>
        <div class="set-comp-list">${body}</div>
        ${qtyOk && s.chosenPackage && s.components.length ? `<div class="set-extras" style="margin-top:8px; padding-top:10px; border-top:1px solid var(--border, #e5e5e5);"></div>` : ''}
      </div>`;
  }).join('');
  sets.forEach((s, setIdx) => renderSetExtras(setIdx));

  // Keep the Description / Variant / SKU panel in step with the dropdown.
  container.querySelectorAll('.set-comp-variant').forEach((sel) => {
    sel.addEventListener('change', () => {
      const row = sel.closest('.set-comp');
      const s = setAssemblyState.sets[Number(sel.closest('.set-assembly-set').dataset.setIdx)];
      const comp = s.components[Number(row.dataset.compIdx)];
      const pick = sel.value === '' ? null : comp.variants[Number(sel.value)];
      row.querySelector('.set-comp-detail').innerHTML = setCompDetailHtml(pick, comp);
      row._picked = null; // another variant - its own serials
      refreshSetCompSerials(row);
    });
  });

  // Variant rows drive the hidden <select> - same change handling as before.
  container.querySelectorAll('.set-variant-pick').forEach((radio) => {
    radio.addEventListener('change', () => {
      const row = radio.closest('.set-comp');
      const sel = row.querySelector('.set-comp-variant');
      row.querySelectorAll('.set-variant-row').forEach((r) => r.classList.toggle('is-picked', r.contains(radio)));
      sel.value = radio.value;
      sel.dispatchEvent(new Event('change'));
    });
  });

  // Serial-tracked parts: pick the serials to reserve (refreshSetCompSerials).
  container.querySelectorAll('.set-comp').forEach((row) => {
    if (!row.querySelector('.set-comp-serials')) return;
    row.querySelector('.set-comp-qty').addEventListener('input', () => refreshSetCompSerials(row));
    row.querySelector('.set-comp-include').addEventListener('change', () => refreshSetCompSerials(row));
    refreshSetCompSerials(row);
  });

  container.querySelectorAll('.set-package-select').forEach((sel) => {
    sel.addEventListener('change', () => {
      const setIdx = Number(sel.closest('.set-assembly-set').dataset.setIdx);
      loadSetPackageComponents(setIdx, sel.value);
    });
  });
}

// --- SET add-ons: items NOT in the package (the POS's accessory slots - Media 1-5, Light, Pump, Pipe,
// Mesh Bag). Each button opens a search over that kind's items (staff_search_set_accessory_items, same
// item pool as the POS); a pick becomes an extra part with its own qty. Rendered per set into its own
// .set-extras box so adding one doesn't reset the package rows above.
const SET_ADDON_KINDS = [
  { kind: 'media', label: 'Media', max: 5 },
  { kind: 'light', label: 'Light', max: 1 },
  { kind: 'pump', label: 'Pump', max: 1 },
  { kind: 'pipe', label: 'Pipe', max: 1 },
  { kind: 'meshbag', label: 'Mesh Bag', max: 1 }
];

function renderSetExtras(setIdx) {
  const setEl = document.querySelector(`#setAssemblyModalSets .set-assembly-set[data-set-idx="${setIdx}"]`);
  const box = setEl?.querySelector('.set-extras');
  if (!box) return;
  const s = setAssemblyState.sets[setIdx];
  const kindLabel = (kind) => SET_ADDON_KINDS.find((k) => k.kind === kind)?.label || kind;

  box.innerHTML = `
    <div style="font-weight:600; margin-bottom:4px;">Add-ons <span class="muted" style="font-weight:400; font-size:12px;">- items not in the package</span></div>
    ${s.extras.map((x, i) => `
      <div class="set-extra" data-extra-idx="${i}" style="display:flex; gap:10px; align-items:flex-start; padding:8px 0; border-top:1px solid var(--border, #e5e5e5);">
        <div style="flex:1; min-width:0;">
          <div style="font-weight:600;">${escapeHtml(kindLabel(x.kind))}${x.kind === 'media' ? ` ${s.extras.filter((e, j) => e.kind === 'media' && j <= i).length}` : ''}</div>
          <div class="set-comp-detail" style="font-size:12.5px; margin-top:4px; padding:6px 8px; border-radius:6px; background:rgba(127,127,127,.08);">${setCompDetailHtml(x.pick, {})}</div>
        </div>
        <input type="number" class="set-extra-qty" min="1" step="1" value="${escapeHtml(String(x.qty))}" style="width:72px;" aria-label="Quantity" />
        <button type="button" class="bc-btn set-extra-remove" title="Remove" aria-label="Remove">&times;</button>
      </div>`).join('')}
    <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
      ${SET_ADDON_KINDS.map((k) => {
        const full = s.extras.filter((x) => x.kind === k.kind).length >= k.max;
        return `<button type="button" class="bc-btn set-addon-btn" data-kind="${k.kind}"${full ? ' disabled' : ''} title="${full ? `Max ${k.max}` : `Add a ${k.label.toLowerCase()} that isn't in the package`}">+ ${escapeHtml(k.label)}</button>`;
      }).join('')}
    </div>
    <div class="set-addon-search hidden" style="margin-top:8px;">
      <input type="search" class="set-addon-query" placeholder="Search..." autocomplete="off" style="width:100%;" />
      <div class="set-addon-results" style="max-height:240px; overflow:auto; margin-top:4px; border:1px solid var(--border, #e5e5e5); border-radius:6px;"></div>
    </div>`;

  box.querySelectorAll('.set-extra-qty').forEach((input) => {
    input.addEventListener('input', () => {
      const x = s.extras[Number(input.closest('.set-extra').dataset.extraIdx)];
      x.qty = input.value;
    });
  });
  box.querySelectorAll('.set-extra-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      s.extras.splice(Number(btn.closest('.set-extra').dataset.extraIdx), 1);
      renderSetExtras(setIdx);
    });
  });

  const searchBox = box.querySelector('.set-addon-search');
  const queryInput = box.querySelector('.set-addon-query');
  const results = box.querySelector('.set-addon-results');
  let activeKind = null;
  let searchTimer = null;
  let searchSeq = 0;

  const runSearch = async () => {
    const seq = ++searchSeq;
    results.innerHTML = '<div class="muted" style="padding:8px;">Searching...</div>';
    const { data, error } = await supabaseClient.rpc('staff_search_set_accessory_items', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_kind: activeKind,
      p_query: queryInput.value.trim() || null
    });
    if (seq !== searchSeq) return; // a newer search is running
    if (error) {
      results.innerHTML = `<div class="error-text" style="padding:8px;">${escapeHtml(error.message || 'Search failed')}</div>`;
      return;
    }
    const rows = data || [];
    results.innerHTML = rows.length
      ? rows.map((r, i) => `
          <button type="button" class="set-addon-result" data-i="${i}" style="display:block; width:100%; text-align:left; padding:8px; border:0; border-bottom:1px solid var(--border, #e5e5e5); background:none; cursor:pointer; color:inherit;">
            <div><b>${escapeHtml(r.sku || r.item_code)}</b>${r.variant_name ? ` &middot; ${escapeHtml(r.variant_name)}` : ''}</div>
            <div class="muted" style="font-size:12px;">${escapeHtml(r.description || r.name || '')}</div>
          </button>`).join('')
      : '<div class="muted" style="padding:8px;">No items found.</div>';
    results.querySelectorAll('.set-addon-result').forEach((btn) => {
      btn.addEventListener('click', () => {
        s.extras.push({ kind: activeKind, pick: rows[Number(btn.dataset.i)], qty: 1 });
        renderSetExtras(setIdx);
      });
    });
  };

  box.querySelectorAll('.set-addon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.kind;
      if (activeKind === kind && !searchBox.classList.contains('hidden')) {
        searchBox.classList.add('hidden'); // second tap closes it
        activeKind = null;
        return;
      }
      activeKind = kind;
      queryInput.value = '';
      queryInput.placeholder = `Search ${SET_ADDON_KINDS.find((k) => k.kind === kind).label.toLowerCase()} - SKU, name...`;
      searchBox.classList.remove('hidden');
      runSearch();
      queryInput.focus();
    });
  });
  queryInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 300);
  });
}

async function loadSetPackageComponents(setIdx, packageName) {
  const s = setAssemblyState.sets[setIdx];
  s.chosenPackage = packageName || '';
  s.components = [];
  renderSetAssemblyModal();
  if (!packageName || !isWholeSetQuantity(s.quantity)) return;

  const { data, error } = await supabaseClient.rpc('staff_get_set_package_components', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_package_name: packageName,
    p_set_qty: parseInt(s.quantity, 10),
    p_order_id: setAssemblyState.orderId
  });
  if (!setAssemblyState || setAssemblyState.sets[setIdx] !== s || s.chosenPackage !== packageName) return; // changed meanwhile
  if (error) {
    const errorEl = document.getElementById('setAssemblyModalError');
    errorEl.textContent = 'Could not load the package parts: ' + (error.message || 'unknown error');
    errorEl.classList.remove('hidden');
    return;
  }
  s.components = data || [];
  renderSetAssemblyModal();
}

function closeSetAssemblyModal(result) {
  document.getElementById('setAssemblyModal').classList.add('hidden');
  const resolve = setAssemblyModalResolve;
  setAssemblyModalResolve = null;
  setAssemblyState = null;
  if (resolve) resolve(result);
}

function wireSetAssemblyModalButtons() {
  document.getElementById('setAssemblyModalCancelBtn').addEventListener('click', () => closeSetAssemblyModal(null));

  document.getElementById('setAssemblyModalConfirmBtn').addEventListener('click', async () => {
    if (!setAssemblyState) return;
    const errorEl = document.getElementById('setAssemblyModalError');
    const confirmBtn = document.getElementById('setAssemblyModalConfirmBtn');
    const problems = [];
    const payload = [];
    const serialNos = []; // reserved for the order with the parts (staff_assemble_online_order_set)

    document.querySelectorAll('#setAssemblyModalSets .set-assembly-set').forEach((setEl) => {
      const s = setAssemblyState.sets[Number(setEl.dataset.setIdx)];
      if (!isWholeSetQuantity(s.quantity)) { problems.push(`${s.description}: quantity is not a whole number`); return; }
      if (!s.chosenPackage) { problems.push(`${s.description}: pick a BOM package`); return; }
      if (!s.components.length) { problems.push(`${s.description}: parts are still loading`); return; }

      const materials = [];
      setEl.querySelectorAll('.set-comp').forEach((row) => {
        if (!row.querySelector('.set-comp-include').checked) return;
        const comp = s.components[Number(row.dataset.compIdx)];
        const qty = parseInt(row.querySelector('.set-comp-qty').value, 10);
        if (!Number.isFinite(qty) || qty <= 0) return; // qty 0 = leave it out
        let pick = comp.default || null;
        const variantSel = row.querySelector('.set-comp-variant');
        if (variantSel) {
          pick = variantSel.value === '' ? null : comp.variants[Number(variantSel.value)];
          if (!pick) { problems.push(`${setComponentTitle(comp)}: choose a variant`); return; }
        }
        if (!pick || !pick.variation_id) { problems.push(`${setComponentTitle(comp)}: not linked to an item in the portal - fix its item code on the Customer Aquarium package, or untick it`); return; }
        if (row.querySelector('.set-comp-serials')) {
          if (row._serialError) { problems.push(`${setComponentTitle(comp)}: serials could not be loaded`); return; }
          const picked = row._picked || [];
          if (picked.length < (row._serialRequired || 0)) {
            problems.push(`${setComponentTitle(comp)}: pick ${row._serialRequired} serial${row._serialRequired === 1 ? '' : 's'}`);
            return;
          }
          picked.forEach((sn) => serialNos.push(sn));
        }
        materials.push({ item_code: pick.item_code || null, variation_id: pick.variation_id, name: pick.name || comp.bom_item_name, quantity: qty });
      });

      // Add-ons (not in the package).
      (s.extras || []).forEach((x) => {
        const qty = parseInt(x.qty, 10);
        if (!Number.isFinite(qty) || qty <= 0) { problems.push(`${x.pick.sku || x.pick.name}: enter a quantity`); return; }
        materials.push({ item_code: x.pick.item_code || null, variation_id: x.pick.variation_id, name: x.pick.name || x.pick.sku, quantity: qty });
      });

      payload.push({
        line_id: s.line_id,
        package_name: s.chosenPackage,
        save_mapping: s.chosenPackage !== s.resolvedPackage,
        materials
      });
    });

    const dupSerials = serialNos.filter((sn, i) => serialNos.indexOf(sn) !== i);
    if (dupSerials.length) problems.push(`Serial ${[...new Set(dupSerials)].join(', ')} is ticked on two parts - untick one`);

    if (problems.length) {
      errorEl.textContent = problems.join(' · ');
      errorEl.classList.remove('hidden');
      return;
    }
    errorEl.classList.add('hidden');

    const cancelBtn = document.getElementById('setAssemblyModalCancelBtn');
    confirmBtn.disabled = true;
    cancelBtn.disabled = true; // Pancake may already be updated - don't let a cancel strand To Ship
    const originalLabel = confirmBtn.textContent;
    confirmBtn.textContent = 'Saving...';
    // Parts + serial reservations in one transaction - if Pancake fails, nothing is reserved.
    const { data, error } = await supabaseClient.rpc('staff_assemble_online_order_set', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: setAssemblyState.orderId,
      p_sets: payload,
      p_serial_nos: serialNos
    });
    confirmBtn.disabled = false;
    cancelBtn.disabled = false;
    confirmBtn.textContent = originalLabel;

    if (error) {
      errorEl.textContent = 'Could not save the SET parts: ' + (error.message || 'unknown error');
      errorEl.classList.remove('hidden');
      return;
    }
    if (data && data.resynced === false) {
      // Pancake has the parts; only the local copy is behind - the regular sync catches up.
      alert('SET parts were saved, but the portal could not re-read the order yet. If the serial picker is missing a part, cancel and try To Ship again in a minute.');
    }
    closeSetAssemblyModal('done');
  });
}

async function getOrderSerialRequirements(orderId) {
  const { data, error } = await supabaseClient.rpc('admin_get_online_order_serial_requirements', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (error) throw error;
  const requirements = data || [];
  if (requirements.length === 0) return requirements;

  // Units that already have a serial SOLD to this order (e.g. 109342: created at Production Done / by
  // the desktop) don't need another one. The RPC returns each line's full quantity, and
  // admin_update_online_order_status refuses new serials beyond it ("this order needs 2 and 2 already
  // have a serial"), so only the remainder is asked for - nothing left = no picker at all.
  const { data: owned, error: ownedError } = await supabaseClient
    .from('ItemSerialTracking')
    .select('ItemCode, VariantCode')
    .eq('SoldOnlineOrderId', String(orderId))
    .eq('Status', 'SOLD');
  if (ownedError) throw ownedError;
  const ownedKey = (code, variation) => `${code || ''}|${(variation || '').trim()}`;
  const haveByKey = new Map();
  (owned || []).forEach((s) => {
    const key = ownedKey(s.ItemCode, s.VariantCode);
    haveByKey.set(key, (haveByKey.get(key) || 0) + 1);
  });

  return requirements
    .map((r) => {
      const key = ownedKey(r.item_code, r.variation_id);
      const have = haveByKey.get(key) || 0;
      const used = Math.min(have, r.quantity_needed);
      haveByKey.set(key, have - used);
      return { ...r, quantity_needed: r.quantity_needed - used };
    })
    .filter((r) => r.quantity_needed > 0);
}

// The order's reserved serials (built for it, or reserved in the Serial Tracker). Quietly none before
// supabase_serial_order_reservation.sql is run (no ReservedForOrderId column yet).
async function loadShipReservedSerials(link) {
  shipReservedLink = link || null;
  shipReservedSerials = [];
  if (!shipReservedLink) return;
  const { data, error } = await supabaseClient
    .from('ItemSerialTracking')
    .select('RunningSerialNo, SerialNo, ItemCode, VariantCode')
    .eq('Status', 'RESERVED')
    .eq('ReservedForOrderId', shipReservedLink)
    .order('SerialNo');
  if (error) {
    console.warn('reserved serials:', error.message);
    shipReservedLink = null; // search stays In Stock only
    return;
  }
  shipReservedSerials = data || [];
}

// --- Serial picker modal (#shipSerialModal) ---------------------------------------------------
// Reuses the .serial-tag-picker/.serial-tag-chip/.item-suggest-* styling and interaction pattern
// Transfer Orders already established (js/transferOrders.js's searchAvailableSerialsForRow etc.) -
// duplicated rather than shared, same "no module system" reason as resolveIsProductionWarehouse
// above. Only offers EXISTING IN_STOCK serials (see supabase_online_order_to_ship_serials.sql's
// header comment) - if staff can't find enough, Confirm blocks with a message pointing them to the
// desktop app instead of letting them ship short.

function getSelectedSerialsForShipPicker(picker) {
  try {
    return JSON.parse(picker.dataset.selected || '[]');
  } catch {
    return [];
  }
}

function updateShipSerialTagCount(picker) {
  const selected = getSelectedSerialsForShipPicker(picker);
  const required = Math.max(0, parseFloat(picker.dataset.required) || 0);
  const countEl = picker.querySelector('.serial-tag-count');
  const satisfied = selected.length === required;
  const fresh = selected.filter((s) => s.isNew).length;
  countEl.textContent = `${selected.length} / ${required} selected${fresh ? ` (${fresh} new)` : ''}`;
  countEl.classList.toggle('satisfied', satisfied && required > 0);
  countEl.classList.toggle('unsatisfied', !satisfied);
  const newBtn = picker.querySelector('.serial-tag-new');
  if (newBtn) newBtn.disabled = selected.length >= required;
  // A "Pick a serial for every unit" error from an earlier Confirm is stale once the selection
  // changes - clear it so a now-complete picker doesn't still show it.
  document.getElementById('shipSerialModalError')?.classList.add('hidden');
}

// "+ New serial" - per "is it possible to move the printout of serials" / "at ready to ship": a
// placeholder for a unit with no In Stock serial. The real serial (RS-<ItemCode>-<YY>-000001) is
// created by admin_update_online_order_status when the order ships, and its label printed then
// (supabase_online_order_ship_new_serials.sql). Placeholders use negative ids so they never clash
// with a real RunningSerialNo.
let shipNewSerialSeq = 0;
// False for a Store Manager's To Ship at a non-production store (set by handleToShipClick): no
// "+ New serial" - only production creates serials - and a short line can ship without one.
let shipAllowsNewSerials = true;
// Online Order Staff Ready to Ship: every unit needs a real in-stock serial - no "+ New serial", no "ship anyway".
let shipRequiresAllSerials = false;
function addNewSerialPlaceholder(picker) {
  const selected = getSelectedSerialsForShipPicker(picker);
  const required = Math.max(0, parseFloat(picker.dataset.required) || 0);
  if (selected.length >= required) return;
  selected.push({ runningSerialNo: -(++shipNewSerialSeq), serialNo: 'New serial', isNew: true });
  picker.dataset.selected = JSON.stringify(selected);
  renderShipSerialTagChips(picker);
  updateShipSerialTagCount(picker);
}

function renderShipSerialTagChips(picker) {
  const chipsEl = picker.querySelector('.serial-tag-chips');
  const selected = getSelectedSerialsForShipPicker(picker);
  chipsEl.innerHTML = selected
    .map((s) => `
      <span class="serial-tag-chip${s.isNew ? ' is-new' : ''}" data-running-serial-no="${s.runningSerialNo}" ${s.isNew ? 'title="Created and printed when the order ships"' : s.isReserved ? 'title="Reserved for this order"' : ''}>
        ${s.isNew ? '&#65291; New serial' : escapeHtml(s.serialNo)}${s.isReserved ? ' <span class="badge badge-warning" style="font-size:10px;">Reserved</span>' : ''}<span class="serial-tag-chip-remove" title="Remove">&times;</span>
      </span>
    `)
    .join('');

  chipsEl.querySelectorAll('.serial-tag-chip-remove').forEach((removeBtn) => {
    removeBtn.addEventListener('click', () => {
      const chip = removeBtn.closest('.serial-tag-chip');
      const runningSerialNo = Number(chip.dataset.runningSerialNo);
      const remaining = getSelectedSerialsForShipPicker(picker).filter((s) => s.runningSerialNo !== runningSerialNo);
      picker.dataset.selected = JSON.stringify(remaining);
      renderShipSerialTagChips(picker);
      updateShipSerialTagCount(picker);
    });
  });
}

function addSerialTagToShipPicker(picker, serial) {
  const selected = getSelectedSerialsForShipPicker(picker);
  if (selected.some((s) => s.runningSerialNo === serial.runningSerialNo)) return;
  selected.push(serial);
  picker.dataset.selected = JSON.stringify(selected);
  renderShipSerialTagChips(picker);
  updateShipSerialTagCount(picker);
}

async function searchAvailableSerialsForShipLine(lineEl, picker, searchText) {
  const dropdown = picker.querySelector('.serial-tag-dropdown');
  const itemCode = lineEl.dataset.itemCode;
  const variationId = lineEl.dataset.variationId;

  let query = supabaseClient
    .from('ItemSerialTracking')
    .select(shipReservedLink ? 'RunningSerialNo, SerialNo, ItemCode, VariantCode, Status, ReservedForOrderId' : 'RunningSerialNo, SerialNo, ItemCode, VariantCode, Status')
    .eq('ItemCode', itemCode);
  // In Stock, plus units RESERVED for this order (another order's are dropped below).
  query = shipReservedLink ? query.in('Status', ['IN_STOCK', 'RESERVED']) : query.eq('Status', 'IN_STOCK');
  query = variationId ? query.eq('VariantCode', variationId) : query.or('VariantCode.is.null,VariantCode.eq.');
  // Only offer serials physically at the staff member's own location - same reasoning as Transfer
  // Orders' identical restriction (searchAvailableSerialsForRow). Staff with no assigned warehouse
  // stay unrestricted, same convention used everywhere else this session field is checked.
  // Shipping from stock, or All-Branch Fabrication on another branch's order: the order's own branch
  // instead (shipSerialWarehouse, set by handleToShipClick).
  const serialLocation = shipSerialWarehouse || currentSession?.warehouseName;
  if (serialLocation) {
    query = query.eq('Location', serialLocation);
  }
  if (searchText && searchText.trim()) {
    query = query.ilike('SerialNo', `%${searchText.trim()}%`);
  }
  query = query.order('SerialNo').limit(20);

  const { data, error } = await query;

  if (error) {
    dropdown.innerHTML = `<div class="item-suggest-empty error-text">${escapeHtml(error.message)}</div>`;
    dropdown.classList.remove('hidden');
    return;
  }

  const selected = getSelectedSerialsForShipPicker(picker);
  const alreadySelected = new Set(selected.map((s) => s.runningSerialNo));
  const available = (data || []).filter((s) => !alreadySelected.has(s.RunningSerialNo)
    && (s.Status !== 'RESERVED' || s.ReservedForOrderId === shipReservedLink));

  if (available.length === 0) {
    dropdown.innerHTML = '<div class="item-suggest-empty muted">No available serials found.</div>';
    dropdown.classList.remove('hidden');
    return;
  }

  dropdown.innerHTML = available
    .map((s) => `<div class="item-suggest-option" data-running-serial-no="${s.RunningSerialNo}" data-serial-no="${encodeURIComponent(s.SerialNo)}" data-reserved="${s.Status === 'RESERVED' ? '1' : ''}">${escapeHtml(s.SerialNo)}${s.Status === 'RESERVED' ? ' <span class="badge badge-warning" style="font-size:10px;">Reserved for this order</span>' : ''}</div>`)
    .join('');
  dropdown.classList.remove('hidden');

  // mousedown + preventDefault, same reasoning as Transfer Orders' identical picker - keeps the
  // search input focused so there's no blur-vs-click race hiding the dropdown before a pick lands.
  dropdown.querySelectorAll('.item-suggest-option').forEach((opt) => {
    opt.addEventListener('mousedown', (e) => {
      e.preventDefault();
      addSerialTagToShipPicker(picker, {
        runningSerialNo: Number(opt.dataset.runningSerialNo),
        serialNo: decodeURIComponent(opt.dataset.serialNo),
        isReserved: opt.dataset.reserved === '1'
      });
      dropdown.classList.add('hidden');
      dropdown.innerHTML = '';
      picker.querySelector('.serial-tag-search').value = '';
    });
  });
}

function wireShipSerialPicker(lineEl, picker) {
  updateShipSerialTagCount(picker);
  picker.querySelector('.serial-tag-new')?.addEventListener('click', () => addNewSerialPlaceholder(picker));

  const searchInput = picker.querySelector('.serial-tag-search');
  const dropdown = picker.querySelector('.serial-tag-dropdown');
  let debounceHandle = null;

  searchInput.addEventListener('input', (e) => {
    clearTimeout(debounceHandle);
    const value = e.target.value;
    debounceHandle = setTimeout(() => searchAvailableSerialsForShipLine(lineEl, picker, value), 250);
  });
  searchInput.addEventListener('focus', () => searchAvailableSerialsForShipLine(lineEl, picker, searchInput.value));
  searchInput.addEventListener('blur', () => {
    setTimeout(() => dropdown.classList.add('hidden'), 150);
  });
}

function renderShipSerialModal(requirements) {
  const container = document.getElementById('shipSerialModalLines');
  container.innerHTML = requirements
    .map((r) => `
      <div class="ship-serial-line" data-line-id="${r.line_id}" data-item-code="${escapeHtml(r.item_code)}" data-variation-id="${escapeHtml(r.variation_id || '')}" data-description="${escapeHtml(r.description || r.item_code)}" style="margin-bottom:18px;">
        <div class="ship-serial-line-label" style="font-weight:600; margin-bottom:6px;">${escapeHtml(r.description || r.item_code)} <span class="muted">(need ${r.quantity_needed})</span></div>
        <div class="serial-tag-picker" data-required="${r.quantity_needed}" data-selected="[]">
          <div class="serial-tag-count muted">0 / ${r.quantity_needed} selected</div>
          <div class="serial-tag-chips"></div>
          <div class="serial-tag-row">
            <input type="text" class="serial-tag-search" placeholder="Search serial no..." autocomplete="off" />
            ${shipAllowsNewSerials ? '<button type="button" class="bc-btn serial-tag-new" title="No serial in stock - create one when the order ships and print its label">&#65291; New serial</button>' : ''}
          </div>
          <div class="serial-tag-dropdown hidden"></div>
        </div>
      </div>
    `)
    .join('');

  // Units reserved for this order are pre-picked on their line (each used once).
  const reservedPool = [...shipReservedSerials];
  container.querySelectorAll('.ship-serial-line').forEach((lineEl) => {
    const picker = lineEl.querySelector('.serial-tag-picker');
    wireShipSerialPicker(lineEl, picker);
    const required = Math.max(0, Math.round(parseFloat(picker.dataset.required) || 0));
    const variation = (lineEl.dataset.variationId || '').trim();
    for (let i = reservedPool.length - 1; i >= 0 && getSelectedSerialsForShipPicker(picker).length < required; i--) {
      const s = reservedPool[i];
      if (s.ItemCode !== lineEl.dataset.itemCode || (s.VariantCode || '').trim() !== variation) continue;
      reservedPool.splice(i, 1);
      addSerialTagToShipPicker(picker, { runningSerialNo: s.RunningSerialNo, serialNo: s.SerialNo, isReserved: true });
    }
    // Custom builds start pre-filled with "+ New serial" (see isCustomBuildItem) - removable if a
    // unit does have a serial already.
    if (shipAllowsNewSerials && isCustomBuildItem(lineEl.dataset.itemCode, lineEl.dataset.description)) {
      while (getSelectedSerialsForShipPicker(picker).length < required) addNewSerialPlaceholder(picker);
    }
  });
}

// Per "if its a custom item and there is no serial.. should we print the serial automatically": a
// custom aquarium / stand / sump is built for this one order, so there's never an In Stock serial to
// pick - it always gets a new serial (created and label printed when the order ships). Stock items
// (AQ-..., production categories) still have their built units picked.
// Checks the item code AND the line description: a custom aquarium's line often resolves to its
// variant's own item code (not "CUSTOM-..."), with "CUSTOM-AQUARIUM" only in the description.
function isCustomBuildItem(itemCode, description) {
  const pattern = /(^|[^a-z])custom[\s_-]*(aquarium|tank|stand|sump|cabinet)/i;
  return pattern.test(itemCode || '') || pattern.test(description || '');
}

// Resolves with an array of runningSerialNo once every line is fully picked and Confirm is
// clicked, or null if staff cancels - handleToShipClick treats null as "abort To Ship entirely".
let shipSerialModalResolve = null;

function openShipSerialModal(requirements) {
  // Only custom builds on the order - nothing to pick, so no picker at all: every unit gets a new
  // serial and its label prints once the status change goes through. Not when units are reserved for
  // the order - the picker shows them pre-picked.
  if (shipAllowsNewSerials && !shipReservedSerials.length && requirements.length && requirements.every((r) => isCustomBuildItem(r.item_code, r.description))) {
    return Promise.resolve({
      running: [],
      fresh: requirements.map((r) => ({
        item_code: r.item_code,
        variation_id: r.variation_id || null,
        description: r.description || r.item_code,
        quantity: Math.max(1, Math.round(parseFloat(r.quantity_needed) || 1))
      }))
    });
  }
  return new Promise((resolve) => {
    shipSerialModalResolve = resolve;
    document.getElementById('shipSerialModalError').classList.add('hidden');
    renderShipSerialModal(requirements);
    document.getElementById('shipSerialModal').classList.remove('hidden');
  });
}

function closeShipSerialModal(result) {
  document.getElementById('shipSerialModal').classList.add('hidden');
  const resolve = shipSerialModalResolve;
  shipSerialModalResolve = null;
  if (resolve) resolve(result);
}

function wireShipSerialModalButtons() {
  document.getElementById('shipSerialModalCancelBtn').addEventListener('click', () => closeShipSerialModal(null));

  document.getElementById('shipSerialModalConfirmBtn').addEventListener('click', () => {
    const pickers = Array.from(document.querySelectorAll('#shipSerialModalLines .serial-tag-picker'));
    const errorEl = document.getElementById('shipSerialModalError');
    const incompleteLabels = [];
    const running = [];
    const fresh = [];

    pickers.forEach((picker) => {
      const lineEl = picker.closest('.ship-serial-line');
      const required = Math.max(0, parseFloat(picker.dataset.required) || 0);
      const selected = getSelectedSerialsForShipPicker(picker);
      if (selected.length < required) {
        incompleteLabels.push(lineEl.querySelector('.ship-serial-line-label').textContent.trim());
      }
      running.push(...selected.filter((s) => !s.isNew).map((s) => s.runningSerialNo));
      const newCount = selected.filter((s) => s.isNew).length;
      if (newCount) {
        fresh.push({
          item_code: lineEl.dataset.itemCode,
          variation_id: lineEl.dataset.variationId || null,
          description: lineEl.dataset.description,
          quantity: newCount
        });
      }
    });

    if (incompleteLabels.length > 0 && shipRequiresAllSerials) {
      errorEl.textContent = `Pick an in-stock serial for every unit: ${incompleteLabels.join(', ')}.`;
      errorEl.classList.remove('hidden');
      return;
    }

    // Non-production store: ship what's on hand, the rest stays without a serial (desktop does the same).
    if (incompleteLabels.length > 0 && !shipAllowsNewSerials) {
      if (!window.confirm(`This store doesn't have a serial for every unit:\n${incompleteLabels.join('\n')}\n\nShip anyway? Those units will stay without a serial (only production can create serials).`)) return;
      closeShipSerialModal({ running, fresh: [] });
      return;
    }

    if (incompleteLabels.length > 0) {
      errorEl.textContent = `Pick a serial for every unit needed: ${incompleteLabels.join(', ')}. No serial in stock? Tap "+ New serial".`;
      errorEl.classList.remove('hidden');
      return;
    }

    // { running: existing serials to claim, fresh: new serials to create } - see applyStatusChange.
    closeShipSerialModal({ running, fresh });
  });
}

// Tracks which order/button is waiting on the shared #toShipPhotoInput's result (see
// handleToShipClick/handleToShipPhotoSelected/handleToShipPhotoCancelled below).
let pendingToShip = null;

function handleOrderTableClick(event) {
  const toShipBtn = event.target.closest('.status-to-ship-btn');
  const sendPhotoBtn = event.target.closest('.status-send-photo-btn');
  const sendMessageBtn = event.target.closest('.status-send-message-btn');
  const nextStepBtn = event.target.closest('.status-next-step-btn');
  if (!toShipBtn && !sendPhotoBtn && !sendMessageBtn && !nextStepBtn) return;

  // Generic [data-order-id] (not tr[data-order-id]) - matches both the flat table's <tr> rows and
  // the grouped view's <div class="order-card"> cards (see orderCardHtml above), since the same
  // handler covers both.
  const row = event.target.closest('[data-order-id]');
  if (!row) return;

  if (sendMessageBtn) {
    openSendMessageModal(row.dataset.orderId);
    return;
  }
  if (sendPhotoBtn) {
    handleSendPhotoClick(row.dataset.orderId, sendPhotoBtn);
    return;
  }
  if (nextStepBtn) {
    handleNextStepClick(row.dataset.orderId, nextStepBtn);
    return;
  }
  handleToShipClick(row.dataset.orderId, toShipBtn);
}

// "TO-SHIP" (was a generic "Send Message" button, per direct request now labeled/prefilled for
// this one use) - brings GMA Conversations' own "Send to customer" capability to this page, per
// direct request. Not every order here came from a GMA conversation though, so the routing has to
// be resolved per-order first (admin_get_online_order_messaging_route, see sql/supabase_online_
// order_send_message.sql's header comment for the full reasoning): a GMA-originated order has no
// Pancake conversation at all (Psid is always null for those) and can only be reached via the GMA
// Facebook Page's own Graph API - the exact same chatbot-staff-reply Edge Function GMA
// Conversations' own send button already calls, just with an explicit psid instead of relying on
// that page's "currently open conversation" state. Every other order already has a real Pancake
// conversation (Page_ID/Conversation_ID, populated by the regular sync) and goes through
// admin_send_online_order_message instead, which mirrors _send_online_order_status_message's own
// Pancake call exactly.
//
// The composer now opens prefilled with admin_render_online_order_to_ship_message's output - the
// exact same "your order is ready" template the local POS (OnlineOrdersForm.cs's To Ship button/
// GlobalSettings.PickupReadyMessage) sends, so staff aren't typing it from scratch. Still an
// editable textarea before Send, same as before.
let sendMessageOrderId = null;
let sendMessageRoute = null;

// Sends the standard "your order is ready" message (same template as the dialog) for a Pancake
// conversation order, with no dialog. True when Pancake accepted it.
async function resendToShipMessage(orderId) {
  const creds = { p_admin_username: currentSession.username, p_admin_password: currentSession.password, p_order_id: orderId };
  const { data: text, error: renderError } = await supabaseClient.rpc('admin_render_online_order_to_ship_message', creds);
  if (renderError || !text || !String(text).trim()) return false;
  const { error } = await supabaseClient.rpc('admin_send_online_order_message', { ...creds, p_message: text });
  return !error;
}

async function openSendMessageModal(orderId) {
  sendMessageOrderId = orderId;
  sendMessageRoute = null;

  const modal = document.getElementById('sendOrderMessageModal');
  const subEl = document.getElementById('sendOrderMessageSub');
  const errorEl = document.getElementById('sendOrderMessageError');
  const textEl = document.getElementById('sendOrderMessageText');
  const sendBtn = document.getElementById('sendOrderMessageSendBtn');

  textEl.value = '';
  errorEl.classList.add('hidden');
  subEl.textContent = `Order ${orderId} - checking where this customer can be reached...`;
  sendBtn.disabled = true;
  modal.classList.remove('hidden');

  const [routeResult, messageResult] = await Promise.all([
    supabaseClient.rpc('admin_get_online_order_messaging_route', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId
    }),
    supabaseClient.rpc('admin_render_online_order_to_ship_message', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId
    })
  ]);
  const { data, error } = routeResult;

  // Prefill is best-effort - a failure here shouldn't block sending, just leaves the textarea for
  // staff to type into manually like before.
  if (!messageResult.error && messageResult.data) {
    textEl.value = messageResult.data;
  }

  if (error || !data || data.length === 0) {
    subEl.textContent = `Order ${orderId}`;
    errorEl.textContent = error?.message || 'Could not determine how to reach this customer.';
    errorEl.classList.remove('hidden');
    return;
  }

  sendMessageRoute = data[0];
  const name = sendMessageRoute.customer_name || 'this customer';

  if (sendMessageRoute.is_gma_order) {
    subEl.textContent = `To ${name} (Order ${orderId}) - via the GMA Page.`;
    sendBtn.disabled = false;
  } else if (sendMessageRoute.has_pancake_conversation) {
    subEl.textContent = `To ${name} (Order ${orderId}) - via Messenger.`;
    sendBtn.disabled = false;
  } else {
    subEl.textContent = `Order ${orderId}`;
    errorEl.textContent = 'This order has no linked Messenger conversation on either platform - there is nowhere to send a message.';
    errorEl.classList.remove('hidden');
  }
}

function closeSendMessageModal() {
  document.getElementById('sendOrderMessageModal').classList.add('hidden');
  sendMessageOrderId = null;
  sendMessageRoute = null;
}

async function submitSendOrderMessage() {
  const errorEl = document.getElementById('sendOrderMessageError');
  const textEl = document.getElementById('sendOrderMessageText');
  const sendBtn = document.getElementById('sendOrderMessageSendBtn');
  errorEl.classList.add('hidden');

  const message = textEl.value.trim();
  if (!message) {
    errorEl.textContent = 'Enter a message first.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (!sendMessageRoute) return;

  sendBtn.disabled = true;
  try {
    if (sendMessageRoute.is_gma_order) {
      const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/chatbot-staff-reply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`,
          'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({
          admin_username: currentSession.username,
          admin_password: currentSession.password,
          psid: sendMessageRoute.gma_psid,
          message,
          images: []
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || `Send failed (${response.status}).`);
      }
    } else {
      const { error } = await supabaseClient.rpc('admin_send_online_order_message', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_order_id: sendMessageOrderId,
        p_message: message
      });
      if (error) throw error;
    }

    closeSendMessageModal();
  } catch (err) {
    errorEl.textContent = err?.message || 'Could not send the message.';
    errorEl.classList.remove('hidden');
  } finally {
    sendBtn.disabled = false;
  }
}

function wireSendMessageModalButtons() {
  document.getElementById('sendOrderMessageCancelBtn').addEventListener('click', closeSendMessageModal);
  document.getElementById('sendOrderMessageSendBtn').addEventListener('click', submitSendOrderMessage);
}

// Delegated on #setupContent (see init() below) so this fires for the Tank/Stand Maker dropdowns
// (makerSelectHtml) in both the flat table (orderRowsHtml) and the grouped card view
// (orderCardHtml) - same delegation convention as handleOrderTableClick above, just for 'change'
// instead of 'click'. data-role ('tank'/'stand'/'dispatcher') tells admin_assign_online_order_maker which of
// the three columns this particular dropdown writes.
async function handleAssignProductionMemberChange(event) {
  const select = event.target.closest('.assign-maker-select');
  if (!select) return;

  const orderId = select.dataset.orderId;
  const role = select.dataset.role;
  const username = select.value || null;

  select.disabled = true;
  const { data, error } = await supabaseClient.rpc('admin_assign_online_order_maker', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_role: role,
    p_username: username
  });
  select.disabled = false;

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    alert('Could not update the assignment: ' + (error?.message || result?.message || 'unknown error'));
    await refreshCurrentOrders(); // reverts the dropdown back to its last saved value
    if (select.closest('#orderCardModal')) renderOrderCardAssignments();
    return;
  }

  // Edited on the Online Order document - reload the list so its Tank/Stand/Dispatcher columns
  // and the derived "Assigned" status reflect it (the card header refreshes from the new rows).
  if (select.closest('#orderCardModal')) {
    await refreshCurrentOrders();
    if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
  }
}

// Mirrors OnlineOrdersForm.cs's EnsureOrderSerialTrackingAsync gate: at a production warehouse, a
// serial-tracked line (e.g. a custom aquarium) needs a physical unit's serial picked and tied to
// this order before it can ship - see supabase_online_order_to_ship_serials.sql. Only checked at
// all when the logged-in staff's own warehouse is Production (currentSessionIsProductionWarehouse,
// resolved once at init) - a regular store's To Ship never needed this, same as the desktop.
// Cancelling the serial picker aborts the whole To Ship action (nothing sent, nothing changed).
async function handleToShipClick(orderId, toShipBtn, { readyToShip = false, fromStock = false, linesRefreshed = false } = {}) {
  const productionBlock = toShipProductionBlock(findFlatOrder(orderId));
  if (productionBlock) {
    alert(`Order ${orderId} can't go To Ship yet.\n\n${productionBlock}`);
    return;
  }
  // Store Managers can To Ship their own branch's orders even while the general button is off - per
  // "can we allow the store manager to-ship the order". They always pick serials at their own store,
  // and a non-production store can't create new ones (same as the desktop's To Ship).
  // A Super User's To Ship (from Confirmed / Printed / Assigned, any branch) goes through the same RPC -
  // admin_store_manager_to_ship_online_order already accepts Super Users and isn't branch-scoped for
  // them. Portal-only (AO-) orders keep their own path below.
  const superUserShip = !readyToShip && !!currentSession?.isSuperUser && !isPortalOnlyOrder(findFlatOrder(orderId));
  const storeManagerShip = !readyToShip && (isStoreManagerShipper() || superUserShip);
  if (storeManagerShip) storeManagerShipOrderIds.add(String(orderId));
  else storeManagerShipOrderIds.delete(String(orderId));
  // Portal-only orders can't go through the POS at all, so their To Ship runs here regardless of
  // TO_SHIP_ENABLED (admin_portal_order_to_ship).
  const portalShip = !storeManagerShip && !fromStock && isPortalOnlyOrder(findFlatOrder(orderId));
  if (portalShip) portalShipOrderIds.add(String(orderId));
  else portalShipOrderIds.delete(String(orderId));
  if (storeManagerShip && !superUserShip) {
    const order = findFlatOrder(orderId);
    if (currentSession.warehouseName && order && (order.warehouse_name || '') !== currentSession.warehouseName) {
      alert(`Order ${orderId} belongs to ${order.warehouse_name || 'another branch'} - you can only To Ship orders for ${currentSession.warehouseName}.`);
      return;
    }
  }
  // Online Order Staff (not a Production Manager): in-stock serials only, one for every unit.
  shipRequiresAllSerials = !!currentSession.isOnlineOrderStaff && !canAssignOrders();
  shipAllowsNewSerials = !(storeManagerShip && !superUserShip && !currentSessionIsProductionWarehouse) && !shipRequiresAllSerials;

  // Ready to Ship (the Production Manager's next-step button on a Production Done order) runs this
  // real flow even while the general To Ship button is still switched off - see nextStepFor.
  if (!TO_SHIP_ENABLED && !readyToShip && !storeManagerShip && !portalShip) {
    alert('To-Ship is under construction, please To-Ship through the local POS for now.');
    return;
  }

  // SET items first, same order as the desktop (SET explosion, then serials): the exploded parts
  // (tank, stand, ...) are real order lines by the time the serial check runs. This also re-reads the
  // order from Pancake, so the refresh below is skipped.
  const setStep = await runSetAssemblyStep(orderId, toShipBtn, { pendingOnly: true });
  if (setStep === null) return;
  if (setStep !== 'skipped') linesRefreshed = true;
  // The SET parts are real order lines now - recount stock from them if To Ship stops after this.
  if (setStep === 'done') stockStatusCache.delete(String(orderId));

  let serialRunningNos = null;
  // Shipping from stock (see stockStatusFor): the serials must be picked no matter which warehouse the
  // manager is logged in at, and they're searched at the ORDER's branch, where the stock was counted.
  // All-Branch Fabrication staff working another branch's order (e.g. Amaya staff on a GMA order): per
  // "allow the GMA serials lookup if my user is ALL-Branch Fabrication" - search at the order's branch too.
  const shipOrder = findFlatOrder(orderId);
  const otherBranch = shipOrder?.warehouse_name && currentSession.warehouseName
    && shipOrder.warehouse_name !== currentSession.warehouseName ? shipOrder.warehouse_name : null;
  shipSerialWarehouse = fromStock ? (stockStatusFor(shipOrder)?.warehouse_name || null)
    : (otherBranch && canSeeAllBranchFabrication() ? otherBranch : null);
  if (fromStock) shipFromStockOrderIds.add(String(orderId));
  else shipFromStockOrderIds.delete(String(orderId));

  if (currentSessionIsProductionWarehouse || fromStock || storeManagerShip || portalShip) {
    toShipBtn.disabled = true;
    if (!linesRefreshed) {
      const refreshError = await refreshOrderLinesFromPancake(orderId);
      if (refreshError) {
        alert(refreshError);
        toShipBtn.disabled = false;
        return;
      }
    }
    let requirements;
    try {
      requirements = await getOrderSerialRequirements(orderId);
    } catch (err) {
      alert('Could not check serial requirements for this order: ' + (err?.message || 'unknown error'));
      toShipBtn.disabled = false;
      return;
    }
    toShipBtn.disabled = false;

    if (requirements.length > 0) {
      await loadShipReservedSerials(String(orderId));
      serialRunningNos = await openShipSerialModal(requirements);
      if (serialRunningNos === null) return; // cancelled - To Ship not sent at all
    }
  }

  // Mirrors OnlineOrdersForm.cs's "To Ship" behavior: asks staff to confirm before notifying the
  // customer (the status change itself always goes through either way - the confirm only gates the
  // message/photo). This is the only manual status action offered on this page (see the comment
  // near the top of this file) - the button click plus the confirm() prompt means a status change
  // can never fire from a single accidental click.
  //
  // Per direct request, staff can snap a photo of the packed order on their phone and have it go
  // out with the ready notification - only prompted when notifying, since a photo is pointless
  // otherwise. Cancelling the camera/file picker just sends the text-only message.
  // Three choices (was the browser's OK/Cancel, where Cancel still moved the order to To Ship and only
  // skipped the message): message + To Ship / To Ship only / Cancel = nothing changes.
  const choice = await confirmAction({
    caption: 'TO SHIP',
    title: shipOrder ? orderLabel(shipOrder) : `Order ${orderId}`,
    message: 'Order complete? Move it to To Ship.\n\nDo you also want to update the customer?',
    confirmLabel: 'To Ship + Message Customer',
    altLabel: 'To Ship Only',
    tone: 'is-ship'
  });
  if (!choice) return; // Cancel - status not changed
  const notifyCustomer = choice === true;

  if (!notifyCustomer) {
    applyStatusChange(orderId, 'To Ship', false, null, null, serialRunningNos, toShipBtn);
    return;
  }

  // Per "can we removed the picture requirement for now? ill put that back later" - Ready to Ship
  // sends the text message without asking for a photo. Flip READY_TO_SHIP_ASKS_PHOTO back to true to
  // restore the photo step.
  if (readyToShip && !READY_TO_SHIP_ASKS_PHOTO) {
    applyStatusChange(orderId, 'To Ship', true, null, null, serialRunningNos, toShipBtn);
    return;
  }

  pendingToShip = { orderId, triggerEl: toShipBtn, serialRunningNos };
  document.getElementById('toShipPhotoInput').click();
}

// Uploads the captured photo via the same signed-upload flow as Online Order Line attachments (see
// supabase_online_order_status_photo.sql) - returns {url, storagePath}, or null (with an alert) if
// the upload itself failed. Shared by both the (currently disabled) To Ship photo step and the
// standalone Send Photo button below - neither RPC it calls cares which flow triggered it.
// { quiet: true } (confirmWithPhoto) returns { error } instead of alerting.
async function uploadOrderStatusPhoto(orderId, file, { quiet = false } = {}) {
  const { data, error } = await supabaseClient.rpc('admin_create_online_order_status_photo_upload', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_file_name: file.name || 'photo.jpg'
  });

  if (error || !data || !data[0]) {
    const msg = 'Could not prepare the photo upload: ' + (error ? error.message : 'unknown error');
    if (quiet) return { error: msg };
    alert(msg);
    return null;
  }

  const { storage_path, upload_token, public_url } = data[0];
  const { error: uploadError } = await supabaseClient.storage
    .from('online-order-status-photos')
    .uploadToSignedUrl(storage_path, upload_token, file);

  if (uploadError) {
    const msg = 'Photo upload failed: ' + uploadError.message;
    if (quiet) return { error: msg };
    alert(msg);
    return null;
  }

  return { url: public_url, storagePath: storage_path };
}

async function handleToShipPhotoSelected(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  const pending = pendingToShip;
  pendingToShip = null;
  input.value = ''; // reset so picking the same file again still fires 'change' next time

  if (!pending) return;

  if (!file) {
    // Some browsers fire 'change' with an empty file list instead of a 'cancel' event.
    applyStatusChange(pending.orderId, 'To Ship', true, null, null, pending.serialRunningNos, pending.triggerEl);
    return;
  }

  const photo = await uploadOrderStatusPhoto(pending.orderId, file);
  applyStatusChange(pending.orderId, 'To Ship', true, photo ? photo.url : null, photo ? photo.storagePath : null, pending.serialRunningNos, pending.triggerEl);
}

function handleToShipPhotoCancelled() {
  const pending = pendingToShip;
  pendingToShip = null;
  if (!pending) return;
  applyStatusChange(pending.orderId, 'To Ship', true, null, null, pending.serialRunningNos, pending.triggerEl);
}

// --- Standalone "Send Photo" button --------------------------------------------------------
// Per direct request: detached entirely from the To Ship flow above (and from any status change -
// admin_send_online_order_status_photo just messages whatever conversation is on the order record
// already, it was never actually coupled to a status transition server-side). Lets staff send a
// packed-order photo to the customer regardless of To Ship's enabled state or the order's status.

let pendingSendPhoto = null;
let sendPhotoPickChoices = [];

// Per "if it clicks can you ask the user to choose on the photo of the order if there is any" - opens
// a picker with the photos the order already has (proof / sent photos + image line attachments) so
// one can be re-sent without retaking it; "Take New Photo" in the dialog still opens the camera.
// Always opens the dialog (even when the order has no photos yet) because the photos are fetched
// first, and a camera opened after an await loses the tap on iPhone.
async function handleSendPhotoClick(orderId, triggerEl) {
  pendingSendPhoto = { orderId, triggerEl };
  sendPhotoPickChoices = [];
  const o = findFlatOrder(orderId);
  document.getElementById('sendPhotoPickTitle').textContent = `Order ${orderId}${o?.customer_name ? ' - ' + o.customer_name : ''}`;
  document.getElementById('sendPhotoPickLede').textContent = 'Loading the photos of this order...';
  document.getElementById('sendPhotoPickList').innerHTML = '';
  document.getElementById('sendPhotoPickOkBtn').disabled = true;
  document.getElementById('sendPhotoPickOkBtn').textContent = 'Send Selected';
  document.getElementById('sendPhotoPickDialog').classList.remove('hidden');

  const auth = { p_admin_username: currentSession.username, p_admin_password: currentSession.password, p_order_id: orderId };
  const [photosRes, attachRes] = await Promise.all([
    supabaseClient.rpc('admin_list_online_order_status_photos', auth),
    supabaseClient.rpc('admin_list_online_order_line_attachments', auth)
  ]);
  if (!pendingSendPhoto || pendingSendPhoto.orderId !== orderId) return; // closed / reopened meanwhile

  // Same photo re-sent shows up as several rows with one URL - list it once (newest first).
  const seen = new Set();
  const choices = [];
  (photosRes.error ? [] : photosRes.data || []).forEach((p) => {
    if (!p.public_url || seen.has(p.public_url)) return;
    seen.add(p.public_url);
    const when = p.uploaded_at_utc ? new Date(p.uploaded_at_utc).toLocaleString() : '';
    const kind = p.sent_to_customer == null ? 'Proof photo' : (p.sent_to_customer ? 'Sent to customer' : 'Not sent');
    choices.push({ url: p.public_url, label: `${kind} - ${p.status || ''}`, meta: when });
  });
  (attachRes.error ? [] : attachRes.data || []).forEach((a) => {
    if (!a.public_url || !isImageFileName(a.file_name) || seen.has(a.public_url)) return;
    seen.add(a.public_url);
    choices.push({ url: a.public_url, label: 'Line attachment', meta: a.file_name || '' });
  });
  sendPhotoPickChoices = choices;

  document.getElementById('sendPhotoPickLede').textContent = choices.length
    ? 'Choose the photo(s) of this order to send to the customer, or take a new one.'
    : 'This order has no photos yet - take a new one.';
  document.getElementById('sendPhotoPickList').innerHTML = choices.map((c, i) => `
    <label class="oo-photo-pick-item">
      <input type="checkbox" value="${i}" />
      <img src="${escapeHtml(c.url)}" alt="${escapeHtml(c.label)}" loading="lazy" />
      <span class="oo-photo-pick-meta"><b>${escapeHtml(c.label)}</b><span class="muted">${escapeHtml(c.meta)}</span></span>
    </label>`).join('');
}

function closeSendPhotoPickDialog() {
  document.getElementById('sendPhotoPickDialog').classList.add('hidden');
}

function updateSendPhotoPickOk() {
  const n = document.querySelectorAll('#sendPhotoPickList input:checked').length;
  const btn = document.getElementById('sendPhotoPickOkBtn');
  btn.disabled = n === 0;
  btn.textContent = n > 1 ? `Send ${n} Photos` : 'Send Selected';
}

// Re-sends the picked existing photo(s) one by one through the same send path as a new photo (each
// send logs its own OnlineOrderStatusPhotos row), then asks about shipping once.
async function sendPickedOrderPhotos() {
  const pending = pendingSendPhoto;
  const picked = [...document.querySelectorAll('#sendPhotoPickList input:checked')].map((cb) => sendPhotoPickChoices[Number(cb.value)]);
  pendingSendPhoto = null;
  closeSendPhotoPickDialog();
  if (!pending || !picked.length) return;

  let anySent = false;
  for (const c of picked) {
    if (await sendOrderStatusPhoto(pending.orderId, c.url, null, pending.triggerEl)) anySent = true;
  }
  refreshOpenOrderCardPhotos(pending.orderId);
  if (anySent) await promptShipAfterPhoto(pending.orderId);
}

function refreshOpenOrderCardPhotos(orderId) {
  if (String(orderId) === String(openCardOrderId) && !document.getElementById('orderCardModal').classList.contains('hidden')) {
    loadOrderCardStatusPhotos(orderId);
  }
}

function wireSendPhotoPickDialog() {
  document.getElementById('sendPhotoPickList').addEventListener('change', updateSendPhotoPickOk);
  document.getElementById('sendPhotoPickOkBtn').addEventListener('click', sendPickedOrderPhotos);
  document.getElementById('sendPhotoPickCancelBtn').addEventListener('click', () => {
    pendingSendPhoto = null;
    closeSendPhotoPickDialog();
  });
}

// Same RPC call applyStatusChange makes for the photo half of To Ship, just fired on its own
// instead of chained after a status-change RPC - see admin_send_online_order_status_photo's own
// retry-loop/statement_timeout comments (supabase_online_order_portal_status_update.sql) for why
// this can take a few seconds.
async function sendOrderStatusPhoto(orderId, photoUrl, photoStoragePath, triggerEl) {
  triggerEl.disabled = true;
  showSendStatusBanner("Hang tight, sending the photo to the customer's conversation - this can take a few tries...");

  let sent = false;
  try {
    // GMA Page order: no Pancake conversation - send through the GMA Page instead.
    const gmaPsid = await getGmaPsid(orderId);
    if (gmaPsid) {
      const gma = await sendGmaOrderPhoto(orderId, gmaPsid, photoUrl, photoStoragePath);
      if (!gma.sent) alert('Could not send the photo: ' + (gma.error || 'unknown error'));
      else {
        sent = true;
        showSendStatusBanner('Photo sent!');
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      return sent;
    }

    const { data, error } = await supabaseClient.rpc('admin_send_online_order_status_photo', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId,
      p_photo_url: photoUrl,
      p_photo_storage_path: photoStoragePath
    });

    const result = data && data[0];
    const attempts = result?.attempts_used;
    const elapsedSeconds = result?.elapsed_ms != null ? (result.elapsed_ms / 1000).toFixed(1) : null;
    console.log('[online order photo send]', { orderId, sent: result?.photo_sent, attempts, elapsedMs: result?.elapsed_ms, error: result?.photo_error || error?.message });

    if (error || (result && result.photo_sent === false)) {
      const detail = error ? error.message : (result?.photo_error || 'unknown error');
      const timingNote = elapsedSeconds != null ? ` (gave up after ${attempts} attempt(s), ${elapsedSeconds}s)` : '';
      alert('Could not send the photo: ' + detail + timingNote);
    } else if (result && result.photo_sent) {
      sent = true;
      showSendStatusBanner(`Photo sent! (${attempts} attempt(s), ${elapsedSeconds}s)`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  } finally {
    hideSendStatusBanner();
    triggerEl.disabled = false;
  }
  return sent;
}

// Per direct follow-up request: once a photo actually goes out, ask staff whether they're about to
// ship this order and, if so, show them which physical serials are actually available before they
// head to the local POS to do it (To Ship itself stays disabled - see TO_SHIP_ENABLED - so this is
// purely informational, nothing is picked/claimed here).
//
// Applicability deliberately mirrors the desktop's REGULAR CHECKOUT serial rule
// (ShouldRequireAquariumSerialSelection in MainForm.cs - item code prefix/category flag only), NOT
// the Online-Order-specific EnsureOrderSerialTrackingAsync gate the (disabled) To Ship flow used,
// which only checked at a warehouse flagged Production. Per direct confirmation after checking both
// against the desktop source: checkout's rule has no such gate - any warehouse selling an AQ-/
// CUSTOM- item (or one in a production-flagged category) requires a serial, so this check now runs
// regardless of currentSessionIsProductionWarehouse. Conveniently, admin_get_online_order_serial_
// requirements (supabase_online_order_to_ship_serials.sql) already implements that same
// prefix/category rule with no warehouse gate of its own - so nothing there needed to change, only
// the client-side "only if production warehouse" shortcut this function used to add on top.
async function promptShipAfterPhoto(orderId) {
  if (!window.confirm('Are you going to ship this order?')) return;

  let requirements;
  try {
    requirements = await getOrderSerialRequirements(orderId);
  } catch (err) {
    alert('Could not check serial availability for this order: ' + (err?.message || 'unknown error'));
    return;
  }
  if (requirements.length === 0) return;

  // Actual serial numbers (not just a count) - same IN_STOCK/ItemCode/VariantCode/Location filters
  // as searchAvailableSerialsForShipLine above, just read-only display instead of a picker.
  const lines = [];
  for (const r of requirements) {
    let query = supabaseClient
      .from('ItemSerialTracking')
      .select('SerialNo')
      .eq('Status', 'IN_STOCK')
      .eq('ItemCode', r.item_code);
    query = r.variation_id ? query.eq('VariantCode', r.variation_id) : query.or('VariantCode.is.null,VariantCode.eq.');
    if (currentSession?.warehouseName) {
      query = query.eq('Location', currentSession.warehouseName);
    }
    query = query.order('SerialNo').limit(50);

    const { data, error } = await query;
    lines.push({
      description: r.description || r.item_code,
      quantityNeeded: r.quantity_needed,
      serialNumbers: error ? [] : (data || []).map((s) => s.SerialNo)
    });
  }

  openViewSerialsModal(lines);
}

function renderViewSerialsModal(lines) {
  const container = document.getElementById('viewSerialsModalLines');
  container.innerHTML = lines
    .map((l) => `
      <div style="margin-bottom:16px;">
        <div style="font-weight:600; margin-bottom:6px;">${escapeHtml(l.description)} <span class="muted">(need ${l.quantityNeeded})</span></div>
        ${l.serialNumbers.length === 0
          ? '<p class="error-text" style="margin:0;">No serials found, please To-Ship through your local POS.</p>'
          : `<ul style="margin:0; padding-left:20px;">${l.serialNumbers.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`}
      </div>
    `)
    .join('');
}

function openViewSerialsModal(lines) {
  renderViewSerialsModal(lines);
  document.getElementById('viewSerialsModal').classList.remove('hidden');
}

function wireViewSerialsModalButtons() {
  document.getElementById('viewSerialsModalCloseBtn').addEventListener('click', () => {
    document.getElementById('viewSerialsModal').classList.add('hidden');
  });
}

async function handleSendPhotoSelected(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  const pending = pendingSendPhoto;
  pendingSendPhoto = null;
  input.value = ''; // reset so picking the same file again still fires 'change' next time

  if (!pending) return;
  if (!file) { pendingSendPhoto = pending; return; } // camera cancelled - keep the picker open
  closeSendPhotoPickDialog();

  const photo = await uploadOrderStatusPhoto(pending.orderId, file);
  if (!photo) return; // uploadOrderStatusPhoto already alerted with the reason

  const sent = await sendOrderStatusPhoto(pending.orderId, photo.url, photo.storagePath, pending.triggerEl);
  refreshOpenOrderCardPhotos(pending.orderId);
  if (sent) await promptShipAfterPhoto(pending.orderId);
}

// Camera/file picker cancelled from the Send Photo picker - the picker stays open, so keep the
// pending order; it's cleared when the picker itself is closed.
function handleSendPhotoCancelled() {
  if (document.getElementById('sendPhotoPickDialog').classList.contains('hidden')) pendingSendPhoto = null;
}

// ---------------------------------------------------------------- BC list selection + action bar

// The flat list's rows as last rendered, and which one is selected - the action bar's Open / Send
// Photo / To-Ship Message / To Ship all act on selectedOrderId (BC: actions work on the current
// line). Kept across reloads by id so a refresh doesn't drop the selection.
let lastFlatRows = [];
let selectedOrderId = null;

function findFlatOrder(orderId) {
  return lastFlatRows.find((o) => String(o.order_id) === String(orderId)) || null;
}

// 'Assigned' is a Printed order whose makers are set - To Ship is allowed from either.
function isPrintedOrder(o) {
  const status = (o?.status || '').trim().toLowerCase();
  return status === 'printed' || status === 'assigned';
}

// To Ship button state: Printed / Assigned for everyone; a Store Manager also from Confirmed
// (admin_store_manager_to_ship_online_order, supabase_online_order_store_manager_to_ship.sql).
function isStoreManagerShipper() {
  return !!currentSession?.isStoreManager && !currentSession?.isSuperUser;
}
// Per "if its a custom and need assignment we wont move to the next phase until assign and production
// done" (hard stop, no override): an order with Tank / Stand Maker work can't go To Ship until every
// part is Production Done. Returns why it's blocked, or null. The server checks the same
// (supabase_online_order_to_ship_production_gate.sql).
function toShipProductionBlock(o) {
  const needed = neededProductionRoles(o);
  if (!needed.length || isProductionDone(o)) return null;
  const done = needed.filter((role) => o.production_done?.[role]).length;
  const assigned = needed.every((role) => o[`assigned_${MAKER_ROLES[role].field}`]);
  return assigned
    ? `Still in production (${done}/${needed.length} parts done) - it can go To Ship once every maker marks Production Done.`
    : `Assign the ${needed.map((role) => MAKER_ROLES[role].label).join(' / ')} first - it can go To Ship once production is done.`;
}

function setToShipButtonState(btn, o) {
  btn.disabled = !canToShipOrder(o);
  btn.title = toShipProductionBlock(o) || '';
}

function canToShipOrder(o) {
  if (toShipProductionBlock(o)) return false;
  if (isPrintedOrder(o)) return true;
  if (isPortalOnlyOrder(o) && ['confirmed', 'submitted'].includes((o?.status || '').trim().toLowerCase())) return true;
  // Per "allow super user to mark a confirmed order to-ship" - a Super User too, any branch (same RPC
  // as the Store Manager's, which already accepts Super Users - see handleToShipClick).
  return (isStoreManagerShipper() || !!currentSession?.isSuperUser)
    && ['confirmed', 'submitted'].includes((o?.status || '').trim().toLowerCase());
}

function updateOrderActionState() {
  const o = findFlatOrder(selectedOrderId);
  ['openOrderBtn', 'listSendPhotoBtn', 'listSendMessageBtn'].forEach((id) => { document.getElementById(id).disabled = !o; });
  setToShipButtonState(document.getElementById('listToShipBtn'), o);
  document.getElementById('listAssignBtn').disabled = !o;
  updateProductionDoneButton('listProductionDoneBtn', o);
  updateSendBackButton('listSendBackBtn', o);
  updateNextStepButton('listNextStepBtn', o);
  ensureStockStatus(o);
  showListSerials('online', o?.order_id);
}

// ---------------------------------------------------------------- Assign popup

// Assigning is the Production Manager's call (or a Super User's) - see supabase_production_manager_role.sql.
// Online Order Staff never assign makers - per "dont allow them to assign to makers" - even if the
// account is also a Production Manager (admin_assign_online_order_maker refuses them too,
// supabase_online_order_staff_no_assign.sql). A Super User still can.
function canAssignOrders() {
  if (currentSession?.isOnlineOrderStaff && !currentSession?.isSuperUser) return false;
  return !!(currentSession?.isSuperUser || currentSession?.isProductionManager);
}

let assignDialogOrderId = null;

// Options for one role's dropdown: only staff holding that Staff Role, plus the current assignee
// even if they've since lost the role (shown, not re-pickable) so nothing is silently blanked.
function assignOptionsHtml(order, role) {
  const cfg = MAKER_ROLES[role];
  const current = order[`assigned_${cfg.field}`] || '';
  const { members: pool, html: poolHtml } = makerPoolOptionsHtml(role, current);
  let html = `<option value="">(Not assigned)</option>` + poolHtml;
  if (current && !pool.some((m) => m.username === current)) {
    html += `<option value="${escapeHtml(current)}" selected disabled>${escapeHtml(order[`assigned_${cfg.field}_name`] || current)} (no role)</option>`;
  }
  return html;
}

async function openAssignDialog(orderId) {
  if (!findFlatOrder(orderId) || !canAssignOrders()) return;

  // Re-read the roster every time - roles ticked in User Setup after this page was opened must
  // show up without a page reload. Reload the list too: its aquarium/stand flags come from the
  // portal's synced OnlineOrderLines, and the copy in memory is from when the list was last loaded -
  // per "the new item i add is custom-stand but when I hit assign I cannot assign it to my stand
  // maker", an item synced in after that wasn't counted.
  showSendStatusBanner('Loading the latest order lines...');
  try {
    await Promise.all([refreshCurrentOrders(), loadProductionMembers()]);
  } finally {
    hideSendStatusBanner();
  }

  const o = findFlatOrder(orderId);
  if (!o) return;
  assignDialogOrderId = String(o.order_id);

  document.getElementById('assignDialogTitle').textContent = `${o.order_id}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  // has_aquarium_line = any custom line that isn't a stand/top cover (Tank Maker); has_stand_line =
  // custom stand or top cover (Stand Maker) - _online_order_line_part, supabase_online_order_maker_line_rules.sql.
  // A 10mm / 12mm glass order needs a Tank Maker even with no custom line
  // (supabase_online_order_thick_glass_tank_maker.sql).
  const thickGlass = /^(10|12)mm$/i.test(String(o.glass_thickness || '').replace(/\s+/g, ''));
  const needs = [o.has_aquarium_line ? (thickGlass && !o.has_custom_line ? `${o.glass_thickness} glass tank work` : 'custom tank work') : null, o.has_stand_line ? 'a stand / top cover' : null].filter(Boolean);

  // No custom work, but a stock / SET order with parts short - per "i tried assigning a order that has
  // missing parts" (a SET with no stand serial got "nothing to assign"). Send Assign to the step the
  // order is actually on: Assemble a SET first (that's where its parts are chosen), else build the
  // missing units - the same as the next-step button (nextStepForStock).
  if (!needs.length) {
    // A fresh check of our own: the list refresh above starts one without waiting, and ensureStockStatus
    // returns straight away while that's still 'loading' - which left no step and the old message.
    stockStatusCache.delete(String(o.order_id));
    showSendStatusBanner('Checking stock...');
    try {
      await ensureStockStatus(o);
    } finally {
      hideSendStatusBanner();
    }
    const step = nextStepForStock(o);
    if (step?.action === 'set-assemble') {
      const ok = await confirmAction({
        caption: 'ASSIGN ORDER',
        title: orderLabel(o),
        message: `This SET isn't assembled yet - its parts are picked in Assemble first.\n\nAfter Assemble, Assign builds whatever part has no stock (a Production Order for the maker).\n\n${stockLinesSummary(stockStatusFor(o))}`.trim(),
        confirmLabel: 'Assemble Now'
      });
      if (ok) await handleNextStepClick(String(o.order_id), { dataset: { action: 'set-assemble' }, disabled: false });
      return;
    }
    if (step?.action === 'build') {
      await openStockBuildDialog(o);
      return;
    }
  }
  // Only custom orders go Confirmed > Assigned > To Ship here; normal orders still go through the
  // local POS (see _online_order_assignment_complete in supabase_online_order_assigned_status.sql).
  // Per "no need to asign a dispatcher since the dispatcher will be logged after shipping the order" -
  // only the makers are assigned; whoever marks the order Shipped is recorded as its Dispatcher
  // (admin_mark_online_order_shipped, supabase_online_order_dispatcher_on_ship.sql).
  document.getElementById('assignDialogLede').textContent = needs.length
    ? `This order has ${needs.join(' and ')} to build. It moves to Assigned once every maker is set.`
    : 'This order has no custom items to build - nothing to assign. Print and ship it from the local POS.';

  document.getElementById('assignTankRow').classList.toggle('hidden', !o.has_aquarium_line);
  document.getElementById('assignStandRow').classList.toggle('hidden', !o.has_stand_line);
  document.getElementById('assignTankSelect').innerHTML = assignOptionsHtml(o, 'tank');
  document.getElementById('assignStandSelect').innerHTML = assignOptionsHtml(o, 'stand');

  const missing = ['TankMaker', 'StandMaker']
    .filter((r) => !productionMembers.some((m) => (m.staff_roles || []).includes(r)))
    .map((r) => MAKER_ROLES[Object.keys(MAKER_ROLES).find((k) => MAKER_ROLES[k].staffRole === r)].label);
  document.getElementById('assignDialogHint').textContent = productionMembersError
    ? `Could not load the staff list: ${productionMembersError} - make sure sql/supabase_online_order_maker_by_role.sql and sql/supabase_online_order_dispatcher.sql have been run.`
    : missing.length
      ? `No active staff has the ${missing.join(' / ')} role yet - tick it in User Setup > (employee) > Roles.`
      : '';

  document.getElementById('assignDialogError').classList.add('hidden');
  document.getElementById('assignDialog').classList.remove('hidden');
}

function closeAssignDialog() {
  assignDialogOrderId = null;
  document.getElementById('assignDialog').classList.add('hidden');
}

async function saveAssignDialog() {
  const o = findFlatOrder(assignDialogOrderId);
  if (!o) return closeAssignDialog();
  const errorEl = document.getElementById('assignDialogError');
  errorEl.classList.add('hidden');

  const picks = [
    ['tank', 'assignTankSelect', o.has_aquarium_line],
    ['stand', 'assignStandSelect', o.has_stand_line]
  ].filter(([role, id, needed]) => {
    if (!needed) return false;
    const value = document.getElementById(id).value || null;
    return value !== (o[`assigned_${MAKER_ROLES[role].field}`] || null);
  });

  // Nothing changed - but if every needed maker is already set and the order still isn't Assigned
  // (the last status update to Pancake failed, e.g. "SSL_ERROR_SYSCALL"), OK retries just the status.
  const statusKey = (o.status || '').trim().toLowerCase();
  const needsStatusRetry = !picks.length
    && (o.has_aquarium_line || o.has_stand_line)
    && (!o.has_aquarium_line || !!o.assigned_tank_maker)
    && (!o.has_stand_line || !!o.assigned_stand_maker)
    && ['confirmed', 'submitted', 'printed'].includes(statusKey);
  if (!picks.length && !needsStatusRetry) return closeAssignDialog();

  const btn = document.getElementById('saveAssignDialogBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const failures = [];
  for (const [role, id] of picks) {
    const { data, error } = await supabaseClient.rpc('admin_assign_online_order_maker', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: o.order_id,
      p_role: role,
      p_username: document.getElementById(id).value || null
    });
    const result = Array.isArray(data) ? data[0] : data;
    if (error || !result || !result.success) failures.push(`${MAKER_ROLES[role].label}: ${error?.message || result?.message || 'failed'}`);
  }
  // Moves the order to 'Assigned' (and Pancake's matching status) once every needed role is
  // filled, or back to 'Printed' if one was cleared - see admin_sync_online_order_assigned_status.
  if (!failures.length) {
    btn.textContent = 'Updating status...';
    const result = await syncAssignedStatus(o, btn);
    if (result.error) {
      failures.push(`Saved, but the status wasn't updated: ${result.error.message}`);
    } else if (result.sync?.message_sent || result.sync?.message_error) {
      // First time Assigned: say how the "in production" customer message went.
      const note = assignedStatusNote(o, result);
      if (note) alert(note);
    }
  }
  btn.disabled = false;
  btn.textContent = 'OK';

  // Reload either way so the list, the open card and the derived "Assigned" status show what's
  // actually saved.
  await refreshCurrentOrders();
  if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();

  if (failures.length) {
    errorEl.textContent = failures.join(' · ');
    errorEl.classList.remove('hidden');
    return;
  }
  closeAssignDialog();
}

// Sends to a GMA Page customer through chatbot-staff-reply (same as the Send Message modal's GMA
// route) - normal send inside Facebook's 24h window, HUMAN_AGENT-tagged after it. Never throws.
async function sendGmaMessage(psid, message, images) {
  try {
    const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/chatbot-staff-reply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`,
        'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY
      },
      body: JSON.stringify({
        admin_username: currentSession.username,
        admin_password: currentSession.password,
        psid,
        message: message || '',
        images: images || []
      })
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok) return { sent: true, error: null };
    return { sent: false, error: result.error || `Send failed (${response.status}).` };
  } catch (err) {
    return { sent: false, error: err?.message || 'Could not reach the GMA Page.' };
  }
}

// The GMA psid for a GMA Page order, or null for a Pancake order (supabase_online_order_send_message.sql).
async function getGmaPsid(orderId) {
  const { data, error } = await supabaseClient.rpc('admin_get_online_order_messaging_route', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  const route = !error && Array.isArray(data) ? data[0] : null;
  return route?.is_gma_order ? route.gma_psid : null;
}

// Sends a status photo to a GMA Page customer and logs it in the same photo history as Pancake orders
// (supabase_online_order_status_message_gma.sql). The photo's own Storage cleanup cron still owns the
// file, so no path is passed to chatbot-staff-reply.
async function sendGmaOrderPhoto(orderId, psid, photoUrl, photoStoragePath) {
  const { sent, error } = await sendGmaMessage(psid, '', [{ url: photoUrl, path: null, type: 'image' }]);
  const { error: logError } = await supabaseClient.rpc('admin_record_online_order_status_photo', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_photo_url: photoUrl,
    p_photo_storage_path: photoStoragePath,
    p_sent: sent,
    p_error: error
  });
  if (logError) console.error('Could not log the GMA status photo:', logError.message);
  return { sent, error };
}

// Sends the first-Assigned "in production" message to a GMA Page customer, then logs the outcome so it
// isn't sent twice.
async function sendGmaAssignedMessage(orderId, psid, message) {
  const { sent, error } = await sendGmaMessage(psid, message);
  const { error: logError } = await supabaseClient.rpc('admin_record_online_order_assigned_message', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId,
    p_sent: sent,
    p_error: error
  });
  if (logError) console.error('Could not log the GMA assigned message:', logError.message);
  return { sent, error };
}

function wireAssignDialog() {
  const allowed = canAssignOrders();
  document.getElementById('listAssignBtn').classList.toggle('hidden', !allowed);
  document.getElementById('cardAssignBtn').classList.toggle('hidden', !allowed);
  if (!allowed) return;

  document.getElementById('listAssignBtn').addEventListener('click', () => selectedOrderId && openAssignDialog(selectedOrderId));
  document.getElementById('cardAssignBtn').addEventListener('click', () => openCardOrderId && openAssignDialog(openCardOrderId));
  document.getElementById('saveAssignDialogBtn').addEventListener('click', saveAssignDialog);
  document.getElementById('cancelAssignDialogBtn').addEventListener('click', closeAssignDialog);
  document.getElementById('closeAssignDialogBtn').addEventListener('click', closeAssignDialog);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('assignDialog').classList.contains('hidden')) {
      e.stopImmediatePropagation();
      closeAssignDialog();
    }
  }, true);
}

function selectOrderRow(orderId) {
  selectedOrderId = orderId;
  document.querySelectorAll('#orderTableBody tr[data-order-id]').forEach((tr) => {
    tr.classList.toggle('selected', tr.dataset.orderId === String(orderId));
  });
  updateOrderActionState();
}

function wireOrderListActions() {
  // Phone cards: the whole card opens the order; badge links (Glass / GMA drill-downs) keep their own.
  const phoneCards = document.getElementById('orderPhoneCards');
  const openPhoneCard = (card) => { selectOrderRow(card.dataset.openOrder); openOrderCard(card.dataset.openOrder); };
  phoneCards.addEventListener('click', (event) => {
    if (event.target.closest('a')) return;
    const card = event.target.closest('.oo-pc[data-open-order]');
    if (card) openPhoneCard(card);
  });
  phoneCards.addEventListener('keydown', (event) => {
    const card = event.target.closest('.oo-pc[data-open-order]');
    if (!card || event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    openPhoneCard(card);
  });

  const tbody = document.getElementById('orderTableBody');
  tbody.addEventListener('click', (event) => {
    const openLink = event.target.closest('[data-open-order]');
    if (openLink) {
      event.preventDefault();
      selectOrderRow(openLink.dataset.openOrder);
      openOrderCard(openLink.dataset.openOrder);
      return;
    }
    const check = event.target.closest('[data-check-order]');
    if (check) {
      if (check.checked) checkedOrderIds.add(check.dataset.checkOrder);
      else checkedOrderIds.delete(check.dataset.checkOrder);
      updateCheckedOrdersState();
      return;
    }
    if (event.target.closest('a')) return; // Glass / GMA badge drill-down links keep their own navigation
    const tr = event.target.closest('tr[data-order-id]');
    if (tr) selectOrderRow(tr.dataset.orderId);
  });
  tbody.addEventListener('dblclick', (event) => {
    const tr = event.target.closest('tr[data-order-id]');
    if (tr && !event.target.closest('a')) openOrderCard(tr.dataset.orderId);
  });

  document.getElementById('openOrderBtn').addEventListener('click', () => selectedOrderId && openOrderCard(selectedOrderId));
  document.getElementById('listSendPhotoBtn').addEventListener('click', (e) => selectedOrderId && handleSendPhotoClick(selectedOrderId, e.currentTarget));
  document.getElementById('listSendMessageBtn').addEventListener('click', () => selectedOrderId && openSendMessageModal(selectedOrderId));
  document.getElementById('listToShipBtn').addEventListener('click', (e) => selectedOrderId && handleToShipClick(selectedOrderId, e.currentTarget));
  document.getElementById('listProductionDoneBtn').addEventListener('click', (e) => selectedOrderId && handleProductionDoneClick(selectedOrderId, e.currentTarget));
}

// ---------------------------------------------------------------- Online Order document (card + lines)

const ORDER_CARD_MAXIMIZED_KEY = 'onlineOrderCardMaximized';
let openCardOrderId = null;
let orderCardLoadGeneration = 0;

function readStoredFlag(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch (err) {
    return fallback;
  }
}

function writeStoredFlag(key, value) {
  try { localStorage.setItem(key, value ? '1' : '0'); } catch (err) { /* not persisted */ }
}

function applyOrderCardMaximized(maximized) {
  const modal = document.getElementById('orderCardModal');
  modal.classList.toggle('modal-maximized', maximized);
  modal.querySelector('.modal-panel').classList.toggle('modal-maximized', maximized);
  const btn = document.getElementById('orderCardMaximizeBtn');
  btn.textContent = maximized ? 'Restore' : 'Maximize';
  btn.title = maximized ? 'Restore this document to a window' : 'Maximize this document to fill the window';
}

function setCardText(id, value) {
  const el = document.getElementById(id);
  el.textContent = value === null || value === undefined || value === '' ? '-' : value;
}

// Delivered By / Delivered Date on the order and advance cards - set by Mark Done on the Delivery
// route view (staff_get_order_delivery, supabase_delivery_stop_done_post.sql). Only looked up for
// Delivered orders; `key` guards against a slow reply landing on a card that has moved on.
async function fillDeliveredFields(byId, atId, { orderId = null, advanceNo = null, delivered }) {
  const key = orderId || advanceNo;
  const atEl = document.getElementById(atId);
  setCardText(byId, '');
  setCardText(atId, '');
  atEl.dataset.key = key || '';
  if (!delivered || !key) return;

  const { data, error } = await supabaseClient.rpc('staff_get_order_delivery', {
    p_username: currentSession.username,
    p_password: currentSession.password,
    p_order_id: orderId,
    p_advance_no: advanceNo
  });
  const row = !error && data && data[0];
  if (!row || atEl.dataset.key !== key) return;
  setCardText(byId, row.delivered_by);
  atEl.textContent = row.delivered_at_utc ? new Date(row.delivered_at_utc).toLocaleString() : '-';
  [[row.facebook_post_url, 'Facebook post'], [row.photo_url, 'Photo']].forEach(([url, label]) => {
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = label;
    atEl.append(' · ', link);
  });
}

// Who last updated the order - the newest entry of Pancake's edit history
// (supabase_online_order_last_editor.sql). Cached per order + update time, so a newer update re-reads it.
const lastEditorCache = new Map(); // `${order_id}|${last_updated_at}` -> name, '' (none) or 'loading'

function lastUpdatedText(o) {
  const when = o.last_updated_at ? new Date(o.last_updated_at).toLocaleString() : '';
  const name = lastEditorCache.get(`${o.order_id}|${o.last_updated_at || ''}`);
  return name && name !== 'loading' ? [when, `by ${name}`].filter(Boolean).join(' · ') : when;
}

async function ensureLastEditor(o) {
  const key = `${o.order_id}|${o.last_updated_at || ''}`;
  if (lastEditorCache.has(key)) return;
  lastEditorCache.set(key, 'loading');
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_last_editor', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(o.order_id)
  });
  if (error) {
    // Quietly just the time until supabase_online_order_last_editor.sql is run.
    console.warn('staff_get_online_order_last_editor:', error.message);
    lastEditorCache.delete(key);
    return;
  }
  lastEditorCache.set(key, data?.name || '');
  if (String(openCardOrderId) === String(o.order_id)) setCardText('ocLastUpdated', lastUpdatedText(o));
}

// Conversation FactBox - per "can you just show the conversation at the right side of the online order
// card instead?": the customer's GMA Conversations thread, read-only, at the top of the card's right
// column (widened while it shows). Same rules as conversationLinkFor: conversation-created orders only,
// never a Dispatcher. admin_get_chatbot_conversation_messages only reads - it doesn't mark the thread
// read, so viewing it here doesn't hide anything from the Conversations team. "Open ›" goes to the
// full thread. The psid is looked up once per order.
const cardConversationPsids = new Map(); // order_id -> Promise<psid | null>
const CONV_PLACEHOLDER_TEXT = new Set(['[Photo]', '[Video]', '[Voice message]', '[File]']);

async function loadOrderCardConversation(o) {
  const part = document.getElementById('orderCardConversationPart');
  const thread = document.getElementById('orderCardConversationThread');
  const split = part.closest('.oc-split');
  const id = String(o.order_id);
  part.classList.add('hidden');
  split.classList.remove('has-conv');
  if (!o.is_gma_order || !canOpenConversations() || isMakerFocus()) return;
  if (!cardConversationPsids.has(id)) cardConversationPsids.set(id, getGmaPsid(id).catch(() => null));
  const psid = await cardConversationPsids.get(id);
  if (!psid || openCardOrderId !== id) return;

  const params = new URLSearchParams({ psid });
  if (o.customer_name) params.set('name', o.customer_name);
  document.getElementById('orderCardConversationOpen').href = `gma-conversations.html?${params}`;
  thread.innerHTML = '<p class="oc-fact-empty muted">Loading messages...</p>';
  part.classList.remove('hidden');
  split.classList.add('has-conv');

  const { data, error } = await supabaseClient.rpc('admin_get_chatbot_conversation_messages', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_psid: psid,
    p_limit: 100
  });
  if (openCardOrderId !== id) return;
  if (error) {
    thread.innerHTML = `<p class="oc-fact-empty error-text">${escapeHtml(error.message)}</p>`;
    return;
  }
  const rows = data || [];
  thread.innerHTML = rows.length ? rows.map(cardConversationMessageHtml).join('') : '<p class="oc-fact-empty muted">No messages yet.</p>';
  const toBottom = () => { thread.scrollTop = thread.scrollHeight; };
  toBottom();
  thread.querySelectorAll('img').forEach((img) => img.addEventListener('load', toBottom, { once: true }));
}

function cardConversationMessageHtml(m) {
  const mine = m.role !== 'user';
  const who = !mine ? '' : m.role === 'assistant' ? 'Bot' : (m.sent_by_username || 'Staff');
  const time = m.created_at_utc
    ? new Date(m.created_at_utc).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';
  const url = m.attachment_url ? escapeHtml(m.attachment_url) : '';
  const media = !url ? ''
    : m.attachment_type === 'image' ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Photo" loading="lazy" /></a>`
    : `<a href="${url}" target="_blank" rel="noopener">${m.attachment_type === 'video' ? '▶ Video' : m.attachment_type === 'audio' ? '🔊 Voice message' : '📎 File'}</a>`;
  const text = m.content && !(url && CONV_PLACEHOLDER_TEXT.has(m.content)) ? `<div class="oc-conv-text">${escapeHtml(m.content)}</div>` : '';
  const pay = m.detected_payment_amount == null ? ''
    : `<div class="oc-conv-pay">💳 Payment ${pesoText(m.detected_payment_amount)}${m.detected_payment_method ? ' · ' + escapeHtml(m.detected_payment_method) : ''} · ${m.detected_payment_applied_at_utc ? 'confirmed' : 'unconfirmed'}</div>`;
  return `<div class="oc-conv-msg ${mine ? 'is-out' : 'is-in'}"><div class="oc-conv-bubble">${media}${text}${pay}</div>`
    + `<div class="oc-conv-meta">${escapeHtml([who, time].filter(Boolean).join(' · '))}</div></div>`;
}

function fillOrderCardHeader(o) {
  const displayStatus = listDisplayStatus(o);
  document.getElementById('orderCardTitle').textContent = `${o.order_id}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  const badge = document.getElementById('orderCardStatusBadge');
  badge.textContent = displayStatus || '';
  badge.className = 'badge ' + (['Assigned', 'Shipped', 'Delivered', 'Completed'].includes(displayStatus) ? 'badge-success' : displayStatus === 'Cancelled' ? 'badge-danger' : 'badge-neutral');
  document.getElementById('orderCardBadges').innerHTML = orderBadgesHtml(o);

  setCardText('ocOrderId', o.order_id);
  setCardText('ocCustomer', [o.customer_name, o.walkin_customer_phone].filter(Boolean).join(' · '));
  setCardText('ocOrderDate', [o.order_date, formatTime12(o.order_time)].filter(Boolean).join(' '));
  // Walk-in picked up: when and by whom (portal only).
  setCardText('ocStatus', o.walkin_stage === 'Completed' && o.picked_up_at
    ? `${displayStatus} · picked up ${new Date(o.picked_up_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${o.picked_up_by_name ? ' by ' + o.picked_up_by_name : ''}`
    : displayStatus);

  // Walk-in customer name / contact no. - editable by staff (not maker-only accounts), any walk-in.
  const walkinRow = document.getElementById('ocWalkinCustomerRow');
  walkinRow.classList.toggle('hidden', !o.received_at_shop || myAssignmentsLocked);
  if (o.received_at_shop && !myAssignmentsLocked && walkinRow.dataset.orderId !== String(o.order_id)) {
    walkinRow.dataset.orderId = String(o.order_id);
    document.getElementById('ocWalkinName').value = o.walkin_customer_name || '';
    document.getElementById('ocWalkinPhone').value = o.walkin_customer_phone || '';
  }
  setCardText('ocWarehouse', o.warehouse_name || o.location_id);
  // Open orders the account may move: the warehouse is a branch picker instead (saveCardBranch).
  const branchEditable = canEditCardBranch(o);
  const branchEdit = document.getElementById('ocBranchEdit');
  document.getElementById('ocWarehouse').classList.toggle('hidden', branchEditable);
  branchEdit.classList.toggle('hidden', !branchEditable);
  if (branchEditable && branchEdit.dataset.orderId !== String(o.order_id)) {
    branchEdit.dataset.orderId = String(o.order_id);
    document.getElementById('ocBranchSaveBtn').textContent = canMoveOrderBranch() ? 'Move' : 'Save';
    fillBranchSelect(o);
  }
  // Pickup Branch: walk-ins have none; until the SQL file is run the field isn't in the list (undefined).
  const pickupField = document.getElementById('ocPickupField');
  pickupField.classList.toggle('hidden', !!o.received_at_shop || o.pickup_location_id === undefined);
  // Highlighted (amber, bold) when the customer collects at another branch than the warehouse.
  pickupField.classList.toggle('oc-pickup-other', !!otherPickupBranch(o));
  const pickupArrived = document.getElementById('ocPickupArrived');
  pickupArrived.classList.toggle('hidden', !otherPickupBranch(o));
  pickupArrived.innerHTML = otherPickupBranch(o)
    ? branchArrivedHtml('online', o.order_id, otherPickupBranch(o), o.pickup_arrived_at, o.pickup_arrived_by_name) : '';
  setCardText('ocPickup', o.pickup_warehouse_name || o.warehouse_name || o.location_id);
  const pickupEditable = canEditCardPickup(o);
  const pickupEdit = document.getElementById('ocPickupEdit');
  document.getElementById('ocPickup').classList.toggle('hidden', pickupEditable);
  pickupEdit.classList.toggle('hidden', !pickupEditable);
  if (pickupEditable && pickupEdit.dataset.orderId !== `${o.order_id}|${o.pickup_location_id}`) {
    pickupEdit.dataset.orderId = `${o.order_id}|${o.pickup_location_id}`;
    fillPickupSelect(o);
  }
  document.getElementById('cardCancelOrderBtn').classList.toggle('hidden', !canCancelOrder(o));
  document.getElementById('cardReturnBtn').classList.toggle('hidden', !canOpenOrderReturn(o));
  setCardText('ocConfirmedBy', o.confirmed_by);
  setCardText('ocConfirmedAt', o.confirmed_at_utc ? new Date(o.confirmed_at_utc).toLocaleString() : '');
  setCardText('ocCreatedBy', o.created_by);
  setCardText('ocLastUpdated', lastUpdatedText(o));
  ensureLastEditor(o);
  fillDeliveredFields('ocDeliveredBy', 'ocDeliveredAt', {
    orderId: String(o.order_id),
    delivered: (o.status || '').trim().toLowerCase() === 'delivered'
  });
  setCardText('ocForDelivery', o.for_delivery ? 'Yes' : 'No');
  // Scheduled on the delivery calendar: the date / route tag after Yes.
  if (o.delivery_date) document.getElementById('ocForDelivery').insertAdjacentHTML('beforeend', deliveryTagHtml(o));
  setCardText('ocEstDelivery', o.estimated_delivery_date);
  setCardText('ocDeliveryFee', o.delivery_fee ? Number(o.delivery_fee).toFixed(2) : '');
  setCardText('ocPrintNote', o.note_print);
  document.getElementById('ocDeliveryFeeRow').classList.toggle('hidden', hidePrices());
  // Open delivery orders (Pancake ones too): the fee is an input instead (admin_set_portal_order_delivery_fee).
  const feeEditable = canEditCardDeliveryFee(o);
  const feeEdit = document.getElementById('ocDeliveryFeeEdit');
  document.getElementById('ocDeliveryFee').classList.toggle('hidden', feeEditable);
  feeEdit.classList.toggle('hidden', !feeEditable);
  if (feeEditable && feeEdit.dataset.orderId !== String(o.order_id)) {
    feeEdit.dataset.orderId = String(o.order_id);
    document.getElementById('ocDeliveryFeeInput').value = o.delivery_fee ? Number(o.delivery_fee).toFixed(2) : '';
  }
  fillShippingFields(o);

  // Payment FastTab - same Pancake-synced amounts as the Excel export's Money To Collect /
  // Amount Paid / Discount / Balance columns.
  document.getElementById('orderCardPaymentTab').classList.toggle('hidden', hidePrices());
  setCardText('ocMoneyToCollect', money(o.money_to_collect));
  setCardText('ocDiscount', money(o.discount));
  setCardText('ocAmountPaid', money(o.amount_paid));
  setCardText('ocBalance', money(o.balance));
  const balance = Number(o.balance) || 0;
  document.getElementById('ocBalance').classList.toggle('oc-balance-due', balance > 0);
  document.getElementById('orderCardPaymentSummary').textContent =
    balance > 0 ? `Balance ${money(balance)}` : (o.balance === null || o.balance === undefined ? '' : 'Paid in full');

  document.getElementById('orderCardGeneralSummary').textContent =
    [o.customer_name, displayStatus, o.warehouse_name || o.location_id].filter(Boolean).join(' · ');
  document.getElementById('orderCardDeliverySummary').textContent =
    o.delivery_date ? `Scheduled ${o.delivery_date}${o.delivery_route ? ' · ' + o.delivery_route : ''}`
      : o.for_delivery ? `For delivery${o.estimated_delivery_date ? ' · ' + o.estimated_delivery_date : ''}` : 'Pickup';

  setToShipButtonState(document.getElementById('cardToShipBtn'), o);
  updateProductionDoneButton('cardProductionDoneBtn', o);
  fillMakerFocusSummary(o);
  updateSendBackButton('cardSendBackBtn', o);
  updateNextStepButton('cardNextStepBtn', o);
  ensureStockStatus(o);
  renderOrderCardAssignments();
}

function renderOrderCardAssignments() {
  const o = findFlatOrder(openCardOrderId);
  if (!o) return;
  // A Production Order maker also shows the row, read-only, when the order itself doesn't need one
  // (e.g. a stock order whose missing units are being built).
  const prodTank = prodMakersHtml(o, 'tank', o.has_aquarium_line ? o.assigned_tank_maker : null);
  const prodStand = prodMakersHtml(o, 'stand', o.has_stand_line ? o.assigned_stand_maker : null);
  document.getElementById('ocTankMakerRow').classList.toggle('hidden', !o.has_aquarium_line && !prodTank);
  document.getElementById('ocStandMakerRow').classList.toggle('hidden', !o.has_stand_line && !prodStand);
  document.getElementById('ocTankMaker').innerHTML = [o.has_aquarium_line ? makerSelectHtml(o, 'tank', o.assigned_tank_maker) + productionDoneTickHtml(o, 'tank') : '', prodTank].filter(Boolean).join('<br>');
  document.getElementById('ocStandMaker').innerHTML = [o.has_stand_line ? makerSelectHtml(o, 'stand', o.assigned_stand_maker) + productionDoneTickHtml(o, 'stand') : '', prodStand].filter(Boolean).join('<br>');
  // Not assigned any more - recorded when the order is marked Shipped.
  document.getElementById('ocDispatcher').innerHTML = o.assigned_dispatcher
    ? escapeHtml(o.assigned_dispatcher_name || o.assigned_dispatcher)
    : '<span class="muted">Recorded when shipped</span>';

  const parts = [];
  const prodNames = (part) => [...new Set((o.production_orders || []).map((p) => p[`${part}_maker_name`] || p[`${part}_maker`]).filter(Boolean))];
  const tankNames = [o.assigned_tank_maker_name || o.assigned_tank_maker, ...prodNames('tank')].filter((n, i, a) => n && a.indexOf(n) === i);
  const standNames = [o.assigned_stand_maker_name || o.assigned_stand_maker, ...prodNames('stand')].filter((n, i, a) => n && a.indexOf(n) === i);
  if (o.has_aquarium_line || tankNames.length) parts.push(`Tank: ${tankNames.join(', ') || '-'}`);
  if (o.has_stand_line || standNames.length) parts.push(`Stand: ${standNames.join(', ') || '-'}`);
  parts.push(`Dispatcher: ${o.assigned_dispatcher_name || o.assigned_dispatcher || '-'}`);
  if (reworkNoteText(o)) parts.push(`Rework - ${reworkNoteText(o)}`);
  document.getElementById('orderCardAssignSummary').textContent = parts.join(' · ');
}

// After a list reload (e.g. an assignment saved on the card, or a status change from its action
// bar), re-read the open card's header from the fresh row and its sent photos - the lines don't change, so no re-fetch.
function refreshOpenOrderCardHeader() {
  if (!openCardOrderId || document.getElementById('orderCardModal').classList.contains('hidden')) return;
  const o = findFlatOrder(openCardOrderId);
  if (o) {
    fillOrderCardHeader(o);
    // e.g. just Marked Shipped: Stock reads "Serials fully satisfied" (re-drawn from its last data, no fetch)
    ItemStockFactbox.setFulfilled(document.getElementById('orderCardStockPart'), openCardOrderId, orderFulfilledStatus(o));
  }
  loadOrderCardStatusPhotos(openCardOrderId); // e.g. a photo just sent with Send Photo from the card
  loadOrderCardSerials(openCardOrderId); // e.g. serials just tagged at To Ship
}

function money(value) {
  return value === null || value === undefined || value === '' ? '' : Number(value).toFixed(2);
}

// Lines + per-line attachments + sent photos for the open document. Same RPCs as
// online-order-lines.html (js/onlineOrderLines.js) - attachments are an RS Pet Stop-side addition
// stored in public."OnlineOrderLineAttachments" and joined in by line_id, uploaded through a
// signed upload URL minted server-side (supabase_online_order_line_attachments.sql).
const CARD_ATTACHMENTS_BUCKET = 'online-order-line-attachments';
const CARD_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const CARD_MAX_VIDEO_BYTES = 25 * 1024 * 1024; // after compressing - bucket limit, supabase_online_order_line_attachment_videos.sql
let cardLines = [];
let cardAttachmentsByLineId = {};
let cardPendingUploadLineId = null;

function isImageFileName(name) {
  return /\.(png|jpe?g|gif|webp)$/i.test(name || '');
}

// Pancake doesn't always send net_amount - fall back to gross, then price x qty - discount, so the
// Line Amount column is never blank for a priced line.
function lineAmount(l) {
  if (l.net_amount !== null && l.net_amount !== undefined && l.net_amount !== '') return Number(l.net_amount);
  if (l.gross_amount !== null && l.gross_amount !== undefined && l.gross_amount !== '') return Number(l.gross_amount) - (Number(l.discount) || 0);
  if (l.price === null || l.price === undefined || l.price === '') return null;
  return (Number(l.price) || 0) * (Number(l.quantity) || 0) - (Number(l.discount) || 0);
}

function cardAttachmentCellHtml(lineId) {
  if (!lineId) return '<span class="muted">No line ID</span>';
  const chips = (cardAttachmentsByLineId[lineId] || []).map((a) => {
    const label = escapeHtml(a.file_name || 'attachment');
    // Videos play in place (#t=0.1 so phones show the first frame instead of a blank box).
    const link = isImageFileName(a.file_name)
      ? `<a href="${escapeHtml(a.public_url)}" target="_blank" rel="noopener" title="${label}"><img src="${escapeHtml(a.public_url)}" class="attachment-thumb" alt="${label}" /></a>`
      : isVideoFileName(a.file_name)
        ? `<video class="attachment-video" src="${escapeHtml(a.public_url)}#t=0.1" controls playsinline preload="metadata" title="${label}"></video>`
        : `<a href="${escapeHtml(a.public_url)}" target="_blank" rel="noopener" class="attachment-file-chip">&#128206; ${label}</a>`;
    return `<span class="attachment-chip">${link}<button type="button" class="attachment-remove-btn" data-attachment-id="${escapeHtml(a.attachment_id)}" title="Remove attachment">&times;</button></span>`;
  }).join('');
  return `<div class="attachment-cell">${chips}<button type="button" class="bc-link card-attach-btn" data-line-id="${escapeHtml(lineId)}">+ Attach</button></div>`;
}

// ---------------------------------------------------------------- Maker focus
// Per "for the maker view in the mobile.. can you show him only the details of the order lines..
// this way the maker can focus on the order details" - a maker-only account (myAssignmentsLocked)
// opens an order as just: a short summary (due date, their part, rework note), the lines as cards
// (item, quantity, spec note, attachments) and the glass cut. Everything else on the document
// (General, Assignment, Delivery, Payment, Photos Sent, Rework History, most actions) is hidden by
// #orderCardModal.maker-focus in css/bc-list.css.
// Per "check on the dispatcher side.. dont show the amount, i want the same view for the maker too..
// dont give too much info": anyone working from My Assignments who isn't a Super User / Production
// Manager (e.g. a Store Manager who is also a Dispatcher) gets the same stripped view, not just
// maker-only accounts.
function isMakerFocus() {
  return myAssignmentsLocked || (myAssignmentsOnly && !!currentSession?.isOrderMaker
    && !currentSession.isSuperUser && !currentSession.isProductionManager);
}

// No amounts for price-hidden roles, nor for anyone in the maker focus view.
function hidePrices() {
  return hidePriceColumns || isMakerFocus();
}

function renderOrderCardLineCards() {
  const box = document.getElementById('orderCardLineCards');
  if (!box) return;
  // Per "I want the maker to see the item / description / SKU / quantity": the Pancake line name is
  // the Item, its spec note the Description. Rendered for everyone: css/bc-list.css shows these cards
  // instead of the wide lines table on a phone (makers: every width), with prices unless hidePrices.
  const canChange = !isMakerFocus() && canChangeOnlineOrderLineItem(findFlatOrder(openCardOrderId));
  const priced = !hidePrices();
  const canEditText = canEditOnlineOrderLineText(findFlatOrder(openCardOrderId));
  box.innerHTML = (cardLines.map((l) => makerLineCardHtml({
    item: l.description || l.item_code,
    description: l.note,
    sku: lineSku(l),
    qty: l.quantity ?? '',
    extra: (priced && lineAmount(l) !== null ? `<div class="oc-lc-price"><span>${phonePeso(l.price)} each${Number(l.discount) ? ` · less ${phonePeso(l.discount)}` : ''}</span><b>${phonePeso(lineAmount(l))}</b></div>` : '')
      + (canChange && l.line_id ? `<div class="oc-lc-change">${changeItemLinkHtml(l.line_id)}</div>` : '')
      + lineEditInfoHtml(l, canEditText, true)
      + `<div class="oc-lc-attach">${cardAttachmentCellHtml(l.line_id)}</div>`
  })).join('') + (cardLines.length && priced && !isMakerFocus()
    ? `<div class="oc-lc-total"><span>${cardLines.reduce((n, l) => n + (Number(l.quantity) || 0), 0)} item(s)</span><b>${phonePeso(cardLines.reduce((n, l) => n + (lineAmount(l) || 0), 0))}</b></div>`
    : '')) || '<div class="oo-mc-empty">No line items found for this order.</div>';
}

// "2 pcs" / "1 pc" - per "maybe we can do QTY after Description.. 2pcs aquarium".
function pcsText(qty) {
  const s = String(qty ?? '').trim();
  return s ? `${s} ${Number(s) === 1 ? 'pc' : 'pcs'}` : '-';
}

// One line for a maker: Item, then labelled Description, big red Qty ("2 pcs") and SKU (shared by the
// online order card and the Production Order card).
function makerLineCardHtml({ item, description, sku, qty, tag = '', extra = '' }) {
  return `
    <article class="oc-line-card">
      <div class="oc-lc-head">
        <div class="oc-lc-desc"><span class="oc-lc-label">Item</span>${escapeHtml(item || '-')} ${tag}</div>
      </div>
      <div class="oc-lc-row"><span class="oc-lc-label">Description</span>${description ? `<div class="oc-lc-note">${escapeHtml(description)}</div>` : '<div class="oc-lc-none">-</div>'}</div>
      <div class="oc-lc-row"><span class="oc-lc-label">Quantity</span><div class="oc-lc-qty">${escapeHtml(pcsText(qty))}</div></div>
      <div class="oc-lc-row"><span class="oc-lc-label">SKU</span><div class="oc-lc-code">${escapeHtml(sku || '-')}</div></div>
      ${extra}
    </article>`;
}

function fillMakerFocusSummary(o) {
  const box = document.getElementById('ocMakerSummary');
  box.classList.toggle('hidden', !isMakerFocus());
  if (!isMakerFocus()) return;
  const mine = myProductionRoles(o).map((r) => MAKER_ROLES[r].label);
  box.innerHTML = `
    <div class="oc-ms-row"><span>Customer</span>${escapeHtml(o.customer_name || '-')}</div>
    <div class="oc-ms-row"><span>Est. Delivery</span>${etaHtml(o.estimated_delivery_date)}</div>
    <div class="oc-ms-row"><span>Handover</span>${o.for_delivery ? 'Delivery' : 'Pickup'}</div>
    <div class="oc-ms-row"><span>Your part</span>${escapeHtml(mine.join(' + ') || 'Dispatcher')}</div>
    ${o.note_print ? `<div class="oo-mc-note">${escapeHtml(o.note_print)}</div>` : ''}
    ${reworkNoteText(o) ? `<div class="oo-mc-rework"><b>Sent back for rework</b> ${escapeHtml(reworkNoteText(o))}</div>` : ''}`;
}

// Variant SKU -> item SKU -> Item Code (admin_get_online_order_detail_live's sku,
// supabase_online_order_lines_sku.sql); Item Code until that's run.
function lineSku(l) {
  return l.sku || l.item_code || l.product_display_id || '';
}

function renderOrderCardLines() {
  const tbody = document.getElementById('orderCardLinesBody');
  const tfoot = document.getElementById('orderCardLinesFoot');
  if (!cardLines.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="cell-msg">No line items found for this order.</td></tr>';
    tfoot.innerHTML = '';
    return;
  }

  const priceCell = (v) => (hidePrices() ? '' : `<td class="num">${money(v)}</td>`);
  const canChange = canChangeOnlineOrderLineItem(findFlatOrder(openCardOrderId));
  const canEditText = canEditOnlineOrderLineText(findFlatOrder(openCardOrderId));
  const canEditQty = canEditOnlineOrderLineQty(findFlatOrder(openCardOrderId));
  // Super User / Sales User: Description, Quantity, Unit Price and Note are editable cells (BC style, see
  // "Edit order lines" below).
  tbody.innerHTML = cardLines.map((l) => {
    const editable = canEditText && !!l.line_id;
    return `
    <tr${editable ? ' class="oc-line-editable"' : ''}>
      <td>${escapeHtml(l.item_code || l.product_display_id)}</td>
      <td><b>${escapeHtml(lineSku(l))}</b></td>
      <td style="white-space:normal;">${editable ? lineInputHtml(l, 'description') : escapeHtml(l.description)}${canChange && l.line_id ? changeItemLinkHtml(l.line_id) : ''}</td>
      <td class="num">${editable && canEditQty ? lineInputHtml(l, 'quantity') : (l.quantity ?? '')}</td>
      ${editable && !hidePrices() ? `<td class="num">${lineInputHtml(l, 'price')}</td>` : priceCell(l.price)}
      ${priceCell(l.discount)}
      ${priceCell(lineAmount(l))}
      <td style="white-space:normal;">${editable ? lineInputHtml(l, 'note') : escapeHtml(l.note)}${lineEditInfoHtml(l, canEditText, false)}</td>
      <td style="white-space:normal;">${cardAttachmentCellHtml(l.line_id)}</td>
    </tr>`;
  }).join('');

  renderOrderCardLineCards();

  const totalQty = cardLines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
  const totalNet = cardLines.reduce((sum, l) => sum + (lineAmount(l) || 0), 0);
  tfoot.innerHTML = `<tr>
    <td>Total</td><td></td><td></td><td class="num">${totalQty}</td>
    ${hidePrices() ? '' : `<td></td><td></td><td class="num">${money(totalNet)}</td>`}
    <td></td><td></td></tr>`;
}

async function loadOrderCardLines(orderId) {
  const myGeneration = ++orderCardLoadGeneration;
  const tbody = document.getElementById('orderCardLinesBody');
  cardLines = [];
  cardLineEdits = [];
  renderLinesHistoryButton();
  document.getElementById('ocAddLineBtn')?.classList.add('hidden');
  document.getElementById('ocReturnsPart').classList.add('hidden');
  document.getElementById('ocAddonOf').classList.add('hidden');
  cardAttachmentsByLineId = {};
  tbody.innerHTML = '<tr><td colspan="9" class="cell-msg">Loading lines...</td></tr>';
  document.getElementById('orderCardLinesFoot').innerHTML = '';
  renderOrderCardPhotos([]);
  cardGlassTanks = [];
  document.getElementById('orderCardGlassTab').classList.add('hidden');
  renderPosDescription(null);
  renderSerialsFactbox('orderCard', []); // clear the previous order's while loading
  ItemStockFactbox.clear(document.getElementById('orderCardStockPart'), 'Loading...');

  const [linesRes, lineEdits] = await Promise.all([
    supabaseClient.rpc('admin_get_online_order_detail_live', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId
    }),
    loadOrderCardLineEdits(orderId),
    loadOrderCardAttachments(orderId, false),
    loadOrderCardStatusPhotos(orderId),
    loadOrderCardSerials(orderId)
  ]);
  if (myGeneration !== orderCardLoadGeneration) return;
  cardLineEdits = lineEdits;
  renderLinesHistoryButton();

  if (linesRes.error) {
    // Usually Pancake's live API being slow for a moment, not a session problem - offer a retry.
    tbody.innerHTML = `<tr><td colspan="9" class="cell-msg error-text">Could not load lines: ${escapeHtml(linesRes.error.message)}
      <button type="button" class="bc-link" id="retryOrderCardLinesBtn" style="margin-left:8px;">Retry</button></td></tr>`;
    document.getElementById('retryOrderCardLinesBtn').addEventListener('click', () => loadOrderCardLines(orderId));
    ItemStockFactbox.clear(document.getElementById('orderCardStockPart'), 'Lines did not load.');
    return;
  }

  cardLines = (linesRes.data || []).filter((l) => l.line_id || l.item_code || l.description);
  renderPosDescription(findFlatOrder(orderId), linesRes.data?.[0]?.order_note || findFlatOrder(orderId)?.pos_note);
  renderOrderCardLines();
  renderAddLineButton();
  loadOrderCardReturns(orderId);
  loadOrderCardAddonParent(orderId);
  loadOrderCardGlassTanks();
  loadOrderCardStock(orderId);
}

// Stock FactBox (js/itemStockFactbox.js) - each line's on-hand, the badge at the order's own branch.
function loadOrderCardStock(orderId) {
  const o = findFlatOrder(orderId);
  ItemStockFactbox.setTagHandler(document.getElementById('orderCardStockPart'),
    canTagFulfilledSerials() ? (itemCode) => openTagSerialsDialog('online', orderId, itemCode) : null);
  ItemStockFactbox.setFulfilled(document.getElementById('orderCardStockPart'), orderId, orderFulfilledStatus(o));
  ItemStockFactbox.load(document.getElementById('orderCardStockPart'), cardLines.map((l) => ({
    item_code: l.item_code || l.product_display_id,
    variant_id: l.variation_id,
    label: l.description,
    quantity: l.quantity,
    warehouse: o?.location_id || o?.warehouse_name,
    warehouseName: o?.warehouse_name
  })), orderId);
  // SET lines: the package's BOM parts and their serials, in the same box.
  ItemStockFactbox.loadSets(document.getElementById('orderCardStockPart'), orderId);
}

// ---------------------------------------------------------------- Tag serials after ship
// Per "can we create a button on the delivered if the products dont have serials we can manually choose
// what serials they release": the Stock FactBox's "Tag serial" on a Shipped / Delivered / Completed order
// opens this picker - every serial-tracked item still short, with its In Stock serials (any branch; the
// order's own branch and reserved-for-it first). Saving marks them SOLD to the order
// (sql/supabase_tag_serials_fulfilled_order.sql). Same people who manage reservations: Super User,
// Serial Admin, Production Manager (the RPC checks too).
function canTagFulfilledSerials() {
  return !!(currentSession?.isSuperUser || currentSession?.isSerialAdmin || currentSession?.isProductionManager);
}

let tagSerialsDoc = null; // { docType, docNo }
let tagSerialsNeeds = new Map(); // item code -> still needed

async function openTagSerialsDialog(docType, docNo, focusItemCode) {
  tagSerialsDoc = { docType, docNo: String(docNo) };
  tagSerialsNeeds = new Map();
  const modal = document.getElementById('tagSerialsModal');
  const linesEl = document.getElementById('tagSerialsModalLines');
  const errorEl = document.getElementById('tagSerialsModalError');
  const saveBtn = document.getElementById('tagSerialsModalSaveBtn');
  document.getElementById('tagSerialsModalCaption').textContent = `${docType === 'advance' ? 'ADVANCE ORDER' : 'ONLINE ORDER'} ${docNo}`;
  linesEl.innerHTML = '<p class="muted">Loading serials...</p>';
  errorEl.classList.add('hidden');
  saveBtn.disabled = true;
  document.getElementById('tagSerialsModalCount').textContent = '';
  modal.classList.remove('hidden');

  const { data, error } = await supabaseClient.rpc('staff_get_fulfilled_order_serial_candidates', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_doc_type: docType,
    p_doc_no: String(docNo)
  });
  if (!tagSerialsDoc || tagSerialsDoc.docNo !== String(docNo)) return;
  if (error) {
    linesEl.innerHTML = `<p class="error-text">${/schema cache|could not find the function|does not exist/i.test(error.message)
      ? 'Not set up yet - run sql/supabase_tag_serials_fulfilled_order.sql.'
      : `Could not load serials: ${escapeHtml(error.message)}`}</p>`;
    return;
  }
  const focus = String(focusItemCode || '').trim().toUpperCase();
  const items = (data || []).filter((r) => r.quantity_needed > 0)
    .sort((a, b) => (b.item_code.toUpperCase() === focus) - (a.item_code.toUpperCase() === focus));
  if (!items.length) {
    linesEl.innerHTML = '<p class="muted">Every serial-tracked item on this order already has its serial.</p>';
    return;
  }
  items.forEach((r) => tagSerialsNeeds.set(r.item_code, r.quantity_needed));
  linesEl.innerHTML = items.map((r) => {
    const serials = r.serials || [];
    const rows = serials.map((s) => `
      <label data-tag-search="${escapeHtml(`${s.serial_no} ${s.location || ''} ${s.variant || ''}`.toLowerCase())}">
        <input type="checkbox" data-tag-item="${escapeHtml(r.item_code)}" value="${s.running_serial_no}" />
        <span class="isf-serial">${escapeHtml(s.serial_no)}</span>
        ${s.reserved ? '<span class="badge badge-warning" style="font-size:10px;">Reserved for this order</span>' : ''}
        ${!s.variant_match && s.variant ? '<span class="badge badge-neutral" style="font-size:10px;" title="Not the variant on the order line">Other variant</span>' : ''}
        <span class="tag-serials-meta muted">${escapeHtml(s.location || 'No location')}${s.variant ? `<br>${escapeHtml(s.variant)}` : ''}</span>
      </label>`).join('');
    return `<div class="tag-serials-item">
      <h4>${escapeHtml(r.item_code)} <span class="muted" style="font-weight:normal;">- ${escapeHtml(r.description || '')}</span></h4>
      <div class="muted" style="font-size:12px;">Needs <b>${r.quantity_needed}</b> more (${r.quantity_tagged} of ${r.quantity_total} tagged)
        <span data-tag-picked="${escapeHtml(r.item_code)}"></span></div>
      ${serials.length
        ? `${serials.length > 8 ? `<input type="search" data-tag-filter="${escapeHtml(r.item_code)}" placeholder="Search serial / branch..." style="margin-top:6px;width:100%;" />` : ''}
           <div class="tag-serials-list" data-tag-list="${escapeHtml(r.item_code)}">${rows}</div>`
        : '<p class="error-text" style="margin:6px 0 0;">No In Stock serial for this item anywhere - create / receive it in the Serial Tracker first.</p>'}
    </div>`;
  }).join('');
  updateTagSerialsCount();
}

function updateTagSerialsCount() {
  const linesEl = document.getElementById('tagSerialsModalLines');
  let total = 0;
  tagSerialsNeeds.forEach((need, code) => {
    const boxes = [...linesEl.querySelectorAll('input[data-tag-item]')].filter((b) => b.dataset.tagItem === code);
    const picked = boxes.filter((b) => b.checked).length;
    total += picked;
    // Can't tick more than the item still needs.
    boxes.forEach((b) => { b.disabled = !b.checked && picked >= need; });
    const label = [...linesEl.querySelectorAll('[data-tag-picked]')].find((el) => el.dataset.tagPicked === code);
    if (label) label.textContent = picked ? ` - ${picked} picked` : '';
  });
  document.getElementById('tagSerialsModalCount').textContent = total ? `${total} serial${total === 1 ? '' : 's'} selected` : 'Tick the serials that went out';
  document.getElementById('tagSerialsModalSaveBtn').disabled = total === 0;
  document.getElementById('tagSerialsModalError').classList.add('hidden');
}

function closeTagSerialsDialog() {
  document.getElementById('tagSerialsModal').classList.add('hidden');
  tagSerialsDoc = null;
}

async function saveTagSerials() {
  if (!tagSerialsDoc) return;
  const { docType, docNo } = tagSerialsDoc;
  const picks = [...document.querySelectorAll('#tagSerialsModalLines input[data-tag-item]:checked')].map((b) => Number(b.value));
  if (!picks.length) return;
  const errorEl = document.getElementById('tagSerialsModalError');
  const saveBtn = document.getElementById('tagSerialsModalSaveBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Tagging...';
  const { error } = await supabaseClient.rpc('staff_tag_serials_to_fulfilled_order', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_doc_type: docType,
    p_doc_no: docNo,
    p_running_nos: picks
  });
  saveBtn.textContent = 'Tag Serials';
  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    saveBtn.disabled = false;
    return;
  }
  closeTagSerialsDialog();
  // Serials FactBox + Stock box ("n serials tagged") re-read for the open card.
  if (docType === 'advance') {
    if (openAdvanceNo === docNo) loadAdvanceCardSerials(docNo);
  } else if (String(openCardOrderId) === docNo) {
    loadOrderCardSerials(docNo);
  }
}

(function wireTagSerialsDialog() {
  const linesEl = document.getElementById('tagSerialsModalLines');
  if (!linesEl) return;
  linesEl.addEventListener('change', (e) => { if (e.target.matches('input[data-tag-item]')) updateTagSerialsCount(); });
  linesEl.addEventListener('input', (e) => {
    const code = e.target.dataset?.tagFilter;
    if (code === undefined) return;
    const q = e.target.value.trim().toLowerCase();
    const list = [...linesEl.querySelectorAll('[data-tag-list]')].find((el) => el.dataset.tagList === code);
    list?.querySelectorAll('label').forEach((l) => { l.style.display = !q || l.dataset.tagSearch.includes(q) ? '' : 'none'; });
  });
  document.getElementById('tagSerialsModalSaveBtn').addEventListener('click', saveTagSerials);
  document.getElementById('tagSerialsModalCancelBtn').addEventListener('click', closeTagSerialsDialog);
})();

// ---------------------------------------------------------------- Change Item
// Per "can a super user change the item.. the punched is black paint but the actual is white paint" - a
// Super User or Sales User swaps a line's product / variant (quantity, price, discount stay). Online orders go through
// Pancake, advance orders are kept over the POS sync (sql/supabase_order_line_change_variant.sql). Online
// orders up to To Ship (the server refuses a line with a tagged serial, a SET line, or a swap to a
// serial-tracked item at To Ship); advance orders before To Ship; walk-ins are posted POS receipts, so not
// here (POS exchange instead).
const CHANGE_ITEM_LOCKED_STATUSES = ['packing', 'packed', 'shipped', 'delivered', 'completed', 'received',
  'canceled', 'cancelled', 'returned', 'returning', 'deleted'];
let changeItemCtx = null; // { kind: 'online' | 'advance', orderNo, lineId, variationId, itemCode, description }
let changeItemSearchGeneration = 0;
let changeItemWired = false;

function canChangeOnlineOrderLineItem(o) {
  return !!(currentSession?.isSuperUser || currentSession?.isSalesUser) && !!o && !o.walkin_stage
    && !CHANGE_ITEM_LOCKED_STATUSES.includes((o.status || '').trim().toLowerCase());
}

// Production Managers too, on advance orders only (sql/supabase_advance_order_change_item_production_manager.sql).
function canChangeAdvanceOrderLineItem(o) {
  return !!(currentSession?.isSuperUser || currentSession?.isSalesUser || currentSession?.isProductionManager) && !!o && !['To Ship', 'Shipped', 'Delivered'].includes(advanceStatus(o));
}

function changeItemLinkHtml(lineId) {
  return ` <button type="button" class="bc-link oc-change-item" data-change-line="${escapeHtml(String(lineId))}" title="Change this line's item / variant (Super User / Sales User)">Change</button>`;
}

function openChangeItemDialog(ctx) {
  changeItemCtx = ctx;
  document.getElementById('changeItemTitle').textContent = `${ctx.kind === 'advance' ? 'Advance order' : 'Order'} ${ctx.orderNo}`;
  document.getElementById('changeItemCurrent').textContent = ctx.description || ctx.itemCode || '-';
  document.getElementById('changeItemSearch').value = '';
  document.getElementById('changeItemError').classList.add('hidden');
  // Advance orders: change part of the line's quantity - the server splits it into a new "-X" line
  // (sql/supabase_advance_order_change_item_quantity.sql).
  const lineQty = Math.abs(Number(ctx.quantity) || 0);
  const canSplit = ctx.kind === 'advance' && lineQty > 1;
  document.getElementById('changeItemQtyField').classList.toggle('hidden', !canSplit);
  const qtyInput = document.getElementById('changeItemQty');
  qtyInput.max = String(lineQty || 1);
  qtyInput.value = String(lineQty || 1);
  document.getElementById('changeItemQtyOf').textContent = canSplit ? `(of ${lineQty})` : '';
  document.getElementById('changeItemLede').textContent = canSplit
    ? 'Pick what it should be. Changing fewer than all splits the line - the rest keep the current item. Price per unit stays.'
    : 'Pick what was actually ordered. Quantity, price and discount stay the same.';
  document.getElementById('changeItemDialog').classList.remove('hidden');
  loadChangeItemOptions();
}

function closeChangeItemDialog() {
  changeItemCtx = null;
  document.getElementById('changeItemDialog').classList.add('hidden');
}

async function loadChangeItemOptions() {
  const ctx = changeItemCtx;
  if (!ctx) return;
  const box = document.getElementById('changeItemOptions');
  const generation = ++changeItemSearchGeneration;
  box.innerHTML = '<div class="muted">Loading...</div>';
  const { data, error } = await supabaseClient.rpc('staff_search_order_line_variants', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_variation_id: ctx.kind === 'online' ? ctx.variationId || null : null,
    p_item_code: ctx.kind === 'online' ? ctx.itemCode || null : null,
    p_query: document.getElementById('changeItemSearch').value.trim() || null,
    p_advance_no: ctx.kind === 'advance' ? ctx.orderNo : null,
    p_advance_line_no: ctx.kind === 'advance' ? String(ctx.lineId) : null
  });
  if (generation !== changeItemSearchGeneration || changeItemCtx !== ctx) return;
  if (error) {
    box.innerHTML = `<div class="error-text">${escapeHtml(error.message)}${/function|schema cache/i.test(error.message) ? ' - run sql/supabase_order_line_change_variant.sql.' : ''}</div>`;
    return;
  }
  const options = data?.options || [];
  box.innerHTML = options.length
    ? options.map((v) => `
      <label class="oo-sb-part"><input type="radio" name="changeItemPick" value="${escapeHtml(v.variation_id)}" ${v.is_current ? 'disabled' : ''} />
        <span><b>${escapeHtml(v.label || v.name)}</b>${v.is_current ? ' <span class="badge badge-neutral">Current</span>' : ''}
        <small>${escapeHtml([v.item_code, v.sku].filter(Boolean).join(' · '))}${hidePrices() ? '' : ` · list price ${money(v.price)}`}</small></span></label>`).join('')
    : '<div class="muted">No matching products. Type part of the name, code or SKU above.</div>';
}

async function saveChangeItem() {
  const ctx = changeItemCtx;
  if (!ctx) return;
  const errorEl = document.getElementById('changeItemError');
  const picked = document.querySelector('#changeItemOptions input[name="changeItemPick"]:checked');
  if (!picked) {
    errorEl.textContent = 'Pick the product it should be.';
    errorEl.classList.remove('hidden');
    return;
  }
  const lineQty = Math.abs(Number(ctx.quantity) || 0);
  let changeQty = null;
  if (ctx.kind === 'advance' && lineQty > 1) {
    changeQty = Number(document.getElementById('changeItemQty').value);
    if (!Number.isInteger(changeQty) || changeQty < 1 || changeQty > lineQty) {
      errorEl.textContent = `Enter how many to change - 1 to ${lineQty}.`;
      errorEl.classList.remove('hidden');
      return;
    }
    if (changeQty === lineQty) changeQty = null; // the whole line
  }
  const btn = document.getElementById('saveChangeItemBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  const { data, error } = ctx.kind === 'advance'
    ? await advanceRpc('staff_change_advance_order_line_variant', {
      p_no: ctx.orderNo, p_line_no: String(ctx.lineId), p_variation_id: picked.value,
      ...(changeQty ? { p_quantity: changeQty } : {})
    })
    : await supabaseClient.rpc('admin_change_online_order_line_variant', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: ctx.orderNo,
      p_line_id: String(ctx.lineId),
      p_variation_id: picked.value
    });
  btn.disabled = false;
  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    return;
  }
  closeChangeItemDialog();
  if (ctx.kind === 'advance') {
    if (openAdvanceNo === ctx.orderNo) loadAdvanceCardLines(ctx.orderNo);
  } else if (openCardOrderId === ctx.orderNo) {
    loadOrderCardLines(ctx.orderNo);
  }
  const note = data?.resynced === false ? '\n\nThe change is saved, but the portal could not re-read the order yet - Refresh in a minute.' : '';
  const split = data?.new_line_no ? `\n\n${data.quantity} moved to new line ${data.new_line_no}; the rest stay on line ${ctx.lineId}.` : '';
  alert(`Changed:\n${data?.old_description || '-'}\n→ ${data?.new_description || '-'}${split}${note}`);
}

function wireChangeItemDialog() {
  if (changeItemWired) return;
  changeItemWired = true;
  const onOnlineChangeClick = (e) => {
    const btn = e.target.closest('[data-change-line]');
    const l = btn && cardLines.find((x) => String(x.line_id) === btn.dataset.changeLine);
    if (!l || !openCardOrderId) return;
    openChangeItemDialog({ kind: 'online', orderNo: openCardOrderId, lineId: l.line_id, variationId: l.variation_id,
      itemCode: l.item_code || l.product_display_id, description: l.description });
  };
  document.getElementById('orderCardLinesBody').addEventListener('click', onOnlineChangeClick);
  document.getElementById('orderCardLineCards').addEventListener('click', onOnlineChangeClick); // phone line cards
  document.getElementById('advanceCardLinesBody').addEventListener('click', (e) => {
    const recalcBtn = e.target.closest('[data-recalc-line]');
    if (recalcBtn) {
      const rl = advanceCardLines.find((x) => String(x.line_no) === recalcBtn.dataset.recalcLine);
      if (rl && openAdvanceNo) openAdvRecalc(openAdvanceNo, rl);
      return;
    }
    const btn = e.target.closest('[data-change-line]');
    const l = btn && advanceCardLines.find((x) => String(x.line_no) === btn.dataset.changeLine);
    if (!l || !openAdvanceNo) return;
    openChangeItemDialog({ kind: 'advance', orderNo: openAdvanceNo, lineId: l.line_no, description: l.description, quantity: l.quantity });
  });
  let debounce = null;
  document.getElementById('changeItemSearch').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(loadChangeItemOptions, 300);
  });
  document.getElementById('saveChangeItemBtn').addEventListener('click', saveChangeItem);
  document.getElementById('cancelChangeItemBtn').addEventListener('click', closeChangeItemDialog);
  document.getElementById('closeChangeItemBtn').addEventListener('click', closeChangeItemDialog);
  wireAddLineDialog();
  wireReturnDialogs();
  wireExchangeDialog();
}

// ---------------------------------------------------------------- Exchange (advance orders)
// Per "what if multiple items will be exchange to a specific item?" / "can we add more products and adjust
// the price?" - tick the lines (and how many of each) the customer gives up, add one or more items they get
// with quantity and price each. The new items must add up to the exchange value ("Fit to value" adjusts the
// prices), so the order total / balance never move (sql/supabase_advance_order_exchange.sql).
let exchangeOrderNo = null;
let exchangeSearchGeneration = 0;
let exchangeOptions = [];
let exchangeTargets = []; // [{ variation_id, label, list_price, quantity, price }]

function exchangeSourceLines() {
  return advanceCardLines.filter((l) => (l.type || '').toUpperCase() === 'ITEM' && Math.abs(Number(l.quantity) || 0) > 0);
}

function exchangeRound2(n) {
  return Math.round(n * 100) / 100;
}

// Each ticked line's share of its Net Amount for the quantity given up (same rounding as the server).
function exchangeValue() {
  let total = 0;
  document.querySelectorAll('#exchangeSources [data-exch-line]').forEach((row) => {
    if (!row.querySelector('input[type="checkbox"]').checked) return;
    const l = advanceCardLines.find((x) => String(x.line_no) === row.dataset.exchLine);
    const lineQty = Math.abs(Number(l?.quantity) || 0);
    const q = Math.min(Number(row.querySelector('input[type="number"]').value) || 0, lineQty);
    if (!l || lineQty <= 0 || q <= 0) return;
    total += q === lineQty ? (Number(l.net_amount) || 0) : exchangeRound2((Number(l.net_amount) || 0) * q / lineQty);
  });
  return exchangeRound2(total);
}

function exchangeTargetsTotal() {
  return exchangeRound2(exchangeTargets.reduce((t, x) => t + (Number(x.quantity) || 0) * (Number(x.price) || 0), 0));
}

// Server rule: the last line takes the rounding, at most 1 centavo per unit.
function exchangeBalanced(value) {
  const last = exchangeTargets[exchangeTargets.length - 1];
  return !!last && Math.abs(value - exchangeTargetsTotal()) <= 0.01 * (Number(last.quantity) || 0) + 0.001;
}

function renderExchangeTargets() {
  const body = document.getElementById('exchangeTargets');
  body.innerHTML = exchangeTargets.length
    ? exchangeTargets.map((t, i) => `<tr data-exch-target="${i}">
        <td style="white-space:normal;">${escapeHtml(t.label)}<div class="muted" style="font-size:11px;">list ${money(t.list_price)}</div></td>
        <td class="num"><input type="number" data-field="quantity" min="1" step="1" value="${escapeHtml(String(t.quantity))}" style="width:64px;" /></td>
        <td class="num"><input type="number" data-field="price" min="0" step="0.01" value="${escapeHtml(String(t.price))}" style="width:90px;" /></td>
        <td class="num" data-amount>${money((Number(t.quantity) || 0) * (Number(t.price) || 0))}</td>
        <td><button type="button" class="bc-link" data-remove title="Remove">&times;</button></td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="cell-msg muted">No items yet - search above and click one to add it.</td></tr>';
  updateExchangeSummary();
}

function updateExchangeSummary() {
  const value = exchangeValue();
  const total = exchangeTargetsTotal();
  document.querySelectorAll('#exchangeTargets [data-exch-target]').forEach((row) => {
    const t = exchangeTargets[Number(row.dataset.exchTarget)];
    if (t) row.querySelector('[data-amount]').textContent = money((Number(t.quantity) || 0) * (Number(t.price) || 0));
  });
  const parts = [`Exchange value <b>${money(value)}</b> · New items <b>${money(total)}</b>`];
  if (exchangeTargets.length) {
    const diff = exchangeRound2(value - total);
    parts.push(exchangeBalanced(value)
      ? '<span style="color:var(--success, #1a7f37);">&#10003; Matches - the order total and balance stay the same.</span>'
      : `<span class="error-text">${diff > 0 ? `${money(diff)} short` : `${money(-diff)} over`} - adjust the prices / quantities, or click Fit to value.</span>`);
  }
  document.getElementById('exchangeSummary').innerHTML = parts.join('<br />');
  document.getElementById('exchangeFitBtn').disabled = !exchangeTargets.length || !value;
}

// Scale every price so the items add up to the exchange value; the last item's price takes the remainder.
function fitExchangeToValue() {
  const value = exchangeValue();
  const total = exchangeTargetsTotal();
  if (!exchangeTargets.length || !value) return;
  const factor = total > 0 ? value / total : 0;
  let running = 0;
  exchangeTargets.forEach((t, i) => {
    const qty = Number(t.quantity) || 1;
    if (i < exchangeTargets.length - 1) {
      t.price = factor ? exchangeRound2((Number(t.price) || 0) * factor) : 0;
      running += qty * t.price;
    } else {
      t.price = exchangeRound2(Math.max(0, value - running) / qty);
    }
  });
  renderExchangeTargets();
}

function addExchangeTarget(option) {
  if (!option) return;
  const existing = exchangeTargets.find((t) => t.variation_id === option.variation_id);
  if (existing) {
    existing.quantity = (Number(existing.quantity) || 0) + 1;
  } else {
    const price = Number(option.price) || 0;
    // First item: suggest how many the exchange value buys at its list price.
    const value = exchangeValue();
    const quantity = !exchangeTargets.length && price > 0 && value > 0 ? Math.max(1, Math.floor(value / price)) : 1;
    exchangeTargets.push({ variation_id: option.variation_id, label: option.label || option.name, list_price: price, quantity, price });
  }
  renderExchangeTargets();
}

function openExchangeDialog() {
  const lines = exchangeSourceLines();
  if (!openAdvanceNo || !lines.length) return;
  exchangeOrderNo = openAdvanceNo;
  exchangeOptions = [];
  exchangeTargets = [];
  document.getElementById('exchangeTitle').textContent = `Advance order ${exchangeOrderNo}`;
  document.getElementById('exchangeSources').innerHTML = lines.map((l) => {
    const qty = Math.abs(Number(l.quantity) || 0);
    return `<label class="oo-sb-part" data-exch-line="${escapeHtml(String(l.line_no))}">
      <input type="checkbox" />
      <span><b>${escapeHtml(l.description || l.item_no || '')}</b>
        <small>Line ${escapeHtml(String(l.line_no))} · ${qty} on order · net ${money(l.net_amount)}</small></span>
      <input type="number" min="1" max="${qty}" step="1" value="${qty}" title="How many of this line" style="width:70px; margin-left:auto;" />
    </label>`;
  }).join('');
  document.getElementById('exchangeSearch').value = '';
  document.getElementById('exchangeOptions').innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
  document.getElementById('exchangeError').classList.add('hidden');
  renderExchangeTargets();
  document.getElementById('exchangeDialog').classList.remove('hidden');
}

function closeExchangeDialog() {
  exchangeOrderNo = null;
  document.getElementById('exchangeDialog').classList.add('hidden');
}

async function loadExchangeOptions() {
  const query = document.getElementById('exchangeSearch').value.trim();
  const box = document.getElementById('exchangeOptions');
  const generation = ++exchangeSearchGeneration;
  if (!query) {
    exchangeOptions = [];
    box.innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
    return;
  }
  box.innerHTML = '<div class="muted">Loading...</div>';
  const { data, error } = await advanceRpc('staff_search_order_line_variants', {
    p_query: query, p_advance_no: exchangeOrderNo, p_advance_line_no: null
  });
  if (generation !== exchangeSearchGeneration || !exchangeOrderNo) return;
  if (error) {
    box.innerHTML = `<div class="error-text">${escapeHtml(error.message)}</div>`;
    return;
  }
  exchangeOptions = (data?.options || []);
  box.innerHTML = exchangeOptions.length
    ? exchangeOptions.map((v, i) => `
      <button type="button" class="oo-sb-part" data-exch-option="${i}" style="width:100%; text-align:left;" title="Add to the new items">
        <span><b>+ ${escapeHtml(v.label || v.name)}</b>
        <small>${escapeHtml([v.item_code, v.sku].filter(Boolean).join(' · '))} · list price ${money(v.price)}</small></span></button>`).join('')
    : '<div class="muted">No matching products.</div>';
}

async function saveExchange() {
  const errorEl = document.getElementById('exchangeError');
  const showError = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const sources = [];
  for (const row of document.querySelectorAll('#exchangeSources [data-exch-line]')) {
    if (!row.querySelector('input[type="checkbox"]').checked) continue;
    const l = advanceCardLines.find((x) => String(x.line_no) === row.dataset.exchLine);
    const max = Math.abs(Number(l?.quantity) || 0);
    const q = Number(row.querySelector('input[type="number"]').value);
    if (!Number.isInteger(q) || q < 1 || q > max) return showError(`Line ${row.dataset.exchLine}: enter 1 to ${max}.`);
    sources.push({ line_no: row.dataset.exchLine, quantity: q });
  }
  if (!sources.length) return showError('Tick at least one line the customer is giving up.');
  if (!exchangeTargets.length) return showError('Add at least one item they get.');
  for (const t of exchangeTargets) {
    if (!Number.isInteger(Number(t.quantity)) || Number(t.quantity) < 1) return showError(`${t.label}: enter a quantity of 1 or more.`);
    if (t.price === '' || !(Number(t.price) >= 0)) return showError(`${t.label}: enter a price.`);
  }
  if (!exchangeBalanced(exchangeValue())) return showError('The new items must add up to the exchange value - adjust the prices, or click Fit to value.');

  const no = exchangeOrderNo;
  const btn = document.getElementById('saveExchangeBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  const { data, error } = await advanceRpc('staff_exchange_advance_order_lines', {
    p_no: no,
    p_sources: sources,
    p_targets: exchangeTargets.map((t) => ({ variation_id: t.variation_id, quantity: Number(t.quantity), price: exchangeRound2(Number(t.price)) }))
  });
  btn.disabled = false;
  if (error) {
    return showError(/could not find the function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_advance_order_exchange.sql.` : error.message);
  }
  closeExchangeDialog();
  if (openAdvanceNo === no) loadAdvanceCardLines(no);
  alert(`Exchanged:\n${data?.given_up || '-'}\n→ ${data?.got || '-'}\n\nNew lines: ${(data?.new_lines || []).join(', ')}\nValue kept: ${money(data?.exchange_value)}`);
}

function wireExchangeDialog() {
  document.getElementById('advanceExchangeBtn').addEventListener('click', openExchangeDialog);
  const sources = document.getElementById('exchangeSources');
  sources.addEventListener('change', updateExchangeSummary);
  sources.addEventListener('input', (e) => {
    // Typing a quantity ticks its line.
    if (e.target.type === 'number') e.target.closest('[data-exch-line]').querySelector('input[type="checkbox"]').checked = true;
    updateExchangeSummary();
  });
  let debounce = null;
  document.getElementById('exchangeSearch').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(loadExchangeOptions, 300);
  });
  document.getElementById('exchangeOptions').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-exch-option]');
    if (btn) addExchangeTarget(exchangeOptions[Number(btn.dataset.exchOption)]);
  });
  const targets = document.getElementById('exchangeTargets');
  targets.addEventListener('input', (e) => {
    const row = e.target.closest('[data-exch-target]');
    const t = row && exchangeTargets[Number(row.dataset.exchTarget)];
    if (!t || !e.target.dataset.field) return;
    t[e.target.dataset.field] = e.target.value;
    updateExchangeSummary();
  });
  targets.addEventListener('click', (e) => {
    const row = e.target.closest('[data-exch-target]');
    if (!row || !e.target.closest('[data-remove]')) return;
    exchangeTargets.splice(Number(row.dataset.exchTarget), 1);
    renderExchangeTargets();
  });
  document.getElementById('exchangeFitBtn').addEventListener('click', fitExchangeToValue);
  document.getElementById('saveExchangeBtn').addEventListener('click', saveExchange);
  document.getElementById('cancelExchangeBtn').addEventListener('click', closeExchangeDialog);
  document.getElementById('closeExchangeBtn').addEventListener('click', closeExchangeDialog);
}

// ---------------------------------------------------------------- Add Item
// Per "can we add items too?" - a Super User or Sales User adds a line to a portal order, up to To Ship
// (sql/supabase_online_order_add_line.sql: money moves with it; at To Ship no SET / serial-tracked item;
// old Pancake orders are refused there). Same product search as Change Item.
let addLineOrderNo = null;
let addLineSearchGeneration = 0;
let addLineOptions = [];
let addLineSizeLabel = null; // size picked for a size-priced product (null = none / Standard)

function canAddOnlineOrderLine(o) {
  return !isMakerFocus() && canChangeOnlineOrderLineItem(o);
}

function renderAddLineButton() {
  const btn = document.getElementById('ocAddLineBtn');
  if (btn) btn.classList.toggle('hidden', !openCardOrderId || !canAddOnlineOrderLine(findFlatOrder(openCardOrderId)));
}

function openAddLineDialog() {
  if (!openCardOrderId) return;
  addLineOrderNo = openCardOrderId;
  addLineOptions = [];
  document.getElementById('addLineTitle').textContent = `Order ${addLineOrderNo}`;
  document.getElementById('addLineSearch').value = '';
  document.getElementById('addLineQty').value = '1';
  document.getElementById('addLinePrice').value = '';
  document.getElementById('addLinePrice').readOnly = false;
  addLineSizeLabel = null;
  document.getElementById('addLinePriceField').classList.toggle('hidden', hidePrices());
  document.getElementById('addLineNote').value = '';
  document.getElementById('addLineError').classList.add('hidden');
  document.getElementById('addLineOptions').innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
  document.getElementById('addLineDialog').classList.remove('hidden');
  document.getElementById('addLineSearch').focus();
}

function closeAddLineDialog() {
  addLineOrderNo = null;
  document.getElementById('addLineDialog').classList.add('hidden');
}

async function loadAddLineOptions() {
  const box = document.getElementById('addLineOptions');
  const query = document.getElementById('addLineSearch').value.trim();
  const generation = ++addLineSearchGeneration;
  if (!query) {
    addLineOptions = [];
    box.innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
    return;
  }
  box.innerHTML = '<div class="muted">Loading...</div>';
  const { data, error } = await supabaseClient.rpc('staff_search_order_line_variants', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_query: query
  });
  if (generation !== addLineSearchGeneration || !addLineOrderNo) return;
  if (error) {
    box.innerHTML = `<div class="error-text">${escapeHtml(error.message)}</div>`;
    return;
  }
  addLineOptions = data?.options || [];
  box.innerHTML = addLineOptions.length
    ? addLineOptions.map((v) => `
      <label class="oo-sb-part"><input type="radio" name="addLinePick" value="${escapeHtml(v.variation_id)}" />
        <span><b>${escapeHtml(v.label || v.name)}</b>
        <small>${escapeHtml([v.item_code, v.sku].filter(Boolean).join(' · '))}${hidePrices() ? '' : ` · list price ${money(v.price)}`}</small></span></label>`).join('')
    : '<div class="muted">No matching products.</div>';
}

async function saveAddLine() {
  const orderNo = addLineOrderNo;
  if (!orderNo) return;
  const errorEl = document.getElementById('addLineError');
  const showError = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const picked = document.querySelector('#addLineOptions input[name="addLinePick"]:checked');
  if (!picked) return showError('Pick the product to add.');
  const qty = Number(document.getElementById('addLineQty').value);
  if (!Number.isInteger(qty) || qty < 1) return showError('Quantity must be a whole number, 1 or more.');
  const priceText = document.getElementById('addLinePrice').value.trim();
  // A size price is always sent, even for staff who can't see prices.
  const price = addLineSizeLabel ? Number(priceText) : (hidePrices() || priceText === '' ? null : Number(priceText));
  const typedNote = document.getElementById('addLineNote').value.trim();
  const note = [addLineSizeLabel ? `Size ${addLineSizeLabel}` : '', typedNote].filter(Boolean).join(' - ') || null;
  if (price !== null && (!Number.isFinite(price) || price < 0)) return showError('Unit Price can\'t be negative.');

  const btn = document.getElementById('saveAddLineBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  const { data, error } = await supabaseClient.rpc('staff_add_online_order_line', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderNo,
    p_variation_id: picked.value,
    p_quantity: qty,
    p_price: price,
    p_note: note
  });
  btn.disabled = false;
  if (error) {
    return showError(/function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_online_order_add_line.sql.` : error.message);
  }
  closeAddLineDialog();
  if (openCardOrderId === orderNo) loadOrderCardLines(orderNo);
  alert(`Added: ${data?.quantity} x ${data?.description || '-'}${hidePrices() ? '' : ` @ ${money(data?.price)}`}`);
}

function wireAddLineDialog() {
  document.getElementById('ocAddLineBtn').addEventListener('click', openAddLineDialog);
  let debounce = null;
  document.getElementById('addLineSearch').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(loadAddLineOptions, 300);
  });
  // Picking a product fills in its list price (still editable). A size-priced product
  // (sql/supabase_item_size_pricing.sql, js/sizePricePicker.js) asks for the size instead - the
  // size sets the price (locked) and goes on the line note.
  document.getElementById('addLineOptions').addEventListener('change', async (e) => {
    const v = addLineOptions.find((x) => x.variation_id === e.target.value);
    const priceEl = document.getElementById('addLinePrice');
    addLineSizeLabel = null;
    priceEl.readOnly = false;
    if (!v) return;
    priceEl.value = linePriceText(v.price);
    if (!window.pickSizePrice) return;
    const size = await window.pickSizePrice({ itemCode: v.item_code, itemName: v.label || v.name, basePrice: v.price });
    if (e.target.value !== document.querySelector('#addLineOptions input[name="addLinePick"]:checked')?.value) return;
    if (size === false) {
      e.target.checked = false;
      return;
    }
    if (size) {
      priceEl.value = linePriceText(size.price);
      priceEl.readOnly = true;
      addLineSizeLabel = size.label;
    }
  });
  document.getElementById('saveAddLineBtn').addEventListener('click', saveAddLine);
  document.getElementById('cancelAddLineBtn').addEventListener('click', closeAddLineDialog);
  document.getElementById('closeAddLineBtn').addEventListener('click', closeAddLineDialog);
}

// ---------------------------------------------------------------- Return / Exchange
// Per "on online orders i choose the order they want to return then swap it to the item that is exchanging" -
// on a shipped order, staff pick the line and the new item. sql/supabase_online_order_returns.sql makes a linked
// replacement order; the original order stays as shipped, and stock only moves when the item is received.
const RETURNABLE_STATUSES = ['shipped', 'delivered', 'completed', 'received'];
let returnOrderNo = null;
let returnSearchGeneration = 0;
let returnPreviewGeneration = 0;
let cardReturns = []; // staff_list_order_returns rows for the open order
let returnReceiveCtx = null;

function canOpenOrderReturn(o) {
  const s = currentSession || {};
  return !!(s.isSuperUser || s.isSalesUser || s.isStoreManager || s.isProductionManager) && !isMakerFocus() && !!o && !o.received_at_shop
    && RETURNABLE_STATUSES.includes((o.status || '').trim().toLowerCase());
}

function returnMissingSetupMessage(message) {
  return /could not find the function|schema cache/i.test(message)
    ? `${message} - run sql/supabase_online_order_returns.sql.` : message;
}

async function loadOrderCardReturns(orderId) {
  const { data, error } = await supabaseClient.rpc('staff_list_order_returns', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (openCardOrderId !== orderId) return;
  // Not set up yet shows nothing here - saving a return says what to run.
  cardReturns = error ? [] : (data || []);
  renderOrderCardReturns();
}

// "COD add-on to advance order ..." (sql/supabase_advance_order_cod_addon.sql). Hidden when it isn't one.
async function loadOrderCardAddonParent(orderId) {
  const { data, error } = await supabaseClient.rpc('staff_get_order_cod_addon_parent', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (openCardOrderId !== orderId || error || !data) return;
  const el = document.getElementById('ocAddonOf');
  el.textContent = `COD add-on to advance order ${data}. Its balance is separate from the advance order's.`;
  el.classList.remove('hidden');
}

function orderReturnRowHtml(r) {
  const s = currentSession || {};
  const peso = (v) => (hidePrices() ? '' : money(v));
  const isReplacement = r.replacement_order_id === openCardOrderId;
  const canReceive = !isReplacement && r.status === 'Open' && (s.isSuperUser || s.isStoreManager || s.isProductionManager);
  const canCancel = !isReplacement && r.status === 'Open' && (s.isSuperUser || s.isSalesUser || s.isStoreManager || s.isProductionManager);
  // Many lines -> one item (sql/supabase_online_order_returns_multi.sql): the refund sits on the group's first
  // row and is recorded once every row of the group is received.
  const groupReceived = r.group_all_received === undefined || r.group_all_received === null ? r.status === 'Received' : r.group_all_received;
  const canRefund = !isReplacement && r.status === 'Received' && groupReceived && Number(r.refund_due) > 0 && !r.refunded_at_utc && s.isSuperUser;
  const details = [
    `${Number(r.quantity)} x ${escapeHtml(r.description || '-')}`,
    r.serial_nos ? `serial ${escapeHtml(r.serial_nos)}` : '',
    r.return_group && r.return_group !== r.return_no ? `part of ${escapeHtml(r.return_group)}` : '',
    r.resolution === 'Exchange'
      ? `exchange for ${r.new_quantity} x ${escapeHtml(r.new_description || '-')}`
      : 'refund',
    r.replacement_order_id ? `${isReplacement ? 'from order' : 'order'} ${escapeHtml(isReplacement ? r.order_id : r.replacement_order_id)}${isReplacement ? '' : ` (${escapeHtml(r.replacement_status || '-')})`}` : '',
    !hidePrices() && Number(r.customer_pays) > 0 ? `customer pays ${peso(r.customer_pays)}` : '',
    !hidePrices() && Number(r.refund_due) > 0
      ? (r.refunded_at_utc ? `refunded ${peso(r.refund_due)} by ${escapeHtml(r.refund_method || '-')}${r.refund_reference ? ` (${escapeHtml(r.refund_reference)})` : ''}` : `refund due ${peso(r.refund_due)}`)
      : ''
  ].filter(Boolean).join(' · ');
  const statusText = r.status === 'Received' ? `Received, ${r.condition}` : r.status === 'Open' ? 'Waiting for item' : r.status;
  return `<div style="padding:6px 0; border-bottom:1px solid var(--panel-border);">
    <b>${escapeHtml(r.return_no)}</b> <span class="badge badge-neutral">${escapeHtml(statusText)}</span>
    ${r.defect_report_no ? `<span class="muted">${escapeHtml(r.defect_report_no)}</span>` : ''}
    <div>${details}</div>
    <div class="muted">${escapeHtml(r.reason || '')} · by ${escapeHtml(r.created_by || '-')}</div>
    ${canReceive ? `<button type="button" class="bc-link" data-return-receive="${r.id}">Receive item</button>` : ''}
    ${canCancel ? `<button type="button" class="bc-link" data-return-cancel="${r.id}">Cancel return</button>` : ''}
    ${canRefund ? `<button type="button" class="bc-link" data-return-refund="${r.id}">Record refund</button>` : ''}
  </div>`;
}

function renderOrderCardReturns() {
  document.getElementById('ocReturnsPart').classList.toggle('hidden', !cardReturns.length);
  document.getElementById('ocReturnsList').innerHTML = cardReturns.map(orderReturnRowHtml).join('');
}

// staff_list_order_return_lines rows for the dialog's order.
let returnLinesData = [];

async function loadReturnLines(orderNo) {
  const box = document.getElementById('returnLines');
  box.innerHTML = '<div class="muted">Loading...</div>';
  const { data, error } = await supabaseClient.rpc('staff_list_order_return_lines', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderNo
  });
  if (returnOrderNo !== orderNo) return;
  if (error) {
    returnLinesData = [];
    box.innerHTML = `<div class="error-text">${escapeHtml(/could not find the function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_online_order_returns_multi.sql.` : error.message)}</div>`;
    return;
  }
  returnLinesData = data || [];
  renderReturnLines();
}

// One row per order line: tick it, then how many (or, for a serial-tracked item, which serials come back).
function renderReturnLines() {
  const box = document.getElementById('returnLines');
  if (!returnLinesData.length) {
    box.innerHTML = '<div class="muted">This order has no lines.</div>';
    return;
  }
  box.innerHTML = returnLinesData.map((l) => {
    const id = escapeHtml(String(l.line_id));
    const left = Number(l.returnable) || 0;
    const blocked = !l.returnable_here ? (l.why_not || 'Can\'t be returned here.') : left <= 0 ? 'Already fully returned.' : '';
    const serials = Array.isArray(l.serials) ? l.serials : [];
    const credit = hidePrices() ? '' : ` · ${money(l.unit_credit)} each`;
    let extra = '';
    if (!blocked && l.needs_serial) {
      extra = serials.length
        ? `<div data-return-serials="${id}" class="hidden" style="margin-top:6px;">
             <small>Tick the serial(s) coming back:</small>
             ${serials.map((s) => `<label style="display:block; font-weight:normal;"><input type="checkbox" data-return-serial="${id}" value="${Number(s.running_serial_no)}" />
               ${escapeHtml(s.serial_no)}${s.variant_code ? ` <small>${escapeHtml(s.variant_code)}</small>` : ''}</label>`).join('')}
           </div>`
        : '<div class="error-text" style="margin-top:4px;">No serial is tagged SOLD to this order for this item - tag it on Serial Tracker first.</div>';
    } else if (!blocked) {
      extra = `<div data-return-qty-wrap="${id}" class="hidden" style="margin-top:6px;">
                 <small>How many: </small><input type="number" data-return-qty="${id}" min="1" max="${left}" step="1" value="1" style="width:80px;" /> <small>of ${left}</small>
               </div>`;
    }
    return `<div class="oo-sb-part" style="display:block;${blocked ? ' opacity:.6;' : ''}">
      <label style="display:flex; gap:10px; align-items:center; cursor:pointer;">
        <input type="checkbox" data-return-line="${id}" ${blocked || (l.needs_serial && !serials.length) ? 'disabled' : ''} />
        <span><b>${escapeHtml(`${Number(l.quantity)} x ${l.description || '-'}`)}</b>
          <small>${l.needs_serial ? 'Serial-tracked · ' : ''}${left} can be returned${credit}${blocked ? ` · ${escapeHtml(blocked)}` : ''}</small></span>
      </label>
      ${extra}
    </div>`;
  }).join('');
}

// [{line_id, quantity, serials}] for the ticked lines.
function returnPickedLines() {
  return Array.from(document.querySelectorAll('#returnLines input[data-return-line]:checked')).map((cb) => {
    const id = cb.dataset.returnLine;
    const line = returnLinesData.find((l) => String(l.line_id) === id) || {};
    if (line.needs_serial) {
      const serials = Array.from(document.querySelectorAll('#returnLines input[data-return-serial]:checked'))
        .filter((s) => s.dataset.returnSerial === id).map((s) => Number(s.value));
      return { line_id: id, quantity: serials.length, serials };
    }
    const qtyInput = Array.from(document.querySelectorAll('#returnLines input[data-return-qty]')).find((q) => q.dataset.returnQty === id);
    return { line_id: id, quantity: Number(qtyInput?.value), serials: [] };
  });
}

function openReturnDialog() {
  if (!openCardOrderId) return;
  returnOrderNo = openCardOrderId;
  returnLinesData = [];
  loadReturnLines(returnOrderNo);
  document.getElementById('returnTitle').textContent = `Order ${returnOrderNo}`;
  document.getElementById('returnNewQty').value = '1';
  document.getElementById('returnReason').value = '';
  document.getElementById('returnResolution').value = 'Exchange';
  document.getElementById('returnSearch').value = '';
  document.getElementById('returnExchangeFields').classList.remove('hidden');
  document.getElementById('returnOptions').innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
  document.getElementById('returnPreview').classList.add('hidden');
  document.getElementById('returnError').classList.add('hidden');
  document.getElementById('returnDialog').classList.remove('hidden');
}

function closeReturnDialog() {
  returnOrderNo = null;
  document.getElementById('returnDialog').classList.add('hidden');
}

async function loadReturnOptions() {
  const box = document.getElementById('returnOptions');
  const query = document.getElementById('returnSearch').value.trim();
  const generation = ++returnSearchGeneration;
  if (!query) {
    box.innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
    return;
  }
  box.innerHTML = '<div class="muted">Loading...</div>';
  // Its own search (sql/supabase_online_order_returns_multi.sql) - Change Item's refuses Store / Production Managers.
  const { data, error } = await supabaseClient.rpc('staff_search_return_items', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_query: query
  });
  if (generation !== returnSearchGeneration || !returnOrderNo) return;
  if (error) {
    box.innerHTML = `<div class="error-text">${escapeHtml(error.message)}</div>`;
    return;
  }
  const options = data?.options || [];
  box.innerHTML = options.length
    ? options.map((v) => `
      <label class="oo-sb-part"><input type="radio" name="returnPick" value="${escapeHtml(v.variation_id)}" />
        <span><b>${escapeHtml(v.label || v.name)}</b>
        <small>${escapeHtml([v.item_code, v.sku].filter(Boolean).join(' · '))}${hidePrices() ? '' : ` · list price ${money(v.price)}`}</small></span></label>`).join('')
    : '<div class="muted">No matching products.</div>';
}

function returnFormArgs(dryRun) {
  const resolution = document.getElementById('returnResolution').value;
  const exchange = resolution === 'Exchange';
  return {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: returnOrderNo,
    p_lines: returnPickedLines(),
    p_reason: document.getElementById('returnReason').value.trim() || null,
    p_resolution: resolution,
    p_new_variation_id: exchange ? document.querySelector('#returnOptions input[name="returnPick"]:checked')?.value || null : null,
    p_new_quantity: exchange ? Number(document.getElementById('returnNewQty').value) : null,
    p_dry_run: dryRun
  };
}

async function refreshReturnPreview() {
  const box = document.getElementById('returnPreview');
  const errorEl = document.getElementById('returnError');
  const args = returnFormArgs(true);
  const generation = ++returnPreviewGeneration;
  errorEl.classList.add('hidden');
  if (!args.p_lines.length || args.p_lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1)
      || (args.p_resolution === 'Exchange' && !args.p_new_variation_id)) {
    box.classList.add('hidden');
    return;
  }
  const { data, error } = await supabaseClient.rpc('staff_create_order_return_multi', args);
  if (generation !== returnPreviewGeneration || !returnOrderNo) return;
  if (error) {
    box.classList.add('hidden');
    errorEl.textContent = returnMissingSetupMessage(error.message);
    errorEl.classList.remove('hidden');
    return;
  }
  const rows = hidePrices() ? [] : [
    `Credit for the returned item${args.p_lines.length > 1 ? 's' : ''}: ${money(data.credit)}`,
    args.p_resolution === 'Exchange' ? `New item: ${money(data.new_total)}` : '',
    Number(data.customer_pays) > 0 ? `<b>Customer pays ${money(data.customer_pays)}</b>` : '',
    Number(data.refund_due) > 0 ? `<b>Refund due ${money(data.refund_due)}</b>` : '',
    !Number(data.customer_pays) && !Number(data.refund_due) ? '<b>No payment or refund</b>' : ''
  ].filter(Boolean);
  const warnings = (data.warnings || []).map((w) => `<div class="error-text">${escapeHtml(w)}</div>`);
  box.innerHTML = rows.map((t) => `<div>${t}</div>`).concat(warnings).join('');
  box.classList.toggle('hidden', !rows.length && !warnings.length);
}

async function saveReturn() {
  const orderNo = returnOrderNo;
  if (!orderNo) return;
  const errorEl = document.getElementById('returnError');
  const showError = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const args = returnFormArgs(false);
  if (!args.p_lines.length) return showError('Tick at least one item being returned.');
  for (const l of args.p_lines) {
    const line = returnLinesData.find((x) => String(x.line_id) === l.line_id) || {};
    if (line.needs_serial && !l.serials.length) return showError(`Tick the serial(s) coming back for ${line.description || 'the serial-tracked item'}.`);
    if (!Number.isInteger(l.quantity) || l.quantity < 1) return showError('Quantity must be a whole number, 1 or more.');
    if (l.quantity > Number(line.returnable)) return showError(`Only ${Number(line.returnable)} of ${line.description || 'that line'} can be returned.`);
  }
  if (!args.p_reason) return showError('A reason is required.');
  if (args.p_resolution === 'Exchange') {
    if (!args.p_new_variation_id) return showError('Pick the item they\'re exchanging it for.');
    if (!Number.isInteger(args.p_new_quantity) || args.p_new_quantity < 1) return showError('New quantity must be a whole number, 1 or more.');
  }
  const btn = document.getElementById('saveReturnBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  const { data, error } = await supabaseClient.rpc('staff_create_order_return_multi', args);
  btn.disabled = false;
  if (error) return showError(returnMissingSetupMessage(error.message));
  closeReturnDialog();
  if (openCardOrderId === orderNo) loadOrderCardReturns(orderNo);
  await refreshCurrentOrders();
  const nos = (data.return_nos || [data.return_no]).join(', ');
  alert(`${nos} saved.${data.replacement_order_id ? `\nReplacement order: ${data.replacement_order_id}` : ''}\nReceive each returned item when it arrives.\nThe customer is NOT messaged.`);
}

function openReturnReceiveDialog(r) {
  returnReceiveCtx = r;
  document.getElementById('returnReceiveTitle').textContent = r.return_no;
  document.getElementById('returnCondition').value = 'Resellable';
  document.getElementById('returnPhotoField').classList.add('hidden');
  document.getElementById('returnPhoto').value = '';
  document.getElementById('returnReceiveNote').value = '';
  document.getElementById('returnReceiveError').classList.add('hidden');
  document.getElementById('returnReceiveDialog').classList.remove('hidden');
}

function closeReturnReceiveDialog() {
  returnReceiveCtx = null;
  document.getElementById('returnReceiveDialog').classList.add('hidden');
}

// Same size and format as the Repair Returns page's photos, which share this bucket.
function compressReturnPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not process the photo.'))), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
    img.src = url;
  });
}

async function uploadReturnPhoto(file) {
  const blob = await compressReturnPhoto(file);
  const { data, error } = await supabaseClient.rpc('staff_create_defect_photo_upload', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_file_name: `return_${(file.name || 'photo').replace(/\.[^.]+$/, '')}.jpg`
  });
  if (error || !data?.[0]) throw new Error(`Could not prepare the photo upload: ${error ? error.message : 'unknown error'}`);
  const { storage_path, upload_token, public_url } = data[0];
  const { error: uploadError } = await supabaseClient.storage.from('defect-photos').uploadToSignedUrl(storage_path, upload_token, blob);
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);
  return { path: storage_path, url: public_url };
}

async function saveReturnReceive() {
  const r = returnReceiveCtx;
  if (!r) return;
  const errorEl = document.getElementById('returnReceiveError');
  const showError = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  const condition = document.getElementById('returnCondition').value;
  const file = document.getElementById('returnPhoto').files?.[0];
  if (condition === 'Defective' && !file) return showError('A photo of the defective item is required.');
  const btn = document.getElementById('saveReturnReceiveBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  try {
    const photo = condition === 'Defective' ? await uploadReturnPhoto(file) : null;
    const { error } = await supabaseClient.rpc('staff_receive_order_return', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_id: r.id,
      p_condition: condition,
      p_note: document.getElementById('returnReceiveNote').value.trim() || null,
      p_photo_path: photo?.path || null,
      p_photo_url: photo?.url || null
    });
    if (error) return showError(error.message);
    closeReturnReceiveDialog();
    if (openCardOrderId) loadOrderCardReturns(openCardOrderId);
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function cancelOrderReturn(r) {
  const group = r.return_group && cardReturns.filter((x) => x.return_group === r.return_group).length > 1 ? r.return_group : null;
  const note = window.prompt(group
    ? `Cancel ${group}? This cancels every item on it (they share one replacement order). Reason (required):`
    : `Cancel ${r.return_no}? Reason (required):`);
  if (note === null) return;
  const { error } = await supabaseClient.rpc('staff_cancel_order_return', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_id: r.id,
    p_note: note.trim()
  });
  if (error) return alert(error.message);
  if (openCardOrderId) loadOrderCardReturns(openCardOrderId);
}

async function recordOrderReturnRefund(r) {
  const method = window.prompt(`Refund ${money(r.refund_due)} on ${r.return_no}.\nThis only records it: send the money yourself.\n\nHow was it refunded? (e.g. GCash, bank transfer)`);
  if (method === null) return;
  const reference = window.prompt('Reference no. (optional):');
  if (reference === null) return;
  const { error } = await supabaseClient.rpc('admin_record_order_return_refund', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_id: r.id,
    p_method: method.trim(),
    p_reference: reference.trim() || null
  });
  if (error) return alert(error.message);
  if (openCardOrderId) loadOrderCardReturns(openCardOrderId);
}

function wireReturnDialogs() {
  document.getElementById('cardReturnBtn').addEventListener('click', openReturnDialog);
  document.getElementById('ocReturnsList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-return-receive],[data-return-cancel],[data-return-refund]');
    if (!btn) return;
    const id = Number(btn.dataset.returnReceive || btn.dataset.returnCancel || btn.dataset.returnRefund);
    const r = cardReturns.find((x) => x.id === id);
    if (!r) return;
    if (btn.dataset.returnReceive) openReturnReceiveDialog(r);
    else if (btn.dataset.returnCancel) cancelOrderReturn(r);
    else recordOrderReturnRefund(r);
  });
  let searchDebounce = null;
  document.getElementById('returnSearch').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(loadReturnOptions, 300);
  });
  document.getElementById('returnResolution').addEventListener('change', (e) => {
    document.getElementById('returnExchangeFields').classList.toggle('hidden', e.target.value !== 'Exchange');
    refreshReturnPreview();
  });
  ['returnNewQty', 'returnOptions'].forEach((id) =>
    document.getElementById(id).addEventListener('change', refreshReturnPreview));
  // Ticking a line shows its quantity / serial picker; any change re-prices the preview.
  document.getElementById('returnLines').addEventListener('change', (e) => {
    const lineCb = e.target.closest('input[data-return-line]');
    if (lineCb) {
      const id = lineCb.dataset.returnLine;
      document.querySelectorAll('#returnLines [data-return-qty-wrap], #returnLines [data-return-serials]').forEach((el) => {
        if ((el.dataset.returnQtyWrap || el.dataset.returnSerials) === id) el.classList.toggle('hidden', !lineCb.checked);
      });
    }
    refreshReturnPreview();
  });
  document.getElementById('saveReturnBtn').addEventListener('click', saveReturn);
  document.getElementById('cancelReturnBtn').addEventListener('click', closeReturnDialog);
  document.getElementById('closeReturnBtn').addEventListener('click', closeReturnDialog);
  document.getElementById('returnCondition').addEventListener('change', (e) => {
    document.getElementById('returnPhotoField').classList.toggle('hidden', e.target.value !== 'Defective');
  });
  document.getElementById('saveReturnReceiveBtn').addEventListener('click', saveReturnReceive);
  document.getElementById('cancelReturnReceiveBtn').addEventListener('click', closeReturnReceiveDialog);
  document.getElementById('closeReturnReceiveBtn').addEventListener('click', closeReturnReceiveDialog);
}

// ---------------------------------------------------------------- Edit order lines (Business Central style)
// Per "can you allow a sales user change the note and details of the order lines.. but add a history who
// last change it" / "can we edit same way the business central do? i need to edit unit price too" /
// "is it possible we edit the quantity too?" - for Super Users and Sales Users, Description, Quantity (before
// To Ship), Unit Price and Note are editable cells in the Lines grid. Each
// cell saves when you leave it (Tab / Enter / click away); Esc puts the saved value back. Pushed to Pancake
// (portal-only orders locally), a price change moves Money to Collect / Balance, and every change is logged
// (sql/supabase_online_order_line_edit.sql). Each line shows who last edited it; History lists every edit
// (incl. Change Item swaps) for everyone - per line, or the whole order via "Edit History" on the Lines
// header. Phone line cards use the Edit dialog instead.
const LINE_EDIT_LOCKED_STATUSES = ['shipped', 'delivered', 'completed', 'received', 'canceled', 'cancelled',
  'returned', 'returning', 'deleted'];
let cardLineEdits = []; // staff_list_online_order_line_edits rows for the open order, newest first
let lineEditCtx = null; // phone Edit dialog: { orderNo, lineId }
let lineEditWired = false;
let lineSaveChain = Promise.resolve(); // saves run one after another (each rebuilds the Pancake order)

function canEditOnlineOrderLineText(o) {
  return !!(currentSession?.isSuperUser || currentSession?.isSalesUser) && !isMakerFocus() && !!o
    && !o.walkin_stage && !LINE_EDIT_LOCKED_STATUSES.includes((o.status || '').trim().toLowerCase());
}

// Quantity also locks at To Ship - stock and serials are taken from then on (the server re-checks).
// Per "let my sales manager change the quantity.. but with change log": a Sales Manager / Super User can
// still change it AT To Ship (not a SET / serial item, not below what was released - the server checks,
// sql/supabase_online_order_line_qty_to_ship_sales_manager.sql). Every change lands in Edit History.
const LINE_QTY_LOCKED_STATUSES = ['to ship', 'packing', 'packed', 'in-transit', 'pending transfer'];
function canEditOnlineOrderLineQty(o) {
  if (!canEditOnlineOrderLineText(o)) return false;
  const status = (o.status || '').trim().toLowerCase();
  if (status === 'to ship') return !!(currentSession?.isSuperUser || (currentSession?.staffRoles || []).includes('SalesManager'));
  return !LINE_QTY_LOCKED_STATUSES.includes(status);
}

function lineEditsFor(lineId) {
  return cardLineEdits.filter((e) => String(e.line_no) === String(lineId));
}

// "Edited by Maria · 10/18/2026, 2:05 PM" + History (and Edit on the phone cards), under the line.
function lineEditInfoHtml(l, canEdit, withEditButton) {
  if (!l.line_id) return '';
  const last = lineEditsFor(l.line_id)[0];
  const parts = [];
  if (last) parts.push(`<span class="oc-line-edited" title="Last change: ${escapeHtml(last.field)}">Edited by ${escapeHtml(last.changed_by_name || last.changed_by)} · ${escapeHtml(new Date(last.changed_at_utc).toLocaleString())}</span>`);
  if (canEdit && withEditButton) parts.push(`<button type="button" class="bc-link" data-edit-line="${escapeHtml(String(l.line_id))}" title="Edit this line">Edit</button>`);
  if (last) parts.push(`<button type="button" class="bc-link" data-line-history="${escapeHtml(String(l.line_id))}">History</button>`);
  return parts.length ? `<div class="oc-line-edit-info">${parts.join(' ')}</div>` : '';
}

function lineQtyText(v) {
  return v === null || v === undefined || v === '' ? '' : String(Number(v));
}

function linePriceText(v) {
  return v === null || v === undefined || v === '' ? '' : (Number(v) || 0).toFixed(2);
}

// An editable grid cell (Description / Unit Price / Note).
function lineInputHtml(l, field) {
  const attrs = `class="oc-line-input${field === 'price' || field === 'quantity' ? ' num' : ''}" data-line-id="${escapeHtml(String(l.line_id))}" data-line-field="${field}"`;
  if (field === 'note') return `<textarea ${attrs} rows="2" maxlength="2000">${escapeHtml(l.note || '')}</textarea>`;
  if (field === 'price') return `<input type="number" step="0.01" min="0" ${attrs} value="${escapeHtml(linePriceText(l.price))}" />`;
  if (field === 'quantity') return `<input type="number" step="any" min="0" ${attrs} value="${escapeHtml(lineQtyText(l.quantity))}" />`;
  return `<input type="text" maxlength="500" ${attrs} value="${escapeHtml(l.description || '')}" />`;
}

function savedLineValue(l, field) {
  if (field === 'price') return linePriceText(l.price);
  if (field === 'quantity') return lineQtyText(l.quantity);
  return l[field] || '';
}

async function loadOrderCardLineEdits(orderId) {
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_line_edits', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  if (error) {
    // Quietly nothing until supabase_online_order_line_edit.sql is run.
    console.warn('staff_list_online_order_line_edits:', error.message);
    return [];
  }
  return data || [];
}

// Re-render the Lines grid without losing the cell being typed in (its unsaved text and caret stay).
function rerenderOrderCardLinesKeepFocus() {
  const active = document.activeElement;
  const keep = active?.matches?.('.oc-line-input')
    ? { lineId: active.dataset.lineId, field: active.dataset.lineField, value: active.value,
        start: active.selectionStart, end: active.selectionEnd }
    : null;
  renderOrderCardLines();
  if (!keep) return;
  const el = document.querySelector(`#orderCardLinesBody .oc-line-input[data-line-id="${CSS.escape(keep.lineId)}"][data-line-field="${keep.field}"]`);
  if (!el) return;
  el.value = keep.value;
  el.focus();
  try { el.setSelectionRange(keep.start, keep.end); } catch { /* number inputs have no caret API */ }
}

// Save one or more fields of a line ({ description?, note?, price?, quantity? }); the other fields are sent as saved.
// Returns true when saved (or nothing changed), false on an error (already shown).
async function saveOrderLine(lineId, patch) {
  const orderNo = openCardOrderId;
  const l = cardLines.find((x) => String(x.line_id) === String(lineId));
  if (!l || !orderNo) return false;
  const hasPrice = Object.prototype.hasOwnProperty.call(patch, 'price');
  const hasQty = Object.prototype.hasOwnProperty.call(patch, 'quantity');
  const { data, error } = await supabaseClient.rpc('staff_edit_online_order_line', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderNo),
    p_line_id: String(lineId),
    p_description: patch.description ?? l.description ?? '',
    p_note: patch.note ?? l.note ?? '',
    p_price: hasPrice ? Number(patch.price) : null,
    p_quantity: hasQty ? Number(patch.quantity) : null
  });
  if (error) {
    if (/Nothing changed/i.test(error.message)) return true;
    alert(`Could not save the line:\n${error.message}${/function|schema cache/i.test(error.message) ? '\n\nRun sql/supabase_online_order_line_edit.sql.' : ''}`);
    return false;
  }
  if (openCardOrderId !== orderNo) return true;

  if (patch.description !== undefined && data?.description_kept !== false) l.description = patch.description.trim() || l.description;
  if (patch.note !== undefined) l.note = patch.note.trim();
  if (hasPrice && data?.price_kept !== false) l.price = Math.round(Number(patch.price) * 100) / 100;
  if (hasQty) l.quantity = Number(patch.quantity);
  if (hasPrice || hasQty) {
    l.gross_amount = (Number(l.price) || 0) * (Number(l.quantity) || 0);
    if (l.net_amount !== null && l.net_amount !== undefined && l.net_amount !== '') l.net_amount = l.gross_amount - (Number(l.discount) || 0);
  }
  cardLineEdits = await loadOrderCardLineEdits(orderNo);
  if (openCardOrderId !== orderNo) return true;
  rerenderOrderCardLinesKeepFocus();
  if (data?.note_changed) loadOrderCardGlassTanks(); // the glass cut reads the spec note
  renderLinesHistoryButton();
  if (data?.quantity_changed) loadOrderCardStock(orderNo); // Stock FactBox shows the new quantity
  if (Number(data?.money_delta)) refreshCurrentOrders(); // Money to Collect / Balance moved with price / qty

  const notes = [];
  if (data?.description_changed && data?.description_kept === false) notes.push('This product kept its own name, so the Description did not change - put the detail in the Note instead.');
  if (data?.price_changed && data?.price_kept === false) notes.push('This product kept its own price, so the Unit Price did not change - change the price on Item Setup.');
  if (data?.resynced === false) notes.push('The change is saved, but the portal could not re-read the order yet - Refresh in a minute.');
  if (notes.length) alert(notes.join('\n\n'));
  return true;
}

function queueLineSave(fn) {
  lineSaveChain = lineSaveChain.then(fn, fn);
  return lineSaveChain;
}

// A grid cell lost focus with a new value: validate, save, then show the saved value either way.
function onLineCellChange(el) {
  const lineId = el.dataset.lineId;
  const field = el.dataset.lineField;
  const l = cardLines.find((x) => String(x.line_id) === String(lineId));
  if (!l) return;
  const value = el.value;
  if (value.trim() === savedLineValue(l, field).trim()) return;
  if (field === 'price' && (value.trim() === '' || !(Number(value) >= 0))) {
    alert('Unit Price must be a number, 0 or more.');
    el.value = savedLineValue(l, field);
    return;
  }
  if (field === 'quantity' && !(Number(value) > 0)) {
    alert('Quantity must be more than 0.');
    el.value = savedLineValue(l, field);
    return;
  }
  if (field === 'description' && !value.trim()) {
    el.value = savedLineValue(l, field); // a line always has a Description
    return;
  }
  el.classList.add('is-saving');
  queueLineSave(async () => {
    const ok = await saveOrderLine(lineId, { [field]: value });
    const cell = document.querySelector(`#orderCardLinesBody .oc-line-input[data-line-id="${CSS.escape(String(lineId))}"][data-line-field="${field}"]`);
    if (!cell) return;
    cell.classList.remove('is-saving');
    if (!ok && document.activeElement !== cell) cell.value = savedLineValue(l, field);
  });
}

function onLineCellKeydown(e) {
  const el = e.target;
  if (!el.matches('.oc-line-input')) return;
  if (e.key === 'Escape') {
    const l = cardLines.find((x) => String(x.line_id) === String(el.dataset.lineId));
    if (l) el.value = savedLineValue(l, el.dataset.lineField);
    el.blur();
    e.preventDefault();
    e.stopPropagation(); // don't close the order card
  } else if (e.key === 'Enter' && !e.shiftKey) {
    // Like BC: Enter commits and moves to the next editable cell (Shift+Enter = new line in a Note).
    e.preventDefault();
    const cells = [...document.querySelectorAll('#orderCardLinesBody .oc-line-input')];
    const next = cells[cells.indexOf(el) + 1];
    if (next) next.focus(); else el.blur();
  }
}

// ---- Phone line cards: Edit dialog (Description / Unit Price / Note) and History (read-only).
// "Edit History" on the Lines header - every line's edits on this order, shown once there are any.
function renderLinesHistoryButton() {
  const btn = document.getElementById('ocLinesHistoryBtn');
  if (!btn) return;
  btn.textContent = `Edit History (${cardLineEdits.length})`;
  btn.classList.toggle('hidden', !cardLineEdits.length);
}

function lineLabel(lineId) {
  const l = cardLines.find((x) => String(x.line_id) === String(lineId));
  return l ? (l.item_code || l.product_display_id || l.description || `Line ${lineId}`) : `Line ${lineId} (removed)`;
}

// lineId null = the whole order's history (read-only, with a Line column).
function openLineEditDialog(lineId, readOnly) {
  if (!openCardOrderId) return;
  const whole = lineId === null;
  const l = whole ? null : cardLines.find((x) => String(x.line_id) === String(lineId));
  if (!whole && !l) return;
  const o = findFlatOrder(openCardOrderId);
  const editable = !whole && !readOnly && canEditOnlineOrderLineText(o);
  lineEditCtx = whole ? null : { orderNo: openCardOrderId, lineId: l.line_id };
  document.getElementById('lineEditTitle').textContent = whole
    ? `Order ${openCardOrderId} · all lines`
    : `Order ${openCardOrderId} · ${l.item_code || l.product_display_id || 'Line'}`;
  document.getElementById('lineEditFields').classList.toggle('hidden', !editable);
  document.getElementById('saveLineEditBtn').classList.toggle('hidden', !editable);
  document.getElementById('lineEditError').classList.add('hidden');
  const edits = whole ? cardLineEdits : lineEditsFor(l.line_id);
  document.getElementById('lineEditHistory').innerHTML = edits.length
    ? `<table class="bc-grid"><thead><tr><th>When</th><th>Who</th>${whole ? '<th>Line</th>' : ''}<th>Field</th><th>Was</th><th>Now</th></tr></thead><tbody>${edits.map((e) => `
        <tr><td>${escapeHtml(new Date(e.changed_at_utc).toLocaleString())}</td>
          <td>${escapeHtml(e.changed_by_name || e.changed_by)}</td>${whole ? `<td>${escapeHtml(lineLabel(e.line_no))}</td>` : ''}<td>${escapeHtml(e.field)}</td>
          <td style="white-space:normal;">${escapeHtml(e.old_value || '-')}</td>
          <td style="white-space:normal;">${escapeHtml(e.new_value || '-')}</td></tr>`).join('')}</tbody></table>`
    : '<div class="muted">No edits yet.</div>';
  document.getElementById('lineEditDialog').classList.remove('hidden');
  if (!editable) return;
  const qtyEl = document.getElementById('lineEditQty');
  qtyEl.value = lineQtyText(l.quantity);
  qtyEl.disabled = !canEditOnlineOrderLineQty(o);
  qtyEl.title = qtyEl.disabled ? 'The quantity can only be changed before To Ship (a Sales Manager can also change it at To Ship)' : '';
  document.getElementById('lineEditDescription').value = l.description || '';
  document.getElementById('lineEditPrice').value = linePriceText(l.price);
  document.getElementById('lineEditPriceField').classList.toggle('hidden', hidePrices());
  document.getElementById('lineEditNote').value = l.note || '';
}

function closeLineEditDialog() {
  lineEditCtx = null;
  document.getElementById('lineEditDialog').classList.add('hidden');
}

async function saveLineEditDialog() {
  const ctx = lineEditCtx;
  if (!ctx) return;
  const errorEl = document.getElementById('lineEditError');
  const patch = {
    description: document.getElementById('lineEditDescription').value,
    note: document.getElementById('lineEditNote').value
  };
  if (!hidePrices()) {
    const price = document.getElementById('lineEditPrice').value.trim();
    if (price === '' || !(Number(price) >= 0)) {
      errorEl.textContent = 'Unit Price must be a number, 0 or more.';
      errorEl.classList.remove('hidden');
      return;
    }
    patch.price = price;
  }
  const qtyEl = document.getElementById('lineEditQty');
  if (!qtyEl.disabled) {
    if (!(Number(qtyEl.value) > 0)) {
      errorEl.textContent = 'Quantity must be more than 0.';
      errorEl.classList.remove('hidden');
      return;
    }
    patch.quantity = qtyEl.value;
  }
  const btn = document.getElementById('saveLineEditBtn');
  btn.disabled = true;
  errorEl.classList.add('hidden');
  const ok = await queueLineSave(() => saveOrderLine(ctx.lineId, patch));
  btn.disabled = false;
  if (ok) closeLineEditDialog();
}

function wireLineEditDialog() {
  if (lineEditWired) return;
  lineEditWired = true;
  const onClick = (e) => {
    const edit = e.target.closest('[data-edit-line]');
    if (edit) return openLineEditDialog(edit.dataset.editLine, false);
    const hist = e.target.closest('[data-line-history]');
    if (hist) openLineEditDialog(hist.dataset.lineHistory, true);
  };
  const body = document.getElementById('orderCardLinesBody');
  body.addEventListener('click', onClick);
  body.addEventListener('change', (e) => { if (e.target.matches('.oc-line-input')) onLineCellChange(e.target); });
  body.addEventListener('keydown', onLineCellKeydown);
  document.getElementById('orderCardLineCards').addEventListener('click', onClick); // phone line cards
  document.getElementById('ocLinesHistoryBtn').addEventListener('click', () => openLineEditDialog(null, true));
  document.getElementById('saveLineEditBtn').addEventListener('click', saveLineEditDialog);
  document.getElementById('cancelLineEditBtn').addEventListener('click', closeLineEditDialog);
  document.getElementById('closeLineEditBtn').addEventListener('click', closeLineEditDialog);
}

// Walk-in POS description - per "in the walk-in orders can you sync over the descriptions from local
// pos to the portal". The POS sends the receipt's description as the Pancake order note
// (CreateInstoreOnlineOrder, OnlinefunctionsEvents.cs):
//   "<ReceiptNo> - Customer: X | Order: <description> | Details: a || b | Cashier: Y | POS Discount: n"
// Split into labelled rows; money parts are dropped for accounts that don't see prices.
const POS_DESC_MONEY_KEYS = ['pos discount', 'cardfee', 'discount type'];
// Online (non walk-in) orders can come from the local POS too - per "in the online orders can we show
// the POS Description too". Those are recognised by the POS note shape (receipt no. + "Customer:" /
// "Cashier:" parts), so a hand-typed Pancake note on a regular online order isn't shown as one.
function isPosNote(note) {
  const text = String(note || '').trim();
  return /^\S+\s+-\s+Customer:/i.test(text) || /\|\s*Cashier:/i.test(text);
}
function parsePosDescription(note) {
  const rows = [];
  String(note || '').split(/\s\|\s/).forEach((part, i) => {
    let text = part.trim();
    if (!text) return;
    if (i === 0) {
      const receipt = text.match(/^(\S+)\s+-\s+(.*)$/);
      if (receipt) { rows.push({ label: 'Receipt', value: receipt[1] }); text = receipt[2].trim(); }
    }
    const kv = text.match(/^([A-Za-z][A-Za-z ]{0,20}):\s*(.*)$/);
    if (!kv) { rows.push({ label: '', value: text }); return; }
    const key = kv[1].trim();
    if (hidePrices() && POS_DESC_MONEY_KEYS.includes(key.toLowerCase())) return;
    if (!kv[2].trim()) return;
    rows.push({ label: key === 'Order' ? 'Description' : key, value: kv[2].trim() });
  });
  return rows;
}

function renderPosDescription(o, note) {
  const box = document.getElementById('ocPosDescription');
  const rows = o && (o.received_at_shop || isPosNote(note)) ? parsePosDescription(note) : [];
  box.classList.toggle('hidden', !rows.length);
  if (!rows.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="oc-pos-desc-head">POS Description</div>` + rows.map((r) => {
    // Details lists the sold items, separated by "||" - one per line.
    const value = r.label === 'Details'
      ? r.value.split(/\s*\|\|\s*/).filter(Boolean).map((d) => `<div>${escapeHtml(d)}</div>`).join('')
      : escapeHtml(r.value);
    return `<div class="oc-pos-desc-row"><span>${escapeHtml(r.label)}</span><div>${value}</div></div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Glass Cut section - per "where is the glass cut sitting again? can we add it on the online
// order?" / "my goal is to see the glass cut then directly order the glass to the supplier as PO".
// Before this the cut list only lived on glass-cut-list.html, reachable from the 10mm/12mm badge.
// Now every custom aquarium line (any thickness) gets its cut list drawn right on the card, and
// Create Purchase Order hands ALL of them to the New PO as one note listing every cut size.
//
// "Custom aquarium line" uses the same custom + aquarium text match as the SQL production roles
// (_online_order_production_roles in supabase_online_order_production_done.sql). Tank dimensions
// come from the line's spec note, same parse as glass-cut-list.html (GlassCutList.parseAquariumLineSpec).
const OC_GLASS_OPTIONS = ['3mm', '5mm', '6mm', '8mm', '10mm', '12mm', '15mm', '19mm'];
const OC_GLASS_SHEET_KEY = 'onlineOrders.glassSheetSize';
let cardGlassTanks = [];

function isCustomAquariumLine(l) {
  const text = `${l.description || ''} ${l.item_code || ''} ${l.product_display_id || ''}`;
  return /custom/i.test(text) && /aquarium/i.test(`${l.description || ''} ${l.item_code || ''}`);
}

function lineGlassSpec(l) {
  return GlassCutList.parseAquariumLineSpec(l.note || '') ||
    GlassCutList.parseAquariumLineSpec(`${l.description || ''} ${l.item_code || ''}`);
}

// Per "can you show this too in the 12mm and 10mm glass": a 10mm / 12mm tank line (e.g.
// "STANDARD-150G (60×24×24in, 12MM GLASS)") gets a cut list without being custom - when the line
// says 10mm/12mm (or the order has the 10mm/12mm badge), it reads as a tank size, and it isn't a
// stand / top cover.
function isThickGlassTankLine(l, order) {
  const text = `${l.description || ''} ${l.note || ''} ${l.item_code || ''} ${l.product_display_id || ''}`;
  if (/(stand(?!ard)|top[\s_-]*cover)/i.test(`${l.description || ''} ${l.item_code || ''}`)) return false;
  const thick = /(10|12)mm/i.test(text.replace(/\s+/g, ''))
    || /^(10|12)mm$/i.test(String(order?.glass_thickness || '').replace(/\s+/g, ''));
  return thick && !!lineGlassSpec(l);
}

function loadOrderCardGlassTanks() {
  const order = findFlatOrder(openCardOrderId);
  cardGlassTanks = cardLines.filter((l) => isCustomAquariumLine(l) || isThickGlassTankLine(l, order)).map((line) => {
    const spec = lineGlassSpec(line);
    // Falls back to the order's flagged thickness (the 10mm/12mm badge) when the note doesn't say.
    const glass = (spec && spec.glass) || findFlatOrder(openCardOrderId)?.glass_thickness || '10mm';
    return { line, spec, glass: String(glass).toLowerCase().replace(/\s+/g, '') };
  });
  renderOrderCardGlassCut();
}

function ocGlassSheetSize() {
  return {
    sheetWidth: Number(document.getElementById('ocGlassSheetW').value) || 0,
    sheetHeight: Number(document.getElementById('ocGlassSheetH').value) || 0
  };
}

function ocGlassTankOptions(tank) {
  return {
    length: tank.spec.length,
    width: tank.spec.width,
    height: tank.spec.height,
    glass: tank.glass,
    quantity: Number(tank.line.quantity) || 1,
    ...ocGlassSheetSize()
  };
}

function renderOrderCardGlassCut() {
  const tab = document.getElementById('orderCardGlassTab');
  tab.classList.toggle('hidden', cardGlassTanks.length === 0);
  if (cardGlassTanks.length === 0) return;

  const f = GlassCutList.formatInches;
  const orderId = openCardOrderId;
  const canPo = typeof canOpenPortalPage !== 'function' || canOpenPortalPage(currentSession, 'purchase-orders.html');
  const canFull = typeof canOpenPortalPage !== 'function' || canOpenPortalPage(currentSession, 'glass-cut-list.html');
  document.getElementById('ocGlassPoBtn').classList.toggle('hidden', !canPo);
  const fullLink = document.getElementById('ocGlassFullLink');
  fullLink.classList.toggle('hidden', !canFull);
  fullLink.href = `glass-cut-list.html?order=${encodeURIComponent(orderId)}`;

  let totalSheets = 0;
  let blocked = false;
  document.getElementById('ocGlassTanks').innerHTML = cardGlassTanks.map((tank, i) => {
    const title = escapeHtml(tank.line.note || tank.line.description || tank.line.item_code || `Line ${i + 1}`);
    if (!tank.spec) {
      blocked = true;
      return `<div class="oc-glass-tank"><div class="oc-glass-tank-head"><strong>${title}</strong></div>
        <p class="muted" style="margin:0;">Couldn't read the tank size from this line's note${canFull ? ' - use Open Full Cut List to enter it by hand' : ''}.</p></div>`;
    }

    const glassOptions = OC_GLASS_OPTIONS.includes(tank.glass) ? OC_GLASS_OPTIONS : [tank.glass, ...OC_GLASS_OPTIONS];
    const opts = ocGlassTankOptions(tank);
    const result = GlassCutList.buildCutList(opts);
    totalSheets += result.sheets.length;
    const qtyNote = opts.quantity > 1 ? ` &middot; ${opts.quantity} tanks` : '';
    const head = `<div class="oc-glass-tank-head">
        <strong>${title}</strong>
        <span class="muted">Tank ${f(opts.length)}" x ${f(opts.width)}" x ${f(opts.height)}"${qtyNote}</span>
        <select class="oc-glass-thickness" data-tank-index="${i}" title="Glass thickness">
          ${glassOptions.map((g) => `<option value="${escapeHtml(g)}"${g === tank.glass ? ' selected' : ''}>${escapeHtml(g)}</option>`).join('')}
        </select>
      </div>`;
    const panels = `<table class="oc-glass-panels"><thead><tr><th>Panel</th><th>Cut size</th><th>Qty</th></tr></thead><tbody>
        ${result.panels.map((p) => `<tr><td>${escapeHtml(p.name)}</td><td><strong>${f(p.width)}" x ${f(p.height)}"</strong></td><td>${p.qty}</td></tr>`).join('')}
      </tbody></table>`;

    if (result.oversized.length > 0) {
      blocked = true;
      return `<div class="oc-glass-tank">${head}${panels}<p class="error-text" style="margin:0;">These panels don't fit a ${f(opts.sheetWidth)}" x ${f(opts.sheetHeight)}" sheet even rotated: ${escapeHtml(result.oversized.map((p) => p.label).join(', '))}. Use a bigger stock sheet size above.</p></div>`;
    }

    const sheets = result.sheets.map((sheet, s) =>
      GlassCutList.renderSheetSvg(sheet, { caption: `Sheet ${s + 1} of ${result.sheets.length} - ${opts.glass}` })
    ).join('');
    return `<div class="oc-glass-tank">${head}${panels}<div class="oc-glass-sheets">${sheets}</div></div>`;
  }).join('');

  const poBtn = document.getElementById('ocGlassPoBtn');
  poBtn.disabled = blocked;
  poBtn.title = blocked ? 'Fix the tank(s) above first - one has no readable size or doesn\'t fit the stock sheet.' : 'Open a New Purchase Order with every cut size above in its Notes';
  document.getElementById('orderCardGlassSummary').textContent =
    `${cardGlassTanks.length} custom aquarium line(s) · ${totalSheets} stock sheet(s)`;
}

// Same sessionStorage handoff as glass-cut-list.html's Create Purchase Order button -
// purchase-orders.html opens the New PO with this in Notes. Vendor / glass item / warehouse are
// still picked there, as on the full page.
function handleOrderCardGlassPo() {
  const tanks = cardGlassTanks.filter((t) => t.spec).map((tank) => {
    const options = ocGlassTankOptions(tank);
    return { options, result: GlassCutList.buildCutList(options) };
  });
  if (tanks.length === 0) return;
  sessionStorage.setItem('pendingGlassPoNotes', GlassCutList.buildPoNotes(openCardOrderId, tanks));
  window.location.href = 'purchase-orders.html';
}

function wireOrderCardGlassCut() {
  // Stock sheet size is remembered per browser - it's the supplier's sheet, not per order.
  try {
    const saved = JSON.parse(localStorage.getItem(OC_GLASS_SHEET_KEY) || 'null');
    if (saved && saved.w > 0 && saved.h > 0) {
      document.getElementById('ocGlassSheetW').value = saved.w;
      document.getElementById('ocGlassSheetH').value = saved.h;
    }
  } catch (e) { /* storage unavailable - keep the defaults */ }

  ['ocGlassSheetW', 'ocGlassSheetH'].forEach((id) => document.getElementById(id).addEventListener('input', () => {
    const { sheetWidth, sheetHeight } = ocGlassSheetSize();
    try { localStorage.setItem(OC_GLASS_SHEET_KEY, JSON.stringify({ w: sheetWidth, h: sheetHeight })); } catch (e) { /* ignore */ }
    renderOrderCardGlassCut();
  }));
  document.getElementById('ocGlassTanks').addEventListener('change', (event) => {
    const select = event.target.closest('.oc-glass-thickness');
    if (!select) return;
    cardGlassTanks[Number(select.dataset.tankIndex)].glass = select.value;
    renderOrderCardGlassCut();
  });
  document.getElementById('ocGlassPoBtn').addEventListener('click', handleOrderCardGlassPo);
}

async function loadOrderCardAttachments(orderId, rerender = true) {
  const { data, error } = await supabaseClient.rpc('admin_list_online_order_line_attachments', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (String(orderId) !== String(openCardOrderId)) return;
  cardAttachmentsByLineId = {};
  (error ? [] : data || []).forEach((a) => {
    (cardAttachmentsByLineId[a.line_id] = cardAttachmentsByLineId[a.line_id] || []).push(a);
  });
  if (rerender && cardLines.length) renderOrderCardLines();
}

async function uploadOrderCardAttachment(orderId, lineId, file, triggerEl) {
  if (triggerEl) { triggerEl.disabled = true; triggerEl.textContent = 'Uploading...'; }

  try {
    // Videos are shrunk first (js/videoCompress.js, supabase_online_order_line_attachment_videos.sql);
    // the original goes up only when the browser can't compress it and it already fits.
    if (isVideoFile(file)) {
      if (triggerEl) triggerEl.textContent = 'Compressing video...';
      let small = null;
      try {
        small = await compressVideoFile(file, (p) => {
          if (triggerEl) triggerEl.textContent = `Compressing video ${Math.round(p * 100)}%...`;
        });
      } catch (err) {
        alert(err.message);
        return;
      }
      if (small && small.size < file.size) file = small;
      if (file.size > CARD_MAX_VIDEO_BYTES) {
        alert(`That video is still ${(file.size / 1048576).toFixed(1)} MB after compressing - max 25 MB. Please record a shorter clip.`);
        return;
      }
      if (triggerEl) triggerEl.textContent = 'Uploading...';
    } else if (file.size > CARD_MAX_ATTACHMENT_BYTES) {
      alert('That file is too large - max 10 MB.');
      return;
    }

    const { data: uploadRows, error: signError } = await supabaseClient.rpc('admin_create_online_order_line_attachment_upload', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId,
      p_line_id: lineId,
      p_file_name: file.name
    });
    const uploadInfo = uploadRows && uploadRows[0];
    if (signError || !uploadInfo) {
      alert(`Could not start upload: ${signError ? signError.message : 'unknown error'}`);
      return;
    }

    const { error: uploadError } = await supabaseClient.storage
      .from(CARD_ATTACHMENTS_BUCKET)
      .uploadToSignedUrl(uploadInfo.storage_path, uploadInfo.upload_token, file);
    if (uploadError) {
      alert(`Upload failed: ${uploadError.message}`);
      return;
    }

    const { error: recordError } = await supabaseClient.rpc('admin_record_online_order_line_attachment', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_order_id: orderId,
      p_line_id: lineId,
      p_file_name: file.name,
      p_storage_path: uploadInfo.storage_path,
      p_public_url: uploadInfo.public_url
    });
    if (recordError) {
      alert(`File uploaded, but could not save it against this line: ${recordError.message}`);
      return;
    }
  } finally {
    if (triggerEl && triggerEl.isConnected) { triggerEl.disabled = false; triggerEl.textContent = '+ Attach'; }
  }

  await loadOrderCardAttachments(orderId);
}

async function removeOrderCardAttachment(attachmentId) {
  if (!confirm('Remove this attachment?')) return;
  const { error } = await supabaseClient.rpc('admin_delete_online_order_line_attachment', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_attachment_id: attachmentId
  });
  if (error) {
    alert(`Could not remove attachment: ${error.message}`);
    return;
  }
  if (openCardOrderId) await loadOrderCardAttachments(openCardOrderId);
}

function cardStatusPhotoHtml(p) {
  const takenAt = p.uploaded_at_utc ? new Date(p.uploaded_at_utc).toLocaleString() : '';
  return `
    <div class="status-photo-card" data-photo-id="${escapeHtml(p.photo_id)}">
      <a href="${escapeHtml(p.public_url)}" target="_blank" rel="noopener">
        <img src="${escapeHtml(p.public_url)}" class="status-photo-thumb" alt="Status update photo" />
      </a>
      <button type="button" class="status-photo-remove-btn" data-photo-id="${escapeHtml(p.photo_id)}" title="Remove photo">&times;</button>
      <div class="status-photo-meta">
        <div>${escapeHtml(p.status)} - ${takenAt}</div>
        ${p.sent_to_customer == null
          ? '<div class="muted">Proof photo</div>'
          : `<div class="${p.sent_to_customer ? '' : 'error-text'}" title="${escapeHtml(p.send_error)}">${p.sent_to_customer ? 'Sent to customer' : 'Not sent to customer'}</div>`}
        <div class="muted">by ${escapeHtml(p.uploaded_by)}</div>
      </div>
    </div>`;
}

async function loadOrderCardStatusPhotos(orderId) {
  const { data, error } = await supabaseClient.rpc('admin_list_online_order_status_photos', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (String(orderId) !== String(openCardOrderId)) return;
  renderOrderCardPhotos(error ? [] : data || []);
}

// Photos FactBox on the right of the card - always shown (BC keeps its FactBoxes visible), with an
// empty note when the order has none.
function renderOrderCardPhotos(photos) {
  document.getElementById('orderCardPhotosList').innerHTML = photos.map(cardStatusPhotoHtml).join('');
  document.getElementById('orderCardPhotosEmpty').classList.toggle('hidden', photos.length > 0);
  document.getElementById('orderCardPhotosCount').textContent = photos.length ? `(${photos.length})` : '';
}

async function removeOrderCardStatusPhoto(photoId) {
  if (!confirm('Remove this photo? This cannot be undone.')) return;
  const { error } = await supabaseClient.rpc('admin_delete_online_order_status_photo', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_photo_id: photoId
  });
  if (error) {
    alert(`Could not remove photo: ${error.message}`);
    return;
  }
  if (openCardOrderId) await loadOrderCardStatusPhotos(openCardOrderId);
}

function wireOrderCardAttachments() {
  const fileInput = document.getElementById('cardAttachmentFileInput');
  let pendingTrigger = null;

  const onLinesClick = (event) => {
    const attachBtn = event.target.closest('.card-attach-btn');
    if (attachBtn) {
      cardPendingUploadLineId = attachBtn.dataset.lineId;
      pendingTrigger = attachBtn;
      fileInput.click();
      return;
    }
    const removeBtn = event.target.closest('.attachment-remove-btn');
    if (removeBtn) removeOrderCardAttachment(removeBtn.dataset.attachmentId);
  };
  document.getElementById('orderCardLinesBody').addEventListener('click', onLinesClick);
  document.getElementById('orderCardLineCards').addEventListener('click', onLinesClick);

  fileInput.addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = ''; // allow re-selecting the same file later
    const lineId = cardPendingUploadLineId;
    cardPendingUploadLineId = null;
    if (!file || !lineId || !openCardOrderId) return;
    await uploadOrderCardAttachment(openCardOrderId, lineId, file, pendingTrigger);
  });

  document.getElementById('orderCardPhotosList').addEventListener('click', (event) => {
    const removeBtn = event.target.closest('.status-photo-remove-btn');
    if (removeBtn) removeOrderCardStatusPhoto(removeBtn.dataset.photoId);
  });
}

function openOrderCard(orderId) {
  const o = findFlatOrder(orderId);
  if (!o) return;
  openCardOrderId = String(o.order_id);
  document.getElementById('orderCardModal').classList.toggle('maker-focus', isMakerFocus());
  // Makers can't change the glass stock sheet size - it's set by the Production Manager / office.
  ['ocGlassSheetW', 'ocGlassSheetH'].forEach((id) => {
    const input = document.getElementById(id);
    input.readOnly = isMakerFocus();
    input.title = isMakerFocus() ? 'Stock sheet size is set by the Production Manager' : '';
  });
  document.querySelectorAll('#orderCardModal .oc-price').forEach((th) => th.classList.toggle('hidden', hidePrices()));
  fillOrderCardHeader(o);
  document.getElementById('orderCardModal').classList.remove('hidden');
  loadOrderCardLines(openCardOrderId);
  if (!hidePrices()) loadOrderCardPaymentMethods(openCardOrderId);
  renderOrderCardAoPayments(o);
  loadOrderCardReworkHistory(openCardOrderId);
  loadOrderCardReleaseHistory(openCardOrderId);
  loadOrderCardConversation(o);
}

// Payment FastTab's "Paid Via": which method(s) the Amount Paid came in through (Cash, GCASH, BDO...),
// read live from the Pancake order's cash + bank_payments (supabase_online_order_payment_methods.sql).
async function loadOrderCardPaymentMethods(orderId) {
  const el = document.getElementById('ocPaidVia');
  el.textContent = 'Loading...';
  const { data, error } = await supabaseClient.rpc('admin_get_online_order_payment_methods', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: orderId
  });
  if (openCardOrderId !== String(orderId)) return;
  if (error) {
    el.textContent = 'Could not load';
    return;
  }
  const rows = data || [];
  if (!rows.length) {
    el.textContent = Number(findFlatOrder(orderId)?.amount_paid) > 0 ? 'Method not recorded' : 'No payment yet';
    return;
  }
  // method is the Payment Methods name (supabase_payment_methods_master.sql), or "Unnamed (cbe9ddfa)"
  // until a super user names that code on payment-methods.html.
  el.innerHTML = rows.map((r) => `<div title="${escapeHtml(r.code || '')}">${escapeHtml(r.method)}: ${money(r.amount)}</div>`).join('');
}

// Super-user-only "Delete Order" (cleanup of junk/test orders) - admin_delete_online_order in
// supabase_online_order_admin_delete.sql. The RPC puts back any stock and serials the order took, and
// remembers the ID so the POS / Pancake sync can't push it back.
async function deleteOnlineOrder(orderId, btn) {
  if (!currentSession?.isSuperUser) {
    alert('Only super users can delete orders.');
    return;
  }
  const o = findFlatOrder(orderId);
  const label = `#${orderId}${o?.customer_name ? ' (' + o.customer_name + ')' : ''}`;
  if (!confirm(`Permanently delete order ${label} from the portal?\n\nThis is for cleaning up junk/test orders only - its lines, payments, photos and history are removed too, and the sync won't bring it back. Any stock it took goes back to inventory and its serials return to In Stock. This cannot be undone.`)) return;
  if (prompt(`Type the order number (${orderId}) to confirm:`)?.trim() !== String(orderId)) {
    alert('Order number did not match - nothing deleted.');
    return;
  }
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('admin_delete_online_order', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_id: String(orderId)
  });
  btn.disabled = false;
  if (error) {
    alert(`Could not delete order: ${error.message}`);
    return;
  }
  closeOrderCard();
  await refreshCurrentOrders();
}

// List multi-select delete (super users) - the ticks in the Order ID cells, per "can we do multi
// selection deletion on the list?". admin_delete_online_orders deletes each order on its own, so one
// refused order doesn't stop the rest - it's listed in the result alert.
const checkedOrderIds = new Set();

function updateCheckedOrdersState() {
  const btn = document.getElementById('deleteSelectedOrdersBtn');
  btn.disabled = checkedOrderIds.size === 0;
  btn.textContent = checkedOrderIds.size ? `Delete Selected (${checkedOrderIds.size})` : 'Delete Selected';
  const boxes = [...document.querySelectorAll('#orderTableBody [data-check-order]')];
  const all = document.getElementById('checkAllOrders');
  all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
  all.indeterminate = !all.checked && boxes.some((b) => b.checked);
}

function wireCheckedOrders(session) {
  const isSuper = !!session?.isSuperUser;
  document.getElementById('deleteSelectedOrdersBtn').classList.toggle('hidden', !isSuper);
  document.getElementById('checkAllOrders').classList.toggle('hidden', !isSuper);
  if (!isSuper) return;
  const all = document.getElementById('checkAllOrders');
  all.addEventListener('click', (e) => e.stopPropagation()); // don't sort the Order ID column
  all.addEventListener('change', () => {
    document.querySelectorAll('#orderTableBody [data-check-order]').forEach((b) => {
      b.checked = all.checked;
      if (all.checked) checkedOrderIds.add(b.dataset.checkOrder);
      else checkedOrderIds.delete(b.dataset.checkOrder);
    });
    updateCheckedOrdersState();
  });
  document.getElementById('deleteSelectedOrdersBtn').addEventListener('click', (e) => deleteCheckedOrders(e.currentTarget));
}

async function deleteCheckedOrders(btn) {
  if (!currentSession?.isSuperUser) {
    alert('Only super users can delete orders.');
    return;
  }
  const ids = [...checkedOrderIds];
  if (!ids.length) return;
  const preview = ids.slice(0, 15).map((id) => {
    const o = findFlatOrder(id);
    return `#${id}${o?.customer_name ? ' - ' + o.customer_name : ''}`;
  }).join('\n') + (ids.length > 15 ? `\n...and ${ids.length - 15} more` : '');
  if (!confirm(`Permanently delete ${ids.length} order(s) from the portal?\n\n${preview}\n\nThis is for cleaning up junk/test orders only - their lines, payments, photos and history are removed too, and the sync won't bring them back. Any stock they took goes back to inventory and their serials return to In Stock. This cannot be undone.`)) return;
  if (prompt(`Type DELETE ${ids.length} to confirm:`)?.trim().toUpperCase() !== `DELETE ${ids.length}`) {
    alert('Confirmation did not match - nothing deleted.');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Deleting...';
  const { data, error } = await supabaseClient.rpc('admin_delete_online_orders', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    updateCheckedOrdersState();
    alert(`Could not delete orders: ${error.message}`);
    return;
  }
  const results = data || [];
  const done = results.filter((r) => r.deleted);
  const refused = results.filter((r) => !r.deleted);
  done.forEach((r) => checkedOrderIds.delete(String(r.order_id)));
  if (openCardOrderId && done.some((r) => String(r.order_id) === openCardOrderId)) closeOrderCard();
  await refreshCurrentOrders();
  updateCheckedOrdersState();
  alert(`Deleted ${done.length} of ${ids.length} order(s).`
    + (refused.length ? `\n\nNot deleted (still ticked):\n${refused.map((r) => `#${r.order_id}: ${r.message}`).join('\n')}` : ''));
}

function closeOrderCard() {
  openCardOrderId = null;
  orderCardLoadGeneration++;
  document.getElementById('orderCardModal').classList.add('hidden');
  delete document.getElementById('ocWalkinCustomerRow').dataset.orderId; // refill the walk-in fields next open
}

function wireOrderCard() {
  applyOrderCardMaximized(readStoredFlag(ORDER_CARD_MAXIMIZED_KEY, false));
  document.getElementById('orderCardMaximizeBtn').addEventListener('click', () => {
    const next = !document.getElementById('orderCardModal').classList.contains('modal-maximized');
    writeStoredFlag(ORDER_CARD_MAXIMIZED_KEY, next);
    applyOrderCardMaximized(next);
  });
  document.getElementById('closeOrderCardBtn').addEventListener('click', closeOrderCard);
  wireOrderCardGlassCut();
  document.getElementById('orderCardModal').addEventListener('change', handleAssignProductionMemberChange);
  document.getElementById('cardSendPhotoBtn').addEventListener('click', (e) => openCardOrderId && handleSendPhotoClick(openCardOrderId, e.currentTarget));
  document.getElementById('cardSendMessageBtn').addEventListener('click', () => openCardOrderId && openSendMessageModal(openCardOrderId));
  document.getElementById('cardStatusLinkBtn').addEventListener('click', (e) => openCardOrderId && copyOrderStatusLink('online', openCardOrderId, e.currentTarget));
  document.getElementById('advanceCardStatusLinkBtn').addEventListener('click', (e) => openAdvanceNo && copyOrderStatusLink('advance', openAdvanceNo, e.currentTarget));
  document.getElementById('cardToShipBtn').addEventListener('click', (e) => openCardOrderId && handleToShipClick(openCardOrderId, e.currentTarget));
  document.getElementById('cardProductionDoneBtn').addEventListener('click', (e) => openCardOrderId && handleProductionDoneClick(openCardOrderId, e.currentTarget));
  document.getElementById('cardShowSerialsBtn').addEventListener('click', (e) => openCardOrderId && showOrderSerials(openCardOrderId, e.currentTarget));
  document.getElementById('cardPrintSerialsBtn').addEventListener('click', (e) => openCardOrderId && printOrderSerialLabels(openCardOrderId, e.currentTarget));
  document.getElementById('cardDeliverySlipBtn').addEventListener('click', () => openCardOrderId && window.open(partialDeliverySlipUrl(openCardOrderId), '_blank', 'noopener'));
  document.getElementById('cardDeleteOrderBtn').addEventListener('click', (e) => openCardOrderId && deleteOnlineOrder(openCardOrderId, e.currentTarget));
  document.getElementById('cardCancelOrderBtn').addEventListener('click', (e) => openCardOrderId && cancelCardOrder(openCardOrderId, e.currentTarget));
  document.getElementById('ocWalkinSaveBtn').addEventListener('click', saveWalkinCustomer);
  document.getElementById('ocDeliveryFeeSaveBtn').addEventListener('click', saveCardDeliveryFee);
  document.getElementById('ocShippingSaveBtn').addEventListener('click', saveCardShippingDetails);
  document.getElementById('ocBranchSaveBtn').addEventListener('click', saveCardBranch);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.getElementById('orderCardModal').classList.contains('hidden')) return;
    // Only when no dialog launched from the card is open on top of it.
    const stacked = ['shipSerialModal', 'viewSerialsModal', 'sendOrderMessageModal', 'assignDialog', 'sendBackDialog', 'confirmActionDialog', 'proofPhotoDialog', 'sendPhotoPickDialog']
      .some((id) => !document.getElementById(id).classList.contains('hidden'));
    if (!stacked) closeOrderCard();
  });
}

// Assigned Dispatcher isn't part of admin_list_online_orders' result - it's looked up for just the
// orders on screen via staff_get_online_order_assignments (supabase_online_order_dispatcher.sql)
// and merged onto each row before rendering. A failed lookup only leaves the dropdowns blank.
  document.getElementById('ocPickupSaveBtn').addEventListener('click', saveCardPickup);
  document.getElementById('ocPickupArrived').addEventListener('click', onBranchArrivedClick);
async function attachDispatchers(rows) {
  if (!rows.length) return;
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_assignments', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: rows.map((o) => String(o.order_id))
  });
  if (error) {
    console.error('staff_get_online_order_assignments failed:', error);
    return;
  }
  const byOrder = new Map((data || []).map((a) => [String(a.order_id), a]));
  rows.forEach((o) => {
    const a = byOrder.get(String(o.order_id));
    o.assigned_dispatcher = a?.assigned_dispatcher || null;
    o.assigned_dispatcher_name = a?.assigned_dispatcher_name || null;
  });
}

// Walk-in POS description (OnlineOrders."Note", saved by the /orders cron sync -
// sql/supabase_walkin_order_pos_note.sql) for the rows on screen - walk-ins, plus online orders
// whose note is a POS receipt note (isPosNote).
async function attachPosNotes(rows) {
  const ids = rows.map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_get_online_order_notes', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.error('staff_get_online_order_notes failed:', error);
    return;
  }
  const byOrder = new Map((data || []).map((n) => [String(n.order_id), n.note]));
  rows.forEach((o) => {
    const note = byOrder.get(String(o.order_id)) || null;
    o.pos_note = o.received_at_shop || isPosNote(note) ? note : null;
  });
}

// Production Orders linked to the rows on screen (prodOrderBadgeHtml). Quietly none until
// sql/supabase_online_order_production_order_tag.sql has been run.
async function attachProductionOrders(rows) {
  const ids = rows.map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_production_orders', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_list_online_order_production_orders:', error.message);
    return;
  }
  const byOrder = new Map();
  (data || []).forEach((p) => {
    const key = String(p.order_id);
    if (!byOrder.has(key)) byOrder.set(key, []);
    byOrder.get(key).push(p);
  });
  rows.forEach((o) => { o.production_orders = byOrder.get(String(o.order_id)) || []; });
}

// Production requests on the rows on screen (productionRequestBadgeHtml / Request Production button).
// Quietly none until sql/supabase_online_order_production_request.sql has been run.
async function attachProductionRequests(rows) {
  rows.forEach((o) => { o.production_request = null; });
  const ids = rows.map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_production_requests', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_list_online_order_production_requests:', error.message);
    return;
  }
  const byOrder = new Map((data || []).map((r) => [String(r.order_id), r]));
  rows.forEach((o) => { o.production_request = byOrder.get(String(o.order_id)) || null; });
}

// Facebook Page each conversation-created order came from (gmaBadgeHtml). Quietly keeps the old
// "GMA Page" label until sql/supabase_online_order_gma_page.sql has been run.
async function attachGmaPages(rows) {
  const ids = rows.filter((o) => o.is_gma_order).map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_gma_pages', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_list_online_order_gma_pages:', error.message);
    return;
  }
  const byOrder = new Map((data || []).map((r) => [String(r.order_id), r.gma_page_id]));
  rows.forEach((o) => { if (o.is_gma_order) o.gma_page_id = byOrder.get(String(o.order_id)) || null; });
}

// Dispatcher release progress for the rows on screen (releaseBadgeHtml / Release History) - o.release
// is set only on orders with at least one release. Quietly none until
// sql/supabase_online_order_partial_release.sql has been run.
async function attachReleaseSummary(rows) {
  rows.forEach((o) => { o.release = null; });
  const ids = rows.map((o) => String(o.order_id));
  if (!ids.length) return;
  const { data, error } = await supabaseClient.rpc('staff_list_online_order_release_summary', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_order_ids: ids
  });
  if (error) {
    console.warn('staff_list_online_order_release_summary:', error.message);
    return;
  }
  const byOrder = new Map((data || []).map((r) => [String(r.order_id), r]));
  rows.forEach((o) => { o.release = byOrder.get(String(o.order_id)) || null; });
}

// One-line POS description for the list / phone cards: the cashier's Order text, else the items.
// Per "this pos description in lines of walk-in orders can you show this on the list as well" -
// the same parts as the order page's POS Description box (renderPosDescription), compacted for a
// list row: Customer · Description, then the sold items one per line (first 3 + "+N more"), then
// receipt / cashier / any other parts muted. Full note on hover.
const POS_LIST_MAX_ITEMS = 3;
function posNoteListHtml(o) {
  if (!o?.pos_note) return '';
  const rows = parsePosDescription(o.pos_note);
  if (!rows.length) return '';
  const val = (label) => rows.find((r) => r.label === label)?.value || '';
  const head = [val('Customer'), val('Description')].filter(Boolean).map((v, i) => i === 0 ? `<b>${escapeHtml(v)}</b>` : escapeHtml(v)).join(' · ');
  const items = val('Details').split(/\s*\|\|\s*/).filter(Boolean);
  const shown = items.slice(0, POS_LIST_MAX_ITEMS).map((d) => `<div class="oo-pos-item">${escapeHtml(d)}</div>`).join('');
  const more = items.length > POS_LIST_MAX_ITEMS ? `<div class="oo-pos-item muted">+${items.length - POS_LIST_MAX_ITEMS} more</div>` : '';
  const rest = rows
    .filter((r) => !['Customer', 'Description', 'Details'].includes(r.label))
    .map((r) => escapeHtml(r.label && r.label !== 'Receipt' ? `${r.label}: ${r.value}` : r.value))
    .join(' · ');
  return `<div class="oo-pos-desc-list" title="${escapeHtml(o.pos_note)}">`
    + (head ? `<div>${head}</div>` : '')
    + shown + more
    + (rest ? `<div class="muted">${rest}</div>` : '')
    + `</div>`;
}

async function loadOrders(search, status) {
  const myGeneration = ++loadGeneration;
  const grouped = !!currentSession.isOnlineOrderStaff;
  const trimmedSearch = (search || '').trim();
  const trimmedStatus = (status || '').trim();

  const { data, error } = await rpcBranchScoped('admin_list_online_orders', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_search: trimmedSearch || null,
    p_status: trimmedStatus || null,
    p_period: currentPeriod,
    p_walkin_only: currentScope === 'walkin',
    p_page: currentPage,
    p_page_size: currentPageSize,
    p_confirmed_by: currentConfirmedBy,
    p_status_in: grouped ? ONLINE_ORDER_STAFF_STATUS_SCOPE : null,
    p_assigned_to_me: myAssignmentsOnly,
    ...orderFieldFiltersParam(),
    ...listSortParam(orderListSort)
  });

  if (myGeneration !== loadGeneration) return;

  if (error) {
    if (error.code === 'PGRST202' && orderFieldFiltersParam().p_filters) {
      error.message = 'Field filters need sql/supabase_online_order_list_field_filters.sql to be run first.';
    }
    if (grouped) {
      document.getElementById('groupedOrdersList').innerHTML = `<p class="error-text">${error.message}</p>`;
    } else {
      document.getElementById('orderTableBody').innerHTML = `<tr><td colspan="26" class="cell-msg error-text">${escapeHtml(error.message)}</td></tr>`;
      document.getElementById('orderPhoneCards').innerHTML = `<div class="oo-mc-empty error-text">${escapeHtml(error.message)}</div>`;
    }
    return;
  }

  // NOTE: warehouse scoping is server-side once supabase_online_order_all_branch_fabrication.sql
  // is run (p_branch_scoped - this filter is then a no-op); before that it's a client-side
  // post-filter like outstanding-only, applied AFTER the server already paged the unfiltered
  // result - so a page can show fewer than pageSize rows, and the pagination bar's total
  // reflects the pre-filter total.
  let rows = myAssignmentsOnly ? (data || []) : branchFilterRows(data || []);
  if (myAssignmentsOnly) setMyAssignmentsCount(data?.[0]?.total_count || 0);
  if (outstandingOnly) {
    rows = rows.filter((o) => isOutstandingRow(o, trimmedStatus));
  }

  // In parallel - each only reads the list's own fields and writes its own, and one-after-another
  // they were ~10 round trips between the list arriving and the table drawing.
  await Promise.all([
    attachDispatchers(rows),
    attachProductionDone(rows),
    attachPosNotes(rows),
    attachProductionOrders(rows),
    attachProductionRequests(rows),
    attachReleaseSummary(rows),
    attachGmaPages(rows),
    attachCod(rows)
  ]);
  if (myGeneration !== loadGeneration) return;

  // Online Order Staff get the tabbed card view (renderGroupedOrders) instead of the flat table +
  // pagination bar - see the isOnlineOrderStaff branch in init() below, which hides
  // #flatOrdersView/shows #groupedOrdersView and bumps currentPageSize to the server's 200-row
  // cap so this single fetch covers their whole Confirmed/Printed/To Ship queue.
  if (grouped) {
    // findFlatOrder (Ready to Ship / To Ship handlers) looks orders up here, cards included.
    lastFlatRows = rows;
    stockStatusCache.clear();
    await prefetchStockStatus(rows);
    if (myGeneration !== loadGeneration) return;
    renderGroupedOrders(rows, (data || []).length, data?.[0]?.total_count || 0);
    return;
  }

  lastFlatRows = rows;
  // Ticks only cover the page on screen - drop any for orders no longer listed.
  const listedIds = new Set(rows.map((o) => String(o.order_id)));
  [...checkedOrderIds].forEach((id) => { if (!listedIds.has(id)) checkedOrderIds.delete(id); });
  stockStatusCache.clear(); // stock may have moved since - re-checked for the selected / opened order
  if (selectedOrderId && !rows.some((o) => String(o.order_id) === String(selectedOrderId))) selectedOrderId = null;
  updateOrderActionState();
  showListSerials('online', findFlatOrder(selectedOrderId)?.order_id, true); // re-read - e.g. serials just tagged at To Ship
  refreshOpenOrderCardHeader();

  document.getElementById('setupContent').classList.toggle('mine-mode', myAssignmentsOnly);
  // Maker focus: the cards on every width instead of the wide grid (css/bc-list.css .assign-focus).
  document.getElementById('setupContent').classList.toggle('assign-focus', isMakerFocus());
  document.getElementById('deliveryFeeHeader').classList.toggle('hidden', hidePrices());
  if (myAssignmentsOnly) renderMyAssignmentCards(rows);
  loadMyProductionOrderCards();
  loadMyAdvanceOrderCards();
  loadMyRepairCards();
  loadDispatcherAdvanceShipCards();

  const tbody = document.getElementById('orderTableBody');
  tbody.innerHTML = rows.length === 0
    ? `<tr><td colspan="26" class="cell-msg">${myAssignmentsOnly ? 'Nothing to do right now - no open work is assigned to you.' : 'No online orders found.'}</td></tr>`
    : orderRowsHtml(rows);
  document.getElementById('orderPhoneCards').innerHTML = rows.length === 0
    ? '<div class="oo-mc-empty">No orders found.</div>'
    : orderPhoneCardsHtml(rows);
  updateCheckedOrdersState();

  renderPaginationBar(
    document.getElementById('orderPaginationBar'),
    { page: currentPage, pageSize: currentPageSize, totalCount: data?.[0]?.total_count || 0 },
    {
      onPageChange: (newPage) => { currentPage = newPage; loadOrders(trimmedSearch, trimmedStatus); },
      onPageSizeChange: (newSize) => { currentPageSize = newSize; currentPage = 1; loadOrders(trimmedSearch, trimmedStatus); }
    }
  );
  fitGridToViewport();
}

// Header click-to-sort - per "can you let the user sort it on what ever fields by clicking the field
// header". Sorted server-side (sql/supabase_online_orders_list_sort.sql) since the lists are paged.
// column null = the server's default order (latest update first). Online and Walk-in share one state
// (same grid); Advance has its own.
const orderListSort = { column: null, dir: 'asc' };
const advanceListSort = { column: null, dir: 'asc' };

// Only sent once a header was clicked, so the page still works before the sort SQL is run.
function listSortParam(sort) {
  return sort.column ? { p_sort_column: sort.column, p_sort_dir: sort.dir } : {};
}

function updateListSortHeaders(gridWrapId, sort) {
  document.querySelectorAll(`#${gridWrapId} thead th.sortable`).forEach((th) => {
    const active = th.dataset.sortKey === sort.column;
    th.classList.toggle('sort-asc', active && sort.dir === 'asc');
    th.classList.toggle('sort-desc', active && sort.dir === 'desc');
    th.querySelector('.sort-arrow').textContent = active ? (sort.dir === 'asc' ? '▲' : '▼') : '';
  });
}

// Click a header to sort by it, click it again to reverse (BC-style). Back to page 1 - the order changed.
function wireListSortHeaders(gridWrapId, sort, reload) {
  document.querySelectorAll(`#${gridWrapId} thead th.sortable`).forEach((th) => {
    th.title = th.title || 'Click to sort - click again to reverse';
    th.addEventListener('click', () => {
      if (!currentSession) return;
      sort.dir = sort.column === th.dataset.sortKey && sort.dir === 'asc' ? 'desc' : 'asc';
      sort.column = th.dataset.sortKey;
      updateListSortHeaders(gridWrapId, sort);
      reload();
    });
  });
}

wireListSortHeaders('orderGridWrap', orderListSort, () => { currentPage = 1; refreshCurrentOrders(); });
wireListSortHeaders('advanceGridWrap', advanceListSort, () => { advancePage = 1; loadAdvanceOrders(); });

// The list grid fills the rest of the window (css/bc-list.css .bc-grid-wrap) - measured, since the
// chrome above it (info bar, status tabs) comes and goes.
function fitGridToViewport() {
  const el = document.getElementById('orderGridWrap');
  if (!el || el.offsetParent === null) return;
  const available = window.innerHeight - el.getBoundingClientRect().top - 64; // leaves room for the pagination bar
  el.style.maxHeight = Math.max(240, available) + 'px';
}

function escapeCsvValue(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

// Super-user-only "Export to Excel" (exportExcelBtn - see init()'s session.isSuperUser gate).
// Exports every order matching the CURRENT search/status/period/scope/confirmedBy/warehouse
// filters, not just the page currently on screen - loops admin_list_online_orders at its own
// max page size (200, see v_page_size in supabase_orders_sync_tables.sql) until exhausted.
// Plain CSV (not a real .xlsx) - Excel opens it natively with no extra library/CDN dependency;
// the UTF-8 BOM prefix keeps Excel from mangling the Peso sign in any money fields later added.
async function exportOrdersToExcel() {
  // Belt-and-braces: the button is only un-hidden for super users, but refuse here too in case it's
  // reached another way (e.g. the button un-hidden from dev tools).
  if (!currentSession?.isSuperUser) {
    alert('Only super users can export orders to Excel.');
    return;
  }
  const btn = document.getElementById('exportExcelBtn');
  const searchInput = document.getElementById('orderSearchInput');
  const statusInput = document.getElementById('statusFilterInput');
  const trimmedSearch = searchInput.value.trim();
  const trimmedStatus = statusInput.value.trim();
  const exportPageSize = 200;

  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Exporting...';

  try {
    const allRows = [];
    let page = 1;
    for (;;) {
      const { data, error } = await rpcBranchScoped('admin_list_online_orders', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_search: trimmedSearch || null,
        p_status: trimmedStatus || null,
        p_period: currentPeriod,
        p_walkin_only: currentScope === 'walkin',
        p_page: page,
        p_page_size: exportPageSize,
        p_confirmed_by: currentConfirmedBy,
        ...orderFieldFiltersParam(),
        ...listSortParam(orderListSort)
      });

      if (error) {
        alert('Export failed: ' + error.message);
        return;
      }

      let rows = branchFilterRows(data || []);
      if (outstandingOnly) {
        rows = rows.filter((o) => isOutstandingRow(o, trimmedStatus));
      }
      allRows.push(...rows);

      if (!data || data.length < exportPageSize) break;
      page += 1;
    }

    if (allRows.length === 0) {
      alert('No orders to export for the current filters.');
      return;
    }

    // Every field admin_list_online_orders returns (except total_count, which is pagination
    // metadata, not an order field) - per "include all available fields in the export".
    const headers = [
      'Order ID', 'Date', 'Time', 'Status', 'Customer', 'Location ID', 'Warehouse', 'Pickup Branch',
      'Money To Collect', 'Amount Paid', 'Discount', 'Balance', 'For Delivery',
      'Shipping Address', 'Est. Delivery Date', 'Last Updated', 'Synced At', 'Glass Thickness',
      'Created By', 'Confirmed By', 'Confirmed Date', 'Print Note', 'Delivery Fee', 'Has Custom Line', 'Assigned Production Member',
      'Dispatch Date'
    ];
    const csvLines = [headers.map(escapeCsvValue).join(',')];
    allRows.forEach((o) => {
      csvLines.push([
        o.order_id,
        o.order_date,
        formatTime12(o.order_time),
        orderDisplayStatus(o),
        o.customer_name,
        o.location_id,
        o.warehouse_name,
        o.received_at_shop ? '' : (o.pickup_warehouse_name || o.warehouse_name),
        o.money_to_collect,
        o.amount_paid,
        o.discount,
        o.balance,
        o.for_delivery ? 'Yes' : 'No',
        o.shipping_address,
        o.estimated_delivery_date,
        o.last_updated_at ? new Date(o.last_updated_at).toLocaleString() : '',
        o.synced_at_utc ? new Date(o.synced_at_utc).toLocaleString() : '',
        o.glass_thickness,
        o.created_by,
        o.confirmed_by,
        o.confirmed_at_utc ? new Date(o.confirmed_at_utc).toLocaleString() : '',
        o.note_print,
        o.delivery_fee,
        o.has_custom_line ? 'Yes' : 'No',
        o.assigned_production_member_name || o.assigned_production_member,
        o.dispatched_at ? new Date(o.dispatched_at).toLocaleString() : ''
      ].map(escapeCsvValue).join(','));
    });

    const blob = new Blob(['﻿' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const link = document.createElement('a');
    link.href = url;
    link.download = `online-orders-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } finally {
    btn.disabled = false;
    btn.textContent = originalLabel;
  }
}

// Highlights whichever status-summary pill matches the current status filter text (case-
// insensitive), so clicking a pill (or typing a status directly into the filter box) gives a
// clear "this is the active filter" indication.
function updateStatusPillActiveState() {
  const currentStatus = document.getElementById('statusFilterInput').value.trim().toLowerCase();
  document.querySelectorAll('#statusSummaryBar .status-summary-pill').forEach((pill) => {
    if (pill.dataset.mine) {
      pill.classList.toggle('active', myAssignmentsOnly);
      return;
    }
    pill.classList.toggle('active', !myAssignmentsOnly && currentStatus !== '' && pill.dataset.status.toLowerCase() === currentStatus);
  });
}

// The My Assignments count = assigned online orders + Released Production Orders where this user's
// part isn't done yet (loadMyProductionOrderCards) - per "if maker has an production order mark it
// under my assignments for that user".
let myOnlineAssignmentCount = 0;
let myProductionOrderCount = 0;
function setMyAssignmentsCount(count) {
  if (count != null) myOnlineAssignmentCount = Number(count) || 0;
  document.getElementById('myAssignmentsCount').textContent = String(myOnlineAssignmentCount + myProductionOrderCount + myAdvanceOrderCount + myAdvanceShipCount + myRepairCount);
}

// Tab buttons for the grouped (Online Order Staff) view - switching tabs re-renders from the
// last-fetched rows (lastGroupedRows) rather than re-querying the server, so it's instant.
function wireGroupedTabs() {
  document.getElementById('groupedTabs').addEventListener('click', (event) => {
    const tabBtn = event.target.closest('.grouped-tab-btn');
    if (!tabBtn) return;

    activeGroupStatus = tabBtn.dataset.status;
    document.querySelectorAll('#groupedTabs .grouped-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn === tabBtn);
    });
    renderActiveGroupTab();
  });
}

// Field filters - per "in the orders can you allow the user to filter by specific fields". The
// filter pane's "+ Filter by field..." adds one input per field; values go to admin_list_online_orders
// as p_filters (sql/supabase_online_order_list_field_filters.sql), so they filter before paging.
// walkin: false = online list only, true = walk-in list only, unset = both.
const ORDER_FILTER_FIELDS = [
  { key: 'order_id', label: 'Order ID' },
  { key: 'customer', label: 'Customer', placeholder: 'Name or contact no.' },
  { key: 'warehouse', label: 'Warehouse' },
  { key: 'date_from', label: 'Date from', type: 'date' },
  { key: 'date_to', label: 'Date to', type: 'date' },
  { key: 'created_by', label: 'Created By' },
  { key: 'confirmed_by', label: 'Confirmed By' },
  { key: 'tank_maker', label: 'Tank Maker' },
  { key: 'stand_maker', label: 'Stand Maker' },
  { key: 'dispatcher', label: 'Dispatcher', walkin: false },
  { key: 'note', label: 'Print Note / POS Description' },
  { key: 'tag', label: 'Tags', type: 'select', options: [['custom', 'Custom'], ['10mm', '10mm glass'], ['12mm', '12mm glass'], ['gma', 'GMA']] },
  { key: 'for_delivery', label: 'For Delivery', type: 'select', walkin: false, options: [['yes', 'Yes'], ['no', 'No']] }
];
const orderFieldFilters = new Map(); // key -> value, in the order they were added

function orderFieldFiltersParam() {
  const filters = {};
  orderFieldFilters.forEach((value, key) => { if (String(value).trim()) filters[key] = String(value).trim(); });
  return Object.keys(filters).length ? { p_filters: filters } : {};
}

function availableOrderFilterFields() {
  return ORDER_FILTER_FIELDS.filter((f) => f.walkin === undefined || f.walkin === (currentScope === 'walkin'));
}

function renderOrderFieldFilters() {
  const box = document.getElementById('orderFieldFilters');
  box.innerHTML = [...orderFieldFilters.keys()].map((key) => {
    const f = ORDER_FILTER_FIELDS.find((x) => x.key === key);
    const value = orderFieldFilters.get(key) || '';
    const input = f.type === 'select'
      ? `<select data-filter-key="${key}"><option value="">Any</option>${f.options.map(([v, l]) => `<option value="${v}"${v === value ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select>`
      : `<input type="${f.type || 'text'}" data-filter-key="${key}" value="${escapeHtml(value)}" placeholder="${escapeHtml(f.placeholder || '')}" autocomplete="off" />`;
    return `<div class="bc-fp-field oo-field-filter">
        <label>${escapeHtml(f.label)} <button type="button" class="oo-field-filter-x" data-remove-filter="${key}" title="Remove this filter" aria-label="Remove ${escapeHtml(f.label)} filter">&times;</button></label>
        ${input}
      </div>`;
  }).join('');
  const select = document.getElementById('addOrderFilterSelect');
  select.innerHTML = '<option value="">+ Filter by field...</option>' + availableOrderFilterFields()
    .filter((f) => !orderFieldFilters.has(f.key))
    .map((f) => `<option value="${f.key}">${escapeHtml(f.label)}</option>`).join('');
  document.getElementById('clearOrderFieldFiltersBtn').classList.toggle('hidden', !orderFieldFilters.size);
}

function wireOrderFieldFilters(reload) {
  const select = document.getElementById('addOrderFilterSelect');
  const box = document.getElementById('orderFieldFilters');
  renderOrderFieldFilters();

  select.addEventListener('change', () => {
    if (!select.value) return;
    const key = select.value;
    orderFieldFilters.set(key, '');
    renderOrderFieldFilters();
    box.querySelector(`[data-filter-key="${key}"]`)?.focus();
  });
  // Text boxes reload as you type (debounced, same as the search box); dates / dropdowns on change.
  box.addEventListener('input', (event) => {
    const el = event.target.closest('[data-filter-key]');
    if (!el) return;
    orderFieldFilters.set(el.dataset.filterKey, el.value);
    if (el.tagName === 'INPUT' && el.type === 'text') reload();
  });
  box.addEventListener('change', (event) => {
    const el = event.target.closest('[data-filter-key]');
    if (!el || (el.tagName === 'INPUT' && el.type === 'text')) return;
    orderFieldFilters.set(el.dataset.filterKey, el.value);
    reload();
  });
  box.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove-filter]');
    if (!btn) return;
    const hadValue = String(orderFieldFilters.get(btn.dataset.removeFilter) || '').trim() !== '';
    orderFieldFilters.delete(btn.dataset.removeFilter);
    renderOrderFieldFilters();
    if (hadValue) reload();
  });
  document.getElementById('clearOrderFieldFiltersBtn').addEventListener('click', () => {
    const hadValue = !!orderFieldFiltersParam().p_filters;
    orderFieldFilters.clear();
    renderOrderFieldFilters();
    if (hadValue) reload();
  });
}

function wireOrderFilters() {
  const searchInput = document.getElementById('orderSearchInput');
  const statusInput = document.getElementById('statusFilterInput');

  const reload = () => {
    updateStatusPillActiveState();
    currentPage = 1;
    clearTimeout(orderSearchDebounceHandle);
    orderSearchDebounceHandle = setTimeout(
      () => loadOrders(searchInput.value.trim(), statusInput.value.trim()),
      300
    );
  };

  searchInput.addEventListener('input', reload);
  statusInput.addEventListener('input', reload);
  wireOrderFieldFilters(reload);

  // Per "make that button clickable so the user can filter out based on status" - clicking a
  // status-summary pill sets the status filter box to that status (or clears it if the same
  // pill is clicked again while already active) and reloads immediately, no debounce needed
  // since it's a discrete click rather than free-text typing.
  document.getElementById('statusSummaryBar').addEventListener('click', (event) => {
    const pill = event.target.closest('.status-summary-pill');
    if (!pill) return;

    // My Assignments toggles the assigned-to-me filter and clears the status filter; a status tab
    // switches back to the full list (unless this account is locked to its assignments).
    if (pill.dataset.mine) {
      if (myAssignmentsLocked) return;
      myAssignmentsOnly = !myAssignmentsOnly;
      statusInput.value = '';
      updateStatusPillActiveState();
      currentPage = 1;
      clearTimeout(orderSearchDebounceHandle);
      loadOrders(searchInput.value.trim(), '');
      return;
    }
    if (!myAssignmentsLocked) myAssignmentsOnly = false;

    const clickedStatus = pill.dataset.status;
    const alreadyActive = statusInput.value.trim().toLowerCase() === clickedStatus.toLowerCase();
    statusInput.value = alreadyActive ? '' : clickedStatus;
    updateStatusPillActiveState();
    currentPage = 1;

    clearTimeout(orderSearchDebounceHandle);
    loadOrders(searchInput.value.trim(), statusInput.value.trim());
  });

  document.getElementById('exportExcelBtn').addEventListener('click', exportOrdersToExcel);

  document.getElementById('refreshOrdersBtn').addEventListener('click', () => {
    refreshCurrentOrders();
    if (!document.getElementById('statusSummaryBar').classList.contains('hidden')) loadStatusSummary();
  });

  // On a phone the filter pane starts closed - it would otherwise stack above the order cards.
  let filterPaneOpen = !window.matchMedia('(max-width: 760px)').matches;
  const applyFilterPane = () => {
    document.getElementById('filterPane').classList.toggle('hidden', !filterPaneOpen);
    document.getElementById('flatOrdersView').classList.toggle('no-filterpane', !filterPaneOpen);
    document.getElementById('filterPaneBtn').setAttribute('aria-pressed', filterPaneOpen ? 'true' : 'false');
    fitGridToViewport();
  };
  applyFilterPane();
  document.getElementById('filterPaneBtn').addEventListener('click', () => {
    filterPaneOpen = !filterPaneOpen;
    applyFilterPane();
  });
  window.addEventListener('resize', fitGridToViewport);
}

// WALKIN_LIST_LAYOUT - per "in the walk-in orders can we also put a tag if that order is custom and
// needs 10mm 12mm glass also show the warehouse/location": the Walk-in tab drops the Dispatcher /
// delivery columns (css/bc-list.css .oo-walkin) so the Tags (Custom / 10mm / 12mm glass) and
// Warehouse columns sit closer to view, and keeps its own saved column widths. Tank / Stand Maker
// stay - walk-ins can be assigned to makers (supabase_walkin_order_production.sql). Runs at load,
// not in init(), because js/bcColumnResize.js applies saved widths on DOMContentLoaded - before
// init()'s awaits finish. init() takes it back off for accounts that can't see the scope tabs.
if (new URLSearchParams(window.location.search).get('scope') === 'walkin') {
  const walkinGrid = document.querySelector('.oo-grid');
  walkinGrid.classList.add('oo-walkin');
  // Found by caption, not index - a fixed index went stale when the Production Order column was added.
  const headerCells = [...walkinGrid.tHead.rows[0].cells];
  const tagsHeader = headerCells.find((th) => th.textContent.trim() === 'Flags');
  if (tagsHeader) tagsHeader.textContent = 'Tags';
  // Per "hide Confirmed by / Confirmed date / Created by and move the POS Items and POS Description
  // beside the Status field": those three headers are taken out and the two POS ones moved after
  // Status - orderRowsHtml builds walk-in rows in the same order. The original order is kept so
  // init() can put it back for accounts that don't get the walk-in layout.
  walkinGrid._onlineHeaderCells = headerCells;
  const byCaption = (caption) => headerCells.find((th) => th.textContent.trim() === caption);
  ['Confirmed By', 'Confirmed Date', 'Created By', 'Pickup Branch'].forEach((caption) => byCaption(caption)?.remove());
  const statusHeader = byCaption('Status');
  if (statusHeader) statusHeader.after(...['POS Description', 'POS Items'].map(byCaption).filter(Boolean));
  // The POS description has its own columns here (posFieldCellsHtml) - "Print Note" stays as is.
  // v6: columns removed/moved, so older saved widths no longer line up.
  walkinGrid.dataset.resizeKey = 'online-orders-walkin-v6';
}

// ---------------------------------------------------------------- Advance Orders tab
// Per "how about the advance orders can we squeeze it in there" - the POS's deposit/downpayment
// orders as a third list tab (?scope=advance, Super Users and Production Managers). None of the
// online-order list actions apply, so the page's online wiring is skipped entirely in this mode (see
// init()). Per "in the advance order tab i want to see the assigning process end to end" - each
// advance order goes through the same production flow as an online order, kept portal-side
// (sql/supabase_advance_order_production.sql): Assign -> Assigned -> makers' Production Done ->
// Ready to Ship -> Mark Shipped, with Send Back for rework. Makers see their part under My Assignments
// (loadMyAdvanceOrderCards).
let advancePage = 1;
let advancePageSize = 50;
let advanceLoadGeneration = 0;
let advanceStatusFilter = null; // null = all, else New / Assigned / Production Done / To Ship / Shipped
let advanceRowsByNo = new Map(); // transaction_no -> latest list row, for the Advance Order document
let openAdvanceNo = null;
let advanceCardLines = []; // the open advance order's lines (Change Item reads the picked line from here)
let advanceCardLoadGeneration = 0;
let advanceAssignNo = null;
let advanceSendBackNo = null;
let selectedAdvanceNo = null; // the list's selected row - what the action bar works on
let myAdvanceOrderCount = 0;
let myAdvanceShipCount = 0; // Dispatcher's To Ship advance orders (loadDispatcherAdvanceShipCards)
let myRepairCount = 0; // Repairs In Repair with me as the maker (loadMyRepairCards)
// TO FOLLOW (supabase_advance_order_to_follow.sql): fully paid, not shipped, and a serial-tracked unit
// still has no serial - e.g. the POS's Paid-in-Full Advance Orders for out-of-stock tanks. Not a
// production stage: the "To Follow" pill filters on staff_get_advance_orders_to_follow instead.
const ADVANCE_TO_FOLLOW_FILTER = 'To Follow';
const advanceToFollowByNo = new Map(); // transaction_no -> { units_to_follow, to_follow }
const advanceTransferByNo = new Map(); // transaction_no -> { stage, docs, from_warehouses, qty_* } (staff_get_advance_order_transfer_status)
const advanceFulfilmentByNo = new Map(); // transaction_no -> { transferable_units, maker_units, transfer_from } (staff_get_advance_order_fulfilment_flags)
// Voided on the POS (Void Order, sql/supabase_advance_order_void.sql): transaction_no -> { voided_at, voided_by, void_reason, void_refund, errors }
const advanceVoidByNo = new Map();
// staff_get_advance_order_transfer_plan rows per order (Request Stock Transfer on the card and the list) -
// read when the card opens or a list row is selected, dropped after any action / list reload.
const advanceTransferPlanByNo = new Map();
let advTransferNo = null; // the order #advTransferDialog is open for
const ADVANCE_CARD_MAXIMIZED_KEY = 'advanceOrderCardMaximized';
const ADVANCE_PARTS = ['tank', 'stand'];

function formatAdvanceMoney(value) {
  return value === null || value === undefined ? '' : Number(value).toFixed(2);
}

// Customer status page (order-status.html) - per "when the customer ask for update or status we just send the
// link". The link carries a random token, not the order number (sql/supabase_order_status_page.sql), and stays
// the same for the order, so it's fine to send it again. Copied to paste into Messenger.
async function copyOrderStatusLink(kind, orderRef, btn) {
  const label = btn.lastChild;
  const original = label.textContent;
  btn.disabled = true;
  try {
    const { data, error } = await supabaseClient.rpc('staff_get_order_status_link', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_kind: kind,
      p_order_ref: String(orderRef)
    });
    if (error) throw error;
    const link = `https://rspetstop.com/order-status.html?t=${encodeURIComponent(data)}`;
    try {
      await navigator.clipboard.writeText(link);
      label.textContent = 'Link copied ✓';
      setTimeout(() => { label.textContent = original; }, 2500);
    } catch {
      window.prompt('Copy this status link and send it to the customer:', link);
    }
  } catch (err) {
    const missing = /staff_get_order_status_link/.test(err?.message || '');
    alert(missing ? 'Status links aren\'t set up yet - run sql/supabase_order_status_page.sql.' : `Could not get the status link: ${err?.message || err}`);
  } finally {
    btn.disabled = false;
  }
}

function advanceRpc(name, params) {
  return supabaseClient.rpc(name, {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    ...params
  });
}

function advanceDateTime(value) {
  return value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
}

function advanceStatus(o) {
  return o?.prod_status || 'New';
}

// Voided on the POS - every action on the order is off (the database refuses them too,
// sql/supabase_advance_order_void.sql). Viewing stays.
function advanceIsVoided(transactionNo) {
  return advanceStatus(advanceRowsByNo.get(String(transactionNo))) === 'Voided';
}

function advanceStatusBadgeHtml(status) {
  const cls = status === 'Shipped' || status === 'Delivered' || status === 'Production Done' ? 'badge-success'
    : status === 'To Ship' ? 'badge-primary'
      : status === 'Assigned' ? 'badge-warning'
        : status === 'Voided' ? 'badge-danger' : 'badge-neutral';
  return `<span class="badge ${cls}">${escapeHtml(status)}</span>`;
}

// "Voided <when> by <who> - <reason> (refund P...)" - the POS's Void Order record.
function advanceVoidText(transactionNo) {
  const v = advanceVoidByNo.get(String(transactionNo));
  if (!v) return '';
  return [
    `Voided${v.voided_at ? ` ${advanceDateTime(v.voided_at)}` : ''}${v.voided_by ? ` by ${v.voided_by}` : ''}`,
    v.void_reason || '',
    // Kept as credit for a new order (POS VoidOrderCredit.cs, sql/supabase_advance_order_void_credit.sql) -
    // "refunded P0.00" would be misleading then.
    v.void_credit !== null && v.void_credit !== undefined
      ? `kept as credit P${Number(v.void_credit).toFixed(2)}`
      : (v.void_refund !== null && v.void_refund !== undefined ? `refunded P${Number(v.void_refund).toFixed(2)}` : ''),
    v.void_credit !== null && v.void_credit !== undefined && Number(v.void_refund) > 0 ? `credit refunded P${Number(v.void_refund).toFixed(2)}` : '',
    Number(v.void_credit_used) > 0
      ? `P${Number(v.void_credit_used).toFixed(2)} used on ${v.void_credit_used_on || 'a new order'}`
      : '',
    // What New Order from Credit / the POS tender can still use (sql/supabase_advance_order_credit_order.sql).
    Number(v.void_credit_left) > 0 ? `credit left P${Number(v.void_credit_left).toFixed(2)}` : ''
  ].filter(Boolean).join(' · ');
}

function advanceVoidBadgeHtml(transactionNo) {
  const v = advanceVoidByNo.get(String(transactionNo));
  if (!v) return '';
  const title = advanceVoidText(transactionNo) + (v.errors ? ` · portal clean-up error: ${v.errors}` : '');
  return `<span class="badge badge-danger" title="${escapeHtml(title)}">Voided${v.errors ? ' ⚠' : ''}</span>`;
}

function advancePartLabel(part) {
  return MAKER_ROLES[part].label;
}

function advanceMakerName(o, part) {
  return o[`${part}_maker_name`] || o[`${part}_maker`] || '';
}

function advanceAssignedParts(o) {
  return ADVANCE_PARTS.filter((p) => o[`${p}_maker`]);
}

function advanceDoneParts(o) {
  return advanceAssignedParts(o).filter((p) => o[`${p}_done_at`]);
}

function advanceNeedsText(o) {
  const needs = [o.needs_tank ? 'custom tank work' : null, o.needs_stand ? 'a stand / top cover' : null].filter(Boolean);
  return needs.length ? `Lines show ${needs.join(' and ')}` : 'No custom lines - assign whichever maker builds it';
}

// Tank / Stand Maker cell - same look as the online list: name + "✓ Done", "-" when the lines need
// that maker but nobody is set, blank when not needed.
function advanceMakerCellHtml(o, part) {
  const name = advanceMakerName(o, part);
  if (!name) return o[`needs_${part}`] ? '<span class="muted">-</span>' : '';
  const doneAt = o[`${part}_done_at`];
  return `${escapeHtml(name)}${doneAt ? ` <span class="oo-done" title="Production done · ${escapeHtml(advanceDateTime(doneAt))}">&#10003; Done</span>` : ''}`;
}

// Custom / 10mm-12mm glass come from supabase_advance_orders_custom_flags.sql - same badges as the online
// list (glass isn't a link here: glass-cut-list.html reads online order lines only).
function advanceToFollowBadgeHtml(transactionNo) {
  const tf = advanceToFollowByNo.get(String(transactionNo));
  if (!tf?.to_follow) return '';
  const n = Number(tf.units_to_follow) || 0;
  return `<span class="badge badge-warning" title="Fully paid, not released yet - ${n} unit${n === 1 ? '' : 's'} still without a serial (tag at Ready to Ship)">To Follow</span>`;
}

// Fetches the TO FOLLOW counts for the given orders into advanceToFollowByNo. Quiet on error (e.g.
// supabase_advance_order_to_follow.sql not run yet) - the badges just don't show.
async function loadAdvanceToFollow(transactionNos) {
  const nos = (transactionNos || []).map(String).filter(Boolean);
  if (!nos.length) return;
  // The linked Stock Transfer stage rides along (same orders, same moments) - quiet on error, e.g.
  // sql/supabase_advance_order_transfer_link.sql not run yet.
  // ...and the POS void record (quiet on error - sql/supabase_advance_order_void.sql not run yet).
  const [{ data, error }, transfers, fulfilment, voids] = await Promise.all([
    advanceRpc('staff_get_advance_orders_to_follow', { p_nos: nos }),
    advanceRpc('staff_get_advance_order_transfer_status', { p_nos: nos }),
    advanceRpc('staff_get_advance_order_fulfilment_flags', { p_nos: nos }),
    advanceRpc('staff_get_advance_order_voids', { p_nos: nos })
  ]);
  if (!voids.error) {
    nos.forEach((no) => advanceVoidByNo.delete(no));
    (voids.data || []).forEach((r) => advanceVoidByNo.set(String(r.transaction_no), r));
  }
  if (!transfers.error) {
    nos.forEach((no) => advanceTransferByNo.delete(no));
    (transfers.data || []).forEach((r) => advanceTransferByNo.set(String(r.transaction_no), r));
  }
  if (!fulfilment.error) {
    nos.forEach((no) => advanceFulfilmentByNo.delete(no));
    (fulfilment.data || []).forEach((r) => advanceFulfilmentByNo.set(String(r.transaction_no), r));
  }
  if (error) return;
  nos.forEach((no) => advanceToFollowByNo.delete(no));
  (data || []).forEach((r) => advanceToFollowByNo.set(String(r.transaction_no), r));
}

// ---- Stock Transfers linked to an advance order (transfer line Order ID = 'ADV-<no>',
// sql/supabase_advance_order_transfer_link.sql). The stage is calculated from the transfers, never stored.
function advanceTransferBadgeHtml(transactionNo) {
  const t = advanceTransferByNo.get(String(transactionNo));
  if (!t) return '';
  const cls = t.stage === 'Transfer received' ? 'badge-success' : t.stage === 'In transit' ? 'badge-primary' : 'badge-warning';
  const label = t.stage === 'Transfer received' ? 'Transfer received' : `${t.stage}${t.from_warehouses ? ` · from ${t.from_warehouses}` : ''}`;
  return `<span class="badge ${cls}" title="Stock transfer ${escapeHtml(t.docs || '')} - ${Number(t.qty_received) || 0}/${Number(t.qty_requested) || 0} received">${escapeHtml(label)}</span>`;
}

// What to do next on a NEW order (staff_get_advance_order_fulfilment_flags + the row's custom flags):
// "Can be transferred" - another warehouse has the missing stock (Request Stock Transfer);
// "Needs assigning" - nobody has it, or a custom line, so a maker has to build it (Assign).
// Both can show (e.g. stand in stock at Amaya, custom tank to build). Gone once assigned / transferred.
function advanceNextStepBadgesHtml(o) {
  if (advanceStatus(o) !== 'New' || advanceAssignedParts(o).length) return '';
  const f = advanceFulfilmentByNo.get(String(o.transaction_no));
  const transferable = Number(f?.transferable_units) || 0;
  const makerUnits = Number(f?.maker_units) || 0;
  const customWork = !!(o.has_custom_line || o.needs_tank || o.needs_stand);
  return [
    transferable > 0
      ? `<span class="badge badge-primary" title="${transferable} unit${transferable === 1 ? '' : 's'} not at ${escapeHtml(o.warehouse || 'the branch')} but in stock at ${escapeHtml(f.transfer_from || 'another warehouse')} - use Request Stock Transfer">Can be transferred</span>`
      : '',
    makerUnits > 0 || customWork
      ? `<span class="badge badge-warning" title="${[
        makerUnits > 0 ? `${makerUnits} unit${makerUnits === 1 ? '' : 's'} not in stock at any warehouse` : '',
        customWork ? 'has a custom line' : ''
      ].filter(Boolean).join(' · ')} - assign a maker to build it">Needs assigning</span>`
      : ''
  ].filter(Boolean).join(' ');
}

function advanceFlagsHtml(o) {
  return [
    advanceVoidBadgeHtml(o.transaction_no),
    advanceNextStepBadgesHtml(o),
    advanceToFollowBadgeHtml(o.transaction_no),
    advanceTransferBadgeHtml(o.transaction_no),
    o.glass_thickness ? `<span class="badge badge-glass" title="This order has a ${escapeHtml(o.glass_thickness)} glass line">${escapeHtml(o.glass_thickness)} glass</span>` : '',
    o.has_custom_line ? '<span class="badge badge-custom" title="This order has a custom-built line - it may need a maker assigned.">Custom</span>' : '',
    o.needs_tank ? '<span class="badge badge-custom" title="Has a custom tank line">Tank</span>' : '',
    o.needs_stand ? '<span class="badge badge-custom" title="Has a stand / top cover line">Stand</span>' : '',
    Number(o.open_rework_count) > 0 ? '<span class="oo-rework">&#8634; Rework</span>' : ''
  ].filter(Boolean).join(' ');
}

function advanceRowsHtml(rows) {
  const link = (o, text) => text
    ? `<a class="bc-doc-no" href="#" data-open-advance="${escapeHtml(o.transaction_no || '')}" title="Open this advance order">${escapeHtml(text)}</a>`
    : '';
  return rows.map((o) => `
    <tr data-advance-no="${escapeHtml(o.transaction_no || '')}" class="${String(o.transaction_no) === selectedAdvanceNo ? 'selected' : ''}">
      <td>${link(o, o.transaction_no)}</td>
      <td>${link(o, o.receipt_no)}</td>
      <td>${escapeHtml(o.order_date || '')}</td>
      <td>${escapeHtml(formatTime12(o.order_time))}</td>
      <td>${escapeHtml(o.customer_name || '')}</td>
      <td>${escapeHtml(o.warehouse || '')}</td>
      <td>${escapeHtml(advanceStatus(o))}</td>
      <td>${escapeHtml(o.user_id || '')}</td>
      <td>${advanceMakerCellHtml(o, 'tank')}</td>
      <td>${advanceMakerCellHtml(o, 'stand')}</td>
      <td>${advanceFlagsHtml(o)}</td>
      <td>${escapeHtml(o.order_description || '')}</td>
      <td class="num">${formatAdvanceMoney(o.net_amount)}</td>
      <td class="num">${formatAdvanceMoney(o.downpayment)}</td>
      <td class="num">${formatAdvanceMoney(o.balance)}</td>
      <td>${o.fully_paid ? 'Yes' : 'No'}</td>
      <td>${o.date_paid ? escapeHtml(new Date(o.date_paid).toLocaleString()) : ''}</td>
      <td>${dispatchDateHtml(o.shipped_at)}</td>
      <td>${escapeHtml(o.online_order_id || '')}</td>
    </tr>`).join('');
}

// Phone view of the Advance Orders tab (#advancePhoneCards) - same card look as the Online list's
// (orderPhoneCardsHtml). Tap opens the Advance Order document, which carries the stage actions.
function advancePhoneCardsHtml(rows) {
  return rows.map((o) => {
    const no = escapeHtml(o.transaction_no || '');
    const status = advanceStatus(o);
    const tone = status === 'New' ? 'todo' : phoneStatusTone(status);
    const balance = Number(o.balance) || 0;
    const parts = ADVANCE_PARTS
      .filter((p) => o[`needs_${p}`] || o[`${p}_maker`])
      .map((p) => {
        const who = advanceMakerName(o, p);
        const done = !!o[`${p}_done_at`];
        return `<span class="oo-pc-part${done ? ' done' : ''}${who ? '' : ' none'}"><b>${p === 'tank' ? 'Tank' : 'Stand'}</b> ${escapeHtml(who || 'Not assigned')}${done ? ' &#10003;' : ''}</span>`;
      }).join('');
    const flags = advanceFlagsHtml(o);
    const when = [o.order_date, formatTime12(o.order_time)].filter(Boolean).join(' · ');
    return `
      <article class="oo-pc tone-${tone}" data-open-advance="${no}" role="button" tabindex="0" aria-label="Open advance order ${no}">
        <header class="oo-pc-head">
          <span class="oo-pc-id">${no}</span>
          <span class="oo-pc-status">${escapeHtml(status)}</span>
          <span class="oo-mc-chevron" aria-hidden="true">&rsaquo;</span>
        </header>
        <div class="oo-pc-customer">${escapeHtml(o.customer_name || 'No name on order')}</div>
        <div class="oo-pc-meta">${escapeHtml(when)}${o.warehouse ? ` · ${escapeHtml(o.warehouse)}` : ''}${o.receipt_no ? ` · Receipt ${escapeHtml(o.receipt_no)}` : ''}</div>
        ${o.shipped_at ? `<div class="oo-pc-due"><span class="oo-eta"><b>${dispatchDateHtml(o.shipped_at)}</b> <i>dispatched</i></span></div>` : ''}
        ${flags ? `<div class="oo-pc-badges">${flags}</div>` : ''}
        ${parts ? `<div class="oo-pc-parts">${parts}</div>` : ''}
        <div class="oo-pc-pay">
          <div><span>Net</span><b>${phonePeso(o.net_amount)}</b></div>
          <div><span>Down</span><b>${phonePeso(o.downpayment)}</b></div>
          <div class="${o.fully_paid || balance <= 0.005 ? 'clear' : 'due'}"><span>Balance</span><b>${o.fully_paid || balance <= 0.005 ? 'Paid' : phonePeso(balance)}</b></div>
        </div>
        ${o.order_description ? `<div class="oo-pc-note">${escapeHtml(o.order_description)}</div>` : ''}
      </article>`;
  }).join('');
}

function selectAdvanceRow(transactionNo) {
  selectedAdvanceNo = transactionNo ? String(transactionNo) : null;
  document.querySelectorAll('#advanceTableBody tr[data-advance-no]').forEach((tr) => {
    tr.classList.toggle('selected', tr.dataset.advanceNo === selectedAdvanceNo);
  });
  updateAdvanceListActions();
}

// What the action buttons show for an order - shared by the list's action bar and the document's,
// like the online list's nextStepFor:
//   New / Production Done -> Ready to Ship    Assigned -> In Production 1/2 (disabled)
//   To Ship -> Mark Shipped                   Shipped  -> none (Undo Stage steps back)
function advanceActionState(o) {
  const canManage = canAssignOrders();
  const status = advanceStatus(o);
  // Voided on the POS - read-only here (the database refuses changes too).
  if (status === 'Voided') return { canManage, assignDisabled: true, next: null, nextTitle: '', sendBack: false, stepBack: false };
  const assigned = advanceAssignedParts(o);
  let next = null;
  if (status === 'New' || status === 'Production Done') next = { label: 'Ready to Ship', stage: 'To Ship', icon: 'ico-done' };
  else if (status === 'Assigned') next = { label: `In Production ${advanceDoneParts(o).length}/${assigned.length}`, stage: 'To Ship', icon: 'ico-done', disabled: true };
  else if (status === 'To Ship') next = { label: 'Mark Shipped', stage: 'Shipped', icon: 'ico-ship' };
  return {
    canManage,
    assignDisabled: status === 'Shipped' || status === 'Delivered',
    next: canManage ? next : null,
    nextTitle: status === 'New' ? 'No makers assigned - mark it ready without production' : '',
    sendBack: canManage && status !== 'Shipped' && status !== 'Delivered' && advanceDoneParts(o).length > 0,
    // Delivered (Mark Done on the Delivery route, supabase_delivery_stop_done_post.sql) steps back to Shipped.
    stepBack: canManage && ['To Ship', 'Shipped', 'Delivered'].includes(status)
  };
}

function applyAdvanceActions(ids, o) {
  const st = o ? advanceActionState(o) : null;
  const assignBtn = document.getElementById(ids.assign);
  assignBtn.classList.toggle('hidden', !canAssignOrders());
  assignBtn.disabled = !st || st.assignDisabled;
  const next = document.getElementById(ids.next);
  next.classList.toggle('hidden', !st?.next);
  if (st?.next) {
    next.disabled = !!st.next.disabled;
    next.dataset.stage = st.next.stage;
    next.title = st.nextTitle;
    next.innerHTML = `<svg class="bc-ico"><use href="#${st.next.icon}"/></svg>${escapeHtml(st.next.label)}`;
  }
  document.getElementById(ids.sendBack).classList.toggle('hidden', !st?.sendBack);
  document.getElementById(ids.stepBack).classList.toggle('hidden', !st?.stepBack);
}

function updateAdvanceListActions() {
  const o = selectedAdvanceNo ? advanceRowsByNo.get(selectedAdvanceNo) : null;
  document.getElementById('advOpenBtn').disabled = !o;
  applyAdvanceActions({ assign: 'advAssignBtn', next: 'advNextBtn', sendBack: 'advSendBackBtn', stepBack: 'advStepBackBtn' }, o);
  refreshAdvanceListTransferBtn(o?.transaction_no);
  showListSerials('advance', o?.transaction_no);
}

async function loadAdvanceOrders() {
  const tbody = document.getElementById('advanceTableBody');
  const phoneCards = document.getElementById('advancePhoneCards');
  tbody.innerHTML = '<tr><td colspan="19" class="cell-msg">Loading...</td></tr>';
  phoneCards.innerHTML = '<div class="oo-mc-empty">Loading...</div>';
  const thisGeneration = ++advanceLoadGeneration;

  const { data, error } = advanceStatusFilter === ADVANCE_TO_FOLLOW_FILTER
    ? await loadAdvanceToFollowRows()
    : await advanceRpc('admin_list_advance_orders', {
      p_search: document.getElementById('orderSearchInput').value.trim() || null,
      p_page: advancePage,
      p_page_size: advancePageSize,
      p_prod_status: advanceStatusFilter,
      ...listSortParam(advanceListSort)
    });
  if (thisGeneration !== advanceLoadGeneration) return; // superseded by a newer search/page
  // (To Follow already read its badges, but the transfer / next-step flags still need this page's rows)
  if (!error) {
    await loadAdvanceToFollow((data || []).map((o) => o.transaction_no));
    if (thisGeneration !== advanceLoadGeneration) return;
  }

  if (error) {
    tbody.innerHTML = `<tr><td colspan="19" class="cell-msg error-text">${escapeHtml(error.message)}${/function|schema cache/i.test(error.message) ? ' - run sql/supabase_advance_orders_drop_old_list_overload.sql (or sql/supabase_online_orders_list_sort.sql if the function is missing).' : ''}</td></tr>`;
    phoneCards.innerHTML = `<div class="oo-mc-empty error-text">${escapeHtml(error.message)}</div>`;
    return;
  }

  (data || []).forEach((o) => advanceRowsByNo.set(String(o.transaction_no), o));
  advanceTransferPlanByNo.clear(); // stock may have moved - re-read the selected row's plan
  if (selectedAdvanceNo && !(data || []).some((o) => String(o.transaction_no) === selectedAdvanceNo)) selectedAdvanceNo = null;
  tbody.innerHTML = !data || data.length === 0
    ? `<tr><td colspan="19" class="cell-msg">No advance orders found${advanceStatusFilter ? ` in ${escapeHtml(advanceStatusFilter)}` : ''}.</td></tr>`
    : advanceRowsHtml(data);
  phoneCards.innerHTML = !data || data.length === 0
    ? `<div class="oo-mc-empty">No advance orders found${advanceStatusFilter ? ` in ${escapeHtml(advanceStatusFilter)}` : ''}.</div>`
    : advancePhoneCardsHtml(data);
  updateAdvanceListActions();
  showListSerials('advance', selectedAdvanceNo, true); // re-read - e.g. serials just tagged at Ready to Ship

  renderPaginationBar(
    document.getElementById('advancePaginationBar'),
    { page: advancePage, pageSize: advancePageSize, totalCount: data?.[0]?.total_count || 0 },
    {
      onPageChange: (newPage) => { advancePage = newPage; loadAdvanceOrders(); },
      onPageSizeChange: (newSize) => { advancePageSize = newSize; advancePage = 1; loadAdvanceOrders(); }
    }
  );
}

// "To Follow" pill: the TO FOLLOW orders (newest first), this page's rows read in parallel with the same
// single-order call refreshAdvanceAfterAction uses - admin_list_advance_orders itself isn't changed.
// Returns { data, error } shaped like admin_list_advance_orders (total_count on every row).
async function loadAdvanceToFollowRows() {
  const { data: tf, error } = await advanceRpc('staff_get_advance_orders_to_follow', {});
  if (error) {
    return { data: null, error: { message: `${error.message}${/function|schema cache/i.test(error.message) ? ' - run sql/supabase_advance_order_to_follow.sql.' : ''}` } };
  }
  (tf || []).forEach((r) => advanceToFollowByNo.set(String(r.transaction_no), r));
  const search = document.getElementById('orderSearchInput').value.trim().toLowerCase();
  const nos = (tf || [])
    .map((r) => String(r.transaction_no))
    .filter((no) => !search || no.toLowerCase().includes(search))
    .sort((a, b) => (Number(b) || 0) - (Number(a) || 0) || b.localeCompare(a));
  const pageNos = nos.slice((advancePage - 1) * advancePageSize, advancePage * advancePageSize);
  const results = await Promise.all(pageNos.map((no) => advanceRpc('admin_list_advance_orders', { p_transaction_no: no })));
  const failed = results.find((r) => r.error);
  if (failed) return { data: null, error: failed.error };
  const rows = results.map((r) => r.data?.[0]).filter(Boolean).map((o) => ({ ...o, total_count: nos.length }));
  return { data: rows, error: null };
}

async function loadAdvanceStatusSummary() {
  const [{ data, error }, toFollow] = await Promise.all([
    advanceRpc('staff_get_advance_order_status_summary', {}),
    advanceRpc('staff_get_advance_orders_to_follow', {})
  ]);
  const counts = new Map((data || []).map((r) => [r.status, Number(r.order_count) || 0]));
  document.querySelectorAll('#advanceStatusBar [data-adv-count]').forEach((el) => {
    if (el.dataset.advCount === ADVANCE_TO_FOLLOW_FILTER) {
      el.textContent = toFollow.error ? '-' : String((toFollow.data || []).length);
      return;
    }
    el.textContent = error ? '-' : String(counts.get(el.dataset.advCount) || 0);
  });
  document.querySelectorAll('#advanceStatusBar [data-adv-status]').forEach((pill) => {
    pill.classList.toggle('active', pill.dataset.advStatus === advanceStatusFilter);
  });
}

// After any action: re-read that one order (it may have left the filtered page), then the list + counts.
async function refreshAdvanceAfterAction(transactionNo) {
  const { data } = await advanceRpc('admin_list_advance_orders', { p_transaction_no: transactionNo });
  const row = data?.[0];
  if (row) {
    advanceRowsByNo.set(String(transactionNo), row);
    await loadAdvanceToFollow([transactionNo]); // e.g. serials just tagged - the TO FOLLOW badge goes away
    if (openAdvanceNo === String(transactionNo)) {
      fillAdvanceCard(row);
      loadAdvanceCardRework(openAdvanceNo);
      loadAdvanceCardSerials(openAdvanceNo); // serials just tagged at Ready to Ship
      loadAdvanceCardLines(openAdvanceNo); // ...so the lines' "No serial yet" tags update too
    }
  }
  loadAdvanceOrders();
  loadAdvanceStatusSummary();
}

// ---- Advance Order document (#advanceCardModal) - same BC document shell as the Online Order card.
function applyAdvanceCardMaximized(maximized) {
  const modal = document.getElementById('advanceCardModal');
  modal.classList.toggle('modal-maximized', maximized);
  modal.querySelector('.modal-panel').classList.toggle('modal-maximized', maximized);
  const btn = document.getElementById('advanceCardMaximizeBtn');
  btn.textContent = maximized ? 'Restore' : 'Maximize';
  btn.title = maximized ? 'Restore this document to a window' : 'Maximize this document to fill the window';
}

function advanceMakerFieldHtml(o, part) {
  const name = advanceMakerName(o, part);
  if (!name) return '<span class="muted">Not assigned</span>';
  const doneAt = o[`${part}_done_at`];
  return `${escapeHtml(name)} ${doneAt
    ? `<span class="badge badge-success">Done ${escapeHtml(advanceDateTime(doneAt))}</span>`
    : '<span class="badge badge-warning">In production</span>'}`;
}

function fillAdvanceCard(o) {
  const status = advanceStatus(o);
  document.getElementById('advanceCardTitle').textContent = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  const badge = document.getElementById('advanceCardPaidBadge');
  badge.textContent = o.fully_paid ? 'Fully Paid' : 'With Balance';
  badge.className = `badge ${o.fully_paid ? 'badge-success' : 'badge-neutral'}`;
  fillAdvanceCardToFollow(o.transaction_no);

  document.getElementById('acProdStatus').innerHTML = advanceStatusBadgeHtml(status)
    + (status === 'Voided' && advanceVoidByNo.has(String(o.transaction_no))
      ? ` <span class="muted">${escapeHtml(advanceVoidText(o.transaction_no))}</span>` : '')
    + (Number(o.open_rework_count) > 0 ? '<span class="oo-rework">&#8634; Rework</span>' : '')
    + (advanceTransferByNo.has(String(o.transaction_no)) ? ` ${advanceTransferBadgeHtml(o.transaction_no)}` : '');
  setCardText('acNeeds', advanceNeedsText(o));
  document.getElementById('acTankMaker').innerHTML = advanceMakerFieldHtml(o, 'tank');
  document.getElementById('acStandMaker').innerHTML = advanceMakerFieldHtml(o, 'stand');
  setCardText('acToShip', o.to_ship_at ? `${advanceDateTime(o.to_ship_at)} by ${o.to_ship_by || '-'}` : '');
  setCardText('acShipped', o.shipped_at ? `${advanceDateTime(o.shipped_at)} by ${o.shipped_by || '-'}` : '');
  fillDeliveredFields('acDeliveredBy', 'acDeliveredAt', { advanceNo: o.transaction_no, delivered: status === 'Delivered' });
  const assigned = advanceAssignedParts(o);
  document.getElementById('advanceCardAssignSummary').textContent = [
    status,
    assigned.length ? `${advanceDoneParts(o).length}/${assigned.length} parts done` : 'no makers yet'
  ].join(' · ');

  setCardText('acTransactionNo', o.transaction_no);
  setCardText('acReceiptNo', o.receipt_no);
  setCardText('acCustomer', o.customer_name);
  setCardText('acDescription', o.order_description);
  setCardText('acOrderDate', [o.order_date, formatTime12(o.order_time)].filter(Boolean).join(' '));
  setCardText('acUser', o.user_id);
  setCardText('acWarehouse', o.warehouse);
  setCardText('acNetAmount', formatAdvanceMoney(o.net_amount));
  setCardText('acDownpayment', formatAdvanceMoney(o.downpayment));
  setCardText('acBalance', formatAdvanceMoney(o.balance));
  setCardText('acFullyPaid', o.fully_paid ? 'Yes' : 'No');
  setCardText('acDatePaid', o.date_paid ? new Date(o.date_paid).toLocaleString() : '');
  document.getElementById('advanceCardGeneralSummary').textContent =
    [o.receipt_no && `Receipt ${o.receipt_no}`, o.order_date, o.warehouse].filter(Boolean).join(' · ');
  document.getElementById('advanceCardPaymentSummary').textContent =
    `Net ${formatAdvanceMoney(o.net_amount) || '0.00'} · Balance ${formatAdvanceMoney(o.balance) || '0.00'}`;

  updateAdvanceCardActions(o);
}

// Delivery Fee on the advance card - per "on the order card.. can we add it there?". Portal only
// (AdvanceOrderProduction.DeliveryFee, sql/supabase_order_card_delivery_fee_walkin_advance.sql), copied
// onto the order's delivery stops; the driver collects Balance + fee. Same people as Assign, + Sales
// Users (sql/supabase_advance_order_fee_sales_user.sql re-checks it).
function canSetAdvanceDeliveryFee() {
  return canAssignOrders() || !!currentSession?.isSalesUser;
}

async function loadAdvanceCardDeliveryFee(transactionNo) {
  const row = document.getElementById('acDeliveryFeeRow');
  const collectRow = document.getElementById('acToCollectRow');
  const show = canSetAdvanceDeliveryFee() && !hidePrices();
  row.classList.toggle('hidden', !show);
  collectRow.classList.add('hidden');
  if (!show) return;
  setCardText('acDeliveryFee', '');
  document.getElementById('acDeliveryFeeEdit').classList.add('hidden');

  const { data, error } = await advanceRpc('staff_get_advance_order_delivery_fee', { p_no: transactionNo });
  if (openAdvanceNo !== String(transactionNo)) return;
  if (error) {
    setCardText('acDeliveryFee', error.message.includes('staff_get_advance_order_delivery_fee')
      ? 'Not set up yet - run sql/supabase_order_card_delivery_fee_walkin_advance.sql.'
      : error.message);
    return;
  }
  const r = (data || [])[0] || {};
  const fee = Number(r.delivery_fee) || 0;
  const editable = !r.delivered && !advanceIsVoided(transactionNo);
  setCardText('acDeliveryFee', fee ? fee.toFixed(2) : '');
  document.getElementById('acDeliveryFee').classList.toggle('hidden', editable);
  document.getElementById('acDeliveryFeeEdit').classList.toggle('hidden', !editable);
  document.getElementById('acDeliveryFeeInput').value = fee ? fee.toFixed(2) : '';

  const balance = Number(advanceRowsByNo.get(String(transactionNo))?.balance) || 0;
  collectRow.classList.toggle('hidden', !fee);
  setCardText('acToCollect', fee ? `${(balance + fee).toFixed(2)} (balance + fee)` : '');
}

async function saveAdvanceCardDeliveryFee() {
  const no = openAdvanceNo;
  if (!no) return;
  const raw = document.getElementById('acDeliveryFeeInput').value.trim();
  const fee = raw === '' ? 0 : parseFloat(raw);
  if (!(fee >= 0)) {
    alert('Enter a delivery fee of 0 or more.');
    return;
  }
  const btn = document.getElementById('acDeliveryFeeSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await advanceRpc('staff_set_advance_order_delivery_fee', { p_no: no, p_delivery_fee: fee });
  btn.disabled = false;
  btn.textContent = 'Save';
  if (error) {
    alert(error.message);
    return;
  }
  if (openAdvanceNo === no) loadAdvanceCardDeliveryFee(no);
}

function fillAdvanceCardToFollow(transactionNo) {
  const el = document.getElementById('advanceCardToFollowBadge');
  if (!el) return;
  const tf = advanceToFollowByNo.get(String(transactionNo));
  const n = Number(tf?.units_to_follow) || 0;
  el.classList.toggle('hidden', !tf?.to_follow);
  el.textContent = tf?.to_follow ? `To Follow · ${n} unit${n === 1 ? '' : 's'} without serial` : '';
  el.title = 'Paid, not released yet - tag the unit(s) at Ready to Ship';
}

function updateAdvanceCardActions(o) {
  applyAdvanceActions({ assign: 'advanceCardAssignBtn', next: 'advanceCardNextBtn', sendBack: 'advanceCardSendBackBtn', stepBack: 'advanceCardStepBackBtn' }, o);
  // Same people who can Ready to Ship (staff_get_advance_order_serial_labels refuses view-only Store Managers).
  const voided = advanceStatus(o) === 'Voided';
  document.getElementById('advanceCardPrintSerialsBtn').classList.toggle('hidden', !canAssignOrders() || voided);
  document.getElementById('advanceCardShowSerialsBtn').classList.toggle('hidden', !canAssignOrders() || voided);
  document.getElementById('advanceCardStatusLinkBtn').classList.toggle('hidden', !!currentSession && isOrderMakerOnly(currentSession));
  document.getElementById('advanceCardMarkPaidBtn').classList.toggle('hidden',
    !currentSession?.isSuperUser || voided || o.fully_paid || !(Number(o.balance) > 0));
  document.getElementById('advanceCardAddCodBtn').classList.toggle('hidden', !canAddAdvanceCodItems(o));
  document.getElementById('advanceCardNewFromCreditBtn').classList.toggle('hidden', !canNewOrderFromCredit(o));
  document.getElementById('advanceCardBody').classList.toggle('no-factbox', !canAssignOrders());
}

// Voided with credit left (sql/supabase_advance_order_credit_order.sql) - same roles as + Add COD Items.
function canNewOrderFromCredit(o) {
  const v = o && advanceVoidByNo.get(String(o.transaction_no));
  return !!(currentSession?.isSuperUser || currentSession?.isSalesUser || currentSession?.isProductionManager)
    && !!v && advanceStatus(o) === 'Voided' && Number(v.void_credit_left) > 0;
}

// ---- Add COD Items (#advCodDialog): per "they want to add new products but it will be COD". The items go on a
// new linked online order, not this one - the POS owns this order's lines and balance
// (sql/supabase_advance_order_cod_addon.sql).
let advCodNo = null;
let advCodClientKey = null;
let advCodLines = [];
let advCodOptions = [];
let advCodSearchGeneration = 0;

function canAddAdvanceCodItems(o) {
  return !!(currentSession?.isSuperUser || currentSession?.isSalesUser || currentSession?.isProductionManager) && !!o
    && !['Voided', 'Shipped', 'Delivered'].includes(advanceStatus(o));
}

function advCodMissingSetupMessage(message) {
  return /could not find the function|schema cache/i.test(message)
    ? `${message} - run sql/supabase_advance_order_cod_addon.sql.` : message;
}

// "COD Add-on Orders" FastTab. Hidden when none (or the SQL isn't run yet).
async function loadAdvanceCardAddOns(transactionNo) {
  const no = String(transactionNo);
  const tab = document.getElementById('advanceCardAddOnsTab');
  tab.classList.add('hidden');
  const { data, error } = await advanceRpc('staff_get_advance_order_cod_addons', { p_no: no });
  if (openAdvanceNo !== no || error || !data?.addons?.length) return;
  const rows = data.addons;
  document.getElementById('advanceCardAddOnsSummary').textContent = hidePrices()
    ? `${rows.length} order${rows.length === 1 ? '' : 's'}`
    : `${rows.length} order${rows.length === 1 ? '' : 's'} · Balance ${money(rows.reduce((sum, r) => sum + (Number(r.balance) || 0), 0))}`;
  document.getElementById('acAddOnsBody').innerHTML = rows.map((r) => `<tr>
      <td>${escapeHtml(r.order_id)}</td>
      <td>${escapeHtml(r.status || '')}</td>
      <td class="num">${hidePrices() ? '' : money(r.total)}</td>
      <td class="num">${hidePrices() ? '' : money(r.balance)}</td>
      <td>${escapeHtml(r.created_by || '')}<br><span class="muted">${escapeHtml(advanceDateTime(r.created_at))}</span></td>
    </tr>`).join('');
  tab.classList.remove('hidden');
}

// 'cod' = + Add COD Items; 'credit' = New Order from Credit on a voided order (same dialog, the credit comes off
// the new order's prices - sql/supabase_advance_order_credit_order.sql).
let advCodMode = 'cod';
let advCodCreditLeft = 0;

async function openAdvCodDialog(transactionNo, mode = 'cod') {
  const no = String(transactionNo);
  advCodNo = no;
  advCodMode = mode === 'credit' ? 'credit' : 'cod';
  advCodCreditLeft = 0;
  advCodClientKey = `${no}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  advCodLines = [];
  advCodOptions = [];
  const credit = advCodMode === 'credit';
  document.getElementById('advCodCaption').textContent = credit ? 'NEW ORDER FROM CREDIT' : 'ADD COD ITEMS';
  document.getElementById('advCodIntro').textContent = credit
    ? 'Loading the credit...'
    : 'These go on a new linked order with the full amount as COD. The advance order and its balance don\'t change.';
  document.getElementById('advCodSaveBtn').textContent = credit ? 'Create Order' : 'Create COD Order';
  document.getElementById('advCodTitle').textContent = credit ? `Voided advance order ${no}` : `Advance order ${no}`;
  document.getElementById('advCodSearch').value = '';
  document.getElementById('advCodQty').value = '1';
  document.getElementById('advCodPrice').value = '';
  document.getElementById('advCodPriceField').classList.toggle('hidden', hidePrices());
  document.getElementById('advCodNote').value = '';
  document.getElementById('advCodOptions').innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
  document.getElementById('advCodError').classList.add('hidden');
  document.getElementById('advCodCustomer').value = advanceRowsByNo.get(no)?.customer_name || '';
  document.getElementById('advCodPhone').value = '';
  document.getElementById('advCodAddress').value = '';
  document.getElementById('advCodFulfillment').value = 'Delivery';
  document.getElementById('advCodSaveBtn').disabled = true;
  renderAdvCodLines();
  syncAdvCodFulfillment();
  document.getElementById('advCodStopHint').classList.add('hidden');
  document.getElementById('advCodDialog').classList.remove('hidden');
  document.getElementById('advCodSearch').focus();

  const [{ data, error }, creditRes] = await Promise.all([
    advanceRpc('staff_get_advance_order_cod_addons', { p_no: no }),
    credit ? advanceRpc('staff_get_advance_order_credit', { p_no: no }) : Promise.resolve(null)
  ]);
  if (advCodNo !== no) return;
  if (error) {
    showAdvCodError(advCodMissingSetupMessage(error.message));
    return;
  }
  if (credit) {
    if (creditRes.error) {
      showAdvCodError(/could not find the function|schema cache/i.test(creditRes.error.message)
        ? `${creditRes.error.message} - run sql/supabase_advance_order_credit_order.sql.` : creditRes.error.message);
      return;
    }
    const c = creditRes.data || {};
    advCodCreditLeft = Number(c.credit_left) || 0;
    if (advCodCreditLeft <= 0) {
      document.getElementById('advCodIntro').textContent = 'This voided order has no credit left.';
      return;
    }
    if (c.needs_super_user && !currentSession?.isSuperUser) {
      document.getElementById('advCodIntro').textContent = 'This order was voided as a REFUND - only a Super User can use it as credit.';
      return;
    }
    document.getElementById('advCodIntro').textContent =
      `${hidePrices() ? 'The credit' : `Credit ${money(advCodCreditLeft)}`} from this voided order comes off the new order's prices; `
      + 'the customer pays the rest the usual way (pay link, COD, or Online Pay at the POS). Any credit left over stays for later.'
      + (c.needs_super_user ? ' It was voided as a REFUND - only continue if the customer never took the money back.' : '');
    renderAdvCodLines();
  }
  // Same name + address as the advance order's stop, so both group as one drop on the delivery calendar.
  if (data?.customer_name) document.getElementById('advCodCustomer').value = data.customer_name;
  document.getElementById('advCodPhone').value = data?.phone || '';
  document.getElementById('advCodAddress').value = data?.address || '';
  if (data?.delivery_date) {
    const hint = document.getElementById('advCodStopHint');
    hint.textContent = `This advance order is scheduled for delivery on ${data.delivery_date}. Keep these details the same and put the new order on that date so both go as one drop.`;
    hint.classList.remove('hidden');
  }
  document.getElementById('advCodSaveBtn').disabled = false;
}

function closeAdvCodDialog() {
  advCodNo = null;
  document.getElementById('advCodDialog').classList.add('hidden');
}

function showAdvCodError(message) {
  const el = document.getElementById('advCodError');
  el.textContent = message;
  el.classList.remove('hidden');
}

function syncAdvCodFulfillment() {
  document.getElementById('advCodAddressField').classList.toggle('hidden', document.getElementById('advCodFulfillment').value !== 'Delivery');
}

async function loadAdvCodOptions() {
  const box = document.getElementById('advCodOptions');
  const query = document.getElementById('advCodSearch').value.trim();
  const generation = ++advCodSearchGeneration;
  if (!query) {
    advCodOptions = [];
    box.innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
    return;
  }
  box.innerHTML = '<div class="muted">Loading...</div>';
  const { data, error } = await advanceRpc('staff_search_advance_cod_items', { p_query: query });
  if (generation !== advCodSearchGeneration || !advCodNo) return;
  if (error) {
    box.innerHTML = `<div class="error-text">${escapeHtml(advCodMissingSetupMessage(error.message))}</div>`;
    return;
  }
  advCodOptions = data?.options || [];
  box.innerHTML = advCodOptions.length
    ? advCodOptions.map((v) => `
      <label class="oo-sb-part"><input type="radio" name="advCodPick" value="${escapeHtml(v.variation_id)}" />
        <span><b>${escapeHtml(v.label || v.name)}</b>
        <small>${escapeHtml([v.item_code, v.sku].filter(Boolean).join(' · '))}${hidePrices() ? '' : ` · list price ${money(v.price)}`}</small></span></label>`).join('')
    : '<div class="muted">No matching products.</div>';
}

function addAdvCodLine() {
  document.getElementById('advCodError').classList.add('hidden');
  const picked = document.querySelector('#advCodOptions input[name="advCodPick"]:checked');
  const option = picked && advCodOptions.find((v) => v.variation_id === picked.value);
  if (!option) return showAdvCodError('Pick the product to add.');
  const quantity = Number(document.getElementById('advCodQty').value);
  if (!Number.isInteger(quantity) || quantity < 1) return showAdvCodError('Quantity must be a whole number, 1 or more.');
  const priceText = document.getElementById('advCodPrice').value.trim();
  const price = hidePrices() || priceText === '' ? null : Number(priceText);
  if (price !== null && (!Number.isFinite(price) || price < 0)) return showAdvCodError('Unit Price can\'t be negative.');
  advCodLines.push({
    variation_id: option.variation_id,
    label: option.label || option.name,
    quantity,
    price,
    list_price: Number(option.price) || 0,
    note: document.getElementById('advCodNote').value.trim() || null
  });
  document.getElementById('advCodSearch').value = '';
  document.getElementById('advCodQty').value = '1';
  document.getElementById('advCodPrice').value = '';
  document.getElementById('advCodNote').value = '';
  document.getElementById('advCodOptions').innerHTML = '<div class="muted">Type part of the name, code or SKU above.</div>';
  renderAdvCodLines();
  document.getElementById('advCodSearch').focus();
}

// Custom Aquarium / Custom Stand: the real calculator pages in an iframe, same as Conversations' Create Order;
// js/calcEmbedLines.js turns what they post into order lines.
const ADV_CALC_KINDS = {
  aquarium: { src: 'WebAquariumCalculator/index.html?embed=gma', title: 'Custom Aquarium' },
  stand: { src: 'WebAquariumCalculator/stand.html?embed=gma', title: 'Custom Stand' }
};
let advCalcKind = null;
let advCalcSnapshot = null;
let advCalcOpenedAt = 0;
let advCalcTimer = null;

function advCalcSendInit() {
  try {
    document.getElementById('advCalcFrame').contentWindow.postMessage({ type: 'rs-calc-embed-init' }, '*');
  } catch (err) {
    // not loaded yet - the next poll retries
  }
}

// 'cod' = Add COD Items' custom build; 'recalc' = Recalculate on an advance order's custom line (advCalcRecalc).
let advCalcMode = 'cod';
let advCalcRecalc = null; // { no, lineNo, quantity, description, currentAmount, fee, clientKey }

function openAdvCalc(kind, mode = 'cod') {
  const cfg = ADV_CALC_KINDS[kind];
  advCalcKind = kind;
  advCalcMode = mode;
  if (mode !== 'recalc') advCalcRecalc = null;
  advCalcSnapshot = null;
  advCalcOpenedAt = Date.now();
  document.getElementById('advCalcTitle').textContent = mode === 'recalc'
    ? `Recalculate line ${advCalcRecalc.lineNo} · ${cfg.title}` : cfg.title;
  document.getElementById('advCalcAddBtn').textContent = mode === 'recalc' ? 'Use this build' : 'Add to list';
  const frame = document.getElementById('advCalcFrame');
  frame.onload = advCalcSendInit;
  frame.src = cfg.src;
  document.getElementById('advCalcModal').classList.remove('hidden');
  clearInterval(advCalcTimer);
  advCalcTimer = setInterval(() => {
    advCalcSendInit();
    renderAdvCalcFooter();
  }, 1500);
  renderAdvCalcFooter();
}

function closeAdvCalc() {
  clearInterval(advCalcTimer);
  advCalcTimer = null;
  advCalcKind = null;
  advCalcMode = 'cod';
  advCalcRecalc = null;
  document.getElementById('advCalcFrame').src = 'about:blank';
  document.getElementById('advCalcModal').classList.add('hidden');
}

function readAdvCalcState() {
  if (!advCalcSnapshot) {
    return {
      lines: [],
      problem: Date.now() - advCalcOpenedAt < 8000
        ? 'Loading the calculator...'
        : "The calculator isn't responding - press Ctrl+F5 to reload this page, then open it again."
    };
  }
  const win = calcEmbedWinFromSnapshot(advCalcSnapshot);
  const missing = calcEmbedMissingFields(win.document, advCalcKind);
  if (missing.length) return { lines: [], problem: `Missing: ${missing.join(', ')}` };
  const r = win.lastResult;
  if (r && !r.ok) return { lines: [], problem: r.error || 'The calculator could not price this - check its fields.' };
  if (!r) return { lines: [], problem: 'Waiting for a price - press Calculate in the calculator.' };
  try {
    // Size stays in the unit staff entered (CM stays CM) - calcEmbedLines.js calcSizeText.
    const lines = advCalcKind === 'stand' ? buildStandCalcLines(win) : buildAquariumCalcLines(win);
    return lines.length ? { lines, problem: '' } : { lines: [], problem: 'Waiting for a price - press Calculate in the calculator.' };
  } catch (err) {
    return { lines: [], problem: `Could not read the quote: ${err.message}` };
  }
}

function renderAdvCalcFooter() {
  if (!advCalcKind) return;
  if (advCalcMode === 'recalc') return renderAdvRecalcFooter();
  const { lines, problem } = readAdvCalcState();
  const btn = document.getElementById('advCalcAddBtn');
  btn.disabled = !lines.length;
  document.getElementById('advCalcLines').textContent = lines.length
    ? lines.map((l) => `${l.quantity} x ${l.item_name}`).join(' + ')
    : problem;
  document.getElementById('advCalcTotal').textContent = lines.length
    ? money(lines.reduce((sum, l) => sum + l.price * l.quantity, 0)) : '-';
}

// ---- Recalculate (advance order custom aquarium / stand line): per "i want to change description or recalculate
// the new custom aquarium" / "the description only then we will be adding new line for Service 150 pesos + the gap".
// The line keeps its item and price and only gets the new build's description. The P150 change fee + the price gap
// goes on a linked COD add-on order as one SERVICES line (sql/supabase_advance_order_recalculate_custom_line.sql).
async function openAdvRecalc(no, line) {
  const { data, error } = await advanceRpc('staff_get_advance_order_line_build_price', { p_no: no, p_line_no: String(line.line_no) });
  if (error) {
    alert(/could not find the function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_advance_order_recalculate_custom_line.sql.` : error.message);
    return;
  }
  advCalcRecalc = {
    no,
    lineNo: String(line.line_no),
    quantity: Math.abs(Number(line.quantity) || 1),
    description: line.description || '',
    currentAmount: Number(data?.current_amount) || 0,
    fee: Number(data?.fee) || 0,
    clientKey: `${no}-${line.line_no}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  };
  openAdvCalc(line.part === 'stand' ? 'stand' : 'aquarium', 'recalc');
}

// The calculator's quote -> the line's new description / price, or what's still missing.
function readAdvRecalcBuild() {
  const { lines, problem } = readAdvCalcState();
  if (!lines.length) return { problem };
  const priced = lines.filter((l) => Number(l.price) > 0);
  const main = priced[0] || lines[0];
  const want = advCalcRecalc.quantity;
  if (Number(main.quantity) !== want) {
    return { problem: `Set the calculator's quantity to ${want} - the same as the order line.` };
  }
  const amount = Math.round(priced.reduce((sum, l) => sum + l.price * l.quantity, 0) * 100) / 100;
  const description = priced.map((l) => l.item_name).join(' + ');
  const note = priced.map((l) => l.note).filter(Boolean).join('\n\n');
  const gap = Math.round((amount - advCalcRecalc.currentAmount) * 100) / 100;
  const charge = Math.round((advCalcRecalc.fee + gap) * 100) / 100;
  return { description, amount, note, gap, charge, problem: '' };
}

function renderAdvRecalcFooter() {
  const b = readAdvRecalcBuild();
  document.getElementById('advCalcAddBtn').disabled = !!b.problem;
  document.getElementById('advCalcLines').textContent = b.problem
    || (hidePrices() ? `New: ${b.description}`
      : `New: ${b.description} · was ${money(advCalcRecalc.currentAmount)} · charge = ${money(advCalcRecalc.fee)} fee ${b.gap < 0 ? '−' : '+'} ${money(Math.abs(b.gap))} difference`);
  document.getElementById('advCalcTotal').textContent = b.problem || hidePrices() ? '-'
    : (b.charge > 0 ? `Charge ${money(b.charge)}` : `Owed back ${money(-b.charge)}`);
}

async function saveAdvRecalc() {
  const r = advCalcRecalc;
  const b = readAdvRecalcBuild();
  if (!r || b.problem) return;
  const priceLines = `Change fee: ${money(r.fee)}\n`
    + `Price difference: ${b.gap < 0 ? '−' : '+'}${money(Math.abs(b.gap))} (was ${money(r.currentAmount)}, new build ${money(b.amount)})\n`;
  const message = `Order change - this will charge ${money(r.fee)} pesos for the change.\n\n`
    + `Line ${r.lineNo}\nFrom: ${r.description.trim()}\nTo: ${b.description}\n\n`
    + priceLines
    + (b.charge > 0
      ? `Total to charge: ${money(b.charge)}\n\nIt goes on a new linked COD order (SERVICES line), collected with the delivery or at pickup. `
        + 'The advance order\'s own price and balance stay the same.'
      : `Nothing to charge - the customer is owed ${money(-b.charge)} back (refund it by hand).`)
    + '\n\nContinue?';
  if (!confirm(message)) return;

  const btn = document.getElementById('advCalcAddBtn');
  btn.disabled = true;
  const { data, error } = await advanceRpc('staff_recalculate_advance_order_line', {
    p_no: r.no,
    p_line_no: r.lineNo,
    p_new_description: b.description,
    p_new_amount: b.amount,
    p_build_note: b.note || null,
    p_client_key: r.clientKey
  });
  btn.disabled = false;
  if (error) {
    alert(/could not find the function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_advance_order_recalculate_custom_line.sql.` : error.message);
    return;
  }
  closeAdvCalc();
  if (openAdvanceNo === r.no) {
    loadAdvanceCardLines(r.no);
    loadAdvanceCardAddOns(r.no);
  }
  alert(`Line ${r.lineNo} changed:\n${data?.old_description?.trim() || '-'}\n→ ${data?.new_description || '-'}\n\n`
    + (data?.order_id
      ? `Charged ${money(data.charge)} (${money(data.fee)} change fee ${Number(data.gap) < 0 ? '−' : '+'} ${money(Math.abs(Number(data.gap)))} difference) `
        + `on COD order ${data.order_id}.\n`
        + (data.fulfillment === 'Delivery'
          ? 'Put it on the same delivery date as the advance order so both go as one drop.'
          : 'No delivery address on file, so it\'s set to Pickup - the cashier collects it with Online Pay on the POS.')
      : `Nothing charged - the customer is owed ${money(-Number(data?.charge || 0))} back.`));
}

function addAdvCalcLines() {
  if (advCalcMode === 'recalc') return saveAdvRecalc();
  const { lines } = readAdvCalcState();
  if (!lines.length) return;
  lines.forEach((l) => advCodLines.push({
    category_code: l.category_code,
    label: l.item_name,
    quantity: l.quantity,
    price: l.price,
    list_price: l.price,
    note: l.note || null
  }));
  renderAdvCodLines();
  closeAdvCalc();
}

function renderAdvCodLines() {
  const lineAmount = (l) => (l.price ?? l.list_price) * l.quantity;
  document.getElementById('advCodLines').innerHTML = advCodLines.length
    ? advCodLines.map((l, index) => `<div style="padding:4px 0; border-bottom:1px solid var(--panel-border);">
        ${l.quantity} x ${escapeHtml(l.label)}${hidePrices() ? '' : ` · ${money(lineAmount(l))}`}
        <button type="button" class="bc-link" data-adv-cod-remove="${index}">Remove</button>
      </div>`).join('')
    : '<div class="muted">No products added yet.</div>';
  const total = advCodLines.reduce((sum, l) => sum + lineAmount(l), 0);
  const applied = Math.min(advCodCreditLeft, total);
  document.getElementById('advCodTotal').textContent = !advCodLines.length || hidePrices() ? ''
    : advCodMode === 'credit'
      ? `Total ${money(total)} · credit −${money(applied)} · customer pays ${money(total - applied)}`
      : `COD total: ${money(total)}`;
}

async function saveAdvCodDialog() {
  const no = advCodNo;
  if (!no) return;
  document.getElementById('advCodError').classList.add('hidden');
  if (!advCodLines.length) return showAdvCodError('Add at least one product with "Add to list".');
  const fulfillment = document.getElementById('advCodFulfillment').value;
  const address = document.getElementById('advCodAddress').value.trim();
  if (fulfillment === 'Delivery' && !address) return showAdvCodError('Enter the delivery address.');

  const credit = advCodMode === 'credit';
  if (credit && advCodCreditLeft <= 0) return showAdvCodError('This voided order has no credit left.');
  const btn = document.getElementById('advCodSaveBtn');
  btn.disabled = true;
  const { data, error } = await advanceRpc(credit ? 'staff_create_order_from_void_credit' : 'staff_create_advance_order_cod_addon', {
    p_no: no,
    p_fulfillment: fulfillment,
    p_address: address || null,
    p_phone: document.getElementById('advCodPhone').value.trim() || null,
    p_client_key: advCodClientKey,
    p_lines: advCodLines.map((l) => (l.category_code
      ? { category_code: l.category_code, item_name: l.label, quantity: l.quantity, price: l.price, note: l.note }
      : { variation_id: l.variation_id, quantity: l.quantity, price: l.price, note: l.note })),
    p_customer_name: document.getElementById('advCodCustomer').value.trim() || null
  });
  btn.disabled = false;
  if (error) {
    return showAdvCodError(credit && /could not find the function|schema cache/i.test(error.message)
      ? `${error.message} - run sql/supabase_advance_order_credit_order.sql.` : advCodMissingSetupMessage(error.message));
  }
  closeAdvCodDialog();
  if (credit) {
    // The badge / button read the void record - refresh it so "credit left" is current.
    if (typeof loadAdvanceToFollow === 'function') await loadAdvanceToFollow([no]);
    const row = advanceRowsByNo.get(no);
    if (openAdvanceNo === no && row) updateAdvanceCardActions(row);
    alert(`Created order ${data?.order_id}.`
      + (hidePrices() ? '' : `\n\nCredit used: ${money(data?.credit_applied)}\nCustomer pays: ${money(data?.customer_pays)}`
        + (Number(data?.credit_left) > 0 ? `\nCredit still left: ${money(data?.credit_left)}` : ''))
      + `\n\n${fulfillment === 'Delivery' ? 'Schedule it on the delivery calendar as usual.' : 'At pickup, the cashier collects any balance with Online Pay on the POS using this order number.'}`
      + '\nThe customer is NOT messaged.');
    return;
  }
  if (openAdvanceNo === no) loadAdvanceCardAddOns(no);
  alert(`Created order ${data?.order_id}${hidePrices() ? '' : ` with ${money(data?.total)} to collect as COD`}.\n\n`
    + (fulfillment === 'Delivery'
      ? 'Put it on the same delivery date as the advance order so both go as one drop.'
      : 'At pickup, the cashier collects it with Online Pay on the POS using this order number.'));
}

function wireAdvCodDialog() {
  document.getElementById('advanceCardAddCodBtn').addEventListener('click', () => openAdvanceNo && openAdvCodDialog(openAdvanceNo));
  document.getElementById('advanceCardNewFromCreditBtn').addEventListener('click', () => openAdvanceNo && openAdvCodDialog(openAdvanceNo, 'credit'));
  let debounce = null;
  document.getElementById('advCodSearch').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(loadAdvCodOptions, 300);
  });
  // Picking a product fills in its list price (still editable).
  document.getElementById('advCodOptions').addEventListener('change', (e) => {
    const v = advCodOptions.find((x) => x.variation_id === e.target.value);
    if (v) document.getElementById('advCodPrice').value = linePriceText(v.price);
  });
  document.getElementById('advCodLines').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-adv-cod-remove]');
    if (!btn) return;
    advCodLines.splice(Number(btn.dataset.advCodRemove), 1);
    renderAdvCodLines();
  });
  document.getElementById('advCodCustomAquariumBtn').addEventListener('click', () => openAdvCalc('aquarium'));
  document.getElementById('advCodCustomStandBtn').addEventListener('click', () => openAdvCalc('stand'));
  document.getElementById('advCalcAddBtn').addEventListener('click', addAdvCalcLines);
  document.getElementById('advCalcCloseBtn').addEventListener('click', closeAdvCalc);
  window.addEventListener('message', (event) => {
    const frame = document.getElementById('advCalcFrame');
    if (!advCalcKind || event.source !== frame.contentWindow || event.data?.type !== 'rs-calc-state') return;
    advCalcSnapshot = event.data;
    renderAdvCalcFooter();
  });
  document.getElementById('advCodFulfillment').addEventListener('change', syncAdvCodFulfillment);
  document.getElementById('advCodAddLineBtn').addEventListener('click', addAdvCodLine);
  document.getElementById('advCodSaveBtn').addEventListener('click', saveAdvCodDialog);
  document.getElementById('advCodCancelBtn').addEventListener('click', closeAdvCodDialog);
  document.getElementById('advCodCloseBtn').addEventListener('click', closeAdvCodDialog);
}

// "Paid on Portal" rows under the Payment FastTab (sql/supabase_advance_order_portal_payments.sql):
// delivery remits + Super User Mark Fully Paid. Hidden when none (or the SQL isn't run yet).
async function loadAdvanceCardPortalPayments(transactionNo) {
  const no = String(transactionNo);
  const wrap = document.getElementById('acPortalPaymentsWrap');
  wrap.classList.add('hidden');
  if (hidePrices()) return;
  const { data, error } = await advanceRpc('staff_list_advance_order_portal_payments', { p_no: no });
  if (openAdvanceNo !== no || error || !data?.length) return;
  document.getElementById('acPortalPaymentsBody').innerHTML = data.map((p) => `<tr>
      <td>${escapeHtml(advanceDateTime(p.recorded_at_utc))}</td>
      <td class="num">${formatAdvanceMoney(p.amount)}</td>
      <td>${escapeHtml(p.method_name || '')}${p.reference ? `<br><span class="muted">${escapeHtml(p.reference)}</span>` : ''}</td>
      <td>${escapeHtml(p.source || '')}</td>
      <td>${escapeHtml(p.recorded_by || '')}</td>
      <td>${p.pos_absorbed_at_utc
        ? `<span class="badge badge-success" title="Written onto the POS order ${escapeHtml(advanceDateTime(p.pos_absorbed_at_utc))}">In POS</span>`
        : '<span class="badge badge-neutral" title="The POS takes it in at its next Pay In Full on this order">Not yet</span>'}</td>
    </tr>`).join('');
  wrap.classList.remove('hidden');
}

// Mark Fully Paid (Super Users): the whole remaining balance, one payment method. advPayId is made once
// per dialog and reused on a retry, so a lost reply can't record the payment twice.
let advPayNo = null;
let advPayId = null;
let advPayMethodsPromise = null;

function newAdvPayId() {
  if (window.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.random() * 16 | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

async function openAdvPayDialog(no) {
  const o = advanceRowsByNo.get(String(no));
  if (!o) return;
  advPayNo = String(no);
  advPayId = newAdvPayId();
  const errorEl = document.getElementById('advPayError');
  errorEl.classList.add('hidden');
  document.getElementById('advPayTitle').textContent = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  document.getElementById('advPayAmount').textContent = `₱${Number(o.balance || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  document.getElementById('advPayReference').value = '';
  const select = document.getElementById('advPayMethod');
  select.innerHTML = '<option value="">Loading...</option>';
  document.getElementById('advPayDialog').classList.remove('hidden');

  if (!advPayMethodsPromise) {
    advPayMethodsPromise = supabaseClient.rpc('staff_list_delivery_payment_methods', {
      p_username: currentSession.username,
      p_password: currentSession.password
    }).then(({ data, error }) => {
      if (error) { advPayMethodsPromise = null; throw error; }
      return data || [];
    });
  }
  try {
    const methods = await advPayMethodsPromise;
    select.innerHTML = methods.map((m) => `<option value="${escapeHtml(m.code)}">${escapeHtml(m.name)}</option>`).join('');
  } catch (err) {
    select.innerHTML = '';
    errorEl.textContent = `Could not load payment methods: ${err.message}`;
    errorEl.classList.remove('hidden');
  }
}

function closeAdvPayDialog() {
  document.getElementById('advPayDialog').classList.add('hidden');
}

async function saveAdvPayDialog() {
  const no = advPayNo;
  const errorEl = document.getElementById('advPayError');
  const method = document.getElementById('advPayMethod').value;
  if (!method) {
    errorEl.textContent = 'Pick a payment method.';
    errorEl.classList.remove('hidden');
    return;
  }
  const btn = document.getElementById('saveAdvPayBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await advanceRpc('admin_advance_order_mark_fully_paid', {
    p_payment_id: advPayId,
    p_no: no,
    p_method_code: method,
    p_reference: document.getElementById('advPayReference').value.trim() || null
  });
  btn.disabled = false;
  btn.textContent = 'Mark Fully Paid';
  if (error) {
    errorEl.textContent = error.message.includes('admin_advance_order_mark_fully_paid')
      ? 'Not set up yet - run sql/supabase_advance_order_portal_payments.sql.'
      : error.message;
    errorEl.classList.remove('hidden');
    return;
  }
  closeAdvPayDialog();
  await refreshAdvanceAfterAction(no);
  if (openAdvanceNo === no) loadAdvanceCardPortalPayments(no);
}

function openAdvanceCard(transactionNo) {
  const o = advanceRowsByNo.get(String(transactionNo));
  if (!o) return;
  openAdvanceNo = String(o.transaction_no);
  fillAdvanceCard(o);
  document.getElementById('advanceCardModal').classList.remove('hidden');
  const cardNo = openAdvanceNo;
  if (!advanceToFollowByNo.has(cardNo)) {
    // opened from somewhere other than the list - read its TO FOLLOW state now
    loadAdvanceToFollow([cardNo]).then(() => { if (openAdvanceNo === cardNo) fillAdvanceCardToFollow(cardNo); });
  }
  loadAdvanceCardLines(openAdvanceNo);
  loadAdvanceCardRework(openAdvanceNo);
  loadAdvanceCardDeliveryFee(openAdvanceNo);
  loadAdvanceCardPortalPayments(openAdvanceNo);
  loadAdvanceCardTransfers(openAdvanceNo);
  loadAdvanceCardAddOns(openAdvanceNo);
  loadAdvanceCardBranchDrop(openAdvanceNo);
  renderSerialsFactbox('advanceCard', []); // clear the previous order's while loading
  loadAdvanceCardSerials(openAdvanceNo);
}

// "Stock Transfers" FastTab + the Request Stock Transfer button: the order's linked transfer lines, and
// what's still short at its branch (staff_get_advance_order_transfer_plan). Hidden when there's nothing
// linked and nothing to request; the button only for people the server says can request.
async function loadAdvanceCardTransfers(transactionNo) {
  const no = String(transactionNo);
  const tab = document.getElementById('advanceCardTransfersTab');
  const btn = document.getElementById('advanceCardRequestTransferBtn');
  btn.classList.add('hidden');
  const [transfers, plan, status] = await Promise.all([
    advanceRpc('staff_get_advance_order_transfers', { p_no: no }),
    advanceRpc('staff_get_advance_order_transfer_plan', { p_no: no }),
    advanceRpc('staff_get_advance_order_transfer_status', { p_nos: [no] })
  ]);
  if (openAdvanceNo !== no) return;
  if (!status.error) {
    advanceTransferByNo.delete(no);
    (status.data || []).forEach((r) => advanceTransferByNo.set(String(r.transaction_no), r));
    const o = advanceRowsByNo.get(no);
    if (o) { // Status picks up the transfer stage (same markup as fillAdvanceCard)
      document.getElementById('acProdStatus').innerHTML = advanceStatusBadgeHtml(advanceStatus(o))
        + (advanceStatus(o) === 'Voided' && advanceVoidByNo.has(no)
          ? ` <span class="muted">${escapeHtml(advanceVoidText(no))}</span>` : '')
        + (Number(o.open_rework_count) > 0 ? '<span class="oo-rework">&#8634; Rework</span>' : '')
        + (advanceTransferByNo.has(no) ? ` ${advanceTransferBadgeHtml(no)}` : '');
    }
  }
  if (transfers.error) { // not set up yet / not allowed - leave the card as it was
    tab.classList.add('hidden');
    return;
  }

  const rows = transfers.data || [];
  const planRows = plan.error ? [] : plan.data || [];
  if (!plan.error) advanceTransferPlanByNo.set(no, planRows);
  const shortRows = planRows.filter((r) => Number(r.short) > 0);
  btn.classList.toggle('hidden', advanceIsVoided(no) || !advanceCanRequestTransfer(planRows));
  if (selectedAdvanceNo === no) updateAdvanceListActions();

  tab.classList.toggle('hidden', !rows.length && !shortRows.length);
  const t = advanceTransferByNo.get(no);
  document.getElementById('advanceCardTransfersSummary').textContent = t
    ? `${t.stage} · ${t.docs}`
    : shortRows.length ? `${shortRows.reduce((s, r) => s + Number(r.short), 0)} unit(s) not in stock at ${planRows[0]?.order_warehouse || 'this branch'}` : '';

  const qty = (v) => Number(v) || 0;
  document.getElementById('acTransfersBody').innerHTML = rows.length ? rows.map((r) => {
    const open = qty(r.qty_shipped) - qty(r.qty_received) - qty(r.qty_returned) - qty(r.qty_written_off);
    const lineState = r.posted
      ? (qty(r.qty_received) >= qty(r.qty_requested) ? '<span class="badge badge-success">Received</span>' : `<span class="badge badge-neutral">${escapeHtml(r.status || 'Posted')}</span>`)
      : qty(r.qty_shipped) < qty(r.qty_requested) ? '<span class="badge badge-warning">Requested</span>'
        : open > 0 ? '<span class="badge badge-primary">In transit</span>' : `<span class="badge badge-neutral">${escapeHtml(r.status || '')}</span>`;
    return `<tr>
      <td><a href="${r.posted ? 'posted-transfer-orders.html' : 'transfer-orders.html'}?doc=${encodeURIComponent(r.doc_no)}" target="_blank" rel="noopener">${escapeHtml(r.doc_no)}</a></td>
      <td>${escapeHtml(r.from_warehouse || '')} &rarr; ${escapeHtml(r.to_warehouse || '')}</td>
      <td style="white-space:normal;">${escapeHtml(r.item_no || '')}${r.variant_name ? ` <span class="muted">(${escapeHtml(r.variant_name)})</span>` : ''}<div class="muted" style="font-size:12px;">${escapeHtml(r.description || '')}</div></td>
      <td class="num">${qty(r.qty_requested)}</td>
      <td class="num">${qty(r.qty_shipped)}</td>
      <td class="num">${qty(r.qty_received)}</td>
      <td>${lineState}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="7" class="cell-msg">No stock transfer for this order yet.</td></tr>';

  document.getElementById('acTransfersShort').innerHTML = shortRows.length
    ? `<p class="muted" style="margin:8px 0 0;">Not in stock at <b>${escapeHtml(planRows[0]?.order_warehouse || 'this branch')}</b>: ${shortRows.map((r) => {
      const where = (r.sources || []).map((s) => `${escapeHtml(s.warehouse)} ${qty(s.available)}`).join(', ');
      return `${escapeHtml(r.item_code)}${r.variant_name ? ` (${escapeHtml(r.variant_name)})` : ''} &times;${qty(r.short)}${where ? ` <span class="muted">- in stock at ${where}</span>` : ' <span class="muted">- no other warehouse has it (needs a maker)</span>'}`;
    }).join(' · ')}</p>`
    : '';
}

// ---- Request Stock Transfer (#advTransferDialog): one transfer From the picked warehouse To the order's
// branch, each line carrying the order's ID (staff_create_advance_order_transfer).
function advTransferAvailableAt(row, warehouseId) {
  return Number((row.sources || []).find((s) => s.warehouse_id === warehouseId)?.available) || 0;
}

// Something short at the branch that another warehouse has, and the server says this user may request.
function advanceCanRequestTransfer(planRows) {
  return !!planRows?.[0]?.can_request && planRows.some((r) => Number(r.short) > 0 && (r.sources || []).length);
}

function advTransferShortRows() {
  return (advanceTransferPlanByNo.get(String(advTransferNo)) || []).filter((r) => Number(r.short) > 0);
}

// Reads the order's plan into advanceTransferPlanByNo (once until dropped). Returns the rows, or null on error.
async function loadAdvanceTransferPlan(no) {
  const key = String(no);
  if (advanceTransferPlanByNo.has(key)) return advanceTransferPlanByNo.get(key);
  const { data, error } = await advanceRpc('staff_get_advance_order_transfer_plan', { p_no: key });
  if (error) return null;
  advanceTransferPlanByNo.set(key, data || []);
  return data || [];
}

// List button: enabled for the selected row once its plan says a transfer can be requested.
async function refreshAdvanceListTransferBtn(no) {
  const btn = document.getElementById('advRequestTransferBtn');
  if (!no) { btn.disabled = true; return; }
  if (advanceIsVoided(no)) {
    btn.disabled = true;
    btn.title = 'This order was voided on the POS';
    return;
  }
  const key = String(no);
  if (!advanceTransferPlanByNo.has(key)) {
    btn.disabled = true;
    await loadAdvanceTransferPlan(key);
    if (selectedAdvanceNo !== key) return;
  }
  const plan = advanceTransferPlanByNo.get(key);
  btn.disabled = !advanceCanRequestTransfer(plan);
  btn.title = btn.disabled
    ? (plan?.length && !plan[0].can_request ? "You can't request transfers for this order" : 'Nothing on this order is short at its branch, or no other warehouse has it')
    : 'Request the missing stock from another warehouse on a Transfer Order linked to this order';
}

async function requestAdvanceTransfer(no) {
  if (advanceIsVoided(no)) { window.alert('This advance order was voided on the POS - nothing can be requested for it.'); return; }
  const plan = await loadAdvanceTransferPlan(no);
  if (!plan) { window.alert("Could not check this order's stock - run sql/supabase_advance_order_transfer_link.sql if it's not set up yet."); return; }
  if (!advanceCanRequestTransfer(plan)) { window.alert('Nothing on this order needs a transfer right now.'); return; }
  openAdvTransferDialog(no);
}

function renderAdvTransferLines() {
  const fromId = document.getElementById('advTransferFrom').value;
  const rows = advTransferShortRows();
  document.getElementById('advTransferLines').innerHTML = rows.map((r, i) => {
    const avail = advTransferAvailableAt(r, fromId);
    const qty = Math.min(Number(r.short), avail);
    return `<tr>
      <td style="white-space:normal;">${escapeHtml(r.item_code)}${r.variant_name ? ` <span class="muted">(${escapeHtml(r.variant_name)})</span>` : ''}<div class="muted" style="font-size:12px;">${escapeHtml(r.description || '')}</div></td>
      <td class="num">${Number(r.short)}</td>
      <td class="num">${avail}</td>
      <td class="num"><input type="number" min="0" max="${Math.min(Number(r.short), avail)}" step="1" value="${qty}" data-adv-transfer-row="${i}" style="width:70px;"${avail ? '' : ' disabled'} /></td>
    </tr>`;
  }).join('');
}

function openAdvTransferDialog(no) {
  advTransferNo = String(no);
  const o = advanceRowsByNo.get(advTransferNo);
  const rows = advTransferShortRows();
  if (!o || !rows.length) return;
  // From choices: every warehouse holding any short item - production first, then the one covering most.
  const byId = new Map();
  rows.forEach((r) => (r.sources || []).forEach((s) => {
    const e = byId.get(s.warehouse_id) || { ...s, covers: 0 };
    e.covers += Math.min(Number(r.short), Number(s.available) || 0);
    byId.set(s.warehouse_id, e);
  }));
  const froms = [...byId.values()].sort((a, b) => (b.is_production - a.is_production) || (b.covers - a.covers) || a.warehouse.localeCompare(b.warehouse));
  document.getElementById('advTransferTitle').textContent = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  document.getElementById('advTransferTo').textContent = rows[0]?.order_warehouse || o.warehouse || '';
  document.getElementById('advTransferFrom').innerHTML = froms.map((f) =>
    `<option value="${escapeHtml(f.warehouse_id)}">${escapeHtml(f.warehouse)}${f.is_production ? ' (production)' : ''}</option>`).join('');
  renderAdvTransferLines();
  document.getElementById('advTransferError').classList.add('hidden');
  document.getElementById('advTransferDialog').classList.remove('hidden');
}

function closeAdvTransferDialog() {
  document.getElementById('advTransferDialog').classList.add('hidden');
}

async function saveAdvTransferDialog() {
  const no = advTransferNo;
  const rows = advTransferShortRows();
  const errorEl = document.getElementById('advTransferError');
  const lines = [...document.querySelectorAll('#advTransferLines [data-adv-transfer-row]')]
    .map((input) => ({ r: rows[Number(input.dataset.advTransferRow)], qty: parseFloat(input.value) || 0, max: Number(input.max) || 0 }))
    .filter((l) => l.r && l.qty > 0);
  const over = lines.find((l) => l.qty > l.max);
  if (!lines.length || over) {
    errorEl.textContent = over ? `${over.r.item_code}: at most ${over.max}.` : 'Enter a quantity on at least one line.';
    errorEl.classList.remove('hidden');
    return;
  }
  const btn = document.getElementById('saveAdvTransferBtn');
  btn.disabled = true;
  btn.textContent = 'Requesting...';
  const { data, error } = await advanceRpc('staff_create_advance_order_transfer', {
    p_no: no,
    p_from_warehouse_id: document.getElementById('advTransferFrom').value,
    p_lines: lines.map((l) => ({ item_code: l.r.item_code, variant_id: l.r.variant_id || null, qty: l.qty }))
  });
  btn.disabled = false;
  btn.textContent = 'Request';
  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    return;
  }
  closeAdvTransferDialog();
  window.alert(`Transfer ${data} requested from ${document.getElementById('advTransferFrom').selectedOptions[0]?.textContent || 'the warehouse'}. When it's received at the branch, the unit(s) are held for this order and Ready to Ship picks them up.`);
  advanceTransferPlanByNo.delete(no);
  await refreshAdvanceAfterAction(no);
  if (openAdvanceNo === no) loadAdvanceCardTransfers(no);
}

async function loadAdvanceCardLines(transactionNo) {
  const myGeneration = ++advanceCardLoadGeneration;
  const tbody = document.getElementById('advanceCardLinesBody');
  const tfoot = document.getElementById('advanceCardLinesFoot');
  tbody.innerHTML = '<tr><td colspan="9" class="cell-msg">Loading...</td></tr>';
  tfoot.innerHTML = '';
  document.getElementById('advanceExchangeBtn').classList.add('hidden');
  ItemStockFactbox.clear(document.getElementById('advanceCardStockPart'), 'Loading...');

  const [{ data, error }, serialStatus, lineChanges, addOnLines] = await Promise.all([
    advanceRpc('staff_list_advance_order_lines', { p_no: transactionNo }),
    advanceRpc('staff_get_advance_order_line_serial_status', { p_no: transactionNo }),
    // Change Item history -> "Changed" badge (sql/supabase_advance_order_change_item_description_fix.sql;
    // quiet until it's run).
    advanceRpc('staff_list_advance_order_line_changes', { p_no: transactionNo }),
    // Linked COD add-on orders' lines (Recalculate's service charge, + Add COD Items) shown under this order's
    // lines (sql/supabase_advance_order_addon_lines.sql; quiet until it's run).
    advanceRpc('staff_list_advance_order_addon_lines', { p_no: transactionNo })
  ]);
  if (myGeneration !== advanceCardLoadGeneration) return; // closed or another order opened meanwhile

  if (error) {
    tbody.innerHTML = `<tr><td colspan="9" class="cell-msg error-text">${escapeHtml(error.message)}</td></tr>`;
    ItemStockFactbox.clear(document.getElementById('advanceCardStockPart'), 'Lines did not load.');
    return;
  }
  // Stock FactBox (js/itemStockFactbox.js) - each line's on-hand, the badge at the order's warehouse.
  ItemStockFactbox.setTagHandler(document.getElementById('advanceCardStockPart'),
    canTagFulfilledSerials() ? (itemCode) => openTagSerialsDialog('advance', transactionNo, itemCode) : null);
  ItemStockFactbox.setFulfilled(document.getElementById('advanceCardStockPart'), transactionNo,
    advanceFulfilledStatus(advanceRowsByNo.get(String(transactionNo))));
  // POS PAYMENT lines (CASH, GCASH...) are money received, not goods - kept out of the FactBox and totals.
  const isPaymentLine = (l) => (l.type || '').toUpperCase() === 'PAYMENT';
  ItemStockFactbox.load(document.getElementById('advanceCardStockPart'), (data || []).filter((l) => !isPaymentLine(l)).map((l) => ({
    item_code: l.item_no,
    label: l.description,
    quantity: l.quantity,
    warehouse: advanceRowsByNo.get(String(transactionNo))?.warehouse
  })), transactionNo);
  // Serial-tracked lines get "No serial yet" (or "n/m no serial") until tagged at Ready to Ship, then
  // "Serial ✓". Quiet when supabase_advance_order_to_follow.sql isn't run yet.
  const serialByLine = new Map((serialStatus.error ? [] : serialStatus.data || [])
    .filter((s) => s.needs_serial)
    .map((s) => [String(s.line_no), s]));
  const serialTagHtml = (lineNo) => {
    const s = serialByLine.get(String(lineNo));
    if (!s) return '';
    const untagged = Number(s.quantity_untagged) || 0;
    if (!untagged) return ' <span class="badge badge-success" title="Every unit on this line has a serial">Serial &#10003;</span>';
    const qty = Number(s.quantity) || 0;
    return ` <span class="badge badge-warning" title="Not in stock / not released yet - tag at Ready to Ship">${untagged < qty ? `${untagged}/${qty} ` : ''}No serial yet</span>`;
  };
  const changesByLine = new Map();
  for (const c of (lineChanges.error ? [] : lineChanges.data || [])) {
    const key = String(c.line_no);
    if (!changesByLine.has(key)) changesByLine.set(key, []);
    changesByLine.get(key).push(c);
  }
  const changedTagHtml = (lineNo) => {
    const list = changesByLine.get(String(lineNo));
    if (!list?.length) return '';
    const title = list.map((c) => `Was: ${c.old_description || '-'}\nNow: ${c.new_description || '-'}\nBy ${c.changed_by || '-'}, ${
      c.changed_at ? new Date(c.changed_at).toLocaleString() : ''}`).join('\n\n');
    return ` <span class="badge badge-neutral" style="cursor:help;" title="${escapeHtml(title)}">Changed${list.length > 1 ? ` ×${list.length}` : ''}</span>`;
  };
  const lines = data || [];
  advanceCardLines = lines;
  document.getElementById('advanceExchangeBtn').classList.toggle('hidden',
    !canChangeAdvanceOrderLineItem(advanceRowsByNo.get(String(transactionNo))) || !exchangeSourceLines().length);
  if (!lines.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="cell-msg">No line items found for this order.</td></tr>';
    return;
  }

  const canChange = canChangeAdvanceOrderLineItem(advanceRowsByNo.get(String(transactionNo)));
  tbody.innerHTML = lines.map((l) => `
    <tr${isPaymentLine(l) ? ' class="muted" title="Payment received - not counted in the line totals"' : ''}>
      <td>${escapeHtml(l.line_no ?? '')}</td>
      <td>${escapeHtml(l.type || '')}</td>
      <td${l.category && l.category !== l.item_no ? ` title="POS category: ${escapeHtml(l.category)}"` : ''}>${escapeHtml(l.item_no || '')}</td>
      <td style="white-space:normal;">${escapeHtml(l.description || '')}${l.part ? ` <span class="badge badge-neutral" title="Suggested maker">${l.part === 'tank' ? 'Tank' : 'Stand'}</span>` : ''}${serialTagHtml(l.line_no)}${changedTagHtml(l.line_no)}${canChange && (l.type || '').toUpperCase() === 'ITEM' ? changeItemLinkHtml(l.line_no) : ''}${canChange && l.part && (l.type || '').toUpperCase() === 'ITEM'
        ? ` <button type="button" class="bc-link" data-recalc-line="${escapeHtml(String(l.line_no))}" title="Rebuild this custom ${l.part === 'stand' ? 'stand' : 'aquarium'} in the calculator - new description; change fee + price difference goes on a COD order">Recalculate</button>` : ''}</td>
      <td class="num">${l.quantity ?? ''}</td>
      <td class="num">${formatAdvanceMoney(l.price)}</td>
      <td class="num">${formatAdvanceMoney(l.discount)}</td>
      <td class="num">${formatAdvanceMoney(l.gross_amount)}</td>
      <td class="num">${formatAdvanceMoney(l.net_amount)}</td>
    </tr>`).join('')
    // COD add-on lines - on their own AO- order, so not in this order's totals below.
    + (addOnLines.error ? [] : addOnLines.data || []).map((a) => `
    <tr style="background:var(--row-alt, rgba(0,0,0,0.03));" title="On COD order ${escapeHtml(a.order_id)} (${escapeHtml(a.order_status || '')}) - collected separately, not in this order's total">
      <td>${escapeHtml(a.order_id)}</td>
      <td><span class="badge badge-warning">COD</span></td>
      <td>${escapeHtml(a.item_code || '')}</td>
      <td style="white-space:normal;">${escapeHtml(a.description || '')}
        <div class="muted" style="font-size:12px;">On COD order ${escapeHtml(a.order_id)} · ${escapeHtml(a.order_status || '')}${hidePrices() ? '' : ` · order balance ${formatAdvanceMoney(a.order_balance)}`} · not in this order's total</div></td>
      <td class="num">${a.quantity ?? ''}</td>
      <td class="num">${formatAdvanceMoney(a.price)}</td>
      <td class="num">${formatAdvanceMoney(0)}</td>
      <td class="num">${formatAdvanceMoney(a.net_amount)}</td>
      <td class="num">${formatAdvanceMoney(a.net_amount)}</td>
    </tr>`).join('');

  const goodsLines = lines.filter((l) => !isPaymentLine(l));
  const sum = (key) => goodsLines.reduce((total, l) => total + (Number(l[key]) || 0), 0);
  tfoot.innerHTML = `<tr>
    <td>Total</td><td></td><td></td><td></td><td class="num">${sum('quantity')}</td>
    <td></td><td class="num">${formatAdvanceMoney(sum('discount'))}</td>
    <td class="num">${formatAdvanceMoney(sum('gross_amount'))}</td><td class="num">${formatAdvanceMoney(sum('net_amount'))}</td></tr>`;
}

async function loadAdvanceCardRework(transactionNo) {
  const tab = document.getElementById('advanceCardReworkTab');
  const { data, error } = await advanceRpc('staff_list_advance_order_rework', { p_no: transactionNo });
  if (openAdvanceNo !== String(transactionNo)) return;
  const rows = error ? [] : (data || []);
  tab.classList.toggle('hidden', !rows.length);
  document.getElementById('advanceCardReworkSummary').textContent = rows.length
    ? `${rows.length} time${rows.length === 1 ? '' : 's'}${rows.some((r) => !r.fixed_at) ? ' · open' : ''}` : '';
  document.getElementById('acReworkBody').innerHTML = rows.map((r) => `
    <tr>
      <td>${escapeHtml(advanceDateTime(r.sent_back_at))}<div class="muted">${escapeHtml(r.sent_back_by || '')}</div></td>
      <td>${escapeHtml(advancePartLabel(r.part))}</td>
      <td style="white-space:normal;">${escapeHtml(r.reason || '')}</td>
      <td>${escapeHtml(r.was_done_by || '-')}</td>
      <td>${r.fixed_at ? escapeHtml(advanceDateTime(r.fixed_at)) : '<span class="oo-rework">Open</span>'}</td>
    </tr>`).join('');
}

function closeAdvanceCard() {
  openAdvanceNo = null;
  advanceCardLoadGeneration++;
  document.getElementById('advanceCardModal').classList.add('hidden');
}

// ---- Assign (reuses the Online Order #assignDialog markup - its online wiring isn't set up in this mode).
async function openAdvanceAssignDialog(transactionNo) {
  const o = advanceRowsByNo.get(String(transactionNo));
  if (!o || !canAssignOrders()) return;
  await loadProductionMembers();
  advanceAssignNo = String(o.transaction_no);

  document.getElementById('assignDialogTitle').textContent = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  document.getElementById('assignDialogLede').textContent =
    `${advanceNeedsText(o)}. It moves to Assigned once a maker is set; each maker marks their part Production Done from My Assignments.`;
  // Advance order lines are free-typed at the POS, so both makers are always offered.
  document.getElementById('assignTankRow').classList.remove('hidden');
  document.getElementById('assignStandRow').classList.remove('hidden');
  const current = {
    assigned_tank_maker: o.tank_maker, assigned_tank_maker_name: o.tank_maker_name,
    assigned_stand_maker: o.stand_maker, assigned_stand_maker_name: o.stand_maker_name
  };
  document.getElementById('assignTankSelect').innerHTML = assignOptionsHtml(current, 'tank');
  document.getElementById('assignStandSelect').innerHTML = assignOptionsHtml(current, 'stand');
  const missing = ['tank', 'stand']
    .filter((p) => !productionMembers.some((m) => (m.staff_roles || []).includes(MAKER_ROLES[p].staffRole)))
    .map((p) => MAKER_ROLES[p].label);
  // Stock already coming on a linked transfer - makers are only needed for what it doesn't cover.
  const transfer = advanceTransferByNo.get(String(o.transaction_no));
  const transferHint = transfer
    ? `Stock is coming from ${transfer.from_warehouses || 'another warehouse'} on ${transfer.docs} (${transfer.stage}) - assign makers only for what that transfer doesn't cover (e.g. custom lines). `
    : '';
  document.getElementById('assignDialogHint').textContent = transferHint + (productionMembersError
    ? `Could not load the staff list: ${productionMembersError}`
    : missing.length ? `No active staff has the ${missing.join(' / ')} role yet - tick it in User Setup > (employee) > Roles.` : '');
  document.getElementById('assignDialogError').classList.add('hidden');
  document.getElementById('assignDialog').classList.remove('hidden');
}

function closeAdvanceAssignDialog() {
  advanceAssignNo = null;
  document.getElementById('assignDialog').classList.add('hidden');
}

async function saveAdvanceAssignDialog() {
  const no = advanceAssignNo;
  const o = no && advanceRowsByNo.get(no);
  if (!o) return closeAdvanceAssignDialog();
  const picks = [['tank', 'assignTankSelect'], ['stand', 'assignStandSelect']]
    .map(([part, id]) => [part, document.getElementById(id).value || null])
    .filter(([part, value]) => value !== (o[`${part}_maker`] || null));
  if (!picks.length) return closeAdvanceAssignDialog();

  const btn = document.getElementById('saveAssignDialogBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  const failures = [];
  for (const [part, value] of picks) {
    const { error } = await advanceRpc('staff_assign_advance_order_maker', { p_no: no, p_role: part, p_username: value });
    if (error) failures.push(`${advancePartLabel(part)}: ${error.message}`);
  }
  btn.disabled = false;
  btn.textContent = 'OK';
  await refreshAdvanceAfterAction(no);

  if (failures.length) {
    const errorEl = document.getElementById('assignDialogError');
    errorEl.textContent = failures.join(' · ');
    errorEl.classList.remove('hidden');
    return;
  }
  closeAdvanceAssignDialog();
}

// ---- Send Back (reuses #sendBackDialog markup).
function openAdvanceSendBackDialog(transactionNo) {
  const o = advanceRowsByNo.get(String(transactionNo));
  if (!o || !advanceDoneParts(o).length) return;
  advanceSendBackNo = String(o.transaction_no);
  document.getElementById('sendBackTitle').textContent = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;
  document.getElementById('sendBackParts').innerHTML = advanceDoneParts(o).map((part) => `
    <label class="oo-sb-part"><input type="checkbox" value="${part}" />
      <span><b>${escapeHtml(advancePartLabel(part))}</b> - ${escapeHtml(advanceMakerName(o, part))}<small>Done ${escapeHtml(advanceDateTime(o[`${part}_done_at`]))}</small></span></label>`).join('');
  document.getElementById('sendBackReason').value = '';
  document.getElementById('sendBackError').classList.add('hidden');
  document.getElementById('sendBackDialog').classList.remove('hidden');
  document.getElementById('sendBackReason').focus();
}

function closeAdvanceSendBackDialog() {
  advanceSendBackNo = null;
  document.getElementById('sendBackDialog').classList.add('hidden');
}

async function saveAdvanceSendBack() {
  const no = advanceSendBackNo;
  const errorEl = document.getElementById('sendBackError');
  const parts = [...document.querySelectorAll('#sendBackParts input:checked')].map((i) => i.value);
  const reason = document.getElementById('sendBackReason').value.trim();
  const fail = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
  if (!parts.length) return fail('Pick at least one part to send back.');
  if (!reason) return fail('Please give a reason so the maker knows what to fix.');

  const btn = document.getElementById('saveSendBackBtn');
  btn.disabled = true;
  const failures = [];
  for (const part of parts) {
    const { error } = await advanceRpc('staff_send_back_advance_order', { p_no: no, p_part: part, p_reason: reason });
    if (error) failures.push(`${advancePartLabel(part)}: ${error.message}`);
  }
  btn.disabled = false;
  await refreshAdvanceAfterAction(no);
  if (failures.length) return fail(failures.join(' · '));
  closeAdvanceSendBackDialog();
}

// ---- Ready to Ship / Mark Shipped / Undo Stage
async function setAdvanceStage(no, stage, btn) {
  const o = no && advanceRowsByNo.get(no);
  if (!o) return;
  const status = advanceStatus(o);
  const copy = stage === 'Shipped'
    ? { caption: 'MARK SHIPPED', message: 'Mark this advance order Shipped (released to the customer)?', confirmLabel: 'Yes, Mark Shipped', tone: 'is-done' }
    : stage === 'To Ship'
      ? { caption: 'READY TO SHIP', message: status === 'New' ? 'No makers are assigned. Mark it Ready to Ship anyway?' : 'Production is done. Mark it Ready to Ship?', confirmLabel: 'Yes, Ready to Ship', tone: 'is-done' }
      : { caption: 'UNDO STAGE', message: `Step this order back from ${status}?${status === 'To Ship'
          ? '\n\nIts serials go back to Reserved for this order - Ready to Ship will pick them again.' : ''}`, confirmLabel: 'Yes, Undo', tone: '' };
  const title = `${o.transaction_no}${o.customer_name ? ' · ' + o.customer_name : ''}`;

  // Mark Shipped / Undo Stage - no serials (they're asked once, at Ready to Ship).
  if (stage !== 'To Ship') {
    const ok = stage === 'Shipped'
      ? await confirmWithPhoto({ ...copy, message: `${copy.message}\n\nTake a photo of what is leaving first.`, title, refId: no, label: 'Released - Shipped' })
      : await confirmAction({ ...copy, title });
    if (!ok) return;
    btn.disabled = true;
    const { error } = await advanceRpc('staff_set_advance_order_stage', { p_no: no, p_stage: stage });
    btn.disabled = false;
    if (error) window.alert(error.message);
    await refreshAdvanceAfterAction(no);
    if (!error && stage === 'Shipped') await postShipPhotoToFacebook(o, true);
    return;
  }

  // Ready to Ship: serials first (sql/supabase_advance_order_serials.sql), then the confirm. Cancel
  // either and nothing changes.
  btn.disabled = true;
  try {
    const picked = await collectAdvanceSerials(no);
    if (!picked) return; // cancelled or couldn't check - already said why
    if (!await confirmAction({ ...copy, title })) return;

    // Serial claim, new serials and the stage change are one server call: if any part fails, nothing changes.
    const { data, error } = await advanceRpc('staff_advance_order_to_ship_with_serials', {
      p_no: no,
      p_serial_running_nos: picked.running?.length ? picked.running : null,
      p_new_serials: picked.fresh?.length ? picked.fresh : null
    });
    if (error) {
      window.alert(error.message);
      return;
    }
    const created = Array.isArray(data?.[0]?.created_serials) ? data[0].created_serials : [];
    if (created.length) {
      printSerialLabels(created.map((s) => ({ serialNo: s.serial_no, itemCode: s.item_code, description: s.description })));
    }
  } finally {
    btn.disabled = false;
    await refreshAdvanceAfterAction(no);
  }
}

// Same picker as an online order's To Ship (#shipSerialModal): pick In Stock serials, or "+ New serial"
// (production / Super User only; custom builds start as new). Only units the order still needs - serials
// already tied to it (portal, or the POS's Pay In Full) aren't asked for again.
// Resolves { running, fresh } (both empty = nothing to tag), or null if cancelled / the check failed.
async function collectAdvanceSerials(no) {
  const { data, error } = await advanceRpc('staff_get_advance_order_serial_requirements', { p_no: no });
  if (error) {
    window.alert(`Could not check this order's serials: ${error.message}${/function|schema cache/i.test(error.message) ? ' - run sql/supabase_advance_order_serials.sql.' : ''}`);
    return null;
  }
  const requirements = (data || []).filter((r) => (r.quantity_needed || 0) > 0);
  if (!requirements.length) return { running: [], fresh: [] };

  // Only production creates serials (the server checks this too); a Super User or Production Manager can
  // anywhere (supabase_advance_order_new_serials_production_manager.sql).
  shipAllowsNewSerials = !!(currentSession.isSuperUser || currentSession.isProductionManager || currentSessionIsProductionWarehouse);
  // Only serials at the order's own branch (AdvanceOrders."Warehouse"); the server checks this too. An
  // order with no branch falls back to the staff member's own location, like an online To Ship.
  shipSerialWarehouse = advanceRowsByNo.get(String(no))?.warehouse || null;
  await loadShipReservedSerials(`ADV-${no}`);
  const caption = document.querySelector('#shipSerialModal .bc-doc-caption');
  caption.textContent = `ADVANCE ORDER ${no}`;
  try {
    return await openShipSerialModal(requirements);
  } finally {
    caption.textContent = 'ONLINE ORDER';
  }
}

// "Print Serial Labels" on the advance order document - every serial tied to the order, tagged here at
// Ready to Ship or by the POS at Pay In Full.
async function printAdvanceSerialLabels(no, btn) {
  btn.disabled = true;
  const { data, error } = await advanceRpc('staff_get_advance_order_serial_labels', { p_no: no });
  btn.disabled = false;
  if (error) {
    window.alert(`Could not load this order's serials: ${error.message}`);
    return;
  }
  if (!data?.length) {
    window.alert(`Advance order ${no} has no serials yet - they're picked or created at Ready to Ship (or by the POS at Pay In Full).`);
    return;
  }
  printSerialLabels(data.map((s) => ({ serialNo: s.serial_no, itemCode: s.item_code, description: s.description })));
}

function wireAdvanceCard() {
  applyAdvanceCardMaximized(readStoredFlag(ADVANCE_CARD_MAXIMIZED_KEY, false));
  // Here, not in wireOrderCard - the Advance tab's init returns before that runs.
  document.getElementById('acDeliveryFeeSaveBtn').addEventListener('click', saveAdvanceCardDeliveryFee);
  document.getElementById('acBuiltAtSaveBtn').addEventListener('click', saveAdvanceBuiltAt);
  document.getElementById('acBranchArrived').addEventListener('click', onBranchArrivedClick);
  document.getElementById('advanceCardMaximizeBtn').addEventListener('click', () => {
    const next = !document.getElementById('advanceCardModal').classList.contains('modal-maximized');
    writeStoredFlag(ADVANCE_CARD_MAXIMIZED_KEY, next);
    applyAdvanceCardMaximized(next);
  });
  document.getElementById('closeAdvanceCardBtn').addEventListener('click', closeAdvanceCard);
  document.getElementById('advanceCardAssignBtn').addEventListener('click', () => openAdvanceNo && openAdvanceAssignDialog(openAdvanceNo));
  document.getElementById('advanceCardSendBackBtn').addEventListener('click', () => openAdvanceNo && openAdvanceSendBackDialog(openAdvanceNo));
  document.getElementById('advanceCardNextBtn').addEventListener('click', (e) => setAdvanceStage(openAdvanceNo, e.currentTarget.dataset.stage, e.currentTarget));
  document.getElementById('advanceCardStepBackBtn').addEventListener('click', (e) => setAdvanceStage(openAdvanceNo, null, e.currentTarget));
  document.getElementById('advanceCardShowSerialsBtn').addEventListener('click', (e) => openAdvanceNo && showAdvanceSerials(openAdvanceNo, e.currentTarget));
  document.getElementById('advanceCardPrintSerialsBtn').addEventListener('click', (e) => openAdvanceNo && printAdvanceSerialLabels(openAdvanceNo, e.currentTarget));
  document.getElementById('advanceCardDeliverySlipBtn').addEventListener('click', () => openAdvanceNo
    && window.open(`partial-delivery.html?advance=${encodeURIComponent(openAdvanceNo)}`, '_blank', 'noopener'));
  document.getElementById('advanceCardRequestTransferBtn').addEventListener('click', () => openAdvanceNo && requestAdvanceTransfer(openAdvanceNo));
  document.getElementById('advTransferFrom').addEventListener('change', renderAdvTransferLines);
  document.getElementById('saveAdvTransferBtn').addEventListener('click', saveAdvTransferDialog);
  document.getElementById('cancelAdvTransferBtn').addEventListener('click', closeAdvTransferDialog);
  document.getElementById('closeAdvTransferBtn').addEventListener('click', closeAdvTransferDialog);
  document.getElementById('advanceCardMarkPaidBtn').addEventListener('click', () => openAdvanceNo && openAdvPayDialog(openAdvanceNo));
  document.getElementById('saveAdvPayBtn').addEventListener('click', saveAdvPayDialog);
  document.getElementById('cancelAdvPayBtn').addEventListener('click', closeAdvPayDialog);
  document.getElementById('closeAdvPayBtn').addEventListener('click', closeAdvPayDialog);
  wireAdvCodDialog();

  // The list's action bar - same actions, on the selected row.
  document.getElementById('advOpenBtn').addEventListener('click', () => selectedAdvanceNo && openAdvanceCard(selectedAdvanceNo));
  document.getElementById('advAssignBtn').addEventListener('click', () => selectedAdvanceNo && openAdvanceAssignDialog(selectedAdvanceNo));
  document.getElementById('advRequestTransferBtn').addEventListener('click', () => selectedAdvanceNo && requestAdvanceTransfer(selectedAdvanceNo));
  document.getElementById('advSendBackBtn').addEventListener('click', () => selectedAdvanceNo && openAdvanceSendBackDialog(selectedAdvanceNo));
  document.getElementById('advNextBtn').addEventListener('click', (e) => setAdvanceStage(selectedAdvanceNo, e.currentTarget.dataset.stage, e.currentTarget));
  document.getElementById('advStepBackBtn').addEventListener('click', (e) => setAdvanceStage(selectedAdvanceNo, null, e.currentTarget));

  document.getElementById('saveAssignDialogBtn').addEventListener('click', saveAdvanceAssignDialog);
  document.getElementById('cancelAssignDialogBtn').addEventListener('click', closeAdvanceAssignDialog);
  document.getElementById('closeAssignDialogBtn').addEventListener('click', closeAdvanceAssignDialog);
  document.getElementById('saveSendBackBtn').addEventListener('click', saveAdvanceSendBack);
  document.getElementById('cancelSendBackBtn').addEventListener('click', closeAdvanceSendBackDialog);
  document.getElementById('closeSendBackBtn').addEventListener('click', closeAdvanceSendBackDialog);

  // Escape closes the top-most thing only (the confirm dialog handles its own in the capture phase).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const isOpen = (id) => !document.getElementById(id).classList.contains('hidden');
    if (isOpen('confirmActionDialog')) return;
    if (isOpen('assignDialog')) closeAdvanceAssignDialog();
    else if (isOpen('advTransferDialog')) closeAdvTransferDialog();
    else if (isOpen('advPayDialog')) closeAdvPayDialog();
    else if (isOpen('advCalcModal')) closeAdvCalc();
    else if (isOpen('advCodDialog')) closeAdvCodDialog();
    else if (isOpen('sendBackDialog')) closeAdvanceSendBackDialog();
    else if (isOpen('advanceCardModal')) closeAdvanceCard();
  });

  const tbody = document.getElementById('advanceTableBody');
  tbody.addEventListener('click', (event) => {
    const link = event.target.closest('[data-open-advance]');
    if (link) {
      event.preventDefault();
      selectAdvanceRow(link.dataset.openAdvance);
      openAdvanceCard(link.dataset.openAdvance);
      return;
    }
    const tr = event.target.closest('tr[data-advance-no]');
    if (tr) selectAdvanceRow(tr.dataset.advanceNo);
  });
  tbody.addEventListener('dblclick', (event) => {
    const tr = event.target.closest('tr[data-advance-no]');
    if (tr && !event.target.closest('a')) openAdvanceCard(tr.dataset.advanceNo);
  });
  // Phone cards: the whole card opens the advance order.
  const phoneCards = document.getElementById('advancePhoneCards');
  const openPhoneCard = (card) => { selectAdvanceRow(card.dataset.openAdvance); openAdvanceCard(card.dataset.openAdvance); };
  phoneCards.addEventListener('click', (event) => {
    if (event.target.closest('a')) return;
    const card = event.target.closest('.oo-pc[data-open-advance]');
    if (card) openPhoneCard(card);
  });
  phoneCards.addEventListener('keydown', (event) => {
    const card = event.target.closest('.oo-pc[data-open-advance]');
    if (!card || event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    openPhoneCard(card);
  });

  document.getElementById('advanceStatusBar').addEventListener('click', (event) => {
    const pill = event.target.closest('[data-adv-status]');
    if (!pill) return;
    advanceStatusFilter = advanceStatusFilter === pill.dataset.advStatus ? null : pill.dataset.advStatus;
    advancePage = 1;
    loadAdvanceStatusSummary();
    loadAdvanceOrders();
  });
}

// ---- Makers: advance orders under My Assignments (same card + Production Done as the restock cards).
async function loadMyAdvanceOrderCards() {
  const box = document.getElementById('myAdvanceOrderCards');
  if (!box) return;
  if (!myAssignmentsOnly || !currentSession.isOrderMaker) {
    box.classList.add('hidden');
    return;
  }
  const { data, error } = await advanceRpc('staff_list_my_advance_orders', {});
  // Quietly skipped until supabase_advance_order_production.sql has been run.
  if (error) { console.warn('staff_list_my_advance_orders:', error.message); box.classList.add('hidden'); return; }
  const rows = (data || []).filter((o) => (o.my_parts || []).length);
  myAdvanceOrderCount = rows.length;
  setMyAssignmentsCount(null);
  if (!myAssignmentsOnly || !rows.length) { box.classList.add('hidden'); return; }
  document.querySelectorAll('#myAssignmentCards .oo-mc-empty, #orderTableBody .cell-msg').forEach((el) => {
    el.textContent = 'No online orders assigned to you - see your Advance Orders below.';
  });

  const linesByNo = new Map();
  await Promise.all(rows.map(async (o) => {
    const { data: lines, error: linesError } = await advanceRpc('staff_list_advance_order_lines', { p_no: o.transaction_no });
    linesByNo.set(o.transaction_no, linesError ? null : (lines || []));
  }));
  if (!myAssignmentsOnly) { box.classList.add('hidden'); return; }

  box.innerHTML = `<h3 class="oo-prod-cards-title">Advance Orders</h3>` + rows.map((o) => {
    const parts = o.my_parts;
    const partLabel = parts.map(advancePartLabel).join(' + ');
    const lines = linesByNo.get(o.transaction_no);
    // This maker's lines when the POS lines say which part they are; otherwise every line.
    const mineOnly = (lines || []).filter((l) => parts.includes(l.part));
    const shown = mineOnly.length ? mineOnly : (lines || []);
    return `
      <article class="oo-mc oo-prod-mc" data-adv-no="${escapeHtml(o.transaction_no)}" data-adv-parts="${escapeHtml(parts.join(','))}">
        <header class="oo-mc-head">
          <span class="oo-mc-id">${escapeHtml(o.transaction_no)}</span>
          <span class="oo-mc-status">${escapeHtml(partLabel)}</span>${(o.open_rework || []).length ? '<span class="oo-rework">&#8634; Rework</span>' : ''}
        </header>
        ${(o.open_rework || []).map((r) => `<div class="oo-mc-rework"><b>Sent back for rework</b> ${escapeHtml(r || '')}</div>`).join('')}
        <div class="oo-mc-customer">${escapeHtml(o.customer_name || '')}</div>
        ${o.order_description ? `<div class="oo-mc-line"><span>Order</span>${escapeHtml(o.order_description)}</div>` : ''}
        <div class="oo-mc-line"><span>Receipt</span>${escapeHtml(o.receipt_no || '-')} · ${escapeHtml(o.order_date || '')}</div>
        <div class="oo-mc-line"><span>Branch</span>${escapeHtml(o.warehouse || '-')}</div>
        ${lines === null
          ? '<div class="oo-mc-note">Could not load the lines.</div>'
          : `<table class="oo-prod-lines">
              <thead><tr><th>Build</th><th class="num">Qty</th></tr></thead>
              <tbody>${shown.map((l) => `<tr><td>${escapeHtml(l.description || l.item_no || '')}</td><td class="num"><b>${formatProdQty(l.quantity)}</b></td></tr>`).join('')
                || '<tr><td colspan="2" class="oo-prod-none">No lines.</td></tr>'}</tbody>
            </table>`}
        <div class="oo-mc-actions">
          <button type="button" class="oo-mc-btn primary" data-adv-done="${escapeHtml(o.transaction_no)}">&#10003; Production Done</button>
        </div>
      </article>`;
  }).join('');
  box.classList.remove('hidden');

  if (!box.dataset.wired) {
    box.dataset.wired = '1';
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-adv-done]');
      if (btn) handleAdvanceDoneClick(btn);
    });
  }
}

async function handleAdvanceDoneClick(btn) {
  const card = btn.closest('[data-adv-no]');
  const no = card.dataset.advNo;
  const parts = card.dataset.advParts.split(',').filter(Boolean);
  const ok = await confirmWithPhoto({
    caption: 'PRODUCTION DONE',
    title: `Advance order ${no}`,
    message: `Is your part (${parts.join(' and ')}) completely finished?\n\nTake a photo of the finished ${parts.join(' and ')} first. The order will leave your list.`,
    confirmLabel: 'Yes, Production Done',
    tone: 'is-done',
    refId: no,
    label: `Production Done (${parts.join(' and ')})`
  });
  if (!ok) return;
  btn.disabled = true;
  for (const part of parts) {
    const { error } = await advanceRpc('staff_set_advance_order_part_done', { p_no: no, p_part: part, p_done: true });
    if (error) {
      btn.disabled = false;
      window.alert(`Could not mark ${no} Production Done: ${error.message}`);
      return;
    }
  }
  loadMyAdvanceOrderCards();
}

// ---- Makers: repairs under My Assignments - per "why the repairs assigned to test cannot be found on my
// makers assignment". Repair Returns In Repair with this user as the maker (sql/supabase_repair_returns.sql;
// filtered to me here too, since a Super User / Production Manager gets every repair back), with the same
// Mark repaired as repair-returns.html.

async function loadMyRepairCards() {
  const box = document.getElementById('myRepairCards');
  if (!box) return;
  if (!myAssignmentsOnly || !currentSession.isOrderMaker) {
    box.classList.add('hidden');
    return;
  }
  const me = currentSession.username;
  const { data, error } = await supabaseClient.rpc('staff_list_repair_returns', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_status: 'In Repair',
    p_search: null,
    p_page: 1,
    p_page_size: 100
  });
  // Quietly skipped until supabase_repair_returns.sql has been run.
  if (error) { console.warn('staff_list_repair_returns:', error.message); box.classList.add('hidden'); return; }
  const rows = (data || []).filter((r) => r.maker === me);
  myRepairCount = rows.length;
  setMyAssignmentsCount(null);
  if (!myAssignmentsOnly || !rows.length) { box.classList.add('hidden'); return; }
  document.querySelectorAll('#myAssignmentCards .oo-mc-empty, #orderTableBody .cell-msg').forEach((el) => {
    el.textContent = 'No online orders assigned to you - see your Repairs below.';
  });

  box.innerHTML = `<h3 class="oo-prod-cards-title">Repairs</h3>` + rows.map((r) => `
      <article class="oo-mc oo-prod-mc" data-repair-id="${escapeHtml(String(r.id))}">
        <header class="oo-mc-head">
          <span class="oo-mc-id">${escapeHtml(r.repair_no)}</span>
          <span class="oo-mc-status">Repair</span>
        </header>
        <div class="oo-mc-customer">${escapeHtml(r.item_code)}${r.item_name ? ' - ' + escapeHtml(r.item_name) : ''}</div>
        ${r.variant_name ? `<div class="oo-mc-line"><span>Variant</span>${escapeHtml(r.variant_name)}</div>` : ''}
        <div class="oo-mc-line"><span>Qty</span><b>${formatProdQty(r.quantity)}</b></div>
        <div class="oo-mc-line"><span>From</span>${escapeHtml(r.from_warehouse_name || '-')} &rarr; ${escapeHtml(r.repair_warehouse_name || '-')}</div>
        <div class="oo-mc-rework"><b>Problem</b> ${escapeHtml(r.problem || '')}${r.note ? ' - ' + escapeHtml(r.note) : ''}</div>
        ${r.serial_nos ? `<div class="oo-mc-note">S/N ${escapeHtml(r.serial_nos)}</div>` : ''}
        ${r.photo_url ? `<a href="${escapeHtml(r.photo_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(r.photo_url)}" alt="Damage photo" loading="lazy" style="max-width:100%;max-height:160px;border-radius:6px;margin-top:6px" /></a>` : ''}
        <div class="oo-mc-actions">
          <button type="button" class="oo-mc-btn primary" data-repair-done="${escapeHtml(String(r.id))}" data-repair-no="${escapeHtml(r.repair_no)}">&#10003; Mark repaired</button>
        </div>
      </article>`).join('');
  box.classList.remove('hidden');

  if (!box.dataset.wired) {
    box.dataset.wired = '1';
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-repair-done]');
      if (btn) handleRepairDoneClick(btn);
    });
  }
}

async function handleRepairDoneClick(btn) {
  const no = btn.dataset.repairNo;
  const note = window.prompt(`What was repaired on ${no}?`);
  if (note === null) return;
  if (!note.trim()) { window.alert('Say what was repaired.'); return; }
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('staff_repair_return_action', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_id: Number(btn.dataset.repairDone),
    p_action: 'repaired',
    p_return_warehouse_id: null,
    p_note: note.trim(),
    p_maker: null
  });
  if (error) {
    btn.disabled = false;
    window.alert(`Could not mark ${no} repaired: ${error.message}`);
    return;
  }
  loadMyRepairCards();
}

// ---- Dispatchers: To Ship advance orders under My Assignments - per "if the order is advance order will
// it show on the dispatcher my assignments" / "yes please i want that". Same rule as online orders: every
// To Ship advance order of their branch (all branches if their account has none), with Mark Shipped
// (proof photo, then the Facebook auto-post - postShipPhotoToFacebook). sql/supabase_advance_order_dispatcher_ship.sql.
let dispatcherAdvanceRowsByNo = new Map();

async function loadDispatcherAdvanceShipCards() {
  const box = document.getElementById('myAdvanceShipCards');
  if (!box) return;
  if (!myAssignmentsOnly || !(currentSession.staffRoles || []).includes('Dispatcher')) {
    box.classList.add('hidden');
    return;
  }
  const { data, error } = await advanceRpc('staff_list_dispatcher_advance_orders', {});
  // Quietly skipped until supabase_advance_order_dispatcher_ship.sql has been run.
  if (error) { console.warn('staff_list_dispatcher_advance_orders:', error.message); box.classList.add('hidden'); return; }
  const rows = data || [];
  dispatcherAdvanceRowsByNo = new Map(rows.map((o) => [String(o.transaction_no), o]));
  myAdvanceShipCount = rows.length;
  setMyAssignmentsCount(null);
  if (!myAssignmentsOnly || !rows.length) { box.classList.add('hidden'); return; }
  document.querySelectorAll('#myAssignmentCards .oo-mc-empty, #orderTableBody .cell-msg').forEach((el) => {
    el.textContent = 'No online orders to ship - see the Advance Orders below.';
  });

  box.innerHTML = `<h3 class="oo-prod-cards-title">Advance Orders - To Ship</h3>` + rows.map((o) => {
    const lines = Array.isArray(o.lines) ? o.lines : [];
    const balance = Number(o.balance) || 0;
    return `
      <article class="oo-mc oo-prod-mc" data-adv-ship-no="${escapeHtml(o.transaction_no)}">
        <header class="oo-mc-head">
          <span class="oo-mc-id">${escapeHtml(o.transaction_no)}</span>
          <span class="oo-mc-status">To Ship</span>
        </header>
        <div class="oo-mc-customer">${escapeHtml(o.customer_name || '')}</div>
        ${o.order_description ? `<div class="oo-mc-line"><span>Order</span>${escapeHtml(o.order_description)}</div>` : ''}
        <div class="oo-mc-line"><span>Receipt</span>${escapeHtml(o.receipt_no || '-')} · ${escapeHtml(o.order_date || '')}</div>
        <div class="oo-mc-line"><span>Branch</span>${escapeHtml(o.warehouse || '-')}</div>
        ${balance > 0.009 ? `<div class="oo-mc-line"><span>Balance</span><b>${formatAdvanceMoney(balance)}</b> - collect on delivery</div>` : ''}
        <table class="oo-prod-lines">
          <thead><tr><th>Item</th><th class="num">Qty</th></tr></thead>
          <tbody>${lines.map((l) => `<tr><td>${escapeHtml(l.description || '')}</td><td class="num"><b>${formatProdQty(l.quantity)}</b></td></tr>`).join('')
            || '<tr><td colspan="2" class="oo-prod-none">No lines.</td></tr>'}</tbody>
        </table>
        <div class="oo-mc-actions">
          <button type="button" class="oo-mc-btn primary" data-adv-ship="${escapeHtml(o.transaction_no)}">&#128666; Mark Shipped</button>
        </div>
      </article>`;
  }).join('');
  box.classList.remove('hidden');

  if (!box.dataset.wired) {
    box.dataset.wired = '1';
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-adv-ship]');
      if (btn) handleDispatcherAdvanceShipClick(btn);
    });
  }
}

async function handleDispatcherAdvanceShipClick(btn) {
  const no = btn.dataset.advShip;
  const o = dispatcherAdvanceRowsByNo.get(no);
  if (!o) return;
  const ok = await confirmWithPhoto({
    caption: 'MARK SHIPPED',
    title: `${no}${o.customer_name ? ' · ' + o.customer_name : ''}`,
    message: 'Mark this advance order Shipped (released to the customer)?\n\nTake a photo of what is leaving first.',
    confirmLabel: 'Yes, Mark Shipped',
    tone: 'is-done',
    refId: no,
    label: 'Released - Shipped'
  });
  if (!ok) return;
  btn.disabled = true;
  const { error } = await advanceRpc('staff_set_advance_order_stage', { p_no: no, p_stage: 'Shipped' });
  btn.disabled = false;
  if (error) {
    window.alert(`Could not mark ${no} Shipped: ${error.message}`);
    return;
  }
  await loadDispatcherAdvanceShipCards();
  await postShipPhotoToFacebook(o, true);
}

function fitAdvanceGridToViewport() {
  const el = document.getElementById('advanceGridWrap');
  if (!el || el.offsetParent === null) return;
  el.style.maxHeight = Math.max(240, window.innerHeight - el.getBoundingClientRect().top - 64) + 'px';
}

// Per "in the orders (online / advance / walk-in) can you have a button there linking to the Item
// Ledger entries" - opens item-ledger-entries.html in a new tab. With a row selected it uses the
// ledger's ?search= deep link (matches Document No., all dates): sales post there under the online
// order id (supabase_item_ledger_sales.sql); an advance order posts under ADV-<TransactionNo>
// (supabase_item_ledger_advance_orders.sql). Super Users only, same as the ledger page itself (nav.js).
function wireItemLedgerButton(session) {
  const btn = document.getElementById('itemLedgerBtn');
  btn.classList.toggle('hidden', !session?.isSuperUser);
  btn.addEventListener('click', () => {
    const docNo = new URLSearchParams(window.location.search).get('scope') === 'advance'
      ? (selectedAdvanceNo ? 'ADV-' + selectedAdvanceNo : '')
      : selectedOrderId;
    const url = 'item-ledger-entries.html' + (docNo ? `?search=${encodeURIComponent(docNo)}` : '');
    // No 'noopener': a noopener tab starts with empty sessionStorage, which is where the portal
    // session lives (auth.js), so the ledger page bounced straight to the login screen.
    window.open(url, '_blank');
  });
}

async function initAdvanceOrdersView() {
  document.getElementById('orderScopeTabs').classList.remove('hidden');
  document.getElementById('scopeTabAdvance').classList.add('active');
  document.querySelector('.bc-title').textContent = 'Advance Orders';
  document.getElementById('ordersSubtitle').textContent = 'Customer deposit/downpayment orders from the POS. Open one to assign makers and follow it to Shipped.';
  document.title = document.title.replace('Online Orders', 'Advance Orders');
  document.getElementById('orderSearchInput').placeholder = 'Search transaction, receipt, or customer';
  // List FactBox for everyone (Stock); its Serials part only for those who can see serials
  // (staff_get_advance_order_serial_labels refuses view-only Store Managers).
  document.getElementById('advanceOrdersView').classList.remove('no-factbox');
  document.getElementById('advanceListSerialsFact').classList.toggle('hidden', !canAssignOrders());

  // Same layout as the Online / Walk-in lists: the advance actions (.adv-cmd) + Refresh on the action
  // bar, the advance stage tabs where the online status tabs sit, and the advance list.
  document.querySelectorAll('#orderCmdbar > :not(#refreshOrdersBtn)').forEach((el) => el.classList.add('hidden'));
  document.querySelectorAll('#orderCmdbar > .adv-cmd').forEach((el) => el.classList.remove('hidden'));
  document.getElementById('refreshOrdersBtn').previousElementSibling.classList.remove('hidden'); // separator before Refresh
  ['statusSummaryBar', 'flatOrdersView', 'filterPaneBtn'].forEach((id) => document.getElementById(id).classList.add('hidden'));
  document.getElementById('advanceStatusBar').classList.remove('hidden');
  document.getElementById('advanceOrdersView').classList.remove('hidden');
  wireAdvanceCard();
  wireChangeItemDialog();
  wireShipSerialModalButtons(); // Ready to Ship serial picker (collectAdvanceSerials)
  updateAdvanceListActions(); // nothing selected yet - Open/Assign disabled, stage buttons hidden
  currentSessionIsProductionWarehouse = await resolveIsProductionWarehouse(currentSession);

  let searchDebounce = null;
  document.getElementById('orderSearchInput').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => { advancePage = 1; loadAdvanceOrders(); }, 300);
  });
  const refresh = () => { loadAdvanceOrders(); loadAdvanceStatusSummary(); };
  document.getElementById('refreshOrdersBtn').addEventListener('click', refresh);
  if (window.initPullToRefresh) initPullToRefresh(refresh);
  window.addEventListener('resize', fitAdvanceGridToViewport);

  await Promise.all([loadAdvanceOrders(), loadAdvanceStatusSummary()]);
  fitAdvanceGridToViewport();
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Online Orders');

  if (!session.password) {
    // Session was created before login started capturing the password (edge case for
    // anyone already logged in before this update) - a fresh login resolves it.
    document.getElementById('unlockBox').classList.remove('hidden');
    document.getElementById('unlockError').textContent = 'Please log out and log back in to view Online Orders.';
    document.getElementById('unlockBtn').addEventListener('click', logout);
    return;
  }

  document.getElementById('setupContent').classList.remove('hidden');
  // Makers land here instead of the Dashboard - ask them to turn on job notifications
  // (no-op for anyone who isn't a Sales User / Tank / Stand Maker).
  maybeShowPushLoginPrompt(session);
  // Super Users and Production Managers (who assign the makers) - see initAdvanceOrdersView. Store
  // Managers, Sales Users and Conversations Access staff see it view-only, own branch only (canAssignOrders
  // hides the actions; supabase_advance_orders_store_manager_view.sql / supabase_advance_orders_sales_conversations_view.sql).
  const canSeeAdvance = !!(session.isSuperUser || session.isProductionManager || session.isStoreManager ||
    session.isSalesUser || session.isConversationsStaff);
  document.getElementById('scopeTabAdvance').classList.toggle('hidden', !canSeeAdvance);
  if (canSeeAdvance && new URLSearchParams(window.location.search).get('scope') === 'advance') {
    await initAdvanceOrdersView();
    wireItemLedgerButton(session); // after initAdvanceOrdersView, which hides the other bar buttons
    wireLinkedSerialsModal();
    return;
  }
  document.getElementById('exportExcelBtn').classList.toggle('hidden', !session.isSuperUser);
  document.getElementById('cardDeleteOrderBtn').classList.toggle('hidden', !session.isSuperUser);
  wireCheckedOrders(session);
  wireItemLedgerButton(session);
  // Delegated on #setupContent (not #orderTableBody directly) so the same "To Ship" handling
  // works whether the click lands in the flat table or one of the three grouped-view tables
  // (see the isOnlineOrderStaff branch below) - handleOrderTableClick already finds its target
  // via .closest(), so it doesn't care which table fired the event.
  document.getElementById('setupContent').addEventListener('click', handleOrderTableClick);
  document.getElementById('setupContent').addEventListener('change', handleAssignProductionMemberChange);
  document.getElementById('toShipPhotoInput').addEventListener('change', handleToShipPhotoSelected);
  document.getElementById('toShipPhotoInput').addEventListener('cancel', handleToShipPhotoCancelled);
  document.getElementById('sendPhotoInput').addEventListener('change', handleSendPhotoSelected);
  document.getElementById('sendPhotoInput').addEventListener('cancel', handleSendPhotoCancelled);
  wireOrderFilters();
  wireShipSerialModalButtons();
  wireSetAssemblyModalButtons();
  wireViewSerialsModalButtons();
  wireLinkedSerialsModal();
  wireSendPhotoPickDialog();
  wireSendMessageModalButtons();
  wireOrderListActions();
  wireOrderCard();
  wireAssignDialog();
  wireMyAssignmentCards();
  wireProdOrderCard();
  wireSendBackDialog();
  wireReleaseDialog();
  wireNextStepButtons();
  wireOrderCardAttachments();
  wireChangeItemDialog();
  wireLineEditDialog();
  // Swipe-down-to-refresh (js/pullToRefresh.js) - re-runs whatever's currently on screen, same
  // as the search/status filters' own reload, so a refresh mid-search doesn't clear it.
  if (window.initPullToRefresh) initPullToRefresh(refreshCurrentOrders);
  // Fetched together (one round trip instead of two), but still before the list: the list cards'
  // maker dropdowns read productionMembers, and To Ship's serial rules read
  // currentSessionIsProductionWarehouse (defaults to true), so neither may be clickable early.
  await Promise.all([
    resolveIsProductionWarehouse(session).then((isProduction) => { currentSessionIsProductionWarehouse = isProduction; }),
    loadProductionMembers()
  ]);

  // Supports deep-linking from the Dashboard's status cards, e.g. online-orders.html?status=Shipped,
  // from the Dashboard's finance cards, e.g. ?period=month|today|prevmonth, ?scope=walkin,
  // ?filter=outstanding, and from a Sales by Staff figure, e.g. ?confirmedBy=Juan+Dela+Cruz&period=month
  // (see dashboard.html's finance-card hrefs / staffStatLinkHtml in js/dashboard.js / the
  // module-level comment on currentPeriod above).
  const urlParams = new URLSearchParams(window.location.search);
  const periodParam = urlParams.get('period') || '';
  const scopeParam = urlParams.get('scope') || '';
  const filterParam = urlParams.get('filter') || '';
  const confirmedByParam = urlParams.get('confirmedBy') || '';
  // Dashboard's Vic card (?createdBy=Vic) - pre-fills the Created By field filter.
  const createdByParam = (urlParams.get('createdBy') || '').trim();
  if (createdByParam) orderFieldFilters.set('created_by', createdByParam);

  // Per "if the user is a online order staff They can only see Confirmed / Printed / To Ship" -
  // hard-locked server-side via p_status_in (see loadOrders/ONLINE_ORDER_STAFF_STATUS_SCOPE
  // above), not just a default they can clear/change (ignores any ?status= deep link too). The
  // text here is just a display label for the disabled box - loadOrders always sends the real
  // 3-status list for this role regardless of what this string says. The status filter box and
  // status-summary pills are disabled rather than hidden so it's still visible/obvious why
  // nothing else shows up.
  const statusParam = session.isOnlineOrderStaff ? 'Confirmed' : (urlParams.get('status') || '');

  if (statusParam) {
    document.getElementById('statusFilterInput').value = statusParam;
  }
  if (session.isOnlineOrderStaff) {
    hidePriceColumns = true;
    document.getElementById('deliveryFeeHeader').classList.add('hidden');
    const statusInput = document.getElementById('statusFilterInput');
    statusInput.disabled = true;
    statusInput.title = 'Your account only shows Confirmed orders.';
    document.getElementById('statusSummaryBar').classList.add('hidden');

    // Per "i want to show the online order per category: Confirmed / Printed / To-Ship" - swap
    // the flat table for the three-section grouped view (see renderGroupedOrders/loadOrders
    // above), and fetch at the server's max page size (200, see admin_list_online_orders) in one
    // shot instead of paging, since this role's whole queue is only ever these 3 statuses.
    document.getElementById('flatOrdersView').classList.add('hidden');
    document.getElementById('groupedOrdersView').classList.remove('hidden');
    // The filter pane lives inside #flatOrdersView, so its toggle has nothing to show here.
    document.getElementById('filterPaneBtn').classList.add('hidden');
    // The action bar's row actions work on the desktop list's selected row - the phone cards carry
    // their own buttons instead, so only Refresh stays.
    ['openOrderBtn', 'listSendPhotoBtn', 'listSendMessageBtn', 'listToShipBtn', 'listAssignBtn'].forEach((id) => document.getElementById(id).classList.add('hidden'));
    document.querySelectorAll('#orderCmdbar .bc-cmd-sep').forEach((sep) => sep.classList.add('hidden'));
    currentPageSize = 200;
    // Confirmed only (ONLINE_ORDER_STAFF_STATUS_SCOPE) - the other status tabs would always be empty.
    document.querySelectorAll('#groupedTabs .grouped-tab-btn').forEach((btn) => {
      btn.classList.toggle('hidden', !ONLINE_ORDER_STAFF_STATUS_SCOPE.includes(btn.dataset.status));
    });
    wireGroupedTabs();
  }
  if (session.isOrderMaker && !session.isOnlineOrderStaff) {
    document.getElementById('myAssignmentsTab').classList.remove('hidden');
    // Makers land on their own list; Super Users / Production Managers who also hold a maker role
    // keep the full list and can click the tab.
    myAssignmentsOnly = !session.isSuperUser && !session.isProductionManager && !urlParams.get('status');
  }
  if (isOrderMakerOnly(session)) {
    myAssignmentsLocked = true;
    myAssignmentsOnly = true;
    document.querySelector('.bc-title').textContent = 'My Assignments';
    document.getElementById('ordersSubtitle').textContent = 'Orders assigned to you. Open one to see its items and photos; tap Production Done when your part is finished.';
    hidePriceColumns = true;
    document.getElementById('deliveryFeeHeader').classList.add('hidden');
    // Only their tab - status tabs and the status filter would just be empty for them.
    document.querySelectorAll('#statusSummaryBar .status-summary-pill:not([data-mine])').forEach((pill) => pill.classList.add('hidden'));
    document.getElementById('filterPaneBtn').classList.add('hidden');
    // Read-only: Open and Refresh only, on the list and on the order card.
    ['listSendPhotoBtn', 'listSendMessageBtn', 'listToShipBtn', 'listAssignBtn', 'exportExcelBtn',
      'cardSendPhotoBtn', 'cardSendMessageBtn', 'cardStatusLinkBtn', 'cardToShipBtn', 'cardAssignBtn']
      .forEach((id) => document.getElementById(id).classList.add('hidden'));
    document.querySelectorAll('#orderCmdbar .bc-cmd-sep').forEach((sep) => sep.classList.add('hidden'));
  }
  updateStatusPillActiveState();

  currentPeriod = periodParam === 'month' || periodParam === 'today' || periodParam === 'prevmonth' ? periodParam : null;
  currentScope = scopeParam === 'walkin' ? 'walkin' : null;
  // New tab (js/onlineNewOrders.js): orders from conversations waiting to be confirmed - Online list only,
  // for accounts that see the full list.
  if (window.initNewOrdersTab) initNewOrdersTab(!scopeParam && !session.isOnlineOrderStaff && !isOrderMakerOnly(session));
  renderOrderFieldFilters(); // field list depends on the scope (no Dispatcher / For Delivery on walk-ins)
  outstandingOnly = filterParam === 'outstanding';
  currentConfirmedBy = confirmedByParam.trim() || null;

  const noteParts = [];
  if (currentConfirmedBy) {
    noteParts.push(`orders confirmed by ${currentConfirmedBy}`);
  } else if (createdByParam) {
    noteParts.push(`orders created by ${createdByParam}`);
  } else {
    if (currentScope === 'walkin') noteParts.push('walk-in');
    noteParts.push(currentScope === 'walkin' ? 'sales' : 'online orders');
  }
  if (currentPeriod === 'month') {
    noteParts.push('for ' + new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }));
  } else if (currentPeriod === 'today') {
    noteParts.push('for today (' + new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ')');
  } else if (currentPeriod === 'prevmonth') {
    const prevMonthDate = new Date();
    prevMonthDate.setDate(1);
    prevMonthDate.setMonth(prevMonthDate.getMonth() - 1);
    noteParts.push('for ' + prevMonthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }));
  }
  if (outstandingOnly) noteParts.push('with an outstanding balance');

  // Online / Walk-in list switch (online-orders.html #orderScopeTabs) - a separate Walk-in Orders
  // list alongside the online one. Not for Online Order Staff / maker-only accounts, whose lists
  // are locked to their own scope. Walk-ins never go through the maker flow, so a maker who can
  // see the switch gets the whole walk-in list rather than their (online-only) assignments.
  const showScopeTabs = !session.isOnlineOrderStaff && !myAssignmentsLocked;
  if (!showScopeTabs) {
    // see WALKIN_LIST_LAYOUT - back to the full online header, in its original column order.
    const grid = document.querySelector('.oo-grid');
    grid.classList.remove('oo-walkin');
    if (grid._onlineHeaderCells) grid.tHead.rows[0].append(...grid._onlineHeaderCells);
  }
  document.getElementById('orderScopeTabs').classList.toggle('hidden', !showScopeTabs);
  document.getElementById('scopeTabOnline').classList.toggle('active', currentScope !== 'walkin');
  document.getElementById('scopeTabWalkin').classList.toggle('active', currentScope === 'walkin');
  if (currentScope === 'walkin' && showScopeTabs) {
    myAssignmentsOnly = false;
    document.querySelector('.bc-title').textContent = 'Walk-in Orders';
    document.getElementById('ordersSubtitle').textContent = 'Orders received and paid for in-store.';
    // Walk-in tabs are portal-only stages (supabase_walkin_order_portal_status.sql) - no Confirmed /
    // Printed / To Ship: the POS creates every walk-in as Shipped in Pancake.
    document.querySelectorAll('#statusSummaryBar .online-pill').forEach((pill) => pill.classList.add('hidden'));
    document.querySelectorAll('#statusSummaryBar .walkin-pill').forEach((pill) => pill.classList.remove('hidden'));
    document.title = document.title.replace('Online Orders', 'Walk-in Orders');
  }

  // The scope tabs already say which list this is, so the note only shows for the Dashboard's
  // other deep-link filters - and Clear filters keeps you on the same (online / walk-in) list.
  const activeFilterNote = document.getElementById('activeFilterNote');
  if (currentPeriod || outstandingOnly || currentConfirmedBy || createdByParam || (currentScope && !showScopeTabs)) {
    const clearHref = currentScope === 'walkin' && showScopeTabs ? 'online-orders.html?scope=walkin' : 'online-orders.html';
    activeFilterNote.innerHTML = `Showing ${noteParts.join(' ')}. <a href="${clearHref}">Clear filters</a>`;
    activeFilterNote.classList.remove('hidden');
  }

  // The status summary bar/pills count the list's own scope - online orders, or walk-ins on the
  // Walk-in tab (admin_get_online_order_status_summary's p_walkin_only, supabase_walkin_order_
  // production.sql). My Assignments already spans both (walk-in and online), so it stays on the
  // Online tab only. Stays hidden for Online Order Staff regardless (already hidden above) - a
  // summary across every status isn't useful when this account can only ever see Printed orders anyway.
  const showStatusSummary = !session.isOnlineOrderStaff && (currentScope !== 'walkin' || showScopeTabs);
  document.getElementById('statusSummaryBar').classList.toggle('hidden', !showStatusSummary);
  if (currentScope === 'walkin' && showScopeTabs) document.getElementById('myAssignmentsTab').classList.add('hidden');

  // ?open=<order id>[&assign=1] - opens that order's document (and its Assign dialog) on arrival.
  // Used by the Advance Order document's Open Online Order / Assign buttons: an advance order is
  // pushed to Pancake as a normal online order, so it's assigned through this same flow.
  const openParam = (urlParams.get('open') || '').trim();
  if (openParam) document.getElementById('orderSearchInput').value = openParam;

  const loaders = [loadOrders(openParam, myAssignmentsOnly ? '' : statusParam)];
  if (showStatusSummary && !myAssignmentsLocked) loaders.push(loadStatusSummary());
  await Promise.all(loaders);

  if (openParam) {
    if (!findFlatOrder(openParam)) {
      // Not on the Online list - it may be a walk-in (ReceivedAtShop), which only loads on the Walk-in
      // tab. Links that don't know which it is (e.g. the Delivery calendar's order id) land here first.
      if (currentScope !== 'walkin' && showScopeTabs) {
        location.replace(`online-orders.html?scope=walkin&open=${encodeURIComponent(openParam)}`);
        return;
      }
      alert(`Online order ${openParam} isn't in this list yet - it may not have synced yet. Try Refresh in a few minutes.`);
      return;
    }
    selectOrderRow(openParam);
    openOrderCard(openParam);
    if (urlParams.get('assign') === '1' && canAssignOrders()) openAssignDialog(openParam);
  }
})();
