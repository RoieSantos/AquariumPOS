// Bills & Dues page (super users only) - the business's recurring must-pay bills (rent, utilities,
// BIR, SSS/PhilHealth/Pag-IBIG, permits...), per "create me a new feature showing all the business
// mandatory bills to pay". See sql/supabase_business_bills.sql. Three views on one page: the bill
// list (each with its next unpaid due date + status), a month-by-month schedule, and payment
// history. Paying can also log an Expense Journal entry (EXP- receipt) in the same RPC call.
let currentSession = null;
let currentBills = [];
let scheduleMonth = null;      // 'YYYY-MM'
let paymentFilterBillId = null;
let editingBillId = null;
let payingBill = null;
// Pay via Xendit (sql/supabase_business_bill_xendit_payments.sql, Edge Function xendit-bill-payout)
let billPayouts = [];               // recent Xendit bill payouts
let inflightPeriods = new Map();    // 'billId|dueDate' -> payout still going (Creating / ACCEPTED / REQUESTED)
let payAccount = null;              // the paying bill's payout account
let payRequestId = null;            // Idempotency-key of the payment being sent from the Pay dialog
let payBalance = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function formatMoney(value) {
  if (value === null || value === undefined || value === '') return '-';
  const amount = Number(value) || 0;
  return '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value + 'T00:00:00');
  return isNaN(d.getTime()) ? value : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Manila "today" as YYYY-MM-DD, same store-timezone boundary the RPCs use.
function todayManila() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function daysBetween(fromIso, toIso) {
  return Math.round((new Date(toIso + 'T00:00:00') - new Date(fromIso + 'T00:00:00')) / 86400000);
}

function statusBadge(bill) {
  if (!bill.is_active) return '<span class="badge badge-neutral">Inactive</span>';
  switch (bill.status) {
    case 'Overdue': {
      const extra = bill.overdue_count > 1 ? ` (${bill.overdue_count} periods)` : '';
      return `<span class="badge badge-danger">Overdue${extra}</span>`;
    }
    case 'Due Soon': return '<span class="badge badge-warning">Due Soon</span>';
    case 'Paid': return '<span class="badge badge-success">Paid</span>';
    default: return '<span class="badge badge-primary">Upcoming</span>';
  }
}

function dueHint(dueIso) {
  if (!dueIso) return '';
  const diff = daysBetween(todayManila(), dueIso);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff > 0) return `in ${diff} days`;
  return `${-diff} day${diff === -1 ? '' : 's'} late`;
}

async function rpc(name, params) {
  return supabaseClient.rpc(name, {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    ...params
  });
}

// ---------------------------------------------------------------------------
// Xendit helpers

async function callEdge(fn, payload) {
  try {
    const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`, 'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY },
      body: JSON.stringify({ username: currentSession.username, password: currentSession.password, ...payload })
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, data: data || { error: `No answer (${response.status}).` } };
  } catch (err) {
    return { status: 0, data: { error: 'Network error - check your connection and press Refresh Status.' } };
  }
}

function billPayout(action, extra) {
  return callEdge('xendit-bill-payout', { action, ...extra });
}

function newRequestId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Xendit's payout pricing (support reply, Nov 2026 - same as Withdraw to Owner): 1% of the amount (min ₱15) + ₱11,
// + 12% VAT on both. It comes out of the Xendit balance on top of the amount.
function xenditPayoutFee(value) {
  if (!(value > 0)) return 0;
  return Math.round((Math.max(value * 0.01, 15) + 11) * 1.12 * 100) / 100;
}

const PAYOUT_WALLETS = ['PH_GCASH', 'PH_PAYMAYA', 'PH_GRABPAY', 'PH_SHOPEEPAY'];
const FALLBACK_CHANNELS = [
  { code: 'PH_GCASH', name: 'GCash', category: 'EWALLET' },
  { code: 'PH_PAYMAYA', name: 'Maya (PayMaya Wallet)', category: 'EWALLET' },
  { code: 'PH_BDO', name: 'BDO Unibank', category: 'BANK' },
  { code: 'PH_BPI', name: 'BPI', category: 'BANK' }
];
let payoutChannels = null;

// Same channel list Payroll Setup / Vendors use (xendit-payroll-payout 'channels'); the built-in list if it fails.
async function loadPayoutChannels() {
  if (payoutChannels) return;
  payoutChannels = FALLBACK_CHANNELS;
  const { status, data } = await callEdge('xendit-payroll-payout', { action: 'channels' });
  if (status === 200 && Array.isArray(data?.channels) && data.channels.length) payoutChannels = data.channels;
}

function payoutStateBadge(p) {
  const test = p.is_test ? ' <span class="badge badge-neutral">TEST</span>' : '';
  switch (p.status) {
    case 'SUCCEEDED': return `<span class="badge badge-success">Paid${p.paid_at ? ' ' + new Date(p.paid_at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : ''}</span>${test}`;
    case 'Creating': return `<span class="badge badge-warning" title="Xendit hasn't confirmed it yet">Creating</span>${test}`;
    case 'ACCEPTED':
    case 'REQUESTED': return `<span class="badge badge-primary">Sending</span>${test}`;
    case 'CANCELLED': return `<span class="badge badge-neutral">Stopped</span>${test}`;
    default: return `<span class="badge badge-danger">${escapeHtml(p.status === 'Error' ? 'Not sent' : p.status)}</span>${test}`
      + (p.failure ? `<div class="muted" style="font-size:12px;">${escapeHtml(p.failure)}</div>` : '');
  }
}

async function loadXenditPayouts() {
  const tbody = document.getElementById('xenditPayoutTableBody');
  const { data, error } = await rpc('admin_list_business_bill_xendit_payouts', { p_bill_id: null, p_limit: 50 });
  if (error) {
    billPayouts = [];
    inflightPeriods = new Map();
    tbody.innerHTML = `<tr><td colspan="8" class="error-text">${escapeHtml(error.message.includes('admin_list_business_bill_xendit_payouts')
      ? 'Run sql/supabase_business_bill_xendit_payments.sql first.' : error.message)}</td></tr>`;
    return;
  }
  billPayouts = data || [];
  inflightPeriods = new Map(billPayouts
    .filter((p) => !p.is_test && ['Creating', 'ACCEPTED', 'REQUESTED'].includes(p.status))
    .map((p) => [`${p.bill_id}|${p.due_date}`, p]));

  if (billPayouts.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">No Xendit payments yet.</td></tr>';
    return;
  }
  tbody.innerHTML = billPayouts.map((p) => `
    <tr>
      <td>${new Date(p.created_at).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
      <td>${escapeHtml(p.bill_name)}${p.note ? `<div class="muted" style="font-size:12px;">${escapeHtml(p.note)}</div>` : ''}</td>
      <td>${formatDate(p.due_date)}</td>
      <td style="text-align:right;">${formatMoney(p.amount)}</td>
      <td style="font-size:12.5px;">${escapeHtml(p.paid_to || '')}</td>
      <td>${payoutStateBadge(p)}</td>
      <td>${escapeHtml(p.sent_by || '')}</td>
      <td style="white-space:nowrap;">
        ${p.status === 'Creating' ? `<button class="btn btn-primary btn-sm" data-resend-payout="${p.payout_id}" type="button" title="Re-sends with the same key - can't pay twice">Send again</button>` : ''}
        ${['ACCEPTED', 'REQUESTED'].includes(p.status) ? `<button class="btn btn-danger btn-sm" data-stop-payout="${p.payout_id}" type="button">Stop</button>` : ''}
      </td>
    </tr>
  `).join('');
}

function setXenditMsg(text, isError) {
  const el = document.getElementById('xenditPayoutsMsg');
  el.textContent = text || '';
  el.classList.toggle('error-text', !!isError);
}

async function refreshXenditStatus() {
  const btn = document.getElementById('refreshXenditBtn');
  btn.disabled = true;
  setXenditMsg('Checking with Xendit...');
  const { data } = await billPayout('refresh', {});
  btn.disabled = false;
  if (data.error) setXenditMsg(data.error, true);
  else setXenditMsg(data.note || (data.checked ? `Checked ${data.checked}, ${data.updated} updated.` : 'Nothing waiting on Xendit.'));
  await refreshAll();
}

async function resendPayout(payoutId) {
  const p = billPayouts.find((x) => x.payout_id === payoutId);
  if (!p) return;
  if (!window.confirm(`Send ${p.bill_name} (${formatMoney(p.amount)}) to Xendit again?\n\nIt uses the same key as the first try, so Xendit won't pay it twice.`)) return;
  setXenditMsg('Sending...');
  const { data } = await billPayout('send', { requestId: p.payout_id, billId: p.bill_id, dueDate: p.due_date, amount: p.amount });
  if (data.error) setXenditMsg(data.error, true);
  else setXenditMsg(data.note || `Sent - Xendit says ${data.status}.`);
  await refreshAll();
}

async function stopPayout(payoutId) {
  const p = billPayouts.find((x) => x.payout_id === payoutId);
  if (!p) return;
  if (!window.confirm(`Stop the Xendit payment of ${p.bill_name} (${formatMoney(p.amount)})?\n\nXendit can only stop it before it reaches the bank. If it stops, the money goes back to the Xendit balance and the bill stays unpaid.`)) return;
  setXenditMsg('Asking Xendit to stop it...');
  const { data } = await billPayout('cancel', { payoutId });
  if (data.error) setXenditMsg(data.error, true);
  else setXenditMsg(data.message || 'Stopped.');
  await refreshAll();
}

// ---------------------------------------------------------------------------
// Bill list + stat cards

async function loadBills() {
  const tbody = document.getElementById('billTableBody');
  tbody.innerHTML = '<tr><td colspan="9" class="muted">Loading...</td></tr>';

  const { data, error } = await rpc('admin_list_business_bills', {
    p_include_inactive: document.getElementById('showInactiveInput').checked
  });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="9" class="error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  // Nearest due on top (overdue = oldest date, so it naturally leads); bills with nothing left to
  // pay next, then inactive bills, go last.
  currentBills = (data || []).slice().sort((a, b) =>
    (a.is_active === b.is_active ? 0 : a.is_active ? -1 : 1) ||
    (!a.next_due_date - !b.next_due_date) ||
    String(a.next_due_date || '').localeCompare(String(b.next_due_date || '')) ||
    String(a.name || '').localeCompare(String(b.name || '')));
  renderStatsFromBills();

  if (currentBills.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="muted">No bills yet - click "+ New Bill" to add rent, utilities, taxes, etc.</td></tr>';
    return;
  }

  tbody.innerHTML = currentBills.map((b) => `
    <tr>
      <td>${statusBadge(b)}</td>
      <td>
        <strong>${escapeHtml(b.name)}</strong>
        ${b.payee || b.account_no ? `<div class="muted" style="font-size:12px;">${escapeHtml([b.payee, b.account_no].filter(Boolean).join(' · '))}</div>` : ''}
      </td>
      <td>${escapeHtml(b.category || '')}</td>
      <td>${escapeHtml(b.warehouse || 'Company-wide')}</td>
      <td>${escapeHtml(b.frequency)}</td>
      <td>${b.next_due_date ? `${formatDate(b.next_due_date)}<div class="muted" style="font-size:12px;">${dueHint(b.next_due_date)}</div>` : '-'}</td>
      <td style="text-align:right;">${formatMoney(b.expected_amount)}</td>
      <td>${b.last_paid_date ? `${formatDate(b.last_paid_date)}<div class="muted" style="font-size:12px;">${formatMoney(b.last_paid_amount)}</div>` : '<span class="muted">Never</span>'}</td>
      <td style="white-space:nowrap;">
        ${b.next_due_date && b.is_active
          ? (inflightPeriods.has(`${b.bill_id}|${b.next_due_date}`)
            ? '<span class="badge badge-primary" title="See Xendit Payments below">Xendit sending</span>'
            : `<button class="btn btn-success btn-sm" data-pay-bill="${b.bill_id}" type="button">Pay</button>`)
          : ''}
        <button class="btn btn-secondary btn-sm" data-edit-bill="${b.bill_id}" type="button">Edit</button>
        <button class="btn btn-secondary btn-sm" data-history-bill="${b.bill_id}" type="button">History</button>
      </td>
    </tr>
  `).join('');
}

function renderStatsFromBills() {
  const active = currentBills.filter((b) => b.is_active);
  const overdue = active.filter((b) => b.status === 'Overdue');
  const dueSoon = active.filter((b) => b.status === 'Due Soon');
  // Overdue amount counts every missed period, not just the oldest one.
  const overdueAmt = overdue.reduce((sum, b) => sum + (Number(b.expected_amount) || 0) * Math.max(b.overdue_count, 1), 0);
  const dueSoonAmt = dueSoon.reduce((sum, b) => sum + (Number(b.expected_amount) || 0), 0);

  document.getElementById('statOverdue').textContent = overdue.length;
  document.getElementById('statOverdueAmt').textContent = overdue.length ? `≈ ${formatMoney(overdueAmt)}` : 'All caught up';
  document.getElementById('statDueSoon').textContent = dueSoon.length;
  document.getElementById('statDueSoonAmt').textContent = dueSoon.length ? `≈ ${formatMoney(dueSoonAmt)}` : 'Nothing due soon';
}

// "Still to pay / paid this month" always reflect the CURRENT month, whatever month the schedule shows.
async function loadMonthStats() {
  const { from, to } = monthRange(todayManila().slice(0, 7));
  const { data, error } = await rpc('admin_list_business_bill_schedule', { p_from: from, p_to: to });
  if (error) return;

  const rows = data || [];
  const unpaid = rows.filter((r) => !r.is_paid);
  const paid = rows.filter((r) => r.is_paid);
  document.getElementById('statMonthLeft').textContent = formatMoney(unpaid.reduce((s, r) => s + (Number(r.expected_amount) || 0), 0));
  document.getElementById('statMonthLeftCount').textContent = `${unpaid.length} bill${unpaid.length === 1 ? '' : 's'} left`;
  document.getElementById('statMonthPaid').textContent = formatMoney(paid.reduce((s, r) => s + (Number(r.paid_amount) || 0), 0));
  document.getElementById('statMonthPaidCount').textContent = `${paid.length} of ${rows.length} paid`;
}

// ---------------------------------------------------------------------------
// Monthly schedule

async function loadSchedule() {
  const tbody = document.getElementById('scheduleTableBody');
  const tfoot = document.getElementById('scheduleTableFoot');
  tbody.innerHTML = '<tr><td colspan="8" class="muted">Loading...</td></tr>';
  tfoot.innerHTML = '';

  const { from, to } = monthRange(scheduleMonth);
  const { data, error } = await rpc('admin_list_business_bill_schedule', { p_from: from, p_to: to });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="8" class="error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  const rows = data || [];
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Nothing due this month.</td></tr>';
    return;
  }

  const today = todayManila();
  tbody.innerHTML = rows.map((r) => {
    const sending = !r.is_paid && inflightPeriods.has(`${r.bill_id}|${r.due_date}`);
    let badge;
    if (r.is_paid) badge = `<span class="badge badge-success">Paid ${formatDate(r.paid_date)}</span>`;
    else if (sending) badge = '<span class="badge badge-primary" title="See Xendit Payments below">Xendit sending</span>';
    else if (r.due_date < today) badge = '<span class="badge badge-danger">Overdue</span>';
    else badge = '<span class="badge badge-neutral">Unpaid</span>';

    return `
      <tr>
        <td>${formatDate(r.due_date)}</td>
        <td>${escapeHtml(r.name)}</td>
        <td>${escapeHtml(r.category || '')}</td>
        <td>${escapeHtml(r.warehouse || 'Company-wide')}</td>
        <td style="text-align:right;">${formatMoney(r.expected_amount)}</td>
        <td style="text-align:right;">${r.is_paid ? formatMoney(r.paid_amount) : '-'}</td>
        <td>${badge}</td>
        <td>${r.is_paid || sending ? '' : `<button class="btn btn-success btn-sm" data-pay-bill="${r.bill_id}" data-pay-due="${r.due_date}" type="button">Pay</button>`}</td>
      </tr>
    `;
  }).join('');

  const totalExpected = rows.reduce((s, r) => s + (Number(r.expected_amount) || 0), 0);
  const totalPaid = rows.reduce((s, r) => s + (Number(r.paid_amount) || 0), 0);
  tfoot.innerHTML = `
    <tr>
      <td colspan="4" style="text-align:right;"><strong>Total</strong></td>
      <td style="text-align:right;"><strong>${formatMoney(totalExpected)}</strong></td>
      <td style="text-align:right;"><strong>${formatMoney(totalPaid)}</strong></td>
      <td colspan="2"></td>
    </tr>
  `;
}

// ---------------------------------------------------------------------------
// Payment history

async function loadPayments() {
  const tbody = document.getElementById('paymentTableBody');
  tbody.innerHTML = '<tr><td colspan="9" class="muted">Loading...</td></tr>';

  const bill = paymentFilterBillId ? currentBills.find((b) => b.bill_id === paymentFilterBillId) : null;
  document.getElementById('paymentsTitle').textContent = bill ? `Payments - ${bill.name}` : 'Recent Payments';
  document.getElementById('clearPaymentFilterBtn').classList.toggle('hidden', !paymentFilterBillId);

  const { data, error } = await rpc('admin_list_business_bill_payments', {
    p_bill_id: paymentFilterBillId,
    p_limit: 200
  });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="9" class="error-text">${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  const rows = data || [];
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="muted">No payments recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((p) => `
    <tr${p.is_void ? ' style="opacity:0.55;"' : ''}>
      <td>${formatDate(p.paid_date)}</td>
      <td>${escapeHtml(p.bill_name)}</td>
      <td>${formatDate(p.due_date)}</td>
      <td style="text-align:right;">${p.is_void ? `<s>${formatMoney(p.amount)}</s>` : formatMoney(p.amount)}</td>
      <td>${escapeHtml(p.method || '')}${p.paid_by && p.paid_by !== 'Business'
        ? `<div><span class="badge badge-warning" title="${escapeHtml(p.owner_entry_no || '')}">${p.paid_by === 'Owner Loan' ? 'Owner loan' : 'Owner capital'}</span></div>` : ''}</td>
      <td>${escapeHtml(p.reference_no || '')}${p.notes ? `<div class="muted" style="font-size:12px;">${escapeHtml(p.notes)}</div>` : ''}</td>
      <td>${p.expense_receipt_no ? escapeHtml(p.expense_receipt_no) : '<span class="muted">-</span>'}</td>
      <td>${escapeHtml(p.created_by || '')}</td>
      <td>${p.is_void ? '<span class="badge badge-neutral">Void</span>' : `<button class="btn btn-danger btn-sm" data-void-payment="${p.payment_id}" type="button">Void</button>`}</td>
    </tr>
  `).join('');
}

async function voidPayment(paymentId) {
  if (!window.confirm('Void this payment? The due date goes back to unpaid, its Expense Journal entry (if any) is deleted, and an Owner Funds entry (if the owner paid it) is voided.')) return;
  const { error } = await rpc('admin_void_business_bill_payment', { p_payment_id: paymentId });
  if (error) {
    window.alert(error.message);
    return;
  }
  await refreshAll();
}

// ---------------------------------------------------------------------------
// Bill modal

function openBillModal(bill) {
  editingBillId = bill ? bill.bill_id : null;
  document.getElementById('billModalTitle').textContent = bill ? `Edit - ${bill.name}` : 'New Bill';
  document.getElementById('billName').value = bill?.name || '';
  document.getElementById('billCategory').value = bill?.category || '';
  document.getElementById('billPayee').value = bill?.payee || '';
  document.getElementById('billAccountNo').value = bill?.account_no || '';
  document.getElementById('billWarehouse').value = bill?.warehouse || '';
  document.getElementById('billFrequency').value = bill?.frequency || 'Monthly';
  document.getElementById('billFirstDueDate').value = bill?.first_due_date || '';
  document.getElementById('billExpectedAmount').value = bill?.expected_amount ?? '';
  document.getElementById('billRemindDays').value = bill?.remind_days_before ?? 7;
  document.getElementById('billExpenseCategory').value = bill?.expense_category || '';
  document.getElementById('billNotes').value = bill?.notes || '';
  document.getElementById('billActive').checked = bill ? !!bill.is_active : true;
  document.getElementById('billError').classList.add('hidden');
  document.getElementById('billPayoutNewNote').classList.toggle('hidden', !!bill);
  document.getElementById('billPayoutBox').classList.toggle('hidden', !bill);
  document.getElementById('billPayoutStatus').textContent = '';
  if (bill) loadBillPayoutAccount(bill.bill_id);
  document.getElementById('billModal').classList.remove('hidden');
  document.getElementById('billName').focus();
}

// ---------------------------------------------------------------------------
// Xendit Payout Account (Edit Bill)

function renderPayoutChannelOptions(keepValue, keepName) {
  const sel = document.getElementById('billPayoutChannel');
  const group = (cat, label) => {
    const list = payoutChannels.filter((c) => c.category === cat);
    return list.length
      ? `<optgroup label="${label}">${list.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.name || c.code)}</option>`).join('')}</optgroup>`
      : '';
  };
  sel.innerHTML = '<option value="">(none)</option>' + group('EWALLET', 'E-wallets') + group('BANK', 'Banks');
  if (keepValue && ![...sel.options].some((o) => o.value === keepValue)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(keepValue)}">${escapeHtml(keepName || keepValue)}</option>`);
  }
  sel.value = keepValue || '';
  updatePayoutHints();
}

function updatePayoutHints() {
  const wallet = PAYOUT_WALLETS.includes(document.getElementById('billPayoutChannel').value);
  document.getElementById('billPayoutNumberLabel').textContent = wallet ? 'Mobile Number' : 'Account Number';
  document.getElementById('billPayoutNumber').placeholder = wallet ? '09171234567' : 'Bank account number';
}

async function loadBillPayoutAccount(billId) {
  const statusEl = document.getElementById('billPayoutStatus');
  const errorEl = document.getElementById('billPayoutError');
  errorEl.classList.add('hidden');
  statusEl.textContent = 'Loading...';
  ['billPayoutNumber', 'billPayoutName', 'billPayoutEmail', 'billPayoutEmailCc'].forEach((id) => { document.getElementById(id).value = ''; });

  const [, { data, error }] = await Promise.all([
    loadPayoutChannels(),
    rpc('admin_get_business_bill_payout_account', { p_bill_id: billId })
  ]);
  if (editingBillId !== billId) return; // another bill was opened meanwhile

  if (error) {
    renderPayoutChannelOptions('');
    statusEl.textContent = '';
    errorEl.textContent = error.message.includes('admin_get_business_bill_payout_account')
      ? 'Run sql/supabase_business_bill_xendit_payments.sql first.' : error.message;
    errorEl.classList.remove('hidden');
    return;
  }

  const account = (data || [])[0] || {};
  renderPayoutChannelOptions(account.channel_code || '', account.channel_name);
  document.getElementById('billPayoutNumber').value = account.account_number || '';
  document.getElementById('billPayoutName').value = account.account_name || '';
  document.getElementById('billPayoutEmail').value = account.email || '';
  document.getElementById('billPayoutEmailCc').value = account.email_cc || '';
  statusEl.textContent = account.channel_code
    ? `Set${account.updated_by ? ` by ${account.updated_by}` : ''}${account.updated_at ? ` · ${new Date(account.updated_at).toLocaleDateString()}` : ''}`
    : 'Not set - can\'t be paid through Xendit yet';
}

async function saveBillPayoutAccount() {
  const errorEl = document.getElementById('billPayoutError');
  errorEl.classList.add('hidden');
  const sel = document.getElementById('billPayoutChannel');
  const code = sel.value;
  const number = document.getElementById('billPayoutNumber').value.trim();
  const name = document.getElementById('billPayoutName').value.trim();
  const email = document.getElementById('billPayoutEmail').value.trim();
  const emailCc = document.getElementById('billPayoutEmailCc').value.trim();

  if (code && (!number || !name)) {
    errorEl.textContent = 'Enter the account number and the account name.';
    errorEl.classList.remove('hidden');
    return;
  }
  const confirmText = code
    ? `Xendit payments of this bill will go to ${sel.selectedOptions[0]?.textContent || code} ••${number.replace(/\s|-/g, '').slice(-4)} (${name}).\n\nDouble-check the number - Xendit sends to exactly this account. Save?`
    : 'Remove this bill\'s Xendit payout account?';
  if (!window.confirm(confirmText)) return;

  const btn = document.getElementById('saveBillPayoutBtn');
  btn.disabled = true;
  const { data, error } = await rpc('admin_set_business_bill_payout_account', {
    p_bill_id: editingBillId,
    p_channel_code: code || null,
    p_channel_name: code ? (sel.selectedOptions[0]?.textContent || code) : null,
    p_account_number: code ? number : null,
    p_account_name: code ? name : null,
    p_email: code ? (email || null) : null,
    p_email_cc: code ? (emailCc || null) : null
  });
  btn.disabled = false;

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    errorEl.textContent = error?.message || result?.message || 'Failed to save the payout account.';
    errorEl.classList.remove('hidden');
    return;
  }
  await loadBillPayoutAccount(editingBillId);
}

async function saveBill() {
  const errorEl = document.getElementById('billError');
  errorEl.classList.add('hidden');

  const name = document.getElementById('billName').value.trim();
  const firstDue = document.getElementById('billFirstDueDate').value;
  const amountRaw = document.getElementById('billExpectedAmount').value;
  if (!name || !firstDue) {
    errorEl.textContent = 'Bill Name and First Due Date are required.';
    errorEl.classList.remove('hidden');
    return;
  }

  const btn = document.getElementById('saveBillBtn');
  btn.disabled = true;
  const { error } = await rpc('admin_save_business_bill', {
    p_bill_id: editingBillId,
    p_name: name,
    p_category: document.getElementById('billCategory').value.trim() || null,
    p_payee: document.getElementById('billPayee').value.trim() || null,
    p_account_no: document.getElementById('billAccountNo').value.trim() || null,
    p_warehouse: document.getElementById('billWarehouse').value || null,
    p_frequency: document.getElementById('billFrequency').value,
    p_first_due_date: firstDue,
    p_expected_amount: amountRaw === '' ? null : Number(amountRaw),
    p_remind_days_before: Number(document.getElementById('billRemindDays').value) || 0,
    p_expense_category: document.getElementById('billExpenseCategory').value.trim() || null,
    p_notes: document.getElementById('billNotes').value.trim() || null,
    p_is_active: document.getElementById('billActive').checked
  });
  btn.disabled = false;

  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    return;
  }

  document.getElementById('billModal').classList.add('hidden');
  await refreshAll();
}

// ---------------------------------------------------------------------------
// Pay modal

function openPayModal(billId, dueDate) {
  const bill = currentBills.find((b) => b.bill_id === billId);
  if (!bill) return;
  payingBill = bill;

  document.getElementById('payModalTitle').textContent = `Pay - ${bill.name}`;
  document.getElementById('payDueDate').value = dueDate || bill.next_due_date || todayManila();
  document.getElementById('payPaidDate').value = todayManila();
  document.getElementById('payAmount').value = bill.expected_amount ?? '';
  document.getElementById('payMethod').value = '';
  document.getElementById('payReference').value = '';
  document.getElementById('payNotes').value = '';
  document.getElementById('payLogExpense').checked = !!bill.expense_category;
  document.getElementById('payExpenseCategory').value = bill.expense_category || '';
  document.getElementById('payPaidBy').value = 'Business';
  document.getElementById('payHowRecord').checked = true;
  payAccount = null;
  payBalance = null;
  payRequestId = newRequestId();
  syncPayHow();
  document.getElementById('payError').classList.add('hidden');
  document.getElementById('payModal').classList.remove('hidden');
  document.getElementById('payAmount').focus();
  loadPayAccount(bill.bill_id);
}

// ---------------------------------------------------------------------------
// Pay via Xendit

async function loadPayAccount(billId) {
  const radio = document.getElementById('payHowXendit');
  const { data, error } = await rpc('admin_get_business_bill_payout_account', { p_bill_id: billId });
  if (payingBill?.bill_id !== billId) return;
  const account = !error && (data || [])[0];
  payAccount = account && account.channel_code ? account : null;
  radio.disabled = !payAccount;
  radio.parentElement.title = payAccount ? '' : 'Add a Xendit Payout Account on Edit Bill first';
  radio.parentElement.style.opacity = payAccount ? '' : '0.55';
  syncPayHow();
}

function isPayViaXendit() {
  return document.getElementById('payHowXendit').checked && !!payAccount;
}

function syncPayHow() {
  const xendit = isPayViaXendit();
  document.querySelectorAll('#payModal .pay-record-only').forEach((el) => el.classList.toggle('hidden', xendit));
  document.getElementById('payXenditBox').classList.toggle('hidden', !xendit);
  document.getElementById('savePayBtn').textContent = xendit ? 'Send via Xendit' : 'Record Payment';
  if (xendit) {
    document.getElementById('payPaidBy').value = 'Business';
    document.getElementById('payXenditAccount').innerHTML = `Sends to <strong>${escapeHtml(payAccount.channel_name || payAccount.channel_code)} ••${escapeHtml(String(payAccount.account_number).slice(-4))}</strong> (${escapeHtml(payAccount.account_name)})`
      + (payAccount.email || payAccount.email_cc
        ? `<div class="muted" style="font-size:12.5px;">Proof of payment emailed to ${escapeHtml([payAccount.email, payAccount.email_cc && `CC ${payAccount.email_cc}`].filter(Boolean).join(', '))}</div>`
        : '');
    if (payBalance === null) loadPayBalance();
  }
  syncPaidBy();
  renderPayFee();
}

async function loadPayBalance() {
  payBalance = undefined; // loading
  const { data } = await billPayout('balance', {});
  payBalance = typeof data?.balance === 'number' ? data.balance : null;
  window.__billXenditTest = !!data?.isTest;
  renderPayFee();
}

function renderPayFee() {
  const el = document.getElementById('payXenditFee');
  if (!isPayViaXendit()) return;
  const value = Math.round(Number(document.getElementById('payAmount').value) * 100) / 100;
  const fee = xenditPayoutFee(value);
  const parts = [];
  if (value > 0) parts.push(`Xendit fee about ${formatMoney(fee)}, total out of the Xendit balance ${formatMoney(value + fee)}.`);
  if (payBalance === undefined) parts.push('Checking the balance...');
  else if (typeof payBalance === 'number') parts.push(`Xendit balance: ${formatMoney(payBalance)}.`);
  if (window.__billXenditTest) parts.push('TEST MODE - no real money is sent and the bill isn\'t marked paid.');
  el.textContent = parts.join(' ');
}

async function sendViaXendit() {
  const errorEl = document.getElementById('payError');
  const amount = Math.round(Number(document.getElementById('payAmount').value) * 100) / 100;
  const dueDate = document.getElementById('payDueDate').value;
  const logExpense = document.getElementById('payLogExpense').checked;
  const expenseCategory = document.getElementById('payExpenseCategory').value.trim();
  const note = document.getElementById('payNotes').value.trim();
  const fee = xenditPayoutFee(amount);

  if (typeof payBalance === 'number' && amount + fee > payBalance) {
    errorEl.textContent = `Amount + Xendit fee (${formatMoney(amount + fee)}) is more than the Xendit balance (${formatMoney(payBalance)}).`;
    errorEl.classList.remove('hidden');
    return;
  }
  const to = `${payAccount.channel_name || payAccount.channel_code} ••${String(payAccount.account_number).slice(-4)} (${payAccount.account_name})`;
  if (!window.confirm(`Send ${formatMoney(amount)} to ${to} now?\n\n${payingBill.name} - due ${formatDate(dueDate)}\nXendit fee: about ${formatMoney(fee)} (1%, min ₱15, + ₱11, + VAT).\n\nThe bill is marked paid when Xendit confirms the money arrived.`)) return;

  const btn = document.getElementById('savePayBtn');
  btn.disabled = true;
  btn.textContent = 'Sending...';
  const { status, data } = await billPayout('send', {
    requestId: payRequestId,
    billId: payingBill.bill_id,
    dueDate,
    amount,
    expenseCategory: logExpense ? expenseCategory : null,
    note: note || null
  });
  btn.disabled = false;
  btn.textContent = 'Send via Xendit';

  if (data.error) {
    // No answer / busy (502 or network): keep the same request id, so trying again can't pay twice.
    // Refused or blocked: nothing went out - the next try is a new payment.
    if (status !== 502 && status !== 0) payRequestId = newRequestId();
    errorEl.textContent = data.error;
    errorEl.classList.remove('hidden');
    await loadXenditPayouts();
    return;
  }

  document.getElementById('payModal').classList.add('hidden');
  setXenditMsg(data.note || (data.status === 'SUCCEEDED'
    ? `${payingBill.name}: paid via Xendit.`
    : `${payingBill.name}: sent - Xendit says ${data.status}. It's marked paid when the money arrives (press Refresh Status).`));
  await refreshAll();
}

function syncExpenseCategoryRow() {
  document.getElementById('payExpenseCategoryRow').classList.toggle('hidden', !document.getElementById('payLogExpense').checked);
}

// Owner-paid bills must be logged as an expense (the Owner Funds entry posts that expense to the
// G/L against Owner's Equity / Due to Owner), so the checkbox is forced on.
function syncPaidBy() {
  const byOwner = document.getElementById('payPaidBy').value !== 'Business';
  const logBox = document.getElementById('payLogExpense');
  if (byOwner) logBox.checked = true;
  logBox.disabled = byOwner;
  document.getElementById('payOwnerNote').classList.toggle('hidden', !byOwner);
  syncExpenseCategoryRow();
}

async function savePayment() {
  const errorEl = document.getElementById('payError');
  errorEl.classList.add('hidden');

  const amount = Number(document.getElementById('payAmount').value);
  const dueDate = document.getElementById('payDueDate').value;
  const logExpense = document.getElementById('payLogExpense').checked;
  const expenseCategory = document.getElementById('payExpenseCategory').value.trim();

  if (!dueDate || !(amount > 0)) {
    errorEl.textContent = 'Due Date and an Amount greater than zero are required.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (logExpense && !expenseCategory) {
    errorEl.textContent = 'Pick an Expense Category, or untick "Also log to Expense Journal".';
    errorEl.classList.remove('hidden');
    return;
  }
  if (isPayViaXendit()) return sendViaXendit();

  const btn = document.getElementById('savePayBtn');
  btn.disabled = true;
  const { error } = await rpc('admin_pay_business_bill', {
    p_bill_id: payingBill.bill_id,
    p_due_date: dueDate,
    p_paid_date: document.getElementById('payPaidDate').value || null,
    p_amount: amount,
    p_method: document.getElementById('payMethod').value.trim() || null,
    p_reference_no: document.getElementById('payReference').value.trim() || null,
    p_notes: document.getElementById('payNotes').value.trim() || null,
    p_expense_category: logExpense ? expenseCategory : null,
    p_paid_by: document.getElementById('payPaidBy').value
  });
  btn.disabled = false;

  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    return;
  }

  document.getElementById('payModal').classList.add('hidden');
  await refreshAll();
}

// ---------------------------------------------------------------------------
// Lookups (branches, expense categories, payment methods)

function renderExpenseCategoryOptions(rows) {
  document.getElementById('expenseCategoryOptions').innerHTML = (rows || [])
    .map((c) => `<option value="${escapeHtml(c.category)}"></option>`).join('');
}

// "+ New" next to either Expense Category field: adds to the Expense Journal's managed category
// list (same as Expense Journal > Categories) and fills the field it was opened from.
let newCatTargetId = null;

function openNewCategoryModal(targetId) {
  newCatTargetId = targetId;
  document.getElementById('newCatCode').value = '';
  document.getElementById('newCatDescription').value = '';
  document.getElementById('newCatError').classList.add('hidden');
  document.getElementById('newCatModal').classList.remove('hidden');
  document.getElementById('newCatCode').focus();
}

async function saveNewCategory() {
  const errorEl = document.getElementById('newCatError');
  errorEl.classList.add('hidden');
  const code = document.getElementById('newCatCode').value.trim();
  const description = document.getElementById('newCatDescription').value.trim();
  if (!code || !description) {
    errorEl.textContent = 'Code and Description are required.';
    errorEl.classList.remove('hidden');
    return;
  }

  const btn = document.getElementById('saveNewCatBtn');
  btn.disabled = true;
  const { data, error } = await rpc('admin_add_expense_journal_category', { p_code: code, p_description: description });
  btn.disabled = false;

  if (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove('hidden');
    return;
  }

  const added = Array.isArray(data) ? data[0] : data;
  const cats = await rpc('admin_list_expense_journal_categories', {});
  if (!cats.error) renderExpenseCategoryOptions(cats.data);
  if (added && newCatTargetId) {
    document.getElementById(newCatTargetId).value = `${added.code} - ${added.description}`;
  }
  document.getElementById('newCatModal').classList.add('hidden');
}

async function loadLookups() {
  const [wh, cats, methods] = await Promise.all([
    rpc('admin_list_warehouses', { p_page: 1, p_page_size: 200 }),
    rpc('admin_list_expense_journal_categories', {}),
    rpc('admin_list_payment_methods', {})
  ]);

  const names = (wh.data || []).filter((w) => w.is_active !== false).map((w) => w.name).filter(Boolean);
  document.getElementById('billWarehouse').innerHTML = '<option value="">Company-wide</option>' +
    names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');

  renderExpenseCategoryOptions(cats.data);

  const methodNames = (methods.data || [])
    .filter((m) => m.is_active !== false)
    .map((m) => m.name || m.pancake_name)
    .filter(Boolean);
  document.getElementById('payMethodOptions').innerHTML = [...new Set(['Cash', 'Bank Transfer', 'GCash', 'Check', ...methodNames])]
    .map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
}

async function refreshAll() {
  await loadXenditPayouts(); // first: the bill list and schedule hide Pay for periods Xendit is still sending
  await loadBills();
  await Promise.all([loadMonthStats(), loadSchedule(), loadPayments()]);
}

// ---------------------------------------------------------------------------

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Bills & Dues');

  if (!session.isSuperUser) {
    document.getElementById('notAuthorizedBox').classList.remove('hidden');
    return;
  }

  if (!session.password) {
    document.getElementById('unlockBox').classList.remove('hidden');
    document.getElementById('unlockError').textContent = 'Please log out and log back in to view Bills & Dues.';
    document.getElementById('unlockBtn').addEventListener('click', logout);
    return;
  }

  document.getElementById('billsContent').classList.remove('hidden');

  scheduleMonth = todayManila().slice(0, 7);
  const monthInput = document.getElementById('scheduleMonthInput');
  monthInput.value = scheduleMonth;
  monthInput.addEventListener('change', () => {
    if (!monthInput.value) return;
    scheduleMonth = monthInput.value;
    loadSchedule();
  });
  document.getElementById('prevMonthBtn').addEventListener('click', () => {
    scheduleMonth = shiftMonth(scheduleMonth, -1);
    monthInput.value = scheduleMonth;
    loadSchedule();
  });
  document.getElementById('nextMonthBtn').addEventListener('click', () => {
    scheduleMonth = shiftMonth(scheduleMonth, 1);
    monthInput.value = scheduleMonth;
    loadSchedule();
  });

  document.getElementById('showInactiveInput').addEventListener('change', loadBills);
  document.getElementById('newBillBtn').addEventListener('click', () => openBillModal(null));
  document.getElementById('closeBillModalBtn').addEventListener('click', () =>
    document.getElementById('billModal').classList.add('hidden'));
  document.getElementById('saveBillBtn').addEventListener('click', saveBill);

  document.getElementById('closePayModalBtn').addEventListener('click', () =>
    document.getElementById('payModal').classList.add('hidden'));
  document.getElementById('savePayBtn').addEventListener('click', savePayment);
  document.getElementById('payLogExpense').addEventListener('change', syncExpenseCategoryRow);
  document.getElementById('payPaidBy').addEventListener('change', syncPaidBy);
  document.getElementById('payHowRecord').addEventListener('change', syncPayHow);
  document.getElementById('payHowXendit').addEventListener('change', syncPayHow);
  document.getElementById('payAmount').addEventListener('input', renderPayFee);
  document.getElementById('billPayoutChannel').addEventListener('change', updatePayoutHints);
  document.getElementById('saveBillPayoutBtn').addEventListener('click', saveBillPayoutAccount);
  document.getElementById('refreshXenditBtn').addEventListener('click', refreshXenditStatus);

  document.querySelectorAll('.new-expense-cat-link').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    openNewCategoryModal(a.dataset.target);
  }));
  document.getElementById('closeNewCatModalBtn').addEventListener('click', () =>
    document.getElementById('newCatModal').classList.add('hidden'));
  document.getElementById('saveNewCatBtn').addEventListener('click', saveNewCategory);
  document.getElementById('newCatDescription').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveNewCategory();
  });

  document.getElementById('clearPaymentFilterBtn').addEventListener('click', () => {
    paymentFilterBillId = null;
    loadPayments();
  });

  // Pay buttons live in both the bill list and the schedule; one delegated handler for the page.
  document.getElementById('billsContent').addEventListener('click', (e) => {
    const payBtn = e.target.closest('[data-pay-bill]');
    if (payBtn) return openPayModal(payBtn.dataset.payBill, payBtn.dataset.payDue || null);

    const editBtn = e.target.closest('[data-edit-bill]');
    if (editBtn) return openBillModal(currentBills.find((b) => b.bill_id === editBtn.dataset.editBill));

    const historyBtn = e.target.closest('[data-history-bill]');
    if (historyBtn) {
      paymentFilterBillId = historyBtn.dataset.historyBill;
      loadPayments().then(() =>
        document.getElementById('paymentsTitle').scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return;
    }

    const voidBtn = e.target.closest('[data-void-payment]');
    if (voidBtn) return voidPayment(voidBtn.dataset.voidPayment);

    const resendBtn = e.target.closest('[data-resend-payout]');
    if (resendBtn) return resendPayout(resendBtn.dataset.resendPayout);

    const stopBtn = e.target.closest('[data-stop-payout]');
    if (stopBtn) stopPayout(stopBtn.dataset.stopPayout);
  });

  await loadLookups();
  await refreshAll();
})();
