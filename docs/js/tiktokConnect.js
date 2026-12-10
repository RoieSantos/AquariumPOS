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

async function callAuth(action) {
  const response = await fetch(`${window.APP_CONFIG.SUPABASE_URL}/functions/v1/tiktok-auth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${window.APP_CONFIG.SUPABASE_ANON_KEY}`,
      'apikey': window.APP_CONFIG.SUPABASE_ANON_KEY
    },
    body: JSON.stringify({
      admin_username: currentSession.username,
      admin_password: currentSession.password,
      action
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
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
  if (params.has('tiktok') || params.has('tiktok_error')) history.replaceState(null, '', window.location.pathname);

  document.getElementById('connectBtn').addEventListener('click', connect);
  document.getElementById('testBtn').addEventListener('click', testConnection);
  document.getElementById('disconnectBtn').addEventListener('click', disconnect);
  await loadStatus();
})();
