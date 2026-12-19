// 13th Month Pay - per "help me see how much is my employee's 13th month pay? only available for
// super user for now", then "salary should be base on the monthly rate ... not the actual".
//
// The calculation itself (monthly rate x months worked / 12, less absences and unpaid closure days)
// lives in js/thirteenthMonthCalc.js, shared with the printable payslip (thirteenth-month-payslip.html).
// admin_get_thirteenth_month (sql/supabase_payroll_thirteenth_month.sql) supplies the profile and
// the last pay run date.
//
// Cards below the table:
//   Salary Changes - PayrollSalaryChanges (sql/supabase_payroll_salary_changes.sql).
//   Extra Absences - PayrollExtraAbsences (sql/supabase_payroll_thirteenth_month_extra_absences.sql),
//                    absent days the timesheets don't show.
//   Closure Days   - PayrollClosureDays (sql/supabase_payroll_thirteenth_month_closures.sql), unpaid
//                    store closures, per "they are all no work no pay".
//   Finalize & Release - PayrollThirteenthMonthPayouts (sql/supabase_payroll_thirteenth_month_payouts.sql):
//                    locks each employee's payslip (js/thirteenthMonthSlip.js buildThirteenthSlip) and
//                    shows it in their My Payslips. Rows whose live amount no longer matches the locked
//                    one get a "Changed since finalized" badge.
let currentSession = null;
let data = { rows: [], salaryChanges: [], absences: {}, closures: [] };
let payouts = [];

function selectedYear() {
  return Number(document.getElementById('yearSelect').value) || manilaToday().getFullYear();
}

function deductOpts() {
  return {
    deductAbsences: document.getElementById('absChk').checked,
    deductClosures: document.getElementById('closChk').checked
  };
}

function computedList() {
  const year = selectedYear();
  const showInactive = document.getElementById('inactiveChk').checked;
  const opts = deductOpts();
  return data.rows
    .filter((r) => showInactive || r.is_active)
    .map((r) => computeThirteenth(r, year, data, opts))
    .sort((a, b) => b.thirteenth - a.thirteenth);
}

// The tracked window is the same for everyone (except late hires / leavers), so show the widest one.
function trackedWindow() {
  const list = Object.values(data.absences).filter((a) => a.tracked_from);
  if (!list.length) return null;
  const from = list.map((a) => a.tracked_from).sort()[0];
  const to = list.map((a) => a.tracked_to).sort().slice(-1)[0];
  return { from: parseDate(from), to: parseDate(to) };
}

function payslipUrl(username) {
  const opts = deductOpts();
  const params = new URLSearchParams({ year: String(selectedYear()) });
  if (username) params.set('u', username);
  else if (document.getElementById('inactiveChk').checked) params.set('inactive', '1');
  if (!opts.deductAbsences) params.set('abs', '0');
  if (!opts.deductClosures) params.set('clos', '0');
  return `thirteenth-month-payslip.html?${params}`;
}

// ---------------------------------------------------------------- render

function moneyCell(value, sub, strong) {
  const text = value ? formatMoney(value) : '<span class="muted">-</span>';
  return `<td style="text-align:right;white-space:nowrap;">${strong ? `<strong>${text}</strong>` : text}${sub ? `<div class="muted" style="font-size:12px;">${escapeHtml(sub)}</div>` : ''}</td>`;
}

function render() {
  const year = selectedYear();
  const list = computedList();
  const paidBy = new Map(payouts.map((p) => [p.username, p]));
  if (payouts.length) {
    list.forEach((r) => {
      const p = paidBy.get(r.username);
      if (!p) {
        if (r.thirteenth > 0) r.flags.push({ cls: 'badge-warning', text: 'Not in finalized list' });
      } else if (Math.abs(Number(p.net_amount) - r.net) > 0.005) {
        r.flags.push({ cls: 'badge-warning', text: `Changed since finalized (paid ${formatMoney(p.net_amount)})` });
      } else {
        r.flags.push({ cls: 'badge-success', text: 'Finalized' });
      }
      if (p) {
        r.flags.push(p.signed_at
          ? { cls: 'badge-success', text: `Signed ${new Date(p.signed_at).toLocaleDateString('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric' })}` }
          : { cls: 'badge-warning', text: 'Not signed yet' });
      }
    });
  }
  const { deductAbsences, deductClosures } = deductOpts();
  const anyDeduct = deductAbsences || deductClosures;
  const gross = list.reduce((s, r) => s + r.thirteenth, 0);
  const totalAbs = list.reduce((s, r) => s + r.absenceDeduction, 0);
  const totalClos = list.reduce((s, r) => s + r.closureDeduction, 0);
  const total = list.reduce((s, r) => s + r.net, 0);
  const win = trackedWindow();
  const noHire = list.filter((r) => !r.hire_date).length;
  const fullYear = list.filter((r) => r.months >= 12).length;

  document.getElementById('statTotal').textContent = formatMoney(total);
  const less = [deductAbsences ? `${formatMoney(totalAbs)} absences` : '', deductClosures ? `${formatMoney(totalClos)} closures` : ''].filter(Boolean).join(' + ');
  document.getElementById('statTotalSub').textContent = anyDeduct
    ? `${formatMoney(gross)} less ${less} · due by Dec 24, ${year}`
    : `Due on or before Dec 24, ${year}`;
  document.getElementById('absNote').textContent = [
    !deductAbsences
      ? 'Absences are not deducted.'
      : (win
        ? `Absences come from the timesheets, ${shortDate(win.from)} - ${shortDate(win.to, true)} (the weeks they were fully kept): blank or short days beyond 1 day off a week, plus any Extra Absences below. Closure days are not counted as absences. Deduction = absent days × (monthly rate ÷ 26) ÷ 12. Untick if some blanks were approved leave.`
        : 'No timesheets for this year yet, so no timesheet absences are deducted.'),
    deductClosures
      ? (data.closures.length ? `Closure days (unpaid, listed below) inside each person's period are deducted the same way: days × (monthly rate ÷ 26) ÷ 12.` : 'No closure days for this year.')
      : 'Closure days are not deducted.'
  ].join(' ');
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
      ${deductAbsences ? `<th style="text-align:right;">Absent Days</th>
      <th style="text-align:right;">Absence Deduction</th>` : ''}
      ${deductClosures ? `<th style="text-align:right;">Closure Deduction</th>` : ''}
      ${anyDeduct ? `<th style="text-align:right;">Net 13th Month</th>` : ''}
      <th class="no-print"></th>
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
      ${moneyCell(r.thirteenth, r.formula, !anyDeduct)}
      ${deductAbsences ? `<td style="text-align:right;white-space:nowrap;">${r.abs ? r.absentDays.toFixed(2) : '<span class="muted">-</span>'}${r.abs ? `<div class="muted" style="font-size:12px;">${[
        r.abs.tracked_from ? `${Number(r.abs.missed_days).toFixed(2)} missed − ${r.abs.rest_days} days off` : '',
        r.extraDays ? `+ ${r.extraDays.toFixed(2)} extra` : ''].filter(Boolean).join(' ')}</div>` : ''}</td>
      ${moneyCell(r.absenceDeduction ? -r.absenceDeduction : 0, r.absenceDeduction ? `${r.absentDays.toFixed(2)} × ${formatMoney(r.dailyRate)} ÷ 12` : '')}` : ''}
      ${deductClosures ? moneyCell(r.closureDeduction ? -r.closureDeduction : 0, r.closureDeduction ? `${r.closureDays.length} days × ${formatMoney(r.dailyRate)} ÷ 12` : '') : ''}
      ${anyDeduct ? moneyCell(r.net, '', true) : ''}
      <td class="no-print" style="text-align:right;">${r.thirteenth > 0 ? `<a class="btn btn-secondary btn-sm" href="${payslipUrl(r.username)}" target="_blank" rel="noopener">Payslip</a>` : ''}</td>
    </tr>`;
  }).join('');

  const cols = 6 + (deductAbsences ? 2 : 0) + (deductClosures ? 1 : 0) + (anyDeduct ? 1 : 0);
  document.getElementById('tmTableBody').innerHTML = list.length
    ? body + `<tr><td></td><td><strong>Total</strong></td><td></td><td></td>${moneyCell(gross, '', !anyDeduct)}${deductAbsences
      ? `<td></td>${moneyCell(-totalAbs, '', true)}` : ''}${deductClosures ? moneyCell(-totalClos, '', true) : ''}${anyDeduct ? moneyCell(total, '', true) : ''}<td class="no-print"></td></tr>`
    : `<tr><td colspan="${cols}" class="muted">No payroll employees.</td></tr>`;

  document.getElementById('printAllBtn').href = payslipUrl(null);
  renderFinalize(list);
}

// ---------------------------------------------------------------- finalize & release card

function renderFinalize(list) {
  const done = payouts.length > 0;
  document.getElementById('finalizeOpen').classList.toggle('hidden', done);
  document.getElementById('finalizeDone').classList.toggle('hidden', !done);
  document.querySelectorAll('#absChk, #closChk').forEach((el) => { el.disabled = done; });
  if (!done) return;

  const first = payouts[0];
  const total = payouts.reduce((s, p) => s + Number(p.net_amount), 0);
  const when = first.finalized_at ? new Date(first.finalized_at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  document.getElementById('fnStatus').innerHTML = `<span class="badge badge-success">Finalized</span> ${payouts.length} payslips, total <strong>${formatMoney(total)}</strong>,
    paid ${escapeHtml(first.pay_method || '')} on ${escapeHtml(shortDate(parseDate(first.pay_date), true))}.
    <span class="muted">Finalized ${escapeHtml(when)} by ${escapeHtml(first.finalized_by || '')}. Employees can see theirs in My Payslips; payslips print from the locked copies.</span>
    <div style="margin-top:6px;"><strong>Signed online: ${payouts.filter((p) => p.signed_at).length} of ${payouts.length}</strong>${payouts.some((p) => !p.signed_at)
      ? ` <span class="muted">- not yet: ${escapeHtml(payouts.filter((p) => !p.signed_at).map((p) => (p.slip && p.slip.displayName) || p.username).join(', '))}</span>` : ''}</div>`;

  const changed = list.filter((r) => r.flags.some((f) => /^Changed since|^Not in finalized/.test(f.text))).length;
  const el = document.getElementById('fnChanged');
  el.textContent = changed
    ? `${changed} employee(s) now compute differently from what was finalized (see the badges above). The locked payslips are unchanged; unfinalize and finalize again if the new amounts are right.`
    : '';
  el.classList.toggle('hidden', !changed);
}

async function finalizeYear() {
  const year = selectedYear();
  const payDate = document.getElementById('fnPayDate').value;
  const payMethod = document.getElementById('fnMethod').value;
  if (!payDate) {
    showMessage('fnMessage', 'Pick the pay date.', true);
    return;
  }
  const preparedBy = currentSession.displayName || currentSession.username;
  const list = computedList().filter((r) => r.thirteenth > 0);
  if (!list.length) {
    showMessage('fnMessage', 'Nothing to finalize.', true);
    return;
  }
  const total = list.reduce((s, r) => s + r.net, 0);
  if (!confirm(`Finalize ${list.length} payslips for ${year}, total ${formatMoney(total)}, paid ${payMethod} on ${shortDate(parseDate(payDate), true)}?\n\nThey'll be locked as shown and visible to each employee in My Payslips.`)) return;

  const btn = document.getElementById('fnFinalizeBtn');
  btn.disabled = true;
  const { data: res, error } = await supabaseClient.rpc('admin_finalize_thirteenth_month', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_year: year,
    p_pay_date: payDate,
    p_pay_method: payMethod,
    p_slips: list.map((r) => buildThirteenthSlip(r, year, { payDate, payMethod, preparedBy }))
  });
  btn.disabled = false;
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('fnMessage', error ? error.message : (result ? result.message : 'Could not finalize.'), true);
    return;
  }
  showMessage('fnMessage', result.message, false);
  await loadData();
}

async function unfinalizeYear() {
  const year = selectedYear();
  if (!confirm(`Unfinalize ${year}? The locked payslips are deleted and disappear from My Payslips until you finalize again. Only do this before paying, or to correct a mistake.`)) return;
  const { data: res, error } = await supabaseClient.rpc('admin_unfinalize_thirteenth_month', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_year: year
  });
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('fnMessage', error ? error.message : (result ? result.message : 'Could not unfinalize.'), true);
    return;
  }
  showMessage('fnMessage', result.message, false);
  await loadData();
}

function exportCsv() {
  const year = selectedYear();
  const csv = (v) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const { deductAbsences, deductClosures } = deductOpts();
  const lines = [['Employee', 'Employee No', 'Branch', 'Active', 'Pay Type', 'Hire Date', 'Monthly Rate', `Months Worked ${year}`, '13th Month',
    ...(deductAbsences ? ['Absent Days', 'Absence Deduction'] : []),
    ...(deductClosures ? ['Closure Days', 'Closure Deduction'] : []),
    'Net 13th Month', 'Notes'].join(',')];
  computedList().forEach((r) => {
    lines.push([r.display_name, r.employee_no, r.branch, r.is_active ? 'Yes' : 'No', r.pay_type, r.hire_date, r.monthly.toFixed(2), r.months.toFixed(2), r.thirteenth.toFixed(2),
      ...(deductAbsences ? [r.absentDays.toFixed(2), r.absenceDeduction.toFixed(2)] : []),
      ...(deductClosures ? [r.closureDays.length, r.closureDeduction.toFixed(2)] : []),
      r.net.toFixed(2), r.flags.map((f) => f.text).join('; ')].map(csv).join(','));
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

  const [result, paid] = await Promise.all([
    loadThirteenthMonthData(currentSession, selectedYear()),
    supabaseClient.rpc('admin_list_thirteenth_month_payouts', {
      p_admin_username: currentSession.username,
      p_admin_password: currentSession.password,
      p_year: selectedYear()
    })
  ]);
  if (!result.error && paid.error) result.error = paid.error;

  loadingEl.classList.add('hidden');
  if (result.error) {
    errorEl.textContent = result.error.code === 'PGRST202'
      ? 'This page needs sql/supabase_payroll_thirteenth_month.sql, sql/supabase_payroll_salary_changes.sql, sql/supabase_payroll_thirteenth_month_extra_absences.sql and sql/supabase_payroll_thirteenth_month_closures.sql and sql/supabase_payroll_thirteenth_month_payouts.sql to be run first.'
      : result.error.message;
    errorEl.classList.remove('hidden');
    resultsEl.classList.add('hidden');
    return;
  }

  data = result;
  payouts = paid.data || [];
  // A finalized year was locked with the deductions on - show it the same way.
  if (payouts.length) {
    document.getElementById('absChk').checked = true;
    document.getElementById('closChk').checked = true;
  }
  fillEmployeeSelect();
  render();
  renderChanges();
  renderExtras();
  renderClosures();
  resultsEl.classList.remove('hidden');
}

// ---------------------------------------------------------------- salary changes card

function fillEmployeeSelect() {
  const active = data.rows
    .filter((r) => r.is_active)
    .slice()
    .sort((a, b) => a.display_name.localeCompare(b.display_name));

  const select = document.getElementById('scEmployee');
  const current = select.value;
  select.innerHTML = '<option value="">Choose employee...</option>' + active
    .map((r) => `<option value="${escapeHtml(r.username)}">${escapeHtml(r.display_name)} (now ${formatMoney(r.pay_type === 'Hourly' ? r.daily_rate * 26 : r.monthly_salary)})</option>`)
    .join('');
  select.value = current;

  const exSelect = document.getElementById('exEmployee');
  const exCurrent = exSelect.value;
  exSelect.innerHTML = '<option value="">Choose employee...</option>' + active
    .map((r) => `<option value="${escapeHtml(r.username)}">${escapeHtml(r.display_name)}</option>`)
    .join('');
  exSelect.value = exCurrent;
}

// ---------------------------------------------------------------- extra absences card

function renderExtras() {
  const nameOf = (u) => (data.rows.find((r) => r.username === u) || {}).display_name || u;
  const list = Object.values(data.absences).filter((a) => Number(a.extra_absent_days) > 0);
  document.getElementById('exTableBody').innerHTML = list.length
    ? list.map((a) => `<tr>
        <td>${escapeHtml(nameOf(a.username))}</td>
        <td style="text-align:right;">${Number(a.extra_absent_days).toFixed(2)}</td>
        <td class="muted">${escapeHtml(a.extra_notes || '')}</td>
        <td style="text-align:right;"><button class="btn btn-secondary btn-sm" data-ex-remove="${escapeHtml(a.username)}" type="button">Remove</button></td>
      </tr>`).join('')
    : `<tr><td colspan="4" class="muted">No extra absences for ${selectedYear()} - only the timesheets are counted.</td></tr>`;
}

function showMessage(id, text, isError) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = isError ? 'error-text' : 'muted';
}

async function saveExtra(username, days, notes) {
  const { data: res, error } = await supabaseClient.rpc('admin_save_extra_absence', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_year: selectedYear(),
    p_days: days,
    p_notes: notes
  });
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('exMessage', error ? error.message : (result ? result.message : 'Could not save.'), true);
    return false;
  }
  showMessage('exMessage', result.message, false);
  await loadData();
  return true;
}

async function onSaveExtra() {
  const username = document.getElementById('exEmployee').value;
  const days = document.getElementById('exDays').value;
  if (!username || days === '' || Number(days) < 0) {
    showMessage('exMessage', 'Pick the employee and enter the absent days (0 removes them).', true);
    return;
  }
  const btn = document.getElementById('exSaveBtn');
  btn.disabled = true;
  const ok = await saveExtra(username, Number(days), document.getElementById('exNotes').value);
  btn.disabled = false;
  if (ok) ['exDays', 'exNotes'].forEach((id) => { document.getElementById(id).value = ''; });
}

// ---------------------------------------------------------------- closure days card

function renderClosures() {
  document.getElementById('clTableBody').innerHTML = data.closures.length
    ? data.closures.map((c) => `<tr>
        <td>${escapeHtml(c.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}</td>
        <td class="muted">${escapeHtml(c.notes)}</td>
        <td style="text-align:right;"><button class="btn btn-secondary btn-sm" data-cl-remove="${escapeHtml(c.key)}" type="button">Remove</button></td>
      </tr>`).join('')
    : `<tr><td colspan="3" class="muted">No closure days for ${selectedYear()}.</td></tr>`;
}

async function saveClosure(dateKey, notes, remove) {
  const { data: res, error } = await supabaseClient.rpc('admin_save_payroll_closure', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_date: dateKey,
    p_notes: notes,
    p_remove: remove
  });
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('clMessage', error ? error.message : (result ? result.message : 'Could not save.'), true);
    return false;
  }
  showMessage('clMessage', result.message, false);
  await loadData();
  return true;
}

async function onSaveClosure() {
  const dateKey = document.getElementById('clDate').value;
  if (!dateKey) {
    showMessage('clMessage', 'Pick the closure date.', true);
    return;
  }
  const btn = document.getElementById('clSaveBtn');
  btn.disabled = true;
  const ok = await saveClosure(dateKey, document.getElementById('clNotes').value, false);
  btn.disabled = false;
  if (ok) ['clDate', 'clNotes'].forEach((id) => { document.getElementById(id).value = ''; });
}

// ---------------------------------------------------------------- salary changes card (list)

function renderChanges() {
  const body = document.getElementById('scTableBody');
  body.innerHTML = data.salaryChanges.length
    ? data.salaryChanges.map((c) => `<tr>
        <td>${escapeHtml(c.display_name)}</td>
        <td>${escapeHtml(shortDate(parseDate(c.effective_from), true))}</td>
        <td style="text-align:right;">${formatMoney(c.previous_monthly_salary)}</td>
        <td style="text-align:right;">${formatMoney(c.current_monthly_salary)}</td>
        <td class="muted">${escapeHtml(c.notes || '')}</td>
        <td style="text-align:right;"><button class="btn btn-secondary btn-sm" data-delete="${escapeHtml(c.change_id)}" type="button">Remove</button></td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">No salary changes - everyone is counted at the salary on file all year.</td></tr>';
}

async function saveChange() {
  const username = document.getElementById('scEmployee').value;
  const effectiveFrom = document.getElementById('scDate').value;
  const previous = document.getElementById('scPrevious').value;
  if (!username || !effectiveFrom || previous === '') {
    showMessage('scMessage', 'Pick the employee, the date the new salary started, and the salary before it.', true);
    return;
  }
  const btn = document.getElementById('scSaveBtn');
  btn.disabled = true;
  const { data: res, error } = await supabaseClient.rpc('admin_save_salary_change', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_username: username,
    p_effective_from: effectiveFrom,
    p_previous_monthly_salary: Number(previous),
    p_notes: document.getElementById('scNotes').value
  });
  btn.disabled = false;
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('scMessage', error ? error.message : (result ? result.message : 'Could not save.'), true);
    return;
  }
  ['scDate', 'scPrevious', 'scNotes'].forEach((id) => { document.getElementById(id).value = ''; });
  showMessage('scMessage', 'Saved.', false);
  await loadData();
}

async function deleteChange(changeId) {
  if (!confirm('Remove this salary change?')) return;
  const { data: res, error } = await supabaseClient.rpc('admin_delete_salary_change', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password,
    p_change_id: changeId
  });
  const result = res && res[0];
  if (error || !result || !result.success) {
    showMessage('scMessage', error ? error.message : (result ? result.message : 'Could not remove.'), true);
    return;
  }
  showMessage('scMessage', 'Removed.', false);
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
  document.getElementById('closChk').addEventListener('change', render);
  document.getElementById('exSaveBtn').addEventListener('click', onSaveExtra);
  document.getElementById('exTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ex-remove]');
    if (btn && confirm('Remove these extra absent days?')) saveExtra(btn.dataset.exRemove, 0, '');
  });
  document.getElementById('clSaveBtn').addEventListener('click', onSaveClosure);
  document.getElementById('clTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cl-remove]');
    if (btn && confirm('Remove this closure day?')) saveClosure(btn.dataset.clRemove, '', true);
  });
  document.getElementById('exportBtn').addEventListener('click', exportCsv);
  document.getElementById('fnFinalizeBtn').addEventListener('click', finalizeYear);
  document.getElementById('fnUnfinalizeBtn').addEventListener('click', unfinalizeYear);
  document.getElementById('scSaveBtn').addEventListener('click', saveChange);
  document.getElementById('scTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-delete]');
    if (btn) deleteChange(btn.dataset.delete);
  });

  await loadData();
})();
