// sandpie /modules/walios-monitor.js — "walios monitor": a task-manager view of walios.
//
// Every live walios run sends one sample a second (wali-worker.js statsSnapshot ->
// sandpie-worker.js -> conversations.js -> Sandpie.events 'walios:stats'). This keeps
// the last two minutes even while the panel is closed and draws, at a glance:
//   load    - how much of the device walios is using, 0-100%: measured guest CPU, plus
//             time-slicing demand when walios threads outnumber the cores
//   threads - walios threads running right now, against the device core count
//   tokens  - total output tok/s across all conversations
//   status  - OK / Busy / Saturated, with the reason
// and the processes, heaviest first. (The idle speed probe still runs in the
// background: it scales per-process CPU when threads are time-sliced.)// and the processes, heaviest first.
//
// Engine note: on a page without cross-origin isolation (Android WebView) processes run
// in-process on the kernel thread, where per-process CPU is not measured; the kernel's
// event-loop lag is then the load signal.
//
// CLASSIC script (needs Sandpie from core.js; panels.js draws the rail button).
(function (root) {
  'use strict';
  if (typeof Sandpie === 'undefined' || !Sandpie.registerPanel) return;
  const HIST = 120;                  // samples kept (1/s → two minutes)
  const STALE_MS = 2500;             // a kernel silent this long is idle
  const kernels = new Map();         // kernel key -> { prev, cur, at }
  const hist = [];                   // [{ cpu, kern, mem, lag, running, procs, at }]
  let lastPoint = null;

  Sandpie.events.on('walios:stats', (d) => {
    if (!d || !d.kernel) return;
    const k = kernels.get(d.kernel) || {};
    k.prev = k.cur; k.cur = d; k.at = Date.now();
    kernels.set(d.kernel, k);
  });

  const cores = () => (navigator.hardwareConcurrency || 1);

  // ---- speed probe ----
  const PROBE_MS = 20, PROBE_EVERY = 5000, PROBE_IDLE_EVERY = 60000;
  let probe = null, probeBusy = false, probeAt = 0, ghz = 0, panelOpen = false;
  const idleReads = [];              // recent probe readings taken while no walios thread ran
  let lastProbeIdle = true;
  function baseline() {
    if (!idleReads.length) return 0;
    const a = [...idleReads].sort((x, y) => x - y);
    return a[Math.floor((a.length - 1) * 0.75)];
  }
  function walioLive() { const now = Date.now(); for (const k of kernels.values()) if (k.cur && !k.cur.done && now - k.at < STALE_MS) return true; return false; }
  function runProbe() {
    if (probeBusy) return;
    try {
      if (!probe) {
        probe = new Worker('/modules/walios-probe.js?v=1');
        probe.onmessage = (e) => {
          const d = e.data || {};
          if (d.t !== 'probe') return;
          probeBusy = false; ghz = d.ghz;
          if (lastProbeIdle) { idleReads.push(d.ghz); if (idleReads.length > 12) idleReads.shift(); }
        };
        probe.onerror = () => { probeBusy = false; };
      }
      lastProbeIdle = !(lastPoint && lastPoint.running > 0);
      probeBusy = true; probeAt = Date.now();
      probe.postMessage({ t: 'probe', ms: PROBE_MS });
    } catch (_) { probeBusy = false; }
  }
  setInterval(() => {
    const every = (panelOpen || walioLive()) ? PROBE_EVERY : PROBE_IDLE_EVERY;
    if (Date.now() - probeAt >= every) runProbe();
  }, 1000);
  setTimeout(runProbe, 3000);        // first idle baseline shortly after load
  function point() {
    const now = Date.now();
    let cpuMsPerS = 0, kern = 0, mem = 0, lag = 0, running = 0, procs = 0, inproc = false;
    const list = [];
    for (const [key, k] of kernels) {
      const c = k.cur; if (!c) continue;
      const live = now - k.at < STALE_MS && !c.done;
      mem += (c.vfs || 0) + (live ? (c.mem || 0) : 0);
      if (!live) { if (now - k.at > 10 * 60e3) kernels.delete(key); continue; }
      if (c.engine === 'inproc') inproc = true;
      const p = k.prev && !k.prev.done && k.prev.ms < c.ms ? k.prev : null;
      const dt = p ? (c.ms - p.ms) : 0;
      if (dt > 0) {
        cpuMsPerS += Math.max(0, (c.cpuMs - p.cpuMs)) / dt * 1000;
        kern = Math.max(kern, Math.max(0, c.kBusyMs - p.kBusyMs) / dt * 100);
      }
      lag = Math.max(lag, c.lag || 0); running += c.running || 0; procs += c.procs || 0;
      const before = new Map(((p && p.list) || []).map((x) => [x.pid, x.cpu]));
      for (const x of c.list || []) list.push({ ...x, pct: dt > 0 && before.has(x.pid) ? Math.max(0, x.cpu - before.get(x.pid)) / dt * 100 : 0 });
    }
    const base = baseline(), speed = base && ghz ? Math.min(1, ghz / base) : 1;
    const share = running > 0 ? speed : 1;   // a time-sliced thread gets this fraction of a core
    for (const x of list) x.pct *= share;
    let token = { rate: 0, active: 0 };
    try { if (root.SandpieConversations && root.SandpieConversations.rateSnapshot) token = root.SandpieConversations.rateSnapshot(); } catch (_) {}
    const cap = cores();
const load = Math.min(100, Math.max(cpuMsPerS / 10 / cores() * share, running / cap * speed * 100));
const pt = { at: now, cap, load, threads: running, cpu: Math.min(100, cpuMsPerS / 10 / cores() * share), kern: Math.min(100, kern), mem, lag, running, procs, list, inproc, ghz, base, speed, tokenRate: token.rate, tokenStreams: token.active };
    hist.push(pt); if (hist.length > HIST) hist.shift();
    lastPoint = pt;
    return pt;
  }
  setInterval(point, 1000);

  const memLimit = () => (navigator.deviceMemory ? navigator.deviceMemory * 2 ** 30 : 0);   // Chrome only, capped at 8 GB
  function health(pt) {
    if (!pt || (!pt.procs && !pt.running)) return { level: 'idle', text: 'Idle' };
    const why = [];
    if (pt.load >= 100) why.push('load ' + Math.round(pt.load) + '% of ' + pt.cap + ' cores');
    if (pt.kern > 85) why.push('kernel thread ' + Math.round(pt.kern) + '% busy');
    if (pt.lag > 250) why.push('kernel lagging ' + pt.lag + ' ms');
    const big = pt.list.find((x) => x.mem > 1.5 * 2 ** 30);
    if (big) why.push(big.comm + ' near the 2 GB per-process limit');
    const lim = memLimit(); if (lim && pt.mem > 0.75 * lim) why.push('memory ' + fmtB(pt.mem) + ' of ~' + fmtB(lim));
    if (why.length) return { level: 'bad', text: 'Saturated \u2014 ' + why.join('; ') };
    const warn = [];
    if (pt.load >= 75) warn.push('load ' + Math.round(pt.load) + '%');
    if (pt.kern > 60) warn.push('kernel ' + Math.round(pt.kern) + '%');
    if (pt.lag > 100) warn.push('lag ' + pt.lag + ' ms');
    if (warn.length) return { level: 'warn', text: 'Busy \u2014 ' + warn.join(', ') };
    return { level: 'ok', text: 'OK' };
  }
  function fmtB(n) {
    if (n >= 2 ** 30) return (n / 2 ** 30).toFixed(1) + ' GB';
    if (n >= 2 ** 20) return Math.round(n / 2 ** 20) + ' MB';
    return Math.round(n / 1024) + ' KB';
  }
  const fmtRate = (r) => ((r >= 10 ? Math.round(r) : r.toFixed(1)) + ' tok/s');
  const css = (v, fb) => { try { return getComputedStyle(document.documentElement).getPropertyValue(v).trim() || fb; } catch (_) { return fb; } };

  // One line chart: series = [{ key, color }], y from 0 to max (fixed or auto).
  function chart(cv, series, max, fmt) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    let top = max;
    if (!top) { top = 1; for (const p of hist) for (const s of series) top = Math.max(top, p[s.key] || 0); top *= 1.15; }
    g.strokeStyle = css('--sp-border', '#30363d'); g.lineWidth = 1;
    for (const f of [0.25, 0.5, 0.75]) { g.beginPath(); g.moveTo(0, Math.round(h * f) + 0.5); g.lineTo(w, Math.round(h * f) + 0.5); g.stroke(); }
    g.fillStyle = css('--sp-text-dim', '#8b949e'); g.font = '10px system-ui, sans-serif';
    g.fillText(fmt(top), 4, 11);
    const x = (i) => w - (hist.length - 1 - i) * (w / (HIST - 1));
    for (const s of series) {
      if (hist.length < 2) break;
      g.beginPath();
      hist.forEach((p, i) => { const y = h - Math.min(1, (p[s.key] || 0) / top) * (h - 2) - 1; i ? g.lineTo(x(i), y) : g.moveTo(x(i), y); });
      g.strokeStyle = s.color; g.lineWidth = 1.5; g.setLineDash(s.dash ? [4, 3] : []); g.stroke(); g.setLineDash([]);
      if (s.fill) { g.lineTo(x(hist.length - 1), h); g.lineTo(x(0), h); g.closePath(); g.globalAlpha = 0.15; g.fillStyle = s.color; g.fill(); g.globalAlpha = 1; }
    }
  }

  let timer = null;
  function paint(el) {
    const pt = lastPoint || point();
    const hl = health(pt);
    const col = { idle: css('--sp-text-dim', '#8b949e'), ok: css('--sp-success', '#3fb950'), warn: css('--sp-warn', '#d29922'), bad: css('--sp-danger', '#f85149') }[hl.level];
    el.querySelector('.wm-dot').style.background = col;
    el.querySelector('.wm-status').textContent = hl.text;
    const acc = css('--sp-accent', '#58a6ff'), dim = css('--sp-text-dim', '#8b949e');
    el.querySelector('.wm-load-v').textContent = Math.round(pt.load) + '% of ' + pt.cap + ' cores';
    chart(el.querySelector('.wm-load'), [{ key: 'load', color: acc, fill: true }], 100, (v) => Math.round(v) + '%');
    el.querySelector('.wm-threads-v').textContent = pt.threads + ' running of ' + pt.procs + ' processes';
    chart(el.querySelector('.wm-threads'), [{ key: 'threads', color: css('--sp-success', '#3fb950'), fill: true }, { key: 'cap', color: dim, dash: true }], pt.cap, (v) => String(Math.round(v)));
    el.querySelector('.wm-tokens-v').textContent = fmtRate(pt.tokenRate) + ' \u00b7 ' + pt.tokenStreams + ' active ' + (pt.tokenStreams === 1 ? 'chat' : 'chats');
    chart(el.querySelector('.wm-tokens'), [{ key: 'tokenRate', color: css('--sp-success', '#3fb950'), fill: true }], 0, fmtRate);
    const rows = [...pt.list].sort((a, b) => (b.pct - a.pct) || (b.mem - a.mem)).slice(0, 10);
    el.querySelector('.wm-rows').innerHTML = rows.length ? rows.map((r) =>
      '<tr><td>' + r.pid + '</td><td>' + String(r.comm).replace(/[<&]/g, (c) => c === '<' ? '&lt;' : '&amp;') + '</td><td>' + (pt.inproc ? '\u2013' : Math.round(r.pct) + '%') + '</td><td>' + fmtB(r.mem) + '</td></tr>').join('')
      : '<tr><td colspan="4" style="opacity:.6">No walios processes running.</td></tr>';
  }
  Sandpie.registerPanel({
    id: 'walios-monitor',
    title: 'walios monitor',
    icon: 'monitoring',
    order: 60,
    mount(el) {
      el.innerHTML =
        '<div class="wm" style="padding:14px 16px; display:flex; flex-direction:column; gap:12px; font:13px/1.4 system-ui, sans-serif; color:var(--sp-text); min-width:min(560px, 86vw);">' +
          '<div style="display:flex; align-items:center; gap:8px;"><span class="wm-dot" style="width:10px; height:10px; border-radius:50%; flex:none;"></span><b class="wm-status"></b></div>' +
          '<div><div style="display:flex; justify-content:space-between; color:var(--sp-text-dim);"><span title="How much of the device walios is using: measured guest CPU, plus time-slicing demand when threads outnumber the cores">Walios load <span style="color:var(--sp-accent)">\u25a0</span></span><span class="wm-load-v"></span></div>' +
            '<canvas class="wm-load" style="width:100%; height:110px; display:block; margin-top:4px; border:1px solid var(--sp-border); border-radius:6px;"></canvas></div>' +
          '<div><div style="display:flex; justify-content:space-between; color:var(--sp-text-dim);"><span title="Walios threads running right now, against the device core count (dashed)">Threads <span style="color:var(--sp-success)">\u25a0</span> cores <span style="color:var(--sp-text-dim)">\u25a0</span></span><span class="wm-threads-v"></span></div>' +
            '<canvas class="wm-threads" style="width:100%; height:80px; display:block; margin-top:4px; border:1px solid var(--sp-border); border-radius:6px;"></canvas></div>' +
          '<div><div style="display:flex; justify-content:space-between; color:var(--sp-text-dim);"><span title="Estimated output tokens per second over the last 5 seconds, summed across all conversations">Total token rate <span style="color:var(--sp-success)">\u25a0</span></span><span class="wm-tokens-v"></span></div>' +
            '<canvas class="wm-tokens" style="width:100%; height:80px; display:block; margin-top:4px; border:1px solid var(--sp-border); border-radius:6px;"></canvas></div>' +
          '<div><div style="color:var(--sp-text-dim); margin-bottom:4px;">Processes, heaviest first</div>' +
            '<table style="width:100%; border-collapse:collapse; font:12px/1.6 var(--sp-font-mono, monospace);"><thead><tr style="text-align:left; color:var(--sp-text-dim);"><th>PID</th><th>Name</th><th>CPU</th><th>Memory</th></tr></thead><tbody class="wm-rows"></tbody></table></div>' +
        '</div>';      panelOpen = true; if (Date.now() - probeAt > PROBE_EVERY) runProbe();
      paint(el);
      timer = setInterval(() => paint(el), 1000);
    },
    unmount() { panelOpen = false; if (timer) { clearInterval(timer); timer = null; } },
  });
  // >>> monitor: open this panel from the chat box
  function registerCommand() {
    if (typeof SandpieCommands === 'undefined' || !SandpieCommands.register) return false;
    SandpieCommands.register({
      name: 'monitor', module: 'core',
      help: 'Open the monitor: walios load, threads, token rate and processes',
      usage: '>>> monitor',
      run() { setTimeout(() => { try { SandpiePanels.open('walios-monitor'); } catch (_) {} }, 0); return 'Opened the walios monitor.'; },
    });
    return true;
  }
  if (!registerCommand()) { const t = setInterval(() => { if (registerCommand()) clearInterval(t); }, 500); setTimeout(() => clearInterval(t), 30000); }
  root.SandpieWaliosMonitor = { history: () => hist.slice(), point: () => lastPoint, baseline, idleReads: () => idleReads.slice() };
})(typeof self !== 'undefined' ? self : this);
