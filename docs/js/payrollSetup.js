// Payroll Setup page logic (super users only). Assigns each StaffUsers row a PayCycle +
// MonthlySalary via admin_update_payroll_profile - these two columns live on StaffUsers itself
// ("Employees are the one on the usersetup") but are only ever written from here, never from
// User Setup's own edit modal.
let currentSession = null;
let allEmployees = [];
let currentEmployees = [];
let currentFundingPage = 1;
let currentFundingPageSize = 50;
let currentFundingMethodFilter = '';
// Per "let the user sort this list manual applied for all fields shown (employee setup" - click
// any Employees table header to sort by it, click again to flip direction. No default sort (the
// RPC's own DisplayName/Username order) until a header is actually clicked, same "manual" pattern
// as Stock On Hand's sortable columns (docs/js/stockOnHand.js).
let sortColumn = null;
let sortDirection = 'asc';

function formatCycle(cycle) {
  if (cycle === 'SemiMonthly') return 'Semi-Monthly';
  if (cycle === 'Weekly') return 'Weekly';
  return '<span class="muted">Not enrolled</span>';
}

function formatCurrency(amount) {
  const value = Number(amount) || 0;
  return '₱' + value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPaymentMethod(method) {
  if (method === 'Cash') return 'Cash';
  if (method === 'Digital') return 'Digital (GCash)';
  if (method === 'Xendit') return 'Xendit';
  return '<span class="muted">Not set (Cash)</span>';
}

function formatPayType(payType) {
  return payType === 'Hourly' ? 'Hourly' : 'Salary';
}

// A day's worth of salary is added to each payrun when true (supabase_payroll_paid_rest_day_boolean.sql).
function formatPaidRestDay(hasPaidRestDay) {
  return hasPaidRestDay
    ? 'Yes'
    : '<span class="muted">No</span>';
}

// Salary shows Monthly Salary; Hourly shows Base Pay is computed from Timesheets (Daily Rate / 8 x
// hours worked) instead - the "Rate" column reflects whichever actually applies to that employee.
function formatRate(e) {
  return e.pay_type === 'Hourly'
    ? formatCurrency(e.daily_rate) + '<span class="muted">/day</span>'
    : formatCurrency(e.monthly_salary) + '<span class="muted">/mo</span>';
}

function renderEmployeeRows(employees) {
  currentEmployees = employees || [];
  const tbody = document.getElementById('employeeTableBody');

  if (!employees || employees.length === 0) {
    const message = allEmployees.length === 0
      ? 'No staff logins found.'
      : 'No employees match the current filters.';
    tbody.innerHTML = `<tr><td colspan="10" class="cell-msg">${message}</td></tr>`;
    updateEmployeeActionState();
    return;
  }

  tbody.innerHTML = employees
    .map((e) => `
      <tr data-username="${e.username}" class="${e.username === selectedEmployeeUsername ? 'selected' : ''}">
        <td><a href="#" class="bc-link" data-edit-username="${e.username}" title="Edit payroll profile">${e.username || ''}</a></td>
        <td>${e.employee_no || ''}</td>
        <td>${e.display_name || ''}</td>
        <td>${e.is_active ? 'Active' : '<span class="neg">Inactive</span>'}</td>
        <td>${formatCycle(e.pay_cycle)}</td>
        <td>${formatPayType(e.pay_type)}</td>
        <td class="num">${formatRate(e)}</td>
        <td>${formatPaymentMethod(e.payment_method)}</td>
        <td>${formatPaidRestDay(e.has_paid_rest_day)}</td>
        <td class="num">${Number(e.outstanding_cash_advance) > 0 ? formatCurrency(e.outstanding_cash_advance) : '<span class="muted">-</span>'}</td>
      </tr>
    `)
    .join('');
  updateEmployeeActionState();
}

// BC list: "Edit Payroll Profile" on the Employees action bar acts on the selected row (the user
// name link and a double-click open it too).
let selectedEmployeeUsername = null;

function updateEmployeeActionState() {
  const exists = currentEmployees.some((e) => e.username === selectedEmployeeUsername);
  if (!exists) selectedEmployeeUsername = null;
  document.getElementById('editEmployeeBtn').disabled = !selectedEmployeeUsername;
}

async function loadEmployees() {
  const tbody = document.getElementById('employeeTableBody');
  tbody.innerHTML = '<tr><td colspan="10" class="cell-msg">Loading...</td></tr>';

  const { data, error } = await supabaseClient.rpc('admin_list_payroll_employees', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="10" class="cell-msg error-text">${error.message}</td></tr>`;
    return;
  }

  allEmployees = data || [];
  applyFilters();
}

// Business Central-style per-field filters. Text columns use a "contains" match, or a "*"
// wildcard for an exact/anchored pattern; prefix with "<>" to exclude a match. Monthly Salary
// accepts BC's numeric filter syntax: a bare number for exact match, ">"/">="/"<"/"<="/"<>"
// prefixes, or "min..max" ranges (either side may be left blank, e.g. "5000..").
function textMatches(fieldValue, filterText) {
  const value = (fieldValue || '').toString().toLowerCase();
  let filter = (filterText || '').trim();
  if (!filter) return true;

  let negate = false;
  if (filter.startsWith('<>')) {
    negate = true;
    filter = filter.slice(2).trim();
  }

  const isWildcard = filter.includes('*');
  let matched;
  if (isWildcard) {
    const pattern = filter
      .toLowerCase()
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    matched = new RegExp('^' + pattern + '$').test(value);
  } else {
    matched = value.includes(filter.toLowerCase());
  }
  return negate ? !matched : matched;
}

function numericMatches(fieldValue, filterText) {
  const value = Number(fieldValue) || 0;
  const filter = (filterText || '').trim();
  if (!filter) return true;

  if (filter.includes('..')) {
    const [rawMin, rawMax] = filter.split('..');
    const min = rawMin.trim() === '' ? -Infinity : Number(rawMin);
    const max = rawMax.trim() === '' ? Infinity : Number(rawMax);
    if (Number.isNaN(min) || Number.isNaN(max)) return true;
    return value >= min && value <= max;
  }

  const match = filter.match(/^(<>|>=|<=|>|<|=)?\s*(-?\d+(\.\d+)?)$/);
  if (!match) return true;
  const [, op, numStr] = match;
  const num = Number(numStr);
  switch (op) {
    case '>': return value > num;
    case '>=': return value >= num;
    case '<': return value < num;
    case '<=': return value <= num;
    case '<>': return value !== num;
    default: return value === num;
  }
}

function applyFilters() {
  const usernameFilter = document.getElementById('filterUsername').value;
  const employeeNoFilter = document.getElementById('filterEmployeeNo').value;
  const displayNameFilter = document.getElementById('filterDisplayName').value;
  const activeFilter = document.getElementById('filterActive').value;
  const payCycleFilter = document.getElementById('filterPayCycle').value;
  const salaryFilter = document.getElementById('filterMonthlySalary').value;
  const paymentMethodFilter = document.getElementById('filterPaymentMethod').value;
  const payTypeFilter = document.getElementById('filterPayType').value;
  const paidRestDayFilter = document.getElementById('filterPaidRestDay').value;

  const filtered = allEmployees.filter((e) => {
    if (!textMatches(e.username, usernameFilter)) return false;
    if (!textMatches(e.employee_no, employeeNoFilter)) return false;
    if (!textMatches(e.display_name, displayNameFilter)) return false;
    if (activeFilter === 'active' && !e.is_active) return false;
    if (activeFilter === 'inactive' && e.is_active) return false;
    if (payCycleFilter === 'none' && e.pay_cycle) return false;
    if (payCycleFilter && payCycleFilter !== 'none' && e.pay_cycle !== payCycleFilter) return false;
    if (payTypeFilter && (e.pay_type || 'Salary') !== payTypeFilter) return false;
    if (!numericMatches(e.pay_type === 'Hourly' ? e.daily_rate : e.monthly_salary, salaryFilter)) return false;
    if (paymentMethodFilter === 'none' && e.payment_method) return false;
    if (paymentMethodFilter && paymentMethodFilter !== 'none' && e.payment_method !== paymentMethodFilter) return false;
    if (paidRestDayFilter === 'yes' && !e.has_paid_rest_day) return false;
    if (paidRestDayFilter === 'no' && e.has_paid_rest_day) return false;
    return true;
  });

  renderEmployeeRows(sortEmployees(filtered));
  updateSortIndicators();
}

// "rate" isn't a real field on the row - it's whichever of daily_rate/monthly_salary the Rate
// column actually displays (see formatRate), so sorting by it needs the same pay_type branch.
const NUMERIC_SORT_COLUMNS = new Set(['outstanding_cash_advance']);
const BOOLEAN_SORT_COLUMNS = new Set(['is_active', 'has_paid_rest_day']);

function sortEmployees(employees) {
  if (!sortColumn) return employees;
  const factor = sortDirection === 'asc' ? 1 : -1;

  return [...employees].sort((a, b) => {
    if (sortColumn === 'rate') {
      const av = a.pay_type === 'Hourly' ? Number(a.daily_rate) || 0 : Number(a.monthly_salary) || 0;
      const bv = b.pay_type === 'Hourly' ? Number(b.daily_rate) || 0 : Number(b.monthly_salary) || 0;
      return (av - bv) * factor;
    }
    if (NUMERIC_SORT_COLUMNS.has(sortColumn)) {
      return ((Number(a[sortColumn]) || 0) - (Number(b[sortColumn]) || 0)) * factor;
    }
    if (BOOLEAN_SORT_COLUMNS.has(sortColumn)) {
      return ((a[sortColumn] ? 1 : 0) - (b[sortColumn] ? 1 : 0)) * factor;
    }
    const av = (a[sortColumn] || '').toString().toLowerCase();
    const bv = (b[sortColumn] || '').toString().toLowerCase();
    return av.localeCompare(bv) * factor;
  });
}

function updateSortIndicators() {
  document.querySelectorAll('#employeeTable .sortable-th').forEach((th) => {
    const indicator = th.querySelector('.sort-indicator');
    indicator.textContent = th.dataset.sort === sortColumn ? (sortDirection === 'asc' ? ' ▲' : ' ▼') : '';
  });
}

// Salary shows Monthly Salary; Hourly shows Daily Rate instead - only one is ever relevant.
function togglePayTypeRows(prefix) {
  const isHourly = document.getElementById(`${prefix}PayType`).value === 'Hourly';
  document.getElementById(`${prefix}MonthlySalaryRow`).classList.toggle('hidden', isHourly);
  document.getElementById(`${prefix}DailyRateRow`).classList.toggle('hidden', !isHourly);
}

function openEditProfileModal(username) {
  const employee = currentEmployees.find((e) => e.username === username);
  if (!employee) return;

  document.getElementById('editProfileUsername').value = employee.username || '';
  document.getElementById('editProfileEmployeeNo').value = employee.employee_no || '';
  document.getElementById('editProfilePayCycle').value = employee.pay_cycle || '';
  document.getElementById('editProfileMonthlySalary').value = Number(employee.monthly_salary) || 0;
  document.getElementById('editProfilePayType').value = employee.pay_type || 'Salary';
  document.getElementById('editProfileDailyRate').value = Number(employee.daily_rate) || 0;
  document.getElementById('editProfilePaidRestDay').checked = !!employee.has_paid_rest_day;
  togglePayTypeRows('editProfile');
  document.getElementById('editProfilePaymentMethod').value = employee.payment_method || '';
  document.getElementById('editProfileActive').checked = employee.is_active !== false;
  document.getElementById('editProfileError').classList.add('hidden');
  document.getElementById('editProfileModal').classList.remove('hidden');
  loadPayoutAccount(employee.username);
}

async function saveProfile() {
  const errorEl = document.getElementById('editProfileError');
  errorEl.classList.add('hidden');

  const username = document.getElementById('editProfileUsername').value.trim();
  const employeeNo = document.getElementById('editProfileEmployeeNo').value.trim();
  const payCycle = document.getElementById('editProfilePayCycle').value || null;
  const monthlySalary = Number(document.getElementById('editProfileMonthlySalary').value) || 0;
  const isActive = document.getElementById('editProfileActive').checked;
  const paymentMethod = document.getElementById('editProfilePaymentMethod').value || null;
  const payType = document.getElementById('editProfilePayType').value || 'Salary';
  const dailyRate = Number(document.getElementById('editProfileDailyRate').value) || 0;
  const hasPaidRestDay = document.getElementById('editProfilePaidRestDay').checked;

  const saveBtn = document.getElementById('saveProfileBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { data, error } = await supabaseClient.rpc('admin_update_payroll_profile', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_pay_cycle: payCycle,
    p_monthly_salary: monthlySalary,
    p_is_active: isActive,
    p_payment_method: paymentMethod,
    p_pay_type: payType,
    p_daily_rate: dailyRate,
    p_has_paid_rest_day: hasPaidRestDay,
    p_employee_no: employeeNo || null
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save Changes';

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    errorEl.textContent = error?.message || result?.message || 'Failed to update payroll profile.';
    errorEl.classList.remove('hidden');
    return;
  }

  // Profile saved; the Xendit payout account (super users) saves separately - keep the dialog open if it fails.
  const payoutError = await savePayoutAccountIfChanged(username);
  if (payoutError) {
    errorEl.textContent = 'Profile saved. ' + payoutError;
    errorEl.classList.remove('hidden');
    await loadEmployees();
    return;
  }

  document.getElementById('editProfileModal').classList.add('hidden');
  await loadEmployees();
}

function openNewEmployeeModal() {
  document.getElementById('newEmployeeUsername').value = '';
  document.getElementById('newEmployeeEmployeeNo').value = '';
  document.getElementById('newEmployeePassword').value = '123456';
  document.getElementById('newEmployeeDisplayName').value = '';
  document.getElementById('newEmployeePosition').value = '';
  document.getElementById('newEmployeeHireDate').value = '';
  document.getElementById('newEmployeeBirthdate').value = '';
  document.getElementById('newEmployeePhoneNumber').value = '';
  document.getElementById('newEmployeeHomeAddress').value = '';
  document.getElementById('newEmployeePaymentMethod').value = '';
  document.getElementById('newEmployeePayCycle').value = '';
  document.getElementById('newEmployeeMonthlySalary').value = 0;
  document.getElementById('newEmployeePayType').value = 'Salary';
  document.getElementById('newEmployeeDailyRate').value = 0;
  document.getElementById('newEmployeePaidRestDay').checked = false;
  togglePayTypeRows('newEmployee');
  document.getElementById('newEmployeeError').classList.add('hidden');
  document.getElementById('newEmployeeModal').classList.remove('hidden');
}

async function saveNewEmployee() {
  const errorEl = document.getElementById('newEmployeeError');
  errorEl.classList.add('hidden');

  const username = document.getElementById('newEmployeeUsername').value.trim();
  const employeeNo = document.getElementById('newEmployeeEmployeeNo').value.trim();
  const password = document.getElementById('newEmployeePassword').value;
  const displayName = document.getElementById('newEmployeeDisplayName').value.trim();
  const position = document.getElementById('newEmployeePosition').value.trim();
  const hireDate = document.getElementById('newEmployeeHireDate').value || null;
  const birthdate = document.getElementById('newEmployeeBirthdate').value || null;
  const phoneNumber = document.getElementById('newEmployeePhoneNumber').value.trim();
  const homeAddress = document.getElementById('newEmployeeHomeAddress').value.trim();
  const paymentMethod = document.getElementById('newEmployeePaymentMethod').value || null;
  const payCycle = document.getElementById('newEmployeePayCycle').value || null;
  const monthlySalary = Number(document.getElementById('newEmployeeMonthlySalary').value) || 0;
  const payType = document.getElementById('newEmployeePayType').value || 'Salary';
  const dailyRate = Number(document.getElementById('newEmployeeDailyRate').value) || 0;
  const hasPaidRestDay = document.getElementById('newEmployeePaidRestDay').checked;

  if (!username) {
    errorEl.textContent = 'Username is required.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (!password || password.length < 6) {
    errorEl.textContent = 'Password must be at least 6 characters.';
    errorEl.classList.remove('hidden');
    return;
  }

  const saveBtn = document.getElementById('saveNewEmployeeBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Creating...';

  const { data, error } = await supabaseClient.rpc('admin_create_payroll_employee', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_new_username: username,
    p_new_password: password,
    p_display_name: displayName || null,
    p_position: position || null,
    p_home_address: homeAddress || null,
    p_birthdate: birthdate,
    p_phone_number: phoneNumber || null,
    p_payment_method: paymentMethod,
    p_hire_date: hireDate,
    p_pay_cycle: payCycle,
    p_monthly_salary: monthlySalary,
    p_pay_type: payType,
    p_daily_rate: dailyRate,
    p_has_paid_rest_day: hasPaidRestDay,
    p_employee_no: employeeNo || null
  });

  saveBtn.disabled = false;
  saveBtn.textContent = 'Create Employee';

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    errorEl.textContent = error?.message || result?.message || 'Failed to create employee.';
    errorEl.classList.remove('hidden');
    return;
  }

  document.getElementById('newEmployeeModal').classList.add('hidden');
  await loadEmployees();
}

async function loadFundBalances() {
  const { data, error } = await supabaseClient.rpc('admin_get_payroll_fund_balances', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });

  const balances = Array.isArray(data) ? data[0] : data;
  if (error || !balances) return;

  document.getElementById('cashOnHandDisplay').textContent = formatCurrency(balances.cash_balance);
  document.getElementById('digitalOnHandDisplay').textContent = formatCurrency(balances.digital_balance);
}

function renderFundingRows(entries) {
  const tbody = document.getElementById('fundingTableBody');

  if (!entries || entries.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="cell-msg">No funding entries yet.</td></tr>';
    return;
  }

  const entryTypeLabel = { CashAdvance: 'Cash Advance', NetPay: 'Net Pay', BasePay: 'Base Pay' };

  tbody.innerHTML = entries
    .map((f) => `
      <tr>
        <td>${f.posted_at_utc ? new Date(f.posted_at_utc).toLocaleString() : ''}</td>
        <td>${entryTypeLabel[f.entry_type] || f.entry_type}</td>
        <td>${f.display_name || f.username || '<span class="muted">-</span>'}</td>
        <td>${f.method === 'Digital' ? 'Digital (GCash)' : f.method || ''}</td>
        <td class="num ${f.entry_type === 'Funding' ? '' : 'neg'}">${f.entry_type === 'Funding' ? '' : '-'}${formatCurrency(f.amount)}</td>
        <td>${f.label || ''}${f.notes ? ` <span class="muted">(${f.notes})</span>` : ''}</td>
        <td>${f.posted_by || ''}</td>
      </tr>
    `)
    .join('');
}

async function loadFundingJournal() {
  const tbody = document.getElementById('fundingTableBody');
  tbody.innerHTML = '<tr><td colspan="7" class="cell-msg">Loading...</td></tr>';

  // p_funding_only:true restricts this to the three EntryTypes that carry a Method (Funding,
  // Payroll, CashAdvance) - i.e. everything that makes up Cash on Hand/Digital on Hand - rather
  // than every ledger row (which would also pull in each employee's per-run BasePay/Addition/
  // Deduction/NetPay breakdown, out of place here).
  const { data, error } = await supabaseClient.rpc('admin_list_payroll_ledger_entries', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_page: currentFundingPage,
    p_page_size: currentFundingPageSize,
    p_method: currentFundingMethodFilter || null,
    p_funding_only: true
  });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="7" class="cell-msg error-text">${error.message}</td></tr>`;
    return;
  }

  renderFundingRows(data);

  renderPaginationBar(
    document.getElementById('fundingPaginationBar'),
    { page: currentFundingPage, pageSize: currentFundingPageSize, totalCount: data?.[0]?.total_count || 0 },
    {
      onPageChange: (newPage) => { currentFundingPage = newPage; loadFundingJournal(); },
      onPageSizeChange: (newSize) => { currentFundingPageSize = newSize; currentFundingPage = 1; loadFundingJournal(); }
    }
  );
}

async function logFunding() {
  const errorEl = document.getElementById('fundingError');
  errorEl.classList.add('hidden');

  const method = document.getElementById('fundingMethod').value;
  const amount = Number(document.getElementById('fundingAmount').value) || 0;
  const notes = document.getElementById('fundingNotes').value.trim();
  const fundedBy = document.getElementById('fundingFundedBy').value || 'Business';

  if (amount <= 0) {
    errorEl.textContent = 'Amount must be greater than zero.';
    errorEl.classList.remove('hidden');
    return;
  }

  const logBtn = document.getElementById('logFundingBtn');
  logBtn.disabled = true;
  logBtn.textContent = 'Logging...';

  const { data, error } = await supabaseClient.rpc('admin_add_payroll_funding_entry', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_method: method,
    p_amount: amount,
    p_notes: notes || null,
    p_funded_by: fundedBy
  });

  logBtn.disabled = false;
  logBtn.textContent = 'Log Funding Entry';

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    errorEl.textContent = error?.message || result?.message || 'Failed to log funding entry.';
    errorEl.classList.remove('hidden');
    return;
  }

  document.getElementById('fundingAmount').value = '';
  document.getElementById('fundingNotes').value = '';
  document.getElementById('fundingFundedBy').value = 'Business';
  await loadFundBalances();
  await loadFundingJournal();
}

function togglePayDayInput(payDayInputId, lastDayCheckboxId) {
  const checkbox = document.getElementById(lastDayCheckboxId);
  const input = document.getElementById(payDayInputId);
  input.disabled = checkbox.checked;
}

async function loadCutoffSettings() {
  const { data, error } = await supabaseClient.rpc('admin_get_payroll_cutoff_settings', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });

  const settings = Array.isArray(data) ? data[0] : data;
  if (error || !settings) return;

  document.getElementById('cutoffAStartDay').value = settings.cutoff_a_start_day;
  document.getElementById('cutoffAEndDay').value = settings.cutoff_a_end_day;
  document.getElementById('cutoffAPayDay').value = settings.cutoff_a_pay_day || '';
  document.getElementById('cutoffAPayLastDay').checked = !!settings.cutoff_a_pay_day_is_last_day_of_month;
  document.getElementById('cutoffBStartDay').value = settings.cutoff_b_start_day;
  document.getElementById('cutoffBEndDay').value = settings.cutoff_b_end_day;
  document.getElementById('cutoffBPayDay').value = settings.cutoff_b_pay_day || '';
  document.getElementById('cutoffBPayLastDay').checked = !!settings.cutoff_b_pay_day_is_last_day_of_month;
  document.getElementById('standardHoursPerDay').value = settings.standard_hours_per_day || 8;
  document.getElementById('standardWorkDaysPerMonth').value = settings.standard_work_days_per_month || 26;
  document.getElementById('overtimeMultiplier').value = settings.overtime_multiplier || 1.25;

  togglePayDayInput('cutoffAPayDay', 'cutoffAPayLastDay');
  togglePayDayInput('cutoffBPayDay', 'cutoffBPayLastDay');
  loadPayoutReceiptCc();
}

// Records email CC'd on every Xendit payout proof (sql/supabase_xendit_payout_receipt_cc_setting.sql).
let payoutReceiptCcReady = false;
async function loadPayoutReceiptCc() {
  const input = document.getElementById('payoutReceiptCc');
  const note = document.getElementById('payoutReceiptCcUpdated');
  const { data, error } = await supabaseClient.rpc('admin_get_payout_receipt_cc', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  payoutReceiptCcReady = !error;
  input.disabled = !!error;
  if (error) {
    note.textContent = error.message.includes('admin_get_payout_receipt_cc')
      ? 'Run sql/supabase_xendit_payout_receipt_cc_setting.sql to set this here.' : error.message;
    return;
  }
  const row = Array.isArray(data) ? data[0] : data;
  input.value = row?.email_cc || '';
  note.textContent = row?.updated_by
    ? `Last changed by ${row.updated_by}${row.updated_at ? ', ' + new Date(row.updated_at).toLocaleString('en-PH') : ''}`
    : '';
}

async function savePayoutReceiptCc() {
  if (!payoutReceiptCcReady) return null;
  const { data, error } = await supabaseClient.rpc('admin_set_payout_receipt_cc', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_email_cc: document.getElementById('payoutReceiptCc').value
  });
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) return error?.message || result?.message || 'Failed to save the records email.';
  await loadPayoutReceiptCc();
  return null;
}

async function saveCutoffSettings() {
  const errorEl = document.getElementById('cutoffSettingsError');
  errorEl.classList.add('hidden');

  const saveBtn = document.getElementById('saveCutoffSettingsBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving...';

  const { data, error } = await supabaseClient.rpc('admin_upsert_payroll_cutoff_settings', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_cutoff_a_start_day: Number(document.getElementById('cutoffAStartDay').value),
    p_cutoff_a_end_day: Number(document.getElementById('cutoffAEndDay').value),
    p_cutoff_a_pay_day: document.getElementById('cutoffAPayDay').value ? Number(document.getElementById('cutoffAPayDay').value) : null,
    p_cutoff_a_pay_day_is_last_day_of_month: document.getElementById('cutoffAPayLastDay').checked,
    p_cutoff_b_start_day: Number(document.getElementById('cutoffBStartDay').value),
    p_cutoff_b_end_day: Number(document.getElementById('cutoffBEndDay').value),
    p_cutoff_b_pay_day: document.getElementById('cutoffBPayDay').value ? Number(document.getElementById('cutoffBPayDay').value) : null,
    p_cutoff_b_pay_day_is_last_day_of_month: document.getElementById('cutoffBPayLastDay').checked,
    p_standard_hours_per_day: Number(document.getElementById('standardHoursPerDay').value) || 8,
    p_standard_work_days_per_month: Number(document.getElementById('standardWorkDaysPerMonth').value) || 26,
    p_overtime_multiplier: Number(document.getElementById('overtimeMultiplier').value) || 1.25
  });

  const result = Array.isArray(data) ? data[0] : data;
  const ccError = await savePayoutReceiptCc();

  saveBtn.disabled = false;
  saveBtn.textContent = 'Save Settings';

  const messages = [];
  if (error || !result || !result.success) messages.push(error?.message || result?.message || 'Failed to save cutoff settings.');
  if (ccError) messages.push(ccError);
  if (messages.length) {
    errorEl.textContent = messages.join(' ');
    errorEl.classList.remove('hidden');
  }
}

// Cash Advances (supabase_payroll_cash_advances.sql) - logged the moment released, auto-pulled
// into the employee's next payroll run as a Deduction line item and marked Applied there.
function populateAdvanceEmployeeSelects() {
  const options = allEmployees
    .map((e) => `<option value="${e.username}">${e.display_name || e.username}</option>`)
    .join('');
  document.getElementById('advanceUsername').innerHTML = options;
  document.getElementById('filterAdvanceUsername').innerHTML = '<option value="">All employees</option>' + options;
}

function renderAdvanceRows(rows) {
  const tbody = document.getElementById('advanceTableBody');

  if (!rows || rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="cell-msg">No cash advances logged yet.</td></tr>';
    selectedAdvance = null;
    updateAdvanceActionState();
    return;
  }

  tbody.innerHTML = rows
    .map((a) => `
      <tr data-advance-id="${a.advance_id}" data-status="${a.status}" class="${selectedAdvance && String(selectedAdvance.id) === String(a.advance_id) ? 'selected' : ''}">
        <td>${formatDate(a.advance_date)}</td>
        <td>${a.display_name || a.username}</td>
        <td>${a.employee_no || ''}</td>
        <td class="num">${formatCurrency(a.amount)}</td>
        <td>${formatPaymentMethod(a.method)}</td>
        <td>${a.is_emergency ? '<strong>Emergency</strong>' : ''}${a.is_emergency && a.notes ? ' - ' : ''}${a.notes || ''}</td>
        <td>${a.status}</td>
        <td>${a.created_by || ''}</td>
      </tr>
    `)
    .join('');
  if (selectedAdvance && !rows.some((a) => String(a.advance_id) === String(selectedAdvance.id))) selectedAdvance = null;
  updateAdvanceActionState();
}

// BC list: Delete on the Cash Advances action bar acts on the selected row - only an Outstanding
// advance can be deleted (an Applied one is already on a payroll run).
let selectedAdvance = null; // { id, status }

function updateAdvanceActionState() {
  // Pending = a Xendit advance not paid yet; the RPC still refuses one already sent through Xendit.
  document.getElementById('deleteAdvanceBtn').disabled = !(selectedAdvance && ['Outstanding', 'Pending'].includes(selectedAdvance.status));
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  return new Date(dateStr + 'T00:00:00').toLocaleDateString();
}

function toDateInputValue(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function loadAdvances() {
  const tbody = document.getElementById('advanceTableBody');
  tbody.innerHTML = '<tr><td colspan="8" class="cell-msg">Loading...</td></tr>';

  const username = document.getElementById('filterAdvanceUsername').value || null;
  const status = document.getElementById('filterAdvanceStatus').value || null;

  const { data, error } = await supabaseClient.rpc('admin_list_cash_advances', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_status: status,
    p_page: 1,
    p_page_size: 100
  });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="8" class="cell-msg error-text">${error.message}</td></tr>`;
    return;
  }

  renderAdvanceRows(data);
}

async function logAdvance() {
  const errorEl = document.getElementById('advanceError');
  errorEl.classList.add('hidden');

  const username = document.getElementById('advanceUsername').value;
  const advanceDate = document.getElementById('advanceDate').value || null;
  const amount = Number(document.getElementById('advanceAmount').value) || 0;
  const method = document.getElementById('advanceMethod').value;
  const notes = document.getElementById('advanceNotes').value.trim();

  if (!advanceDate) {
    errorEl.textContent = 'Date is required.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (amount <= 0) {
    errorEl.textContent = 'Amount must be greater than zero.';
    errorEl.classList.remove('hidden');
    return;
  }

  const logBtn = document.getElementById('logAdvanceBtn');
  logBtn.disabled = true;
  logBtn.textContent = 'Logging...';

  const advanceArgs = {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_advance_date: advanceDate,
    p_amount: amount,
    p_notes: notes || null,
    p_method: method
  };
  let { data, error } = await supabaseClient.rpc('admin_add_cash_advance', advanceArgs);
  // Above the employee's Max CA (earned, not yet paid): refused; a super user can approve it anyway
  // (sql/supabase_payroll_cash_advance_earned_limit.sql).
  if (error && /Cash advance limit:/.test(error.message) && currentSession.isSuperUser
      && confirm(`${error.message.replace(/ Log their days.*$/, '')}

You are a super user. Approve this cash advance above the limit anyway?`)) {
    ({ data, error } = await supabaseClient.rpc('admin_add_cash_advance_override', advanceArgs));
  }

  logBtn.disabled = false;
  logBtn.textContent = 'Log Cash Advance';

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    errorEl.textContent = error?.message || result?.message || 'Failed to log cash advance.';
    errorEl.classList.remove('hidden');
    return;
  }

  document.getElementById('advanceAmount').value = '';
  document.getElementById('advanceNotes').value = '';
  await loadAdvances();
  await loadEmployees();
}

async function deleteAdvance(advanceId) {
  if (!confirm('Delete this cash advance?')) return;

  const { data, error } = await supabaseClient.rpc('admin_delete_cash_advance', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_advance_id: advanceId
  });

  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result || !result.success) {
    alert(error?.message || result?.message || 'Failed to delete cash advance.');
    return;
  }

  await loadAdvances();
  await loadEmployees();
}

// BC view tabs: Employees / Funding / Cash Advances / Settings. Remembered per browser; a ?tab=
// deep link wins (e.g. payroll-setup.html?tab=funding from the Payroll page's Funding cue).
const SETUP_TAB_KEY = 'payrollSetupTab';

function showSetupTab(tab) {
  const tabs = Array.from(document.querySelectorAll('#setupTabs .bc-tab'));
  if (!tabs.some((b) => b.dataset.tab === tab)) tab = 'employees';
  tabs.forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.setup-view').forEach((v) => v.classList.toggle('hidden', v.dataset.view !== tab));
  try { localStorage.setItem(SETUP_TAB_KEY, tab); } catch (err) { /* not remembered */ }
}

function wireSetupTabs() {
  document.querySelectorAll('#setupTabs .bc-tab').forEach((b) => b.addEventListener('click', () => showSetupTab(b.dataset.tab)));
  let stored = null;
  try { stored = localStorage.getItem(SETUP_TAB_KEY); } catch (err) { stored = null; }
  showSetupTab(new URLSearchParams(window.location.search).get('tab') || stored || 'employees');
}

// ---------------------------------------------------------------- Salary Payout (Xendit) - super users + payroll officers
// (sql/supabase_xendit_payout_account_payroll_officer.sql: a payroll officer's change sends a Telegram alert).
function canEditPayout() {
  return !!(currentSession && (currentSession.isSuperUser || currentSession.isPayrollOfficer));
}
// sql/supabase_xendit_payroll_payouts.sql + Edge Function xendit-payroll-payout ('channels').
const PAYOUT_WALLETS = ['PH_GCASH', 'PH_PAYMAYA', 'PH_GRABPAY', 'PH_SHOPEEPAY'];
// Used until / unless Xendit's own list loads.
const FALLBACK_PAYOUT_CHANNELS = [
  { code: 'PH_GCASH', name: 'GCash', category: 'EWALLET' },
  { code: 'PH_PAYMAYA', name: 'Maya', category: 'EWALLET' },
  { code: 'PH_BDO', name: 'BDO Unibank', category: 'BANK' },
  { code: 'PH_BPI', name: 'Bank of the Philippine Islands (BPI)', category: 'BANK' },
  { code: 'PH_UBP', name: 'UnionBank', category: 'BANK' }
];
let payoutChannelsLoaded = false;
let payoutLoadedFor = null; // username whose saved payout account is in the form - Save only writes it then
let payoutSnapshot = '';
let payoutEmailSupported = false; // the SQL that adds Receipt Email has been run

function escapeHtmlPayout(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderPayoutChannelOptions(channels, keepValue) {
  const sel = document.getElementById('payoutChannel');
  const group = (cat, label) => {
    const list = channels.filter((c) => c.category === cat);
    return list.length ? `<optgroup label="${label}">${list.map((c) => `<option value="${escapeHtmlPayout(c.code)}">${escapeHtmlPayout(c.name || c.code)}</option>`).join('')}</optgroup>` : '';
  };
  sel.innerHTML = '<option value="">(none)</option>' + group('EWALLET', 'E-wallets') + group('BANK', 'Banks');
  if (keepValue && ![...sel.options].some((o) => o.value === keepValue)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${escapeHtmlPayout(keepValue)}">${escapeHtmlPayout(keepValue)}</option>`);
  }
  sel.value = keepValue || '';
}

// Xendit's own list of payout channels for the account; the built-in list shows meanwhile / if it fails.
async function loadPayoutChannels() {
  if (payoutChannelsLoaded) return;
  payoutChannelsLoaded = true;
  renderPayoutChannelOptions(FALLBACK_PAYOUT_CHANNELS, document.getElementById('payoutChannel').value);
  try {
    const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/xendit-payroll-payout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`, 'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY },
      body: JSON.stringify({ action: 'channels', username: currentSession.username, password: currentSession.password })
    });
    const data = await response.json().catch(() => null);
    if (response.ok && Array.isArray(data?.channels) && data.channels.length) {
      renderPayoutChannelOptions(data.channels, document.getElementById('payoutChannel').value);
      updatePayoutHints();
    }
  } catch (err) {
    console.warn('Payout channels: using the built-in list', err);
  }
}

function updatePayoutHints() {
  const sel = document.getElementById('payoutChannel');
  const code = sel.value;
  const wallet = PAYOUT_WALLETS.includes(code);
  document.getElementById('payoutAccountNumberLabel').textContent = wallet ? 'Mobile Number' : 'Account Number';
  document.getElementById('payoutAccountNumber').placeholder = wallet ? '09171234567' : 'Bank account number';
  const on = document.getElementById('payoutViaXendit').checked;
  const name = code ? sel.options[sel.selectedIndex]?.textContent : '';
  const number = document.getElementById('payoutAccountNumber').value.trim();
  document.getElementById('payoutSummary').textContent = on && code ? `On - ${name}${number ? ' ••' + number.slice(-4) : ''}` : 'Off';
}

function payoutFormState() {
  return JSON.stringify([
    document.getElementById('payoutViaXendit').checked,
    document.getElementById('payoutChannel').value,
    document.getElementById('payoutAccountNumber').value.trim(),
    document.getElementById('payoutAccountName').value.trim(),
    document.getElementById('payoutEmail').value.trim().toLowerCase()
  ]);
}

async function loadPayoutAccount(username) {
  payoutLoadedFor = null;
  payoutEmailSupported = false;
  document.getElementById('payoutFastTab').classList.toggle('hidden', !canEditPayout());
  if (!canEditPayout()) return;
  ['payoutAccountNumber', 'payoutAccountName', 'payoutEmail'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('payoutViaXendit').checked = false;
  document.getElementById('payoutChannel').value = '';
  document.getElementById('payoutUpdated').textContent = 'Loading...';
  loadPayoutChannels();
  const { data, error } = await supabaseClient.rpc('admin_get_payroll_payout_account', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username
  });
  if (error) {
    document.getElementById('payoutUpdated').textContent = /could not find the function|schema cache/i.test(error.message)
      ? 'Not set up yet - run sql/supabase_xendit_payroll_payouts.sql.' : `Could not load: ${error.message}`;
    return;
  }
  const p = (data && data[0]) || {};
  const sel = document.getElementById('payoutChannel');
  if (p.channel_code && ![...sel.options].some((o) => o.value === p.channel_code)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${escapeHtmlPayout(p.channel_code)}">${escapeHtmlPayout(p.channel_name || p.channel_code)}</option>`);
  }
  document.getElementById('payoutViaXendit').checked = !!p.pay_via_xendit;
  sel.value = p.channel_code || '';
  document.getElementById('payoutAccountNumber').value = p.account_number || '';
  document.getElementById('payoutAccountName').value = p.account_name || '';
  // Receipt Email (sql/supabase_xendit_payout_receipt_email.sql) - undefined until that SQL is run.
  document.getElementById('payoutEmail').value = p.email || '';
  payoutEmailSupported = 'email' in p || !data?.length;
  document.getElementById('payoutUpdated').textContent = p.updated_at ? `Last changed by ${p.updated_by} on ${new Date(p.updated_at).toLocaleString()}` : '';
  updatePayoutHints();
  payoutLoadedFor = username;
  payoutSnapshot = payoutFormState();
}

// Called by saveProfile after the profile itself saved. Returns an error message, or null.
async function savePayoutAccountIfChanged(username) {
  if (!canEditPayout() || payoutLoadedFor !== username || payoutFormState() === payoutSnapshot) return null;
  const sel = document.getElementById('payoutChannel');
  const code = sel.value;
  const number = document.getElementById('payoutAccountNumber').value.trim();
  const email = document.getElementById('payoutEmail').value.trim().toLowerCase();
  if (email && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return 'Enter one valid receipt email, e.g. juan@gmail.com.';
  if (email && !payoutEmailSupported) return 'Receipt Email needs sql/supabase_xendit_payout_receipt_email.sql run first.';
  if (code && !confirm(`Save the salary payout account for ${username}?\n\n${sel.options[sel.selectedIndex].textContent} ${number}\n\nSalaries sent through Xendit go to this account.`)) {
    return 'Payout account not saved.';
  }
  const { data, error } = await supabaseClient.rpc('admin_set_payroll_payout_account', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_pay_via_xendit: document.getElementById('payoutViaXendit').checked,
    p_channel_code: code || null,
    p_channel_name: code ? sel.options[sel.selectedIndex].textContent : null,
    p_account_number: number || null,
    p_account_name: document.getElementById('payoutAccountName').value.trim() || null,
    // '' removes it; left out entirely before the SQL is run (the old function has no p_email).
    ...(payoutEmailSupported ? { p_email: email } : {})
  });
  const result = Array.isArray(data) ? data[0] : data;
  if (error || !result?.success) return error?.message || result?.message || 'Failed to save the payout account.';
  payoutSnapshot = payoutFormState();
  return null;
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Payroll Setup');

  if (!session.isSuperUser && !session.isPayrollOfficer) {
    // Per "if a user dont have permission just show them payslips by default" - see payroll.js.
    window.location.href = 'my-payslips.html';
    return;
  }

  document.getElementById('payrollSetupContent').classList.remove('hidden');
  await loadEmployees();
  populateAdvanceEmployeeSelects();
  document.getElementById('advanceDate').value = toDateInputValue(new Date());
  await loadAdvances();
  await loadCutoffSettings();
  await loadFundBalances();
  await loadFundingJournal();

  wireSetupTabs();

  const employeeBody = document.getElementById('employeeTableBody');
  employeeBody.addEventListener('click', (e) => {
    const link = e.target.closest('[data-edit-username]');
    const tr = e.target.closest('tr[data-username]');
    if (tr) {
      selectedEmployeeUsername = tr.dataset.username;
      employeeBody.querySelectorAll('tr[data-username]').forEach((row) => row.classList.toggle('selected', row === tr));
      updateEmployeeActionState();
    }
    if (link) {
      e.preventDefault();
      openEditProfileModal(link.getAttribute('data-edit-username'));
    }
  });
  employeeBody.addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr[data-username]');
    if (tr) openEditProfileModal(tr.dataset.username);
  });
  document.getElementById('editEmployeeBtn').addEventListener('click', () => selectedEmployeeUsername && openEditProfileModal(selectedEmployeeUsername));
  const closeEditProfile = () => document.getElementById('editProfileModal').classList.add('hidden');
  document.getElementById('closeEditProfileBtn').addEventListener('click', closeEditProfile);
  document.getElementById('cancelEditProfileBtn').addEventListener('click', closeEditProfile);
  document.getElementById('saveProfileBtn').addEventListener('click', saveProfile);
  document.getElementById('editProfilePayType').addEventListener('change', () => togglePayTypeRows('editProfile'));
  ['payoutViaXendit', 'payoutChannel'].forEach((id) => document.getElementById(id).addEventListener('change', updatePayoutHints));
  document.getElementById('payoutAccountNumber').addEventListener('input', updatePayoutHints);

  document.getElementById('newEmployeePayType').addEventListener('change', () => togglePayTypeRows('newEmployee'));
  document.getElementById('newEmployeeBtn').addEventListener('click', openNewEmployeeModal);
  const closeNewEmployee = () => document.getElementById('newEmployeeModal').classList.add('hidden');
  document.getElementById('closeNewEmployeeBtn').addEventListener('click', closeNewEmployee);
  document.getElementById('cancelNewEmployeeBtn').addEventListener('click', closeNewEmployee);
  document.getElementById('saveNewEmployeeBtn').addEventListener('click', saveNewEmployee);

  document.getElementById('logFundingBtn').addEventListener('click', logFunding);
  // "Funded By: Owner" also adds an Owner Funds entry - super users only (the RPC re-checks).
  if (!session.isSuperUser) {
    document.querySelectorAll('#fundingFundedBy [data-owner-only]').forEach((opt) => opt.remove());
  }
  document.getElementById('journalMethodFilter').addEventListener('change', (e) => {
    currentFundingMethodFilter = e.target.value;
    currentFundingPage = 1;
    loadFundingJournal();
  });

  document.getElementById('logAdvanceBtn').addEventListener('click', logAdvance);
  document.getElementById('applyAdvanceFiltersBtn').addEventListener('click', loadAdvances);
  const advanceBody = document.getElementById('advanceTableBody');
  advanceBody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-advance-id]');
    if (!tr) return;
    selectedAdvance = { id: tr.dataset.advanceId, status: tr.dataset.status };
    advanceBody.querySelectorAll('tr[data-advance-id]').forEach((row) => row.classList.toggle('selected', row === tr));
    updateAdvanceActionState();
  });
  document.getElementById('deleteAdvanceBtn').addEventListener('click', () => selectedAdvance && deleteAdvance(selectedAdvance.id));

  document.querySelectorAll('#employeeTable .sortable-th').forEach((th) => {
    th.addEventListener('click', () => {
      const column = th.dataset.sort;
      sortDirection = sortColumn === column && sortDirection === 'asc' ? 'desc' : 'asc';
      sortColumn = column;
      applyFilters();
    });
  });

  ['filterUsername', 'filterEmployeeNo', 'filterDisplayName', 'filterMonthlySalary'].forEach((id) => {
    document.getElementById(id).addEventListener('input', applyFilters);
  });
  ['filterActive', 'filterPayCycle', 'filterPaymentMethod', 'filterPayType', 'filterPaidRestDay'].forEach((id) => {
    document.getElementById(id).addEventListener('change', applyFilters);
  });
  document.getElementById('clearFiltersBtn').addEventListener('click', () => {
    document.getElementById('filterUsername').value = '';
    document.getElementById('filterEmployeeNo').value = '';
    document.getElementById('filterDisplayName').value = '';
    document.getElementById('filterActive').value = '';
    document.getElementById('filterPayCycle').value = '';
    document.getElementById('filterMonthlySalary').value = '';
    document.getElementById('filterPaymentMethod').value = '';
    document.getElementById('filterPayType').value = '';
    document.getElementById('filterPaidRestDay').value = '';
    applyFilters();
  });

  document.getElementById('cutoffAPayLastDay').addEventListener('change', () => togglePayDayInput('cutoffAPayDay', 'cutoffAPayLastDay'));
  document.getElementById('cutoffBPayLastDay').addEventListener('change', () => togglePayDayInput('cutoffBPayDay', 'cutoffBPayLastDay'));
  document.getElementById('saveCutoffSettingsBtn').addEventListener('click', saveCutoffSettings);
})();
