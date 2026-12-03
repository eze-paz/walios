// sandpie /modules/whatsapp.js — WhatsApp (read-only) settings card.
//
// The WhatsApp Business number is configured SERVER-side (env vars on
// sandpie-server); there is no OAuth popup. This card polls /whatsapp/status,
// shows the connection state + stored-message stats, and exposes the per-user
// "Read messages" toggle (PUT /whatsapp/perms). Sending is deliberately not
// implemented anywhere.
//
// CLASSIC script (global window.SandpieWhatsapp). Load after settings.js.

(function () {
  const STATUS_URL = '/whatsapp/status';
  const PERMS_URL  = '/whatsapp/perms';

  const WA_LOGO =
    '<svg viewBox="0 0 24 24" style="width:18px;height:18px;">' +
    '<path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.6-6.1c-.3-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1-.2.3-.6.8-.8 1-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.6-1.2.1-.2 0-.4 0-.5l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.9.9-1.1 2.2-.2 3.9a11.6 11.6 0 0 0 4.5 4.3c1.7.9 2.6 1 3.5.8.6-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2 0-.1-.2-.2-.5-.3z"/></svg>';

  // --- self-contained styles (sp-* vars only, theme-safe) ---
  const CSS = `
.wa-card{border:1px solid var(--sp-border);border-radius:12px;background:var(--sp-panel);
  padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.25);margin-top:14px}
.wa-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.wa-logo{width:34px;height:34px;border-radius:8px;background:var(--sp-surface);
  border:1px solid var(--sp-border);display:flex;align-items:center;justify-content:center;flex:none}
.wa-title{flex:1;min-width:0}
.wa-title b{display:block;font-size:.9rem;font-weight:600}
.wa-title span{display:block;font-size:.68rem;color:var(--sp-text-dim)}
.wa-pill{font-size:.62rem;font-weight:600;padding:.18rem .6rem;border-radius:99px;flex:none;
  display:inline-flex;align-items:center;gap:.3rem}
.wa-pill .d{width:6px;height:6px;border-radius:50%;background:currentColor}
.wa-pill.ok{color:var(--sp-success);background:color-mix(in srgb,var(--sp-success) 12%,transparent)}
.wa-pill.err{color:var(--sp-danger);background:color-mix(in srgb,var(--sp-danger) 12%,transparent)}
.wa-pill.off{color:var(--sp-text-dim);background:var(--sp-surface)}
.wa-stats{display:flex;gap:8px;margin-bottom:12px}
.wa-stat{flex:1;padding:8px 10px;border:1px solid var(--sp-border);border-radius:9px;background:var(--sp-surface)}
.wa-stat b{display:block;font-size:.95rem;font-weight:700}
.wa-stat span{display:block;font-size:.62rem;color:var(--sp-text-dim)}
.wa-scope{display:flex;align-items:center;gap:8px;font-size:.72rem;color:var(--sp-text-dim);
  padding:5px 8px;border-radius:7px;background:var(--sp-surface);border:1px solid var(--sp-border);margin-bottom:10px}
.wa-scope b{font-weight:600;color:var(--sp-text);font-size:.74rem}
.wa-scope .wa-sw{margin-left:auto;flex:none;width:30px;height:17px;border-radius:99px;
  border:1px solid var(--sp-border);background:var(--sp-surface);position:relative;cursor:pointer;
  transition:background .15s,border-color .15s;padding:0}
.wa-scope .wa-sw::after{content:'';position:absolute;top:2px;left:2px;width:11px;height:11px;
  border-radius:50%;background:var(--sp-text-dim);transition:left .15s,background .15s}
.wa-scope .wa-sw.on{background:color-mix(in srgb,var(--sp-success) 30%,transparent);border-color:var(--sp-success)}
.wa-scope .wa-sw.on::after{left:15px;background:var(--sp-success)}
.wa-scope .wa-sw:disabled{opacity:.5;cursor:wait}
.wa-hint{display:flex;gap:8px;font-size:.66rem;color:var(--sp-text-dim);margin-top:12px;
  padding:8px 10px;border-radius:8px;background:var(--sp-surface);line-height:1.5}
.wa-hint .i{flex:none;color:var(--sp-accent);font-weight:700}
`;
  function injectCss() {
    if (document.getElementById('whatsapp-css')) return;
    const st = document.createElement('style');
    st.id = 'whatsapp-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  let panelEl = null;

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

  async function fetchStatus() {
    try {
      const r = await fetch(STATUS_URL, { headers: { Accept: 'application/json' } });
      if (r.status === 401) return { enabled: false };
      return r.ok ? ((await r.json()) || {}) : { enabled: false };
    } catch (_) { return { enabled: false }; }
  }

  function fmtTs(ts) {
    if (!ts) return '–';
    try { return new Date(ts * 1000).toLocaleString(); } catch (_) { return '–'; }
  }

  async function toggleRead(on, sw) {
    sw.disabled = true;
    try {
      await fetch(PERMS_URL, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ read: !!on }),
      });
    } catch (_) {}
    sw.disabled = false;
    refresh();
  }

  // Poll the pending claim until it is verified (webhook matched the code) or expires.
  let _claimPoll = null;
  function pollClaim(number) {
    if (_claimPoll) clearInterval(_claimPoll);
    _claimPoll = setInterval(async () => {
      try {
        const r = await fetch('/whatsapp/claim?number=' + encodeURIComponent(number), { credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (!j.pending) {
          clearInterval(_claimPoll); _claimPoll = null;
          const out = panelEl && panelEl.querySelector('#waClaimOut');
          if (out) out.textContent = 'Number verified — you now own this WhatsApp mailbox.';
          setTimeout(refresh, 1200);
        }
      } catch (_) {}
    }, 4000);
  }
  function paint(st) {
    if (!panelEl) return;
    const pill  = panelEl.querySelector('#waPill');
    const stats = panelEl.querySelector('#waStats');
    const scope = panelEl.querySelector('#waReadScope');
    const hint  = panelEl.querySelector('#waHint');
    if (!pill) return;
    const on = !!(st && st.enabled);
    pill.className = 'wa-pill ' + (on ? 'ok' : 'off');
    pill.innerHTML = '<span class="d"></span>' + (on ? 'Connected' : 'Not configured');
    // Stats are owner-only now: the server omits them for non-owners, so the
    // block stays empty (graceful degrade) instead of leaking anyone's counts.
    if (stats) {
      const s = (st && st.stats) || null;
      stats.innerHTML = s
        ? '<div class="wa-stat"><b>' + (s.n || 0) + '</b><span>messages stored</span></div>' +
          '<div class="wa-stat"><b>' + esc(fmtTs(s.last_ts)) + '</b><span>last received</span></div>' +
          '<div class="wa-stat"><b>' + ((st && st.retention_days) || 30) + 'd</b><span>retention</span></div>'
        : '';
    }
    // Number registration (claim): visible when connected and not an owner.
    const claim = panelEl.querySelector('#waClaim');
    if (claim) {
      const isOwner = !!(st && st.owner);
      claim.style.display = !on ? '' : 'none';
      if (!on) {
        const btn = claim.querySelector('#waClaimBtn');
        const inp = claim.querySelector('#waClaimNum');
        if (btn && !btn.dataset.wired) {
          btn.dataset.wired = '1';
          btn.onclick = async () => {
            const num = (inp.value || '').trim();
            if (!num) return;
            btn.disabled = true;
            try {
              const r = await fetch('/whatsapp/claim', { method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: num }) });
              const j = await r.json().catch(() => ({}));
              const out = claim.querySelector('#waClaimOut');
              if (r.ok) {
                out.innerHTML = 'Send code <b>' + esc(j.code) + '</b> as a WhatsApp message from ' + esc(j.number) +
                  ' within 15 minutes to verify ownership.';
                pollClaim(j.number);
              } else {
                out.textContent = j.error === 'number already claimed' ? 'That number is already registered.'
                  : ('Could not start verification (' + r.status + ').');
              }
            } catch (_) {}
            btn.disabled = false;
          };
        }
      }
    }
    if (scope) {
      scope.style.display = (on && isOwner) ? '' : 'none';
      const sw = scope.querySelector('.wa-sw');
      const read = !!(st && st.perms && st.perms.read);
      if (sw) {
        sw.classList.toggle('on', read);
        sw.onclick = () => toggleRead(!read, sw);
        sw.disabled = !on;
      }
    }
    const disc = panelEl.querySelector('#waDisconnect');
    if (disc) {
      disc.style.display = (on && isOwner) ? '' : 'none';
      if (!disc.dataset.wired) {
        disc.dataset.wired = '1';
        disc.onclick = async () => {
          if (!confirm('Disconnect your WhatsApp Business number from sandpie? You will need to re-verify to reconnect.')) return;
          disc.disabled = true;
          try {
            const r = await fetch('/whatsapp/claim', { method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: (st.numbers && st.numbers[0]) || '' }) });
            if (!r.ok) throw new Error('Disconnect failed (' + r.status + ')');
            await SandpiePlugins.onDisconnect('whatsapp');
          } catch (e) { console.warn('[whatsapp] disconnect:', e); }
          disc.disabled = false;
          refresh();
        };
      }
    }
    if (hint) {
      hint.innerHTML = on
        ? '<span class="i">i</span><span>Messages sent to the registered WhatsApp Business number are stored server-side (30-day retention). Ask sandpie to "check my WhatsApp" and it reads them. Read-only: sending is not enabled.</span>'
        : '<span class="i">i</span><span>Not configured yet: the server needs WA_VERIFY_TOKEN + WA_APP_SECRET (Meta Cloud API webhook). Ask your admin to set them, then point the Meta webhook at <b>/whatsapp/webhook</b>.</span>';
    }
  }

  async function refresh() {
    paint(await SandpiePlugins.refresh('whatsapp'));
  }

  const PANEL_HTML = `
        <div class="wa-card">
          <div class="wa-head">
            <div class="wa-logo">${WA_LOGO}</div>
            <div class="wa-title"><b>WhatsApp</b><span>Business inbox (read-only)</span></div>
            <span id="waPill" class="wa-pill off"><span class="d"></span>Not configured</span>
          </div>
          <div id="waStats" class="wa-stats"></div>
          <div id="waReadScope" class="wa-scope"><b>Read messages</b><span>let sandpie read the stored inbox</span><button class="wa-sw" type="button" aria-label="toggle read"></button></div>
          <button id="waDisconnect" type="button" style="display:none;width:100%;margin-top:10px;padding:.5rem .8rem;border-radius:8px;font-size:.78rem;font-weight:600;cursor:pointer;background:var(--sp-surface);border:1px solid rgba(248,81,73,.4);color:var(--sp-danger);">Disconnect</button>
          <div id="waClaim" style="display:none;margin-top:12px;">
            <div style="font-size:.72rem;color:var(--sp-text-dim);margin-bottom:6px;">Register your WhatsApp Business number to connect your own inbox:</div>
            <div style="display:flex;gap:8px;">
              <input id="waClaimNum" type="text" placeholder="+34 600 000 000" style="flex:1;padding:.45rem .6rem;border-radius:8px;border:1px solid var(--sp-border);background:var(--sp-surface);color:var(--sp-text);font-size:.78rem;" />
              <button id="waClaimBtn" type="button" style="padding:.45rem .8rem;border-radius:8px;font-size:.75rem;font-weight:600;cursor:pointer;background:var(--sp-accent);border:1px solid var(--sp-accent);color:var(--sp-bg);">Verify</button>
            </div>
            <div id="waClaimOut" style="font-size:.7rem;color:var(--sp-text-dim);margin-top:6px;line-height:1.5;"></div>
          </div>
          <div id="waHint" class="wa-hint"></div>
        </div>
  `;

  // Owner-gated card in the shared Plugins section.
  function visible() {
    try {
      const u = (window.SandpieAccount && SandpieAccount.current && SandpieAccount.current()) || null;
      return String((u && u.email) || '') === 'aezequiel@gasn2.com';
    } catch (_) { return false; }
  }
  function mount(panel) {
    injectCss();
    const host = document.createElement('div');
    host.innerHTML = PANEL_HTML;
    panel.appendChild(host.firstElementChild);
    panelEl = panel;
    refresh();
  }

  if (window.SandpiePlugins) SandpiePlugins.register({ status: fetchStatus, id: 'whatsapp', order: 30, visible, mount, onShow: refresh });
  window.SandpieWhatsapp = { refresh, mount };
})();