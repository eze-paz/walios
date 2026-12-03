// GasN2Cloud settings card. Accounts are linked automatically server-side:
// unlike the OAuth plugins, there are intentionally no Connect/Disconnect controls.
(function () {
  const LOGO = '<img class="g2c-favicon" src="/assets/gasn2cloud-favicon.png" width="20" height="20" alt="">';
  const CSS = `
.g2c-card{border:1px solid var(--sp-border);border-radius:12px;background:var(--sp-panel);padding:16px;box-shadow:0 1px 3px var(--sp-accent-dim)}
.g2c-card .ms-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.g2c-card .ms-logo{width:34px;height:34px;border-radius:8px;background:var(--sp-surface);border:1px solid var(--sp-border);display:flex;align-items:center;justify-content:center;flex:none}
.g2c-card .ms-title{flex:1;min-width:0}.g2c-card .ms-title b{display:block;font-size:.9rem;font-weight:600}.g2c-card .ms-title span{display:block;font-size:.68rem;color:var(--sp-text-dim)}
.g2c-card .ms-pill{font-size:.62rem;font-weight:600;padding:.18rem .6rem;border-radius:99px;flex:none;display:inline-flex;align-items:center;gap:.3rem}.g2c-card .ms-pill .d{width:6px;height:6px;border-radius:50%;background:currentColor}
.g2c-card .ms-pill.ok{color:var(--sp-success);background:color-mix(in srgb,var(--sp-success) 12%,transparent)}.g2c-card .ms-pill.err{color:var(--sp-danger);background:color-mix(in srgb,var(--sp-danger) 12%,transparent)}.g2c-card .ms-pill.off{color:var(--sp-text-dim);background:var(--sp-surface)}
.g2c-card .ms-hint{font-size:.66rem;color:var(--sp-text-dim);margin-top:12px;padding:8px 10px;border-radius:8px;background:var(--sp-surface);line-height:1.5}

.g2c-card{margin:0 0 14px}.g2c-logo{display:flex;align-items:center;justify-content:center}.g2c-favicon{display:block;width:20px;height:20px}
.g2c-summary{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}
.g2c-stat{padding:11px 12px;border:1px solid var(--sp-border);border-radius:9px;background:var(--sp-surface)}
.g2c-stat b{display:block;font-size:1.15rem;font-weight:600}
.g2c-stat span{display:block;margin-top:2px;font-size:.66rem;color:var(--sp-text-dim)}
.g2c-link{display:inline-flex;align-items:center;justify-content:center;gap:6px;width:100%;box-sizing:border-box;padding:.5rem .8rem;border:1px solid var(--sp-border);border-radius:8px;font-size:.76rem;font-weight:600;text-decoration:none;color:var(--sp-text);background:var(--sp-surface)}
.g2c-link:hover{background:var(--sp-panel);border-color:var(--sp-border-bright)}
.g2c-error{font-size:.7rem;line-height:1.5;color:var(--sp-danger);margin:10px 0}
`;
  let panelEl = null, refreshSeq = 0;
  function injectCss() {
    if (document.getElementById('g2c-card-css')) return;
    const st = document.createElement('style'); st.id = 'g2c-card-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  async function get(url) {
    const r = await fetch('/api/gasn2cloud' + url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      const e = new Error(String((body && body.error) || 'Could not check GasN2Cloud access'));
      e.notLinked = r.status === 403 && body && body.code === 'g2c_not_linked'; throw e;
    }
    return body;
  }
  async function fetchStatus() {
    const [machines, maps] = await Promise.allSettled([get('/machines'), get('/maps')]);
    if (machines.status === 'rejected' && maps.status === 'rejected') {
      const reason = machines.reason || maps.reason || {};
      return { connected: false, notLinked: !!(machines.reason && machines.reason.notLinked && maps.reason && maps.reason.notLinked), error: reason.message };
    }
    const count = (result, key) => result.status === 'fulfilled' && result.value && Array.isArray(result.value[key]) ? result.value[key].length : null;
    return { connected: true, machineCount: count(machines, 'machines'), mapCount: count(maps, 'serials') };
  }
  function paint(st) {
    const root = panelEl && panelEl.querySelector('.g2c-card');
    if (!root) return;
    const pill = root.querySelector('.g2c-pill'), summary = root.querySelector('.g2c-summary');
    const error = root.querySelector('.g2c-error'), hint = root.querySelector('.g2c-hint'), link = root.querySelector('.g2c-link');
    const connected = !!(st && st.connected), loading = !!(st && st.loading), notLinked = !!(st && st.notLinked);
    pill.className = 'ms-pill g2c-pill ' + (loading || notLinked ? 'off' : connected ? 'ok' : 'err');
    pill.innerHTML = '<span class="d"></span>' + (loading ? 'Checking…' : connected ? 'Connected' : notLinked ? 'Not linked' : 'Unavailable');
    summary.style.display = connected ? '' : 'none';
    const stat = (value, label) => '<div class="g2c-stat"><b>' + (value == null ? '—' : value) + '</b><span>' + label + '</span></div>';
    summary.innerHTML = connected ? stat(st.machineCount, st.machineCount === 1 ? 'Machine' : 'Machines') + stat(st.mapCount, st.mapCount === 1 ? 'Map Analyzer' : 'Map Analyzers') : '';
    error.style.display = !connected && !notLinked && st && st.error ? '' : 'none';
    error.textContent = !connected && !notLinked && st ? (st.error || '') : '';
    hint.textContent = notLinked ? 'No GasN2Cloud account is linked to your SandPie account. Access is managed by your organization.' : 'Machine data and Map Analyzer readings, available to SandPie according to your organization’s access.';
    link.textContent = 'Open GasN2Cloud \u2197';
  }
  async function refresh() {
    if (!panelEl) return;
    const currentPanel = panelEl, request = ++refreshSeq; paint({ loading: true });
    const st = await SandpiePlugins.refresh('gasn2cloud'); if (panelEl === currentPanel && refreshSeq === request) paint(st);
  }
  function mount(panel) {
    injectCss(); panelEl = panel;
    const host = document.createElement('div');
    host.innerHTML = `<div class="ms-card g2c-card" data-plugin="gasn2cloud"><div class="ms-head"><div class="ms-logo g2c-logo">${LOGO}</div><div class="ms-title"><b>GasN2Cloud</b><span>Machines &amp; Map Analyzers</span></div><span class="ms-pill g2c-pill off"><span class="d"></span>Checking…</span></div><div class="g2c-summary" style="display:none"></div><div class="g2c-error" style="display:none" role="status"></div><a class="g2c-link" href="https://gasn2cloud.com" target="_blank" rel="noopener noreferrer">Open GasN2Cloud ↗</a><div class="ms-hint g2c-hint" style="display:block">Access is managed by your organization.</div></div>`;
    panel.appendChild(host.firstElementChild); paint({ loading: true });
  }
  if (window.SandpiePlugins) SandpiePlugins.register({ status: fetchStatus, skillName: 'gasn2cloud_api_v2', skillSource: 'server', id: 'gasn2cloud', order: 0, mount, onShow: refresh });
  window.SandpieGasn2CloudCard = { mount, refresh };
})();
