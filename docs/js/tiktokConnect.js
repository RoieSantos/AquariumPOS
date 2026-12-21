// Connect TikTok page (super users) - links the RS Pet Stop TikTok account for auto-posting.
// Status: admin_tiktok_account_status (sql/supabase_tiktok_auth.sql). Connect / Test / Disconnect:
// the tiktok-auth Edge Function. Connect sends the browser to TikTok's login; TikTok sends it back to
// tiktok-auth, which saves the tokens and returns here with ?tiktok=connected or ?tiktok_error=...
let currentSession = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function when(value) {
  return value ? new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '-';
}

function showResult(message, isError) {
  const box = document.getElementById('resultBox');
  box.className = isError ? 'error-text' : 'success-text';
  box.textContent = message;
}

async function callFunction(fn, action, extra) {
  const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/${fn}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`,
      'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY
    },
    body: JSON.stringify({
      admin_username: currentSession.username,
      admin_password: currentSession.password,
      action,
      ...(extra || {})
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

const callAuth = (action) => callFunction('tiktok-auth', action);
const callPost = (action, extra) => callFunction('tiktok-post', action, extra);
const creds = () => ({ p_admin_username: currentSession.username, p_admin_password: currentSession.password });

// ---- Auto-posting settings (sql/supabase_tiktok_post_queue.sql) ----
async function loadSettings() {
  const { data, error } = await supabaseClient.rpc('admin_tiktok_settings_get', creds());
  const note = document.getElementById('settingsNote');
  if (error) {
    note.innerHTML = `<span class="error-text">${escapeHtml(error.message)}</span>`;
    return;
  }
  const s = data || {};
  document.getElementById('setEnabled').checked = Boolean(s.enabled);
  document.getElementById('setReels').checked = Boolean(s.post_reels);
  document.getElementById('setShip').checked = Boolean(s.post_ship);
  document.getElementById('setDelivery').checked = Boolean(s.post_delivery);
  document.getElementById('setNewArrivals').checked = s.post_new_arrivals !== false;
  document.getElementById('setQuickPost').checked = s.post_quick_post !== false;
  document.getElementById('setMode').value = s.post_mode || 'direct';
  document.getElementById('setPrivacy').value = s.privacy_level || 'SELF_ONLY';
  document.getElementById('setDailyLimit').value = s.daily_limit || 10;
  note.textContent = s.updated_by ? `Last saved ${when(s.updated_at)} by ${s.updated_by}.` : '';
}

async function saveSettings() {
  const limit = Math.max(1, Math.min(50, Number(document.getElementById('setDailyLimit').value) || 10));
  const { error } = await supabaseClient.rpc('admin_tiktok_settings_save', {
    ...creds(),
    p_enabled: document.getElementById('setEnabled').checked,
    p_post_mode: document.getElementById('setMode').value,
    p_privacy_level: document.getElementById('setPrivacy').value,
    p_post_reels: document.getElementById('setReels').checked,
    p_post_ship: document.getElementById('setShip').checked,
    p_post_delivery: document.getElementById('setDelivery').checked,
    p_daily_limit: limit,
    p_post_new_arrivals: document.getElementById('setNewArrivals').checked,
    p_post_quick_post: document.getElementById('setQuickPost').checked
  });
  if (error) showResult(`Save failed: ${error.message}`, true);
  else showResult('TikTok settings saved.', false);
  await loadSettings();
}

async function runAction(btn, label, fn) {
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    showResult(err.message, true);
  }
  btn.disabled = false;
  btn.textContent = old;
  await loadQueue();
}

function summarizeDispatch(r) {
  const parts = [];
  for (const s of r.started || []) parts.push(`#${s.post_id}: ${s.status}${s.error ? ` - ${s.error}` : ''}`);
  for (const c of r.checked || []) parts.push(`#${c.post_id}: ${c.status}${c.error ? ` - ${c.error}` : ''}`);
  if (r.error) parts.push(r.error);
  return parts.join(' · ') || 'Nothing due right now.';
}

// ---- Queue ----
const QUEUE_BADGES = {
  queued: 'badge-neutral', posting: 'badge-warning', processing: 'badge-warning',
  published: 'badge-success', inbox: 'badge-primary', failed: 'badge-danger', skipped: 'badge-neutral'
};
const QUEUE_STATUS_TEXT = {
  queued: 'Waiting', posting: 'Sending', processing: 'TikTok processing', published: 'Posted',
  inbox: 'In TikTok inbox (draft)', failed: 'Failed', skipped: 'Skipped'
};

async function loadQueue() {
  const errBox = document.getElementById('queueError');
  errBox.classList.add('hidden');
  const { data, error } = await supabaseClient.rpc('admin_tiktok_queue_list', creds());
  const tbody = document.getElementById('queueBody');
  if (error) {
    errBox.textContent = error.message;
    errBox.classList.remove('hidden');
    return;
  }
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">Nothing queued yet.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((r) => {
    const cap = String(r.caption || '');
    const short = cap.length > 100 ? `${cap.slice(0, 100)}...` : cap;
    const privacy = r.post_mode === 'draft' ? 'draft' : r.post_mode === 'business' ? 'public (Business)' : (r.privacy_level === 'SELF_ONLY' ? 'private' : (r.privacy_level ? r.privacy_level.toLowerCase() : ''));
    const actions = [
      ['failed', 'skipped'].includes(r.status) ? `<button class="btn btn-secondary btn-sm" type="button" data-act="retry" data-id="${r.post_id}">Retry</button>` : '',
      ['queued', 'failed'].includes(r.status) ? `<button class="btn btn-secondary btn-sm" type="button" data-act="skip" data-id="${r.post_id}">Skip</button>` : ''
    ].join(' ');
    return `<tr>
      <td>${r.post_id}</td>
      <td>${escapeHtml(r.label || r.source)}<div class="muted">${escapeHtml(r.source)} · ${escapeHtml(r.media_type)}</div></td>
      <td title="${escapeHtml(cap)}" style="max-width:280px; white-space:pre-wrap;">${escapeHtml(short)}</td>
      <td>${escapeHtml(when(r.due_at))}</td>
      <td><span class="badge ${QUEUE_BADGES[r.status] || ''}">${escapeHtml(QUEUE_STATUS_TEXT[r.status] || r.status)}</span>
        ${privacy ? `<div class="muted">${escapeHtml(privacy)}</div>` : ''}
        ${r.done_at ? `<div class="muted">${escapeHtml(when(r.done_at))}</div>` : ''}
        ${r.error ? `<div class="error-text">${escapeHtml(r.error)}</div>` : ''}</td>
      <td>${actions}</td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { error: actError } = await supabaseClient.rpc('admin_tiktok_queue_action', {
        ...creds(), p_post_id: Number(btn.getAttribute('data-id')), p_action: btn.getAttribute('data-act')
      });
      if (actError) showResult(actError.message, true);
      await loadQueue();
    });
  });
}

async function loadStatus() {
  const box = document.getElementById('statusBox');
  const { data, error } = await supabaseClient.rpc('admin_tiktok_account_status', {
    p_admin_username: currentSession.username,
    p_admin_password: currentSession.password
  });
  if (error) {
    box.innerHTML = `<span class="error-text">${escapeHtml(error.message)}</span>`;
    return;
  }
  const row = Array.isArray(data) ? data[0] : null;
  const connected = Boolean(row);
  document.getElementById('connectBtn').textContent = connected ? 'Reconnect TikTok' : 'Connect TikTok';
  document.getElementById('testBtn').classList.toggle('hidden', !connected);
  document.getElementById('disconnectBtn').classList.toggle('hidden', !connected);
  if (!connected) {
    box.innerHTML = '<span class="badge badge-neutral">Not connected</span>';
    return;
  }
  const refreshLeftDays = Math.floor((new Date(row.refresh_expires_at).getTime() - Date.now()) / 86400000);
  box.innerHTML = `
    <div style="display:flex; gap:12px; align-items:center;">
      ${row.avatar_url ? `<img src="${escapeHtml(row.avatar_url)}" alt="" style="width:48px; height:48px; border-radius:50%;">` : ''}
      <div>
        <div><strong>${escapeHtml(row.display_name || 'TikTok account')}</strong>
          <span class="badge ${row.last_error ? 'badge-danger' : 'badge-success'}">${row.last_error ? 'Needs attention' : 'Connected'}</span></div>
        <div class="muted">Connected ${escapeHtml(when(row.connected_at))} by ${escapeHtml(row.connected_by || '-')}</div>
      </div>
    </div>
    <div style="margin-top:8px;">Permissions: <code>${escapeHtml(row.scopes || '-')}</code></div>
    <div>Login renewed: ${escapeHtml(when(row.refreshed_at || row.connected_at))} · token good until ${escapeHtml(when(row.access_expires_at))}</div>
    <div>Reconnect needed by: <strong>${escapeHtml(when(row.refresh_expires_at))}</strong>${refreshLeftDays >= 0 ? ` (${refreshLeftDays} days)` : ' (expired)'}</div>
    ${row.last_error ? `<div class="error-text" style="margin-top:6px;">${escapeHtml(row.last_error)}</div>` : ''}`;
}

// ---- TikTok Business (sql/supabase_tiktok_business.sql) ----
async function loadBizStatus() {
  const box = document.getElementById('bizStatusBox');
  const { data, error } = await supabaseClient.rpc('admin_tiktok_biz_status', creds());
  if (error) {
    box.innerHTML = `<span class="error-text">${escapeHtml(error.message)}</span>`;
    return;
  }
  const s = data || {};
  document.getElementById('bizConnectBtn').textContent = s.connected ? 'Reconnect TikTok Business' : 'Connect TikTok Business';
  document.getElementById('bizTestBtn').classList.toggle('hidden', !s.connected);
  document.getElementById('bizDisconnectBtn').classList.toggle('hidden', !s.connected);
  document.getElementById('bizCommentAutoReply').checked = s.comment_auto_reply !== false;
  document.getElementById('bizCommentsNote').innerHTML = !s.connected ? ''
    : s.comments_sync_error
      ? `<span class="error-text">Last comment check ${escapeHtml(when(s.comments_synced_at))}: ${escapeHtml(s.comments_sync_error)}</span>`
      : `Comments last checked: ${escapeHtml(when(s.comments_synced_at))}`;
  const media = s.media_verified_at
    ? `<span class="badge badge-success">Media folder verified</span> <span class="muted">${escapeHtml(when(s.media_verified_at))}</span>`
    : '<span class="badge badge-warning">Media folder not verified yet</span> <span class="muted">click Verify media folder</span>';
  if (!s.connected) {
    box.innerHTML = `<div><span class="badge badge-neutral">Not connected</span></div><div style="margin-top:6px;">${media}</div>`;
    return;
  }
  const refreshLeftDays = Math.floor((new Date(s.refresh_expires_at).getTime() - Date.now()) / 86400000);
  box.innerHTML = `
    <div style="display:flex; gap:12px; align-items:center;">
      ${s.avatar_url ? `<img src="${escapeHtml(s.avatar_url)}" alt="" style="width:48px; height:48px; border-radius:50%;">` : ''}
      <div>
        <div><strong>${escapeHtml(s.display_name || 'TikTok account')}</strong>
          <span class="badge ${s.last_error ? 'badge-danger' : 'badge-success'}">${s.last_error ? 'Needs attention' : 'Connected'}</span></div>
        <div class="muted">Connected ${escapeHtml(when(s.connected_at))} by ${escapeHtml(s.connected_by || '-')}</div>
      </div>
    </div>
    <div style="margin-top:6px;">${media}</div>
    <div style="margin-top:6px;">Login renewed: ${escapeHtml(when(s.refreshed_at || s.connected_at))} · reconnect needed by
      <strong>${escapeHtml(when(s.refresh_expires_at))}</strong>${refreshLeftDays >= 0 ? ` (${refreshLeftDays} days)` : ' (expired)'}</div>
    ${s.last_error ? `<div class="error-text" style="margin-top:6px;">${escapeHtml(s.last_error)}</div>` : ''}`;
}

async function bizConnect() {
  const btn = document.getElementById('bizConnectBtn');
  btn.disabled = true;
  try {
    const { url } = await callAuth('start_business');
    window.location.href = url;
  } catch (err) {
    showResult(err.message, true);
    btn.disabled = false;
  }
}

async function bizDisconnect() {
  if (!window.confirm('Disconnect TikTok Business? Automatic public TikTok posts stop until it is connected again.')) return;
  try {
    await callAuth('disconnect_business');
    showResult('TikTok Business disconnected.', false);
  } catch (err) {
    showResult(err.message, true);
  }
  await loadBizStatus();
}

async function connect() {
  const btn = document.getElementById('connectBtn');
  btn.disabled = true;
  try {
    const { url } = await callAuth('start');
    window.location.href = url;
  } catch (err) {
    showResult(err.message, true);
    btn.disabled = false;
  }
}

async function testConnection() {
  const btn = document.getElementById('testBtn');
  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    const r = await callAuth('test');
    showResult(`Working. Account: ${r.display_name || '(no name)'}. Permissions: ${r.scopes || '-'}`, false);
  } catch (err) {
    showResult(`Test failed: ${err.message}`, true);
  }
  btn.disabled = false;
  btn.textContent = 'Test connection';
  await loadStatus();
}

async function disconnect() {
  if (!window.confirm('Disconnect the TikTok account? Automatic TikTok posts stop until it is connected again.')) return;
  try {
    await callAuth('disconnect');
    showResult('TikTok disconnected.', false);
  } catch (err) {
    showResult(err.message, true);
  }
  await loadStatus();
}

(async function init() {
  const session = await requireAuth();
  if (!session) return;
  currentSession = session;
  renderTopNav('Connect TikTok');

  if (!session.isSuperUser) {
    document.getElementById('notAuthorizedBox').classList.remove('hidden');
    return;
  }
  if (!session.password) {
    document.getElementById('unlockBox').classList.remove('hidden');
    document.getElementById('unlockError').textContent = 'Please log out and log back in to connect TikTok.';
    document.getElementById('unlockBtn').addEventListener('click', logout);
    return;
  }

  document.getElementById('setupContent').classList.remove('hidden');
  document.getElementById('redirectUri').textContent = `${window.APP_CONFIG.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/tiktok-auth`;

  // Back from TikTok's login (tiktok-auth redirects here).
  const params = new URLSearchParams(window.location.search);
  if (params.get('tiktok') === 'connected') showResult('TikTok connected.', false);
  else if (params.get('tiktok_error')) showResult(`TikTok connection failed: ${params.get('tiktok_error')}`, true);
  if (params.get('tiktok_business') === 'connected') showResult('TikTok Business connected. Next: Verify media folder, then choose "Post automatically (TikTok Business)" and Save.', false);
  if (params.has('tiktok') || params.has('tiktok_error') || params.has('tiktok_business')) history.replaceState(null, '', window.location.pathname);

  document.getElementById('connectBtn').addEventListener('click', connect);
  document.getElementById('testBtn').addEventListener('click', testConnection);
  document.getElementById('disconnectBtn').addEventListener('click', disconnect);
  document.getElementById('bizConnectBtn').addEventListener('click', bizConnect);
  document.getElementById('bizDisconnectBtn').addEventListener('click', bizDisconnect);
  document.getElementById('bizCommentAutoReply').addEventListener('change', async (e) => {
    const on = e.currentTarget.checked;
    const { error } = await supabaseClient.rpc('admin_tiktok_comment_auto_reply_set', { ...creds(), p_on: on });
    if (error) showResult(`Save failed: ${error.message}`, true);
    else showResult(on ? 'Alice now answers new TikTok comments.' : 'Alice stopped answering TikTok comments (they still show in Conversations).', false);
    await loadBizStatus();
  });
  document.getElementById('bizTestBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Testing...', async () => {
    const r = await callAuth('test_business');
    showResult(`TikTok Business works. Account: ${r.display_name || r.username || '(no name)'}.`, false);
    await loadBizStatus();
  }));
  document.getElementById('bizVerifyBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Verifying...', async () => {
    try {
      const r = await callPost('verify_media_business');
      showResult(`Media folder verified for TikTok Business: ${r.url}`, false);
    } finally {
      await loadBizStatus();
    }
  }));

  document.getElementById('mediaPrefix').textContent =
    `${window.APP_CONFIG.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/public/tiktok-media/`;
  document.getElementById('saveSettingsBtn').addEventListener('click', saveSettings);
  document.getElementById('refreshQueueBtn').addEventListener('click', loadQueue);
  document.getElementById('testReelBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Sending...', async () => {
    const r = await callPost('queue_latest_reel');
    showResult(`Queued test #${r.post_id}. ${summarizeDispatch(r)}`, false);
  }));
  document.getElementById('dispatchBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Running...', async () => {
    showResult(summarizeDispatch(await callPost('dispatch_now')), false);
  }));
  document.getElementById('creatorInfoBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Asking...', async () => {
    const { info } = await callPost('creator_info');
    showResult(`Account ${info.creator_username || info.creator_nickname || ''}: allowed privacy ${(info.privacy_level_options || []).join(', ') || '-'}; ` +
      `longest video ${info.max_video_post_duration_sec || '?'} s.`, false);
  }));
  document.getElementById('verifyFileBtn').addEventListener('click', (e) => runAction(e.currentTarget, 'Adding...', async () => {
    const r = await callPost('put_verification_file', { file_name: document.getElementById('verifyFileName').value.trim() });
    showResult(`Added: ${r.url} - now click Verify in TikTok.`, false);
  }));

  await Promise.all([loadStatus(), loadBizStatus(), loadSettings(), loadQueue()]);
})();
