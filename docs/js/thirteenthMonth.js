// 13th Month Pay - per "help me see how much is my employee's 13th month pay? only available for
// super user for now", then "salary should be base on the monthly rate ... not the actual".
//
// 13th month = monthly rate x months worked in the year / 12
//   monthly rate  = MonthlySalary (Hourly staff: DailyRate x 26)
//   months worked = max(HireDate, Jan 1) -> Dec 31, part months counted by days
//                   (Apr 10 - Dec 31 = 21/30 + 8 = 8.7). Inactive staff stop at their last
//                   finalized pay run's PeriodEnd (from the Payroll Ledger).
// admin_get_thirteenth_month (sql/supabase_payroll_thirteenth_month.sql) supplies the profile and
// the last pay run date. The ledger pay totals it also returns aren't used.
//
// Mid-year raises: PayrollSalaryChanges (sql/supabase_payroll_salary_changes.sql) - "before
// EffectiveFrom the salary was PreviousMonthlySalary". Edited in the Salary Changes card below.
//
// Absence deduction (Deduct absences checkbox, on by default) - per "add the absence deduction to the
// 13th month page": admin_get_thirteenth_month_absences (sql/supabase_payroll_thirteenth_month_absences.sql)
// counts blank/short timesheet days beyond 1 day off a week over the weeks the timesheets were really
// kept (2026: Sep 7 onward), plus hand-entered extra days from the Extra Absences card
// (PayrollExtraAbsences, sql/supabase_payroll_thirteenth_month_extra_absences.sql) for the months
// before timesheets. Deduction = absent days x (monthly rate / 26) / 12.
let currentSession = null;
let rows = [];
let salaryChanges = [];
let absences = {};

function formatMoney(value) {
  const amount = Number(value) || 0;
  return (amount < 0 ? '-' : '') + '₱' + Math.abs(amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function parseDate(key) {
  return key ? new Date(key + 'T00:00:00') : null;
}

function shortDate(date, withYear) {
  return date ? date.toLocaleDateString('en-US', withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' }) : '';
}

function manilaToday() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m, d] = parts.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function selectedYear() {
  return Number(document.getElementById('yearSelect').value) || manilaToday().getFullYear();
}

// Months from..to inclusive: whole calendar months count 1, part months count days / days-in-month.
function monthsBetween(from, to) {
  if (!from || !to || to < from) return 0;
  let months = 0;
  for (let y = from.getFullYear(), m = from.getMonth(); y < to.getFullYear() || (y === to.getFullYear() && m <= to.getMonth()); m === 11 ? (y++, m = 0) : m++) {
    const dim = new Date(y, m + 1, 0).getDate();
    const first = (y === from.getFullYear() && m === from.getMonth()) ? from.getDate() : 1;
    const last = (y === to.getFullYear() && m === to.getMonth()) ? to.getDate() : dim;
    months += (last - first + 1) / dim;
  }
  return months;
}

// ---------------------------------------------------------------- calculation

function compute(r, year) {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year, 11, 31);
  const hire = parseDate(r.hire_date);
  const lastRun = parseDate(r.last_period_end);
  const flags = [];

  const monthly = r.pay_type === 'Hourly' ? (Number(r.daily_rate) || 0) * 26 : Number(r.monthly_salary) || 0;
  const from = hire && hire > yearStart ? hire : yearStart;
  let to = yearEnd;
  if (!r.is_active) {
    to = lastRun && lastRun < yearEnd ? lastRun : null;
    flags.push({ cls: 'badge-danger', text: 'Inactive' });
    if (!to) flags.push({ cls: 'badge-neutral', text: 'No pay runs this year - end date unknown' });
  }
  if (hire && hire > yearEnd) flags.push({ cls: 'badge-neutral', text: `Hired ${shortDate(hire, true)}` });
  if (!hire) flags.push({ cls: 'badge-warning', text: 'No hire date - assumed Jan 1' });
  if (r.pay_type === 'Hourly') flags.push({ cls: 'badge-purple', text: 'Hourly' });
  if (!monthly) flags.push({ cls: 'badge-danger', text: 'No salary on file' });

  // Split the period at each salary change: before a change's date the employee earned its
  // PreviousMonthlySalary; after the last change, the salary on file.
  const changes = salaryChanges
    .filter((c) => c.username === r.username)
    .map((c) => ({ date: parseDate(c.effective_from), previous: Number(c.previous_monthly_salary) || 0 }))
    .sort((a, b) => a.date - b.date);
  const segments = [];
  if (to) {
    let segStart = from;
    changes.forEach((c) => {
      if (c.date <= segStart || c.date > to) return;
      segments.push({ rate: c.previous, months: monthsBetween(segStart, new Date(c.date.getFullYear(), c.date.getMonth(), c.date.getDate() - 1)) });
      segStart = c.date;
    });
    // A change before the period starts doesn't matter; one after it ends means the whole period was at the old rate.
    const later = changes.find((c) => c.date > to);
    segments.push({ rate: later ? later.previous : monthly, months: monthsBetween(segStart, to) });
  }
  const used = segments.filter((s) => s.months > 0);
  const months = Math.round(used.reduce((s, x) => s + x.months, 0) * 100) / 100;
  const basic = used.reduce((s, x) => s + x.rate * x.months, 0);
  if (used.length > 1) flags.push({ cls: 'badge-primary', text: 'Salary changed' });

  const thirteenth = Math.round(basic / 12 * 100) / 100;
  const abs = absences[r.username];
  const extraDays = abs ? Number(abs.extra_absent_days) || 0 : 0;
  const absentDays = (abs ? Number(abs.absent_days) || 0 : 0) + extraDays;
  const deduction = Math.min(thirteenth, Math.round(absentDays * monthly / 26 / 12 * 100) / 100);

  return {
    ...r,
    monthly, months, flags, abs, absentDays, extraDays, deduction,
    net: Math.round((thirteenth - deduction) * 100) / 100,
    periodLabel: months ? `${shortDate(from)} - ${shortDate(to)}` : '',
    formula: used.length ? used.map((s) => `${formatMoney(s.rate)} × ${s.months.toFixed(2)}`).join(' + ') + ' ÷ 12' : '',
    thirteenth
  };
}

function computedList() {
  const year = selectedYear();
  const showInactive = document.getElementById('inactiveChk').checked;
  return rows
    .filter((r) => showInactive || r.is_active)
    .map((r) => compute(r, year))
    .sort((a, b) => b.thirteenth - a.thirteenth);
}

function deductOn() {
  return document.getElementById('absChk').checked;
}

// The tracked window is the same for everyone (except late hires / leavers), so show the widest one.
function trackedWindow() {
  const list = Object.values(absences).filter((a) => a.tracked_from);
  if (!list.length) return null;
  const from = list.map((a) => a.tracked_from).sort()[0];
  const to = list.map((a) => a.tracked_to).sort().slice(-1)[0];
  return { from: parseDate(from), to: parseDate(to) };
}

// ---------------------------------------------------------------- render

function moneyCell(value, sub, strong) {
  const text = value ? formatMoney(value) : '<span class="muted">-</span>';
  return `<td style="text-align:right;white-space:nowrap;">${strong ? `<strong>${text}</strong>` : text}${sub ? `<div class="muted" style="font-size:12px;">${escapeHtml(sub)}</div>` : ''}</td>`;
}

function render() {
  const year = selectedYear();
  const list = computedList();
  const deduct = deductOn();
  const gross = list.reduce((s, r) => s + r.thirteenth, 0);
  const totalDeduction = list.reduce((s, r) => s + r.deduction, 0);
  const total = deduct ? gross - totalDeduction : gross;
  const win = trackedWindow();
  const noHire = list.filter((r) => !r.hire_date).length;
  const fullYear = list.filter((r) => r.months >= 12).length;

  document.getElementById('statTotal').textContent = formatMoney(total);
  document.getElementById('statTotalSub').textContent = deduct
    ? `${formatMoney(gross)} less ${formatMoney(totalDeduction)} absences · due by Dec 24, ${year}`
    : `Due on or before Dec 24, ${year}`;
  document.getElementById('absNote').textContent = !deduct
    ? 'Absences are not deducted.'
    : (win
      ? `Absences come from the timesheets, ${shortDate(win.from)} - ${shortDate(win.to, true)} (the weeks they were fully kept): blank or short days beyond 1 day off a week, plus any Extra Absences below. Deduction = absent days × (monthly rate ÷ 26) ÷ 12. Untick if some blanks were approved leave.`
      : 'No timesheets for this year yet, so nothing is deducted.');
  document.getElementById('statEmployees').textContent = String(list.filter((r) => r.thirteenth > 0).length);
  document.getElementById('statEmployeesSub').textContent = `${fullYear} worked the whole year`;
  document.getElementById('statNoHire').textContent = String(noHire);
  document.getElementById('statNoHireSub').textContent = noHire ? 'Counted from Jan 1 - set their hire date in Payroll Setup' : 'Every employee has a hire date';

  document.getElementById('tmTableHead').innerHTML = `
    <tr>
      <th style="width:40px;">#</th>
      <th>Employee</th>
      <th style="text-align:right;">Monthly Rate</th>
      <th style="text-align:right;">Months Worked ${year}</th>
      <th style="text-align:right;">13th Month</th>
      ${deduct ? `<th style="text-align:right;">Absent Days</th>
      <th style="text-align:right;">Absence Deduction</th>
      <th style="text-align:right;">Net 13th Month</th>` : ''}
    </tr>`;

  const body = list.map((r, i) => {
    const hire = r.hire_date ? `Hired ${shortDate(parseDate(r.hire_date), true)}` : 'No hire date';
    const meta = [r.branch, r.pay_cycle === 'SemiMonthly' ? 'Semi-Monthly' : r.pay_cycle, hire].filter(Boolean).join(' · ');
    const badges = r.flags.map((f) => `<span class="badge ${f.cls}" style="margin:2px 4px 0 0;">${escapeHtml(f.text)}</span>`).join('');
    return `<tr>
      <td class="muted">${i + 1}</td>
      <td>${escapeHtml(r.display_name)}<div class="muted" style="font-size:12px;">${escapeHtml(meta)}</div>${badges ? `<div>${badges}</div>` : ''}</td>
      ${moneyCell(r.monthly, r.pay_type === 'Hourly' ? `${formatMoney(r.daily_rate)}/day × 26` : '')}
      <td style="text-align:right;white-space:nowrap;">${r.months ? r.months.toFixed(2) : '<span class="muted">-</span>'}${r.periodLabel ? `<div class="muted" style="font-size:12px;">${escapeHtml(r.periodLabel)}</div>` : ''}</td>
      ${moneyCell(r.thirteenth, r.formula, !deduct)}
      ${deduct ? `<td style="text-align:right;white-space:nowrap;">${r.abs ? r.absentDays.toFixed(2) : '<span class="muted">-</span>'}${r.abs ? `<div class="muted" style="font-size:12px;">${[
        r.abs.tracked_from ? `${Number(r.abs.missed_days).toFixed(2)} missed − ${r.abs.rest_days} days off` : '',
        r.extraDays ? `+ ${r.extraDays.toFixed(2)} extra` : ''].filter(Boolean).join(' ')}</div>` : ''}</td>
      ${moneyCell(r.deduction ? -r.deduction : 0, r.deduction ? `${r.absentDays.toFixed(2)} × ${formatMoney(r.monthly / 26)} ÷ 12` : '')}
      ${moneyCell(r.net, '', true)}` : ''}
    </tr>`;
  }).join('');

  document.getElementById('tmTableBody').innerHTML = list.length
    ? body + `<tr><td></td><td><strong>Total</strong></td><td></td><td></td>${moneyCell(gross, '', !deduct)}${deduct
      ? `<td></td>${moneyCell(-totalDeduction, '', true)}${moneyCell(total, '', true)}` : ''}</tr>`
    : `<tr><td colspan="${deduct ? 8 : 5}" class="muted">No payroll employees.</td></tr>`;
}

function exportCsv() {
  const year = selectedYear();
  const csv = (v) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const deduct = deductOn();
  const lines = [['Employee', 'Employee No', 'Branch', 'Active', 'Pay Type', 'Hire Date', 'Monthly Rate', `Months Worked ${year}`, '13th Month',
    ...(deduct ? ['Absent Days', 'Absence Deduction', 'Net 13th Month'] : []), 'Notes'].join(',')];
  computedList().forEach((r) => {
    lines.push([r.display_name, r.employee_no, r.branch, r.is_active ? 'Yes' : 'No', r.pay_type, r.hire_date, r.monthly.toFixed(2), r.months.toFixed(2), r.thirteenth.toFixed(2),
      ...(deduct ? [r.absentDays.toFixed(2), r.deduction.toFixed(2), r.net.toFixed(2)] : []), r.flags.map((f) => f.text).join('; ')].map(csv).join(','));
  });
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `13th-month-pay-${year}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function loadData() {
  const loadingEl = document.getElementById('tmLoading');
  const errorEl = document.getElementById('tmError');
  const resultsEl = document.getElementById('tmResults');

  loadingEl.classList.remove('hidden');
  errorEl.classList.add('hidden');

  const [main, changes, abs] = await Promise.all([
    supabaseClient.rpc('admin_get_thirteenth_month', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_year: selectedYear()
    }),
    supabaseClient.rpc('admin_list_salary_changes', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password
    }),
    supabaseClient.rpc('admin_get_thirteenth_month_absences', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_year: selectedYear()
    })
  ]);

  loadingEl.classList.add('hidden');
  const error = main.error || changes.error || abs.error;
  if (error) {
    errorEl.textContent = error.code === 'PGRST202'
      ? 'This page needs sql/supabase_payroll_thirteenth_month.sql, sql/supabase_payroll_salary_changes.sql and sql/supabase_payroll_thirteenth_month_absences.sql to be run first.'
      : error.message;
    errorEl.classList.remove('hidden');
    resultsEl.classList.add('hidden');
    return;
  }

  rows = main.data || [];
  salaryChanges = changes.data || [];
  absences = {};
  (abs.data || []).forEach((a) => { absences[a.username] = a; });
  fillEmployeeSelect();
  render();
  renderChanges();
  renderExtras();
  resultsEl.classList.remove('hidden');
}

// ---------------------------------------------------------------- salary changes card

function fillEmployeeSelect() {
  const select = document.getElementById('scEmployee');
  const current = select.value;
  select.innerHTML = '<option value="">Choose employee...</option>' + rows
    .filter((r) => r.is_active)
    .slice()
    .sort((a, b) => a.display_name.localeCompare(b.display_name))
    .map((r) => `<option value="${escapeHtml(r.username)}">${escapeHtml(r.display_name)} (now ${formatMoney(r.pay_type === 'Hourly' ? r.daily_rate * 26 : r.monthly_salary)})</option>`)
    .join('');
  select.value = current;

  const exSelect = document.getElementById('exEmployee');
  const exCurrent = exSelect.value;
  exSelect.innerHTML = '<option value="">Choose employee...</option>' + rows
    .filter((r) => r.is_active)
    .slice()
    .sort((a, b) => a.display_name.localeCompare(b.display_name))
    .map((r) => `<option value="${escapeHtml(r.username)}">${escapeHtml(r.display_name)}</option>`)
    .join('');
  exSelect.value = exCurrent;
}

// ---------------------------------------------------------------- extra absences card

function renderExtras() {
  const nameOf = (u) => (rows.find((r) => r.username === u) || {}).display_name || u;
  const list = Object.values(absences).filter((a) => Number(a.extra_absent_days) > 0);
  document.getElementById('exTableBody').innerHTML = list.length
    ? list.map((a) => `<tr>
        <td>${escapeHtml(nameOf(a.username))}</td>
        <td style="text-align:right;">${Number(a.extra_absent_days).toFixed(2)}</td>
        <td class="muted">${escapeHtml(a.extra_notes || '')}</td>
        <td style="text-align:right;"><button class="btn btn-secondary btn-sm" data-ex-remove="${escapeHtml(a.username)}" type="button">Remove</button></td>
      </tr>`).join('')
    : `<tr><td colspan="4" class="muted">No extra absences for ${selectedYear()} - only the timesheets are counted.</td></tr>`;
}

function showExtraMessage(text, isError) {
  const el = document.getElementById('exMessage');
  el.textContent = text;
  el.className = isError ? 'error-text' : 'muted';
}

async function saveExtra(username, days, notes) {
  const { data, error } = await supabaseClient.rpc('admin_save_extra_absence', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_year: selectedYear(),
    p_days: days,
    p_notes: notes
  });
  const result = data && data[0];
  if (error || !result || !result.success) {
    showExtraMessage(error ? error.message : (result ? result.message : 'Could not save.'), true);
    return false;
  }
  showExtraMessage(result.message, false);
  await loadData();
  return true;
}

async function onSaveExtra() {
  const username = document.getElementById('exEmployee').value;
  const days = document.getElementById('exDays').value;
  if (!username || days === '' || Number(days) < 0) {
    showExtraMessage('Pick the employee and enter the absent days (0 removes them).', true);
    return;
  }
  const btn = document.getElementById('exSaveBtn');
  btn.disabled = true;
  const ok = await saveExtra(username, Number(days), document.getElementById('exNotes').value);
  btn.disabled = false;
  if (ok) ['exDays', 'exNotes'].forEach((id) => { document.getElementById(id).value = ''; });
}

function renderChanges() {
  const body = document.getElementById('scTableBody');
  body.innerHTML = salaryChanges.length
    ? salaryChanges.map((c) => `<tr>
        <td>${escapeHtml(c.display_name)}</td>
        <td>${escapeHtml(shortDate(parseDate(c.effective_from), true))}</td>
        <td style="text-align:right;">${formatMoney(c.previous_monthly_salary)}</td>
        <td style="text-align:right;">${formatMoney(c.current_monthly_salary)}</td>
        <td class="muted">${escapeHtml(c.notes || '')}</td>
        <td style="text-align:right;"><button class="btn btn-secondary btn-sm" data-delete="${escapeHtml(c.change_id)}" type="button">Remove</button></td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">No salary changes - everyone is counted at the salary on file all year.</td></tr>';
}

function showChangeMessage(text, isError) {
  const el = document.getElementById('scMessage');
  el.textContent = text;
  el.className = isError ? 'error-text' : 'muted';
}

async function saveChange() {
  const username = document.getElementById('scEmployee').value;
  const effectiveFrom = document.getElementById('scDate').value;
  const previous = document.getElementById('scPrevious').value;
  if (!username || !effectiveFrom || previous === '') {
    showChangeMessage('Pick the employee, the date the new salary started, and the salary before it.', true);
    return;
  }
  const btn = document.getElementById('scSaveBtn');
  btn.disabled = true;
  const { data, error } = await supabaseClient.rpc('admin_save_salary_change', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_effective_from: effectiveFrom,
    p_previous_monthly_salary: Number(previous),
    p_notes: document.getElementById('scNotes').value
  });
  btn.disabled = false;
  const result = data && data[0];
  if (error || !result || !result.success) {
    showChangeMessage(error ? error.message : (result ? result.message : 'Could not save.'), true);
    return;
  }
  ['scDate', 'scPrevious', 'scNotes'].forEach((id) => { document.getElementById(id).value = ''; });
  showChangeMessage('Saved.', false);
  await loadData();
}

async function deleteChange(changeId) {
  if (!confirm('Remove this salary change?')) return;
  const { data, error } = await supabaseClient.rpc('admin_delete_salary_change', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_change_id: changeId
  });
  const result = data && data[0];
  if (error || !result || !result.success) {
    showChangeMessage(error ? error.message : (result ? result.message : 'Could not remove.'), true);
    return;
  }
  showChangeMessage('Removed.', false);
  await loadData();
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('13th Month Pay');

  // Super User only for now (the RPC enforces it too via is_admin_authorized).
  if (!session.isSuperUser) {
    document.getElementById('tmLoading').classList.add('hidden');
    const errorEl = document.getElementById('tmError');
    errorEl.textContent = 'Only a Super User can view 13th Month Pay.';
    errorEl.classList.remove('hidden');
    return;
  }

  const thisYear = manilaToday().getFullYear();
  const yearSelect = document.getElementById('yearSelect');
  yearSelect.innerHTML = [thisYear, thisYear - 1].map((y) => `<option value="${y}">${y}</option>`).join('');
  yearSelect.value = String(thisYear);

  yearSelect.addEventListener('change', loadData);
  document.getElementById('inactiveChk').addEventListener('change', render);
  document.getElementById('absChk').addEventListener('change', render);
  document.getElementById('exSaveBtn').addEventListener('click', onSaveExtra);
  document.getElementById('exTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ex-remove]');
    if (btn && confirm('Remove these extra absent days?')) saveExtra(btn.dataset.exRemove, 0, '');
  });
  document.getElementById('exportBtn').addEventListener('click', exportCsv);
  document.getElementById('scSaveBtn').addEventListener('click', saveChange);
  document.getElementById('scTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-delete]');
    if (btn) deleteChange(btn.dataset.delete);
  });

  await loadData();
})();
