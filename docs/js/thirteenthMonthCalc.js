// 13th Month Pay calculation, shared by the 13th Month Pay page (js/thirteenthMonth.js) and the
// printable 13th month payslip (js/thirteenthMonthPayslip.js), so both always show the same amount.
//
// 13th month = monthly rate x months worked in the year / 12
//   monthly rate  = MonthlySalary (Hourly staff: DailyRate x 26)
//   months worked = max(HireDate, Jan 1) -> Dec 31, part months counted by days
//                   (Apr 10 - Dec 31 = 21/30 + 8 = 8.7). Inactive staff stop at their last
//                   finalized pay run's PeriodEnd (from the Payroll Ledger).
// Mid-year raises split the year at each PayrollSalaryChanges row (sql/supabase_payroll_salary_changes.sql).
// Absences: admin_get_thirteenth_month_absences (timesheets + Extra Absences), deducted at
//   absent days x (monthly rate / 26) / 12.
// Closure days: PayrollClosureDays (sql/supabase_payroll_thirteenth_month_closures.sql), unpaid
//   store closures inside the employee's period, deducted at the same daily rate. The absences RPC
//   skips those dates so a blank timesheet on a closure day isn't deducted twice.

function formatMoney(value) {
  const amount = Number(value) || 0;
  return (amount < 0 ? '-' : '') + '₱' + Math.abs(amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function parseDate(key) {
  return key ? new Date(String(key).slice(0, 10) + 'T00:00:00') : null;
}

function shortDate(date, withYear) {
  return date ? date.toLocaleDateString('en-US', withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' }) : '';
}

function manilaToday() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m, d] = parts.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function round2(value) {
  return Math.round(value * 100) / 100;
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

// Everything both pages need for a year, in one round trip.
// Returns { rows, salaryChanges, absences: {username: row}, closures: [{date, notes}], error }.
async function loadThirteenthMonthData(session, year) {
  const auth = { p_admin_username: session.username, p_admin_password: session.password };
  const [main, changes, abs, clos] = await Promise.all([
    supabaseClient.rpc('admin_get_thirteenth_month', { ...auth, p_year: year }),
    supabaseClient.rpc('admin_list_salary_changes', auth),
    supabaseClient.rpc('admin_get_thirteenth_month_absences', { ...auth, p_year: year }),
    supabaseClient.rpc('admin_list_payroll_closures', { ...auth, p_year: year })
  ]);
  const error = main.error || changes.error || abs.error || clos.error;
  if (error) return { error };

  const absences = {};
  (abs.data || []).forEach((a) => { absences[a.username] = a; });
  return {
    rows: main.data || [],
    salaryChanges: changes.data || [],
    absences,
    closures: (clos.data || []).map((c) => ({ date: parseDate(c.closure_date), key: c.closure_date, notes: c.notes || '' }))
  };
}

// r = a row from admin_get_thirteenth_month. opts = { deductAbsences, deductClosures }.
function computeThirteenth(r, year, data, opts) {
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
  if (r.outside_payroll) flags.push({ cls: 'badge-neutral', text: 'Paid outside payroll' });
  if (r.no_closure_deduction) flags.push({ cls: 'badge-neutral', text: 'No closure deduction' });
  if (!monthly) flags.push({ cls: 'badge-danger', text: 'No salary on file' });

  // Split the period at each salary change: before a change's date the employee earned its
  // PreviousMonthlySalary; after the last change, the salary on file.
  const changes = (data.salaryChanges || [])
    .filter((c) => c.username === r.username)
    .map((c) => ({ date: parseDate(c.effective_from), previous: Number(c.previous_monthly_salary) || 0 }))
    .sort((a, b) => a.date - b.date);
  const segments = [];
  if (to) {
    let segStart = from;
    changes.forEach((c) => {
      if (c.date <= segStart || c.date > to) return;
      const segEnd = new Date(c.date.getFullYear(), c.date.getMonth(), c.date.getDate() - 1);
      segments.push({ rate: c.previous, from: segStart, to: segEnd, months: monthsBetween(segStart, segEnd) });
      segStart = c.date;
    });
    // A change before the period starts doesn't matter; one after it ends means the whole period was at the old rate.
    const later = changes.find((c) => c.date > to);
    segments.push({ rate: later ? later.previous : monthly, from: segStart, to, months: monthsBetween(segStart, to) });
  }
  const used = segments.filter((s) => s.months > 0);
  const months = round2(used.reduce((s, x) => s + x.months, 0));
  const basic = used.reduce((s, x) => s + x.rate * x.months, 0);
  if (used.length > 1) flags.push({ cls: 'badge-primary', text: 'Salary changed' });

  const thirteenth = round2(basic / 12);
  const dailyRate = monthly / 26;

  const abs = (data.absences || {})[r.username];
  const extraDays = abs ? Number(abs.extra_absent_days) || 0 : 0;
  const absentDays = (abs ? Number(abs.absent_days) || 0 : 0) + extraDays;
  const absenceDeduction = opts.deductAbsences ? Math.min(thirteenth, round2(absentDays * dailyRate / 12)) : 0;

  // PayrollThirteenthMonthSettings.NoClosureDeduction (sql/supabase_payroll_thirteenth_month_outside_payroll.sql):
  // staff who don't work at the store (e.g. Chang) aren't affected by store closures.
  const closureDays = to && !r.no_closure_deduction ? (data.closures || []).filter((c) => c.date >= from && c.date <= to) : [];
  const closureDeduction = opts.deductClosures
    ? Math.min(round2(thirteenth - absenceDeduction), round2(closureDays.length * dailyRate / 12))
    : 0;

  const deduction = round2(absenceDeduction + closureDeduction);
  return {
    ...r,
    monthly, dailyRate, months, flags, segments: used, from, to: months ? to : null,
    abs, absentDays, extraDays, absenceDeduction,
    closureDays, closureDeduction,
    deduction,
    net: round2(thirteenth - deduction),
    periodLabel: months ? `${shortDate(from)} - ${shortDate(to)}` : '',
    formula: used.length ? used.map((s) => `${formatMoney(s.rate)} × ${s.months.toFixed(2)}`).join(' + ') + ' ÷ 12' : '',
    thirteenth
  };
}
