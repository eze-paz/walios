// sandpie /modules/vm.js — the Linux VM (v86, 32-bit x86 Alpine) for what walios cannot run.
//
// Off until `>>> vm on` has been run on this device (docs/plans/vm-fallback.md). Then:
//   - the agent gets run_vm (tools.js reads SandpieVM.enabled());
//   - the machine runs in modules/vm-worker.js, in ONE tab per device (Web Lock 'sandpie-vm');
//   - its state and terminal show in the side pane (`>>> vm` reopens it).
// The tools worker reaches it with forward-to-page 'vm-request' messages (conversations.js
// hands them to handleWorkerMessage): exec, kill, and the 9p share ops it uses to copy a
// conversation's folder in and out around each command (sandpie-worker.js tool_run_vm).
//
// Persistence: a snapshot of the whole machine (installed packages, /home, /etc) in Cache
// Storage, per device and RAM size: never in OPFS, which syncs. The share (/sp) is emptied
// before a snapshot; the tools worker copies files in again on the next command.
//
// CLASSIC script (global window.SandpieVM). Load after core.js.
(function () {
  'use strict';
  // Engine and image: sandpie-server /vm86/<IMG>/ (same origin, browser and desktop app; built by
  // vm/guest/ in this repo). localStorage 'sandpie-vm-base' overrides it for local development.
  const IMG = 'vm-2026-11-07';
  const BASE = () => localStorage.getItem('sandpie-vm-base') || (location.origin + '/vm86/' + IMG + '/');
  const ON_KEY = 'sandpie-vm', RAM_KEY = 'sandpie-vm-ram';
  const CACHE = 'sandpie-vm', IDLE_MS = 15 * 60 * 1000, MAX_RUNNING = 4;
  const isMobile = () => { try { return window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches; } catch (_) { return false; } };
  const enabled = () => localStorage.getItem(ON_KEY) === 'on';
  const ramMb = () => Number(localStorage.getItem(RAM_KEY)) || (isMobile() ? 256 : 512);
  const snapKey = () => `/${IMG}/state-${ramMb()}.gz`;

  let worker = null, state = enabled() ? 'stopped' : 'off', detail = '', lockRelease = null, startP = null;
  let rid = 0, execSeq = 0, idleTimer = null, lastUse = 0, stats = { insns: 0, uptimeMs: 0 };
  const rpc = new Map();              // rid -> resolve (fs / save replies)
  const execs = new Map();            // id -> {conv, title, script, started, out:[], err:[], resolve}
  const recent = [];                  // last finished commands, for the view
  const convChains = new Map();       // conv -> promise (one command at a time per conversation)
  let running = 0; const waitq = [];  // device-wide limit
  const listeners = new Set();
  const emit = () => { for (const f of listeners) { try { f(); } catch (_) {} } };
  let term = null, termFit = null, termHost = null;

  function setState(s, d) { state = s; detail = d || ''; emit(); }

  // ---- lifecycle -------------------------------------------------------------------------
  async function gz(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); }
  async function gunzip(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); }
  // Stored in 32 MB parts plus an index entry: with a browser installed the state runs to
  // hundreds of MB, and Cache.put refused a single entry that big ("Unexpected internal error").
  const PART = 32 * 1024 * 1024;
  async function readSnap() {
    try {
      const c = await caches.open(CACHE);
      const r = await c.match(snapKey()); if (!r) return null;
      const meta = await r.json().catch(() => null);
      if (!meta || !meta.parts) return null;
      const blobs = [];
      for (let i = 0; i < meta.parts; i++) { const p = await c.match(snapKey() + '.' + i); if (!p) return null; blobs.push(await p.blob()); }
      return await new Response(new Blob(blobs).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    } catch (_) { return null; }
  }
  async function writeSnap(buf) {
    const c = await caches.open(CACHE);
    const packed = new Uint8Array(await gz(buf));
    const parts = Math.max(1, Math.ceil(packed.byteLength / PART));
    await c.delete(snapKey());   // the old index goes first: its parts are about to be overwritten
    for (let i = 0; i < parts; i++) await c.put(snapKey() + '.' + i, new Response(packed.subarray(i * PART, (i + 1) * PART)));
    // The index last: a snapshot interrupted halfway is never picked up.
    await c.put(snapKey(), new Response(JSON.stringify({ parts, bytes: packed.byteLength, at: Date.now() }), { headers: { 'content-type': 'application/json' } }));
    for (let i = parts; ; i++) { if (!(await c.delete(snapKey() + '.' + i))) break; }   // leftovers of a bigger earlier one
    return packed.byteLength;
  }
  // The relay walios uses (this origin's /wisp). localStorage 'sandpie-vm-wisp' overrides it
  // for local development (sandpie-server scripts/wisp-standalone.mjs), as ws(s)://… or wisp(s)://….
  function wispUrl() {
    const o = localStorage.getItem('sandpie-vm-wisp');
    if (o) return o.replace(/^ws:/, 'wisp:').replace(/^wss:/, 'wisps:');
    return (location.protocol === 'https:' ? 'wisps://' : 'wisp://') + location.host + '/wisp';
  }

  // The one tab that runs the VM. A second tab gets a clear error instead of a second machine.
  function takeLock() {
    if (lockRelease) return Promise.resolve(true);
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise((resolve) => {
      navigator.locks.request('sandpie-vm', { ifAvailable: true }, (lock) => {
        if (!lock) { resolve(false); return; }
        return new Promise((rel) => { lockRelease = rel; resolve(true); });
      });
    });
  }
  function releaseLock() { if (lockRelease) { lockRelease(); lockRelease = null; } }

  function start() {
    if (startP) return startP;
    startP = (async () => {
      if (!enabled()) throw new Error('the VM is off on this device (run >>> vm on)');
      if (!(await takeLock())) { setState('elsewhere'); throw new Error('the VM is running in another sandpie tab on this device; use that tab, or close it'); }
      const snap = await readSnap();
      worker = new Worker('/modules/vm-worker.js?v=3', { type: 'module' });
      const ready = new Promise((resolve, reject) => {
        worker.onmessage = (ev) => onWorker(ev.data, resolve, reject);
        worker.onerror = (e) => reject(new Error('VM worker failed: ' + (e.message || 'error')));
      });
      setState(snap ? 'restoring' : 'booting');
      worker.postMessage({ t: 'boot', base: BASE(), ramMb: ramMb(), wisp: wispUrl(), state: snap }, snap ? [snap] : []);
      await ready;
      if (!snap) {
        // First boot on this device: keep it, so every later start is a restore.
        try { const n = await snapshot(); setState('ready', 'saved ' + (n / 1048576).toFixed(0) + ' MB snapshot'); } catch (_) {}
      } else {
        // A restored guest's clock is the snapshot's, and its NIC disagrees with v86's fresh
        // adapter until the link bounces.
        runRaw({ script: 'date -s @' + Math.floor(Date.now() / 1000) + ' >/dev/null; ip link set eth0 down; ip link set eth0 up; udhcpc -i eth0 -t 3 -n -q >/dev/null 2>&1; true', timeoutMs: 30000 }).catch(() => {});
      }
      touch();
      return true;
    })();
    startP.catch(() => { startP = null; if (state !== 'elsewhere') setState('error', 'start failed'); });
    return startP;
  }
  function onWorker(m, resolve, reject) {
    if (!m) return;
    if (m.t === 'status') {
      if (m.state === 'ready') { setState('ready'); resolve && resolve(); }
      else if (m.state === 'error') { setState('error', m.detail); reject && reject(new Error(m.detail)); }
      else setState(m.state, m.detail);
      return;
    }
    if (m.t === 'lazy-read') { lazyRelay(m.key); return; }
    if (m.t === 'term-out') { if (term) term.write(m.data); else termBacklog.push(m.data); return; }
    if (m.t === 'exec-start') { const x = execs.get(m.id); if (x) x.pid = m.pid; emit(); return; }
    if (m.t === 'exec-out') { const x = execs.get(m.id); if (x) { (m.fd === 1 ? x.out : x.err).push(m.data); x.bytes += m.data.length; } return; }
    if (m.t === 'exec-exit' || m.t === 'exec-fail') { const x = execs.get(m.id); if (x) x.finish(m); return; }
    if (m.t === 'fs-result' || m.t === 'save-result') { const f = rpc.get(m.rid); if (f) { rpc.delete(m.rid); f(m); } return; }
    if (m.t === 'stats') { stats = m; emit(); }
  }
  const termBacklog = [];
  // A lazy file's first read (vm-worker.js): the tools worker owns the folder adapters, so the
  // request goes there (sandpie-worker.js 'vm-lazy-read') and the bytes come back through
  // conversations.js → onLazyData. Bounded, so a lost reply cannot hang the guest's read.
  const lazyTimers = new Map();
  function lazyRelay(key) {
    const m = /^sp:([^:]+):[^:]*:([\s\S]+)$/.exec(key);
    const fail = (error) => { clearTimeout(lazyTimers.get(key)); lazyTimers.delete(key); try { worker.postMessage({ t: 'lazy-data', key, error }); } catch (_) {} };
    if (!m || !window._sandpieWorker) { fail('no tools worker'); return; }
    lazyTimers.set(key, setTimeout(() => fail('timed out reading the file'), 120000));
    try { window._sandpieWorker.postMessage({ type: 'vm-lazy-read', key, share: m[1], rel: m[2] }); } catch (e) { fail(String(e.message || e)); }
  }
  function onLazyData(p) {
    if (!p || !lazyTimers.has(p.key)) return;
    clearTimeout(lazyTimers.get(p.key)); lazyTimers.delete(p.key);
    const tr = p.bytes ? [p.bytes.buffer] : [];
    try { worker.postMessage({ t: 'lazy-data', key: p.key, bytes: p.bytes, error: p.error }, tr); } catch (_) {}
  }
  function call(msg, transfer) {
    return new Promise((resolve) => { const id = ++rid; rpc.set(id, resolve); worker.postMessage(Object.assign({ rid: id }, msg), transfer || []); });
  }
  async function snapshot() {
    if (!worker) throw new Error('not running');
    // Empty the share first: its files live in the folders they came from, and a snapshot
    // must not carry a second copy of them.
    await runRaw({ script: 'rm -rf /sp/* /sp/.[!.]* 2>/dev/null; true', timeoutMs: 60000 });
    shareEpoch++;
    const r = await call({ t: 'save' });
    if (!r.ok) throw new Error(r.error || 'save failed');
    return await writeSnap(r.state);
  }
  let shareEpoch = 0;   // bumped when the share is emptied: the tools worker's copy ledgers are stale
  async function stop(save) {
    if (!worker) { releaseLock(); setState(enabled() ? 'stopped' : 'off'); return; }
    for (const x of execs.values()) { try { worker.postMessage({ t: 'kill', id: x.id, sig: 9 }); } catch (_) {} }
    if (save) { try { setState('saving'); await snapshot(); } catch (_) {} }
    try { worker.postMessage({ t: 'stop' }); } catch (_) {}
    try { worker.terminate(); } catch (_) {}
    worker = null; startP = null; clearTimeout(idleTimer);
    releaseLock();
    setState(enabled() ? 'stopped' : 'off');
  }
  function touch() {
    lastUse = Date.now(); clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!execs.size && Date.now() - lastUse >= IDLE_MS) stop(true); else touch(); }, IDLE_MS);
  }

  // ---- commands --------------------------------------------------------------------------
  // runRaw: one command, no queueing (internal housekeeping).
  function runRaw({ script, root, home, env, timeoutMs, conv, title }) {
    const id = String(++execSeq);
    return new Promise((resolve) => {
      const x = { id, conv: conv || '', title: title || '', script, started: Date.now(), out: [], err: [], bytes: 0, pid: 0 };
      let timer = null;
      x.finish = (m) => {
        clearTimeout(timer); execs.delete(id);
        const cat = (a) => { const n = a.reduce((s, b) => s + b.length, 0), u = new Uint8Array(n); let o = 0; for (const b of a) { u.set(b, o); o += b.length; } return new TextDecoder().decode(u); };
        const res = { code: m.t === 'exec-fail' ? 127 : m.code, sig: m.sig || 0, error: m.t === 'exec-fail' ? m.error : '', stdout: cat(x.out), stderr: cat(x.err), ms: Date.now() - x.started, timedOut: !!x.timedOut };
        if (conv) { recent.unshift({ conv, title: x.title, script: String(script).split('\n')[0].slice(0, 120), code: res.code, ms: res.ms, at: Date.now() }); recent.length = Math.min(recent.length, 20); }
        emit(); touch(); resolve(res);
      };
      execs.set(id, x);
      if (timeoutMs) timer = setTimeout(() => { x.timedOut = true; try { worker.postMessage({ t: 'kill', id, sig: 9 }); } catch (_) {} }, timeoutMs);
      worker.postMessage({ t: 'exec', id, script, root: root || '', home: home || '', env: Object.assign({ TERM: 'dumb', PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8' }, env || {}) });
      emit();
    });
  }
  // Device-wide limit, then one at a time per conversation.
  async function slot() { if (running < MAX_RUNNING) { running++; return; } await new Promise((r) => waitq.push(r)); running++; }
  function unslot() { running--; const n = waitq.shift(); if (n) n(); }
  function exec(req) {
    const conv = req.conv || '';
    const prev = convChains.get(conv) || Promise.resolve();
    const p = prev.catch(() => {}).then(async () => {
      await start();
      await slot();
      try { return await runRaw(req); } finally { unslot(); }
    });
    convChains.set(conv, p.catch(() => {}));
    return p;
  }
  // Installed packages live in RAM, so they survive a reload only through a snapshot. After an
  // agent command that changed the package database, snapshot once the VM has been quiet for
  // 5 s (no command running, no request from the tools worker): a snapshot empties the share,
  // which must never happen in the middle of a run_vm's copy-in / command / copy-out.
  let apkStamp = null, lastReq = 0, autosaveT = null;
  const apkStampNow = async () => { const r = await runRaw({ script: 'stat -c %Y /lib/apk/db/installed 2>/dev/null', timeoutMs: 10000 }); return r.stdout.trim(); };
  async function maybeAutosave() {
    let now; try { now = await apkStampNow(); } catch (_) { return; }
    if (apkStamp === null) { apkStamp = now; return; }
    if (now === apkStamp) return;
    clearTimeout(autosaveT);
    const tryNow = async () => {
      if (!worker) return;
      if (execs.size || Date.now() - lastReq < 5000) { autosaveT = setTimeout(tryNow, 2000); return; }
      try { setState('saving', 'packages changed'); const n = await snapshot(); apkStamp = await apkStampNow(); setState('ready', 'saved ' + (n / 1048576).toFixed(0) + ' MB snapshot'); } catch (e) { setState('ready', 'snapshot failed: ' + e.message); }
    };
    autosaveT = setTimeout(tryNow, 2000);
  }
  function killConv(conv) { for (const x of execs.values()) if (x.conv === conv) { try { worker.postMessage({ t: 'kill', id: x.id, sig: 9 }); } catch (_) {} } }

  // ---- the tools worker's door -------------------------------------------------------------
  // payload {type:'vm-request', id, args:{op, …}} → reply({ok, value} | {ok:false, error})
  async function handleWorkerMessage(pr, reply) {
    const a = (pr && pr.args) || {};
    try {
      if (!enabled()) { reply({ ok: false, error: 'EVMOFF: the VM is off on this device. The user enables it by typing >>> vm on.' }); return; }
      lastReq = Date.now();
      if (a.op === 'exec') { const v = await exec(a); lastReq = Date.now(); reply({ ok: true, value: v }); maybeAutosave(); return; }
      if (a.op === 'kill') { killConv(a.conv || ''); reply({ ok: true, value: true }); return; }
      if (a.op === 'epoch') { await start(); if (apkStamp === null) maybeAutosave(); reply({ ok: true, value: shareEpoch }); return; }
      if (a.op === 'fs') {
        await start();
        const r = await call({ t: 'fs', op: a.fsop, path: a.path, bytes: a.bytes }, a.bytes ? [a.bytes.buffer] : []);
        lastReq = Date.now();
        reply(r.ok ? { ok: true, value: r.value, epoch: shareEpoch } : { ok: false, error: r.error });
        return;
      }
      reply({ ok: false, error: 'unknown vm op ' + a.op });
    } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
  }

  // ---- the view (side pane) ----------------------------------------------------------------
  function loadXterm() {
    if (window.Terminal && window.FitAddon) return Promise.resolve();
    const b = BASE();
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = b + 'xterm.css'; document.head.appendChild(css);
    // xterm's DOM renderer measures glyph widths in a div it appends straight to <body>:
    // position:absolute; top:-50000px; width:50000px. In the app's body that made the page
    // 50000 px wide (scrollbars everywhere once the VM view opened). Fixed, it still measures
    // but no longer counts toward the page's scroll area.
    const fix = document.createElement('style');
    fix.textContent = 'body > div[style*="top: -50000px"][style*="width: 50000px"] { position: fixed !important; }';
    document.head.appendChild(fix);
    const js = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('could not load ' + src)); document.head.appendChild(s); });
    return js(b + 'xterm.js').then(() => js(b + 'xterm-addon-fit.js'));
  }
  const fmtMs = (ms) => ms < 1000 ? ms + ' ms' : ms < 60000 ? (ms / 1000).toFixed(1) + ' s' : Math.floor(ms / 60000) + ' min ' + Math.round(ms % 60000 / 1000) + ' s';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function openView() {
    try { if (typeof sidePanel !== 'undefined' && sidePanel && sidePanel.isOpen) sidePanel.close(); } catch (_) {}
    try { if (window.opfs && opfs.closeFile) opfs.closeFile(); } catch (_) {}
    const pane = document.createElement('div');
    pane.className = 'file-viewer side fv-panel vm-view';
    pane.setAttribute('data-chrome', '');
    pane.style.cssText = 'display:flex;flex-direction:column;height:100%;';
    pane.innerHTML =
      '<div class="fv-header artifact-header" style="width:100%;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:2px 8px;flex:none;font:11px monospace;color:var(--sp-text-dim);background:var(--sp-panel);border-bottom:1px solid var(--sp-border);">' +
        '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Linux VM</span>' +
        '<button class="artifact-icon-btn" data-a="start" title="Start">▶</button>' +
        '<button class="artifact-icon-btn" data-a="stop" title="Stop (saves a snapshot)">■</button>' +
        '<button class="artifact-icon-btn" data-a="snap" title="Save snapshot now">💾</button>' +
        '<button class="artifact-icon-btn" data-a="close" title="Close view (the VM keeps running)">✕</button>' +
      '</div>' +
      '<div class="vm-state" style="flex:none;width:100%;box-sizing:border-box;padding:6px 10px;font:12px var(--sp-font-mono, monospace);color:var(--sp-text-dim);border-bottom:1px solid var(--sp-border);"></div>' +
      '<div class="vm-acts" style="flex:none;width:100%;box-sizing:border-box;max-height:30%;overflow:auto;padding:4px 10px;font:12px monospace;border-bottom:1px solid var(--sp-border);"></div>' +
      '<div class="vm-term" style="flex:1;width:100%;box-sizing:border-box;min-height:0;overflow:hidden;background:var(--sp-terminal-bg);padding:4px;"></div>';
    const host = document.getElementById('messagesSide');
    if (host && !isMobile()) { host.appendChild(pane); host.classList.add('viewer-mode'); document.body.classList.add('viewer-side-open'); }
    else { pane.classList.remove('side'); pane.style.cssText += 'position:fixed;inset:0;z-index:1000;background:var(--sp-bg,#0d1117);'; document.body.appendChild(pane); }
    pane.querySelector('[data-a="close"]').onclick = () => { if (window.opfs && opfs.closeFile) opfs.closeFile(); else pane.remove(); };
    pane.querySelector('[data-a="start"]').onclick = () => start().catch((e) => setState(state, e.message));
    pane.querySelector('[data-a="stop"]').onclick = () => stop(true);
    pane.querySelector('[data-a="snap"]').onclick = async () => { try { const n = await snapshot(); setState(state, 'snapshot ' + (n / 1048576).toFixed(0) + ' MB'); } catch (e) { setState(state, e.message); } };
    const paint = () => {
      if (!pane.isConnected) { listeners.delete(paint); return; }
      const net = location.host ? 'relay ' + location.host + '/wisp' : 'no network';
      pane.querySelector('.vm-state').innerHTML =
        '<b style="color:var(--sp-text)">' + esc(state) + '</b>' + (detail ? ' · ' + esc(detail) : '') +
        ' · ' + ramMb() + ' MB RAM' + (stats.uptimeMs ? ' · up ' + fmtMs(stats.uptimeMs) : '') + ' · ' + esc(net);
      const now = Date.now(), rows = [];
      for (const x of execs.values()) if (x.conv) rows.push('<div>▸ <b>' + esc(x.title || x.conv) + '</b> · ' + esc(String(x.script).split('\n')[0].slice(0, 80)) + ' · ' + fmtMs(now - x.started) + ' <a href="#" data-kill="' + esc(x.id) + '">stop</a></div>');
      if (waitq.length) rows.push('<div>' + waitq.length + ' queued</div>');
      for (const r of recent.slice(0, 8)) rows.push('<div style="color:var(--sp-text-dim)">' + (r.code === 0 ? '✓' : '✗ ' + r.code) + ' ' + esc(r.title || r.conv) + ' · ' + esc(r.script) + ' · ' + fmtMs(r.ms) + '</div>');
      const acts = pane.querySelector('.vm-acts');
      acts.innerHTML = rows.join('') || '<div style="color:var(--sp-text-dim)">No agent commands yet. run_vm calls show here.</div>';
      acts.querySelectorAll('[data-kill]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); try { worker.postMessage({ t: 'kill', id: a.dataset.kill, sig: 9 }); } catch (_) {} }; });
    };
    listeners.add(paint); paint();
    const statsTick = setInterval(() => { if (!pane.isConnected) { clearInterval(statsTick); return; } if (worker) worker.postMessage({ t: 'stats' }); }, 2000);
    loadXterm().then(() => {
      if (!pane.isConnected) return;
      termHost = pane.querySelector('.vm-term');
      if (!term) {
        // xterm needs a concrete colour: read the theme token the pane uses.
        const _termBg = () => getComputedStyle(document.documentElement).getPropertyValue('--sp-terminal-bg').trim() || '#1d1d1b';
        term = new window.Terminal({ convertEol: false, fontSize: 13, fontFamily: '"IBM Plex Mono", monospace', theme: { background: _termBg() }, scrollback: 5000 });
        termFit = new window.FitAddon.FitAddon(); term.loadAddon(termFit);
        term.onData((d) => { if (worker) worker.postMessage({ t: 'term-in', data: d }); });
      }
      term.open(termHost);
      for (const d of termBacklog.splice(0)) term.write(d);
      // The guest's tty learns the size through the agent, never by typing into the user's shell.
      let sized = '', sizeT = null;
      const fit = () => {
        try { termFit.fit(); } catch (_) { return; }
        const want = term.rows + 'x' + term.cols;
        if (want === sized || !worker || state !== 'ready') return;
        clearTimeout(sizeT); sizeT = setTimeout(() => { sized = want; runRaw({ script: 'stty -F /dev/ttyS0 rows ' + term.rows + ' cols ' + term.cols, timeoutMs: 10000 }).catch(() => {}); }, 300);
      };
      setTimeout(fit, 30);
      new ResizeObserver(fit).observe(termHost);
      if (worker && state === 'ready') worker.postMessage({ t: 'term-in', data: '\n' });
    }).catch((e) => { pane.querySelector('.vm-term').textContent = 'Terminal unavailable: ' + e.message; });
  }

  // ---- >>> vm ------------------------------------------------------------------------------
  function register() {
    if (typeof SandpieCommands === 'undefined') return;
    SandpieCommands.register({
      name: 'vm', module: 'vm',
      help: 'Linux VM for what walios cannot run: on | off | start | stop | reset | ram <MB> | status',
      usage: '>>> vm [on|off|start|stop|reset|ram N|status]',
      async run(text, parts) {
        const sub = (parts[1] || 'status').toLowerCase();
        if (sub === 'on') {
          if (window.SandpieAccount && SandpieAccount.isActive && !SandpieAccount.isActive())
            return 'Sign in first: the VM downloads packages through the sandpie relay, which needs a session.';
          localStorage.setItem(ON_KEY, 'on');
          try { window.Sandpie && Sandpie.events && Sandpie.events.emit('tools:changed', { name: 'run_vm' }); } catch (_) {}
          openView();
          start().catch((e) => setState(state, e.message));
          return 'VM enabled on this device (' + ramMb() + ' MB RAM). The agent can now use run_vm; the view is in the side panel. The first start downloads about 16 MB.';
        }
        if (!enabled() && sub !== 'status') return 'The VM is off on this device. Run >>> vm on first.';
        if (sub === 'off') { await stop(true); localStorage.removeItem(ON_KEY); try { Sandpie.events.emit('tools:changed', { name: 'run_vm' }); } catch (_) {} setState('off'); return 'VM disabled on this device (snapshot kept; >>> vm on resumes it, >>> vm reset wipes it).'; }
        if (sub === 'start') { openView(); start().catch((e) => setState(state, e.message)); return 'Starting the VM.'; }
        if (sub === 'stop') { await stop(true); return 'VM stopped (snapshot saved).'; }
        if (sub === 'reset') { await stop(false); try { await caches.delete(CACHE); } catch (_) {} return 'VM reset: snapshots deleted. The next start boots a fresh image.'; }
        if (sub === 'ram') {
          const n = Number(parts[2]);
          if (![256, 512, 1024, 1536, 2048].includes(n)) return 'Usage: >>> vm ram 256|512|1024|1536|2048';
          await stop(true); localStorage.setItem(RAM_KEY, String(n));
          return 'RAM set to ' + n + ' MB. The next start boots once at this size (other sizes keep their own snapshot).';
        }
        if (!enabled()) return 'The VM is off on this device. Run >>> vm on to enable it.';
        // The view of an enabled machine is a running one: opening it starts (or restores) it.
        openView();
        start().catch((e) => setState(state, e.message));
        return 'VM: ' + state + (detail ? ' (' + detail + ')' : '') + ', ' + ramMb() + ' MB RAM.';
      },
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register); else register();
  addEventListener('pagehide', () => { try { worker && worker.terminate(); } catch (_) {} });

  window.SandpieVM = { enabled, state: () => state, start, stop, exec, handleWorkerMessage, onLazyData, openView, snapshot, onChange: (f) => { listeners.add(f); return () => listeners.delete(f); } };
})();
