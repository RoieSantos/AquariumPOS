// Printable 13th month payslip - per "build the 13th month payslip with signed date" (Roie,
// 2026-12-16). Opened from the 13th Month Pay page (thirteenth-month.html): ?u=<username> prints one
// employee, no u prints everyone (one per page). ?year=, ?abs=0, ?clos=0 and ?inactive=1 carry over
// the page's year and checkboxes.
//
// Once the year is finalized (PayrollThirteenthMonthPayouts, sql/supabase_payroll_thirteenth_month_payouts.sql)
// the slips print from those locked copies - what was paid - and the URL's checkboxes are ignored.
// Before that they're computed live (computeThirteenth, js/thirteenthMonthCalc.js) and marked DRAFT.
// Rendering: js/thirteenthMonthSlip.js (shared with the employee's copy in My Payslips).
// Super User only, like the page (the RPCs enforce it).
let currentSession = null;
let slips = [];
let isDraft = true;
let letterheadHtml = '';

function draftPayDateText() {
  const value = document.getElementById('payDate').value;
  return value ? tmSlipDate(value, 'long') : '';
}

function render() {
  const payDateText = isDraft ? draftPayDateText() : undefined;
  document.getElementById('slips').innerHTML = slips.length
    ? slips.map((s) => thirteenthSlipHtml(s, { letterheadHtml, draft: isDraft, payDateText, preparedBy: currentSession.displayName || currentSession.username, signatureImage: s._signatureImage, signedAt: s._signedAt })).join('')
    : '<p class="muted">No 13th month pay to print.</p>';
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('13th Month Pay');

  const loadingEl = document.getElementById('slipLoading');
  const errorEl = document.getElementById('slipError');
  const fail = (text) => {
    loadingEl.classList.add('hidden');
    errorEl.textContent = text;
    errorEl.classList.remove('hidden');
  };

  if (!session.isSuperUser) {
    fail('Only a Super User can print 13th month payslips.');
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const year = Number(params.get('year')) || manilaToday().getFullYear();
  const username = params.get('u');

  const [payouts] = await Promise.all([
    supabaseClient.rpc('admin_list_thirteenth_month_payouts', {
      p_admin_username: session.username,
      p_admin_password: session.password,
      p_year: year
    }),
    renderCompanyLetterhead('hiddenLetterhead')
  ]);
  letterheadHtml = document.getElementById('hiddenLetterhead').innerHTML;
  if (payouts.error) {
    fail(payouts.error.code === 'PGRST202' ? 'Run sql/supabase_payroll_thirteenth_month_payouts.sql first.' : payouts.error.message);
    return;
  }

  if ((payouts.data || []).length) {
    isDraft = false;
    slips = payouts.data
      .filter((p) => !username || p.username === username)
      .map((p) => ({ ...p.slip, payDate: p.pay_date, payMethod: p.pay_method, _signatureImage: p.signature_image, _signedAt: p.signed_at }));
  } else {
    const data = await loadThirteenthMonthData(session, year);
    if (data.error) {
      fail(data.error.message);
      return;
    }
    const opts = { deductAbsences: params.get('abs') !== '0', deductClosures: params.get('clos') !== '0' };
    const preparedBy = session.displayName || session.username;
    slips = data.rows
      .filter((r) => (username ? r.username === username : (r.is_active || params.get('inactive') === '1')))
      .map((r) => computeThirteenth(r, year, data, opts))
      .filter((r) => r.thirteenth > 0)
      .map((r) => buildThirteenthSlip(r, year, { preparedBy }));
  }
  slips.sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));

  loadingEl.classList.add('hidden');
  document.getElementById('payDateGroup').classList.toggle('hidden', !isDraft);
  document.title = username && slips[0]
    ? `13th Month Payslip ${year} - ${slips[0].displayName}`
    : `13th Month Payslips ${year}`;
  render();

  document.getElementById('payDate').addEventListener('input', () => {
    const text = draftPayDateText() || '________________';
    document.querySelectorAll('[data-pay-date]').forEach((el) => { el.textContent = text; });
  });
  document.getElementById('printBtn').addEventListener('click', () => window.print());
})();
