// sandpie /modules/msgraph.js — Microsoft 365 (correo y calendario) settings card.
//
// Connection state comes from the server (GET /graph/auth/status, session-cookie
// auth); Connect opens /graph/auth/login in a popup, the server does the
// auth-code exchange with GRAPH_CLIENT_SECRET and stores the tokens per user
// (meta_kv). Disconnect POSTs /graph/auth/logout.
//
// The permissions list is STATIC (fixed labels, not the raw server scopes) —
// it always shows the four user-facing permissions the integration offers.
//
// CLASSIC script (global window.SandpieMsGraph). Load after settings.js.

(function () {
  const STATUS_URL = '/graph/auth/status';
  const PERMS_URL  = '/graph/auth/perms';
  const LOGIN_URL  = '/graph/auth/login';
  const LOGOUT_URL = '/graph/auth/logout';
  const POPUP_W = 480, POPUP_H = 720;

  const MS_LOGO =
    '<svg viewBox="0 0 21 21" style="width:18px;height:18px;">' +
    '<rect width="10" height="10" fill="#f25022"/><rect x="11" width="10" height="10" fill="#7fba00"/>' +
    '<rect y="11" width="10" height="10" fill="#00a4ef"/><rect x="11" y="11" width="10" height="10" fill="#ffb900"/></svg>';

  // --- self-contained styles (sp-* vars only, theme-safe) ---
  const CSS = `
.ms-card{border:1px solid var(--sp-border);border-radius:12px;background:var(--sp-panel);
  padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.ms-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.ms-logo{width:34px;height:34px;border-radius:8px;background:var(--sp-surface);
  border:1px solid var(--sp-border);display:flex;align-items:center;justify-content:center;flex:none}
.ms-title{flex:1;min-width:0}
.ms-title b{display:block;font-size:.9rem;font-weight:600}
.ms-title span{display:block;font-size:.68rem;color:var(--sp-text-dim)}
.ms-pill{font-size:.62rem;font-weight:600;padding:.18rem .6rem;border-radius:99px;flex:none;
  display:inline-flex;align-items:center;gap:.3rem}
.ms-pill .d{width:6px;height:6px;border-radius:50%;background:currentColor}
.ms-pill.ok{color:var(--sp-success);background:color-mix(in srgb,var(--sp-success) 12%,transparent)}
.ms-pill.err{color:var(--sp-danger);background:color-mix(in srgb,var(--sp-danger) 12%,transparent)}
.ms-pill.off{color:var(--sp-text-dim);background:var(--sp-surface)}
.ms-account{display:flex;align-items:center;gap:10px;padding:10px 12px;margin-bottom:12px;
  border:1px solid var(--sp-border);border-radius:9px;background:var(--sp-surface)}
.ms-avatar{width:32px;height:32px;border-radius:50%;flex:none;
  background:linear-gradient(135deg,var(--sp-accent),var(--sp-accent-dim));color:var(--sp-bg);
  display:flex;align-items:center;justify-content:center;font-weight:700;font-size:.85rem}
.ms-acc-info{flex:1;min-width:0}
.ms-acc-info b{display:block;font-size:.78rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ms-acc-info span{display:block;font-size:.66rem;color:var(--sp-text-dim)}
.ms-scopes-label{font-size:.62rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
  color:var(--sp-text-dim);margin:0 0 6px}
.ms-scopes{display:flex;flex-direction:column;gap:4px;margin-bottom:14px}
.msscope{display:flex;align-items:center;gap:8px;font-size:.72rem;color:var(--sp-text-dim);
  padding:5px 8px;border-radius:7px;background:var(--sp-surface);border:1px solid var(--sp-border)}
.msscope .tick{color:var(--sp-success);font-weight:700}
.msscope b{font-weight:600;color:var(--sp-text);font-size:.74rem}
.ms-scope-desc{color:var(--sp-text-dim);font-size:.68rem}
.msscope .ms-sw{margin-left:auto;flex:none;width:30px;height:17px;border-radius:99px;
  border:1px solid var(--sp-border);background:var(--sp-surface);position:relative;cursor:pointer;
  transition:background .15s,border-color .15s;padding:0}
.msscope .ms-sw::after{content:'';position:absolute;top:2px;left:2px;width:11px;height:11px;
  border-radius:50%;background:var(--sp-text-dim);transition:left .15s,background .15s}
.msscope .ms-sw.on{background:color-mix(in srgb,var(--sp-success) 30%,transparent);border-color:var(--sp-success)}
.msscope .ms-sw.on::after{left:15px;background:var(--sp-success)}
.msscope .ms-sw:disabled{opacity:.5;cursor:wait}
#msToggleBtn{width:100%;padding:.55rem .8rem;border-radius:8px;font-size:.8rem;font-weight:600;
  cursor:pointer;transition:filter .15s ease,background .15s ease,border-color .15s ease}
#msToggleBtn.ms-primary{background:var(--sp-accent);border-color:var(--sp-accent);color:var(--sp-bg)}
#msToggleBtn.ms-primary:hover{filter:brightness(1.1)}
#msToggleBtn.ms-ghost{background:var(--sp-surface);border:1px solid rgba(248,81,73,.4);color:var(--sp-danger)}
#msToggleBtn.ms-ghost:hover{background:color-mix(in srgb,var(--sp-danger) 10%,transparent)}
.ms-hint{display:flex;gap:8px;font-size:.66rem;color:var(--sp-text-dim);margin-top:12px;
  padding:8px 10px;border-radius:8px;background:var(--sp-surface);line-height:1.5}
.ms-hint .i{flex:none;color:var(--sp-accent);font-weight:700}
`;
  function injectCss() {
    if (document.getElementById('msgraph-css')) return;
    const st = document.createElement('style');
    st.id = 'msgraph-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  let panelEl = null;

  // STATIC permissions list — fixed labels, independent of the server scopes.
  const STATIC_SCOPES = [
    ['Read mail', 'See your mailbox', 'mail'],
    ['Manage mail', 'Create drafts, move, flag and delete messages', 'write'],
    ['Send mail', 'Send email on your behalf', 'send'],
    ['Calendar', 'Read and manage your calendar', 'calendar'],
    ['Profile', 'See your basic profile', 'profile'],
  ];

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

  async function fetchStatus() {
    try {
      const r = await fetch(STATUS_URL, { headers: { Accept: 'application/json' } });
      if (r.status === 401) return { connected: false, expired: false };
      return r.ok ? ((await r.json()) || {}) : { connected: false, expired: false };
    } catch (_) { return { connected: false, expired: false }; }
  }

  function openPopup() {
    const y = window.outerHeight / 2 + window.screenY - POPUP_H / 2;
    const x = window.outerWidth / 2 + window.screenX - POPUP_W / 2;
    window.open(LOGIN_URL, 'sandpie-msgraph',
      `popup=yes,width=${POPUP_W},height=${POPUP_H},left=${x},top=${y}`);
  }

  function paint(st) {
    if (!panelEl) return;
    const pill   = panelEl.querySelector('#msPill');
    const acct   = panelEl.querySelector('#msAccountBlock');
    const scopes = panelEl.querySelector('#msScopes');
    const btn    = panelEl.querySelector('#msToggleBtn');
    const hint   = panelEl.querySelector('#msHint');
    if (!pill) return;
    const connected = !!(st && st.connected);
    const expired = !!(st && st.expired) && !connected;
    pill.className = 'ms-pill ' + (connected ? 'ok' : (expired ? 'err' : 'off'));
    pill.innerHTML = '<span class="d"></span>' +
      (connected ? 'Connected' : (expired ? 'Session expired' : 'Not connected'));
    if (connected && (st.account || st.name)) {
      const email = st.account || '';
      const name  = st.name || email.split('@')[0] || '?';
      const initial = (name.trim()[0] || '?').toUpperCase();
      acct.style.display = '';
      acct.innerHTML =
        '<div class="ms-avatar">' + esc(initial) + '</div>' +
        '<div class="ms-acc-info"><b>' + esc(name) + '</b>' +
        '<span>' + esc(email) + '</span></div>';
    } else {
      acct.style.display = 'none';
      acct.innerHTML = '';
    }
    // Permissions list — ALWAYS visible, toggles editable even before the
    // first connect so the consent popup only ever requests what's enabled.
    scopes.style.display = '';
    const perms = st.perms || {};
    scopes.innerHTML = '<p class="ms-scopes-label">' +
      (connected ? 'What Sandpie can do' : 'Permissions for the next connection') + '</p>' +
      STATIC_SCOPES.map(function (s) {
        const on = !!perms[s[2]];
        return '<div class="msscope"><span class="tick">' + (on ? '\u2713' : '\u2715') + '</span> <span><b>' + esc(s[0]) +
          '</b> <span class="ms-scope-desc">' + esc(s[1]) + '</span></span>' +
          '<button type="button" class="ms-sw' + (on ? ' on' : '') + '" data-perm="' + s[2] +
          '" title="' + (on ? 'Disable' : 'Enable') + '" aria-pressed="' + on + '"></button></div>';
      }).join('');
    btn.className = connected ? 'ms-ghost' : 'ms-primary';
    btn.textContent = connected ? 'Disconnect' : (expired ? 'Reconnect' : 'Connect with Microsoft');
    if (connected) {
      hint.style.display = 'none';
      hint.innerHTML = '';
    } else {
      hint.style.display = '';
      hint.innerHTML = '<span class="i">\u2139</span><span>A Microsoft window will open: sign in with your GasN2 account and you will be brought back here automatically.</span>';
    }
  }

  async function refresh() {
    const st = await SandpiePlugins.refresh('msgraph');
    paint(st);
    return st;
  }

  function wire(panel) {
    panelEl = panel;
    panel.querySelector('#msScopes')?.addEventListener('click', async (ev) => {
      const sw = ev.target.closest('.ms-sw');
      if (!sw || !sw.dataset.perm) return;
      const perm = sw.dataset.perm;
      const enable = !sw.classList.contains('on');
      sw.disabled = true;
      try {
        const r = await fetch(PERMS_URL, {
          method: 'PUT', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [perm]: enable }),
        });
        if (!r.ok) throw new Error('perms ' + r.status);
        const st0 = await fetchStatus();
        if (enable && st0.connected) {
          // The added scope must be granted by Microsoft: re-consent popup.
          openPopup();
          const t0 = Date.now();
          const iv = setInterval(async () => {
            const st2 = await SandpiePlugins.update('msgraph', await fetchStatus());
            if (st2.connected || Date.now() - t0 > 120000) { clearInterval(iv); paint(st2); }
          }, 1500);
        } else {
          refresh();
        }
      } catch (e) { sw.disabled = false; }
    });
    panel.querySelector('#msToggleBtn')?.addEventListener('click', async () => {
      const st = await fetchStatus();
      if (st.connected) {
        await fetch(LOGOUT_URL, { method: 'POST' });
        await SandpiePlugins.onDisconnect('msgraph');
        refresh();
      } else {
        openPopup();
        // The popup redirects back to /app?msgraph=connected; poll briefly so
        // the card flips to "Connected" without a manual reopen.
        const t0 = Date.now();
        const iv = setInterval(async () => {
          const s = await SandpiePlugins.update('msgraph', await fetchStatus());
          if (s.connected || Date.now() - t0 > 120000) {
            clearInterval(iv); paint(s);
          }
        }, 1500);
      }
    });
    refresh();
  }

  const PANEL_HTML = `
        <div class="ms-card">
          <div class="ms-head">
            <div class="ms-logo">${MS_LOGO}</div>
            <div class="ms-title"><b>Microsoft 365</b><span>Mail &amp; calendar</span></div>
            <span id="msPill" class="ms-pill off"><span class="d"></span>Not connected</span>
          </div>
          <div id="msAccountBlock" class="ms-account" style="display:none;"></div>
          <div id="msScopes" class="ms-scopes" style="display:none;"></div>
          <button id="msToggleBtn" class="ms-primary">Connect with Microsoft</button>
          <div id="msHint" class="ms-hint"></div>
        </div>
  `;

  if (window.SandpiePlugins) SandpiePlugins.register({
    status: fetchStatus,
    id: 'msgraph', order: 20,
    mount(panel) {
      injectCss();
      const host = document.createElement('div');
      host.innerHTML = PANEL_HTML;
      panel.appendChild(host.firstElementChild);
      wire(panel);
    },
    onShow: refresh,
  });
  // Return from the popup lands on /app?msgraph=connected — repaint any open panel.
  if (new URLSearchParams(location.search).get('msgraph') === 'connected') {
    history.replaceState(null, '', '/app');
    setTimeout(refresh, 400);
  }

  window.SandpieMsGraph = { refresh };
})();
