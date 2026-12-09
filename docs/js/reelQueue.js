// Reel Queue page (super users only) - Facebook Reels published automatically by the GitHub Action
// .github/workflows/publish-reel.yml through the facebook-page-post Edge Function
// (queue_reel / post_reel / reel_status). Data: admin_reel_queue_list (sql/supabase_reel_queue.sql).
// Stats column: admin_reel_stats_list (sql/supabase_reel_stats.sql) - the latest numbers the nightly
// reel-stats Action read from Facebook, per Page.
let currentSession = null;
let queueRows = [];
let statsByReel = new Map();   // queue_id -> [stats rows, one per Page]
let loadGeneration = 0;

const PAGE_LABELS = { gma: 'GMA', rspetstop: 'RS Pet Stop', both: 'Both' };
const STATUS_BADGES = {
  queued: 'badge-neutral',
  publishing: 'badge-warning',
  scheduled: 'badge-primary',
  published: 'badge-success',
  failed: 'badge-danger'
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function when(value) {
  return value ? new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function pageLinks(row) {
  const links = (row.pages || []).map((p) => {
    const label = PAGE_LABELS[p.page] || p.page;
    const parts = [];
    if (p.url) parts.push(`<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${escapeHtml(label)} Reel</a>`);
    else if (p.claimed_at && !p.posted_at) parts.push(`${escapeHtml(label)}: posting...`);
    else parts.push(`<span class="muted">${escapeHtml(label)}: not posted</span>`);
    if (p.cover_set === false) parts.push('<span class="muted">(cover not set)</span>');
    if (p.error) parts.push(`<div class="error-text">${escapeHtml(p.error)}</div>`);
    return `<div>${parts.join(' ')}</div>`;
  });
  return links.join('') || '<span class="muted">-</span>';
}

function statsCell(queueId) {
  const rows = statsByReel.get(queueId) || [];
  if (!rows.length) return '<span class="muted">-</span>';
  const n = (v) => (v === null || v === undefined ? '-' : Number(v).toLocaleString('en-PH'));
  const pct = (v) => (v === null || v === undefined ? '-' : `${Math.round(Number(v) * 100)}%`);
  const secs = (v) => (v === null || v === undefined ? '-' : `${Number(v).toFixed(1)}s`);
  return rows.map((s) => {
    const newPlays = s.plays != null && s.plays_prev_day != null ? ` (+${Math.max(0, s.plays - s.plays_prev_day)})` : '';
    const watching = [s.watching_3s, s.watching_10s, s.watching_end].some((v) => v != null)
      ? `<div>Watching 3s ${pct(s.watching_3s)} · 10s ${pct(s.watching_10s)} · end ${pct(s.watching_end)}</div>` : '';
    return `<div style="margin-bottom:6px;">
        <strong>${escapeHtml(PAGE_LABELS[s.page] || s.page)}</strong>: ${n(s.plays)} plays${newPlays} · reach ${n(s.reach)}
        <div>Avg watch ${secs(s.avg_watch_seconds)}${s.video_seconds != null ? ` of ${secs(s.video_seconds)}` : ''}</div>
        ${watching}
        <div>${n(s.reactions)} reactions · ${n(s.comments)} comments · ${n(s.shares)} shares · ${n(s.follows)} follows</div>
        <div class="muted">Read ${escapeHtml(s.stat_date)}</div>
      </div>`;
  }).join('');
}

function render() {
  const filter = document.getElementById('statusFilter').value;
  const rows = queueRows.filter((r) => !filter || r.status === filter);
  document.getElementById('countNote').textContent = `${rows.length} of ${queueRows.length} reel${queueRows.length === 1 ? '' : 's'}`;
  const tbody = document.getElementById('queueTableBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="muted">No reels yet. Push a folder to marketing/reels/outbox/ to add one.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((r) => {
    const caption = String(r.caption || '');
    const short = caption.length > 120 ? `${caption.slice(0, 120)}...` : caption;
    const goesOut = r.scheduled_at ? `Scheduled<br>${escapeHtml(when(r.scheduled_at))}` : 'Right away';
    const canCheck = (r.pages || []).some((p) => p.video_id);
    return `
      <tr>
        <td>${r.queue_id}</td>
        <td>${escapeHtml(when(r.created_at))}<div class="muted">${escapeHtml(r.created_by || '')}</div></td>
        <td>${escapeHtml(r.folder)}${r.commit ? `<div class="muted">${escapeHtml(String(r.commit).slice(0, 7))}</div>` : ''}</td>
        <td>${escapeHtml(PAGE_LABELS[r.page] || r.page)}</td>
        <td title="${escapeHtml(caption)}" style="max-width:320px; white-space:pre-wrap;">${escapeHtml(short)}</td>
        <td>${goesOut}</td>
        <td><span class="badge ${STATUS_BADGES[r.status] || ''}">${escapeHtml(r.status)}</span>
          ${r.published_at ? `<div class="muted">${escapeHtml(when(r.published_at))}</div>` : ''}</td>
        <td>${pageLinks(r)}</td>
        <td style="min-width:240px;">${statsCell(r.queue_id)}</td>
        <td>${canCheck ? `<button class="btn btn-secondary btn-sm" type="button" data-check="${r.queue_id}">Check</button>` : ''}</td>
      </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-check]').forEach((btn) => {
    btn.addEventListener('click', () => checkReel(Number(btn.getAttribute('data-check')), btn));
  });
}

async function loadQueue() {
  const errorBox = document.getElementById('loadError');
  errorBox.classList.add('hidden');
  const thisGeneration = ++loadGeneration;
  const creds = { p_admin_username: currentSession.username, p_admin_password: currentSession.password };
  // Both at once; stats are optional (the list still shows if the stats SQL isn't there yet).
  const [{ data, error }, stats] = await Promise.all([
    supabaseClient.rpc('admin_reel_queue_list', creds),
    supabaseClient.rpc('admin_reel_stats_list', creds)
  ]);
  if (thisGeneration !== loadGeneration) return;
  if (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('hidden');
    return;
  }
  queueRows = Array.isArray(data) ? data : [];
  statsByReel = new Map();
  for (const s of (Array.isArray(stats.data) ? stats.data : [])) {
    if (!statsByReel.has(s.queue_id)) statsByReel.set(s.queue_id, []);
    statsByReel.get(s.queue_id).push(s);
  }
  for (const list of statsByReel.values()) list.sort((a, b) => String(a.page).localeCompare(String(b.page)));
  render();
}

// Asks Facebook for the reel's current status (reel_status) and reloads the list.
async function checkReel(queueId, btn) {
  btn.disabled = true;
  btn.textContent = 'Checking...';
  try {
    const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/facebook-page-post`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`,
        'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY
      },
      body: JSON.stringify({
        admin_username: currentSession.username,
        admin_password: currentSession.password,
        action: 'reel_status',
        queue_id: queueId
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
    const summary = (result.results || []).map((r) =>
      `${PAGE_LABELS[r.page] || r.page}: ${r.error ? `ERROR - ${r.error}` : `${r.publish_status || r.video_status || 'not posted'}`}`).join('\n');
    window.alert(`Reel #${queueId}\n${summary}`);
  } catch (err) {
    window.alert(`Check failed: ${err.message}`);
  }
  await loadQueue();
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Reel Queue');

  if (!session.isSuperUser) {
    document.getElementById('notAuthorizedBox').classList.remove('hidden');
    return;
  }
  if (!session.password) {
    document.getElementById('unlockBox').classList.remove('hidden');
    document.getElementById('unlockError').textContent = 'Please log out and log back in to view the Reel Queue.';
    document.getElementById('unlockBtn').addEventListener('click', logout);
    return;
  }

  document.getElementById('setupContent').classList.remove('hidden');
  document.getElementById('statusFilter').addEventListener('change', render);
  document.getElementById('refreshBtn').addEventListener('click', loadQueue);
  await loadQueue();
})();
