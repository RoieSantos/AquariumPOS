// Item Setup page logic (super users only, read-only view of the persisted Items table).
// No password re-entry prompt - super user status alone is enough, same trust model as
// Online Orders/Expenses (reuses the password captured at login, session.password, see
// auth.js).
//
// SIMPLIFIED to a plain persisted-table read (per "now that the items and variants are
// syncing over via cron, can we remove any manual sync over in the portal") - this page used
// to live-fetch from Pancake on every page load/search (throttled to once per 3 minutes,
// auto-persisting each product as it fetched, admin_list_items_live), because nothing else
// kept Items/Variants fresh unless the desktop app happened to be running. Now that
// cron_sync_items_from_pancake (supabase_pancake_manual_sync.sql) keeps both tables fresh
// every 5 minutes in the background regardless of anyone browsing this page, that live-fetch
// complexity is redundant - this just reads admin_list_items directly, same as every other
// portal list page.
//
// ITEM CARD (per "can you show the item setup as card same as business central too"): clicking a
// row opens the item as a Business Central-style card document - collapsible FastTabs for
// General/Prices/Cost & Vendors/Units of Measure/Variants, Maximize, the picture where BC keeps
// its FactBox. It replaces the side factbox this page used to have (per the earlier "a section on
// the side like a factbox to show Variants/Images"), which had run out of room once vendors and
// units of measure joined it.
//
// LIST (2026-10-24): the list itself is now a BC list page - filter pane left, FactBox right (a read-only
// summary of the selected row; editing stays on the card). See "Items list" below.
//
// The element ids are still the factbox's, so nothing about how each field saves changed - only
// where it sits. Variants are still fetched per click (admin_list_variants) rather than preloaded
// for every row, since only one item is open at a time.
let currentSession = null;
let itemSearchDebounceHandle = null;
let itemsByCode = new Map();
let openFactboxCode = null;
let currentSearch = '';
let currentPage = 1;
let currentPageSize = 50;
let loadGeneration = 0;

// Vendor names and a vendor's own item number are free text - escaped before going into
// innerHTML. Same local helper the other list pages keep (purchaseOrders.js, itemSetup's sibling
// pages) rather than a shared script this page does not load.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function formatMoney(value) {
  if (value === null || value === undefined) return '';
  return Number(value).toFixed(2);
}

async function loadVariantCounts() {
  const { data, error } = await supabaseClient.rpc('admin_count_variants_by_item', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });

  if (error || !data) {
    variantCountsByItemCode = new Map();
    return;
  }

  variantCountsByItemCode = new Map(data.map((r) => [r.main_item_code, r.variant_count]));
}

let variantCountsByItemCode = new Map();

// Vendor tagging (factbox) - per "tag the item" to a vendor, see supabase_vendor_tables.sql /
// docs/vendor-setup.html. Vendor counts are expected to be small, so a plain <select> loaded
// once at page load is enough - no need for the debounced search-dropdown pattern Transfer
// Orders uses for large item/variant lookups.
let vendorOptions = []; // [{ code, name }]

async function loadVendorOptionsOnce() {
  const { data, error } = await supabaseClient.rpc('admin_list_vendors', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_search: null,
    p_page: 1,
    p_page_size: 500
  });

  if (error || !data) {
    vendorOptions = [];
    return;
  }

  vendorOptions = data.filter((v) => v.vendor_code).map((v) => ({ code: v.vendor_code, name: v.name }));
}

function populateFactboxVendorSelect(selectedCode) {
  const select = document.getElementById('factboxVendorSelect');
  const options = vendorOptions
    .map((v) => `<option value="${v.code}">${v.code} - ${v.name}</option>`)
    .join('');
  select.innerHTML = '<option value="">(No vendor tagged)</option>' + options;
  select.value = selectedCode || '';
}

// Item Vendor catalog (supabase_item_vendors_catalog.sql) - BC's Item Vendor Catalog: every
// vendor who can supply this item, with that vendor's own item number, price and lead time. The
// primary vendor (Items."VendorCode", the select above) always appears here too, badged and
// non-removable - removing it would leave the item tagged to a vendor its own catalog denies.
let factboxItemVendors = [];

function itemVendorRowHtml(v) {
  const cost = v.cost === null || v.cost === undefined ? '' : Number(v.cost);
  return `
    <div class="item-vendor-row" data-vendor-code="${escapeHtml(v.vendor_code)}">
      <div class="item-vendor-row-header">
        <span>${escapeHtml(v.vendor_name || v.vendor_code)}</span>
        ${v.is_primary ? '<span class="badge badge-primary">Primary</span>' : ''}
        ${v.is_primary ? '' : '<button type="button" class="item-vendor-remove" title="Remove this vendor">&times;</button>'}
      </div>
      <div class="item-vendor-row-fields">
        <input type="text" class="item-vendor-no" value="${escapeHtml(v.vendor_item_no || '')}" placeholder="Vendor's item no." title="This vendor's own code for the item - printed on the Purchase Order" />
        <input type="number" class="item-vendor-cost" step="0.01" min="0" value="${cost}" placeholder="Cost" title="This vendor's price - leave blank to use the item's own cost" />
        <input type="number" class="item-vendor-lead" step="1" min="0" value="${v.lead_time_days ?? ''}" placeholder="Days" title="Lead time in days" />
        <button type="button" class="btn btn-secondary btn-sm item-vendor-save">Save</button>
      </div>
    </div>
  `;
}

// Only vendors not already on the item are offerable - adding one twice is the same row.
function populateFactboxAddVendorSelect() {
  const taken = new Set(factboxItemVendors.map((v) => v.vendor_code));
  const available = vendorOptions.filter((v) => !taken.has(v.code));
  const select = document.getElementById('factboxAddVendorSelect');

  select.innerHTML = available.length === 0
    ? '<option value="">All vendors already added</option>'
    : available.map((v) => `<option value="${v.code}">${v.code} - ${v.name}</option>`).join('');

  document.getElementById('factboxAddVendorBtn').disabled = available.length === 0;
}

async function loadFactboxItemVendors(code) {
  const container = document.getElementById('factboxItemVendors');
  container.innerHTML = '<p class="muted">Loading vendors...</p>';

  const { data, error } = await supabaseClient.rpc('staff_list_item_vendors', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code
  });

  // The factbox may have moved to another item while this was in flight.
  if (openFactboxCode !== code) return;

  if (error) {
    container.innerHTML = `<p class="error-text">${error.message}</p>`;
    return;
  }

  factboxItemVendors = data || [];
  container.innerHTML = factboxItemVendors.length === 0
    ? '<p class="muted">No vendors linked to this item yet.</p>'
    : factboxItemVendors.map(itemVendorRowHtml).join('');

  populateFactboxAddVendorSelect();
}

async function saveItemVendor(rowEl) {
  const vendorCode = rowEl.dataset.vendorCode;
  const costRaw = rowEl.querySelector('.item-vendor-cost').value.trim();
  const leadRaw = rowEl.querySelector('.item-vendor-lead').value.trim();
  const btn = rowEl.querySelector('.item-vendor-save');

  btn.disabled = true;
  btn.textContent = 'Saving...';

  const { error } = await supabaseClient.rpc('admin_upsert_item_vendor', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_vendor_code: vendorCode,
    p_vendor_item_no: rowEl.querySelector('.item-vendor-no').value.trim() || null,
    // Blank cost means "no separate price for this vendor" - it falls back to the item's own
    // cost, which is not the same as agreeing a price of zero.
    p_cost: costRaw === '' ? null : Number(costRaw),
    p_lead_time_days: leadRaw === '' ? null : Number(leadRaw)
  });

  btn.disabled = false;
  btn.textContent = error ? 'Save' : 'Saved';

  if (error) {
    window.alert(error.message || 'Failed to save this vendor.');
    return;
  }

  setTimeout(() => { btn.textContent = 'Save'; }, 1500);
}

async function addItemVendor() {
  const vendorCode = document.getElementById('factboxAddVendorSelect').value;
  if (!vendorCode || !openFactboxCode) return;

  const { error } = await supabaseClient.rpc('admin_upsert_item_vendor', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_vendor_code: vendorCode
  });

  if (error) {
    window.alert(error.message || 'Failed to add this vendor.');
    return;
  }

  await loadFactboxItemVendors(openFactboxCode);
}

async function removeItemVendor(vendorCode) {
  if (!window.confirm(`Remove this vendor from ${openFactboxCode}? Purchase Orders already raised are not affected.`)) return;

  const { error } = await supabaseClient.rpc('admin_remove_item_vendor', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_vendor_code: vendorCode
  });

  if (error) {
    window.alert(error.message || 'Failed to remove this vendor.');
    return;
  }

  await loadFactboxItemVendors(openFactboxCode);
}

// Units of Measure (supabase_units_of_measure.sql) - BC's Item Unit of Measure. The base unit is
// what stock and cost are counted in; every other unit carries its conversion into base, which is
// what lets a Purchase Order be raised in boxes and still stock in pieces.
let unitOfMeasureOptions = []; // the global code list, loaded once
let factboxItemUoms = [];

async function loadUnitOfMeasureOptions() {
  const { data, error } = await supabaseClient.rpc('staff_list_units_of_measure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });

  if (error) {
    console.error('staff_list_units_of_measure failed:', error);
    return;
  }

  unitOfMeasureOptions = data || [];
  // Suggestions for the "add a unit" box - typing a code that is not on the list creates it, so
  // this is a datalist rather than a select.
  document.getElementById('uomCodeList').innerHTML = unitOfMeasureOptions
    .map((u) => `<option value="${escapeHtml(u.code)}">${escapeHtml(u.description || '')}</option>`)
    .join('');
}

function itemUomRowHtml(u) {
  const label = [u.unit_of_measure_code, u.description].filter(Boolean).join(' - ');
  return `
    <div class="item-uom-row" data-uom-code="${escapeHtml(u.unit_of_measure_code)}">
      <span class="item-uom-code" title="${escapeHtml(label)}">${escapeHtml(u.unit_of_measure_code)}</span>
      ${u.is_base ? '<span class="badge badge-primary">Base</span>' : ''}
      ${u.is_purch ? '<span class="badge badge-glass">Buy</span>' : ''}
      <input type="number" class="item-uom-qty" step="0.0001" min="0" value="${Number(u.qty_per_unit_of_measure)}" ${u.is_base ? 'disabled title="The base unit is always 1 of itself"' : 'title="How many base units one of these contains"'} />
      ${u.is_base || u.is_purch ? '' : '<button type="button" class="item-uom-remove" title="Remove this unit">&times;</button>'}
    </div>
  `;
}

// Which unit is base and which is the buying default are read back off the item's own unit list
// (staff_list_item_units_of_measure derives both from the Items row), so admin_list_items does not
// have to grow two more columns just to fill these two pickers.
function populateFactboxUomSelects() {
  const baseSelect = document.getElementById('factboxBaseUomSelect');
  const purchSelect = document.getElementById('factboxPurchUomSelect');

  // Base may be switched to a unit the item does not have yet (that is how a brand-new item gets
  // off PCS), so it offers the whole master list.
  baseSelect.innerHTML = unitOfMeasureOptions
    .map((u) => `<option value="${escapeHtml(u.code)}">${escapeHtml(u.code)}</option>`)
    .join('');
  baseSelect.value = factboxItemUoms.find((u) => u.is_base)?.unit_of_measure_code || 'PCS';

  // The buying unit must be one the item has a conversion for - anything else would leave a
  // quantity that cannot be converted to stock.
  purchSelect.innerHTML = '<option value="">(Same as base)</option>' + factboxItemUoms
    .map((u) => `<option value="${escapeHtml(u.unit_of_measure_code)}">${escapeHtml(u.unit_of_measure_code)}</option>`)
    .join('');
  purchSelect.value = factboxItemUoms.find((u) => u.is_purch)?.unit_of_measure_code || '';
}

// Actual on-hand per warehouse, from the Item Ledger (staff_get_item_stock_by_warehouse).
async function loadItemCardStockByLocation(code) {
  const el = document.getElementById('itemCardStockByLocation');
  el.textContent = 'Loading...';

  const { data, error } = await supabaseClient.rpc('staff_get_item_stock_by_warehouse', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code
  });

  if (openFactboxCode !== code) return;

  if (error) {
    el.innerHTML = `<span class="error-text">${escapeHtml(error.message)}</span>`;
    return;
  }

  el.innerHTML = !data || data.length === 0
    ? '-'
    : data.map((w) => {
        // Opens the Item Ledger Entries page filtered to this item + warehouse (all time).
        const href = `item-ledger-entries.html?search=${encodeURIComponent(code)}&warehouse=${encodeURIComponent(w.warehouse_id)}`;
        return `<div>${escapeHtml(w.warehouse_name)}: <a href="${href}" title="View item ledger entries for this location"><strong>${Number(w.quantity).toLocaleString()}</strong></a></div>`;
      }).join('');
}

async function loadFactboxItemUoms(code) {
  const container = document.getElementById('factboxItemUoms');
  container.innerHTML = '<p class="muted">Loading units...</p>';

  const { data, error } = await supabaseClient.rpc('staff_list_item_units_of_measure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code
  });

  if (openFactboxCode !== code) return;

  if (error) {
    container.innerHTML = `<p class="error-text">${error.message}</p>`;
    return;
  }

  factboxItemUoms = data || [];
  container.innerHTML = factboxItemUoms.length === 0
    ? '<p class="muted">No units defined.</p>'
    : factboxItemUoms.map(itemUomRowHtml).join('');

  populateFactboxUomSelects();

  const base = factboxItemUoms.find((u) => u.is_base)?.unit_of_measure_code;
  const purch = factboxItemUoms.find((u) => u.is_purch)?.unit_of_measure_code;
  document.getElementById('itemCardUomSummary').textContent =
    [base ? `Base ${base}` : null, purch ? `Buy ${purch}` : null].filter(Boolean).join(' · ');
}

async function saveItemUom(uomCode, qtyPer) {
  const { error } = await supabaseClient.rpc('admin_upsert_item_unit_of_measure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_unit_of_measure_code: uomCode,
    p_qty_per_unit_of_measure: qtyPer
  });

  if (error) {
    window.alert(error.message || 'Failed to save this unit.');
    return false;
  }

  return true;
}

async function addItemUom() {
  const codeInput = document.getElementById('factboxAddUomCode');
  const qtyInput = document.getElementById('factboxAddUomQty');
  const code = codeInput.value.trim().toUpperCase();
  const qty = Number(qtyInput.value);

  if (!code || !openFactboxCode) return;
  if (!qty || qty <= 0) {
    window.alert('Enter how many base units one of these contains.');
    return;
  }

  if (!(await saveItemUom(code, qty))) return;

  codeInput.value = '';
  qtyInput.value = '';
  await loadUnitOfMeasureOptions();
  await loadFactboxItemUoms(openFactboxCode);
}

async function removeItemUom(uomCode) {
  const { error } = await supabaseClient.rpc('admin_remove_item_unit_of_measure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_unit_of_measure_code: uomCode
  });

  if (error) {
    window.alert(error.message || 'Failed to remove this unit.');
    return;
  }

  await loadFactboxItemUoms(openFactboxCode);
}

// ---- Assemble to Order (BOM) - supabase_assemble_to_order.sql ----
let factboxBomPicked = null; // { code, name } chosen from the component search
let factboxBomSearchTimer = null;

function bomRowHtml(c) {
  return `
    <div class="item-uom-row" data-component-code="${escapeHtml(c.component_code)}">
      <span class="item-uom-code" title="${escapeHtml(c.component_name)}" style="flex:1;">${escapeHtml(c.component_code)} - ${escapeHtml(c.component_name)}</span>
      <input type="number" class="item-bom-qty" step="0.0001" min="0" value="${Number(c.qty_per)}" title="How many of this component go into ONE parent" />
      <button type="button" class="item-bom-remove" title="Remove this component">&times;</button>
    </div>
  `;
}

async function loadFactboxBom(code) {
  const body = document.getElementById('factboxBomBody');
  const check = document.getElementById('factboxAtoCheckbox');
  document.getElementById('factboxBomSaved').classList.add('hidden');
  factboxBomPicked = null;
  document.getElementById('factboxBomPicked').textContent = '';
  document.getElementById('factboxBomHits').innerHTML = '';
  document.getElementById('factboxBomSearch').value = '';
  document.getElementById('factboxBomQty').value = '';

  const { data, error } = await supabaseClient.rpc('staff_get_item_bom', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code
  });
  if (openFactboxCode !== code) return;

  if (error) {
    // Most likely supabase_assemble_to_order.sql has not been run yet.
    document.getElementById('factboxBomComponents').innerHTML = `<p class="error-text">${escapeHtml(error.message)}</p>`;
    body.classList.remove('hidden');
    return;
  }

  const bom = data || { assemble_to_order: false, components: [] };
  check.checked = !!bom.assemble_to_order;
  body.classList.toggle('hidden', !bom.assemble_to_order);
  document.getElementById('factboxBomComponents').innerHTML = bom.components.length === 0
    ? '<p class="muted">No components yet - add what goes into one of this item.</p>'
    : bom.components.map(bomRowHtml).join('');
  document.getElementById('itemCardBomSummary').textContent = bom.assemble_to_order
    ? `${bom.components.length} component(s)`
    : '';
}

async function saveFactboxAssembleToOrder() {
  const check = document.getElementById('factboxAtoCheckbox');
  const { error } = await supabaseClient.rpc('admin_set_item_assemble_to_order', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_enabled: check.checked
  });
  if (error) {
    window.alert(error.message || 'Failed to save.');
    check.checked = !check.checked;
    return;
  }
  await loadFactboxBom(openFactboxCode);
  document.getElementById('factboxBomSaved').classList.remove('hidden');
}

async function saveBomComponent(componentCode, qty) {
  const { error } = await supabaseClient.rpc('admin_upsert_item_bom_component', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_parent_code: openFactboxCode,
    p_component_code: componentCode,
    p_qty_per: qty
  });
  if (error) {
    window.alert(error.message || 'Failed to save this component.');
    return false;
  }
  return true;
}

async function addBomComponent() {
  const qty = Number(document.getElementById('factboxBomQty').value);
  if (!factboxBomPicked) {
    window.alert('Search and pick a component item first.');
    return;
  }
  if (!qty || qty <= 0) {
    window.alert('Enter how many of this component go into one parent.');
    return;
  }
  if (!(await saveBomComponent(factboxBomPicked.code, qty))) return;
  await loadFactboxBom(openFactboxCode);
}

async function removeBomComponent(componentCode) {
  const { error } = await supabaseClient.rpc('admin_remove_item_bom_component', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_parent_code: openFactboxCode,
    p_component_code: componentCode
  });
  if (error) {
    window.alert(error.message || 'Failed to remove this component.');
    return;
  }
  await loadFactboxBom(openFactboxCode);
}

function wireFactboxBom() {
  document.getElementById('factboxAtoCheckbox').addEventListener('change', saveFactboxAssembleToOrder);
  document.getElementById('factboxBomAddBtn').addEventListener('click', addBomComponent);

  document.getElementById('factboxBomSearch').addEventListener('input', () => {
    clearTimeout(factboxBomSearchTimer);
    factboxBomPicked = null;
    document.getElementById('factboxBomPicked').textContent = '';
    const term = document.getElementById('factboxBomSearch').value.trim();
    const hitsEl = document.getElementById('factboxBomHits');
    if (!term) { hitsEl.innerHTML = ''; return; }
    factboxBomSearchTimer = setTimeout(async () => {
      const { data } = await supabaseClient.rpc('staff_search_items', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_search: term,
        p_limit: 8
      });
      hitsEl.innerHTML = (data || [])
        .filter((h) => h.code !== openFactboxCode)
        .map((h) => `<div class="item-vendor-row bom-hit" style="cursor:pointer;" data-code="${escapeHtml(h.code)}" data-name="${escapeHtml(h.name)}">${escapeHtml(h.code)} - ${escapeHtml(h.name)}</div>`)
        .join('') || '<div class="muted">No items found.</div>';
    }, 250);
  });

  document.getElementById('factboxBomHits').addEventListener('click', (e) => {
    const hit = e.target.closest('.bom-hit');
    if (!hit) return;
    factboxBomPicked = { code: hit.dataset.code, name: hit.dataset.name };
    document.getElementById('factboxBomPicked').textContent = `Selected: ${factboxBomPicked.code} - ${factboxBomPicked.name}`;
    document.getElementById('factboxBomSearch').value = factboxBomPicked.code;
    document.getElementById('factboxBomHits').innerHTML = '';
  });

  const listEl = document.getElementById('factboxBomComponents');
  listEl.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.item-bom-remove');
    if (removeBtn) removeBomComponent(removeBtn.closest('.item-uom-row').dataset.componentCode);
  });
  // A quantity saves when you leave the box, same as the unit-of-measure rows.
  listEl.addEventListener('change', async (e) => {
    const input = e.target.closest('.item-bom-qty');
    if (!input) return;
    const qty = Number(input.value);
    if (!qty || qty <= 0) {
      window.alert('Quantity per must be greater than zero.');
      await loadFactboxBom(openFactboxCode);
      return;
    }
    await saveBomComponent(input.closest('.item-uom-row').dataset.componentCode, qty);
  });
}

async function saveFactboxUnitsOfMeasure() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxUomSaved');
  savedEl.classList.add('hidden');

  const btn = document.getElementById('factboxUomSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';

  const { error } = await supabaseClient.rpc('admin_set_item_units_of_measure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_base_unit_of_measure: document.getElementById('factboxBaseUomSelect').value,
    p_purch_unit_of_measure: document.getElementById('factboxPurchUomSelect').value || null
  });

  btn.disabled = false;
  btn.textContent = 'Save';

  if (error) {
    window.alert(error.message || 'Failed to save the units of measure.');
    return;
  }

  await loadFactboxItemUoms(openFactboxCode);
  savedEl.classList.remove('hidden');
}

async function saveFactboxVendor() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxVendorSaved');
  savedEl.classList.add('hidden');

  const saveBtn = document.getElementById('factboxVendorSaveBtn');
  const vendorCode = document.getElementById('factboxVendorSelect').value;
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { error } = await supabaseClient.rpc('admin_set_item_vendor', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_vendor_code: vendorCode || null
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save';

  if (error) {
    window.alert(error.message);
    return;
  }

  // Keep the cached row in sync so re-opening the factbox (or a later render) shows the tag
  // without a full list reload.
  const item = itemsByCode.get(openFactboxCode);
  if (item) {
    item.vendor_code = vendorCode || null;
    item.vendor_name = vendorOptions.find((v) => v.code === vendorCode)?.name || null;
  }

  // Per "once i update the vendor on the item setup can you auto update the item list so I can
  // see the vendor updated" - patches just the Vendor cell of this item's row in place (4th <td>,
  // matching itemRowsHtml's column order) rather than a full loadItems() reload, which would also
  // reset scroll position/pagination for no reason.
  const row = document.querySelector(`#itemTableBody tr[data-code="${openFactboxCode}"]`);
  if (row) {
    row.children[3].innerHTML = item?.vendor_name || '<span class="muted">-</span>';
  }

  if (item) renderItemCardGeneral(item);

  // The primary is also a catalog entry (admin_set_item_vendor files it there), and which row
  // wears the "Primary" badge has just changed - so the list below is reloaded, not patched.
  await loadFactboxItemVendors(openFactboxCode);

  savedEl.classList.remove('hidden');
}

// Item cost (factbox) - per "in the items can we add cost per item?". Has its own Save button
// rather than saving on blur, matching the Vendor picker: a mistyped cost silently overwriting the
// old one would be hard to notice, and this is the figure Purchase Orders total from.
//
// Note the cost can also change WITHOUT anyone editing it here: posting a Purchase Order writes
// the cost actually paid back onto the item (see staff_post_purchase_order in
// supabase_item_cost_and_po_line_cost.sql), so a value shown here may be a PO's doing.
async function saveFactboxCost() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxCostSaved');
  const input = document.getElementById('factboxCostInput');
  const saveBtn = document.getElementById('factboxCostSaveBtn');
  savedEl.classList.add('hidden');

  const raw = input.value.trim();
  const cost = raw === '' ? null : Number(raw);

  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) {
    window.alert('Enter a cost of 0 or more, or leave it blank if the item is not costed yet.');
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { error } = await supabaseClient.rpc('admin_set_item_cost', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_cost: cost
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save';

  if (error) {
    window.alert(error.message);
    return;
  }

  // Same in-place patch the Vendor save does - keeps the cached row and the visible Cost cell
  // (5th <td>, matching itemRowsHtml's column order) in step without a full reload.
  const item = itemsByCode.get(openFactboxCode);
  if (item) item.cost = cost;

  const row = document.querySelector(`#itemTableBody tr[data-code="${openFactboxCode}"]`);
  if (row) {
    row.children[4].innerHTML = cost === null ? '<span class="muted">-</span>' : formatMoney(cost);
  }

  if (item) renderItemCardGeneral(item);

  savedEl.classList.remove('hidden');
}

// Item Price - unlike Cost/Wholesale Price this is not a portal-only field: admin_set_item_price
// (supabase_item_price_pancake_push.sql) pushes it to Pancake first and only updates the portal if
// Pancake accepts it, so an error here means nothing changed anywhere. The local POS then picks it
// up from Pancake on its own timer.
async function saveFactboxPrice() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxPriceSaved');
  const warningEl = document.getElementById('factboxPriceWarning');
  const input = document.getElementById('factboxPriceInput');
  const saveBtn = document.getElementById('factboxPriceSaveBtn');
  savedEl.classList.add('hidden');
  warningEl.classList.add('hidden');

  const raw = input.value.trim();
  const price = raw === '' ? null : Number(raw);

  if (price === null || !Number.isFinite(price) || price < 0) {
    window.alert('Enter a price of 0 or more.');
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const code = openFactboxCode;
  const { data, error } = await supabaseClient.rpc('admin_set_item_price', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code,
    p_price: price
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save';

  if (error) {
    window.alert(error.message);
    return;
  }

  // Pancake is the master, so the stored price is whatever it echoed back - normally the value that
  // was typed, but if Pancake rounded it the box and table should show what actually stuck.
  const storedPrice = Number(data?.price);
  const item = itemsByCode.get(code);
  if (item) item.price = storedPrice;

  const row = document.querySelector(`#itemTableBody tr[data-code="${code}"]`);
  if (row) row.children[5].innerHTML = formatMoney(storedPrice);

  if (openFactboxCode === code) {
    input.value = storedPrice;
    if (item) renderItemCardGeneral(item);
  }

  const notes = [];
  if (data && Number(data.requested) !== storedPrice) {
    notes.push(`Saved as ${formatMoney(storedPrice)} instead of ${formatMoney(data.requested)} - prices are sent to Pancake as whole numbers.`);
  }
  if (data && !data.pancake_confirmed) {
    notes.push('Pancake accepted the update but did not confirm the new price - check it in Pancake.');
  }
  if (data && data.retail_price_override !== null && data.retail_price_override !== undefined) {
    notes.push(`This item also has a Retail Price of ${formatMoney(data.retail_price_override)}, and Order Now and the AI bot quote that instead of Price.`);
  }

  if (notes.length > 0) {
    warningEl.textContent = notes.join(' ');
    warningEl.classList.remove('hidden');
  }
  savedEl.classList.remove('hidden');
}

async function saveFactboxWholesalePrice() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxWholesalePriceSaved');
  const input = document.getElementById('factboxWholesalePriceInput');
  const saveBtn = document.getElementById('factboxWholesalePriceSaveBtn');
  savedEl.classList.add('hidden');

  const raw = input.value.trim();
  const wholesalePrice = raw === '' ? null : Number(raw);

  if (wholesalePrice !== null && (!Number.isFinite(wholesalePrice) || wholesalePrice < 0)) {
    window.alert('Enter a wholesale price of 0 or more, or leave it blank if not set.');
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { error } = await supabaseClient.rpc('admin_set_item_wholesale_price', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_wholesale_price: wholesalePrice
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save';

  if (error) {
    window.alert(error.message);
    return;
  }

  const item = itemsByCode.get(openFactboxCode);
  if (item) item.wholesale_price = wholesalePrice;

  // Same in-place patch the Cost save does - keeps the cached row and the visible Wholesale
  // Price cell (7th <td>, matching itemRowsHtml's column order) in step without a full reload.
  const row = document.querySelector(`#itemTableBody tr[data-code="${openFactboxCode}"]`);
  if (row) {
    row.children[6].innerHTML = wholesalePrice === null ? '<span class="muted">-</span>' : formatMoney(wholesalePrice);
  }

  savedEl.classList.remove('hidden');
}

// "Hide from Order Now SET" toggle (factbox) - per "add a field to not show in the SET" request,
// see supabase_item_hide_from_set.sql. Saves immediately on check/uncheck (no separate Save
// button - a single checkbox doesn't need the confirm-before-save step the Vendor picker has).
async function saveFactboxHideFromSet() {
  if (!openFactboxCode) return;

  const savedEl = document.getElementById('factboxHideFromSetSaved');
  const checkbox = document.getElementById('factboxHideFromSetCheckbox');
  savedEl.classList.add('hidden');
  checkbox.disabled = true;

  const { error } = await supabaseClient.rpc('admin_set_item_hide_from_set', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: openFactboxCode,
    p_hide_from_set: checkbox.checked
  });

  checkbox.disabled = false;

  if (error) {
    window.alert(error.message);
    checkbox.checked = !checkbox.checked; // revert the optimistic UI change
    return;
  }

  const item = itemsByCode.get(openFactboxCode);
  if (item) {
    item.hide_from_set = checkbox.checked;
  }

  savedEl.classList.remove('hidden');
}

// ---------------------------------------------------------------- Items list (Business Central list page)
// Per "beautify the item setup.. same as business central list with factbox on the right panel and
// filter feature on the left": the shared BC list shell (css/bc-list.css, same as Item Ledger Entries /
// Customers) - "Filter list by" pane, sortable grid, FactBox. Filters, sort and paging all run server
// side in admin_list_items (supabase_item_setup_bc_list.sql), so they apply across the whole catalog,
// not just the page on screen. A click selects a row for the FactBox; the No. link, a double-click,
// Enter or Edit opens the Item Card below.

let selectedItemCode = null;
// Super User = everything. Catalog Editor role (supabase_catalog_editor_role.sql) = the catalog only:
// no Unit Cost, vendors, price changes, units of measure, Assemble to Order or Excel. The RPCs enforce
// it; this just keeps their parts off the screen (applyCatalogEditorView).
let canManageMoney = false;
let listSort = { key: 'name', desc: false };
let listFiltersSupported = true; // false until supabase_item_setup_bc_list.sql is run - then only search / category work
// BC opens a list with the filter pane shut when there is no room for it; here it is open whenever the
// grid still gets a fair width beside it.
let filterPaneOpen = window.innerWidth >= 1100;

const LIST_FILTERS = [
  { key: 'category', id: 'itemCategoryFilter', label: 'Category' },
  { key: 'status', id: 'itemStatusFilter', label: 'Status' },
  { key: 'vendor', id: 'itemVendorFilter', label: 'Vendor' },
  { key: 'brand', id: 'itemBrandFilter', label: 'Brand' },
  { key: 'cost', id: 'itemCostFilter', label: 'Unit Cost' },
  { key: 'wholesale', id: 'itemWholesaleFilter', label: 'Wholesale' },
  { key: 'priceFrom', id: 'itemPriceFrom', label: 'Price from' },
  { key: 'priceTo', id: 'itemPriceTo', label: 'Price to' }
];

function filterValue(id) {
  return document.getElementById(id).value.trim();
}

function moneyCell(value) {
  return value === null || value === undefined ? '<span class="muted">-</span>' : formatMoney(value);
}

function itemRowsHtml(items) {
  return items
    .map((i) => {
      const code = escapeHtml(i.code || '');
      const variantCount = variantCountsByItemCode.get(i.code);
      // Variants page is Super User only - a Catalog Editor sees the count (variants are on the card).
      const variantsCell = !variantCount
        ? '<span class="muted">-</span>'
        : canManageMoney
          ? `<a href="variant-setup.html?item=${encodeURIComponent(i.code)}">View (${variantCount})</a>`
          : String(variantCount);
      const inactive = i.is_active === false;
      const classes = [inactive ? 'item-inactive' : '', i.code === selectedItemCode ? 'selected' : ''].filter(Boolean).join(' ');
      return `
      <tr data-code="${code}"${classes ? ` class="${classes}"` : ''}>
        <td><a href="#" class="bc-doc-no" data-open-card>${code}</a></td>
        <td class="item-name-cell" title="${escapeHtml(i.name || '')}">${escapeHtml(i.name || '')}</td>
        <td>${escapeHtml(i.category_code || '')}</td>
        <td>${i.brand ? escapeHtml(i.brand) : '<span class="muted">-</span>'}</td>
        <td>${i.vendor_name ? escapeHtml(i.vendor_name) : '<span class="muted">-</span>'}</td>
        <td class="num">${moneyCell(i.cost)}</td>
        <td class="num">${moneyCell(i.price)}</td>
        <td class="num">${moneyCell(i.wholesale_price)}</td>
        <td>${variantsCell}</td>
        <td><span class="item-status ${inactive ? 'item-status-off' : 'item-status-on'}">${inactive ? 'Inactive' : 'Active'}</span></td>
      </tr>
    `;
    })
    .join('');
}

function listRpcArgs() {
  const args = {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_search: currentSearch || null,
    p_page: currentPage,
    p_page_size: currentPageSize,
    p_category_code: filterValue('itemCategoryFilter') || null
  };
  if (!listFiltersSupported) return args;

  const priceFrom = filterValue('itemPriceFrom');
  const priceTo = filterValue('itemPriceTo');
  return {
    ...args,
    p_status: filterValue('itemStatusFilter') || null,
    p_vendor_code: filterValue('itemVendorFilter') || null,
    p_brand: filterValue('itemBrandFilter') || null,
    p_cost_filter: filterValue('itemCostFilter') || null,
    p_wholesale_filter: filterValue('itemWholesaleFilter') || null,
    p_price_from: priceFrom === '' ? null : Number(priceFrom),
    p_price_to: priceTo === '' ? null : Number(priceTo),
    p_sort: listSort.key,
    p_sort_desc: listSort.desc
  };
}

// PostgREST answers PGRST202 when no function matches the arguments - the new filters are sent to a
// database that still has the old admin_list_items.
function isMissingSignature(error) {
  return error && (error.code === 'PGRST202' || /could not find the function/i.test(error.message || ''));
}

async function loadItems() {
  const tbody = document.getElementById('itemTableBody');
  tbody.innerHTML = '<tr><td colspan="10" class="cell-msg">Loading items...</td></tr>';

  const thisGeneration = ++loadGeneration;

  let { data, error } = await supabaseClient.rpc('admin_list_items', listRpcArgs());
  if (isMissingSignature(error) && listFiltersSupported) {
    listFiltersSupported = false;
    showListInfo('Only Search and Category filter for now - run sql/supabase_item_setup_bc_list.sql to turn on the other filters and column sorting.');
    ({ data, error } = await supabaseClient.rpc('admin_list_items', listRpcArgs()));
  }

  if (thisGeneration !== loadGeneration) return; // a newer search/page request superseded this one

  if (error) {
    tbody.innerHTML = `<tr><td colspan="10" class="cell-msg error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  const rows = data || [];
  itemsByCode = new Map(rows.map((i) => [i.code, i]));

  // BC keeps the current row when the list refreshes; otherwise the first row becomes current.
  if (!itemsByCode.has(selectedItemCode)) selectedItemCode = rows.length ? rows[0].code : null;

  tbody.innerHTML = rows.length === 0
    ? '<tr><td colspan="10" class="cell-msg">No items match these filters.</td></tr>'
    : itemRowsHtml(rows);

  renderPaginationBar(
    document.getElementById('itemPaginationBar'),
    { page: currentPage, pageSize: currentPageSize, totalCount: rows[0]?.total_count || 0 },
    {
      onPageChange: (newPage) => { currentPage = newPage; loadItems(); },
      onPageSizeChange: (newSize) => { currentPageSize = newSize; currentPage = 1; loadItems(); }
    }
  );

  renderSortArrows();
  renderFilterChips();
  updateListActions();
  renderListFactBox();
  fitItemGrid();

  // If the card was open for an item that's still in this refreshed result set, keep it
  // open and refresh its contents; otherwise close it (the item scrolled out of view/search).
  if (openFactboxCode && itemsByCode.has(openFactboxCode)) {
    openFactbox(openFactboxCode);
  } else {
    closeFactbox();
  }
}

function reloadFromFirstPage() {
  currentPage = 1;
  loadItems();
}

function showListInfo(text) {
  document.getElementById('itemListInfoText').textContent = text;
  document.getElementById('itemListInfoBar').classList.remove('hidden');
}

// ---------------------------------------------------------------- filter pane, chips, sort

function filterDisplayValue(f) {
  const el = document.getElementById(f.id);
  if (el.tagName === 'SELECT') return el.options[el.selectedIndex]?.textContent || el.value;
  return el.value.trim();
}

// The applied filters as removable chips above the list, so a hidden filter pane never hides why
// items are missing.
function renderFilterChips() {
  const chips = LIST_FILTERS
    .filter((f) => filterValue(f.id) !== '')
    .map((f) => `<span class="bc-chip">${escapeHtml(f.label)}: ${escapeHtml(filterDisplayValue(f))}<button type="button" data-clear-filter="${f.id}" aria-label="Remove this filter">&times;</button></span>`);
  const box = document.getElementById('filterChips');
  box.innerHTML = chips.join('');
  box.classList.toggle('hidden', chips.length === 0);
}

function clearFilters() {
  LIST_FILTERS.forEach((f) => { document.getElementById(f.id).value = ''; });
  document.getElementById('itemSearchInput').value = '';
  currentSearch = '';
  reloadFromFirstPage();
}

function renderSortArrows() {
  document.querySelectorAll('#itemHeaderRow th.sortable').forEach((th) => {
    const active = listFiltersSupported && th.dataset.sort === listSort.key;
    th.classList.toggle('sort-asc', active && !listSort.desc);
    th.classList.toggle('sort-desc', active && listSort.desc);
    th.querySelector('.sort-arrow').textContent = active ? (listSort.desc ? '▼' : '▲') : '';
  });
}

function updateBodyLayout() {
  document.getElementById('bcBody').classList.toggle('no-filterpane', !filterPaneOpen);
  document.getElementById('filterPane').classList.toggle('hidden', !filterPaneOpen);
  document.getElementById('filterPaneBtn').setAttribute('aria-pressed', filterPaneOpen ? 'true' : 'false');
  fitItemGrid();
}

// The grid fills the rest of the window instead of stopping at a guessed height (same as Item Ledger
// Entries' fitGridToViewport); the pager sits under it.
function fitItemGrid() {
  const wrap = document.getElementById('itemGridWrap');
  if (!wrap || window.innerWidth <= 860) return;
  const pagerHeight = document.getElementById('itemPaginationBar').offsetHeight || 0;
  const available = window.innerHeight - wrap.getBoundingClientRect().top - pagerHeight - 20;
  wrap.style.maxHeight = Math.max(240, available) + 'px';
}

function wireItemSearch() {
  document.getElementById('itemSearchInput').addEventListener('input', (e) => {
    const value = e.target.value.trim();
    clearTimeout(itemSearchDebounceHandle);
    itemSearchDebounceHandle = setTimeout(() => {
      currentSearch = value;
      reloadFromFirstPage();
    }, 300);
  });

  // Dropdowns apply at once; typed filters (brand, price) wait until typing pauses.
  LIST_FILTERS.forEach((f) => {
    const el = document.getElementById(f.id);
    if (el.tagName === 'SELECT') {
      el.addEventListener('change', reloadFromFirstPage);
    } else {
      el.addEventListener('input', () => {
        clearTimeout(itemSearchDebounceHandle);
        itemSearchDebounceHandle = setTimeout(reloadFromFirstPage, 400);
      });
    }
  });

  document.getElementById('filterPaneBtn').addEventListener('click', () => {
    filterPaneOpen = !filterPaneOpen;
    updateBodyLayout();
  });
  document.getElementById('clearFiltersBtn').addEventListener('click', clearFilters);
  document.getElementById('clearFiltersLink').addEventListener('click', clearFilters);
  document.getElementById('filterChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-filter]');
    if (!btn) return;
    document.getElementById(btn.dataset.clearFilter).value = '';
    reloadFromFirstPage();
  });

  document.getElementById('itemHeaderRow').addEventListener('click', (e) => {
    if (e.target.closest('.bc-col-resizer')) return; // dragging a column edge, not sorting
    const th = e.target.closest('th.sortable');
    if (!th || !listFiltersSupported) return;
    listSort = th.dataset.sort === listSort.key
      ? { key: listSort.key, desc: !listSort.desc }
      : { key: th.dataset.sort, desc: false };
    reloadFromFirstPage();
  });

  document.getElementById('itemRefreshBtn').addEventListener('click', loadItems);
  window.addEventListener('resize', fitItemGrid);
  updateBodyLayout();
}

async function loadItemCategoryFilterOptions() {
  const { data, error } = await supabaseClient.rpc('admin_list_categories', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  if (error || !data) return;

  const select = document.getElementById('itemCategoryFilter');
  data.forEach((c) => {
    const option = document.createElement('option');
    option.value = c.code;
    option.textContent = c.description || c.code;
    select.appendChild(option);
  });
}

function populateVendorFilterOptions() {
  const select = document.getElementById('itemVendorFilter');
  vendorOptions.forEach((v) => {
    const option = document.createElement('option');
    option.value = v.code;
    option.textContent = v.name ? `${v.name} (${v.code})` : v.code;
    select.appendChild(option);
  });
}

// ---------------------------------------------------------------- row selection + list FactBox

let listStockToken = 0;

function selectItemRow(code) {
  if (!itemsByCode.has(code)) return;
  selectedItemCode = code;
  document.querySelectorAll('#itemTableBody tr.selected').forEach((tr) => tr.classList.remove('selected'));
  const row = document.querySelector(`#itemTableBody tr[data-code="${CSS.escape(code)}"]`);
  if (row) {
    row.classList.add('selected');
    row.scrollIntoView({ block: 'nearest' });
  }
  updateListActions();
  renderListFactBox();
}

function updateListActions() {
  const none = !selectedItemCode;
  document.getElementById('openItemCardBtn').disabled = none;
  document.getElementById('itemLedgerBtn').disabled = none;
}

function factRow(label, valueHtml, numeric) {
  return `<dt>${label}</dt><dd${numeric ? ' class="num"' : ''}>${valueHtml}</dd>`;
}

function renderListFactBox() {
  const detailsEl = document.getElementById('itemFactDetails');
  const pricesEl = document.getElementById('itemFactPrices');
  const stockEl = document.getElementById('itemFactStock');
  const item = itemsByCode.get(selectedItemCode);

  if (!item) {
    detailsEl.innerHTML = '<p class="bc-fact-empty">Select an item to see its details.</p>';
    pricesEl.innerHTML = '<p class="bc-fact-empty">-</p>';
    stockEl.innerHTML = '<p class="bc-fact-empty">-</p>';
    return;
  }

  const dash = '<span class="muted">-</span>';
  const variantCount = variantCountsByItemCode.get(item.code) || 0;
  // Picture: changeable right here once the portal owns products (same rule as the Item Card).
  const pictureActions = itemsPortalOwned
    ? '<div class="item-fact-pic-actions">' +
        `<button type="button" class="bc-link" data-fact-picture="change">${item.images ? 'Change picture' : 'Add picture'}</button>` +
        (item.images ? '<button type="button" class="bc-link" data-fact-picture="remove">Remove</button>' : '') +
        '<span class="item-fact-pic-msg" id="itemFactPictureMsg"></span>' +
      '</div>'
    : '';
  detailsEl.innerHTML =
    `<div class="item-fact-pic${itemsPortalOwned ? ' can-edit' : ''}" id="itemFactPic"${itemsPortalOwned ? ' title="Drop a picture here to replace it"' : ''}>` +
      (item.images ? imageHtml(item.images, '') : '<p class="bc-fact-empty">No picture</p>') +
    '</div>' +
    pictureActions +
    `<div class="item-fact-name">${escapeHtml(item.name || '')}</div>` +
    `<div class="item-fact-code">${escapeHtml(item.code || '')}${item.sku && item.sku !== item.code ? ' · SKU ' + escapeHtml(item.sku) : ''}</div>` +
    '<dl class="bc-facts">' +
      factRow('Category', item.category_code ? escapeHtml(item.category_code) : dash) +
      factRow('Brand', item.brand ? escapeHtml(item.brand) : dash) +
      factRow('Vendor', item.vendor_name ? escapeHtml(item.vendor_name) : dash) +
      factRow('Status', item.is_active === false
        ? '<span class="item-status item-status-off">Inactive</span>'
        : '<span class="item-status item-status-on">Active</span>') +
      factRow('Variants', !variantCount
        ? dash
        : canManageMoney ? `<a href="variant-setup.html?item=${encodeURIComponent(item.code)}">${variantCount}</a>` : String(variantCount)) +
    '</dl>';

  // Margin = what a sale at the selling price leaves over the unit cost (only when both are known).
  let marginHtml = dash;
  if (item.price !== null && item.price !== undefined && item.cost !== null && item.cost !== undefined && Number(item.price) > 0) {
    const margin = Number(item.price) - Number(item.cost);
    const pct = (margin / Number(item.price)) * 100;
    marginHtml = `<span class="${margin < 0 ? 'item-margin-neg' : ''}">${formatMoney(margin)} (${pct.toFixed(1)}%)</span>`;
  }
  pricesEl.innerHTML = '<dl class="bc-facts">' +
    factRow('Unit Price', moneyCell(item.price), true) +
    factRow('Wholesale', moneyCell(item.wholesale_price), true) +
    factRow('Promo Price', moneyCell(item.promo_price), true) +
    (canManageMoney
      ? factRow('Unit Cost', item.cost === null || item.cost === undefined ? '<span class="muted">Not costed</span>' : formatMoney(item.cost), true) +
        factRow('Margin', marginHtml, true)
      : '') +
    '</dl>';

  loadListFactStock(item.code);
}

// What the Item Ledger says is on hand, per location (same RPC as the Item Card's Stock by Location).
async function loadListFactStock(code) {
  const el = document.getElementById('itemFactStock');
  const token = ++listStockToken;
  el.innerHTML = '<p class="bc-fact-empty">Loading...</p>';

  const { data, error } = await supabaseClient.rpc('staff_get_item_stock_by_warehouse', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code
  });
  if (token !== listStockToken) return; // another row was selected meanwhile

  if (error) {
    el.innerHTML = `<p class="bc-fact-empty error-text">${escapeHtml(error.message)}</p>`;
    return;
  }
  const rows = data || [];
  if (rows.length === 0) {
    el.innerHTML = '<p class="bc-fact-empty">No stock on the ledger.</p>';
    return;
  }
  const total = rows.reduce((sum, w) => sum + Number(w.quantity || 0), 0);
  el.innerHTML = '<table class="bc-avail"><tbody>' +
    rows.map((w) => {
      const qty = Number(w.quantity).toLocaleString();
      if (!canManageMoney) return `<tr><td>${escapeHtml(w.warehouse_name)}</td><td>${qty}</td></tr>`; // ledger page is Super User only
      const href = `item-ledger-entries.html?search=${encodeURIComponent(code)}&warehouse=${encodeURIComponent(w.warehouse_id)}`;
      return `<tr><td>${escapeHtml(w.warehouse_name)}</td><td><a href="${href}" title="Item ledger entries for this location">${qty}</a></td></tr>`;
    }).join('') +
    `<tr class="total"><td>Total</td><td>${total.toLocaleString()}</td></tr>` +
    '</tbody></table>';
}

// Saves a new (or no) picture for an item from the list FactBox. admin_update_item takes the whole item,
// so the row's current values go along unchanged - only the picture differs.
async function saveListFactPicture(code, imageUrl) {
  const item = itemsByCode.get(code);
  if (!item) return;
  const { error } = await supabaseClient.rpc('admin_update_item', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code,
    p_name: item.name || '',
    p_description: item.description || null,
    p_brand: item.brand || null,
    p_category_code: item.category_code || '',
    p_is_active: item.is_active !== false,
    p_promo_price: item.promo_price === null || item.promo_price === undefined ? null : Number(item.promo_price),
    p_image_url: imageUrl // '' removes it
  });
  if (error) throw new Error(error.message);
  await loadItems(); // refreshes the row, the FactBox and an open card
}

async function changeListFactPicture(file) {
  const code = selectedItemCode;
  if (!code || !file) return;
  const msg = () => document.getElementById('itemFactPictureMsg');
  if (!file.type.startsWith('image/')) {
    window.alert('Pick an image file (JPG, PNG, ...).');
    return;
  }
  if (msg()) msg().textContent = 'Uploading...';
  try {
    const url = await uploadItemPicture(file);
    await saveListFactPicture(code, url);
  } catch (err) {
    if (msg()) msg().textContent = '';
    window.alert(err.message);
  }
}

function wireListFactPicture() {
  const details = document.getElementById('itemFactDetails');
  const input = document.getElementById('itemFactPictureInput');

  details.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-fact-picture]');
    if (!btn || !selectedItemCode) return;
    if (btn.dataset.factPicture === 'change') {
      input.click();
      return;
    }
    if (!window.confirm('Remove this item\'s picture?')) return;
    try {
      await saveListFactPicture(selectedItemCode, '');
    } catch (err) {
      window.alert(err.message);
    }
  });

  input.addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = ''; // allow picking the same file again
    changeListFactPicture(file);
  });

  // Drag a picture from the desktop onto the FactBox picture.
  details.addEventListener('dragover', (e) => {
    const pic = e.target.closest('#itemFactPic.can-edit');
    if (!pic) return;
    e.preventDefault();
    pic.classList.add('drop-over');
  });
  details.addEventListener('dragleave', (e) => {
    const pic = e.target.closest('#itemFactPic');
    if (pic) pic.classList.remove('drop-over');
  });
  details.addEventListener('drop', (e) => {
    const pic = e.target.closest('#itemFactPic.can-edit');
    if (!pic) return;
    e.preventDefault();
    pic.classList.remove('drop-over');
    changeListFactPicture(e.dataTransfer.files[0]);
  });
}

function wireItemList() {
  wireListFactPicture();
  const tbody = document.getElementById('itemTableBody');
  tbody.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-code]');
    if (!row) return;
    if (e.target.closest('[data-open-card]')) {
      e.preventDefault();
      selectItemRow(row.dataset.code);
      openFactbox(row.dataset.code);
      return;
    }
    if (e.target.closest('a')) return; // the "View (N)" variants link navigates normally
    selectItemRow(row.dataset.code);
  });
  tbody.addEventListener('dblclick', (e) => {
    const row = e.target.closest('tr[data-code]');
    if (row && !e.target.closest('a')) openFactbox(row.dataset.code);
  });

  document.getElementById('openItemCardBtn').addEventListener('click', () => {
    if (selectedItemCode) openFactbox(selectedItemCode);
  });
  document.getElementById('itemLedgerBtn').addEventListener('click', () => {
    if (selectedItemCode) location.href = `item-ledger-entries.html?search=${encodeURIComponent(selectedItemCode)}`;
  });

  // Up / Down move the current row, Enter opens it - only while no dialog is open and the cursor is
  // not in a field.
  document.addEventListener('keydown', (e) => {
    if (!document.getElementById('itemCardModal').classList.contains('hidden')) {
      if (e.key === 'Escape') closeFactbox();
      return;
    }
    if (!document.getElementById('newItemModal').classList.contains('hidden')) return;
    if (e.target.closest('input, select, textarea, button, a')) return;
    const codes = [...itemsByCode.keys()];
    if (codes.length === 0) return;
    const idx = codes.indexOf(selectedItemCode);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? Math.min(codes.length - 1, idx + 1) : Math.max(0, idx - 1);
      selectItemRow(codes[next]);
    } else if (e.key === 'Enter' && selectedItemCode) {
      e.preventDefault();
      openFactbox(selectedItemCode);
    }
  });
}

function imageHtml(url, thumbClass) {
  if (!url) return '';
  const safeUrl = encodeURI(url);
  return `<img src="${safeUrl}" class="${thumbClass}" alt="" loading="lazy" onerror="this.remove();" />`;
}

function renderFactboxVariants(variants) {
  const container = document.getElementById('factboxVariants');
  const count = variants ? variants.length : 0;

  // The Variants tab starts collapsed, so its count goes on the tab itself - otherwise you would
  // have to open it just to find out there are none.
  document.getElementById('itemCardVariantsSummary').textContent =
    count === 0 ? 'None' : `${count} variant${count === 1 ? '' : 's'}`;

  if (count === 0) {
    container.innerHTML = '<p class="muted">No variants for this item.</p>';
    return;
  }

  // With several variants each one carries its own price in Pancake, so each row gets its own price
  // box (admin_set_variant_price). A lone variant is priced from the item's own Price box instead -
  // two boxes for the same number would just be confusing.
  const perVariantPrices = count > 1;

  container.innerHTML = variants
    .map((v) => {
      const thumb = v.images
        ? imageHtml(v.images, 'factbox-variant-thumb')
        : '<div class="factbox-variant-thumb-placeholder"></div>';
      const priceText = v.price !== null && v.price !== undefined ? formatMoney(v.price) : '';
      const priceValue = v.price === null || v.price === undefined ? '' : Number(v.price);
      const metaText = perVariantPrices && canManageMoney
        ? (v.sku ? 'SKU ' + v.sku : '')
        : `${v.sku ? 'SKU ' + v.sku : ''}${v.sku && priceText ? ' - ' : ''}${priceText ? '₱' + priceText : ''}`;
      const priceEditor = perVariantPrices && canManageMoney
        ? `
          <div class="factbox-variant-price" data-variation-id="${escapeHtml(v.variation_id)}">
            <input type="number" class="factbox-variant-price-input" step="0.01" min="0" placeholder="Price" value="${priceValue}" aria-label="Price" />
            <button class="btn btn-secondary btn-sm factbox-variant-price-save" type="button">Save</button>
          </div>`
        : '';
      const pictureBtn = itemsPortalOwned
        ? `<button class="btn btn-secondary btn-sm factbox-variant-picture" type="button" data-variation-id="${escapeHtml(v.variation_id)}">Picture</button>`
        : '';
      return `
        <div class="factbox-variant-row">
          ${thumb}
          <div class="factbox-variant-info">
            <div class="factbox-variant-name">${v.variant_name || v.sku || v.variation_id || 'Unnamed variant'}</div>
            <div class="factbox-variant-meta">${metaText}</div>
            <div class="factbox-variant-status muted hidden"></div>
          </div>
          ${priceEditor}
          ${pictureBtn}
        </div>
      `;
    })
    .join('');
}

// Per-variant price save - admin_set_variant_price pushes to Pancake first, same contract as
// saveFactboxPrice: an error means nothing changed anywhere.
async function saveFactboxVariantPrice(box) {
  if (!openFactboxCode) return;

  const code = openFactboxCode;
  const variationId = box.dataset.variationId;
  const input = box.querySelector('.factbox-variant-price-input');
  const saveBtn = box.querySelector('.factbox-variant-price-save');
  const statusEl = box.closest('.factbox-variant-row').querySelector('.factbox-variant-status');
  statusEl.classList.add('hidden');
  statusEl.classList.remove('error-text');

  const raw = input.value.trim();
  const price = raw === '' ? null : Number(raw);
  if (price === null || !Number.isFinite(price) || price < 0) {
    window.alert('Enter a price of 0 or more.');
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { data, error } = await supabaseClient.rpc('admin_set_variant_price', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_variation_id: variationId,
    p_price: price
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save';

  if (error) {
    window.alert(error.message);
    return;
  }

  // The card may have been closed or moved to another item while the push was in flight - the
  // price is saved either way, there is just nothing left on screen to update.
  if (openFactboxCode !== code) return;

  const storedPrice = Number(data?.price);
  input.value = storedPrice;

  // Items.Price mirrors one representative variant (see supabase_item_price_pancake_push.sql) - only
  // when this was that variant did the server touch it, so only then patch the item's own display.
  if (data?.item_price_updated) {
    const item = itemsByCode.get(code);
    if (item) {
      item.price = storedPrice;
      const row = document.querySelector(`#itemTableBody tr[data-code="${code}"]`);
      if (row) row.children[5].innerHTML = formatMoney(storedPrice);
      document.getElementById('factboxPriceInput').value = storedPrice;
      renderItemCardGeneral(item);
    }
  }

  const notes = ['Saved.'];
  if (Number(data?.requested) !== storedPrice) {
    notes.push(`Saved as ${formatMoney(storedPrice)} instead of ${formatMoney(data.requested)} - prices are sent to Pancake as whole numbers.`);
  }
  if (!data?.pancake_confirmed) {
    notes.push('Pancake did not confirm the new price - check it in Pancake.');
  }
  statusEl.textContent = notes.join(' ');
  statusEl.classList.toggle('error-text', notes.length > 1);
  statusEl.classList.remove('hidden');
}

// Item Card layout state, remembered per browser the same way the Purchase Order document's is
// (js/purchaseOrders.js) - someone who works maximized should not have to click Maximize on every
// item. localStorage is wrapped because it throws outright in some privacy modes.
const ITEM_CARD_MAXIMIZED_KEY = 'item-card-maximized';

function readStoredFlag(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch (err) {
    return fallback;
  }
}

function writeStoredFlag(key, value) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch (err) {
    /* Preference simply won't persist - not worth surfacing. */
  }
}

function applyItemCardMaximized(maximized) {
  document.getElementById('itemCardModal').classList.toggle('modal-maximized', maximized);
  document.getElementById('itemCardModal').querySelector('.modal-panel')
    .classList.toggle('modal-maximized', maximized);

  const btn = document.getElementById('itemCardMaximizeBtn');
  btn.textContent = maximized ? 'Restore' : 'Maximize';
  btn.title = maximized ? 'Restore this card to a window' : 'Maximize this card to fill the window';
}

function itemCardText(value) {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}

// The read-only half of the card - everything here is Pancake's, refreshed by the background sync.
function renderItemCardGeneral(item) {
  document.getElementById('itemCardCode').textContent = itemCardText(item.code);
  document.getElementById('itemCardName').textContent = itemCardText(item.name);
  document.getElementById('itemCardDescription').textContent = itemCardText(item.description);
  document.getElementById('itemCardCategory').textContent = itemCardText(item.category_code);
  document.getElementById('itemCardBrand').textContent = itemCardText(item.brand);
  document.getElementById('itemCardSku').textContent = itemCardText(item.sku);
  document.getElementById('itemCardStock').textContent =
    item.quantity_in_stock === null || item.quantity_in_stock === undefined
      ? '-'
      : Number(item.quantity_in_stock).toLocaleString();
  document.getElementById('itemCardStatus').textContent = item.is_active === false ? 'Inactive' : 'Active';

  document.getElementById('itemCardRetailPrice').textContent = formatMoney(item.retail_price);
  document.getElementById('itemCardPromoPrice').textContent = formatMoney(item.promo_price);

  // Collapsed-tab summaries, so folding a tab away never costs you the figure you were after -
  // the same trick the Purchase Order document's General tab uses.
  document.getElementById('itemCardGeneralSummary').textContent =
    [item.category_code, item.is_active === false ? 'Inactive' : null].filter(Boolean).join(' · ');
  document.getElementById('itemCardPricesSummary').textContent = `Price ${formatMoney(item.price)}`;
  document.getElementById('itemCardCostSummary').textContent =
    [item.cost === null || item.cost === undefined ? 'Not costed' : `Cost ${formatMoney(item.cost)}`,
      item.vendor_name].filter(Boolean).join(' · ');
}

async function openFactbox(code) {
  const item = itemsByCode.get(code);
  if (!item) return;

  openFactboxCode = code;
  document.getElementById('itemCardTitle').textContent = `${item.code || ''} - ${item.name || ''}`;
  document.getElementById('itemCardModal').classList.remove('hidden');
  applyItemCardMaximized(readStoredFlag(ITEM_CARD_MAXIMIZED_KEY, false));

  renderItemCardGeneral(item);
  fillItemEditBox(item);

  const imageSection = document.getElementById('factboxImage');
  imageSection.innerHTML = item.images
    ? imageHtml(item.images, 'factbox-image-thumb')
    : '<p class="muted">No image available.</p>';

  // Vendors, units and Assemble to Order are Super User RPCs - not loaded (and their tabs are hidden)
  // for a Catalog Editor.
  if (canManageMoney) {
    document.getElementById('factboxVendorSaved').classList.add('hidden');
    populateFactboxVendorSelect(item.vendor_code);
    loadFactboxItemVendors(code);

    document.getElementById('factboxUomSaved').classList.add('hidden');
    loadFactboxItemUoms(code);
    loadFactboxBom(code);
  }
  loadItemCardStockByLocation(code);

  document.getElementById('factboxCostSaved').classList.add('hidden');
  // Blank rather than 0 when uncosted - "not costed yet" and "costs nothing" are different, and
  // only a blank makes a PO line fall back to asking (see admin_set_item_cost).
  document.getElementById('factboxCostInput').value =
    item.cost === null || item.cost === undefined ? '' : Number(item.cost);

  document.getElementById('factboxPriceSaved').classList.add('hidden');
  document.getElementById('factboxPriceWarning').classList.add('hidden');
  document.getElementById('factboxPriceInput').value =
    item.price === null || item.price === undefined ? '' : Number(item.price);
  setFactboxPriceEditable(true);

  document.getElementById('factboxWholesalePriceSaved').classList.add('hidden');
  document.getElementById('factboxWholesalePriceInput').value =
    item.wholesale_price === null || item.wholesale_price === undefined ? '' : Number(item.wholesale_price);

  document.getElementById('factboxHideFromSetSaved').classList.add('hidden');
  document.getElementById('factboxHideFromSetCheckbox').checked = Boolean(item.hide_from_set);

  const variantsSection = document.getElementById('factboxVariants');
  variantsSection.innerHTML = '<p class="muted">Loading variants...</p>';

  const { data, error } = await supabaseClient.rpc('admin_list_variants', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_search: null,
    p_main_item_code: code
  });

  // The factbox may have been closed or switched to a different item while this call was
  // in flight - only render if it's still showing the item this response is for.
  if (openFactboxCode !== code) return;

  if (error) {
    variantsSection.innerHTML = `<p class="error-text">${error.message}</p>`;
    return;
  }

  renderFactboxVariants(data);

  // Same rule admin_set_item_price enforces server-side: an item with several variants has no single
  // price to push to Pancake, so the box is locked rather than letting Save fail.
  if (data && data.length > 1) setFactboxPriceEditable(false, data.length);
}

function setFactboxPriceEditable(editable, variantCount) {
  if (!canManageMoney) {
    document.getElementById('factboxPriceInput').disabled = true;
    document.getElementById('factboxPriceHint').textContent = 'The selling price. Only a Super User can change prices.';
    return;
  }
  document.getElementById('factboxPriceInput').disabled = !editable;
  document.getElementById('factboxPriceSaveBtn').disabled = !editable;
  const priceSource = itemsPortalOwned ? 'here' : 'in Pancake';
  document.getElementById('factboxPriceHint').textContent = editable
    ? (itemsPortalOwned
      ? 'The selling price. The store POS picks it up within about 5 minutes.'
      : 'The selling price. Saving sends it to Pancake first; the POS picks it up from Pancake within about 5 minutes.')
    : `This item has ${variantCount} variants, each priced separately ${priceSource}. Shows the default variant's price - set each variant's price in the Variants tab below.`;
}

function closeFactbox() {
  openFactboxCode = null;
  document.getElementById('itemCardModal').classList.add('hidden');
}

// Export to Excel / Import from Excel - per "so in the item setup can we export to excel so I can
// add the vendor". Plain CSV, same convention as Vendor Setup's own Export/Import
// (docs/js/vendorSetup.js) - Excel opens it natively, no extra library. Import applies Vendor Code
// (admin_bulk_set_item_vendors, supabase_item_bulk_set_vendor.sql), Cost, and Wholesale Price
// (admin_bulk_set_item_costs / admin_bulk_set_item_wholesale_prices,
// supabase_item_cost_and_po_line_cost.sql / supabase_item_wholesale_price.sql) - Name/Category/
// Price are exported purely as read-only context so whoever's editing can see which item is which,
// not meant to be edited/re-imported.

function escapeCsvValue(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

// RFC4180-ish CSV parser (handles quoted fields containing commas/newlines/escaped "" quotes) -
// same parser as vendorSetup.js's, copied rather than shared since these are separate page
// bundles with no common utils module.
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // strip UTF-8 BOM if present

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field); field = '';
    } else if (char === '\r') {
      // ignore - a following \n (CRLF) closes the row on its own
    } else if (char === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }

  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

// Exports every item in the catalog, ignoring whatever search/category filter is currently on
// screen - per "can we export everything on the table", the on-screen search box was silently
// scoping the export down to a filtered subset, which read as rows going missing. Loops
// admin_list_items at a large page size until exhausted, same pattern as vendorSetup.js's export.
//
// Page size is 200, not some larger round number - admin_list_items
// (supabase_item_setup_category_filter.sql) silently clamps p_page_size to 200 server-side, and
// the loop below decides it has reached the last page by checking whether a page came back
// SHORTER than what it asked for. Asking for more than 200 meant every page came back "short"
// (200 < requested), so the loop stopped after page 1 and any items past the first 200
// (alphabetically by Name) never got exported - including, apparently, Stand/Sump. Matching the
// actual server cap here makes that comparison correct again.
async function exportItemsToExcel() {
  const btn = document.getElementById('exportItemsExcelBtn');
  const exportPageSize = 200;
  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Exporting...';

  try {
    const allRows = [];
    let page = 1;
    for (;;) {
      const { data, error } = await supabaseClient.rpc('admin_list_items', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_search: null,
        p_page: page,
        p_page_size: exportPageSize,
        p_category_code: null
      });

      if (error) {
        alert('Export failed: ' + error.message);
        return;
      }

      allRows.push(...(data || []));
      if (!data || data.length < exportPageSize) break;
      page += 1;
    }

    if (allRows.length === 0) {
      alert('No items to export.');
      return;
    }

    // Cost and Wholesale Price sit next to Vendor Code because those are the editable/re-importable
    // columns - Name/Category/Price around them are read-only context. An uncosted/unset item
    // exports as an empty cell, not 0, so a round-trip re-import doesn't turn "not set" into
    // "is zero".
    const headers = ['Item Code', 'Item Name', 'Category', 'Vendor Code', 'Vendor Name', 'Cost', 'Price', 'Wholesale Price'];
    const csvLines = [headers.map(escapeCsvValue).join(',')];
    allRows.forEach((i) => {
      csvLines.push([
        i.code, i.name, i.category_code, i.vendor_code, i.vendor_name,
        i.cost === null || i.cost === undefined ? '' : i.cost,
        i.price,
        i.wholesale_price === null || i.wholesale_price === undefined ? '' : i.wholesale_price
      ].map(escapeCsvValue).join(','));
    });

    const blob = new Blob(['﻿' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const link = document.createElement('a');
    link.href = url;
    link.download = `items-${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } finally {
    btn.disabled = false;
    btn.textContent = originalLabel;
  }
}

// Maps parsed CSV rows to admin_bulk_set_item_vendors' expected shape by header NAME
// (case-insensitive), not position - a re-ordered/trimmed-down re-import still works as long as
// "Item Code" is present. "Vendor Code" is optional per row - a blank value clears that item's tag.
function csvRowsToItemVendorObjects(rows) {
  if (rows.length === 0) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (label) => headers.indexOf(label);
  const idx = { item_code: col('item code'), vendor_code: col('vendor code') };

  if (idx.item_code === -1) {
    throw new Error('That file must have an "Item Code" column (matching Export to Excel\'s headers).');
  }

  const at = (r, i) => (i > -1 ? (r[i] || '').trim() : '');

  return rows.slice(1)
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => ({ item_code: at(r, idx.item_code), vendor_code: at(r, idx.vendor_code) }));
}

// Same header-name mapping for Cost, but with one deliberate difference from the vendor mapping
// above: this returns null when the file has NO "Cost" column at all, and the caller then skips
// the cost import entirely rather than sending blanks.
//
// That matters because a missing column and an empty cell both read as '' - so treating them the
// same (as the vendor mapping does) would mean re-importing a trimmed Item Code + Vendor Code
// sheet silently wiped the cost off every item in it. Within a file that DOES carry the column, a
// blank cell keeps its natural meaning: clear this item's cost.
function csvRowsToItemCostObjects(rows) {
  if (rows.length === 0) return null;

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const itemCodeIdx = headers.indexOf('item code');
  const costIdx = headers.indexOf('cost');

  if (itemCodeIdx === -1 || costIdx === -1) return null;

  const at = (r, i) => (i > -1 ? (r[i] || '').trim() : '');

  return rows.slice(1)
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => ({ item_code: at(r, itemCodeIdx), cost: at(r, costIdx) }));
}

// Same header-name mapping and "missing column vs blank cell" contract as the Cost mapper above,
// for Wholesale Price.
function csvRowsToItemWholesalePriceObjects(rows) {
  if (rows.length === 0) return null;

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const itemCodeIdx = headers.indexOf('item code');
  const priceIdx = headers.indexOf('wholesale price');

  if (itemCodeIdx === -1 || priceIdx === -1) return null;

  const at = (r, i) => (i > -1 ? (r[i] || '').trim() : '');

  return rows.slice(1)
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => ({ item_code: at(r, itemCodeIdx), wholesale_price: at(r, priceIdx) }));
}

async function importItemsFromExcel(file) {
  const btn = document.getElementById('importItemsExcelBtn');
  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Importing...';

  try {
    const text = await file.text();
    const rows = parseCsv(text);

    let items;
    try {
      items = csvRowsToItemVendorObjects(rows);
    } catch (err) {
      alert(err.message);
      return;
    }

    if (items.length === 0) {
      alert('No item rows found in that file.');
      return;
    }

    // Null when the file has no "Cost"/"Wholesale Price" column - that field is then left
    // completely alone.
    const costItems = csvRowsToItemCostObjects(rows);
    const wholesalePriceItems = csvRowsToItemWholesalePriceObjects(rows);

    const { data, error } = await supabaseClient.rpc('admin_bulk_set_item_vendors', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_items: items
    });

    if (error) {
      alert('Import failed: ' + error.message);
      return;
    }

    const result = Array.isArray(data) ? data[0] : data;
    const messages = [
      `Vendors - updated: ${result?.updated_count ?? 0}, skipped: ${result?.skipped_count ?? 0}`
    ];
    const skipped = [...(result?.errors || [])];

    // Vendors are already applied by this point, so a cost failure is reported alongside them
    // rather than thrown - saying nothing would leave the impression the whole import failed.
    if (costItems) {
      const { data: costData, error: costError } = await supabaseClient.rpc('admin_bulk_set_item_costs', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_items: costItems
      });

      if (costError) {
        messages.push(`Costs - FAILED: ${costError.message}`);
      } else {
        const costResult = Array.isArray(costData) ? costData[0] : costData;
        messages.push(`Costs - updated: ${costResult?.updated_count ?? 0}, skipped: ${costResult?.skipped_count ?? 0}`);
        skipped.push(...(costResult?.errors || []));
      }
    } else {
      messages.push('Costs - no "Cost" column in that file, so costs were left unchanged.');
    }

    // Same append-not-throw treatment as Costs - Vendors (and possibly Costs) are already applied
    // by this point, so a Wholesale Price failure is reported alongside them, not thrown.
    if (wholesalePriceItems) {
      const { data: wholesaleData, error: wholesaleError } = await supabaseClient.rpc('admin_bulk_set_item_wholesale_prices', {
        p_admin_username: currentSession.username,
        p_admin_password: currentSession.password,
        p_items: wholesalePriceItems
      });

      if (wholesaleError) {
        messages.push(`Wholesale Prices - FAILED: ${wholesaleError.message}`);
      } else {
        const wholesaleResult = Array.isArray(wholesaleData) ? wholesaleData[0] : wholesaleData;
        messages.push(`Wholesale Prices - updated: ${wholesaleResult?.updated_count ?? 0}, skipped: ${wholesaleResult?.skipped_count ?? 0}`);
        skipped.push(...(wholesaleResult?.errors || []));
      }
    } else {
      messages.push('Wholesale Prices - no "Wholesale Price" column in that file, so wholesale prices were left unchanged.');
    }

    const errorNote = skipped.length ? `\n\nSkipped:\n${skipped.join('\n')}` : '';
    alert(`Import complete.\n${messages.join('\n')}${errorNote}`);

    await loadItems();
  } finally {
    btn.disabled = false;
    btn.textContent = originalLabel;
  }
}

// Portal-owned products (supabase_item_master_portal_owned.sql). Until the cutover
// (supabase_item_master_cutover.sql) Pancake still syncs products every 5 minutes and the server refuses
// edits, so everything below stays hidden and the card is the read-only Pancake view it always was.
let itemsPortalOwned = false;
let itemCategories = []; // [{ code, description, code_prefix, next_code }]
let pendingItemImageUrl = null; // null = picture untouched, '' = remove, else the uploaded URL
let pendingVariantPictureId = null;

async function loadItemMasterStatus() {
  const { data, error } = await supabaseClient.rpc('admin_item_master_status', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  itemsPortalOwned = !error && Boolean(data?.portal_owned);

  document.getElementById('itemSetupIntro').textContent = !canManageMoney
    ? 'Catalog Editor: add and edit items, pictures and variants. Prices and cost are set by a Super User.'
    : itemsPortalOwned
      ? 'Products are maintained here - the store POS pulls them from the portal. Super Users and Catalog Editors.'
      : 'Read-only view of Items, kept fresh automatically by a background sync from Pancake every 5 minutes. Only visible to super users.';
  document.getElementById('newItemBtn').classList.toggle('hidden', !itemsPortalOwned);
  document.getElementById('itemCardPancakeNote').classList.toggle('hidden', itemsPortalOwned);
  document.getElementById('itemCardEditBox').classList.toggle('hidden', !itemsPortalOwned);
  document.getElementById('addVariantBox').classList.toggle('hidden', !itemsPortalOwned);
}

async function loadItemCategoriesForEditing() {
  if (!itemsPortalOwned) return;
  const { data, error } = await supabaseClient.rpc('admin_list_item_categories', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  if (error) return;
  itemCategories = data || [];

  const options = itemCategories
    .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.description)}${c.code_prefix ? ' (' + escapeHtml(c.code_prefix) + ')' : ''}</option>`)
    .join('');
  document.getElementById('newItemCategory').innerHTML = '<option value="">Pick a category...</option>' + options;
  document.getElementById('itemEditCategory').innerHTML = options;
}

// Same shrink as Defect Items (js/defectItems.js): at most 1280px on the long side, JPEG.
function compressImage(file) {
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
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not process the picture.'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
    img.src = url;
  });
}

// Returns the public URL of the uploaded picture.
async function uploadItemPicture(file) {
  const blob = await compressImage(file);
  const { data, error } = await supabaseClient.rpc('admin_create_item_image_upload', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_file_name: 'picture.jpg'
  });
  if (error || !data || !data[0]) throw new Error('Could not prepare the picture upload: ' + (error ? error.message : 'unknown error'));
  const { storage_path, upload_token, public_url } = data[0];
  const { error: uploadError } = await supabaseClient.storage.from('portal-assets').uploadToSignedUrl(storage_path, upload_token, blob);
  if (uploadError) throw new Error('Picture upload failed: ' + uploadError.message);
  return public_url;
}

function updateNewItemCodePreview() {
  const category = itemCategories.find((c) => c.code === document.getElementById('newItemCategory').value);
  const prefixRow = document.getElementById('newItemPrefixRow');
  const preview = document.getElementById('newItemCodePreview');

  if (!category) {
    prefixRow.classList.add('hidden');
    preview.textContent = '-';
    return;
  }
  prefixRow.classList.toggle('hidden', Boolean(category.code_prefix));
  if (category.next_code) {
    preview.textContent = `${category.next_code} (next free number)`;
  } else {
    const prefix = document.getElementById('newItemPrefix').value.trim().toUpperCase();
    preview.textContent = prefix ? `${prefix}-### (next free number)` : 'Enter a prefix for this category below';
  }
}

function openNewItemModal() {
  ['newItemName', 'newItemPrice', 'newItemBrand', 'newItemDescription', 'newItemPrefix', 'newItemPicture']
    .forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('newItemCategory').value = document.getElementById('itemCategoryFilter').value || '';
  document.getElementById('newItemError').classList.add('hidden');
  updateNewItemCodePreview();
  document.getElementById('newItemModal').classList.remove('hidden');
  document.getElementById('newItemName').focus();
}

async function createNewItem() {
  const errorEl = document.getElementById('newItemError');
  const btn = document.getElementById('newItemCreateBtn');
  errorEl.classList.add('hidden');

  const categoryCode = document.getElementById('newItemCategory').value;
  const name = document.getElementById('newItemName').value.trim();
  const priceRaw = document.getElementById('newItemPrice').value.trim();
  const price = priceRaw === '' ? NaN : Number(priceRaw);
  const pictureFile = document.getElementById('newItemPicture').files[0];

  const fail = (message) => { errorEl.textContent = message; errorEl.classList.remove('hidden'); };
  if (!categoryCode) return fail('Pick a category.');
  if (!name) return fail('Enter the item name.');
  if (!Number.isFinite(price) || price < 0) return fail('Enter a price of 0 or more.');

  btn.disabled = true;
  btn.textContent = 'Creating...';
  try {
    const imageUrl = pictureFile ? await uploadItemPicture(pictureFile) : null;
    const { data: code, error } = await supabaseClient.rpc('admin_create_item', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_category_code: categoryCode,
      p_name: name,
      p_description: document.getElementById('newItemDescription').value.trim() || null,
      p_brand: document.getElementById('newItemBrand').value.trim() || null,
      p_price: price,
      p_image_url: imageUrl,
      p_code_prefix: document.getElementById('newItemPrefix').value.trim() || null
    });
    if (error) throw new Error(error.message);

    document.getElementById('newItemModal').classList.add('hidden');
    await loadItemCategoriesForEditing(); // next_code moved on
    await loadVariantCounts();
    // Show just the new item and open its card (filters cleared, or they could hide it).
    LIST_FILTERS.forEach((f) => { document.getElementById(f.id).value = ''; });
    selectedItemCode = code;
    document.getElementById('itemSearchInput').value = code;
    currentSearch = code;
    currentPage = 1;
    await loadItems();
    openFactbox(code);
  } catch (err) {
    fail(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create Item';
  }
}

function fillItemEditBox(item) {
  pendingItemImageUrl = null;
  document.getElementById('itemEditSaved').classList.add('hidden');
  if (!itemsPortalOwned) return;

  document.getElementById('itemEditName').value = item.name || '';
  document.getElementById('itemEditBrand').value = item.brand || '';
  document.getElementById('itemEditDescription').value = item.description || '';
  document.getElementById('itemEditActive').checked = item.is_active !== false;
  document.getElementById('itemEditPromoPrice').value =
    item.promo_price === null || item.promo_price === undefined ? '' : Number(item.promo_price);

  // A category the list doesn't know (old Pancake spelling) is still offered, so saving keeps it.
  const select = document.getElementById('itemEditCategory');
  if (item.category_code && !itemCategories.some((c) => c.code === item.category_code)) {
    select.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(item.category_code)}">${escapeHtml(item.category_code)}</option>`);
  }
  select.value = item.category_code || '';
}

function showPendingItemPicture() {
  const imageSection = document.getElementById('factboxImage');
  imageSection.innerHTML = pendingItemImageUrl
    ? imageHtml(pendingItemImageUrl, 'factbox-image-thumb') + '<p class="muted" style="font-size:12px;">New picture - click Save item.</p>'
    : '<p class="muted">Picture will be removed - click Save item.</p>';
}

async function saveItemEdit() {
  if (!openFactboxCode) return;
  const code = openFactboxCode;
  const btn = document.getElementById('itemEditSaveBtn');
  const promoRaw = document.getElementById('itemEditPromoPrice').value.trim();
  const promo = promoRaw === '' ? null : Number(promoRaw);
  if (promo !== null && (!Number.isFinite(promo) || promo < 0)) {
    window.alert('Enter a promo price of 0 or more, or leave it blank for no promo.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Saving...';
  const { error } = await supabaseClient.rpc('admin_update_item', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code,
    p_name: document.getElementById('itemEditName').value.trim(),
    p_description: document.getElementById('itemEditDescription').value.trim() || null,
    p_brand: document.getElementById('itemEditBrand').value.trim() || null,
    p_category_code: document.getElementById('itemEditCategory').value,
    p_is_active: document.getElementById('itemEditActive').checked,
    p_promo_price: promo,
    p_image_url: pendingItemImageUrl
  });
  btn.disabled = false;
  btn.textContent = 'Save item';

  if (error) {
    window.alert(error.message);
    return;
  }
  await loadItems(); // reopens the card with the saved values
  if (openFactboxCode === code) document.getElementById('itemEditSaved').classList.remove('hidden');
}

async function addItemVariant() {
  if (!openFactboxCode) return;
  const code = openFactboxCode;
  const option = document.getElementById('addVariantOption').value.trim();
  const priceRaw = document.getElementById('addVariantPrice').value.trim();
  const price = priceRaw === '' ? null : Number(priceRaw);
  if (!option) {
    window.alert('Enter the option name, e.g. BlackSealant.');
    return;
  }
  if (price !== null && (!Number.isFinite(price) || price < 0)) {
    window.alert('Enter a price of 0 or more, or leave it blank to copy the item price.');
    return;
  }

  const btn = document.getElementById('addVariantBtn');
  btn.disabled = true;
  const { error } = await supabaseClient.rpc('admin_add_item_variant', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_item_code: code,
    p_option: option,
    p_price: price,
    p_image_url: null
  });
  btn.disabled = false;

  if (error) {
    window.alert(error.message);
    return;
  }
  document.getElementById('addVariantOption').value = '';
  document.getElementById('addVariantPrice').value = '';
  await loadVariantCounts();
  await loadItems();
}

async function onVariantPictureChosen(file) {
  const variationId = pendingVariantPictureId;
  pendingVariantPictureId = null;
  if (!file || !variationId || !openFactboxCode) return;
  try {
    const url = await uploadItemPicture(file);
    const { error } = await supabaseClient.rpc('admin_set_variant_image', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_variation_id: variationId,
      p_image_url: url
    });
    if (error) throw new Error(error.message);
    await openFactbox(openFactboxCode);
  } catch (err) {
    window.alert(err.message);
  }
}

function wireItemMaster() {
  document.getElementById('newItemBtn').addEventListener('click', openNewItemModal);
  document.getElementById('newItemCloseBtn').addEventListener('click', () => {
    document.getElementById('newItemModal').classList.add('hidden');
  });
  document.getElementById('newItemCategory').addEventListener('change', updateNewItemCodePreview);
  document.getElementById('newItemPrefix').addEventListener('input', updateNewItemCodePreview);
  document.getElementById('newItemCreateBtn').addEventListener('click', createNewItem);

  document.getElementById('itemEditSaveBtn').addEventListener('click', saveItemEdit);
  document.getElementById('itemEditPictureBtn').addEventListener('click', () => {
    document.getElementById('itemEditPictureInput').click();
  });
  document.getElementById('itemEditPictureInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const btn = document.getElementById('itemEditPictureBtn');
    btn.disabled = true;
    btn.textContent = 'Uploading...';
    try {
      pendingItemImageUrl = await uploadItemPicture(file);
      showPendingItemPicture();
    } catch (err) {
      window.alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Upload picture';
    }
  });
  document.getElementById('itemEditPictureRemoveBtn').addEventListener('click', () => {
    pendingItemImageUrl = '';
    showPendingItemPicture();
  });

  document.getElementById('addVariantBtn').addEventListener('click', addItemVariant);
  document.getElementById('variantPictureInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    onVariantPictureChosen(file);
  });
}

// Catalog Editor (not Super User): take the money and Super-User-only parts off the page. The server
// refuses them anyway (supabase_catalog_editor_role.sql); this just avoids buttons that can only fail.
function applyCatalogEditorView() {
  if (canManageMoney) return;
  const hide = (id) => document.getElementById(id).classList.add('hidden');
  ['exportItemsExcelBtn', 'importItemsExcelBtn', 'itemLedgerBtn',
    'itemCardCostTab', 'itemCardUomTab', 'itemCardBomTab', 'itemCardOrderNowTab',
    'factboxPriceSaveBtn', 'factboxWholesalePriceSaveBtn'].forEach(hide);
  // Filters that need Super User data (vendor list) or are about cost.
  ['itemVendorFilter', 'itemCostFilter'].forEach((id) => document.getElementById(id).closest('.bc-fp-field').classList.add('hidden'));
  LIST_FILTERS.splice(LIST_FILTERS.findIndex((f) => f.key === 'vendor'), 1);
  LIST_FILTERS.splice(LIST_FILTERS.findIndex((f) => f.key === 'cost'), 1);
  document.getElementById('factboxWholesalePriceInput').disabled = true;
  document.getElementById('itemEditPromoPrice').closest('.form-row').classList.add('hidden');
  document.querySelector('#itemGridWrap table').classList.add('item-hide-cost');
}

function wireFactbox() {
  document.getElementById('itemCardCloseBtn').addEventListener('click', closeFactbox);

  document.getElementById('itemCardMaximizeBtn').addEventListener('click', () => {
    const nowMaximized = !document.getElementById('itemCardModal').classList.contains('modal-maximized');
    applyItemCardMaximized(nowMaximized);
    writeStoredFlag(ITEM_CARD_MAXIMIZED_KEY, nowMaximized);
  });
  document.getElementById('factboxVendorSaveBtn').addEventListener('click', saveFactboxVendor);

  // Delegated - the vendor rows are re-rendered on every load, so per-element listeners would be
  // lost each time.
  document.getElementById('factboxItemVendors').addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.item-vendor-remove');
    if (removeBtn) {
      removeItemVendor(removeBtn.closest('.item-vendor-row').dataset.vendorCode);
      return;
    }
    const saveBtn = e.target.closest('.item-vendor-save');
    if (saveBtn) saveItemVendor(saveBtn.closest('.item-vendor-row'));
  });

  document.getElementById('factboxAddVendorBtn').addEventListener('click', addItemVendor);

  document.getElementById('factboxUomSaveBtn').addEventListener('click', saveFactboxUnitsOfMeasure);
  document.getElementById('factboxAddUomBtn').addEventListener('click', addItemUom);
  wireFactboxBom();

  // Delegated, same as the vendor rows - these are re-rendered on every load. A conversion saves
  // when you leave the box: it is a single number, and a Save button per row would crowd a panel
  // this narrow.
  const uomsEl = document.getElementById('factboxItemUoms');
  uomsEl.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.item-uom-remove');
    if (removeBtn) removeItemUom(removeBtn.closest('.item-uom-row').dataset.uomCode);
  });

  uomsEl.addEventListener('change', async (e) => {
    const input = e.target.closest('.item-uom-qty');
    if (!input) return;
    const qty = Number(input.value);
    if (!qty || qty <= 0) {
      window.alert('Qty per unit must be greater than 0.');
      await loadFactboxItemUoms(openFactboxCode);
      return;
    }
    await saveItemUom(input.closest('.item-uom-row').dataset.uomCode, qty);
  });
  document.getElementById('factboxCostSaveBtn').addEventListener('click', saveFactboxCost);
  document.getElementById('factboxPriceSaveBtn').addEventListener('click', saveFactboxPrice);
  document.getElementById('factboxVariants').addEventListener('click', (event) => {
    const saveBtn = event.target.closest('.factbox-variant-price-save');
    if (saveBtn) saveFactboxVariantPrice(saveBtn.closest('.factbox-variant-price'));
    const pictureBtn = event.target.closest('.factbox-variant-picture');
    if (pictureBtn) {
      pendingVariantPictureId = pictureBtn.dataset.variationId;
      document.getElementById('variantPictureInput').click();
    }
  });
  document.getElementById('factboxWholesalePriceSaveBtn').addEventListener('click', saveFactboxWholesalePrice);
  document.getElementById('factboxHideFromSetCheckbox').addEventListener('change', saveFactboxHideFromSet);
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Item Setup');

  if (!session.isSuperUser && !session.isCatalogEditor) {
    document.getElementById('notAuthorizedBox').classList.remove('hidden');
    return;
  }
  canManageMoney = !!session.isSuperUser;

  if (!session.password) {
    // Session was created before login started capturing the password (edge case for
    // anyone already logged in before this update) - a fresh login resolves it.
    document.getElementById('unlockBox').classList.remove('hidden');
    document.getElementById('unlockError').textContent = 'Please log out and log back in to view Item Setup.';
    document.getElementById('unlockBtn').addEventListener('click', logout);
    return;
  }

  document.getElementById('setupContent').classList.remove('hidden');
  wireItemSearch();
  wireItemList();
  wireFactbox();
  wireItemMaster();

  document.getElementById('exportItemsExcelBtn').addEventListener('click', exportItemsToExcel);
  document.getElementById('importItemsExcelBtn').addEventListener('click', () => {
    document.getElementById('importItemsExcelFileInput').click();
  });
  document.getElementById('importItemsExcelFileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = ''; // allow re-selecting the same file next time
    if (file) await importItemsFromExcel(file);
  });

  applyCatalogEditorView();
  await loadItemMasterStatus();
  await Promise.all([
    loadVariantCounts(),
    canManageMoney ? loadVendorOptionsOnce() : null,
    canManageMoney ? loadUnitOfMeasureOptions() : null,
    loadItemCategoryFilterOptions(),
    loadItemCategoriesForEditing()
  ]);
  populateVendorFilterOptions();

  // ?search=CODE (e.g. the link Alice sends after creating an item in Portal Chat) opens that item.
  const linkedSearch = (new URLSearchParams(window.location.search).get('search') || '').trim();
  if (linkedSearch) {
    document.getElementById('itemSearchInput').value = linkedSearch;
    currentSearch = linkedSearch;
    selectedItemCode = linkedSearch;
  }
  await loadItems();
  if (linkedSearch) openFactbox(linkedSearch);
})();
