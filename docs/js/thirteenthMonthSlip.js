// 13th month payslip renderer, shared by:
//   thirteenth-month-payslip.html (admin printing, js/thirteenthMonthPayslip.js) and
//   my-payslip-print.html?tm=<payout id> (employee's own copy from My Payslips, js/myPayslipPrint.js).
// Self-contained (own helpers, tm-prefixed) so my-payslip-print.html doesn't need the calc file.
//
// A "slip" is a plain object - the same thing that's saved in PayrollThirteenthMonthPayouts.Slip when
// the year is finalized (sql/supabase_payroll_thirteenth_month_payouts.sql), so a finalized slip prints
// exactly as it was when finalized. buildThirteenthSlip() makes one from a computeThirteenth() row.

function tmSlipMoney(value) {
  const amount = Number(value) || 0;
  return (amount < 0 ? '-' : '') + '₱' + Math.abs(amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function tmSlipEsc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function tmSlipDate(key, style) {
  if (!key) return '';
  const d = new Date(String(key).slice(0, 10) + 'T00:00:00');
  const opts = style === 'long' ? { month: 'long', day: 'numeric', year: 'numeric' }
    : style === 'year' ? { month: 'short', day: 'numeric', year: 'numeric' }
      : { month: 'short', day: 'numeric' };
  return d.toLocaleDateString('en-US', opts);
}

function tmSlipKey(date) {
  if (!date) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// r = computeThirteenth() result (js/thirteenthMonthCalc.js).
function buildThirteenthSlip(r, year, extra) {
  const round2 = (v) => Math.round(v * 100) / 100;
  const tracked = !!(r.abs && r.abs.tracked_from);
  return {
    version: 1,
    year,
    username: r.username,
    displayName: r.display_name,
    employeeNo: r.employee_no || null,
    branch: r.branch || null,
    payCycle: r.pay_cycle || null,
    payType: r.pay_type,
    dailyRateOnFile: Number(r.daily_rate) || 0,
    hireDate: r.hire_date || null,
    coverageFrom: tmSlipKey(r.from),
    coverageTo: tmSlipKey(r.to),
    months: r.months,
    monthlyRate: r.monthly,
    dailyRate: round2(r.dailyRate),
    segments: r.segments.map((s) => ({ rate: s.rate, from: tmSlipKey(s.from), to: tmSlipKey(s.to), months: round2(s.months), amount: round2(s.rate * s.months) })),
    basicTotal: round2(r.segments.reduce((t, s) => t + s.rate * s.months, 0)),
    thirteenth: r.thirteenth,
    absentDays: r.absenceDeduction ? r.absentDays : 0,
    timesheetAbsentDays: r.absenceDeduction && tracked ? round2(r.absentDays - r.extraDays) : 0,
    extraAbsentDays: r.absenceDeduction ? r.extraDays : 0,
    absenceDeduction: r.absenceDeduction,
    closureDates: r.closureDeduction ? r.closureDays.map((c) => c.key || tmSlipKey(c.date)) : [],
    closureDeduction: r.closureDeduction,
    net: r.net,
    payDate: extra.payDate || null,
    payMethod: extra.payMethod || null,
    preparedBy: extra.preparedBy || null
  };
}

function ensureThirteenthSlipStyle() {
  if (document.getElementById('tmSlipStyle')) return;
  const style = document.createElement('style');
  style.id = 'tmSlipStyle';
  style.textContent = `
    .tm-slip h2 { margin: 12px 0 4px; }
    .tm-slip .form-grid { margin: 12px 0; }
    .tm-slip td.num, .tm-slip th.num { text-align: right; white-space: nowrap; }
    .tm-slip tr.tm-total td { border-top: 2px solid var(--text-main); font-weight: 700; font-size: 16px; }
    .tm-slip tr.tm-sub td { font-weight: 600; }
    .tm-slip .tm-note { font-size: 12px; margin-top: 8px; }
    .tm-slip .tm-draft { color: var(--danger, #b42318); font-weight: 700; }
    .tm-sign-date { margin-top: 18px; font-size: 13px; color: var(--neutral, #555); }
    .tm-sign-date span { display: inline-block; min-width: 140px; border-bottom: 1px solid var(--neutral, #333); margin-left: 6px; }
    .tm-sig-img { display: block; height: 56px; max-width: 220px; margin: 0 auto -6px; object-fit: contain; }
    .tm-sig-note { font-size: 11px; margin-top: 4px; }
    @media print { .tm-slip .print-signature-row { margin-top: 40px; } }
  `;
  document.head.appendChild(style);
}

// When the employee signed online (sql/supabase_payroll_thirteenth_month_signatures.sql), print their signature and
// the date/time on the Received By line.
function tmSignedAtText(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', { timeZone: 'Asia/Manila', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// opts: { letterheadHtml, draft, payDateText (overrides slip.payDate, for drafts), signatureImage, signedAt }
function thirteenthSlipHtml(s, opts) {
  ensureThirteenthSlipStyle();
  const o = opts || {};
  const cycle = s.payCycle === 'SemiMonthly' ? 'Semi-Monthly' : (s.payCycle || '');
  const rateNote = s.payType === 'Hourly' ? ` (${tmSlipMoney(s.dailyRateOnFile)}/day × 26)` : '';
  const payDate = o.payDateText !== undefined ? o.payDateText : tmSlipDate(s.payDate, 'long');
  const signed = !!(o.signatureImage && o.signedAt && String(o.signatureImage).startsWith('data:image/png;base64,'));

  const segRows = (s.segments || []).map((g) => `
    <tr>
      <td>Basic pay ${tmSlipEsc(tmSlipDate(g.from))} - ${tmSlipEsc(tmSlipDate(g.to, 'year'))}</td>
      <td>${tmSlipMoney(g.rate)}/month${s.segments.length === 1 ? tmSlipEsc(rateNote) : ''} × ${Number(g.months).toFixed(2)} months</td>
      <td class="num">${tmSlipMoney(g.amount)}</td>
    </tr>`).join('');

  const absDetail = [s.timesheetAbsentDays ? `${Number(s.timesheetAbsentDays).toFixed(2)} from timesheets` : '',
    s.extraAbsentDays ? `${Number(s.extraAbsentDays).toFixed(2)} other` : ''].filter(Boolean).join(' + ');
  const absRow = s.absenceDeduction ? `
    <tr>
      <td>Less: absences</td>
      <td>${Number(s.absentDays).toFixed(2)} days × ${tmSlipMoney(s.dailyRate)} ÷ 12${absDetail ? `<div class="muted" style="font-size:12px;">${tmSlipEsc(absDetail)}</div>` : ''}</td>
      <td class="num">-${tmSlipMoney(s.absenceDeduction)}</td>
    </tr>` : '';
  const closRow = s.closureDeduction ? `
    <tr>
      <td>Less: store closure days (not worked)</td>
      <td>${s.closureDates.length} days × ${tmSlipMoney(s.dailyRate)} ÷ 12
        <div class="muted" style="font-size:12px;">${tmSlipEsc(s.closureDates.map((k) => tmSlipDate(k)).join(', '))}</div></td>
      <td class="num">-${tmSlipMoney(s.closureDeduction)}</td>
    </tr>` : '';

  return `
    <div class="print-page tm-slip">
      ${o.letterheadHtml || ''}
      <h2>13th Month Pay Slip - ${tmSlipEsc(s.year)}${o.draft ? ' <span class="tm-draft">(DRAFT - not finalized)</span>' : ''}</h2>
      <div class="form-grid">
        <div class="form-row"><label>Employee</label><span><strong>${tmSlipEsc(s.displayName)}</strong></span></div>
        <div class="form-row"><label>Employee No.</label><span>${tmSlipEsc(s.employeeNo || '-')}</span></div>
        <div class="form-row"><label>Date Signed</label><span>${s.hireDate ? tmSlipEsc(tmSlipDate(s.hireDate, 'long')) : '<span class="muted">Not on file</span>'}</span></div>
        <div class="form-row"><label>Coverage</label><span>${s.coverageTo ? `${tmSlipEsc(tmSlipDate(s.coverageFrom, 'long'))} - ${tmSlipEsc(tmSlipDate(s.coverageTo, 'long'))} (${Number(s.months).toFixed(2)} months)` : '-'}</span></div>
        <div class="form-row"><label>Branch / Pay Cycle</label><span>${tmSlipEsc([s.branch, cycle].filter(Boolean).join(' · ') || '-')}</span></div>
        <div class="form-row"><label>Pay Date</label><span data-pay-date>${tmSlipEsc(payDate) || '________________'}</span></div>
        ${s.payMethod ? `<div class="form-row"><label>Paid Via</label><span>${tmSlipEsc(s.payMethod)}</span></div>` : ''}
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Description</th><th>Computation</th><th class="num">Amount</th></tr>
          </thead>
          <tbody>
            ${segRows}
            <tr class="tm-sub">
              <td>13th month pay</td>
              <td>${tmSlipMoney(s.basicTotal)} total basic pay ÷ 12</td>
              <td class="num">${tmSlipMoney(s.thirteenth)}</td>
            </tr>
            ${absRow}
            ${closRow}
            <tr class="tm-total">
              <td colspan="2">Net 13th Month Pay</td>
              <td class="num">${tmSlipMoney(s.net)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted tm-note">13th month pay is computed per PD 851 as total basic pay earned for the period covered, based on actual days
        rendered (worked), ÷ 12. Days not worked (absences and store closure days) are not part of basic pay. Overtime, holiday pay, premiums
        and allowances are not included. Daily rate = monthly rate ÷ 26. Tax-exempt up to ₱90,000 together with other benefits; not subject
        to SSS, PhilHealth or Pag-IBIG.</p>

      <div class="print-signature-row">
        <div class="print-signature-block">
          <div class="print-signature-name">${tmSlipEsc(s.preparedBy || o.preparedBy || '')}</div>
          <div class="print-signature-line"></div>
          <div class="print-signature-label">Prepared By</div>
          <div class="tm-sign-date">Date:<span></span></div>
        </div>
        <div class="print-signature-block">
          ${signed ? `<img class="tm-sig-img" src="${tmSlipEsc(o.signatureImage)}" alt="Signature">` : ''}
          <div class="print-signature-name">${tmSlipEsc(s.displayName)}</div>
          <div class="print-signature-line"></div>
          <div class="print-signature-label">Received By (Employee Signature)</div>
          <div class="tm-sign-date">Date:<span>${signed ? tmSlipEsc(tmSignedAtText(o.signedAt)) : ''}</span></div>
          ${signed ? '<div class="muted tm-sig-note">Signed online by the employee in the RSPetStop portal</div>' : ''}
        </div>
      </div>
    </div>`;
}
