// Custom username/password session handling for the portal.
// Requires: supabaseClient.js to be loaded first.
//
// NOTE: This is a UI-only session (sessionStorage), not a real Supabase Auth
// session/JWT. It does not affect Row Level Security - see
// supabase_web_portal_rls_policies.sql for the security implications.
//
// The login password is also kept in this sessionStorage session (cleared when
// the tab/browser closes) so every page - staff-open pages (Online Orders) and
// super-user-only pages alike (Warehouse/Item/Variant/User/Advance Orders/
// Expenses/General Setup) - can call their re-verifying RPCs without prompting
// again. No page re-asks for the password once logged in; each still re-sends
// it on every RPC call and the database re-verifies it server-side each time.

const PORTAL_SESSION_KEY = 'portal_session';

function getPortalSession() {
  try {
    const raw = sessionStorage.getItem(PORTAL_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setPortalSession(session) {
  sessionStorage.setItem(PORTAL_SESSION_KEY, JSON.stringify(session));
}

// sessionStorage is per-tab, so a link opened in a new tab (Ctrl/middle-click, "Open in new tab",
// target="_blank") used to land on the login page. A tab with no session now asks any other open
// portal tab for its session over a BroadcastChannel (same origin only) and adopts it - so staff
// stay logged in across tabs, while closing every portal tab still logs them out.
const PORTAL_SESSION_CHANNEL = 'portal_session_sync';
let portalSessionChannel = null;
try {
  portalSessionChannel = new BroadcastChannel(PORTAL_SESSION_CHANNEL);
  portalSessionChannel.addEventListener('message', (e) => {
    const msg = e.data || {};
    if (msg.type !== 'request') return;
    const session = getPortalSession();
    if (session) portalSessionChannel.postMessage({ type: 'session', requestId: msg.requestId, session });
  });
} catch {
  portalSessionChannel = null; // BroadcastChannel unsupported - fall back to per-tab login
}

function requestSessionFromOtherTabs(timeoutMs = 500) {
  if (!portalSessionChannel) return Promise.resolve(null);
  return new Promise((resolve) => {
    const requestId = Math.random().toString(36).slice(2);
    const onMessage = (e) => {
      const msg = e.data || {};
      if (msg.type !== 'session' || msg.requestId !== requestId || !msg.session) return;
      cleanup();
      resolve(msg.session);
    };
    const timer = setTimeout(() => { cleanup(); resolve(null); }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      portalSessionChannel.removeEventListener('message', onMessage);
    }
    portalSessionChannel.addEventListener('message', onMessage);
    portalSessionChannel.postMessage({ type: 'request', requestId });
  });
}

/**
 * Verifies username/password against the StaffUsers table via the
 * verify_login() Postgres function (password hashing/checking happens
 * entirely server-side - the hash is never sent to the browser).
 */
async function attemptLogin(username, password) {
  const { data, error } = await supabaseClient.rpc('verify_login', {
    p_username: username,
    p_password: password
  });

  if (error) {
    return { success: false, message: error.message || 'Login failed. Please try again.' };
  }

  const result = Array.isArray(data) ? data[0] : data;
  if (!result || !result.success) {
    return { success: false, message: result?.message || 'Invalid username or password.' };
  }

  const token = await createSessionToken(username, password);
  setPortalSession({
    username,
    // Every RPC sends session.password - a session token when there is one (see createSessionToken).
    password: token || password,
    // The typed password, for the few flows that store or re-check the real one (Face ID /
    // fingerprint enrollment on change-password.html).
    loginPassword: password,
    tokenUnsupported: !token && sessionTokenRpcMissing,
    displayName: result.display_name || username,
    warehouseName: result.warehouse_name || null,
    isSuperUser: !!result.is_super_user,
    isSalesUser: !!result.is_sales_user,
    isSerialAdmin: !!result.is_serial_admin,
    isDeliveryTeam: !!result.is_delivery_team,
    isOnlineOrderStaff: !!result.is_online_order_staff,
    isProductionMember: !!result.is_production_member,
    isPayrollOfficer: !!result.is_payroll_officer,
    isStoreManager: !!result.is_store_manager,
    isConversationsStaff: !!result.is_conversations_staff,
    // Staff Roles (User Setup > Employee > Roles, supabase_production_manager_role.sql) - job tags;
    // Production Manager is the only role (besides Super User) that can assign Tank Maker /
    // Stand Maker / Dispatcher on Online Orders.
    staffRoles: result.staff_roles || [],
    isProductionManager: (result.staff_roles || []).includes('ProductionManager'),
    // Tank Maker / Stand Maker / Dispatcher - sees their own orders on Online Orders' My
    // Assignments tab (supabase_online_order_my_assignments.sql).
    isOrderMaker: (result.staff_roles || []).some((r) => ORDER_MAKER_ROLES.includes(r)),
    // Catalog Editor - maintains items in Item Setup, no prices / cost (supabase_catalog_editor_role.sql).
    isCatalogEditor: (result.staff_roles || []).includes('CatalogEditor'),
    mustChangePassword: !!result.must_change_password,
    loginAt: new Date().toISOString()
  });
  return { success: true };
}

// Pages that must stay reachable even while a password change is pending - the change-password
// page itself (obviously) and staff-login.html (attemptLogin above already redirects there once
// login succeeds, so requireAuth never actually runs on it, but excluding it here too avoids a
// redirect loop if that ever changes). Note: index.html is now the public customer landing page
// (not part of the staff portal at all), so it's deliberately absent from every list below.
const PASSWORD_CHANGE_EXEMPT_PAGES = ['change-password.html', 'staff-login.html'];

// Per "if the user is on Delivery team they can only see the Delivery calendar that is all" -
// a Delivery Team account is confined to these pages, regardless of any other flag it might also
// carry. change-password.html/staff-login.html stay reachable for the same reason they're exempt
// from the password-change gate above (this check runs after that one, so a Delivery Team account
// that also must change its password reaches change-password.html first anyway). dashboard.html is
// allowed too, but only shows a single "Go to Delivery" link there (#deliveryTeamGoToDeliveryBtn,
// see dashboard.html/js/dashboard.js) instead of the real dashboard content - per "can you atleast
// show a button first, the delivery button, on the dashboard" rather than a silent hard redirect.
// my-payslips.html/my-payslip-print.html added to both lists below per "each employee has login
// i want a portion there that they can access their pay / payslips" - self-service payslips
// (supabase_payroll_self_service_payslips.sql) are for every employee, including these two
// otherwise-locked-down roles, not just Payroll Officers/Super Users.
// delivery-receipt.html/invoice.html/job-order.html added too - all three are opened directly
// from buttons on delivery.html's Stops table (js/delivery.js), so leaving them out would let a
// Delivery Team account see the calendar but get bounced back to it the moment they clicked
// Print/Print Invoice/Print Job Order.
const DELIVERY_TEAM_ALLOWED_PAGES = ['delivery.html', 'delivery-receipt.html', 'invoice.html', 'job-order.html', 'dashboard.html', 'change-password.html', 'staff-login.html', 'my-payslips.html', 'my-payslip-print.html'];

// Same exclusive-lockdown shape as Delivery Team above, per "create me a field in the user setup
// 'Online Order Staff' - when this is tick the user will only see Orders Printed that to be Ship."
// online-order-lines.html is included too since every row's "View" link on Online Orders leads
// there - locking it out would break the one workflow this role exists for. dashboard.html is
// allowed but only shows a "Go to Online Orders" link (#onlineOrderStaffGoToOrdersBtn, see
// dashboard.html/js/dashboard.js), same pattern as Delivery Team's dashboard landing.
const ONLINE_ORDER_STAFF_ALLOWED_PAGES = ['online-orders.html', 'online-order-lines.html', 'dashboard.html', 'change-password.html', 'staff-login.html', 'my-payslips.html', 'my-payslip-print.html'];

// Same exclusive-lockdown shape as Delivery Team/Online Order Staff, but broader - per "Store
// manager, This permission can access Delivery calendar, Payslips, Serial tracker, inventory
// Summary, Stock on hand, Transfer Orders, Calculators, online Orders, Automated Orders"
// (supabase_staff_users_store_manager_field.sql) - later extended to also include Delivery Quote
// per "can you show the Delivery Quote too". Unlike the two single-page roles above, this
// confines the account to a whole ALLOWLIST rather than one hard redirect target - dashboard.html
// shows the normal (trimmed) dashboard, not a single-button landing block, since there's a real
// multi-page nav to use (see js/nav.js's isStoreManager branch). Includes each named area's
// necessary companion/print/drill-down pages (e.g. online-order-lines.html for Online Orders'
// "View" link, transfer-order-print*.html for Transfer Orders' print buttons) - without those,
// clicking into a normal workflow from an allowed page would immediately bounce them out.
// gma-conversations.html added per supabase_staff_users_conversations_staff_field.sql - without
// this, a Store Manager account that's also ticked "Conversations Access" got bounced straight
// back to dashboard.html on click, since this exclusive allowlist runs before (and overrides) any
// additive flag's own page-level check. Same gap that already existed for Store Manager + Payroll
// Officer (payroll.html/etc. also aren't on this list) - just the first time it's been hit/fixed.
// physical-inventory-journal.html added per "can you show this to manager permission too?" - its
// RPCs were also switched to accept Store Manager (supabase_phys_journal_store_manager_access.sql).
const STORE_MANAGER_ALLOWED_PAGES = [
  'dashboard.html', 'change-password.html', 'staff-login.html',
  'my-payslips.html', 'my-payslip-print.html',
  'delivery.html', 'delivery-receipt.html', 'delivery-quote.html', 'invoice.html', 'job-order.html',
  'serial-tracker.html', 'inventory-summary.html',
  'stock-on-hand.html', 'stock-on-hand-print.html', 'shelf-map.html',
  'transfer-orders.html', 'transfer-order-print.html', 'transfer-order-print-production.html',
  'physical-inventory-journal.html', 'serial-inventory-journal.html', 'defect-items.html', 'livestock-losses.html', 'repair-returns.html',
  'stand-calculator.html', 'aquarium-calculator.html', 'repair-calculator.html', 'sticker-calculator.html', 'glass-cut-list.html',
  'online-orders.html', 'online-order-lines.html',
  'gma-conversations.html', 'gma-order-invoice.html', 'customers.html',
  // Own store's declarations only + attach bank deposit receipts (supabase_tender_deposit_receipts.sql).
  'tender-declarations.html'
  // Hidden for now - still under construction (2026-11-21). Add back to re-enable for Store Managers:
  // 'manager-scorecard.html' (own branch's scorecard, no money), 'manager-kpi.html' (own branch score,
  // no bonus), 'branch-checklist.html' (daily Opening/Closing/Cleaning checklist).
];

// Same exclusive-lockdown shape as Delivery Team/Online Order Staff above, for a "plain" account
// with NONE of the permission checkboxes ticked in User Setup - per "why it can see all the
// buttons? it suppose to be My payslips only right?" A plain login otherwise has nothing checked
// that grants it any specific page, so (unlike a Sales User, Super User, Serial Admin, Delivery
// Team, or Online Order Staff account) there is no other portal function it's actually meant to
// use - My Payslips is the one thing built for it. dashboard.html stays reachable, but only shows
// a "Go to My Payslips" link there (#noPermissionGoToPayslipsBtn, see dashboard.html/js/
// dashboard.js), same pattern as the other two roles' dashboard landing.
function hasNoPortalPermission(session) {
  return !session.isSuperUser && !session.isPayrollOfficer && !session.isSalesUser &&
    !session.isSerialAdmin && !session.isDeliveryTeam && !session.isOnlineOrderStaff &&
    !session.isProductionMember && !session.isStoreManager && !session.isConversationsStaff &&
    !session.isProductionManager && !session.isOrderMaker && !session.isCatalogEditor;
}

// Per "if an order has been assigned to the user.. can you show it to their access?" - a Tank Maker
// / Stand Maker / Dispatcher with no permission checkbox ticked is confined to their My Assignments
// list on Online Orders (plus payslips). The server enforces the same thing: admin_list_online_orders
// only ever returns their own assignments (_is_order_maker_only). Same lockdown shape as Online
// Order Staff above; dashboard.html is left out so it redirects to their list.
const ORDER_MAKER_ROLES = ['TankMaker', 'StandMaker', 'Dispatcher'];
// production-orders.html: their assigned restock builds (supabase_production_orders.sql) - the page
// only shows a maker their own Released orders. production-shelf-map.html: putting built units away
// by serial (supabase_production_shelf_map.sql).
const ORDER_MAKER_ALLOWED_PAGES = ['online-orders.html', 'production-orders.html', 'production-shelf-map.html','change-password.html', 'staff-login.html', 'my-payslips.html', 'my-payslip-print.html'];

// Per "in the production shelf map.. can you allow to see the production manager" - the Production
// pages are open to a Production Manager / Tank / Stand Maker even when another setting (Store
// Manager, Online Order Staff, Delivery Team) would otherwise confine the account to its own
// allowlist. The RPCs behind them re-check the role (supabase_production_orders.sql).
const PRODUCTION_PAGES = ['production-orders.html', 'production-shelf-map.html'];
function canOpenProductionPage(session, page) {
  // Per "my sales user can see this but they cannot edit" - the Shelf Map (stock availability) is
  // view-only for a Sales User; saving / deleting shelves and Auto Production Order re-check
  // _production_is_manager server-side.
  if (page === 'production-shelf-map.html' && session?.isSalesUser) return true;
  // Repair Returns (supabase_repair_returns.sql): production receives, repairs and returns; a Tank /
  // Stand Maker sees the repairs assigned to them (not Dispatchers).
  if (page === 'repair-returns.html') {
    return !!(session?.isSuperUser || session?.isProductionManager ||
      (session?.staffRoles || []).some((r) => r === 'TankMaker' || r === 'StandMaker'));
  }
  // Catalog Editor (supabase_catalog_editor_role.sql): Item Setup, whatever lockdown another setting
  // (Store Manager, Online Order Staff...) puts on the account. The item RPCs re-check the role.
  if (page === 'item-setup.html' && session?.isCatalogEditor) return true;
  return PRODUCTION_PAGES.includes(page) && !!(session?.isSuperUser || session?.isProductionManager || session?.isOrderMaker);
}

// Per "can share too all users staff now" - pages ANY logged-in staff account can open, whatever
// role lockdown below would otherwise confine them to (makers, Delivery Team, Online Order Staff,
// plain no-permission accounts). The Aquarium Calculator only shows selling prices now (its cost
// breakdown was removed), so it's safe for everyone.
// payout-receipt.html: an employee's own Xendit salary / cash advance receipt (my_get_payout_receipt only
// returns their own unless they're a payroll officer / super user - sql/supabase_xendit_payout_receipts.sql).
// payment-status.html: Xendit's public channel status - no business data.
const ALL_STAFF_PAGES = ['aquarium-calculator.html', 'payout-receipt.html', 'payment-status.html'];

// Per "can we make this available to staff.. except makers" / "dont include delivery team / and
// makers" - pages every staff account can open (whatever lockdown would otherwise confine it: Online
// Order Staff, plain accounts) EXCEPT Delivery Team and Tank / Stand Makers / Dispatchers with no
// other access, and (per "dont allow users without branch") any non-Super User with no branch set. The RPCs re-check the same rule
// (_livestock_caller in sql/supabase_livestock_losses.sql).
const STAFF_EXCEPT_MAKERS_PAGES = ['livestock-losses.html'];
function canOpenStaffExceptMakersPage(session, page) {
  return !!session && STAFF_EXCEPT_MAKERS_PAGES.includes(page) && !isOrderMakerOnly(session) &&
    (session.isSuperUser || (!session.isDeliveryTeam && !!String(session.warehouseName || '').trim()));
}

function isOrderMakerOnly(session) {
  return !!session?.isOrderMaker && hasNoPortalPermission({ ...session, isOrderMaker: false });
}
const NO_PERMISSION_ALLOWED_PAGES = ['my-payslips.html', 'my-payslip-print.html', 'dashboard.html', 'change-password.html', 'staff-login.html'];

// Whether requireAuth() below would let this session open `page` - same lockdown order, so a
// button linking to another page (e.g. Online Orders' Glass Cut "Create Purchase Order") can hide
// itself instead of bouncing a locked-down role straight back to its landing page.
function canOpenPortalPage(session, page) {
  if (!session) return false;
  if (ALL_STAFF_PAGES.includes(page)) return true;
  if (canOpenStaffExceptMakersPage(session, page)) return true;
  if (canOpenProductionPage(session, page)) return true;
  if (session.isDeliveryTeam) return DELIVERY_TEAM_ALLOWED_PAGES.includes(page);
  if (isOrderMakerOnly(session)) return ORDER_MAKER_ALLOWED_PAGES.includes(page);
  if (session.isOnlineOrderStaff) return ONLINE_ORDER_STAFF_ALLOWED_PAGES.includes(page);
  if (session.isStoreManager) return STORE_MANAGER_ALLOWED_PAGES.includes(page);
  if (hasNoPortalPermission(session)) return NO_PERMISSION_ALLOWED_PAGES.includes(page);
  return true;
}

function currentPageFileName() {
  return (window.location.pathname.split('/').pop() || '').toLowerCase();
}

async function requireAuth() {
  let session = getPortalSession();
  if (!session) {
    session = await requestSessionFromOtherTabs();
    if (session) setPortalSession(session);
  }
  if (!session) {
    window.location.href = 'staff-login.html';
    return null;
  }

  const refreshed = await refreshPortalSession(session);
  if (!refreshed) return null;

  // Per "Change password - if this field is true then the user will be asked to change their
  // password upon login" - enforced globally here (not just right after login) so it also
  // catches an admin flipping the flag on mid-session, or the user bookmarking/navigating
  // straight to another page instead of going through staff-login.html.
  if (refreshed.mustChangePassword && !PASSWORD_CHANGE_EXEMPT_PAGES.includes(currentPageFileName())) {
    window.location.href = 'change-password.html';
    return null;
  }

  // Same "enforced on every page load, not just at login" reasoning as the password-change gate
  // above - catches an admin flipping the flag on mid-session, and can't be bypassed by
  // bookmarking/typing a different URL directly.
  const productionPageOk = canOpenProductionPage(refreshed, currentPageFileName()) || ALL_STAFF_PAGES.includes(currentPageFileName()) ||
    canOpenStaffExceptMakersPage(refreshed, currentPageFileName());

  if (!productionPageOk && refreshed.isDeliveryTeam && !DELIVERY_TEAM_ALLOWED_PAGES.includes(currentPageFileName())) {
    window.location.href = 'delivery.html';
    return null;
  }

  if (!productionPageOk && isOrderMakerOnly(refreshed) && !ORDER_MAKER_ALLOWED_PAGES.includes(currentPageFileName())) {
    window.location.href = 'online-orders.html';
    return null;
  }

  if (!productionPageOk && refreshed.isOnlineOrderStaff && !ONLINE_ORDER_STAFF_ALLOWED_PAGES.includes(currentPageFileName())) {
    window.location.href = 'online-orders.html';
    return null;
  }

  // Same "regardless of any other flag" lockdown as Delivery Team/Online Order Staff above, just
  // against a multi-page allowlist instead of one page - per "Store manager, This permission can
  // access Delivery calendar, Payslips, Serial tracker, inventory Summary, Stock on hand, Transfer
  // Orders, Calculators, online Orders, Automated Orders." Redirects to dashboard.html (their real,
  // if trimmed, home) rather than one specific page, since there's no single "the" Store Manager page.
  if (!productionPageOk && refreshed.isStoreManager && !STORE_MANAGER_ALLOWED_PAGES.includes(currentPageFileName())) {
    window.location.href = 'dashboard.html';
    return null;
  }

  // Same lockdown shape, for a plain account with none of the permission checkboxes ticked -
  // per "why it can see all the buttons? it suppose to be My payslips only right?" Checked after
  // the two role-specific locks above (mutually exclusive with both, since either flag already
  // makes hasNoPortalPermission false).
  if (!productionPageOk && hasNoPortalPermission(refreshed) && !NO_PERMISSION_ALLOWED_PAGES.includes(currentPageFileName())) {
    window.location.href = 'my-payslips.html';
    return null;
  }

  startIdleLogoutTimer();
  startSessionKeepAlive();
  showThirteenthSignPrompt(refreshed);

  return refreshed;
}

// 13th month signing reminder - per "build the login prompt" (Roie, 2026-12-19). Once per login, if the
// employee has a finalized 13th month payslip they haven't signed yet (my_list_thirteenth_month_payslips,
// sql/supabase_payroll_thirteenth_month_signatures.sql), a box asks them to sign it, with Sign now / Later.
// A reminder only: it can be closed and never blocks the portal or anyone's pay.
const TM_SIGN_PROMPT_SKIP_PAGES = ['my-payslip-print.html', 'staff-login.html', 'change-password.html'];

async function showThirteenthSignPrompt(session) {
  try {
    if (!session || TM_SIGN_PROMPT_SKIP_PAGES.includes(currentPageFileName())) return;
    const key = 'tmSignPrompt:' + session.username + ':' + String(session.password || '').slice(-10);
    if (sessionStorage.getItem(key)) return;

    const { data, error } = await supabaseClient.rpc('my_list_thirteenth_month_payslips', {
      p_username: session.username,
      p_password: session.password
    });
    if (error || !data) return;
    const unsigned = data.filter((t) => !t.signed_at);
    if (!unsigned.length) return;
    sessionStorage.setItem(key, '1');

    const t = unsigned[0];
    const amount = '₱' + Number(t.net_amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const paidOn = t.pay_date ? new Date(t.pay_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';

    const overlay = document.createElement('div');
    overlay.className = 'no-print';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="tmSignPromptTitle"
           style="background:var(--panel-bg, #fff);border:1px solid var(--panel-border, #ddd);color:var(--text-main, #111);max-width:420px;width:100%;border-radius:14px;padding:22px;box-shadow:0 10px 40px rgba(0,0,0,.35);">
        <h2 id="tmSignPromptTitle" style="margin:0 0 8px;font-size:20px;">✍️ Please sign your ${t.year} 13th month payslip</h2>
        <p style="margin:0 0 16px;line-height:1.45;">You received <strong>${amount}</strong>${paidOn ? ` on ${paidOn}` : ''}. Please check your payslip and sign it in the portal to confirm. It only takes a minute.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" data-tm-later>Later</button>
          <a class="btn btn-primary" href="my-payslip-print.html?tm=${encodeURIComponent(t.payout_id)}">Sign now</a>
        </div>
      </div>`;
    overlay.querySelector('[data-tm-later]').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
  } catch (e) {
    // Reminder only - never let it break a page.
  }
}

// Auto-logout after 15 minutes with no mouse/keyboard/touch activity, warning the user 60s
// before it happens (with a chance to cancel) rather than logging out silently. Wired up here so
// every authenticated page gets it automatically via its requireAuth() call above - no per-page
// setup needed.
const IDLE_LOGOUT_MS = 15 * 60 * 1000;
const IDLE_WARNING_MS = 60 * 1000;
const IDLE_ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];

let idleTimerStarted = false;
let idleWarnTimer = null;
let idleLogoutTimer = null;
let idleCountdownInterval = null;
let lastIdleActivityAt = 0;

function clearIdleTimers() {
  clearTimeout(idleWarnTimer);
  clearTimeout(idleLogoutTimer);
  clearInterval(idleCountdownInterval);
}

function hideIdleWarning() {
  const modal = document.getElementById('idleWarningModal');
  if (modal) modal.remove();
}

function showIdleWarning() {
  let secondsLeft = Math.round(IDLE_WARNING_MS / 1000);

  const modal = document.createElement('div');
  modal.id = 'idleWarningModal';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-panel" style="max-width:380px; text-align:center;">
      <h2 style="margin-top:0;">Still there?</h2>
      <p class="muted">You've been inactive - for security, you'll be signed out in <strong id="idleCountdown">${secondsLeft}</strong>s.</p>
      <button class="btn btn-primary" id="idleStayBtn" type="button" style="width:100%;">Stay Signed In</button>
    </div>
  `;
  document.body.appendChild(modal);
  document.getElementById('idleStayBtn').addEventListener('click', resetIdleTimer);

  idleCountdownInterval = setInterval(() => {
    secondsLeft -= 1;
    const countdownEl = document.getElementById('idleCountdown');
    if (countdownEl) countdownEl.textContent = secondsLeft;
  }, 1000);

  idleLogoutTimer = setTimeout(() => {
    hideIdleWarning();
    logout();
  }, IDLE_WARNING_MS);
}

function resetIdleTimer() {
  clearIdleTimers();
  hideIdleWarning();
  idleWarnTimer = setTimeout(showIdleWarning, IDLE_LOGOUT_MS - IDLE_WARNING_MS);
}

// Throttled so a mouse-move burst doesn't churn through clearTimeout/setTimeout on every event.
function handleIdleActivity() {
  const now = Date.now();
  if (now - lastIdleActivityAt < 1000) return;
  lastIdleActivityAt = now;
  resetIdleTimer();
}

function startIdleLogoutTimer() {
  if (idleTimerStarted) {
    resetIdleTimer();
    return;
  }
  idleTimerStarted = true;
  resetIdleTimer();
  IDLE_ACTIVITY_EVENTS.forEach((evt) => document.addEventListener(evt, handleIdleActivity, { passive: true }));
}

// Session tokens (supabase_staff_session_tokens.sql): the password is checked once at sign-in, and
// every RPC afterwards sends this random token in its p_password/p_admin_password slot instead -
// the database accepts it with a quick lookup instead of a ~75 ms bcrypt check on every call.
const SESSION_TOKEN_PREFIX = 'stok_';
// Tokens last 24 h from the last page load; a tab left open all day (Conversations) re-checks hourly.
const SESSION_KEEPALIVE_MS = 60 * 60 * 1000;
let sessionTokenRpcMissing = false;
let sessionKeepAliveTimer = null;

function isSessionToken(value) {
  return typeof value === 'string' && value.startsWith(SESSION_TOKEN_PREFIX);
}

// A new token, or null - then the session keeps sending the password as before.
// sessionTokenRpcMissing is set only when the SQL isn't run (PGRST202), not on a network blip.
async function createSessionToken(username, password) {
  try {
    const { data, error } = await supabaseClient.rpc('staff_create_session', { p_username: username, p_password: password });
    if (error) {
      if (error.code === 'PGRST202') sessionTokenRpcMissing = true;
      return null;
    }
    return isSessionToken(data) ? data : null;
  } catch {
    return null;
  }
}

function startSessionKeepAlive() {
  if (sessionKeepAliveTimer) return;
  sessionKeepAliveTimer = setInterval(() => {
    const session = getPortalSession();
    if (session && isSessionToken(session.password)) refreshPortalSession(session);
  }, SESSION_KEEPALIVE_MS);
}

/**
 * Re-verifies the cached session against StaffUsers on every page load, so an admin
 * changing a user's warehouse/super-user flag mid-session takes effect on their next
 * page visit instead of requiring a manual logout/login to pick up the new values.
 */
async function refreshPortalSession(session) {
  try {
    const usesToken = isSessionToken(session.password);
    const { data, error } = usesToken
      ? await supabaseClient.rpc('staff_refresh_session', { p_username: session.username, p_token: session.password })
      : await supabaseClient.rpc('verify_login', { p_username: session.username, p_password: session.password });
    if (error) return session;

    const result = Array.isArray(data) ? data[0] : data;
    if (!result || !result.success) {
      // Credentials no longer valid (e.g. account deactivated) - force re-login.
      logout();
      return null;
    }

    // A session from before session tokens (signed in before the switch, or the SQL wasn't run
    // yet) moves to a token here, once, so it gets the faster calls without signing in again.
    let tokenFields = {};
    if (!usesToken && !session.tokenUnsupported) {
      const token = await createSessionToken(session.username, session.password);
      if (token) tokenFields = { password: token, loginPassword: session.password };
      else if (sessionTokenRpcMissing) tokenFields = { tokenUnsupported: true };
    }

    const refreshed = {
      ...session,
      ...tokenFields,
      displayName: result.display_name || session.displayName,
      warehouseName: result.warehouse_name || null,
      isSuperUser: !!result.is_super_user,
      isSalesUser: !!result.is_sales_user,
      isSerialAdmin: !!result.is_serial_admin,
      isDeliveryTeam: !!result.is_delivery_team,
      isOnlineOrderStaff: !!result.is_online_order_staff,
      isProductionMember: !!result.is_production_member,
      isPayrollOfficer: !!result.is_payroll_officer,
      isStoreManager: !!result.is_store_manager,
      isConversationsStaff: !!result.is_conversations_staff,
      staffRoles: result.staff_roles || [],
      isProductionManager: (result.staff_roles || []).includes('ProductionManager'),
    // Tank Maker / Stand Maker / Dispatcher - sees their own orders on Online Orders' My
    // Assignments tab (supabase_online_order_my_assignments.sql).
    isOrderMaker: (result.staff_roles || []).some((r) => ORDER_MAKER_ROLES.includes(r)),
      isCatalogEditor: (result.staff_roles || []).includes('CatalogEditor'),
      mustChangePassword: !!result.must_change_password
    };
    setPortalSession(refreshed);
    return refreshed;
  } catch {
    return session;
  }
}

// Where a session lands after signing in (or finishing a forced password change) with no more
// specific destination in mind - per "if the user is only active without any permission just show
// the payslips": a plain account with none of the flags below has nothing useful on the full
// Dashboard (no admin/sales/serial tooling), and isn't Delivery Team/Online Order Staff either
// (those already get their own dedicated dashboard.html landing block, unaffected by this - they
// still land on dashboard.html, which then shows that block). Land everyone else on My Payslips
// instead, since that's the one thing built specifically for a plain employee login.
function conversationsAppLaunched() {
  try {
    return sessionStorage.getItem('portalAppConversations') === '1';
  } catch {
    return false;
  }
}

function xenditAppLaunched() {
  try {
    return sessionStorage.getItem('portalAppXendit') === '1';
  } catch {
    return false;
  }
}

function getDefaultLandingPage(session) {
  if (!session) return 'dashboard.html';
  // Opened from the home-screen "Xendit" app (xendit-manifest.json, super users only) - go back there.
  if (session.isSuperUser && xenditAppLaunched()) return 'xendit-mobile.html';
  // Opened from the home-screen "Conversations" app (conversations-manifest.json) - go back there.
  if ((session.isSuperUser || session.isConversationsStaff) && conversationsAppLaunched()) return 'gma-conversations.html';
  if (isOrderMakerOnly(session)) return 'online-orders.html';
  // Per "some store manager can dispatch too.. we can open straight my assignments" - a Store
  // Manager who is also a Dispatcher lands on Online Orders, which opens on My Assignments for them
  // (js/onlineOrders.js init). The Dashboard stays one click away in the nav.
  if (session.isStoreManager && !session.isSuperUser && (session.staffRoles || []).includes('Dispatcher')) return 'online-orders.html';
  return hasNoPortalPermission(session) ? 'my-payslips.html' : 'dashboard.html';
}

function logout() {
  sessionStorage.removeItem(PORTAL_SESSION_KEY);
  window.location.href = 'staff-login.html';
}

function wireLogoutButton(buttonId) {
  const btn = document.getElementById(buttonId);
  if (btn) btn.addEventListener('click', logout);
}
