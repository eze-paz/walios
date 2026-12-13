// sandpie-worker.js — Dedicated Web Worker for Pyodide + tools + agent loop.
// Replaces the service worker for all compute: Python, file tools, and the
// cloud LLM agent loop. Communicate via postMessage:
//   IN  {type:'agent', id, config}          → agent run; sends {type:'event', id, event} back
//   IN  {type:'tool', id, name, args, ...}  → single tool; sends {type:'tool_result', id, ...}
//   IN  {type:'abort', id}                  → abort a running agent
//   IN  {type:'cloud-config', provider, dehydrated} → the sync provider's worker config (see core.js SandpieCloudWorkerClient)
//   IN  {type:'cloud-index', index, exempt}  → the dehydrated cloud index
//   OUT {type:'cloud-config-request', id}   → ask the page for the config (first-login race); answered by cloud-config + cloud-config-ack
//       (refresh: true — the token copy got a 401: the page refreshes the token first)
//   IN  {type:'opfs-changed', paths}        → fan out to the Pyodide worker pool (MEMFS refresh)
//   IN  {type:'opfs-removed', paths}        → fan out to the Pyodide worker pool (MEMFS drop)
//   IN  {type:'flush-logs'}                 → replay boot log buffer
//   IN  {type:'tool-modules', urls}        → importScripts plugin tool modules (registerTool)
//   OUT {type:'sandpie-worker-log', ...}    → console relay to page
//   OUT {type:'event', id, event}           → agent event (same NDJSON shapes as SW had)
//   OUT {type:'tool_result', id, result}    → single tool result
//   OUT {type:'forward-to-page', payload}   → relay opfs-deleted-by-python / sw-opfs-changed
// The service worker (sandpie.js) is now minimal: only /opfs/ file serving.

// ---- console relay (Worker → page) ----------------------------------------
const _logBuffer = [];
const _MAX_BUFFER = 200;
function _relayLog(level, args) {
  let text = args.map(a => {
    if (a == null) return String(a);
    if (typeof a === 'string') return a;
    if (a instanceof Error) return (a.stack || a.message || String(a));
    try { return JSON.stringify(a); } catch (_) { return String(a); }
  }).join(' ');
  const MAX_LOG_LEN = 5000;
  if (text.length > MAX_LOG_LEN) text = text.slice(0, MAX_LOG_LEN) + '…';
  const msg = { type: 'sandpie-worker-log', level, text, ts: Date.now() };
  _logBuffer.push(msg);
  if (_logBuffer.length > _MAX_BUFFER) _logBuffer.shift();
  try { self.postMessage(msg); } catch (_) {}
}
// Relay-only: worker console output reaches the page once, via postMessage
// (the page logs it as '[worker] …'). Previously every call ALSO wrote to the
// worker's native console, which Chrome surfaces in the page console too —
// so each worker log appeared twice.
console.log   = (...args) => { try { _relayLog('log',   args); } catch (_) {} };
console.warn  = (...args) => { try { _relayLog('warn',  args); } catch (_) {} };
console.error = (...args) => { try { _relayLog('error', args); } catch (_) {} };
console.info  = (...args) => { try { _relayLog('info',  args); } catch (_) {} };

self.addEventListener('error', (ev) => {
  console.error('uncaught error:', ev.message, 'at', (ev.filename || '?') + ':' + (ev.lineno || '?'), ev.error && ev.error.stack ? '\n' + ev.error.stack : '');
});
self.addEventListener('unhandledrejection', (ev) => {
  const r = ev.reason;
  console.error('unhandled rejection:', r && (r.stack || r.message) || String(r));
});

// Cloud provider config pushed from the page (sync provider → {type:'cloud-config'}):
// {id, displayName, workerModule, workingRoot, teamParent, auth:{…}}. The provider's
// worker module (importScripts'd from provider.workerModule) installs
// self.SandpieCloud — the neutral client every cloud call below goes through. This
// file holds no provider-specific code: see the SandpieCloudWorkerClient contract in
// modules/core.js.
let _cloudCfg = null;
let _cloudCfgReq = null;          // in-flight lazy config request (page round-trip)
let _cloudReqSeq = 0;
const _cloudModulesLoaded = new Set();
function _cloud() { const c = self.SandpieCloud; return (c && _cloudCfg && c.connected()) ? c : null; }
function _cloudName() { const c = self.SandpieCloud; return (_cloudCfg && _cloudCfg.displayName) || (c && c.displayName && c.displayName()) || 'cloud storage'; }
function _cloudRoot() { const c = _cloud(); return c ? c.workingRoot() : ''; }
function _installCloudConfig(data) {
  const prov = data.provider || null;
  if (prov && prov.workerModule && !_cloudModulesLoaded.has(prov.workerModule)) {
    try { importScripts(prov.workerModule); _cloudModulesLoaded.add(prov.workerModule); }
    catch (e) { console.error('[worker] cloud provider module failed to load:', prov.workerModule, (e && e.message) || e); }
  }
  _cloudCfg = prov;
  if (self.SandpieCloud) { try { self.SandpieCloud.configure(prov); } catch (e) { console.error('[worker] cloud configure failed:', (e && e.message) || e); } }
  if (self.SandpieCloud) self.SandpieCloud.refreshAuth = _refreshCloudAuth;
  _dehydrated = !!data.dehydrated;
}
// The provider got a 401 (its token copy expired): ask the page to refresh the token
// and post a fresh config, then the provider retries. Resolves when the page answered
// (or after 15 s); the fresh config is relayed to the Pyodide pool and walios as usual.
let _cloudRefresh = null;
function _refreshCloudAuth() {
  if (_cloudRefresh) return _cloudRefresh;
  const id = ++_cloudReqSeq;
  _cloudRefresh = new Promise((resolve) => {
    const prev = _cloudCfgReq;
    _cloudCfgReq = { id, resolve: (ok) => { if (prev) prev.resolve(ok); resolve(ok); }, timer: setTimeout(() => resolve(false), 15000) };
    try { self.postMessage({ type: 'cloud-config-request', id, refresh: true }); } catch (_) { resolve(false); }
  }).finally(() => { _cloudRefresh = null; });
  return _cloudRefresh;
}

// Dehydrated-cloud state (opt-in JIT hydration). When on, the page stops
// bulk-downloading and pushes the cloud INDEX here; files are fetched lazily on
// first touch. See the hydration helpers further down. Default off ⇒ no change.
let _dehydrated = false;
// ---- Cloud listings (there is no cloud index) ----
// "What is in this cloud folder" is asked when something needs it: the page (dropbox.js lsDir),
// a walios bridge (opfs-worker.js lsDir, through 'host-req' cloud-ls) or the VM file list. One
// list_folder call per folder through this worker's cloud client (self.SandpieCloud, which
// refreshes an expired token itself); recursive only for an explicit operation on one folder.
// Workspace rel <-> cloud name: archived chat bodies are .jsonl here and .txt in the cloud
// (dropbox.js relToCloud).
const _ARCH_TXT = /^sandpie\/conversations\/archived\/[^/]+\.txt$/i;
// -> index-shaped { [rel]: { kind: 'file'|'folder', name, path, size, serverModified } }, rels
// from the workspace root. null = not connected or eager (every file is local), false = no
// such folder in the cloud. Throws on a real failure (never a silent empty listing).
async function _cloudLs(rel, recursive, cap) {
  if (!_dehydrated) return null;
  const c = _cloud();
  if (!c || typeof c.list !== 'function') return null;
  const wr = String(c.workingRoot() || '').replace(/\/+$/, '');
  const dir = String(rel || '').split('/').filter(Boolean).join('/');
  let rows;
  try { rows = await c.list(dir ? wr + '/' + dir : (wr || '/'), { recursive: !!recursive, cap: cap || 0 }); }
  catch (e) { if (e && e.notFound) return false; throw e; }
  const lead = wr ? wr.toLowerCase() + '/' : '/';
  const out = {};
  for (const r of rows || []) {
    const pl = String(r.pathLower || r.path || '').toLowerCase();
    if (!pl.startsWith(lead)) continue;
    let p = String(r.path || pl).slice(lead.length);
    if (!p) continue;
    if (_ARCH_TXT.test(p)) p = p.replace(/\.txt$/i, '.jsonl');
    const folder = r.kind === 'directory' || r.kind === 'folder';
    out[p] = { kind: folder ? 'folder' : 'file', name: p.split('/').pop(), path: r.path, size: folder ? 0 : (r.size || 0), serverModified: folder ? '' : String(r.cloudMtime || '') };
  }
  return out;
}
// Cloud-only files under base (the VM's file list): [{ rel (from base), path, kind, size, mtime }].
async function cloudListUnder(base, cap) {
  const ls = await _cloudLs(base, true, cap);
  const lead = base ? String(base).replace(/\/+$/, '') + '/' : '';
  return Object.entries(ls || {}).map(([p, v]) => ({ rel: p.slice(lead.length), path: p, kind: v.kind, size: v.size, mtime: Date.parse(v.serverModified) || 0 }));
}
let _cloudExempt = ['sandpie/conversations', 'sandpie/memory', 'sandpie/config', 'sandpie/routines', 'sandpie/shared-installed', 'sandpie/shared-incoming', 'sandpie/secrets/vault'];   // app metadata + shared packages, always eager; artifacts|agents stay dehydratable

// Track active agent AbortControllers so abort messages can cancel them.
const _agentAborts = new Map();
// Steering: user messages sent mid-turn are buffered here per agent id and
// spliced into the running loop at the next round boundary (see runAgent).
const _agentSteers = new Map();   // id -> [content, ...]
const _agentCtxs = new Map();     // id -> ctx of the running agent (the page's 'folder' switch finds it here)
// Persist gate (config.persist_gate): the page saves the user message WHILE the turn
// starts, so this run may not append to the JSONL until the page says that save is
// done ('persist-ready', with the line count after it). id -> { promise, resolve, count }
const _persistGates = new Map();


const WORKER_VERSION = '2.40.0-presend';
console.log('[sandpie-worker] boot — version=' + WORKER_VERSION);

// Page-visibility mirror. The worker can't read `document`, so the page forwards
// visibilitychange / Page-Lifecycle freeze into this flag. The per-turn heartbeat
// (see runAgent → _prof) reads it to split a suspension gap into "hidden" (tab
// backgrounded/frozen — the suspicion we're measuring) vs "visible" (foreground
// stall: OS sleep, GC, heavy sync compute).
let _pageHidden = false;
// Points at the CURRENT main-loop turn's _prof while a turn is running (null
// otherwise). Lets the debug ping/block handlers report whether a suspension
// heartbeat is actually live and how much it has recorded — see __ping/__debugBlock.
let _activeProf = null;

// ---- message protocol entry point ------------------------------------------
// ---- tool registry (worker side) --------------------------------------------
// The page's Sandpie.registerTool({ worker: true }) names a script; the page posts
// {type:'tool-modules', urls} and it is importScripts'd here, where the SAME
// script calls Sandpie.registerTool({ name, handler }) (guard on typeof window).
// runTool consults this registry BEFORE its switch, so a registered tool can also
// override a built-in (how a built-in migrates out). handler(args, ctx) returns
// { result } like every tool; ctx.signal is honoured for it: the dispatcher races
// the handler against the abort, so a plugin that ignores the signal cannot keep
// the turn alive. A module that fails to load is logged and skipped — never the
// whole worker.
const _pluginTools = new Map();     // name -> handler
const _pluginModules = new Set();   // urls already imported
self.Sandpie = {
  registerTool(def) {
    const d = def || {};
    const name = String(d.name || '').trim();
    if (!name || typeof d.handler !== 'function') { console.error('[worker] registerTool: name + handler(args, ctx) required', d.name); return false; }
    if (_pluginTools.has(name)) { console.error('[worker] registerTool: "' + name + '" already registered — refused'); return false; }
    _pluginTools.set(name, d.handler);
    return () => { if (_pluginTools.get(name) === d.handler) _pluginTools.delete(name); };
  },
  registeredTools() { return [..._pluginTools.keys()]; },
};

function _loadToolModules(urls) {
  for (const u of (Array.isArray(urls) ? urls : [])) {
    if (!u || _pluginModules.has(u)) continue;
    _pluginModules.add(u);
    try { importScripts(u); console.info('[worker] tool module loaded:', u); }
    catch (e) { console.error('[worker] tool module FAILED to load (skipped):', u, (e && e.message) || e); }
  }
}
async function _runPluginTool(handler, name, args, ctx) {
  const signal = ctx && ctx.signal;
  if (signal && signal.aborted) return { result: 'Error: ' + name + ' aborted — the turn was stopped.' };
  let onAbort = null;
  const aborted = new Promise((resolve) => {
    if (!signal) return;
    onAbort = () => resolve({ result: 'Error: ' + name + ' aborted — the turn was stopped.' });
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const out = await Promise.race([Promise.resolve().then(() => handler(args || {}, ctx)), aborted]);
    if (out == null) return { result: '' };
    if (typeof out === 'string') return { result: out };
    if (typeof out === 'object' && 'result' in out) return out;
    return { result: JSON.stringify(out) };
  } catch (e) {
    return { result: 'Error: ' + name + ' failed: ' + ((e && e.message) || String(e)) };
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

self.addEventListener('message', async (event) => {
  const data = event.data;
  if (!data) return;

  if (data.type === 'tool-modules') { _loadToolModules(data.urls); return; }

  // The decrypted vault from the page (modules/secrets.js), re-sent on every change.
  if (data.type === 'secrets-config') { try { self.SandpieSecretsWorker && self.SandpieSecretsWorker.configure(data); } catch (_) {} return; }

  if (data.type === 'flush-logs') {
    for (const msg of _logBuffer) { try { self.postMessage(msg); } catch (_) {} }
    return;
  }

  if (data.type === 'cloud-config') {
    // The sync provider's worker-side config (token/namespaces live inside
    // provider.auth and are the provider module's business). Relayed verbatim to
    // the Pyodide pool and the walios OPFS bridges, which hydrate cloud-only files.
    _installCloudConfig(data);
    _waliosBroadcastCloud();
    return;
  }

  // The page's cloud folder listing (dropbox.js lsDir): answered on the port it sent.
  if (data.type === 'cloud-ls' && event.ports && event.ports[0]) {
    const port = event.ports[0];
    _cloudLs(String(data.rel || ''), !!data.recursive)
      .then((list) => port.postMessage({ ok: true, list }), (e) => port.postMessage({ ok: false, error: String((e && e.message) || e) }))
      .finally(() => { try { port.close(); } catch (_) {} });
    return;
  }

  if (data.type === 'cloud-config-ack') {
    // Reply to a lazy config request (tool used before the page pushed the config
    // — first-login OAuth race). The page also posts 'cloud-config' itself when it
    // has one; ok:false means still unconnected, so don't keep waiting.
    if (_cloudCfgReq && _cloudCfgReq.id === data.id) {
      clearTimeout(_cloudCfgReq.timer);
      _cloudCfgReq.resolve(!!data.ok);
      _cloudCfgReq = null;
    }
    return;
  }

  // Test hook (tests/walios/e2e-bridge-stall.mjs): make every walios file bridge stall on
  // paths containing data.rel ('' turns it off), optionally with a shorter request budget.
  // Test hook (tests/walios/e2e-vm-persist.mjs): drop every idle shell kernel NOW, as the idle
  // timeout would (saving its VM state first).
  if (data.type === 'walios-debug-reap') { _waliosReap(0); return; }
  // The X display pane (modules/walios-display.js): hand the page a connection to an X server
  // running in walios (127.0.0.1:6000+N in the guest). See _waliosTcpOpen.
  if (data.type === 'walios-tcp-open') { _waliosTcpOpen(event.ports && event.ports[0], data.dport | 0, data.agentId); return; }
  // The display pane's zero-copy path: the page wants Xvfb's framebuffer SharedArrayBuffer
  // (wali-worker.js 'fbuf-open'). Same kernel the pane's X connection went to (agentId).
  if (data.type === 'walios-fbuf-open') { _waliosFbufOpen(event.ports && event.ports[0], data.dport | 0 || 6000, data.agentId); return; }
  if (data.type === 'walios-listening') {
    _waliosListeningAll().then((all) => { try { self.postMessage({ type: 'walios-listening', id: data.id, kernels: all.map((x) => ({ key: x.k.key, last: x.k.last, ports: x.ports, auto: x.auto })) }); } catch (_) {} });
    return; }
  // Test hook (tests/walios/e2e-android-mode.mjs): writes to paths containing data.rel fail with EIO ('' = off).
  if (data.type === 'walios-debug-eio') {
    for (const ow of [..._walios.values()].map((k) => k.ow)) { if (ow) { try { ow.postMessage({ t: 'debug-eio', rel: String(data.rel || '') }); } catch (_) {} } }
    return;
  }
  if (data.type === 'walios-debug-stall') {
    _waliosDebugStall = { t: 'debug-stall', rel: String(data.rel || ''), budgetMs: data.budgetMs | 0 };
    for (const ow of [..._walios.values()].map((k) => k.ow)) { if (ow) { try { ow.postMessage(_waliosDebugStall); } catch (_) {} } }
    return;
  }



  // OPFS edits made outside the tools (page/SW): nothing here mirrors the workspace any
  // more (the Pyodide pool kept MEMFS copies); walios reads OPFS through its bridge.
  if (data.type === 'opfs-removed' && Array.isArray(data.paths)) {
    return;
  }

  if (data.type === 'opfs-changed' && Array.isArray(data.paths)) {
    return;
  }

  // Page → worker visibility mirror. Fed by visibilitychange + Page-Lifecycle
  // freeze/resume on the main thread; read by the per-turn heartbeat to label
  // suspension gaps as hidden (backgrounded) vs visible.
  if (data.type === 'visibility') {
    _pageHidden = !!data.hidden;
    return;
  }

  // DEBUG/VALIDATION: synchronously block THIS (agent) worker's event loop for
  // `ms` (capped 15s) — the same thing a throttled/frozen tab does to it, so the
  // per-turn heartbeat records a real suspension gap. Only reachable via
  // postMessage (never model-triggerable). Run it DURING an active turn:
  //   window._sandpieWorker.postMessage({type:'__debugBlock', ms:6000})
  // Pass {hidden:true} to have the gap counted as hidden-tab instead of a
  // foreground stall (it forces _pageHidden across the next heartbeat tick).
  if (data.type === '__debugBlock') {
    const ms = Math.min(Math.max((+data.ms) || 0, 0), 15000);
    const hadTurn = !!_activeProf;
    const before = _activeProf ? _activeProf.suspendMs : 0;
    const prevHidden = _pageHidden;
    if (data.hidden) _pageHidden = true;          // count the gap as hidden-tab
    const end = Date.now() + ms;
    while (Date.now() < end) { /* busy-block the event loop */ }
    console.warn('[sandpie-worker] __debugBlock: stalled event loop ' + ms + 'ms (hidden=' + !!data.hidden + ', activeTurn=' + hadTurn + ')');
    // Wait past the next heartbeat tick (fires ≤2s after unblock) so it records the
    // gap, then report back what got captured + restore the real visibility.
    setTimeout(() => {
      if (data.hidden) _pageHidden = prevHidden;
      const recorded = _activeProf ? (_activeProf.suspendMs - before) : null;
      try { self.postMessage({ type: 'debug-block-result', version: WORKER_VERSION, ms, hadActiveTurn: hadTurn, stillActive: !!_activeProf, suspendMsRecorded: recorded }); } catch (_) {}
    }, 2600);
    return;
  }

  // DEBUG: report which worker build is live and whether a suspension heartbeat is
  // currently running. window._sandpieWorker.postMessage({type:'__ping'})
  if (data.type === '__ping') {
    try { self.postMessage({ type: 'debug-pong', version: WORKER_VERSION, activeTurn: !!_activeProf, suspendMsSoFar: _activeProf ? Math.round(_activeProf.suspendMs) : null, pageHidden: _pageHidden }); } catch (_) {}
    return;
  }

  if (data.type === 'agent') {
    const { id, config } = data;
    const abortCtl = new AbortController();
    _agentAborts.set(id, abortCtl);
    if (config && config.persist_gate && !_persistGates.has(id)) {
      const g = { count: null }; g.promise = new Promise((r) => { g.resolve = r; }); _persistGates.set(id, g);
    }
    const ctx = {
      emit: (ev) => { try { self.postMessage({ type: 'event', id, event: ev }); } catch (_) {} },
      signal: abortCtl.signal,
      origin: config.origin || '',
      agentId: id,
    };
    _agentCtxs.set(id, ctx);
    try {
      await runAgent(config, ctx);
    } catch (e) {
      ctx.emit({ type: 'error', message: (e && e.message) || String(e), status: e && e.status });
    } finally {
      _agentAborts.delete(id);
      _agentSteers.delete(id);
      _agentCtxs.delete(id);
      _persistGates.delete(id);
      _touchSinks.delete(id);   // stop routing writes to a finished run's sink
      _pageClose(ctx);          // the page tool's session lives for one turn
      // Terminal-path safety net: if runAgent THREW (e.g. a suspended tab's stream
      // died and exhausted retries), emit the profiling report now so the turn's
      // suspend_ms still reaches the panel instead of dying with the failed turn.
      // Idempotent — a no-op if runAgent already emitted on its normal path. Also
      // stops the heartbeat interval.
      try { if (ctx._reportTiming) ctx._reportTiming(); } catch (_) {}
      try { if (ctx._prof && ctx._prof._hbTimer) { clearInterval(ctx._prof._hbTimer); ctx._prof._hbTimer = 0; } } catch (_) {}
    }
    return;
  }

  // Steer: a user message sent while this agent's turn is still running. Buffer
  // it; runAgent drains the buffer at its next round boundary and continues the
  // loop so the model sees it without the turn having to end first.
  // The conversation's folder changed under a running turn (the auto-titler picked one,
  // folders.js applied it while the auto folder was still empty): switch the tools'
  // folder now and tell the model at the next round boundary (ephemeral note).
  if (data.type === 'folder') {
    const ctx = _agentCtxs.get(data.id);
    if (!ctx) return;
    ctx._desktop = data.desktop || null;
    ctx._wsFolder = (typeof data.folder === 'string' && normFilesPath(data.folder)) || null;
    ctx._cloudFolder = (data.cloudFolder && data.cloudFolder.path) ? { path: String(data.cloudFolder.path), team: !!data.cloudFolder.team } : null;
    if (data.note) ctx._folderNote = String(data.note);
    ctx._folderSwitch = { desktop: data.desktop || null, folder: data.folder, cloudFolder: ctx._cloudFolder };
    return;
  }

  // Prompt-cache warm-up (the page's SandpieCacheWarmer): a 1-token request whose
  // prefix — tools + system prompt — is built exactly as a real turn's (walios tool
  // wording, the cache layout's generic tools + "This conversation" tail), so the
  // provider caches the prefix the next turn really sends.
  if (data.type === 'warmup') {
    try {
      const c = data.config || {};
      let tools = Array.isArray(c.tools) ? c.tools : [];
      const layout = _cacheLayout(tools, c.layout);
      let sp = c.systemPrompt;
      if (layout && sp && typeof sp.content === 'string') sp = { ...sp, content: sp.content + layout.block };
      const body = { model: c.model, stream: false, max_tokens: 1, warmup: true, messages: [sp], tools: layout ? layout.tools : tools };
      if (c.session_id) body.session_id = c.session_id;
      fetch(c.url, { method: 'POST', headers: c.headers, body: JSON.stringify(_scrubSurrogates(body)) }).catch(() => {});
    } catch (_) {}
    return;
  }

  if (data.type === 'persist-ready') {
    const g = _persistGates.get(data.id);
    if (g) { if (Number.isFinite(data.count)) g.count = data.count; g.resolve(); }
    return;
  }

  if (data.type === 'steer') {
    if (data.id == null) return;
    const arr = _agentSteers.get(data.id) || [];
    // content: as the conversation stores it; modelContent: its attachments resolved by the
    // page (conversations.js _steerModelContent), what the provider can take
    arr.push({ content: data.content, modelContent: data.modelContent });
    _agentSteers.set(data.id, arr);
    return;
  }

  // Page → worker reply to a share() request (see tool_share below). Resolves the
  // deferred the tool is awaiting with the page's publish result/error.
  if (data.type === 'share-result') {
    const d = _shareReqs.get(data.id);
    if (d) { _shareReqs.delete(data.id); d.resolve({ result: data.result }); }
    return;
  }


  // Page → worker: an ocr() job's progress and result (see tool_ocr).
  if (data.type === 'ocr-progress') {
    const d = _ocrReqs.get(data.id);
    if (d && d.progress) d.progress(data.done, data.total);
    return;
  }
  if (data.type === 'ocr-result') {
    const d = _ocrReqs.get(data.id);
    if (d) { _ocrReqs.delete(data.id); d.resolve(data.result || { ok: false, error: 'empty reply' }); }
    return;
  }
  // Page → worker: a diagram() job's result (see tool_diagram).
  if (data.type === 'diagram-result') {
    const d = _diagramReqs.get(data.id);
    if (d) { _diagramReqs.delete(data.id); d.resolve(data.result || { ok: false, error: 'empty reply' }); }
    return;
  }

  // Page → worker reply to a change_folder() request (see tool_change_folder below).
  // Resolves the deferred the tool is awaiting with the page's accept/deny result.
  if (data.type === 'change-folder-result') {
    const d = _cfReqs.get(data.id);
    if (d) { _cfReqs.delete(data.id); d.resolve({ result: data.result }); }
    return;
  }
  // Page → worker reply to an html_console request (see tool_html_console below).
  if (data.type === 'console-result') {
    const d = _consoleReqs.get(data.id);
    if (d) { _consoleReqs.delete(data.id); d.resolve({ result: data.result }); }
    return;
  }

  // Page → worker reply to an office→PDF conversion the worker asked for on behalf of a
  // walios guest (see _officeConvertGuest below). Carries the PDF bytes or an error.
  if (data.type === 'office-convert-result') {
    const d = _officeReqs.get(data.id);
    if (d) { _officeReqs.delete(data.id); d.resolve(data.payload || { ok: false, error: 'empty reply' }); }
    return;
  }

  // Page → worker reply to a screenshot request (see tool_screenshot below).
  // Carries the whole payload — data URL, dimensions and fidelity caveats.
  if (data.type === 'screenshot-result') {
    const d = _shotReqs.get(data.id);
    if (d) { _shotReqs.delete(data.id); d.resolve(data.payload || { ok: false, error: 'empty reply' }); }
    return;
  }

  // Page → worker reply to a page-tool request (see tool_page below).
  if (data.type === 'page-result') {
    const d = _pageToolReqs.get(data.id);
    if (d) { _pageToolReqs.delete(data.id); d.resolve(data.payload || { ok: false, error: 'empty reply' }); }
    return;
  }

  // Page → worker reply to a fetch-on-demand request (see _pageHydrate).
  if (data.type === 'hydrate-result' || data.type === 'shared-index-result' || data.type === 'shared-remove-result' || data.type === 'heic-result' || data.type === 'plugin-skill-result') {
    const done = _pageReqs.get(data.id);
    if (done) done(data.payload);
    return;
  }

  // Page → worker reply to a VM call (see _vmCall).
  // A lazy VM file's first read (vm.js lazyRelay): read it through the folder adapter of the
  // run that mounted it, and send the bytes back to the page.
  if (data.type === 'vm-lazy-read') {
    (async () => {
      const src = _vmLazySources.get(data.share);
      let bytes = null, error = null;
      if (!src) error = 'no folder registered for this share';
      else { try { bytes = await src.read(data.rel); } catch (e) { error = String((e && e.message) || e); } }
      if (bytes && !(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'vm-lazy-data', key: data.key, bytes, error } }, bytes ? [bytes.buffer] : []); } catch (_) {}
    })();
    return;
  }
  if (data.type === 'vm-result') {
    const d = _vmReqs.get(data.id);
    if (d) d.resolve(data.payload || { ok: false, error: 'empty reply' });
    return;
  }

  // Page → worker reply to a desktop-bridge call (see _desktopCall below).
  if (data.type === 'desktop-result') {
    const d = _desktopReqs.get(data.id);
    if (d) { _desktopReqs.delete(data.id); d.resolve(data.payload || { ok: false, error: 'empty reply' }); }
    return;
  }

  // Page → worker reply to an ask() request (see tool_ask below). Resolves the
  // deferred the tool is awaiting with the user's answers.
  if (data.type === 'ask-result') {
    const d = _askReqs.get(data.id);
    if (d) { _askReqs.delete(data.id); d.resolve({ result: data.result }); }
    return;
  }

  if (data.type === 'tool') {
    const { id, name, args, conversation_file_name, agentId } = data;
    const ctx = { _conversation_file_name: conversation_file_name || 'unknown', emit: () => {} };
    // A conversation's folder on this PC (desktop run config, SandpieDesktop.runConfigFor),
    // as an agent turn has it: lets a single tool call act there (tests drive walios this way).
    if (data.desktop && typeof data.desktop === 'object') ctx._desktop = data.desktop;
    // The same for a workspace folder (tests: a folder-scoped walios kernel, /root = that folder).
    if (typeof data.folder === 'string') ctx._wsFolder = normFilesPath(data.folder) || null;
    // /root/sandpie = the app's store in folder kernels, as every agent turn sets it (tests).
    if (data.shareStore) _waliosSetShareStore(true);
    // Where SANDPIE_TOKEN is minted (an agent turn gets it from its run config; tests pass it here).
    if (typeof data.sandpieTokenUrl === 'string') ctx._sandpieTokenUrl = data.sandpieTokenUrl;
    // The desktop app's local WISP relay, as an agent turn's config carries it (tests: walios
    // sockets leave from this PC through the app's relay, SandpieDesktop.info().wisp).
    if (typeof data.wispUrl === 'string' && /^ws:\/\/127\.0\.0\.1:\d+\/wisp\?/.test(data.wispUrl)) _localWispUrl = data.wispUrl;
    // A caller MAY supply an agentId to attribute file writes: register a touched-file
    // sink so owner-stamped writes (e.g. the walios() tool's) surface as cards, and emit
    // the deduped list when the tool returns — the single-call analogue of runAgent's
    // turn-end emit. Without an agentId this is a bare tool call (nothing surfaces).
    if (agentId != null) { ctx.agentId = agentId; ctx._filesTouched = new Map(); _touchSinks.set(agentId, ctx._filesTouched); }
    let out;
    try { out = await runToolGuarded(name, args || {}, ctx); }
    catch (e) { out = { result: 'Error: ' + (e && e.message || e) }; }
    // A bare tool call may name its page session (args.session) to keep the page across calls.
    if (!(args && args.session)) _pageClose(ctx);
    if (agentId != null) {
      try {
        const files = [...ctx._filesTouched.entries()].filter(([p]) => p && !_ftExcluded(p))
          .sort((a, b) => a[1] - b[1]).map(([path, ts]) => ({ path, ts }));
        if (files.length) self.postMessage({ type: 'files_touched', files, partial: false });
      } catch (_) {}
      _touchSinks.delete(agentId);
    }
    try {
      self.postMessage({
        type: 'tool_result',
        id,
        result: truncateToolResult((out && out.result) || ''),
        artifacts: (out && out.artifacts) || null,
      });
    } catch (_) {}
    return;
  }

  if (data.type === 'abort') {
    const ctl = _agentAborts.get(data.id);
    if (ctl) { try { ctl.abort(); } catch (_) {} }
    // The lazy cloud-config wait (_cloudCfgReq) is NOT resolved here: every chat waiting for
    // the cloud shares it, so stopping chat A answered "not connected" to chat B's read or token
    // refresh (audit W4). Each waiter has its own short timeout; the stopped turn sees its abort
    // when that wait ends. abort-all (everything stops) still unblocks it below.
    return;
  }

  if (data.type === 'abort-all') {
    // Global kill switch (page Stop button): abort EVERY live agent, not just
    // one id. Covers lost/stale ids and any stray loop. Idempotent + cheap:
    // aborting an already-finished ctl is a no-op, and the Map empties itself
    // through each run's normal finally.
    for (const ctl of _agentAborts.values()) { try { ctl.abort(); } catch (_) {} }
    if (_cloudCfgReq) { try { clearTimeout(_cloudCfgReq.timer); _cloudCfgReq.resolve(false); } catch (_) {} _cloudCfgReq = null; }
    return;
  }
});

// -- Direct cloud writes (step 1) -- CLOUDPUSH-BEGIN -------------------------
// A workspace write IS an upload.
//
// Until now a write only marked the file dirty and waited for the page's sync
// pass. That pass is suppressed while a turn is generating and while the tab is
// hidden, so the gap between "the tool said Created" and "the bytes are in
// the cloud" was routinely minutes. And if the dirty mark never reached
// the sync provider (it travels worker -> relay -> a synthetic MessageEvent on
// navigator.serviceWorker), cleanup Pass 2 deleted the file as an orphan with
// no error anywhere. Uploading at write time closes the gap and removes the
// premise of that deletion.
//
// Scope: NOT sandpie/*. That subtree stays with the sync engine, which keeps it
// in OPFS because memory.js and pins.js read it synchronously while building a
// prompt.
//
// Fail-OPEN. A failed upload is logged and swallowed: the file is in OPFS and
// still marked dirty, so the existing engine remains the retry path. This step
// only ever ADDS durability.
function _cloudPushable(rel) {
  const r = String(rel || '').replace(/^\/+/, '');
  if (!r) return false;
  if (r === 'sandpie' || r.startsWith('sandpie/')) return false;   // engine-owned
  if (r.startsWith('.tokens')) return false;
  // SSH private keys are local-only (dropbox.js isLocalOnlyRel; the vault syncs them encrypted)
  if (/^\.ssh\/(?!.*\.pub$)(?!(?:known_hosts(?:\.old)?|config|authorized_keys|environment)$)[^/]+$/i.test(r)) return false;
  return true;
}
// One upload. Resolves true when the cloud has the bytes.
async function _cloudUploadRel(rel, bytes) {
  if (!_cloudPushable(rel)) return false;
  if (!(await _ensureCloud(2000))) return false;
  const cloud = _cloud(); if (!cloud) return false;
  // The page sends workingRoot as localStorage ROOT_KEY || '', and it pushes the
  // token as soon as the worker exists — which can be BEFORE ensureWorkingRoot()
  // has written that key. With an empty root _cloudPathFor() resolves to
  // '/<rel>', i.e. the cloud ROOT, so a write would land outside the workspace
  // entirely. Reading with a bad path merely 404s; writing with one scatters
  // files. Skip instead of guessing: the file stays dirty and the sync engine
  // uploads it to the right place moments later.
  if (!cloud.workingRoot()) {
    console.warn('[cloudpush] no workingRoot yet — leaving ' + rel + ' to the sync engine');
    return false;
  }
  const body = bytes || await opfsReadBytes(rel);
  const dest = _cloudPathFor(rel);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const meta = await cloud.upload(dest, body);
      console.info('[cloudpush] uploaded ' + rel); _lsCacheClear();
      // Without this the dirty mark from the write stayed, and the page's next sync
      // uploaded the same bytes a second time. Reported only if OPFS STILL holds
      // exactly the uploaded bytes (re-read now, compared byte for byte): a write
      // that landed meanwhile, even within the same millisecond, keeps its dirty
      // mark and gets its own upload. The page re-checks the mtime on arrival.
      try {
        const now = await _opfsSnapshot(rel);
        if (now && now.mtime && _sameBytes(body, now.bytes))
          self.postMessage({ type: 'forward-to-page', payload: { type: 'worker-uploaded', rel, mtime: now.mtime, rev: (meta && meta.rev) || '', size: (meta && meta.size != null) ? meta.size : body.byteLength } });
      } catch (_) {}
      return true;
    } catch (e) {
      if (e && e.status == null) { console.warn('[cloudpush] network error for ' + rel + ':', (e && e.message) || e); return false; }
      // Rate limit / 5xx is worth another try. Anything else is a real rejection
      // (bad path, no permission) that retrying cannot fix.
      if (!(e && e.retryable)) { console.warn('[cloudpush] upload refused for ' + rel + ': ' + ((e && e.message) || e)); return false; }
      const ra = (e && e.retryAfterS) || 0;
      await new Promise(function (r) { setTimeout(r, Math.min(ra || (attempt + 1), 5) * 1000); });
    }
  }
  console.warn('[cloudpush] upload gave up after retries: ' + rel);
  return false;
}
async function _opfsSnapshot(rel) {
  const { parts, name } = splitPath(rel);
  const f = await (await (await opfsResolveDir(parts)).getFileHandle(name)).getFile();
  return { mtime: f.lastModified, bytes: new Uint8Array(await f.arrayBuffer()) };
}
function _sameBytes(a, b) {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}
// Best-effort push for the postMessage interceptor, so writers this step does
// not call directly (run_python batches, the walios bridge, office conversion)
// also land in the cloud immediately. Fire-and-forget by necessity: the
// interceptor is synchronous.
function _cloudPushBestEffort(rels) {
  for (const rel of rels) {
    if (!_cloudPushable(rel)) continue;
    Promise.resolve().then(function () { return _cloudUploadRel(rel); }).catch(function () {});
  }
}
// -- CLOUDPUSH-END ------------------------------------------------------------

// ── Touched-file tracking (replaces show_artifact) ─────────────────────────
// Every OPFS write in this worker — direct file tools, copy, python writes
// relayed from the pool — announces itself to the page as a
// forward-to-page/sw-opfs-changed post, STAMPED with the owning run's id
// (`payload.owner` = ctx.agentId). Intercept postMessage ONCE and route each
// write STRICTLY to the sink registered under that owner id — never a global
// "currently-armed" sink. runAgent registers ctx._filesTouched under ctx.agentId
// while it runs and emits the deduped, most-recent-last list at turn end.
//
// WHY owner-keyed, not a shared armed pointer: two conversations run concurrently
// in this single worker (main + side panel, or two open chats). A run_python
// write is relayed from the pool LONG after the tool call returned — by then a
// different conversation's tool may be executing. A shared "currently-armed"
// pointer therefore misattributed that write to whichever chat happened to be
// active (confirmed in Jordi's transcripts: two chats writing files in the same
// <15s windows). Owner-keying makes misattribution IMPOSSIBLE: a path can only
// ever land in the sink whose agentId matches the stamp. An unknown/missing owner
// is dropped (the file just doesn't surface) — it can never reach the wrong chat.
const _touchSinks = new Map();   // agentId → ctx._filesTouched (registered while the run is live)
// System paths never surface: everything under sandpie/ (conversations, memory,
// skills, helper scripts) EXCEPT the user-visible legacy sandpie/artifacts/,
// plus lab/infra trees.
const _ftExcluded = p => (p.startsWith('sandpie/') && !p.startsWith('sandpie/artifacts/'))
  || p.startsWith('looplab-runs/') || p.startsWith('.tokens')
  || /(^|[\\/:])\.git[\\/]/.test(p)    // git's own files (objects, refs, FETCH_HEAD) are not deliverables
  || _ftWork(p);                       // working files (tools.js SCRATCH_NOTE), not results
// .work/ files are still tracked: one the turn's reply names is a result after all
// (the model filed a deliverable there), so it gets its card (see the turn-end emit).
function _ftWork(p) { return /(^|[\\/:])\.work[\\/]/.test(p); }
const _ftUntracked = p => _ftExcluded(p) && !_ftWork(p);
// .work/ must never reach a commit. When the conversation's folder is itself a git repo,
// ".work/" goes into .git/info/exclude: git's local ignore list, never committed (unlike
// .gitignore) and invisible to teammates. Checked at the start and end of every turn,
// which covers every write path (file tools, Python, shell) and a clone or init made
// mid-turn. A repo cloned into a SUBfolder needs nothing: .work/ is outside its tree.
async function _ensureWorkExcluded(ctx) {
  const has = (s) => /^\/?\.work\/?\s*$/m.test(s);
  const add = (s) => s + (s && !s.endsWith('\n') ? '\n' : '') + '# sandpie: working files of conversations (never commit)\n.work/\n';
  try {
    if (_pcFolder(ctx)) {
      const folder = _pcFolder(ctx), opts = { root: folder };
      const g = await _desktopCall('fs.stat', { path: _pcPath('.git', folder), opts }, ctx);
      if (!g.ok || g.value.type !== 'dir') return;
      const p = _pcPath('.git/info/exclude', folder);
      const r = await _desktopCall('fs.read', { path: p, opts }, ctx);
      const cur = r.ok ? String(r.value) : '';
      if (has(cur)) return;
      await _desktopCall('fs.write', { path: p, data: add(cur), opts: Object.assign({ tool: 'git-exclude', label: p, turn: _turnOf(ctx) }, opts) }, ctx);
    } else if (_cfFolder(ctx)) {
      const cf = _cfFolder(ctx), team = { team: !!cf.team };
      const g = await _cfStat(cf.path + '/.git', cf, false);
      if (!g || g.kind === 'file') return;
      const p = cf.path + '/.git/info/exclude';
      let cur = ''; try { const st = await _cfStat(p, cf, false); if (st) cur = _cfText(await _cfRetry(() => _cfClient().download(st.path || p, team))); } catch (_) {}
      if (has(cur)) return;
      await _cfRetry(() => _cfClient().upload(p, new TextEncoder().encode(add(cur)), team));
    } else {
      const base = _wsFolder(ctx) || '';
      const parts = (base ? base.split('/') : []).concat('.git');
      try { await opfsResolveDir(parts, false); } catch (_) { return; }
      const p = (base ? base + '/' : '') + '.git/info/exclude';
      let cur = ''; try { cur = new TextDecoder().decode(await opfsReadBytes(p)); } catch (_) {}
      if (has(cur)) return;
      await opfsWriteText(p, add(cur));
    }
  } catch (e) { try { console.warn('[work] git exclude:', (e && e.message) || e); } catch (_) {} }
}
function _ftNamedInReply(p, texts) {
  const base = String(p).split(/[\\/]/).pop();
  if (!base || base.length < 3 || !texts || !texts.length) return false;
  // The bare name or a .work/ path (with its chat subfolder); "other/dir/name" is another file.
  const re = new RegExp('(^|[^\\w.\\-/\\\\]|\\.work[\\\\/](?:[^\\s\\\\/`*]+[\\\\/])?)' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\w-])', 'i');
  return texts.some(t => re.test(t));
}
const _toOpfsRel = p => String(p || '').replace(/^\/+/, '').replace(/^(?:files|root)\//, '');
// Files of a conversation folder OUTSIDE the workspace surface too, as LOCATED paths:
// "pc:<absolute path>" (a folder on this PC — the page adds its device id) and
// "cloud:<home|team>:<absolute cloud path>" (a Dropbox folder). They go into the same
// owner-keyed sink, so they ride the same partial / turn-end files_touched emits, and
// the page hears each change at once (an open card or viewer refreshes; a delete drops
// the card). owner = a ctx (its sink) or an agent id (the walios bridges have no ctx).
const _isLocated = (p) => /^(pc|cloud):/.test(String(p || ''));
function _ftLoc(owner, located, deleted) {
  try {
    // owner: a ctx, an agent id, or a walios bridge object ({owner, onChanged}: the kernel's bridge
    // carries the running call's agent id; the Python REPL's reports through onChanged).
    let sink = null, bridge = null;
    if (owner && typeof owner === 'object') { if (owner._filesTouched) sink = owner._filesTouched; else { bridge = owner; if (owner.owner != null) sink = _touchSinks.get(owner.owner) || null; } }
    else if (owner != null) sink = _touchSinks.get(owner) || null;
    if (sink) {
      if (deleted) { for (const k of [...sink.keys()]) if (k === located || k.startsWith(located + '/') || k.startsWith(located + '\\')) sink.delete(k); }
      else sink.set(located, Date.now());
    } else if (bridge && !deleted && typeof bridge.onChanged === 'function') { try { bridge.onChanged([located]); } catch (_) {} }
    _postRaw({ type: 'forward-to-page', payload: { type: deleted ? 'located-deleted' : 'located-changed', paths: [located] } });
  } catch (_) {}
}
const _pcLoc = (abs) => 'pc:' + String(abs || '');
const _cfLoc = (cf, abs) => (cf.team ? 'cloud:team:' : 'cloud:home:') + String(abs || '');
const _postRaw = self.postMessage.bind(self);
self.postMessage = function (msg, ...rest) {
  try {
    const p = msg && msg.type === 'forward-to-page' ? msg.payload : null;
    // Strict owner routing — no path is ever recorded without a matching owner.
    if (p && p.owner != null && Array.isArray(p.paths)) {
      const sink = _touchSinks.get(p.owner);
      if (sink) {
        if (p.type === 'sw-opfs-changed') { const t = Date.now(); for (const x of p.paths) sink.set(_toOpfsRel(x), t); }
        else if (p.type === 'opfs-deleted-by-python') { for (const x of p.paths) sink.delete(_toOpfsRel(x)); }
      }
    }
    // A write IS an upload (see DBXPUSH above). Outside the owner-routing block
    // on purpose: it must run for EVERY announced write, owner-stamped or not,
    // so the python, walios and office writers are covered too.
    if (p && p.type === 'sw-opfs-changed' && Array.isArray(p.paths)) {
      _cloudPushBestEffort(p.paths.map(_toOpfsRel));
      // A path written again (by any chat) is no longer "just deleted": stop hiding it, or one
      // chat's delete hid another chat's new file from listings for 5 min (audit W11).
      if (typeof _wsGone !== 'undefined' && _wsGone.size) for (const x of p.paths) {
        const rel = _toOpfsRel(x);
        for (const g of [..._wsGone.keys()]) if (rel === g || rel.startsWith(g + '/')) _wsGone.delete(g);
      }
    }
  } catch (_) {}
  return _postRaw(msg, ...rest);
};

// ---- OPFS helpers ----
async function opfsRoot() { return navigator.storage.getDirectory(); }
function splitPath(p) {
  const parts = String(p).split('/').filter(Boolean);
  const name = parts.pop();
  return { parts, name };
}
async function opfsResolveDir(parts, create) {
  let dir = await opfsRoot();
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: !!create });
  return dir;
}
async function opfsReadBytes(path) {
  const { parts, name } = splitPath(path);
  const dir = await opfsResolveDir(parts);
  const handle = await dir.getFileHandle(name);
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}
// /files/sandpie/ is system-only: exactly these folders may exist there (the
// boot-time allowlist prune enforces it too). Refuse to create anything else —
// a stray sandpie/<x>/ dir would be wiped on the next load anyway.
const SANDBOX_ALLOWED = new Set(['config', 'conversations', 'fonts', 'memory', 'secrets', 'shared-installed', 'skills', 'agents', 'shared-incoming', 'routines']);
async function opfsWriteBytes(path, bytes) {
  const clean = normFilesPath(path);
  if (clean === 'sandpie' || clean.startsWith('sandpie/')) {
    const seg = clean.split('/')[1] || '';
    if (!SANDBOX_ALLOWED.has(seg)) throw new Error('sandpie/ is system-only — allowed folders: ' + [...SANDBOX_ALLOWED].join(', ') + '. Write to the most relevant user folder under /files/ instead.');
  }
  const { parts, name } = splitPath(path);
  const dir = await opfsResolveDir(parts, true);
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(bytes);
  await w.close();
}
async function opfsWriteText(path, text) { await opfsWriteBytes(path, new TextEncoder().encode(text)); }
// ---- O(1) in-place JSONL append (moved from opfs-append-worker.js) ----
// Main-thread createWritable({keepExistingData:true}) is O(new bytes) at the API
// level but several Chromium versions swap-copy the WHOLE file on close() — a
// per-message append to a long conversation would cost O(whole file) on disk.
// FileSystemSyncAccessHandle writes in place at end-of-file (true O(1)) and is
// worker-only, so the completions worker can own conversation persistence with
// no main-thread involvement: it appends each committed message as it is
// emitted, so the on-disk transcript never lags the stream — no throttled
// 1.2s page timer to starve while hidden, no giant backlog to serialize when
// the user hits stop. A SyncAccessHandle takes an EXCLUSIVE lock, so appends to
// a given path are serialized through a per-path promise chain (the page's
// turn-end saveConv is the only other writer, and it runs after the loop ends).
const _appendEncoder = new TextEncoder();
const _appendChains = new Map();
async function opfsAppendText(path, text) {
  const { parts, name } = splitPath(path);
  const dir = await opfsResolveDir(parts, true);
  const handle = await dir.getFileHandle(name, { create: true });
  const access = await handle.createSyncAccessHandle();
  try {
    const bytes = _appendEncoder.encode(text);
    const at = access.getSize();
    let written = 0;
    while (written < bytes.length) {
      const n = access.write(bytes.subarray(written), { at: at + written });
      if (!n) throw new Error('SyncAccessHandle.write wrote 0 bytes');
      written += n;
    }
    access.flush();
  } finally {
    access.close();
  }
}
function enqueueAppend(path, text) {
  const prev = _appendChains.get(path) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => opfsAppendText(path, text));
  const cleanup = next.catch(() => {}).finally(() => { if (_appendChains.get(path) === cleanup) _appendChains.delete(path); });
  _appendChains.set(path, cleanup);
  return next;
}
async function opfsReadText(path) { return new TextDecoder().decode(await opfsReadBytes(path)); }

// ============================================================
// Dehydrated cloud — opt-in JIT hydration
// ============================================================
// When "on-demand file access" is on, the page pushes the cloud index here and
// stops bulk-downloading. Files fault in on first touch: ASYNC for the file
// tools (read_file/load_image/list_files), and SYNCHRONOUSLY (blocking XHR) for
// Pyodide's read() during run_python — only possible in a Web Worker, since sync
// XHR (and responseType on it) is forbidden on the main thread and there is no
// SharedArrayBuffer (no cross-origin isolation in prod). The sandpie/ folder
// (conversations/agents/skills) is EXEMPT and stays on the page's eager sync. Ephemeral:
// hydrated files are recorded in an OPFS manifest and wiped on the next boot.
const _hydratedSet = new Set();       // rels hydrated this session (in-memory; the page owns persistence + flush)
const _hydrating = new Map();         // rel -> Promise (async hydration dedupe)
// Report an OPFS hydration to the page so it can record a sync-state entry
// (enables write-back of later edits) and flush the file on the next boot.
function _reportHydrated(rel) {
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'worker-hydrated', paths: [rel] } }); } catch (_) {}
}

function _relExempt(rel) {
  const r = String(rel).replace(/^\/+/, '').toLowerCase();
    return _cloudExempt.some(p => {
      const pl = String(p).toLowerCase();
      if (r === pl || r.startsWith(pl + '/')) {
        // The archived dir is fully on-demand (bodies AND metas): the Archive tab
        // lists ids from file names and fetches one page of metas at a time;
        // open/unarchive/delete fetch what they touch.
        if (r.startsWith('sandpie/conversations/archived/')) return false;
        // Archived memory copies (.pruned/) are on-demand: nothing builds the prompt
        // from them; only restore and the Settings Archived list read one.
        if (r.startsWith('sandpie/memory/.pruned/')) return false;
        // Active conversation bodies (.jsonl) are on-demand too: only the metas
        // drive the sidebar; a body is fetched when its chat opens.
        if (r.startsWith('sandpie/conversations/') && r.endsWith('.jsonl')) return false;
        return true;
      }
      return false;
    });
}
async function _opfsGetFile(rel) {
  const { parts, name } = splitPath(rel);
  const dir = await opfsResolveDir(parts);
  return (await dir.getFileHandle(name)).getFile();
}
function _cloudPathFor(rel, entry) {
  if (entry && entry.path) return entry.path;
  return _cloudRoot() + '/' + String(rel).replace(/^\/+/, '');
}
// Async hydration (file tools): the provider's download → OPFS.
async function hydrateAsync(rel) {
  const r = String(rel || '').replace(/^\/+/, '');
  // Team packages come from their hub folder, which only the page can reach
  // (sharing.js holds the hub paths) — ask it.
  if (r.startsWith('sandpie/shared-installed/')) return _pageHydrate(r);
  // The rest of the exempt folders are eagerly synced by the page, so they are
  // already in OPFS; a miss there is a genuine miss, not something to fetch.
  if (!r || _relExempt(r)) return false;
  if (_hydrating.has(r)) return _hydrating.get(r);
  const job = (async () => {
    if (!(await _ensureCloud(2000))) return false;
    const cloud = _cloud();
    // Same guard as the upload path: without a workingRoot the path resolves to
    // the cloud ROOT, and we would fetch (or miss) the wrong file entirely.
    if (!(cloud && cloud.workingRoot())) return false;
    let bytes;
    // notFound: the file genuinely is not there. Any other failure is a transport
    // problem and must not be read as absence.
    try { bytes = await cloud.download(_cloudPathFor(r)); }
    catch (e) { if (e && e.notFound) return false; throw e; }
    await opfsWriteBytes(r, bytes);
    _hydratedSet.add(r); _reportHydrated(r);
    return true;
  })();
  _hydrating.set(r, job);
  try { return await job; } finally { _hydrating.delete(r); }
}
// The ASYNC hydration above serves the file tools (read_file/load_image/etc).

// Build a directory listing from the cloud index (no download) for list_files.
// -- Live cloud reads (step 2) -- CLOUDREAD-BEGIN ----------------------------
// Listings come from the cloud, not from the cloud index. The index was a
// snapshot: empty on a cold boot, stale after another device wrote, and missing
// anything added outside the app. A miss in it read as "the file does not
// exist", which is how a file the cloud holds could look gone. Asking the
// provider costs one round trip and is never wrong.
//
// Cached for a few seconds only, so that listing a folder and then reading its
// entries does not re-list per entry. Any upload clears it (see _cloudUploadRel).
const _lsCache = new Map();
const _LS_TTL_MS = 15000;
function _lsCacheClear() { _lsCache.clear(); }
// Workspace paths deleted here whose cloud copy the page has not removed yet (the delete
// reaches Dropbox through the page's sync, a moment later). Until then the cloud listing
// still had them: delete_file said "Deleted" and the next list_files showed the file again.
const _wsGone = new Map();   // rel → when
const _WS_GONE_MS = 5 * 60 * 1000;
function _wsGoneHides(rel) {
  const now = Date.now();
  for (const [p, t] of _wsGone) {
    if (now - t > _WS_GONE_MS) { _wsGone.delete(p); continue; }
    if (rel === p || rel.startsWith(p + '/')) return true;
  }
  return false;
}
async function _cloudEntriesUnder(norm, recursive) {
  const rows = await _cloudEntriesUnderRaw(norm, recursive);
  return _wsGone.size ? rows.filter((e) => !_wsGoneHides(e.path)) : rows;
}
async function _cloudEntriesUnderRaw(norm, recursive) {
  const base = String(norm || '').replace(/^\/+|\/+$/g, '');
  // Team packages (exempt from the personal listing below, listed from the hub
  // through the page) don't depend on the workspace token.
  let shared = [];
  try { shared = await _sharedEntriesUnder(base, recursive); } catch (_) {}
  if (!(await _ensureCloud(2000))) return shared;
  const root = _cloudRoot();
  if (!root) return shared;
  const key = base + '|' + (recursive ? 'r' : 'f');
  const hit = _lsCache.get(key);
  // The cache holds the workspace rows only; the shared apps are asked of the page every
  // time (a cached copy showed an app, or a file of one, for 15s after rm had deleted it,
  // and walios's rmdir then saw the folder as not empty).
  if (hit && Date.now() - hit.t < _LS_TTL_MS) return hit.rows.concat(shared);
  let raw;
  try { raw = await _cloudListFolder(root + (base ? '/' + base : ''), recursive, false); }
  catch (e) { console.warn('[cloudread] list failed for /' + base + ':', (e && e.message) || e); return shared; }
  const prefix = (root + '/').toLowerCase();
  const out = [];
  for (const r of raw) {
    const full = String(r.path || '');
    if (!full.toLowerCase().startsWith(prefix)) continue;
    const rel = full.slice(root.length + 1);
    if (!rel || _relExempt(rel)) continue;
    out.push({ path: rel, kind: r.kind, size: r.size, cloudMtime: r.cloudMtime });
  }
  _lsCache.set(key, { t: Date.now(), rows: out });
  return out.concat(shared);
}
// -- CLOUDREAD-END ------------------------------------------------------------
// Flushing last session's hydrated copies is now PAGE-side (the sync provider's
// dehydratePurge() on boot) — it knows sync state, so it can skip files with
// unsynced edits. The worker no longer persists a manifest or wipes on boot.

// ============================================================
// Tool implementations
// ============================================================
const MAX_TOOL_RESULT_BYTES = 30 * 1024;
// Monotonic counter for fallback tool_call_ids (avoid duplicates across rounds).
let _toolCallSeq = 0;
function truncateToolResult(result) {
  if (typeof result !== 'string') { try { result = JSON.stringify(result); } catch { result = String(result); } }
  const bytes = new TextEncoder().encode(result);
  if (bytes.length <= MAX_TOOL_RESULT_BYTES) return result;
  return new TextDecoder().decode(bytes.slice(0, MAX_TOOL_RESULT_BYTES)) + "\n\n[truncated: tool result exceeded 30kB]";
}

// ============================================================
// web_search / read_url — public-web access for the model (agentic: the model
// calls these as ordinary tools whenever it wants current information).
// web_search is two-tier:
//   1) PRIMARY — OpenRouter web search (Exa): config.webSearch carries
//      endpoint+key whenever any configured provider is OpenRouter. One cheap
//      non-streaming completion with the `web` plugin; the plugin's search
//      results come back as url_citation annotations and THOSE are returned
//      (title/url/snippet) — the helper model's own text is discarded, so this
//      is a pure search backend for the calling model, not RAG.
//   2) FALLBACK — the multi-engine scrape (DuckDuckGo → DDG-Lite → Brave →
//      Bing → Mojeek) through the user's own /proxy/ route, parsed with bs4 in
//      walios (_sysPython). Used when no OpenRouter key is configured, or the
//      OpenRouter call fails / returns nothing.
// read_url fetches ANY page via /proxy/ and returns its readable text.
// ============================================================
// ---- walios-backed web tools (fetch on the host via /proxy/, parse in walios) ----
// The host worker does the same-origin /proxy/ fetches (session cookies, no CORS),
// then the extraction/parsing runs in the walios Python interpreter (real bs4).
// The parsing runs as a fresh python3 on the app's own walios shell (_sysPython).
const _WS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const _WS_ENGINES = [
  ['duckduckgo', '/proxy/html.duckduckgo.com/html/?q={q}'],
  ['duckduckgo-lite', '/proxy/lite.duckduckgo.com/lite/?q={q}'],
  ['brave', '/proxy/search.brave.com/search?q={q}'],
  ['bing', '/proxy/www.bing.com/search?q={q}&setlang=en'],
  ['mojeek', '/proxy/www.mojeek.com/search?q={q}'],
];

// Host-side /proxy/ fetches (12s each, in parallel, tied to the turn's abort).
async function _proxyFetchPages(urls, ctx) {
  const signal = ctx && ctx.signal;
  return Promise.all(urls.map(async (u) => {
    try {
      const t = AbortSignal.timeout(12000);
      const s = signal ? AbortSignal.any([signal, t]) : t;
      const r = await fetch(u, { headers: { 'User-Agent': _WS_UA, 'Accept-Language': 'en-US,en;q=0.9' }, signal: s });
      const body = r.ok ? await r.text() : '';
      return { status: r.status, ctype: r.headers.get('content-type') || '', body };
    } catch (e) {
      return { error: (signal && signal.aborted) ? 'aborted' : ('fetch error (' + ((e && e.name) || 'Error') + ')') };
    }
  }));
}

// Run one of the walios web scripts: the JSON args reach it as argv[1], and the
// <<<WSJSON>>> marker line is parsed out of stdout.
async function _webPyWalios(code, argsObj, timeoutS, ctx) {
  const r = await _sysPython({ script: code, argJson: argsObj, timeout: timeoutS, signal: ctx && ctx.signal });
  const raw = String(r.out || '');
  if (!raw.includes('<<<WSJSON>>>') && !r.ok) throw new Error(String(r.err || r.out || 'walios python failed').slice(0, 300));
  const m = raw.lastIndexOf('<<<WSJSON>>>');
  if (m < 0) throw new Error(raw.slice(0, 300) || 'no output');
  const line = raw.slice(m + 12);
  const nl = line.indexOf('\n');
  return JSON.parse(nl >= 0 ? line.slice(0, nl) : line);
}

async function _readUrlWalios(url, cap, ctx) {
  const proxied = '/proxy/' + String(url).replace(/^https?:\/\//i, '');
  const pages = await _proxyFetchPages([proxied], ctx);
  return _webPyWalios(_RU_PY_WALIOS, { url, cap, page: pages[0] }, 60, ctx);
}

async function _webSearchWalios(q, n, ctx) {
  const qq = encodeURIComponent(q);
  const pages = await _proxyFetchPages(_WS_ENGINES.map((e) => e[1].replace('{q}', qq)), ctx);
  return _webPyWalios(_WS_PY_WALIOS, { query: q, n, engines: _WS_ENGINES.map((e) => e[0]), pages }, 75, ctx);
}

const _RU_PY_WALIOS = `import json, re, sys
from bs4 import BeautifulSoup

_a = json.loads(sys.argv[1])
_URL = (_a.get("url") or "").strip()
_CAP = max(500, min(int(_a.get("cap") or 8000), 40000))
_page = _a.get("page") or {}
_html = _page.get("body") or ""
_CTYPE = (_page.get("ctype") or "").lower()

def _run():
    if not _URL:
        return {"error": "empty url"}
    if _page.get("error"):
        return {"error": str(_page["error"]) + (" (HTTP %s)" % _page.get("status") if _page.get("status") else "")}
    if _page.get("status") != 200:
        return {"error": "HTTP %s" % _page.get("status")}
    if "html" in _CTYPE or "<html" in _html[:2000].lower():
        soup = BeautifulSoup(_html, "html.parser")
        for t in soup(["script", "style", "noscript", "header", "footer", "nav",
                       "aside", "form", "svg", "iframe"]):
            t.decompose()
        main = soup.find("article") or soup.find("main") or soup.body or soup
        body = re.sub(r"\\n{3,}", "\\n\\n", main.get_text("\\n", strip=True))
        title = soup.title.get_text(strip=True) if soup.title else _URL
    else:
        body = _html
        title = _URL
    return {"url": _URL, "title": title, "text": body[:_CAP], "total": len(body)}

print("<<<WSJSON>>>" + json.dumps(_run()))
`;

const _WS_PY_WALIOS = `import json, re, sys, urllib.parse, base64
from bs4 import BeautifulSoup

_a = json.loads(sys.argv[1])
_QUERY = (_a.get("query") or "").strip()
_N = max(1, min(int(_a.get("n") or 8), 20))
_ENGINES = _a.get("engines") or []
_PAGES = _a.get("pages") or []

def _txt(el, limit=320):
    if not el: return ""
    return " ".join(el.get_text(" ", strip=True).split())[:limit]

def _unwrap(href):
    if not href: return ""
    if href.startswith("//"): href = "https:" + href
    m = re.search(r"[?&](?:uddg|u)=([^&]+)", href)
    if m:
        try: return urllib.parse.unquote(m.group(1))
        except Exception: pass
    return href

def _looks_blocked(html):
    low = html[:5000].lower()
    return any(s in low for s in ("captcha", "challenge-form", "unusual traffic",
                                  "are you a robot", "/sorry/", "detected unusual"))

def _p_ddg_html(html):
    s = BeautifulSoup(html, "html.parser"); out = []
    for r in s.find_all("div", class_="result"):
        a = r.find("a", class_="result__a")
        if not a: continue
        out.append({"title": _txt(a, 200), "url": _unwrap(a.get("href", "")),
                    "snippet": _txt(r.find("a", class_="result__snippet"))})
    return out

def _p_ddg_lite(html):
    s = BeautifulSoup(html, "html.parser"); out = []
    links = s.select("a.result-link")
    snips = [_txt(td) for td in s.select("td.result-snippet")]
    for i, a in enumerate(links):
        out.append({"title": _txt(a, 200), "url": _unwrap(a.get("href", "")),
                    "snippet": snips[i] if i < len(snips) else ""})
    return out

def _p_brave(html):
    s = BeautifulSoup(html, "html.parser"); out = []
    for d in s.select("div[data-pos], div.snippet"):
        a = d.find("a", href=True)
        if not a: continue
        t = d.select_one(".title, .snippet-title, .url") or a
        out.append({"title": _txt(t, 200), "url": a.get("href", ""),
                    "snippet": _txt(d.select_one(".snippet-description, .snippet-content, p"))})
    return out

def _unwrap_bing(href):
    # bing.com/ck/a?...&u=a1<base64url>... redirect -> the real URL
    m = re.search(r"bing\\.com/ck/.*[?&]u=a1([A-Za-z0-9_-]+)", href or "")
    if not m: return href
    try:
        raw = m.group(1); raw += "=" * (-len(raw) % 4)
        u = base64.urlsafe_b64decode(raw).decode("utf-8", "replace")
        return u if u.startswith("http") else href
    except Exception:
        return href

def _p_bing(html):
    s = BeautifulSoup(html, "html.parser"); out = []
    for li in s.select("li.b_algo"):
        a = li.select_one("h2 a") or li.find("a", href=True)
        if not a: continue
        out.append({"title": _txt(a, 200), "url": _unwrap_bing(a.get("href", "")),
                    "snippet": _txt(li.select_one(".b_caption p") or li.find("p"))})
    return out

def _p_mojeek(html):
    s = BeautifulSoup(html, "html.parser"); out = []
    for li in s.select("ul.results-standard li"):
        a = li.select_one("h2 a") or li.find("a", href=True)
        if not a: continue
        out.append({"title": _txt(a, 200), "url": a.get("href", ""),
                    "snippet": _txt(li.select_one("p.s") or li.find("p"))})
    return out

_PARSERS = {"duckduckgo": _p_ddg_html, "duckduckgo-lite": _p_ddg_lite, "brave": _p_brave,
            "bing": _p_bing, "mojeek": _p_mojeek}

def _valid(r):
    u = r.get("url", "")
    return bool(r.get("title")) and u.startswith("http") and "duckduckgo.com/l/" not in u

def _dedupe(rows):
    seen = set(); out = []
    for r in rows:
        k = re.sub(r"#.*$", "", r["url"]).rstrip("/")
        if k in seen: continue
        seen.add(k); out.append(r)
    return out

def _run():
    if not _QUERY:
        return {"error": "empty query", "results": [], "tried": []}
    tried = []
    for i, name in enumerate(_ENGINES):
        parse = _PARSERS.get(name)
        page = _PAGES[i] if i < len(_PAGES) else {}
        if not parse or not page: continue
        if page.get("error"):
            tried.append("%s: %s" % (name, page["error"])); continue
        html = page.get("body") or ""
        if page.get("status") != 200 or not html:
            tried.append("%s: no/non-200 response" % name); continue
        if _looks_blocked(html):
            tried.append("%s: blocked/captcha page" % name); continue
        try:
            rows = _dedupe([r for r in parse(html) if _valid(r)])
        except Exception as e:
            tried.append("%s: parse error (%s)" % (name, type(e).__name__)); continue
        if rows:
            return {"engine": name, "query": _QUERY, "results": rows[:_N], "tried": tried}
        tried.append("%s: 0 results" % name)
    return {"engine": None, "query": _QUERY, "results": [], "tried": tried}

print("<<<WSJSON>>>" + json.dumps(_run()))
`;

// PRIMARY backend: OpenRouter's Exa-backed `web` plugin. One non-streaming
// completion on a cheap helper model; the plugin attaches the raw search
// results as url_citation annotations, which are returned as {title,url,
// snippet} — the helper's answer text is ignored. Returns null when no
// OpenRouter provider is configured; throws on any request failure so the
// caller can fall back to the scrape chain.
async function _webSearchOpenRouter(query, n, ctx) {
  const ws = ctx && ctx._agentConfig && ctx._agentConfig.webSearch;
  if (!ws || !ws.url || (!ws.apiKey && !ws.server)) return null;
  let signal = ctx && ctx.signal;
  try {   // cap the search call at 30s without detaching from the turn's abort
    const t = AbortSignal.timeout(30000);
    signal = signal ? AbortSignal.any([signal, t]) : t;
  } catch (_) {}
  const body = {
    model: ws.model,
    messages: [{ role: 'user', content: String(query) }],
    plugins: [{ id: 'web', max_results: n }],
    max_tokens: 64, stream: false,
    session_id: 'WebSearch:' + (ctx && ctx._sessionId),   // parent-session marker (same convention as the localizer)
  };
  // ws.server: sandpie's own /api/web-search (server-held OpenRouter key,
  // session cookie auth). Same response shape as OpenRouter's.
  const r = ws.server
    ? await fetch(ws.url, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(_scrubSurrogates({ query: String(query), max_results: n })), signal,
      })
    : await fetch(ws.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ws.apiKey },
        body: JSON.stringify(_scrubSurrogates(body)), signal,
      });
  if (ws.server && r.status === 401) return null;   // not signed in: scrape tier, no error note
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw new Error('HTTP ' + r.status + (txt ? ' — ' + txt.replace(/\s+/g, ' ').slice(0, 200) : ''));
  }
  const j = await r.json();
  if (j && j.error) throw new Error(String((j.error && j.error.message) || JSON.stringify(j.error)).slice(0, 200));
  const msg = j && j.choices && j.choices[0] && j.choices[0].message;
  const anns = (msg && Array.isArray(msg.annotations)) ? msg.annotations : [];
  const seen = new Set(); const out = [];
  for (const a of anns) {
    const c = a && a.type === 'url_citation' && a.url_citation;
    if (!c || !c.url || !/^https?:/i.test(String(c.url))) continue;
    const k = String(c.url).replace(/#.*$/, '').replace(/\/$/, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ title: String(c.title || c.url).slice(0, 200), url: String(c.url),
               snippet: String(c.content || '').replace(/\s+/g, ' ').trim().slice(0, 320) });
  }
  return out.slice(0, n);
}

function _wsFormat(query, engine, results, notes, nourl) {
  const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? '\n   ' + r.snippet : ''}`);
  return `Web results for "${query}" (via ${engine}):\n\n${lines.join('\n\n')}`
    + (notes ? '\n\n' + notes : '')
    + (nourl ? `\n\nTo read a result's full page text, fetch it with curl in run_walios (see "Reading web pages").`
             : `\n\nTo read a result's full page text, call read_url with its URL.`);
}

async function tool_web_search({ query, num_results }, ctx) {
  const q = String(query || '').trim();
  if (!q) return { result: 'Error: "query" is required (plain keywords).' };
  const n = Math.max(1, Math.min(parseInt(num_results, 10) || 8, 20));
  // 1) OpenRouter (Exa) — grounded results, immune to engine blocking/captchas.
  let orNote = '';
  try {
    const or = await _webSearchOpenRouter(q, n, ctx);
    if (or && or.length) return { result: _wsFormat(q, 'OpenRouter web search / Exa', or, '', true) };
    if (or) orNote = 'OpenRouter web search returned no results; fell back to direct engine scraping.';
  } catch (e) {
    if (ctx && ctx.signal && ctx.signal.aborted) return { result: 'Error: web_search aborted — the turn was stopped.' };
    orNote = 'OpenRouter web search failed (' + (((e && e.message) || String(e)).slice(0, 200)) + '); fell back to direct engine scraping.';
    try { console.warn('[web_search] ' + orNote); } catch (_) {}
  }
  // 2) Fallback: multi-engine /proxy/ scrape, parsed in walios.
  try {
    const data = await _webSearchWalios(q, n, ctx);
    if (!data.results || !data.results.length) {
      const why = (data.tried && data.tried.length) ? '\nEngines tried:\n- ' + data.tried.join('\n- ') : '';
      return { result: `No web results for "${q}".${orNote ? '\n' + orNote : ''}${why}\n(If every engine was blocked or unreachable, the /proxy/ route may be unavailable in this deployment.)` };
    }
    return { result: _wsFormat(q, data.engine, data.results, orNote, true) };
  } catch (e) {
    const msg = ((e && e.message) || String(e)).slice(0, 300);
    return { result: 'Error during web_search: ' + msg + (orNote ? '\n(' + orNote + ')' : '') };
  }
}

async function tool_read_url({ url, max_chars }, ctx) {
  if (!url || !String(url).trim()) return { result: 'Error: "url" is required.' };
  try {
    const data = await _readUrlWalios(String(url).trim(), max_chars, ctx);
    if (data.error) return { result: `Could not read ${url}: ${data.error}.\n(The page is fetched via /proxy/; it may be unavailable, blocked, or non-HTML.)` };
    const head = data.title ? `# ${data.title}\n${data.url}\n\n` : `${data.url}\n\n`;
    const more = (data.total > (data.text || '').length)
      ? `\n\n…(showing ${(data.text || '').length} of ${data.total} chars; call read_url again with a larger max_chars to read more)` : '';
    return { result: head + (data.text || '') + more };
  } catch (e) {
    return { result: 'Error during read_url: ' + (((e && e.message) || String(e)).slice(0, 300)) };
  }
}

// ============================================================




// ── Deliverable localization (worker side) ──────────────────────────────────
// The model authors deliverables in ENGLISH (system directive). When the
// conversation has a localize target, show_artifact translates the deliverable's
// TEXT into the user's language so the delivered FILE matches. Fail-OPEN: on any
// error the English file is kept and shown. Text formats are handled directly;
// .docx is round-tripped through python-docx (per paragraph, so paragraph styles
// like Heading survive — intra-paragraph run formatting is not preserved).
const _LOCALIZER_MODEL = 'google/gemini-2.5-flash';
// Resolve an explicit per-deliverable `language` arg (BCP-47 / ISO code) into a
// {code,name} locale for the translator. The page's Reply selector is the
// default; this is ONLY the explicit override on a show_artifact / respond call.
function _langName(code){
  const c = String(code||'').split(/[-_]/)[0].toLowerCase();
  const m = { en:'English',ca:'Catalan',es:'Spanish',fr:'French',de:'German',it:'Italian',pt:'Portuguese',nl:'Dutch',pl:'Polish',zh:'Chinese',ja:'Japanese',ko:'Korean',ru:'Russian',ar:'Arabic',hi:'Hindi',uk:'Ukrainian',tr:'Turkish',sv:'Swedish',no:'Norwegian',da:'Danish',fi:'Finnish',el:'Greek',cs:'Czech',hu:'Hungarian',ro:'Romanian',bg:'Bulgarian',he:'Hebrew',th:'Thai',vi:'Vietnamese',id:'Indonesian',ms:'Malay' };
  return m[c] || c || 'English';
}
function _locFromOverride(code){
  if (!code || !String(code).trim()) return null;
  const cc = String(code).trim().split(/[-_]/)[0] || '';
  if (!cc) return null;
  return { code: cc, name: _langName(cc) };
}
async function _wLocalize(texts, ctx, target) {
  if (!Array.isArray(texts) || !texts.length) return texts;
  const cfg = ctx && ctx._agentConfig;
  if (!cfg || !cfg.url) return texts;
  const loc = target || (ctx && ctx._localize) || {};
  const code = String(loc.code || '').split(/[-_]/)[0].toLowerCase();
  if (!code || code === 'en') return texts;
  // gemini-2.5-flash through the provider endpoint the agent loop already uses
  // (ctx._agentConfig carries url+headers; the managed proxy injects the upstream
  // key and pins the localizer via models.json). The LLM preserves markdown/code
  // natively, so structured items need no special-casing. The per-call `target`
  // (from show_artifact's `language`) wins over the system locale, so a
  // "translate to X" task localizes each deliverable to X, ignoring the system
  // language. Fail-open to English per chunk.
  const tgt = loc.name || code;
  const sys = 'You are a professional translator. Rewrite each string in the input JSON array in fluent, correct ' + tgt + ', whatever language the input is in (translate it if it is another language; fix and clean it if it is already ' + tgt + '). Preserve meaning, tone, markdown/markup, numbers, and code verbatim. Return ONLY a JSON array of the same length and order — no prose, no code fences.';
  const CHUNK = 50;   // keep each request modest (upstream body cap ~1MB)
  const out = [];
  for (let i = 0; i < texts.length; i += CHUNK) {
    const slice = texts.slice(i, i + CHUNK);
    const body = { model: _LOCALIZER_MODEL, messages: [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(slice) }], stream: false, temperature: 0 };
    body.session_id = 'Translate:' + (ctx && ctx._sessionId);   // parent-session marker for /admin/transcripts
    let arr = null;
    try {
      const r = await fetch(cfg.url, { method: 'POST', headers: Object.assign({}, cfg.headers, { 'Content-Type': 'application/json' }), body: JSON.stringify(_scrubSurrogates(body)), signal: ctx && ctx.signal });
      const j = await r.json();
      let content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '[]';
      content = content.replace(/^```(?:json)?/i, '').replace(/```\s*$/i, '').trim();
      arr = JSON.parse(content);
    } catch (e) { console.warn('[wLocalize] chunk failed (keeping English):', (e && e.message) || e); }
    for (let k = 0; k < slice.length; k++) out.push((arr && typeof arr[k] === 'string') ? arr[k] : slice[k]);
  }
  return out;
}
// ---- HTML text-node localization (JS pre/post pass) -------------------------
// Whole HTML documents are NEVER sent to the localizer in one piece: the model
// could truncate or rewrite markup, and a big dashboard would blow the upstream
// ~1MB body cap. Instead split on tags, collect only translatable TEXT nodes,
// batch them through _wLocalize, and reinject — tags, attributes, and
// <style>/<script>/<code>/<pre>/<svg> subtrees stay byte-identical.
const _lxHtmlSkipTags = { style: 1, script: 1, code: 1, pre: 1, svg: 1, noscript: 1, textarea: 1 };
// Decode numeric entities and the named ones LLM-authored pages actually use,
// BEFORE the translatability test — "&#9650; +55.29 &middot; +0.72%" must decode
// to "▲ +55.29 · +0.72%" (no lowercase -> skipped whole), or the entity NAMES
// themselves read as prose ("middot") and drag numeric fragments into the request.
const _lxEntNamed = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  middot: '·', bull: '•', ndash: '–', mdash: '—', hellip: '…',
  deg: '°', times: '×', minus: '−', plusmn: '±', laquo: '«',
  raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  trade: '™', copy: '©', reg: '®', euro: '€', pound: '£',
  yen: '¥', cent: '¢', sect: '§', para: '¶',
  uarr: '↑', darr: '↓', rarr: '→', larr: '←' };
function _lxEntDec(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m0, n) => Object.prototype.hasOwnProperty.call(_lxEntNamed, n) ? _lxEntNamed[n] : m0);
}
// Entity-aware escape: encode < > and BARE & only — an '&' still starting a
// well-formed entity (an unknown named one the decode left alone) must not
// become '&amp;middot;' and render as literal "&middot;" text.
function _lxEntEnc(s) {
  return s.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
          .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function _lxHasLowerWord(t) {
  const w = String(t).split(/\s+/);
  for (let i = 0; i < w.length; i++) {
    const tok = w[i].replace(/^[^\p{L}]+/u, '');   // strip leading punctuation
    if (tok && /^\p{Ll}/u.test(tok)) return true;
  }
  return false;
}
// Graded translatability: a SHORT fragment (≤3 words) is a label/name — translate
// it only when a word BEGINS with a lowercase letter, so tickers and proper nouns
// ("Dow Jones", "WTI Crude", "GC=F") pass through untouched while single common
// words ("Gold") and real prose still translate. Numbers/symbol runs never match.
// This also keeps request size (= cost) down: most dashboard cells are skipped.
function _lxHtmlTranslatable(t) {
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  if (words.length === 1) return /\p{Ll}/u.test(t);
  if (words.length <= 3) return _lxHasLowerWord(t);
  return /\p{Ll}/u.test(t);
}
async function _lxTranslateHtml(html, ctx, target) {
  if (typeof html !== 'string' || !html.trim()) return html;
  const parts = html.split(/(<[^>]*>)/);
  let skip = 0;                                  // depth inside skip-tag subtrees
  const frags = [], refs = [], lead = [], trail = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.charAt(0) === '<') {
      const m = p.match(/^<\s*(\/?)([a-zA-Z][a-zA-Z0-9-]*)/);
      if (m && _lxHtmlSkipTags[m[2].toLowerCase()]) {
        if (m[1]) skip = Math.max(0, skip - 1);
        else if (!/\/>\s*$/.test(p)) skip++;
      }
      continue;
    }
    if (skip) continue;
    const decoded = _lxEntDec(p);
    if (!_lxHtmlTranslatable(decoded.trim())) continue;  // numbers/tickers/short proper nouns pass through
    frags.push(decoded.trim());
    refs.push(i);
    lead.push((p.match(/^\s*/) || [''])[0]);
    trail.push((p.match(/\s*$/) || [''])[0]);
  }
  if (!frags.length) return html;
  const tr = await _wLocalize(frags, ctx, target);
  for (let k = 0; k < refs.length; k++) {
    const t = tr[k];
    if (typeof t === 'string' && t) parts[refs[k]] = lead[k] + _lxEntEnc(t) + trail[k];
  }
  return parts.join('');
}
const _DOCX_LX_EXTRACT = `import sys, json
from docx import Document
d = Document('/files/' + sys.argv[1])
out = []
def para_text(p):
    return ''.join(r.text for r in p.runs)
for p in d.paragraphs:
    t = para_text(p)
    if t.strip(): out.append(t)
for tbl in d.tables:
    for row in tbl.rows:
        for cell in row.cells:
            for p in cell.paragraphs:
                t = para_text(p)
                if t.strip(): out.append(t)
print('<<<LXJSON>>>' + json.dumps(out, ensure_ascii=False))
`;
const _DOCX_LX_REINJECT = `import sys, json
from docx import Document
d = Document('/files/' + sys.argv[1])
tr = json.loads(sys.argv[2])
it = iter(tr)
def setp(p):
    t = ''.join(r.text for r in p.runs)
    if t.strip():
        try: nt = next(it)
        except StopIteration: return
        if p.runs:
            p.runs[0].text = nt
            for r in p.runs[1:]: r.text = ''
for p in d.paragraphs: setp(p)
for tbl in d.tables:
    for row in tbl.rows:
        for cell in row.cells:
            for p in cell.paragraphs: setp(p)
d.save('/files/' + sys.argv[1])
print('LXOK')
`;
// Does this deliverable actually need translation? Returns the resolved target
// locale, or null when the file was already authored in the target language.
// Same predicate as the respond path (_needsTx): author-in-English regime
// translates every non-English target (files are authored English); native
// regime translates only NON-fluent targets (fluent ones authored directly).
function _lxNeeded(ctx, target) {
  const loc = target || (ctx && ctx._localize);
  return _needsTx(loc, ctx) ? loc : null;
}
async function _localizeArtifact(path, ctx, target) {
  const loc = _lxNeeded(ctx, target);
  if (!loc || !loc.code) return;
  // Idempotency per (path,language): never translate the same deliverable twice
  // (a re-show, or an already-translated file), which would garble it.
  ctx._localizedArtifacts = ctx._localizedArtifacts || new Set();
  const lxKey = (target ? 'x:'+target.code : 'd:') + ':' + path;
  if (ctx._localizedArtifacts.has(lxKey)) return;
  ctx._localizedArtifacts.add(lxKey);
  const lower = String(path).toLowerCase();
  const enc = new TextEncoder(), dec = new TextDecoder();
  try {
    if (/\.html?$/.test(lower)) {
      // Whole document through _lxTranslateHtml — a JS pass that splits on tags
      // and translates ONLY text nodes (tags, attributes, <style>/<script>
      // subtrees stay byte-identical). NEVER feed HTML down the prose path
      // below: the blank-line splitter hands CSS/markup blocks to the
      // translator, which shreds the file (Jordi's 2026-08-28 dashboard).
      const text = dec.decode(await opfsReadBytes(path));
      const loc = target || (ctx && ctx._localize) || {};
      const code = String(loc.code || '').split(/[-_]/)[0].toLowerCase();
      if (!code || code === 'en') return;
      const tr = await _lxTranslateHtml(text, ctx, target);
      if (typeof tr !== 'string' || !tr || tr === text) return;
      // Off-turn safety: skip the write-back if the model edited the file meanwhile.
      try { if (dec.decode(await opfsReadBytes(path)) !== text) return; } catch (_) { return; }
      await opfsWriteBytes(path, enc.encode(tr));
      return;
    }
    if (/\.(md|markdown|txt|csv)$/.test(lower)) {
      const text = dec.decode(await opfsReadBytes(path));
      const blocks = text.split(/(\n{2,})/);   // keep separators
      const idx = [], toTr = [];
      blocks.forEach((b, i) => { if (b.trim() && !/^\s+$/.test(b)) { idx.push(i); toTr.push(b); } });
      if (!toTr.length) return;
      const tr = await _wLocalize(toTr, ctx, target);
      // Off-turn safety: the agent loop keeps running while we translated. If the
      // model edited the file meanwhile, writing back would clobber its edit —
      // skip instead (fail-open: the newer English version stays).
      try { if (dec.decode(await opfsReadBytes(path)) !== text) return; } catch (_) { return; }
      idx.forEach((bi, k) => { blocks[bi] = tr[k]; });
      await opfsWriteBytes(path, enc.encode(blocks.join('')));
      return;
    }
    if (/\.docx$/.test(lower)) {
      const sig = ctx && ctx.signal;
      const ex = await _sysPython({ script: _DOCX_LX_EXTRACT, args: [path], timeout: 120, signal: sig });
      const raw = String((ex && ex.out) || '');
      const m = raw.indexOf('<<<LXJSON>>>');
      if (m < 0) { console.warn('[localizeArtifact] docx extract failed:', raw.slice(0, 160)); return; }
      let texts; try { texts = JSON.parse(raw.slice(m + 12).trim()); } catch (_) { return; }
      if (!Array.isArray(texts) || !texts.length) return;
      const tr = await _wLocalize(texts, ctx, target);
      const ri = await _sysPython({ script: _DOCX_LX_REINJECT, args: [path], argJson: tr, timeout: 120, signal: sig });
      if (!/LXOK/.test(String(ri.out || ''))) console.warn('[localizeArtifact] docx reinject failed:', String(ri.err || ri.out || '').slice(0, 160));
      return;
    }
  } catch (e) { console.warn('[localizeArtifact] failed (keeping English):', (e && e.message) || e); }
}

// Off-turn deliverable localization: show_artifact used to AWAIT the whole
// translation (30-45s dead time per HTML dashboard, measured in Jordi's
// 2026-08-28 transcripts) before the turn could continue. Now the tool returns
// immediately (the artifact renders in English), the translation runs on this
// serialized queue (one at a time — ordered write-backs keep re-shows deterministic), and on
// completion the page gets the same sw-opfs-changed ping the other file writers
// use, so an OPEN artifact viewer reloads with the translated file. Fail-open:
// any error just leaves the English deliverable.
let _lxQueue = Promise.resolve();
function _localizeArtifactOffTurn(path, ctx, target) {
  // No translation needed (English target, or a fluent language the model
  // authored directly)? Skip entirely — no badge, no queue slot.
  if (!_lxNeeded(ctx, target)) return;
  // Already translated (re-show)? Skip entirely — no badge flash, no queue slot.
  // Same key _localizeArtifact uses for its own idempotency guard.
  const lxKey = (target ? 'x:' + target.code : 'd:') + ':' + path;
  if (ctx && ctx._localizedArtifacts && ctx._localizedArtifacts.has(lxKey)) return;
  // Tell the page NOW (queued counts as "in progress" — the user sees the English
  // version with a translating badge until the swap), and again when finished so
  // the badge clears even when translation failed (fail-open English stays).
  self.postMessage({ type: 'artifact-localizing', path, state: 'start' });
  _lxQueue = _lxQueue.then(async () => {
    try { await _localizeArtifact(path, ctx, target); } catch (_) {}
    try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [path], owner: ctx && ctx.agentId } }); } catch (_) {}
    self.postMessage({ type: 'artifact-localizing', path, state: 'done' });
  });
}

async function tool_show_artifact({ path, language }, ctx) {
  if (!path) return { result: 'Error: path is required.' };
  const _saOverride = _locFromOverride(language);   // explicit per-deliverable language (eq selector)
  const clean = String(path).replace(/^\/+/, '');
  // Legacy-path fallback: user files moved from /files/<dir>/ to /files/sandpie/<dir>/,
  // so old calls like "artifacts/x.html" resolve against the new prefix too (and
  // vice versa, in case a caller double-prefixes).
  const candidates = [clean];
  if (!clean.startsWith('sandpie/')) candidates.push('sandpie/' + clean);
  else candidates.push(clean.slice('sandpie/'.length));
  for (const p of candidates) {
    let found = false;
    try { await opfsReadBytes(p); found = true; } catch (_) {}
    if (!found) { try { found = await hydrateAsync(p); } catch (_) {} }
    if (found) {
      // TRANSITIONAL SHIM — show_artifact is no longer offered to the model
      // (files it touches surface automatically at turn end; see the
      // 'files_touched' emit in runAgent). A stale session that still calls it
      // just marks the file touched; an explicit `language` override still
      // routes to the localizer so old flows keep their translated deliverable.
      if (ctx && ctx._filesTouched) ctx._filesTouched.set(p, Date.now());
      if (_saOverride && _saOverride.code) _localizeArtifactOffTurn(p, ctx, _saOverride);
      return { result: 'Noted — files you create or edit are shown to the user automatically at the end of the turn; you do not need to call show_artifact.' };
    }
  }
  return { result: 'Error: file not found: ' + clean + '. Write it with python3 in run_walios first.' };
}

// Images are embedded as base64 in the NEXT model request. The upstream gateway
// (NPAW ai-balancer.npaw.com) caps the WHOLE request body at ~1 MB and that limit
// is NOT raisable, so instead of rejecting a large image we downscale + re-encode
// it to fit (see _compressImageToFit / tool_load_image).
//   • IMAGE_MAX_B64_BYTES — per image: the compress-to-fit target (base64).
//     (We no longer cap the WHOLE serialized body client-side. Providers differ in
//      request-size limits, so an oversized body is left to the provider, which
//      answers with HTTP 413; 413 is non-retryable — see RETRYABLE_STATUS below.)
const IMAGE_MAX_B64_BYTES    = 700 * 1024;   // per image: compress-to-fit target
const _fmtBytes = n => n >= 1024 * 1024 ? (n / (1024 * 1024)).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB';
// Downscale + re-encode an image (in the worker, via OffscreenCanvas) until its
// base64 size is at or under `targetB64`. The upstream gateway caps the whole
// request body near 1 MB, so a full-res photo has to be shrunk to fit. Walks
// progressively smaller max-dimensions × JPEG qualities and returns the FIRST that
// fits (so most images keep high resolution/quality), else the smallest achieved.
// Returns { bytes, mime, estB64 } or null if the image can't be decoded here (e.g.
// an SVG) — the caller then falls back to the raw bytes.
async function _compressImageToFit(rawBytes, srcMime, targetB64) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return null;
  let bmp;
  try { bmp = await createImageBitmap(new Blob([rawBytes], { type: srcMime })); }
  catch (_) { return null; }
  const DIMS = [1568, 1024, 768, 512, 384];
  const QUALS = [0.7, 0.5];
  let best = null;
  try {
    for (const maxDim of DIMS) {
      let w = bmp.width, h = bmp.height;
      if (w > maxDim || h > maxDim) {
        if (w >= h) { h = Math.max(1, Math.round(h * maxDim / w)); w = maxDim; }
        else { w = Math.max(1, Math.round(w * maxDim / h)); h = maxDim; }
      }
      const canvas = new OffscreenCanvas(w, h);
      const cx = canvas.getContext('2d');
      cx.fillStyle = '#fff';            // flatten any transparency — JPEG has no alpha
      cx.fillRect(0, 0, w, h);
      cx.drawImage(bmp, 0, 0, w, h);
      for (const q of QUALS) {
        let blob;
        try { blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q }); }
        catch (_) { continue; }
        if (!blob) continue;
        const estB64 = Math.ceil(blob.size / 3) * 4;
        if (estB64 <= targetB64) return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg', estB64 };
        if (!best || estB64 < best.estB64) best = { blob, estB64 };
      }
    }
  } finally { if (bmp && bmp.close) bmp.close(); }
  if (best) return { bytes: new Uint8Array(await best.blob.arrayBuffer()), mime: 'image/jpeg', estB64: best.estB64 };
  return null;
}

async function tool_load_image({ path }, ctx) {
  if (!path) return { result: 'Error: path is required.' };
  let clean = String(path).trim();
  if (!_unlocate(clean)) clean = clean.replace(/^\/+/, '');
  // Only pictures: a workbook, page or text "loaded" as an image reached the model as noise
  // (and its "loaded earlier" note was repeated on every later turn).
  const want = (clean.split('.').pop() || '').toLowerCase();
  if (!/^(jpe?g|png|gif|webp|bmp|avif|heic|heif)$/.test(want)) {
    const how = /^html?$/.test(want) ? 'screenshot("' + clean + '") renders it as an image'
      : want === 'svg' ? 'screenshot("' + clean + '") renders it, or read_file reads its markup'
      : want === 'pdf' ? 'read_file reads its text (ocr("' + clean + '") for a scanned one)'
      : /^tiff?$/.test(want) ? 'ocr("' + clean + '") reads its text; to look at it, save it as PNG with python3 in run_walios (Pillow) and load that'
      : 'read_file reads it';
    return { result: 'Error: load_image shows images only (JPEG, PNG, GIF, WEBP, BMP, AVIF, HEIC); ' + clean + ' is not one. ' + how + '.' };
  }
  // Where the image lives — workspace, PC folder or Dropbox folder — is _ocrSource's call
  // (the shared reader), and the result names it by its located key (_locKey rules): the
  // card under the call reads THAT. It used to get the relative path and look in the
  // workspace, so every image card in a desktop chat said "image not found".
  let imgKey = clean;
  const _sctx = _isSharedPkgPath(path) ? _wsCtx(ctx) : ctx;
  try {
    const src = await _ocrSource(clean, _sctx, '');
    if (src.error) return { result: src.error.replace(/\.?$/, '') + '. Check the path with list_files.' };
    let bytes = src.bytes;
    imgKey = src.key || clean;
    const ext = (clean.split('.').pop() || '').toLowerCase();
    let mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif' }[ext] || 'application/octet-stream';
    // iPhone photos (HEIC/HEIF): no browser but Safari decodes them, so the page converts
    // them to JPEG (heic2any, the same decoder attachments use).
    if (ext === 'heic' || ext === 'heif') {
      const r = await _pageCall('heic-request', { bytes }, 60000);
      if (!(r && r.bytes)) return { result: 'Error: could not convert ' + clean + ' from HEIC to JPEG' + (r && r.error ? ': ' + r.error : '') + '.' };
      bytes = r.bytes; mime = 'image/jpeg';
    }
    // Estimate the base64 payload from the raw byte count. If it's over the
    // per-image target, downscale + re-encode to fit (the gateway caps the body
    // near 1 MB) rather than rejecting. SVG / undecodable → fall through raw.
    // BMP / AVIF are re-encoded as JPEG whatever their size: model APIs take
    // JPEG/PNG/GIF/WEBP only.
    let estB64 = Math.ceil(bytes.length / 3) * 4;
    if (mime === 'image/bmp' || mime === 'image/avif') {
      const c = await _compressImageToFit(bytes, mime, IMAGE_MAX_B64_BYTES);
      if (!c) return { result: 'Error: could not decode ' + clean + ' as an image.' };
      bytes = c.bytes; mime = c.mime; estB64 = c.estB64;
    }
    if (estB64 > IMAGE_MAX_B64_BYTES) {
      const c = await _compressImageToFit(bytes, mime, IMAGE_MAX_B64_BYTES);
      if (c) { bytes = c.bytes; mime = c.mime; estB64 = c.estB64; }
    }
    // No cumulative conversation budget: per-image compression only.
    let bin = ''; const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    const dataUrl = 'data:' + mime + ';base64,' + btoa(bin);
    // Vision gate (yes/no): a text-only model can't use the raw image — asking the
    // vision fallback for a caption keeps the pixels OUT of the context AND gives
    // the model text it can actually reason over. No fallback configured → explain
    // (the page already warned at attach time). Vision-capable models keep the raw
    // image (embedded in the next request as before).
    const _vis = ctx && ctx._agentConfig && ctx._agentConfig.vision;
    if (_vis && !_vis.canSee) {
      const fb = _vis.fallback;
      if (!fb || !fb.endpoint || !fb.apiKey || !fb.model) {
        return { result: 'Error: this model cannot see images and no vision fallback is configured. Attach images to a vision-capable model, or set a vision fallback in Settings \u2192 AI provider.' };
      }
      try {
        const capRes = await _visionFetch(fb, ctx, {
          method: 'POST', credentials: 'omit',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + fb.apiKey },
          body: JSON.stringify({
            model: fb.model,
            messages: [{ role: 'user', content: [
              { type: 'text', text: 'Describe this image in detail for an assistant that cannot see it. Transcribe any visible text verbatim, note layout/figures/tables, and state anything a viewer would need to reason about the image. Be factual and complete.' },
              { type: 'image_url', image_url: { url: dataUrl } },
            ] }],
            max_tokens: 2048,
          }),
          signal: (ctx && ctx.signal) || undefined,
        });
        if (!capRes.ok) {
          let txt = ''; try { txt = (await capRes.text()).slice(0, 300); } catch (_) {}
          return { result: 'Error: vision fallback captioning failed (HTTP ' + capRes.status + (txt ? ': ' + txt : '') + '). If what you need from the image is its TEXT (a scanned page, invoice, form), use ocr("' + clean + '") instead — it reads it on this device.' };
        }
        const cap = await capRes.json();
        const _msg = cap && cap.choices && cap.choices[0] && cap.choices[0].message;
        // Reasoning models (e.g. MiMo V2.5) may spend the budget on chain-of-thought
        // and leave content null — the reasoning fields still hold the full caption.
        let caption = _msg && _msg.content;
        if (!caption && _msg && (Array.isArray(_msg.reasoning_details) || _msg.reasoning)) {
          caption = Array.isArray(_msg.reasoning_details)
            ? _msg.reasoning_details.map(x => (x && x.text) || '').join('\n')
            : _msg.reasoning;
        }
        if (!caption) return { result: 'Error: vision fallback returned no caption.' };
        return { result: 'image:' + imgKey + '\n\n(captioned via ' + fb.model + ' — this model cannot see images):\n\n' + String(caption).trim() };
      } catch (e2) {
        return { result: 'Error: vision fallback captioning request failed (' + ((e2 && e2.message) || e2) + ').' };
      }
    }
    return { result: 'image:' + imgKey, image: { path: imgKey, dataUrl } };
  } catch (e) { return { result: 'Error: file not found: ' + clean + '. Check the path with list_files.' }; }
}

// ---- share() — worker → page round-trip --------------------------------
// Sharing needs the page: the cloud tokens and the OPFS/cloud machinery live in
// sharing.js on the main thread, not in this worker. tool_share posts a
// share-request to the page (forward-to-page relay) and awaits the reply. The
// page (conversations.js) calls SandpieSharing.publish and replies share-result.
// No timeout (like ask()): the consent modal waits for the USER, who may be in
// another tab. A timeout left the modal open — a late Share click published
// while the agent had already reported failure — and invited 5-min retries.
const _shareReqs = new Map();
const _cfReqs = new Map();      // change_folder tool — pending user-consent promises

async function tool_share(args, ctx) {
  const path = String(args.path || '').trim();
  const type = String(args.type || '').toLowerCase();
  const recips = Array.isArray(args.recipients)
    ? args.recipients.map(String).filter(Boolean)
    : (typeof args.recipients === 'string' && args.recipients.trim()
        ? args.recipients.split(',').map(s => s.trim()).filter(Boolean) : []);
  if (!path) return { result: 'Error: "path" is required (OPFS path of the file or folder to share).' };
  if (type !== 'team' && type !== 'p2p') return { result: 'Error: "type" must be "team" or "p2p".' };
  if (!recips.length) {
    return { result: 'Error: "recipients" is required — ' + (type === 'team'
      ? 'team/department folder names (e.g. ["R+D+I"]).'
      : 'recipient email addresses.') };
  }
  if (type === 'p2p' && !recips.every(r => r.includes('@'))) {
    return { result: 'Error: p2p recipients must be email addresses.' };
  }
  const id = 'share_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    // Single settle point: page reply OR abort — whichever first. Abort (Stop, or the
    // user sending a message) unwinds the turn and closes the still-open modal.
    let settled = false;
    const finish = (out) => {
      if (settled) return; settled = true;
      _shareReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      resolve(out);
    };
    const onAbort = () => {
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'share-cancel', id } }); } catch (_) {}
      finish({ result: 'Error: share aborted (turn stopped).' });
    };
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ result: 'Error: share aborted (turn stopped).' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _shareReqs.set(id, { resolve: finish });
    try {
      self.postMessage({ type: 'forward-to-page', payload: { type: 'share-request', id, convId: (ctx && ctx._conversation_file_name) || '', args: { path, type, recipients: recips, pinFile: args.pinFile || undefined, pc: args.pc || undefined, source: args.source || undefined } } });
    } catch (e) {
      finish({ result: 'Error: could not reach the page to perform the share (' + ((e && e.message) || e) + ').' });
    }
  });
}

// ---- html_console() — worker → page round-trip -------------------------
// The artifact's console buffer lives on the PAGE (the blob-URL iframe in the
// conversation; the bootstrap injected by opfs.toUrl captures into
// window.__sandpieConsole). tool_html_console posts a console-request to the
// page (forward-to-page relay) and awaits the console-result reply.
const CONSOLE_TIMEOUT = 30000;
const _consoleReqs = new Map();
const _askReqs = new Map();   // ask tool — pending user-clarification promises

async function tool_html_console({ path }, ctx) {
  // the page finds the frame by the file's key (a located key in a PC / Dropbox folder chat)
  if (path && String(path).trim()) { const k = _locKey(String(path).trim(), ctx); if (k.error) return { result: k.error }; path = k.key; }
  const id = 'console_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    // Settle on page reply, timeout, OR abort — see tool_share for why abort is wired.
    let settled = false;
    const finish = (out) => {
      if (settled) return; settled = true;
      clearTimeout(timer); _consoleReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      resolve(out);
    };
    const onAbort = () => finish({ result: 'Error: html_console aborted (turn stopped).' });
    const timer = setTimeout(() => finish({ result: 'Error: html_console request timed out after ' + (CONSOLE_TIMEOUT / 1000) + 's (the page did not reply).' }), CONSOLE_TIMEOUT);
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ result: 'Error: html_console aborted (turn stopped).' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _consoleReqs.set(id, { resolve: finish });
    try {
      self.postMessage({ type: 'forward-to-page', payload: { type: 'console-request', id, convId: (ctx && ctx._conversation_file_name) || '', args: { path: String(path || '') } } });   // its own chat's artifact
    } catch (e) {
      finish({ result: 'Error: could not reach the page to read the console (' + ((e && e.message) || e) + ').' });
    }
  });
}

// ---- ocr() — read text from scans, on this device ---------------------------
// Two engines behind one contract (docs/plans/ocr-tool.md):
//   page   — this worker reads the file's bytes (workspace / PC folder / cloud folder)
//            and posts them to the page, where ocr.js renders PDF pages with pdf.js
//            (decodes JBIG2/CCITT/JPX) and recognizes them with tesseract.js.
//   walios — mutool + tesseract packages in walios, run through run_walios.
// The page owns the setting: its reply either carries the pages or redirects here
// to the walios adapter. Either way the full text lands in <name>.ocr.txt and the
// model gets an excerpt — a 40-page contract does not fit in one tool result.
const _ocrReqs = new Map();
const OCR_MAX_PAGES = 40;
const OCR_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'webp', 'bmp', 'gif']);

// → { bytes, shown, out, guest } | { error }. `out` is where the .ocr.txt goes (a path
// write_file accepts in this conversation); `guest` is the file's path inside walios, or
// null when walios can't see it (outside the conversation's folder).
async function _ocrSource(path, ctx, suffix) {
  const ext = (String(path).split('.').pop() || '').toLowerCase();
  const swapExt = (p) => p.replace(/\.[^./\\]*$/, '') + (suffix || '.ocr.txt');
  const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || 'document';
  const nrm = (x) => String(x).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (_onPc(ctx, path)) {
    const folder = _pcFolder(ctx) || 'C:\\', opts = { root: folder, anywhere: true };
    const p = _pcPath(path, folder);
    const st = await _desktopCall('fs.stat', { path: p, opts }, ctx);
    if (!st.ok) return { error: _desktopErr(st) };
    if (st.value.type !== 'file') return { error: `Error: ${st.value.path} is a folder.` };
    const r = await _desktopCall('fs.read', { path: st.value.path, opts: Object.assign({}, opts, { encoding: 'base64' }) }, ctx);
    if (!r.ok) return { error: _desktopErr(r) };
    const bin = atob(String(r.value)); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const real = st.value.path;
    const inside = _pcFolder(ctx) && nrm(real).startsWith(nrm(folder) + '/');
    const rel = inside ? real.slice(folder.replace(/[\\/]+$/, '').length + 1).replace(/\\/g, '/') : null;
    return { bytes, ext, shown: real, key: _pcLoc(real), out: rel ? swapExt(rel) : swapExt(base(real)), guest: rel ? '/root/' + rel : null };
  }
  if (_cfFolder(ctx)) {
    const cf = _cfFolder(ctx);
    const abs = _cfAbs(path, cf);
    try {
      const st = await _cfStat(abs, cf, true);
      if (!st) return { error: `Error: file not found: ${abs}` };
      if (st.kind !== 'file') return { error: `Error: ${abs} is a folder.` };
      const bytes = new Uint8Array(await _cfRetry(() => _cfClient().download(st.path || abs, { team: st.team })));
      const root = String(cf.path).replace(/\/+$/, '');
      const rel = nrm(abs).startsWith(nrm(root) + '/') ? abs.slice(root.length + 1) : null;
      return { bytes, ext, shown: abs, key: (st.team ? 'cloud:team:' : 'cloud:home:') + (st.path || abs), out: rel ? swapExt(rel) : swapExt(base(abs)), guest: rel ? '/root/' + rel : null };
    } catch (e) { return { error: _cfErr(e) }; }
  }
  const lk = _unlocate(path);
  if (lk) return { error: `Error: ${path} is ${lk.kind === 'pc' ? 'on a PC: only readable in the desktop app, in a chat working there' : 'in a ' + _cloudName() + ' folder this conversation does not work in'}.` };
  const rel = normFilesPath(path);
  let bytes;
  try {
    try { bytes = await opfsReadBytes(rel); }
    catch (miss) { if (await hydrateAsync(rel)) bytes = await opfsReadBytes(rel); else throw miss; }
  } catch (_) { return { error: `Error: file not found: ${rel}` }; }
  const folder = _wsFolder(ctx);
  const inFolder = !folder || rel === folder || rel.startsWith(folder + '/');
  const system = /^sandpie(\/|$)/i.test(rel);
  const out = (!inFolder || system) ? (folder ? folder + '/' : '') + swapExt(base(rel)) : swapExt(rel);
  return { bytes, ext, shown: rel, key: rel, out, guest: inFolder && !system ? (folder ? _wsGuest(rel, folder) : '/root/' + rel) : null };
}

async function tool_ocr(args, ctx) {
  const path = String((args && args.path) || '').trim();
  if (!path) return { result: 'Error: "path" is required (the PDF or image to read).' };
  // Default spa+cat+eng. Tried the chat's language alone (2026-11-09, tests/ocr/ab.mjs, Spanish
  // fixtures): more errors (scans 0.26% -> 0.79%, photo 0.29% -> 2.01%) and no measurable speed gain.
  const lang = String((args && args.lang) || 'spa+cat+eng').trim().toLowerCase().replace(/[^a-z_+]/g, '') || 'spa+cat+eng';
  const src = await _ocrSource(path, ctx);
  if (src.error) return { result: src.error };
  if (!OCR_EXTS.has(src.ext) && !(src.bytes[0] === 0x25 && src.bytes[1] === 0x50)) {
    return { result: `Error: ocr reads PDFs and images (${[...OCR_EXTS].join(', ')}); ${src.shown} is .${src.ext}. Text documents need read_file, office files python3 in run_walios.` };
  }
  const t0 = Date.now();
  const say = (m) => { try { ctx && ctx.emit && ctx.emit({ type: 'info', message: m }); } catch (_) {} };
  let out = await _ocrOnPage(src, { pages: args && args.pages, lang, force: !!(args && args.force) }, ctx, say);
  if (out && out.redirect === 'walios') out = await _ocrWalios(src, { pages: args && args.pages, lang, force: !!(args && args.force) }, ctx, say);
  say(null);
  if (!out || !out.ok) return { result: 'Error: OCR of ' + src.shown + ' failed — ' + ((out && out.error) || 'unknown error') + '.' };
  return _ocrReport(src, out, ctx, Date.now() - t0);
}

function _ocrOnPage(src, a, ctx, say) {
  const id = 'ocr_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (d) => {
      if (settled) return; settled = true;
      _ocrReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      resolve(d);
    };
    // No overall timeout: OCR is CPU work the user asked for (a long scan takes
    // minutes); ocr.js has a per-page watchdog. Stop cancels the job on the page.
    const onAbort = () => {
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'ocr-cancel', id } }); } catch (_) {}
      finish({ ok: false, error: 'aborted (turn stopped)' });
    };
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ ok: false, error: 'aborted (turn stopped)' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _ocrReqs.set(id, { resolve: finish, progress: (d, t) => say('OCR ' + d + '/' + t + ' pages…') });
    say('OCR: loading…');
    try {
      const buf = src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'ocr-request', replyType: 'ocr-result', id,
        args: { pages: a.pages, lang: a.lang, force: a.force, ext: src.ext, maxPages: OCR_MAX_PAGES }, bytes: buf } }, [buf]);
    } catch (e) {
      finish({ ok: false, error: 'could not reach the page (' + ((e && e.message) || e) + ')' });
    }
  });
}

// walios engine: mutool renders, tesseract reads (TSV → per-word confidences).
async function _ocrWalios(src, a, ctx, say) {
  if (!src.guest) return { ok: false, error: 'the walios OCR engine only reads files inside this conversation\'s folder — copy_to_workspace it in first, or switch the OCR engine to "In the page" (Settings → System → Tools → ocr)' };
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const isPdf = src.ext === 'pdf' || (src.bytes[0] === 0x25 && src.bytes[1] === 0x50);
  let pages = '1-' + OCR_MAX_PAGES;
  if (a.pages) { if (!/^[\d,\s-]+$/.test(String(a.pages))) return { ok: false, error: 'bad pages "' + a.pages + '" — use e.g. "1-5,8"' }; pages = String(a.pages).replace(/\s+/g, ''); }
  const script = [
    'apk add mupdf-tools tesseract tesseract-data >/dev/null || exit 3',
    'D=/tmp/sp-ocr; rm -rf $D; mkdir -p $D',
    // Only the languages this walios has models for (tesseract-data: spa cat eng osd); none -> eng.
    `L=''; for l in $(echo ${q(a.lang)} | tr '+' ' '); do [ -f /usr/share/tessdata/$l.traineddata ] && L="$L+$l" || echo "@@NOLANG $l"; done; L=\${L#+}; [ -n "$L" ] || L=eng; echo "@@LANG $L"`,
    isPdf ? `mutool info ${q(src.guest)} 2>/dev/null | sed -n 's/^Pages: */@@TOTAL /p'` : 'echo "@@TOTAL 1"',
    isPdf && !a.force ? `mutool draw -q -F txt -o $D/t%04d.txt ${q(src.guest)} ${q(pages)} 2>/dev/null` : ':',
    isPdf ? `mutool draw -q -r 300 -c gray -o $D/p%04d.png ${q(src.guest)} ${q(pages)} || exit 4` : `cp ${q(src.guest)} $D/p0001.${src.ext}`,
    'for f in $D/p*; do n=$(basename $f | sed "s/^p0*//; s/\\..*//"); t=$D/t$(printf %04d $n).txt',
    `  if [ -f $t ] && [ $(tr -d " \\n\\t" < $t | wc -c) -ge 50 ]; then echo "@@TEXT $n"; cat $t; else echo "@@OCR $n"; tesseract $f stdout -l "$L" tsv 2>/dev/null; fi`,
    'done; echo "@@END"',
  ].join('\n');
  say('OCR (walios)…');
  const r = await runTool('run_walios', { script, timeout: 300 }, ctx);
  const text = String((r && r.result) || '');
  if (!/@@END/.test(text)) {
    if (/apk: |unknown package|not built to wasm/.test(text) || /exit(?: code)?:? *3\b/.test(text)) return { ok: false, error: 'the walios OCR packages (mupdf-tools, tesseract, tesseract-data) are not installed in this walios — switch the OCR engine to "In the page" (Settings → System → Tools → ocr)' };
    return { ok: false, error: 'the walios OCR run did not finish (' + text.slice(0, 400) + ') — tell the user the OCR engine "In the page" (Settings → System → Tools → ocr) does not depend on walios' };
  }
  const pagesOut = []; let total = null;
  const m = text.match(/@@TOTAL (\d+)/); if (m) total = +m[1];
  const parts = text.split(/^@@(TEXT|OCR) (\d+)\s*$/m);
  for (let i = 1; i + 2 < parts.length; i += 3) {   // [pre, kind, n, body, kind, n, body, …]
    const kind = parts[i], n = +parts[i + 1], body = String(parts[i + 2] || '').split('@@END')[0];
    if (kind === 'TEXT') { pagesOut.push({ n, kind: 'text', conf: null, text: body.trim() }); continue; }
    // tesseract TSV: level page block par line word left top width height conf text
    const lines = new Map(); const confs = [];
    for (const row of body.split('\n')) {
      const c = row.split('\t'); if (c.length < 12 || c[0] !== '5') continue;
      const key = c[2] + '.' + c[3] + '.' + c[4]; const w = c.slice(11).join('\t');
      if (!lines.has(key)) lines.set(key, []); lines.get(key).push(w);
      const cf = parseFloat(c[10]); if (cf >= 0) confs.push(cf);
    }
    pagesOut.push({ n, kind: 'ocr', conf: confs.length ? Math.round(confs.reduce((s, x) => s + x, 0) / confs.length) : 0, text: [...lines.values()].map(ws => ws.join(' ')).join('\n') });
  }
  pagesOut.sort((x, y) => x.n - y.n);
  const noLang = [...text.matchAll(/^@@NOLANG (\S+)/gm)].map((x) => x[1]), usedLang = (/^@@LANG (\S+)/m.exec(text) || [])[1] || a.lang;
  const langNote = noLang.length ? 'walios has no OCR model for ' + noLang.join(', ') + ' (it has spa, cat, eng); read with ' + usedLang + '. The in-page engine (Settings, System, Tools, ocr) loads any language.' : '';
  return { ok: true, engine: 'walios', pages: pagesOut, totalInFile: total || pagesOut.length, requested: pagesOut.length, langNote };
}

async function _ocrReport(src, out, ctx, ms) {
  const pages = out.pages || [];
  const ocrd = pages.filter(p => p.kind === 'ocr'), layered = pages.filter(p => p.kind === 'text'), failed = pages.filter(p => p.kind === 'error');
  const body = pages.map(p => '=== page ' + p.n + ' (' + (p.kind === 'ocr' ? 'ocr, conf ' + p.conf + '%' : p.kind === 'text' ? 'text' : 'error') + ') ===\n' + (p.text || '')).join('\n\n') + '\n';
  // A run that doesn't start at page 1 (a continuation, or a page range) gets its own
  // file, so it never overwrites the text of the pages before it.
  if (pages.length && pages[0].n > 1) src = Object.assign({}, src, { out: src.out.replace(/\.ocr\.txt$/, '.pages-' + pages[0].n + '-' + pages[pages.length - 1].n + '.ocr.txt') });
  const w = await tool_write_file({ path: src.out, content: body, overwrite: true }, ctx);
  const wrote = !/^Error|Refused/.test(String((w && w.result) || ''));
  const secs = Math.round(ms / 1000);
  let txt = 'OCR of ' + src.shown + ' — ' + pages.length + ' page' + (pages.length === 1 ? '' : 's')
    + ' (' + ocrd.length + ' OCR\'d, ' + layered.length + ' had a text layer' + (failed.length ? ', ' + failed.length + ' failed' : '') + '), engine ' + out.engine
    + ', ' + (secs >= 60 ? Math.floor(secs / 60) + 'm' + (secs % 60) + 's' : secs + 's') + '\n';
  if (out.langNote) txt += out.langNote + '\n';
  txt += wrote ? 'Full text: ' + src.out + '   (read it with read_file / search)\n' : 'Could not save the text file (' + String(w && w.result).slice(0, 200) + ') — the excerpt below is all you have.\n';
  const low = ocrd.filter(p => p.conf < 70).map(p => p.n);
  if (low.length) txt += 'Low confidence (<70%): page' + (low.length > 1 ? 's ' : ' ') + low.join(', ') + ' — check those against the image (load_image) before relying on exact figures.\n';
  if (failed.length) txt += 'Failed: ' + failed.map(p => 'page ' + p.n + ' (' + p.text + ')').join('; ') + '\n';
  const last = pages.length ? pages[pages.length - 1].n : 0;
  if (out.cancelled) txt += 'Stopped early (turn stopped).\n';
  else if (out.requested > pages.length) txt += 'Stopped at page ' + last + ' (' + OCR_MAX_PAGES + ' pages per call) of ' + out.requested + ' requested — call again with pages:"' + (last + 1) + '-' + Math.min(out.totalInFile, last + OCR_MAX_PAGES) + '" (it saves to its own .pages-…ocr.txt).\n';
  const ex = body.length > 3000 ? body.slice(0, 3000) + '\n…[' + (body.length - 3000) + ' more chars in the file]' : body;
  return { result: txt + '--- excerpt ---\n' + ex };
}

// ---- diagram() — read / edit / render any diagram -----------------------
// The engine (diagram-core.js) runs in the page next to pdf.js, JSZip and pdf-lib
// (diagram.js). This side loads the file from wherever the conversation works, ships
// the bytes, and saves what comes back: <name>.diagram.json + .diagram.png on read,
// <name>.rev<N>.vsdx or <name>.redline<N>.pdf on edit. Sources are never overwritten.
const _diagramReqs = new Map();
const DIAGRAM_EXTS = new Set(['pdf', 'vsdx']);

async function tool_diagram(args, ctx) {
  const a = args || {};
  const action = String(a.action || 'read').toLowerCase();
  if (!['read', 'edit', 'render', 'audit'].includes(action)) return { result: 'Error: action must be "read", "audit", "render" or "edit".' };
  const path = String(a.path || '').trim();
  if (!path) return { result: 'Error: "path" is required (the PDF or Visio .vsdx diagram).' };
  const src = await _ocrSource(path, ctx, '.diagram.json');
  if (src.error) return { result: src.error };
  const isPdf = src.bytes[0] === 0x25 && src.bytes[1] === 0x50;
  if (!DIAGRAM_EXTS.has(src.ext) && !isPdf) {
    const hint = /^(dwg|dxf)$/.test(src.ext) ? ' CAD files are not read yet: ask the user for a PDF export of the sheet (the redline then goes on that PDF).'
      : /^(png|jpe?g|tiff?|webp|bmp|gif)$/.test(src.ext) ? ' Scanned or photographed diagrams are not read yet: look at it with load_image and read its text with ocr().' : '';
    return { result: `Error: diagram reads vector PDFs and Visio .vsdx files; ${src.shown} is .${src.ext}.${hint}` };
  }
  let ops = a.ops;
  if (typeof ops === 'string') { try { ops = JSON.parse(ops); } catch (_) { return { result: 'Error: "ops" must be an array of operations (got a string that is not JSON).' }; } }
  if (action === 'edit' && (!Array.isArray(ops) || !ops.length)) return { result: 'Error: edit needs "ops", e.g. [{"op":"add_node","like":"N12","on":"E4","label":"PT-105"}].' };
  const base = src.out.replace(/\.diagram\.json$/, '');
  const vision = !(ctx && ctx._agentConfig && ctx._agentConfig.vision && !ctx._agentConfig.vision.canSee);
  const say = (m) => { try { ctx && ctx.emit && ctx.emit({ type: 'info', message: m }); } catch (_) {} };
  say('Diagram: ' + action + '…');
  const out = await _diagramOnPage(src, { action, page: a.page, ops, ids: a.ids, region: a.region, sample: a.sample, ext: isPdf ? 'pdf' : src.ext, name: src.shown.split(/[\\/]/).pop() }, ctx);
  say(null);
  if (!out || !out.ok) return { result: 'Error: diagram ' + action + ' of ' + src.shown + ' failed — ' + ((out && out.error) || 'unknown error') + '.' };
  const saved = [];
  const save = async (rel, data) => {
    const r = typeof data === 'string' ? await tool_write_file({ path: rel, content: data, overwrite: true }, ctx) : await _diagramWriteBytes(rel, data, ctx);
    const msg = String((r && r.result) || '');
    if (/^(Error|Refused|Write failed)/.test(msg)) return msg;
    saved.push(rel); return null;
  };
  let txt = '';
  if (action === 'read') {
    const e1 = await save(base + '.diagram.json', out.json);
    if (out.png) await save(base + '.diagram.png', new Uint8Array(out.png));
    txt = out.summary + '\n\n' + (e1 ? 'Could not save the graph JSON (' + e1.slice(0, 160) + ').' : 'Full graph: ' + base + '.diagram.json') + (saved.includes(base + '.diagram.png') ? '; every id drawn on the page: ' + base + '.diagram.png' : '') + '.';
  } else if (action === 'audit') {
    if (out.png) await save(base + '.audit.png', new Uint8Array(out.png));
    const c = out.counts || {};
    txt = 'Spot check of ' + src.shown + ': ' + c.doubted + ' doubted nodes, ' + c.random + ' random undoubted nodes (of ' + c.nodes + '), ' + c.places + ' places where something may be missing.' + (saved.length ? ' Sheet: ' + saved[0] + '.' : '') + '\n'
      + out.text + '\n'
      + 'Judge every tile from the image: OK (the box holds exactly one whole symbol), MERGED (several symbols in one box), PART (a piece of a symbol), NOT A SYMBOL, MISSED (a symbol beside it has no box; for P tiles: is a symbol there?).\n'
      + 'Estimate: bad random tiles / random tiles ≈ the share of the reading that is wrong where the tool has no doubt (with ' + c.random + ' tiles it is rough: say so). Tell the user that estimate and which parts you doubt; do not present the reading as complete.';
  } else if (action === 'render') {
    if (out.png) await save(base + '.render.png', new Uint8Array(out.png));
    txt = 'Rendered ' + (a.ids ? 'ids ' + [].concat(a.ids).join(', ') : 'region ' + JSON.stringify(out.region)) + ' of ' + src.shown + (saved.length ? ' → ' + saved[0] : '') + '.';
  } else {
    // next free name: <base>.rev1.vsdx / <base>.redline1.pdf, …
    const ext = out.outExt, stem = base + (ext === 'vsdx' ? '.rev' : '.redline');
    let target = null;
    for (let n = 1; n < 100 && !target; n++) if (!(await _diagramExists(stem + n + '.' + ext, ctx))) target = stem + n + '.' + ext;
    const err = await save(target || stem + '.' + ext, new Uint8Array(out.bytes));
    if (err) return { result: 'Error: the edit was made but could not be saved (' + err.slice(0, 200) + ').' };
    const bad = out.checks.filter(c => !c.ok);
    txt = (ext === 'vsdx' ? 'Edited copy saved: ' : 'Redline saved (the original drawing is untouched underneath; changes in red, numbered, with a change-list page): ') + saved[0] + '\n'
      + 'Planned:\n' + out.log.map(l => '  ' + l).join('\n') + '\n'
      + 'Check (output re-read): ' + (bad.length ? bad.length + ' of ' + out.checks.length + ' NOT confirmed' : 'all ' + out.checks.length + ' confirmed') + '\n'
      + out.checks.map((c, i) => '  ' + (c.ok ? 'ok   ' : 'FAIL ') + (i + 1) + '. ' + c.op + ' ' + (c.id || '') + ' — ' + c.why).join('\n')
      + (ext === 'vsdx' ? '\nVisio may re-route the new connectors when the file is opened; shapes keep their masters and data.' : '')
      + (vision && out.preview ? '\nThe image shows the changed area — look at it before telling the user it is done.' : '');
  }
  if (vision && out.preview) return { result: txt, image: { path: base + '.preview.jpg', dataUrl: out.preview } };
  return { result: txt + (out.preview && !vision ? '\n(This model cannot see images; the saved PNG is for the user.)' : '') };
}

function _diagramOnPage(src, a, ctx) {
  const id = 'dg_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (d) => { if (settled) return; settled = true; _diagramReqs.delete(id); if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort); resolve(d); };
    const onAbort = () => finish({ ok: false, error: 'aborted (turn stopped)' });
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ ok: false, error: 'aborted (turn stopped)' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _diagramReqs.set(id, { resolve: finish });
    try {
      const buf = src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'diagram-request', replyType: 'diagram-result', id, args: a, bytes: buf } }, [buf]);
    } catch (e) { finish({ ok: false, error: 'could not reach the page (' + ((e && e.message) || e) + ')' }); }
  });
}

// Binary write to wherever this conversation works (PC folder / cloud folder / workspace).
async function _diagramWriteBytes(rel, bytes, ctx) {
  const pc = _pcFolder(ctx), cf = _cfFolder(ctx);
  if (pc) {
    const p = _pcPath(rel, pc);
    const w = await _desktopCall('fs.write', { path: p, data: _b64bytes(bytes), opts: { root: pc, encoding: 'base64', tool: 'diagram', label: p, turn: _turnOf(ctx) } }, ctx);
    if (!w.ok) return { result: _desktopErr(w) };
    _ftLoc(ctx, _pcLoc(w.value.path));
    return { result: 'Created ' + w.value.path };
  }
  if (cf) {
    const abs = _cfAbs(rel, cf);
    const g = _cfGuard(abs, cf); if (g) return { result: g };
    try {
      const st = await _cfStat(abs, cf, false);
      await _cfRetry(() => _cfClient().upload(abs, bytes, { team: !!cf.team }));
      _cfTouch(ctx, cf, [st ? { op: 'modified', path: abs, rev: st.rev || null, size: st.size } : { op: 'new', path: abs }]);
      return { result: 'Created ' + abs };
    } catch (e) { return { result: _cfErr(e) }; }
  }
  const norm = normFilesPath(rel);
  try {
    await opfsWriteBytes(norm, bytes);
    _invalidateFileCache(norm);
    self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [norm], owner: ctx && ctx.agentId } });
    return { result: 'Created ' + norm };
  } catch (e) { return { result: 'Write failed: ' + ((e && e.message) || e) }; }
}

async function _diagramExists(rel, ctx) {
  const pc = _pcFolder(ctx), cf = _cfFolder(ctx);
  try {
    if (pc) return (await _desktopCall('fs.stat', { path: _pcPath(rel, pc), opts: { root: pc } }, ctx)).ok;
    if (cf) return !!(await _cfStat(_cfAbs(rel, cf), cf, false));
    await opfsReadBytes(normFilesPath(rel));
    return true;
  } catch (_) { return false; }
}

// ---- screenshot() — worker → page round-trip ---------------------------
// Rasterizing needs a DOM, which this worker does not have. tool_screenshot posts
// a screenshot-request to the page (forward-to-page relay); screenshot.js renders
// the artifact — offscreen at exact dimensions by default — and replies with a
// JPEG data URL plus a list of fidelity caveats. The image rides back to the model
// on the same rail load_image uses (ctx collects toolOut.image into the next
// request), so the model literally sees what it built.
const SHOT_TIMEOUT = 45000;
const _shotReqs = new Map();

// ── office → PDF for walios guests ──────────────────────────────────────────
// There is no soffice binary in walios (LibreOffice needs pthreads the kernel does not
// give guests, and the page already carries one LibreOffice). Both guest entry points —
// `import soffice` in the warm REPL and the `soffice` command in the shell tool — issue an
// `office` hostcall that lands here. The guest's /root IS the OPFS workspace, so the input
// is read straight out of OPFS, converted by the page's LibreOffice engine
// (modules/libreoffice.js — the same LibreOffice WASM and fonts as the libreoffice tool and
// the file viewer), and the PDF is written back into OPFS at the path the guest asked for.
const OFFICE_TIMEOUT = 240000;   // a cold engine boot alone is 30-90s on a slow machine
const OFFICE_FILTER = {
  docx: 'writer_pdf_Export', doc: 'writer_pdf_Export', odt: 'writer_pdf_Export', rtf: 'writer_pdf_Export', txt: 'writer_pdf_Export',
  xlsx: 'calc_pdf_Export', xls: 'calc_pdf_Export', ods: 'calc_pdf_Export', csv: 'calc_pdf_Export',
  pptx: 'impress_pdf_Export', ppt: 'impress_pdf_Export', odp: 'impress_pdf_Export', odg: 'draw_pdf_Export',
};
const _officeReqs = new Map();
let _officeSeq = 0;
// '/root/a/b.docx' → 'a/b.docx'. null when the path is not a file under /root.
function _guestToOpfs(p) {
  const s = String(p || '').replace(/\/+/g, '/');
  if (!s.startsWith('/root/')) return null;
  const rel = s.slice('/root/'.length).replace(/^\/+|\/+$/g, '');
  if (!rel || rel.split('/').some(seg => seg === '.' || seg === '..')) return null;
  return rel;
}
async function _officeConvertGuest(a) {
  a = a || {};
  const srcRel = _guestToOpfs(a.src);
  if (!srcRel) return { ok_call: false, error: 'the source must be a file under /root (the workspace) — got ' + JSON.stringify(a.src || '') };
  const name = srcRel.split('/').pop();
  const ext = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
  const filter = OFFICE_FILTER[ext];
  if (!filter) return { ok_call: false, error: '.' + (ext || '?') + ' is not a document type the PDF export handles (' + Object.keys(OFFICE_FILTER).join(', ') + ')' };
  const outRel = a.out ? _guestToOpfs(a.out) : srcRel.replace(/\.[^./]+$/, '') + '.pdf';
  if (!outRel) return { ok_call: false, error: 'the output must be under /root (the workspace) — got ' + JSON.stringify(a.out) };
  let bytes;
  try { bytes = await opfsReadBytes(srcRel); }
  catch (e) { return { ok_call: false, error: 'could not read /root/' + srcRel + ' from the workspace: ' + ((e && e.message) || e) }; }
  const res = await new Promise((resolve) => {
    const id = 'office' + (++_officeSeq);
    const timer = setTimeout(() => { _officeReqs.delete(id); resolve({ ok: false, error: 'the page did not finish the conversion within ' + (OFFICE_TIMEOUT / 1000) + 's. '
      + 'Total silence (rather than an error) usually means sandpie.html is running cached assets older than this worker — ask the user to hard-reload the page.' }); }, OFFICE_TIMEOUT);
    _officeReqs.set(id, { resolve: (d) => { clearTimeout(timer); resolve(d); } });
    try {
      self.postMessage({ type: 'forward-to-page', payload: { type: 'office-convert-request', replyType: 'office-convert-result', id, args: { bytes: bytes.buffer, ext, name } } });
    } catch (e) {
      clearTimeout(timer); _officeReqs.delete(id);
      resolve({ ok: false, error: 'could not reach the page (' + ((e && e.message) || e) + ')' });
    }
  });
  if (!res || !res.ok || !res.pdf) return { ok_call: false, error: (res && res.error) || 'conversion failed' };
  const pdf = new Uint8Array(res.pdf);
  try { await opfsWriteBytes(outRel, pdf); }
  catch (e) { return { ok_call: false, error: 'converted, but could not write /root/' + outRel + ': ' + ((e && e.message) || e) }; }
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [outRel] } }); } catch (_) {}
  return { ok_call: true, out: '/root/' + outRel, size: pdf.length, filter };
}
// ---- dbx / dbxsearch: Dropbox from the shell (group 1 of >>> lean) ----------------------
// The shell sees the conversation's files at /root, cloud-only ones included (they download on
// open). Three things it cannot do by itself, served here through /dev/hostcall:
//   search  Dropbox's own name + content search (no download), the search tool's cloud legs
//   ls      a Dropbox folder OUTSIDE /root (the team space: /R+D+I/...)
//   get     copy a Dropbox file from outside /root into it
// Reply text goes back base64 (the shell client has no JSON parser).
function _dbxGuestPaths(text, ctx) {
  // search/list name workspace paths from the workspace root; in a workspace folder /root is
  // that folder, so say /root/<rest> there.
  const ws = _wsFolder(ctx);
  if (!ws || _pcFolder(ctx) || _cfFolder(ctx)) return text;
  const pre = String(ws).replace(/^\/+|\/+$/g, '') + '/';
  return text.split('\n').map((l) => l.startsWith(pre) ? '/root/' + l.slice(pre.length) : l).join('\n');
}
// In a Dropbox-folder conversation /root IS that folder: any Dropbox path inside it is named
// as /root/<rest> (A/B 2026-11-09: `dbx ls /Proyectos/Bodegas` printed Dropbox paths, the model
// then ran `rm /Proyectos/...` and spent 3-4 calls finding out the files are under /root).
function _dbxCfToRoot(text, ctx) {
  const cf = _cfFolder(ctx);
  if (!cf) return text;
  const root = String(cf.path).replace(/\/+$/, '');
  const esc = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text).replace(new RegExp(esc + '(?=/|\\b|$)', 'gi'), '/root');
}
async function _dbxGuest(a, ctx) {
  const ok = (t) => ({ ok_call: true, b64: _b64bytes(new TextEncoder().encode(String(t || '') + '\n')) });
  const cmd = String(a.cmd || ''), path = String(a.path || '').trim();
  if (cmd === 'search') {
    const q = String(a.q || '').trim();
    if (!q) return { ok_call: false, error: 'usage: dbxsearch WORDS [FOLDER]' };
    // A path outside /root (absolute Dropbox path) searches there; else the conversation's folder.
    const abs = path.startsWith('/') && !path.startsWith('/root');
    const rel = path.startsWith('/root') ? path.replace(/^\/root\/?/, '') : path;
    // Any of the words, as text (not a regex): local files are grepped for them, and the
    // Dropbox leg searches names + contents by keyword without downloading anything.
    const words = q.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // A Dropbox-folder conversation: the search tool would download the folder to grep it --
    // exactly what dbxsearch is for avoiding. Ask Dropbox, and name hits as /root paths.
    const cf = _cfFolder(ctx);
    if (cf && !abs) {
      const base = _cfAbs(rel || '.', cf);
      const lits = _searchLiterals(q);
      if (!lits.length) return { ok_call: false, error: 'dbxsearch needs a word of 3+ letters' };
      let r; try { r = await _cloudSearchPaths(lits.join(' '), base, false, null, !!cf.team); } catch (e) { return { ok_call: false, error: String((e && e.message) || e) }; }
      const root = String(cf.path).replace(/\/+$/, '').toLowerCase();
      const paths = r.paths.map((p) => p.toLowerCase().startsWith(root + '/') ? '/root/' + p.slice(root.length + 1) : p);
      return ok(paths.length ? `${paths.length}${r.hasMore ? '+' : ''} file(s) match "${lits.join(' ')}" (names and contents; nothing downloaded):\n` + paths.slice(0, 200).join('\n') : `No Dropbox files match "${lits.join(' ')}" under ${rel ? '/root/' + rel : '/root'}.`);
    }
    const r = await tool_search({ pattern: words.join('|'), path: abs ? path : (rel || undefined), scope: abs ? 'cloud' : undefined, files_only: true, offset: a.offset }, ctx);
    return ok(_dbxCfToRoot(_dbxGuestPaths(String(r.result || ''), ctx), ctx));
  }
  if (cmd === 'ls') {
    if (!path.startsWith('/') || path.startsWith('/root')) return { ok_call: false, error: 'dbx ls takes an absolute Dropbox path outside /root (use ls for /root)' };
    const r = await tool_list_files({ path, scope: 'cloud' }, ctx);
    return ok(_dbxCfToRoot(r.result, ctx));
  }
  if (cmd === 'get') {
    // An absolute path is Dropbox; anything else is a WORKSPACE path (e.g. a shared package under
    // sandpie/shared-installed/), which a Dropbox- or PC-folder chat cannot reach from /root.
    if (!path) return { ok_call: false, error: 'usage: dbx get /DROPBOX/PATH [DEST] | dbx get WORKSPACE/PATH [DEST]' };
    if (path.startsWith('/root/') || path === '/root') return { ok_call: false, error: path + ' is already in this folder (use cp)' };
    // Through the tool router, as a real copy_to_workspace call: in a Dropbox or PC folder the
    // copy lands IN that folder (= /root). Calling tool_copy_to_workspace directly put it in the
    // workspace instead, and `cat /root/<dest>` failed (A/B 2026-11-09).
    const dest = a.dest ? String(a.dest).replace(/^\/root\/?/, '') : undefined;
    const r = await _runToolCore('copy_to_workspace', { src: path, dest }, ctx);
    const name = dest || path.split('/').pop();
    let text = String(r.result || '');
    const ws = !_pcFolder(ctx) && !_cfFolder(ctx) ? _wsFolder(ctx) : '';
    if (ws) { const pre = String(ws).replace(/^\/+|\/+$/g, '') + '/'; text = text.split(pre).join('/root/'); }
    return ok(_dbxCfToRoot(text, ctx) + (/^(Copied|Created|Forked)/.test(text) ? '\nNow at /root/' + name : ''));
  }
  if (cmd === 'share') {
    // The share tool's own path: the consent modal opens on the page and nothing is published
    // until the user clicks Share. /root/... is the conversation's folder (workspace, PC or
    // Dropbox); any other absolute path is a Dropbox path, read from Dropbox as the source.
    const dept = String(a.dept || '').trim();
    if (!path || !dept) return { ok_call: false, error: 'usage: dbx share PATH DEPARTMENT' };
    const args = { path: path === '/root' ? '.' : path.replace(/^\/root\//, ''), type: 'team', recipients: [dept] };
    if (path.startsWith('/') && path !== '/root' && !path.startsWith('/root/')) {
      try { args.source = await _dbxShareSource(path, true); } catch (e) { return { ok_call: false, error: String((e && e.message) || e) }; }
      args.path = path;
    }
    if (a.pin) args.pinFile = String(a.pin);
    const r = await _runToolCore('share', args, ctx);
    return ok(_dbxCfToRoot(String((r && r.result) || ''), ctx));
  }
  return { ok_call: false, error: 'usage: dbx search WORDS [FOLDER] | dbx ls /PATH | dbx get /PATH [DEST] | dbx share PATH DEPARTMENT' };
}
// A Dropbox file or folder as the share modal's source ({ base, isDir, files: Map rel -> bytes },
// the shape the PC-folder share uses): sharing.js publishes those bytes instead of reading OPFS.
async function _dbxShareSource(abs, team) {
  const c = _cfClient();
  let st = await _cfRetry(() => c.stat(abs, { team: !!team }));
  if (!st) { st = await _cfRetry(() => c.stat(abs, { team: !team })); if (st) team = !team; }
  if (!st) throw new Error('not found in ' + _cloudName() + ': ' + abs);
  const root = String(st.path || abs).replace(/\/+$/, '');
  const base = root.split('/').pop(), files = new Map();
  if (st.kind === 'file') { files.set(base, await _cfRetry(() => c.download(root, { team: !!team }))); return { base, isDir: false, files }; }
  const rows = await _cfRetry(() => c.list(root, { recursive: true, team: !!team, cap: 501 }));
  const lo = root.toLowerCase() + '/';
  for (const r of rows) {
    if (r.kind === 'directory' || !String(r.path).toLowerCase().startsWith(lo)) continue;
    if (files.size >= 500) throw new Error('more than 500 files: share a smaller folder');
    files.set(String(r.path).slice(lo.length), await _cfRetry(() => c.download(r.path, { team: !!team })));
  }
  return { base, isDir: true, files };
}
// websearch / sandpie folder in the shell (walios-host.sh): the web_search and change_folder
// tools' own handlers, so results and the folder-change modal are the tools'.
async function _hostToolGuest(op, a, ctx) {
  const ok = (t) => ({ ok_call: true, b64: _b64bytes(new TextEncoder().encode(String(t || '') + '\n')) });
  if (op === 'web') {
    const q = String(a.q || '').trim();
    if (!q) return { ok_call: false, error: 'usage: websearch [-n N] WORDS' };
    const r = await _runToolCore('web_search', { query: q, num_results: parseInt(a.n, 10) || undefined }, ctx);
    return ok(r && r.result);
  }
  if (op === 'projects') {
    // sandpie projects: the names `sandpie folder` takes. The same two registries the
    // change_folder modal merges (projects.js projects.json + folders.js folders.json).
    const readArr = async (p) => { try { const j = JSON.parse(await opfsReadText(p)); return Array.isArray(j) ? j : []; } catch (_) { return []; } };
    const nrm = (s) => String(s || '').toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
    const seen = new Set(), rows = [];
    const add = (name, path, kind, device) => {
      const k = nrm(path); if (!path || seen.has(k)) return; seen.add(k);
      const where = kind === 'pc' ? 'folder on ' + ((device && device.name) || 'a PC') + ': ' + path : 'Dropbox: ' + path;
      rows.push({ name: String(name || String(path).split(/[\\/]/).filter(Boolean).pop() || path), where });
    };
    for (const f of await readArr('sandpie/config/folders.json')) if (f && f.kind !== 'gone') add(f.name, f.path, f.kind, f.device);
    for (const p of await readArr('sandpie/config/projects.json')) if (p) add(p.name, p.root, 'ws', null);
    rows.sort((x, y) => x.name.localeCompare(y.name));
    return ok(rows.length ? rows.map((r) => r.name + '  (' + r.where + ')').join('\n') : 'No projects yet: sandpie folder NAME "REASON" creates one when the user accepts.');
  }
  if (op === 'folder') {
    const target = String(a.target || '').trim(), reason = String(a.reason || '').trim();
    if (!target || !reason) return { ok_call: false, error: 'usage: sandpie folder TARGET "REASON"' };
    const r = await _runToolCore('change_folder', { target, reason }, ctx);
    const text = String((r && r.result) || '');
    return ok(text + (!/^Project switched/.test(text) ? '' : '\n(/root is the new folder from the next run_walios call.)'));
  }
  if (op === 'look') {
    // look: load_image + screenshot from the shell. The picture rides back on the run_walios
    // result (ctx._lookImages, attached when the run ends), visible to the model this turn.
    const p = String(a.path || '').replace(/\/+$/, '');
    if (!p.startsWith('/root/')) return { ok_call: false, error: 'look: the file must be under /root (copy it to /root/.work/ first): ' + p };
    const rel = p.slice(6);
    let region;
    if (a.region) {
      region = String(a.region).split(/[\s,]+/).filter(Boolean).map(Number);
      if (region.length !== 4 || region.some((v) => !isFinite(v))) return { ok_call: false, error: 'look: --region x0,y0,x1,y1 (fractions of the page, 0-1)' };
    }
    const img = /\.(jpe?g|png|gif|webp|bmp|avif|heic|heif)$/i.test(rel);
    const r = img && !region && !a.grid
      ? await _runToolCore('load_image', { path: rel }, ctx)
      : await _runToolCore('screenshot', { path: rel, pages: a.pages || undefined, region, grid: !!a.grid, width: parseInt(a.width, 10) || undefined, full_page: !!a.full }, ctx);
    const ims = [];
    if (r && r.image && r.image.dataUrl) ims.push(r.image);
    if (r && Array.isArray(r.images)) for (const im of r.images) if (im && im.dataUrl) ims.push(im);
    if (ctx._lookImages) for (const im of ims) ctx._lookImages.push(Object.assign({}, im, { from: 'look' }));
    let text = String((r && r.result) || '');
    // an error goes back whole (base64 + fail:1 -> exit 1): the shell client's error field is cut
    // at the first quote, which hid why a look failed ("look: screenshot of \")
    if (/^(\[r\d+\] )?Error/.test(text)) return Object.assign(ok('look: ' + text.replace(/^(\[r\d+\] )?Error:\s*/, '')), { fail: 1 });
    // one line per picture: what it shows (page, size, zoom) and any real caveat; the tools'
    // own preamble (source, "Saved:", image keys) is for their tool-call boxes, not the shell
    const notes = text.split('\n').map((l) => l.trim()).filter((l) => /^- /.test(l) && !/^- PDF with \d+ page/.test(l)).map((l) => l.slice(2));
    const shown = (text.match(/^- (PDF with \d+ pages?[^\n]*|PDF page \d+[^\n]*|Image ZOOMED[^\n]*)/m) || [])[1];
    const caption = /captioned via|described by a vision model/.test(text) ? '\n' + text.replace(/^[\s\S]*?\n\n\(/, '(') : '';
    const head = 'look ' + p + ': ' + (ims.length ? (ims.length === 1 ? 'picture' : ims.length + ' pictures') + ' attached to this run_walios result (you see ' + (ims.length === 1 ? 'it' : 'them') + ' now, this turn only)' : 'no picture') + (shown ? '; ' + shown : '');
    return ok(head + (notes.length ? '\n' + notes.filter((n) => n !== shown).map((n) => '  ' + n).join('\n') : '') + caption);
  }
  if (op === 'page') {
    // page from the shell: the page tool's own handler (same session per conversation, so a
    // flow can span several `page` commands and runs); a screenshot step rides back like look.
    const rel = (x) => { const s = String(x || ''); return s === '/root' ? '.' : s.startsWith('/root/') ? s.slice(6) : s; };
    const steps = (Array.isArray(a.steps) ? a.steps : []).map((st) => st && st.path != null ? Object.assign({}, st, { path: rel(st.path) }) : st);
    if (!steps.length) return { ok_call: false, error: 'page: no steps (page FILE, then click/fill/press/wait/eval/shot ...)' };
    const r = await _runToolCore('page', { steps, ...(a.path ? { path: rel(a.path) } : {}) }, ctx);
    let text = String((r && r.result) || '');
    if (r && r.image && r.image.dataUrl && ctx._lookImages) { ctx._lookImages.push(Object.assign({}, r.image, { from: 'page' })); text += '\n[page: screenshot attached to this run_walios result; you see it now, this turn only]'; }
    const ws = !_pcFolder(ctx) && !_cfFolder(ctx) ? _wsFolder(ctx) : '';
    if (ws) { const pre = String(ws).replace(/^\/+|\/+$/g, '') + '/'; text = text.split(pre).join('/root/'); }
    text = _dbxCfToRoot(text.replace(/^(\[r\d+\] )?Error: /, ''), ctx);
    // a failed step is a finding about the page, not a broken command: exit 1 with the report
    return /\nFAILED — |^page failed/.test(text) || /^(\[r\d+\] )?Error/.test(String((r && r.result) || '')) ? Object.assign(ok(text), { fail: 1 }) : ok(text);
  }
  if (op === 'edit') {
    // office (walios-host.sh): edit_document from the shell -- the live LibreOffice editor
    // (the user sees it next to the chat), UNO commands, spreadsheet formulas computed.
    const p = String(a.path || '').replace(/\/+$/, '');
    if (!p.startsWith('/root/')) return { ok_call: false, error: 'office: the document must be under /root: ' + p };
    const args = { file: p.slice(6), action: String(a.action || '') };
    for (const k of ['find', 'replace', 'text', 'sheet', 'uno', 'select', 'at']) if (a[k] != null && a[k] !== '') args[k] = String(a[k]);
    if (a.regex) args.regex = true;
    if (a.match_case) args.match_case = true;
    if (a.after_paragraph != null && a.after_paragraph !== '') args.after_paragraph = parseInt(a.after_paragraph, 10) || 0;
    if (a.max_chars) args.max_chars = parseInt(a.max_chars, 10) || undefined;
    if (a.args) { try { args.args = typeof a.args === 'string' ? JSON.parse(a.args) : a.args; } catch (_) { return { ok_call: false, error: 'office uno: --args must be JSON' }; } }
    // the dispatch-URL form models know from LibreOffice macros: .uno:StyleApply?Style:string=Heading%201&FamilyName:string=ParagraphStyles
    const um = /^(\.uno:[\w.]+)\?(.+)$/.exec(args.uno || '');
    if (um) {
      args.uno = um[1]; args.args = Object.assign({}, args.args);
      for (const kv of um[2].split('&')) {
        const [k, v = ''] = kv.split('='); if (!k) continue;
        const [name, type] = decodeURIComponent(k).split(':');
        const val = decodeURIComponent(v.replace(/\+/g, ' '));
        args.args[name] = /^(long|short|int|double|float)$/i.test(type || '') ? Number(val) : /^bool/i.test(type || '') ? val === 'true' : val;
      }
    }
    if (a.cells && typeof a.cells === 'object') {   // shell values are strings: plain numbers go as numbers
      args.cells = {};
      for (const [c, v] of Object.entries(a.cells)) args.cells[c] = typeof v === 'string' && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v.trim()) ? Number(v) : v;
    }
    const r = await _runToolCore('edit_document', args, ctx);
    const raw = String((r && r.result) || '');
    let text = raw.replace(/^(\[r\d+\] )?Error: /, 'office: ');
    const ws = !_pcFolder(ctx) && !_cfFolder(ctx) ? _wsFolder(ctx) : '';
    if (ws) { const pre = String(ws).replace(/^\/+|\/+$/g, '') + '/'; text = text.split(pre).join('/root/'); }
    text = _dbxCfToRoot(text, ctx);
    return /^(\[r\d+\] )?Error/.test(raw) ? Object.assign(ok(text), { fail: 1 }) : ok(text);
  }
  return { ok_call: false, error: 'unknown host op ' + op };
}
// at most this many look images ride back on one run_walios result
const LOOK_MAX = 6;
// Host RPC from a guest that is NOT the warm REPL (the shell tool's `soffice`). Same
// frame shape as _wpyHostcall's; only the ops a one-shot shell program needs.
// The shell's soffice (walios-soffice.py): the full LibreOffice command line, run by the
// `libreoffice` tool's own handler so formats, filter options, --infilter and the
// conversation's folder (workspace, workspace folder, Dropbox or PC folder) behave exactly as
// the tool does. Paths come as /root/...; the report goes back with /root paths.
async function _sofficeGuest(a, ctx) {
  const rel = (p) => { const x = String(p || '').replace(/\/+$/, ''); if (x === '/root') return '.'; return x.startsWith('/root/') ? x.slice(6) : null; };
  const files = (Array.isArray(a.files) ? a.files : []).map(rel);
  if (!files.length || files.some((x) => x == null)) return { ok_call: false, error: 'soffice: inputs must be files under /root' };
  const outdir = a.outdir != null ? rel(a.outdir) : null;
  if (a.outdir != null && outdir == null) return { ok_call: false, error: 'soffice: --outdir must be under /root' };
  const r = await _runToolCore('libreoffice', { files, convert_to: String(a.convert_to || ''), outdir: outdir === '.' ? '' : outdir, options: Array.isArray(a.options) ? a.options.map(String) : [] }, ctx);
  let text = String((r && r.result) || '');
  const ws = !_pcFolder(ctx) && !_cfFolder(ctx) ? _wsFolder(ctx) : '';
  if (ws) { const pre = String(ws).replace(/^\/+|\/+$/g, '') + '/'; text = text.split(pre).join('/root/'); }
  text = _dbxCfToRoot(text, ctx);
  return { ok_call: true, text };
}
async function _waliosGuestCall(f, ctx) {
  try {
    if (f.op === 'office') return await _officeConvertGuest(f.args);
    if (f.op === 'soffice' && ctx) return await _sofficeGuest(f.args || {}, ctx);
    if (f.op === 'dbx' && ctx) return await _dbxGuest(f.args || {}, ctx);
    if ((f.op === 'web' || f.op === 'folder' || f.op === 'projects' || f.op === 'look' || f.op === 'page' || f.op === 'edit') && ctx) return await _hostToolGuest(f.op, f.args || {}, ctx);
    return { ok_call: false, error: 'unknown host op ' + f.op };
  } catch (e) { return { ok_call: false, error: String((e && e.message) || e) }; }
}

// Ask the configured vision fallback to describe an image, for models that cannot
// see. Mirrors the captioning path in tool_load_image.
// A call to the vision fallback (load_image, screenshot/page/screen captions, attached
// images). The fallback carries its own copy of the key, taken when the turn's config was
// built: when it is the managed session token and that has expired (a tab left open over
// night: pmartinez 2026-10-29, every caption "HTTP 401 unauthorized" for 3 h while the
// main calls re-minted silently), re-mint it like _withProviderRetry does and retry once.
// Only for a fallback on THIS server (same origin): a personal provider's key is never
// replaced with the session token.
async function _visionFetch(fb, ctx, init) {
  const url = String(fb.endpoint).replace(/\/$/, '') + '/chat/completions';
  let res = await fetch(url, init);
  let sameOrigin = false;
  try { sameOrigin = new URL(url, self.location.href).origin === self.location.origin; } catch (_) {}
  if (res.status === 401 && sameOrigin && ctx && ctx._authRefreshUrl) {
    const tok = await _refreshAuthToken(ctx._authRefreshUrl);
    if (tok) {
      fb.apiKey = tok;   // later captions this turn use the fresh token
      init.headers = Object.assign({}, init.headers, { 'Authorization': 'Bearer ' + tok });
      try { self.postMessage({ type: 'managed-token-refreshed', token: tok }); } catch (_) {}
      res = await fetch(url, init);
    }
  }
  return res;
}
async function _captionImage(dataUrl, ctx, what, prompt) {
  const _vis = ctx && ctx._agentConfig && ctx._agentConfig.vision;
  const fb = _vis && _vis.fallback;
  if (!fb || !fb.endpoint || !fb.apiKey || !fb.model) {
    return 'Error: this model cannot see images and no vision fallback is configured, so the screenshot is unusable. Switch to a vision-capable model, or set a vision fallback in Settings → AI provider.';
  }
  try {
    const res = await _visionFetch(fb, ctx, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + fb.apiKey },
      body: JSON.stringify({
        model: fb.model,
        session_id: (ctx && ctx._sessionId) || undefined,           // file the caption under the conversation's transcript session
        conversation_title: (ctx && ctx._conversationTitle) || undefined,
        messages: [{ role: 'user', content: [
          { type: 'text', text: prompt || 'This is a screenshot of ' + what + '. Describe the rendered layout precisely for a developer who cannot see it: overall structure and position of each region, alignment and spacing problems, overlapping or clipped elements, colours and contrast, and any text that is cut off. Transcribe visible text verbatim. Be factual; call out anything that looks broken.' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ] }],
        max_tokens: 2048,
      }),
      signal: (ctx && ctx.signal) || undefined,
    });
    if (!res.ok) {
      let txt = ''; try { txt = (await res.text()).slice(0, 300); } catch (_) {}
      return 'Error: vision fallback captioning failed (HTTP ' + res.status + (txt ? ': ' + txt : '') + ').';
    }
    const j = await res.json();
    const m = j && j.choices && j.choices[0] && j.choices[0].message;
    let caption = m && m.content;
    if (!caption && m && (Array.isArray(m.reasoning_details) || m.reasoning)) {
      caption = Array.isArray(m.reasoning_details)
        ? m.reasoning_details.map(x => (x && x.text) || '').join('\n')
        : m.reasoning;
    }
    return caption ? String(caption).trim() : 'Error: vision fallback returned no caption.';
  } catch (e) {
    return 'Error: vision fallback captioning request failed (' + ((e && e.message) || e) + ').';
  }
}

// Vision pre-step helper: describe an image the USER attached, for the request they
// made, so a text-only conversation model can act on it. One request, no tools.
// Reports its usage (attributed to the fallback model) like a round would.
async function _describeUserImage(dataUrl, ctx, requestText) {
  const _vis = ctx && ctx._agentConfig && ctx._agentConfig.vision;
  const fb = _vis && _vis.fallback;
  if (!fb || !fb.endpoint || !fb.apiKey || !fb.model) return 'Error: no vision fallback is configured — the attached image could not be examined.';
  const prompt = 'The user attached this image together with the request below. You are the eyes of a text-only assistant that will carry out the request but cannot see the image. '
    + 'Describe the image content precisely and completely: what it shows, its structure and layout, every visible text transcribed verbatim, colours, states, and anything that looks broken or notable. '
    + 'Do NOT carry out the request yourself and do NOT propose solutions — only describe what is in the image.'
    + (requestText ? '\n\nThe user\'s request:\n' + requestText.slice(0, 4000) : '');
  try {
    const res = await _visionFetch(fb, ctx, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + fb.apiKey },
      body: JSON.stringify({
        model: fb.model,
        // Same session/title tags the rounds carry, so the server files this vision
        // call under the conversation's transcript session instead of 'no-session'.
        session_id: (ctx && ctx._sessionId) || undefined,
        conversation_title: (ctx && ctx._conversationTitle) || undefined,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }] }],
        max_tokens: 3000,
      }),
      signal: (ctx && ctx.signal) || undefined,
    });
    if (!res.ok) {
      let txt = ''; try { txt = (await res.text()).slice(0, 300); } catch (_) {}
      return 'Error: the vision model could not describe the attached image (HTTP ' + res.status + (txt ? ': ' + txt : '') + ').';
    }
    const j = await res.json();
    if (j && j.usage) ctx.emit({ type: 'usage', usage: j.usage, model: fb.model });
    const m = j && j.choices && j.choices[0] && j.choices[0].message;
    let text = m && m.content;
    if (!text && m && (Array.isArray(m.reasoning_details) || m.reasoning)) {
      text = Array.isArray(m.reasoning_details) ? m.reasoning_details.map(x => (x && x.text) || '').join('\n') : m.reasoning;
    }
    return text ? String(text).trim() : 'Error: the vision model returned no description.';
  } catch (e) {
    return 'Error: the vision model request failed (' + ((e && e.message) || e) + ').';
  }
}

// A JPEG data URL over the per-image budget → re-encoded smaller to fit.
async function _shrinkShot(dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if (b64.length <= IMAGE_MAX_B64_BYTES) return dataUrl;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const c = await _compressImageToFit(bytes, 'image/jpeg', IMAGE_MAX_B64_BYTES);
    if (c) {
      let s = ''; const CHUNK = 0x8000;
      for (let i = 0; i < c.bytes.length; i += CHUNK) s += String.fromCharCode.apply(null, c.bytes.subarray(i, i + CHUNK));
      return 'data:' + c.mime + ';base64,' + btoa(s);
    }
  } catch (_) {}
  return dataUrl;
}

async function tool_screenshot(args, ctx) {
  const asked = String((args && args.path) || '').trim();
  let path = asked.replace(/^\/+/, '');
  if (!path) return { result: 'Error: "path" is required (OPFS path of the artifact to capture, e.g. "sandpie/artifacts/report.html").' };
  // A conversation working in a folder on this PC or in Dropbox: the file is THERE, not in
  // the workspace — the page renders it by its located key (as the page tool does). Before,
  // every such screenshot failed "file not found" (2026-11-03 census: ~45 of 96 errors).
  if (!_isSharedPkgPath(asked) && (_onPc(ctx, asked) || _cfFolder(ctx))) {
    const t = _pageTarget(asked.replace(/#.*$/, ''), ctx);
    if (t.error) return { result: 'Error: ' + t.error };
    if (t.key) path = t.key;
  }

  const opts = {
    width:     Math.max(0, Math.min(4096, (args && args.width) | 0)),
    height:    Math.max(0, Math.min(16384, (args && args.height) | 0)),
    full_page: !!(args && args.full_page),
    wait_ms:   Math.max(0, Math.min(10000, (args && args.wait_ms) | 0)),
    live:      !!(args && args.live),
    exact_width: !!(args && args.exact_width),
    pages:     String((args && args.pages) || '').slice(0, 60),   // a PDF's pages, e.g. "2" or "1-3"
    grid:      !!(args && args.grid),
  };
  // region: zoom into [x0,y0,x1,y1], fractions of the page/image (PDF and image files)
  if (args && args.region != null) {
    let r = args.region;
    if (typeof r === 'string') { try { r = JSON.parse(r); } catch (_) { r = r.split(/[\s,]+/).filter(Boolean).map(Number); } }
    if (!Array.isArray(r) || r.length !== 4 || r.some((v) => typeof v !== 'number' && isNaN(+v))) return { result: 'Error: "region" is [x0, y0, x1, y1] as fractions of the page (0-1, origin top-left), e.g. [0.5, 0.2, 0.75, 0.45].' };
    r = r.map((v) => Math.max(0, Math.min(1, +v)));
    if (r[2] - r[0] < 0.005 || r[3] - r[1] < 0.005) return { result: 'Error: "region" is [x0, y0, x1, y1] with x1 > x0 and y1 > y0 (fractions of the page, 0-1).' };
    if (!/\.(pdf|png|jpe?g|gif|webp)$/i.test(path.replace(/#.*$/, ''))) return { result: 'Error: "region" zooms into a PDF page or an image file; for an HTML page use width/full_page.' };
    opts.region = r;
  }

  const id = 'shot_' + Math.random().toString(36).slice(2);
  const out = await new Promise((resolve) => {
    // Settle on page reply, timeout, OR abort — see tool_share for why abort is wired.
    let settled = false;
    const finish = (d) => {
      if (settled) return; settled = true;
      clearTimeout(timer); _shotReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      resolve(d);
    };
    const onAbort = () => finish({ ok: false, error: 'screenshot aborted (turn stopped).' });
    const timer = setTimeout(() => finish({ ok: false, error: 'the page did not answer within ' + (SHOT_TIMEOUT / 1000) + 's. '
        + 'Total silence (rather than an error) almost always means sandpie.html is running cached assets older than this worker, '
        + 'so the page-side screenshot handler is missing — ask the user to hard-reload the page. '
        + 'It is NOT caused by the tab being unfocused: capture runs in an offscreen frame and works with the tab hidden.' }), SHOT_TIMEOUT);
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ ok: false, error: 'screenshot aborted (turn stopped).' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _shotReqs.set(id, { resolve: finish });
    try {
      // replyType lets a page that lacks this handler fail fast and explain itself
      // instead of leaving the tool to time out in silence.
      self.postMessage({ type: 'forward-to-page', payload: { type: 'screenshot-request', replyType: 'screenshot-result', id, args: { path, opts, conv: (ctx && ctx._conversation_file_name) || null } } });
    } catch (e) {
      finish({ ok: false, error: 'could not reach the page (' + ((e && e.message) || e) + ')' });
    }
  });

  if (!out || !out.ok || !out.dataUrl) {
    return { result: 'Error: screenshot of "' + asked + '" failed — ' + ((out && out.error) || 'unknown error') + '.' };
  }

  // Shrink to the per-image budget if the capture came out large (a full-page shot
  // of a long document easily exceeds it).
  // A multi-page PDF comes back as one image per page (out.pages); anything else is one image.
  const pages = Array.isArray(out.pages) && out.pages.length > 1 ? out.pages : null;
  const savedPages = [];
  let dataUrl = null, saved = null;
  if (pages) {
    for (const pg of pages) {
      pg.dataUrl = await _shrinkShot(pg.dataUrl);
      savedPages.push(await _saveShot(pg.dataUrl, asked, ctx, '-p' + pg.n));
    }
  } else {
    dataUrl = await _shrinkShot(out.dataUrl);
    saved = await _saveShot(dataUrl, asked, ctx);   // a copy in the chat's .work folder
  }

  const warns = Array.isArray(out.warnings) ? out.warnings : [];
  // Say WHICH surface produced the image. "The user's current view" and "a clean
  // render" support very different conclusions, and the model can't tell them apart
  // from pixels alone.
  const MODE_NOTE = {
    'side-panel': 'THE USER\'S CURRENT VIEW, captured live from the side panel — it reflects their actual state (loaded data, selected tab, scroll position, typed input). This is what they are looking at.',
    'conversation-frame': 'the live artifact card in the conversation, in whatever state it currently holds.',
    'fresh-render': 'a clean render from the file on disk, in its initial state — NOT the user\'s current view.',
  };
  let text = 'screenshot:' + asked + ' (' + (pages ? pages.length + ' page images' : out.width + '×' + out.height + 'px')
    + (opts.full_page ? ', full page' : '') + ')\n\nSOURCE: ' + (MODE_NOTE[out.mode] || MODE_NOTE['fresh-render']);
  text += warns.length
    ? '\n\nFIDELITY CAVEATS — the render is faithful EXCEPT:\n- ' + warns.join('\n- ')
      + '\nTreat those areas as unverified; everything else is what the browser actually draws.'
    : '\n\nNo fidelity caveats: this is what the browser actually draws.';

  // A text-only model cannot use the pixels — caption instead, so it still gets
  // something it can reason over rather than a wasted turn.
  const _vis = ctx && ctx._agentConfig && ctx._agentConfig.vision;
  const blind = !!(_vis && !_vis.canSee);

  // Several PDF pages: one image per page, each saved on its own (see capturePdf).
  if (pages) {
    const images = [], keys = [], lines = [];
    for (let i = 0; i < pages.length; i++) {
      const pg = pages[i], s = savedPages[i];
      if (s) keys.push(s.key);
      let line = 'Page ' + pg.n + ' (' + pg.width + '×' + pg.height + 'px)' + (s ? ' — saved: ' + s.rel : '');
      if (blind) line += '\n(described by a vision model — this model cannot see images):\n' + await _captionImage(pg.dataUrl, ctx, 'page ' + pg.n + ' of ' + path);
      else images.push({ path, dataUrl: pg.dataUrl, page: pg.n, ...(s ? { saved: s.rel } : {}) });
      lines.push(line);
    }
    const res = text + '\n\n' + lines.join('\n') + (blind ? '' : '\n\nThe page images follow in this order.');
    return { result: res, ...(images.length ? { images } : {}), ...(keys.length ? { shot: keys } : {}) };
  }

  if (blind) {
    const caption = await _captionImage(dataUrl, ctx, 'a web page rendered from ' + path);
    return { result: text + '\n\n(described by a vision model — this model cannot see images):\n\n' + caption + (saved ? '\n\nSaved: ' + saved.rel : ''), shot: saved && saved.key };
  }

  return { result: text + (saved ? '\n\nSaved: ' + saved.rel : ''), image: { path, dataUrl, ...(saved ? { saved: saved.rel } : {}) }, shot: saved && saved.key };
}

// Every screenshot is also kept as a file in the chat's scratch folder (.work/<chat>/screenshots/),
// where the conversation works (workspace, its folder, a PC or Dropbox folder): for debugging
// what the model saw, and the chat shows it inside the screenshot's box (expanded only).
// → { rel (as the model names it), key (_locKey: what the page reads) } | null. Never fails the tool.
async function _saveShot(dataUrl, asked, ctx, suffix) {
  try {
    const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    const bin = atob(m[2]); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const name = String(asked).split(/[\\/]/).pop().replace(/[#?].*$/, '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40) || 'page';
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..*$/, '') + '-' + String(Date.now() % 1000).padStart(3, '0');
    const chat = String((ctx && ctx._conversation_file_name) || 'chat').replace(/[^A-Za-z0-9._-]/g, '-');
    const rel = '.work/' + chat + '/screenshots/' + ts + '-' + name + (suffix || '') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
    const ws = _wsFolder(ctx);
    const full = ws ? ws + '/' + rel : rel;
    const w = await _diagramWriteBytes(full, bytes, ctx);
    if (!/^Created /.test(String((w && w.result) || ''))) return null;
    const k = _locKey(full, ctx);
    return k.error ? null : { rel, key: k.key };
  } catch (_) { return null; }
}

// ---- page() — drive a web page the model wrote, Playwright-style --------------
// Same worker → page round-trip as screenshot: the steps go to page-driver.js, which runs
// them in a hidden frame (browser) or a hidden window over CDP (desktop app) and answers
// with a summary per step, where the page is now, and the console errors, uncaught
// exceptions and failed requests since the last call. One page session per turn
// (ctx._pageSession): the page stays open between calls so a flow can span several, and
// it is closed when the turn ends (_pageClose, from the run's finally) or is stopped.
const PAGE_TIMEOUT = 150000;
const PAGE_MAX_STEPS = 40;
const _pageToolReqs = new Map();
const _pageSessionOf = (ctx) => ctx._pageSession || (ctx._pageSession = 'pg' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
function _pageClose(ctx) {
  if (!ctx || !ctx._pageSession) return;
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'page-close', session: ctx._pageSession } }); } catch (_) {}
  ctx._pageSession = null;
}
// goto's path → { key } (workspace path or located "pc:"/"cloud:" key) | { url } | { error }
function _pageTarget(raw, ctx) {
  const s = String(raw == null ? '' : raw).trim();
  if (/^https?:\/\//i.test(s)) return { url: s };
  if (!s) return { error: 'goto needs "path": the HTML file to open (or url: a local dev server).' };
  const hash = s.includes('#') ? s.slice(s.indexOf('#')) : '';
  const r = _locKey(hash ? s.slice(0, s.indexOf('#')) : s, ctx);
  return r.error ? r : { key: r.key + hash };
}
const _pageLast = new Map();   // page session -> the last goto it ran (reopen target)
const _PAGE_KEYS = ['action', 'path', 'url', 'selector', 'text', 'key', 'js', 'timeout', 'state', 'width', 'height', 'full_page', 'count'];
async function tool_page(args, ctx) {
  args = args || {};
  const list = Array.isArray(args.steps) && args.steps.length ? args.steps : [args];
  if (list.length > PAGE_MAX_STEPS) return { result: 'Error: at most ' + PAGE_MAX_STEPS + ' steps per call.' };
  const steps = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || !raw.action) return { result: 'Error: every step needs an "action" (goto, click, fill, press, wait_for, evaluate, screenshot, close).' };
    const st = {};
    for (const k of _PAGE_KEYS) if (raw[k] != null) st[k] = raw[k];
    if (st.action === 'goto') {
      const t = st.url ? { url: String(st.url) } : _pageTarget(st.path, ctx);
      if (t.error) return { result: 'Error: ' + t.error };
      if (t.url) st.url = t.url; else st.key = t.key;
      st.label = String(raw.path || raw.url);   // as the model wrote it, for the summary
      delete st.path;
    }
    steps.push(st);
  }
  // A named session only for bare tool calls (tests keep a page across calls). In an agent turn
  // (ctx._turnId) the page is the turn's own: a model-written name could share another chat's
  // window (audit W9).
  const session = (args.session && !ctx._turnId) ? String(args.session) : _pageSessionOf(ctx);
  // What to reopen if no page is open when the first step needs one: this call's own path
  // (a model passing path with click steps), else the last page this conversation opened.
  const lastGoto = steps.filter((x) => x.action === 'goto').pop();
  if (lastGoto) _pageLast.set(session, { key: lastGoto.key, url: lastGoto.url, label: lastGoto.label, width: lastGoto.width, height: lastGoto.height });
  let reopen = null;
  if (steps[0] && steps[0].action !== 'goto' && steps[0].action !== 'close') {
    const p = args.path || (list[0] && list[0].path);
    if (p) { const t = _pageTarget(p, ctx); if (!t.error) reopen = { key: t.key, url: t.url, label: String(p) }; }
    if (!reopen) reopen = _pageLast.get(session) || null;
  }
  const id = 'page_' + Math.random().toString(36).slice(2);
  const out = await new Promise((resolve) => {
    let settled = false;
    const finish = (d) => {
      if (settled) return; settled = true;
      clearTimeout(timer); _pageToolReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      resolve(d);
    };
    const onAbort = () => { _pageClose(ctx); finish({ ok: false, error: 'page aborted (turn stopped).' }); };
    const timer = setTimeout(() => finish({ ok: false, error: 'the page did not answer within ' + (PAGE_TIMEOUT / 1000) + 's. '
        + 'Total silence (rather than an error) usually means sandpie.html is running cached assets older than this worker — ask the user to reload the page.' }), PAGE_TIMEOUT);
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ ok: false, error: 'page aborted (turn stopped).' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _pageToolReqs.set(id, { resolve: finish });
    try { self.postMessage({ type: 'forward-to-page', payload: { type: 'page-request', replyType: 'page-result', id, args: { session, steps, backend: args.backend, reopen, conv: ctx._conversation_file_name || null } } }); }
    catch (e) { finish({ ok: false, error: 'could not reach the page (' + ((e && e.message) || e) + ')' }); }
  });
  if (!out || (!out.lines && out.error)) return { result: 'Error: page failed — ' + ((out && out.error) || 'unknown error') + '.' };

  const how = out.backend === 'cdp' ? 'desktop app: a real Chromium window, trusted mouse/keyboard input' : 'in-browser frame: synthetic DOM events (isTrusted=false)';
  let text = (out.error ? 'Error: ' : '') + 'page (' + how + ')\n' + out.lines.map((l, i) => (i + 1) + '. ' + l).join('\n');
  if (out.error) text += (out.lines.length ? '\n' : '') + 'FAILED — ' + out.error;
  if (out.url) text += '\n\nNow at: ' + String(out.url).replace(/[?&]__sp_probe=1/, '') + (out.title ? ' — "' + out.title + '"' : '');
  const log = Array.isArray(out.log) ? out.log : [];
  if (out.url) text += '\nConsole errors / exceptions / failed requests since the last page call: ' + (log.length ? '\n' + log.map((e) => '- [' + e.kind + '] ' + e.text).join('\n') : 'none');
  for (const n of out.notes || []) text += '\nNOTE: ' + n;
  if (!out.image) return { result: text };
  const dataUrl = await _shrinkShot(out.image.dataUrl);
  const warns = out.image.warnings || [];
  if (warns.length) text += '\nScreenshot caveats: ' + warns.join(' ');
  const _vis = ctx && ctx._agentConfig && ctx._agentConfig.vision;
  if (_vis && !_vis.canSee) {
    const caption = await _captionImage(dataUrl, ctx, 'a web page under test (' + (out.url || '') + ')');
    return { result: text + '\n\nScreenshot (described by a vision model — this model cannot see images):\n\n' + caption };
  }
  return { result: text, image: { path: 'page-' + Date.now() + '.jpg', dataUrl } };
}

// ---- ask() — worker → page round-trip for user clarifications -------
// The worker posts the questions to the page (forward-to-page relay), the page
// renders them as a multiple-choice card, and the user clicks an option. The
// page replies ask-result with the chosen answers, and this promise resolves.
// ---- change_folder() — worker → page consent round-trip ----------------
// Switching the conversation's project folder needs the page: the project
// registry and the modal live in projects.js on the main thread. WRITE-ONLY
// trigger: the deliverables must genuinely belong in the target folder —
// reads are never a reason (read_file/search already reach any folder).
// The page shows a consent modal; the user's Accept/Deny resolves this tool.
async function tool_change_folder(args, ctx) {
  const target = String(args.target || '').trim();
  const reason = String(args.reason || '').trim();
  if (!target) return { result: 'Error: "target" is required — the folder to move this conversation\'s writes to (an existing project\'s name, a cloud path, or a new folder name).' };
  if (!reason) return { result: 'Error: "reason" is required — one sentence on what you will WRITE there and why it belongs there.' };
  const id = 'cf_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    // No timeout — the user can take as long as they need. Abort (Stop) unwinds.
    let resolved = false;
    const onAbort = () => {
      _cfReqs.delete(id);
      if (!resolved) { resolved = true; resolve({ result: 'Error: change_folder aborted (turn stopped).' }); }
    };
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { onAbort(); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _cfReqs.set(id, { resolve: (out) => { if (!resolved) { resolved = true; resolve(out); } } });
    try {
      self.postMessage({ type: 'forward-to-page', payload: {
        type: 'change-folder-request', id,
        convId: (ctx && ctx._conversation_file_name) || '',
        args: { target, reason }
      }});
    } catch (e) {
      _cfReqs.delete(id); if (!resolved) { resolved = true; resolve({ result: 'Error: could not reach the page to ask (' + ((e && e.message) || e) + ').' }); }
    }
  });
}

// The loop is BLOCKED (suspended) while waiting — no new rounds until the user
// answers. If the user hits stop, ctx.signal aborts and the promise rejects.
async function tool_ask({ questions }, ctx) {
  // Options as objects ({label, description}…) or questions nested inside options
  // used to reach the card raw and print "[object Object]" (ask-normalize.js).
  const norm = self.SandpieAsk.normalize(questions);
  if (norm.error) return { result: norm.error };
  questions = norm.questions;
  // Sanitize. A default that isn't verbatim in options used to be a hard error,
  // which sent weaker models into a retry loop (they'd re-issue the call with a
  // slightly-reworded default and fail again). Instead COERCE: keep the model's
  // intended default by appending it as a real option when there's room (≤5),
  // otherwise fall back to the first option. Never error on a default mismatch.
  const sanitized = questions.map(q => {
    let options = q.options.slice(0, 5);
    let def = q.default;
    if (def && !options.includes(def)) {
      if (options.length < 5) options = options.concat([def]);
      else def = options[0];
    }
    return { ...q, options, default: def || options[0], allow_freeform: !!q.allow_freeform };
  });
  const id = 'ask_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    // No timeout — the user can take as long as they need. But wire to abort.
    const onAbort = () => {
      _askReqs.delete(id);
      if (!resolved) { resolved = true; resolve({ result: 'Error: ask request aborted (turn stopped).' }); }
    };
    let resolved = false;
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { onAbort(); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _askReqs.set(id, { resolve: (out) => { if (!resolved) { resolved = true; resolve(out); } } });
    try {
      self.postMessage({ type: 'forward-to-page', payload: {
        type: 'ask-question', id,
        convId: (ctx && ctx._conversation_file_name) || '',
        tcId: (ctx && ctx._currentToolCallId) || '',
        args: { questions: sanitized }
      }});
    } catch (e) {
      _askReqs.delete(id); if (!resolved) { resolved = true; resolve({ result: 'Error: could not reach the page to ask (' + ((e && e.message) || e) + ').' }); }
    }
  });
}

// Page round trips for team packages, whose hub paths only the page knows:
//   hydrate-request      → fetch one file into OPFS → { ok }
//   shared-index-request → every installed file the hub holds → { files: [{path, size}] }
// Resolves with the reply payload, or null on timeout / no page.
const _pageReqs = new Map();
function _pageCall(type, data, timeoutMs) {
  const id = 'pg_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { _pageReqs.delete(id); resolve(null); }, timeoutMs);
    _pageReqs.set(id, (payload) => { clearTimeout(timer); _pageReqs.delete(id); resolve(payload || null); });
    try { self.postMessage({ type: 'forward-to-page', payload: { type, replyType: type.replace(/-request$/, '-result'), id, ...data } }); }
    catch (_) { clearTimeout(timer); _pageReqs.delete(id); resolve(null); }
  });
}
// Fetch a file into OPFS through the page (sync provider hydrate → sharing.js).
async function _pageHydrate(rel) { const p = await _pageCall('hydrate-request', { rel }, 120000); return !!(p && p.ok); }
// Installed team-package files under `base` that aren't on disk, as listing rows
// (files plus the folders between them). Merged into list_files like cloud files.
async function _sharedEntriesUnder(base, recursive) {
  const pre = 'sandpie/shared-installed';
  const b = String(base || '').replace(/^\/+|\/+$/g, '');
  if (b && !(b === 'sandpie' || b === pre || b.startsWith(pre + '/'))) return [];
  const p = await _pageCall('shared-index-request', {}, 12000);   // the page waits up to 8s for its first hub listing
  const files = (p && Array.isArray(p.files)) ? p.files : [];
  const lead = b ? b + '/' : '', rows = [], dirs = new Set();
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || !f.path.startsWith(lead)) continue;
    const rest = f.path.slice(lead.length), segs = rest.split('/');
    if (!recursive && segs.length > 1) { dirs.add(lead + segs[0]); continue; }
    for (let i = 1; i < segs.length; i++) dirs.add(lead + segs.slice(0, i).join('/'));
    rows.push({ path: f.path, kind: 'file', size: f.size, cloudMtime: f.mtime || null });
  }
  // 'directory', the worker's word for a folder (cloud-dropbox-worker.js). This said 'folder',
  // which every listing here reads as a FILE: /root/sandpie/shared-installed in a PC- or
  // Dropbox-folder chat showed each app as a 0-byte file dated 1970 that could not be opened.
  for (const d of dirs) rows.push({ path: d, kind: 'directory', size: null, cloudMtime: null });
  return rows;
}
// Local copy, else fetch it on demand (SKILL.md files are not kept on disk).
async function _readOrHydrate(rel) {
  try { return await opfsReadBytes(rel); }
  catch (e) { if (await hydrateAsync(rel)) return await opfsReadBytes(rel); throw e; }
}
// write_skill — create or replace a personal skill (sandpie/skills/<name>/). The one
// way to write a skill, conversation folder or not: it writes the frontmatter the
// skill index needs (a malformed SKILL.md is silently left out of it), refuses names
// the index can't use, and refuses a name a team skill already has (the hub is
// authoritative: installing that team skill would delete this one).
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
async function tool_write_skill({ name, description, body, files, overwrite }, ctx) {
  const n = String(name == null ? '' : name).trim();
  if (!SKILL_NAME_RE.test(n) || n.length > 64) return { result: 'Error: "name" must be lowercase letters, digits, "-" or "_" (starting with a letter or digit), at most 64 characters.' };
  const desc = String(description == null ? '' : description).replace(/\s+/g, ' ').trim();
  if (!desc) return { result: 'Error: "description" is required — it is how a future conversation decides to load this skill, so say WHEN to use it.' };
  if (typeof body !== 'string' || !body.trim()) return { result: 'Error: "body" is required (the skill\'s instructions, Markdown).' };
  const fold = (s) => String(s).toLowerCase().replace(/_/g, '-');
  if ((ctx && ctx._teamSkills || []).some((t) => fold(t) === fold(n))) return { result: `Error: a team skill named "${n}" already exists, and it would replace a personal skill of the same name. Pick another name.` };
  const dir = 'sandpie/skills/' + n;
  const main = dir + '/SKILL.md';
  let exists = false;
  try { await _opfsGetFile(main); exists = true; } catch (_) { try { exists = await hydrateAsync(main); } catch (_) { exists = true; } }
  if (exists && !overwrite) return { result: `Error: the skill "${n}" already exists; nothing was written. Pass overwrite:true to replace it (load_skill it first to see what it holds).` };
  // Extra files: { "relative/path": "text" } inside the skill folder.
  const extra = [];
  if (files != null) {
    if (typeof files !== 'object' || Array.isArray(files)) return { result: 'Error: "files" must be an object of { "relative/path": "text content" }.' };
    for (const [k, v] of Object.entries(files)) {
      const segs = String(k).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
      if (!segs.length || segs.includes('..') || /^skill\.md$/i.test(segs.join('/'))) return { result: `Error: invalid file path in "files": ${k}` };
      if (typeof v !== 'string') return { result: `Error: "files.${k}" must be text.` };
      extra.push([dir + '/' + segs.join('/'), v]);
    }
  }
  // One line, unquoted: the skill index takes everything after the first colon.
  const text = `---\nname: ${n}\ndescription: ${desc}\n---\n\n${body.replace(/^\s+/, '')}${body.endsWith('\n') ? '' : '\n'}`;
  const written = [];
  try {
    for (const [p, c] of [[main, text]].concat(extra)) {
      await opfsWriteBytes(p, new TextEncoder().encode(c));
      _invalidateFileCache(p);
      written.push(p);
    }
  } catch (e) { return { result: `Write failed: ${(e && e.message) || e}` + (written.length ? ` (written so far: ${written.join(', ')})` : '') }; }
  // New files must be marked dirty, or the sync's orphan cleanup deletes them.
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: written, owner: ctx && ctx.agentId } }); } catch (_) {}
  return { result: `${exists ? 'Replaced' : 'Created'} skill "${n}": ${written.join(', ')}. It is listed in the Skills section from the next message on.` };
}

// write_routine — create or replace a routine (sandpie/routines/<name>.md, routines.js):
// prose the app sends as a new turn of the routine's own conversation on a schedule.
// The schedule is checked with the same parser the scheduler uses (routine-schedule.js),
// so a routine this accepts is one that runs. `created` anchors the schedule: a new
// routine first runs at its next slot, not right away.
async function tool_write_routine({ name, title, schedule, body, overwrite }, ctx) {
  const n = String(name == null ? '' : name).trim();
  if (!SKILL_NAME_RE.test(n) || n.length > 64) return { result: 'Error: "name" must be lowercase letters, digits, "-" or "_" (starting with a letter or digit), at most 64 characters.' };
  const t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim() || n;
  const sch = String(schedule == null ? '' : schedule).replace(/\s+/g, ' ').trim();
  let parsed;
  try { parsed = self.SandpieSchedule.parse(sch); }
  catch (e) { return { result: `Error: invalid "schedule" (${e.message}). Use a 5-field cron like "0 8 * * *" (every day at 08:00) or "30 9 * * 1-5" (weekdays 09:30), an alias (@hourly, @daily, @weekly, @monthly), or an interval like "every 2h".` }; }
  if (typeof body !== 'string' || !body.trim()) return { result: 'Error: "body" is required: the instructions to carry out on every run, in prose.' };
  const file = 'sandpie/routines/' + n + '.md';
  let prev = null;
  try { prev = new TextDecoder().decode(await _readOrHydrate(file)); } catch (_) {}
  if (prev != null && !overwrite) return { result: `Error: the routine "${n}" already exists; nothing was written. Pass overwrite:true to replace it (read_file ${file} first to see it).` };
  // Replacing keeps the original `created` (the schedule's anchor) and a paused state.
  const keep = (k) => { const m = prev && new RegExp('^' + k + '\\s*:\\s*(.+)$', 'im').exec(prev.split(/\n---/)[0]); return m ? m[1].trim() : ''; };
  const created = keep('created') || new Date().toISOString();
  const enabled = /^(false|no|off|0)$/i.test(keep('enabled')) ? 'false' : 'true';
  const text = `---\ntitle: ${t}\nschedule: ${sch}\ncreated: ${created}\nenabled: ${enabled}\n---\n\n${body.replace(/^\s+/, '')}${body.endsWith('\n') ? '' : '\n'}`;
  try {
    await opfsWriteBytes(file, new TextEncoder().encode(text));
    _invalidateFileCache(file);
  } catch (e) { return { result: `Write failed: ${(e && e.message) || e}` }; }
  // Marks it dirty for the sync (else its orphan cleanup deletes it) and tells the sidebar.
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [file], owner: ctx && ctx.agentId } }); } catch (_) {}
  const nx = parsed.next(new Date(), Date.parse(created) || Date.now());
  const when = nx ? nx.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never (the schedule has no future time)';
  return { result: `${prev != null ? 'Replaced' : 'Created'} routine "${n}" (${file}). Schedule: ${sch}. Next run: ${when}${enabled === 'false' ? ' (but it is paused)' : ''}. It runs while sandpie is open; a run missed while it was closed happens once, the next time it opens. Every run is a new turn in the routine's own conversation, listed under Routines in the sidebar.` };
}

async function tool_load_skill({ name }, ctx) {
  const n = String(name || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(n)) return { result: 'Error: invalid skill name "' + name + '". Use the exact name from the Skills section.' };
  // The registry is authoritative even when a stale local/shared copy survives.
  // Ordinary skills are identified explicitly by a negative registry result. A
  // missing reply must not silently authorize a stale integration instruction.
  const access = await _pageCall('plugin-skill-request', { name: n }, 8000);
  if (!access || access.ok !== true) {
    return { result: 'Error: this skill is unavailable because the owning plugin is unavailable or disconnected.' };
  }
  const file = 'sandpie/skills/' + n + '/SKILL.md';
  const sharedFile = 'sandpie/shared-installed/' + n + '/SKILL.md';   // shared, installed skill package
  // Shared first: the hub copy is authoritative (it replaces same-named local
  // skills), so the model must load the same copy the skill index advertises.
  let text;
  try { text = new TextDecoder().decode(await _readOrHydrate(sharedFile)); }
  catch (e) {
    try { text = new TextDecoder().decode(await _readOrHydrate(file)); }
    catch (e2) {
      // Server skills are files in sandpie/skills/ too (context.js syncServerSkills writes them
      // at start), so there is no third source to ask.
      return { result: 'Error: no skill named "' + n + '" — neither ' + sharedFile + ' nor ' + file + ' exists.' };
    }
  }
  const body = text.replace(/^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim();
  return { result: body || text };
}

const FILE_TOOL_CAP = 28 * 1024;
const FILE_TEXT_MAX = 2 * 1024 * 1024;
const SEARCH_SKIP_TOP = 'sandpie/conversations';
// Active chats' metas (titles, summaries, file lists) live in sandpie/config/chats since
// 2026-11-23 (conversations.js metaPath): a workspace search skips them with the chats.
const SEARCH_SKIP_ALSO = 'sandpie/config/chats';

function normFilesPath(p) {
  return String(p == null ? '' : p).replace(/^\/+/, '').replace(/^files\//, '').replace(/\/+$/, '');
}

function globToRegExp(glob) {
  const g = String(glob); let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') { if (g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'i');
}

async function opfsCollect(startRel, { recursive = false, includeDirs = false, max = 5000, skipTop = null } = {}) {
  const startParts = startRel ? startRel.split('/').filter(Boolean) : [];
  let startDir;
  try { startDir = await opfsResolveDir(startParts); } catch { return null; }
  const out = [];
  async function walk(dir, prefix) {
    const items = [];
    for await (const [nm, h] of dir.entries()) items.push([nm, h]);
    items.sort((a, b) => a[0].localeCompare(b[0]));
    for (const [nm, h] of items) {
      if (out.length >= max) return;
      const full = prefix ? prefix + '/' + nm : nm;
      if (h.kind === 'directory') {
        if (includeDirs) out.push({ path: full, kind: 'directory' });
        if (recursive && !(skipTop && (Array.isArray(skipTop) ? skipTop.includes(full) : skipTop === full))) await walk(h, full);
      } else { out.push({ path: full, kind: 'file', handle: h }); }
    }
  }
  await walk(startDir, startRel);
  return out;
}

// ── file-content dedupe ──────────────────────────────────────────────────
// Don't re-emit file content the model already has in context. Keyed
// conv|path|range → FNV-1a hash of the exact payload last emitted for that
// slice; an unchanged re-read returns a small stub pointing at the earlier
// copy instead of the bytes. Correctness needs NO write-invalidation
// bookkeeping: the hash is recomputed from the CURRENT file on every read, so
// any change (write_file, edit_file, a run_python write) hashes differently
// and re-emits in full. Cleared when an overflow folds this turn's results — the
// earlier copy may have been folded away, so the next read must re-emit.
const _emittedFileHashes = new Map();
// Drop every cached read/refusal hash for one path (any offset/limit range and
// the refusal-echo key). MUST run whenever a path's content could have changed
// out from under the cache — write_file, edit_file, delete_file, run_python —
// otherwise a later read_file returns "unchanged, work from your copy" for a
// file that was in fact deleted or rewritten, and the model can't recover it.
// Keys are `conv|path|suffix`; matching `|path|` is exact (a prefix like `foo`
// won't match `foobar` thanks to the trailing separator).
function _invalidateFileCache(norm) {
  if (!norm) return;
  const needle = '|' + norm + '|';
  for (const k of _emittedFileHashes.keys()) if (k.includes(needle)) _emittedFileHashes.delete(k);
}
function _fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// Installed team packages (sandpie/shared-installed/<id>/…) live in the app's own storage,
// fetched from the team hub on demand — never in a folder on this PC or in Dropbox, so a
// conversation working in one still reads and lists them through the workspace.
const _isSharedPkgPath = (p) => /^\/?(files\/)?sandpie\/shared-installed(\/|$)/i.test(String(p == null ? '' : p).trim());
// The same ctx without its PC / cloud folder: the tools then take their workspace branch.
const _wsCtx = (ctx) => Object.assign(Object.create(Object.getPrototypeOf(ctx || {})), ctx, { _desktop: null, _cloudFolder: null });
async function tool_read_file({ path, offset, limit, force, _conv }, ctx) {
  if (_isSharedPkgPath(path)) ctx = _wsCtx(ctx);
  if (_pcFolder(ctx)) return _pcReadFile({ path, offset, limit }, ctx);   // desktop app: the conversation's folder on this PC
  // Desktop app without a PC folder: an absolute PC path is read on this PC (_onPc).
  if (_onPc(ctx, path)) return _pcReadFile({ path, offset, limit }, ctx);
  if (_cfFolder(ctx)) return _cfReadFile({ path, offset, limit }, ctx);   // a cloud folder outside the workspace
  await _ensureCloud();   // first-login race: the config may not have reached the worker yet (hydration)
  let norm, file;
  if (file === undefined) {
    norm = norm != null ? norm : normFilesPath(path);
    if (!norm) return { result: 'Error: path is required.' };
    try { file = await _opfsGetFile(norm); }
    catch {
      let got = false;
      try { got = await hydrateAsync(norm); }
      catch (e) { return { result: `Error: ${norm} is in ${_cloudName()} but could not be fetched: ${(e && e.message) || e}` }; }
      if (!got) return { result: 'Error: file not found: ' + norm };
      try { file = await _opfsGetFile(norm); }
      catch (e) { return { result: `Error: ${norm} was fetched but could not be opened: ${(e && e.message) || e}` }; }
    }
  }
  if (file.size > FILE_TEXT_MAX) return { result: `Error: ${norm} is ${file.size} bytes — too large to read as text. Process it with python3 in run_walios instead.` };
  const text = await file.text();
  if (/\x00/.test(text.slice(0, 4096))) return { result: `Error: ${norm} looks binary. Use load_image (images) or python3 in run_walios.` };
  const lines = text.split('\n'); const total = lines.length;
  let start = Number.isInteger(offset) && offset > 0 ? offset : 1;
  if (start > total) start = total;
  const lim = Number.isInteger(limit) && limit > 0 ? limit : 2000;
  const end = Math.min(total, start - 1 + lim);
  const header = `${norm} — ${total} line${total === 1 ? '' : 's'}, ${file.size} bytes` + (start > 1 || end < total ? ` (showing ${start}-${end})` : '');
  let buf = header + '\n'; let lastShown = start - 1, truncated = false;
  for (let i = start; i <= end; i++) {
    const row = i + '\t' + lines[i - 1] + '\n';
    if (buf.length + row.length > FILE_TOOL_CAP) { truncated = true; break; }
    buf += row; lastShown = i;
  }
  if (truncated) buf += `…[truncated at line ${lastShown}; call again with offset=${lastShown + 1} for more]`;
  const payload = buf.replace(/\n$/, '');
  // Dedupe: same conversation, same slice, byte-identical payload as the last
  // time we emitted it → stub instead of re-sending content already in context.
  const dedupeKey = (_conv || '') + '|' + norm + '|' + start + '|' + lastShown;
  const h = _fnv1a(payload);
  if (!force && _emittedFileHashes.get(dedupeKey) === h) {
    return { result: header + ' — UNCHANGED since the copy already in your context from an earlier read/write this conversation; not re-emitted. Work from that copy. Pass force:true only if you genuinely need it re-sent.' };
  }
  _emittedFileHashes.set(dedupeKey, h);
  return { result: payload };
}

async function tool_list_files({ path, pattern, recursive, scope }, ctx) {
  if (_isSharedPkgPath(path)) ctx = _wsCtx(ctx);
  const cloudScope = _isCloudScope(scope);
  if (_pcFolder(ctx) && !cloudScope) return _pcListFiles({ path, pattern, recursive }, ctx);
  // Desktop app without a PC folder: an absolute PC path is listed on this PC (_onPc).
  if (_onPc(ctx, path) && !cloudScope) return _pcListFiles({ path, pattern, recursive }, ctx);
  if (_cfFolder(ctx) && !cloudScope) return _cfListFiles({ path, pattern, recursive }, ctx);
  await _ensureCloud();   // first-login race: the config may not have reached the worker yet
  const rx = pattern ? globToRegExp(pattern) : null;
  const raw = (path == null) ? '' : String(path).trim();
  const connected = !!_cloud();

  // `scope` decides workspace-vs-cloud (mirrors search):
  //  - 'cloud' (alias 'dropbox') → list the connected cloud storage; `path` is an
  //    absolute folder, default = root.
  //  - otherwise (workspace = default) → list the working root (relative `path`);
  //    a bare "/" is the workspace root. An absolute path OUTSIDE the workspace
  //    still lists from the cloud there, so /R+D+I works without scope.
  let outsideRoot = false, norm = '', cloudPath = '';
  if (cloudScope) {
    outsideRoot = true;
    cloudPath = (raw === '' || raw === '/') ? '' : (raw.startsWith('/') ? raw : '/' + raw);
  } else if (raw.startsWith('/')) {
    const rel = _relUnderRoot(raw);
    if (rel == null && raw !== '/') { outsideRoot = true; cloudPath = raw; }
    else { norm = rel || ''; }
  } else {
    norm = normFilesPath(raw);
  }

  // ---- cloud listing ----
  if (outsideRoot) {
    if (!connected) return { result: 'Error: a cloud listing needs ' + _cloudName() + ' connected (scope:"cloud").' };
    const cs = cloudPath.replace(/\/+$/, '');
    const label = cs || (_cloudName() + ' root');
    let entries;
    try { entries = await _cloudListFolder(cs, recursive); }
    catch (e) {
      // Dropbox answers a missing path with "409 path/not_found" and a file's path with
      // "path/not_folder"; passed through raw, models read both as "not a folder" and kept
      // retrying. Try the home namespace too (/<member folder>/… lives there), then say what it is.
      if (e && e.status === 409 && cs) {
        try { entries = await _cloudListFolder(cs, recursive, false); } catch (_) {}
        if (!entries) {
          const cloud = _cloud();
          let st = null;
          for (const team of [true, false]) { if (!st) { try { st = await cloud.stat(cs, { team }); } catch (_) {} } }
          if (st && st.kind === 'file') return { result: `${cs} (${_cloudName()}) is a file, not a folder:\n${cs.split('/').pop()}\t${st.size != null ? st.size + 'b' : '?'}${st.cloudMtime ? '  ' + String(st.cloudMtime).slice(0, 16).replace('T', ' ') : ''}\nOpen it with read_file.` };
          // Missing: show what IS in the parent, so a misspelled name can be fixed in one step.
          const parent = cs.slice(0, cs.lastIndexOf('/'));
          let sib = null;
          for (const team of [true, false]) { if (!sib) { try { sib = await _cloudListFolder(parent, false, team); } catch (_) {} } }
          const names = sib ? sib.map((x) => x.path.split('/').pop() + (x.kind === 'directory' ? '/' : '')).sort().slice(0, 60) : [];
          return { result: `Not found: ${cs} (no such file or folder in ${_cloudName()}).` + (sib ? `\n${parent || '/'} contains${names.length ? ':\n' + names.join('\n') + (sib.length > names.length ? `\n…(${sib.length - names.length} more)` : '') : ' nothing'}` : '') };
        }
      } else return { result: e.message };
    }
    const capped = !!entries.capped;   // the subtree was bigger than we scanned
    const rows = rx ? entries.filter(e => rx.test(e.path) || rx.test(e.path.split('/').pop())) : entries;
    if (!rows.length) return { result: `No ${pattern ? 'files matching "' + pattern + '"' : 'entries'} in ${label}.` };
    let buf = `${rows.length}${capped ? '+' : ''} entr${rows.length === 1 ? 'y' : 'ies'} in ${label}${pattern ? ' matching "' + pattern + '"' : ''}:\n`;
    let shown = 0, truncated = false;
    for (const e of rows) {
      let line;
      if (e.kind === 'directory') { line = e.path + '/\n'; }
      else {
        const size = e.size != null ? e.size + 'b' : '?';
        const mtime = e.cloudMtime ? '  ' + new Date(e.cloudMtime).toISOString().slice(0, 16).replace('T', ' ') : '';
        line = `${e.path}\t${size}${mtime}\n`;
      }
      if (buf.length + line.length > FILE_TOOL_CAP) { truncated = true; break; }
      buf += line; shown++;
    }
    if (truncated) buf += `…[${rows.length - shown} more not shown; narrow with path/pattern]`;
    if (capped) buf += `\n⚠ "${label}" is very large — stopped after ${entries.length} entries; the full subtree was NOT scanned. Don't list a big cloud tree recursively: list a specific subfolder with recursive:false and drill down, or use search to find files by content.`;
    return { result: buf.replace(/\n$/, '') };
  }

  // ---- INSIDE working root (or relative) → OPFS + cloud index merge ----
  // Folders are listed in recursive mode too (as PC folders and the cloud index already do):
  // a tree of empty folders used to come back as "No entries", and the model believed it.
  let entries = await opfsCollect(norm, { recursive: !!recursive, includeDirs: true, max: 4000 });
  const idxEntries = await _cloudEntriesUnder(norm, !!recursive);   // live listing (step 2)
  if (entries === null && !idxEntries.length) {
    // A file's path: say what it is instead of failing (models list a file to check it exists).
    if (norm) {
      try { const f = await _opfsGetFile(norm); return { result: `/${norm} is a file, not a folder:\n${norm}\t${f.size}b  ${new Date(f.lastModified).toISOString().slice(0, 16).replace('T', ' ')}` }; } catch (_) {}
      const parent = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
      let sib = []; try { sib = await _cloudEntriesUnder(parent, false); } catch (_) {}
      const hit = sib.find((e) => e.path === norm && e.kind === 'file');
      if (hit) return { result: `/${norm} is a file, not a folder:\n${norm}\t${hit.size != null ? hit.size + 'b' : '?'}` };
      return { result: 'Error: not found: /' + norm + ' (no such file or folder in the workspace)' + (connected ? `. For a ${_cloudName()} folder outside the workspace, pass scope:"${_cloudName().toLowerCase()}".` : '') };
    }
    return { result: 'Error: not a directory: ' + (norm || '/files/') };
  }
  entries = entries || [];
  if (idxEntries.length) {
    const seen = new Set(entries.map(e => e.path));   // local (OPFS) entries win — they reflect hydration
    for (const ie of idxEntries) if (!seen.has(ie.path)) entries.push(ie);
    entries.sort((a, b) => a.path.localeCompare(b.path));
  }
  const rows = rx ? entries.filter(e => rx.test(e.path) || rx.test(e.path.split('/').pop())) : entries;
  if (!rows.length) return { result: `No ${pattern ? 'files matching "' + pattern + '"' : 'entries'} under /${norm || ''}.` };
  let buf = `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} under /${norm || ''}${pattern ? ' matching "' + pattern + '"' : ''}:\n`;
  let shown = 0, truncated = false;
  for (const e of rows) {
    let line;
    if (e.kind === 'directory') { line = e.path + '/\n'; }
    else {
      let size = '?', mtime = '';
      if (e.handle) {
        try { const f = await e.handle.getFile(); size = f.size + 'b'; mtime = '  ' + new Date(f.lastModified).toISOString().slice(0, 16).replace('T', ' '); } catch {}
      } else if (e.size != null) {            // index-only (not yet hydrated) — size/mtime from the cloud metadata
        size = e.size + 'b';
        if (e.cloudMtime) { try { mtime = '  ' + new Date(e.cloudMtime).toISOString().slice(0, 16).replace('T', ' '); } catch {} }
      }
      line = `${e.path}\t${size}${mtime}\n`;
    }
    if (buf.length + line.length > FILE_TOOL_CAP) { truncated = true; break; }
    buf += line; shown++;
  }
  if (truncated) buf += `…[${rows.length - shown} more not shown; narrow with path/pattern]`;
  return { result: buf.replace(/\n$/, '') };
}

// ---- search (unified: local grep + cloud content search, path-aware) -------
// scope:"cloud" is canonical; "dropbox" stays accepted as an alias (older prompts
// and saved conversations).
function _isCloudScope(scope) { return scope === 'cloud' || scope === 'dropbox'; }
// Literal words (>=3 chars) lifted from the regex, used to narrow the cloud leg
// (cloud search is keyword-based, not regex).
function _searchLiterals(pattern) {
  const terms = String(pattern).match(/[A-Za-z0-9_]{3,}/g) || [];
  return [...new Set(terms)].sort((a, b) => b.length - a.length).slice(0, 4);
}
// Bare file extensions from an `include` glob ("*.jpg", "**/*.md", "*.{jpg,png}",
// "*.jpg *.png") → for the cloud search's extension filter. null if none.
function _globExtensions(glob) {
  if (!glob) return null;
  // Expand "PFX{a,b}" → "PFXa PFXb" first, so a comma INSIDE braces isn't treated
  // as a separator ("*.{pdf,docx}" → "*.pdf *.docx").
  const expanded = String(glob).replace(/([^\s,]*)\{([^}]*)\}/g, (_, pfx, inner) => inner.split(',').map(s => pfx + s.trim()).join(' '));
  const out = new Set();
  for (const g of expanded.split(/[\s,]+/).filter(Boolean)) {
    const m = /\.([A-Za-z0-9]+)$/.exec(g);   // require a dot so a name glob ("report_*") isn't read as an extension
    if (m) out.add(m[1].toLowerCase());
  }
  return out.size ? [...out] : null;
}
async function _opfsExists(rel) { try { await _opfsGetFile(rel); return true; } catch { return false; } }
// Working-root-relative form of a cloud absolute path, or null if outside it.
function _relUnderRoot(absPath) {
  const wr = _cloudRoot().toLowerCase();
  const p = String(absPath).replace(/\/+$/, '');
  if (!wr) return null;
  if (p.toLowerCase() === wr) return '';
  if (p.toLowerCase().startsWith(wr + '/')) return p.slice(wr.length + 1);
  return null;
}
// Cloud keyword search → sorted path list {paths, hasMore}. Throws on API error.
// `team` picks the area: true = the TEAM space (so /R+D+I and friends are
// reachable from a scope:"cloud" search), false = the user's own space, which is
// where the workspace itself lives (the dehydrated in-workspace merge). Up to 1000
// paths so we can report a count AND paginate the display; hasMore ⇒ more beyond.
async function _cloudSearchPaths(query, searchPath, filenameOnly, fileExtensions, team = true) {
  const cloud = _cloud(); if (!cloud) throw new Error(_cloudName() + ' is not connected');
  return cloud.search(query, { path: searchPath || '', filenameOnly: !!filenameOnly, extensions: fileExtensions, team, maxResults: 1000 });
}
// Format a cloud-search result as ONE page (100 paths) + the total count + paging
// hints, so the model can page (offset) or narrow — instead of hitting a wall.
function _formatCloudPage(r, query, scope, offset) {
  const PAGE = 100;
  const total = r.paths.length;                          // capped at the 1000 fetch
  const totalStr = r.hasMore ? `${total}+` : String(total);
  const off = Math.max(0, parseInt(offset, 10) || 0);
  const page = r.paths.slice(off, off + PAGE);
  const note = ' (outside your workspace — copy one in with copy_to_workspace("<path>") or, in the shell, dbx get <path>; then read it)';
  if (!page.length) return `No more cloud matches for "${query}" in ${scope} — ${totalStr} total; offset ${off} is past the end.`;
  if (total <= PAGE && off === 0) return `${total} file(s) matching "${query}" in ${scope}${note}:\n` + page.join('\n');
  const end = off + page.length;
  const hints = [];
  if (end < total) hints.push(`call search again with offset:${end} for the next ${Math.min(PAGE, total - end)}`);
  if (r.hasMore && end >= total) hints.push(`>${total} matches total — narrow the path/term to reach the rest`);
  hints.push('or narrow the path/term for fewer, more relevant matches');
  return `${totalStr} files match "${query}" in ${scope} — showing ${off + 1}-${end}${note}:\n` + page.join('\n') + `\n(${hints.join('; ')}.)`;
}
// rows [{path, kind:'file'|'directory', size, cloudMtime}] + rows.capped.
// team defaults TRUE for the cloud-browse callers; the workspace listing passes
// false (the user's own space). Pagination is capped: a recursive list over a
// large subtree can be MILLIONS of entries and would never return (the tool call
// hangs). ~2-3 API calls, flagged `capped` so the caller steers the model to narrow.
async function _cloudListFolder(folderPath, recursive, team) {
  const cloud = _cloud(); if (!cloud) throw new Error(_cloudName() + ' is not connected');
  return cloud.list(folderPath || '', { recursive: !!recursive, team: team === undefined ? true : !!team, cap: recursive ? 1500 : 6000 });
}
async function _localGrep(rx, norm, include, files_only) {
  const inc = include ? globToRegExp(include) : null;
  // a search pointed inside one of the two folders searches it; any other search skips both
  const skipTop = (norm.startsWith(SEARCH_SKIP_TOP) || norm.startsWith(SEARCH_SKIP_ALSO)) ? null : [SEARCH_SKIP_TOP, SEARCH_SKIP_ALSO];
  const files = await opfsCollect(norm, { recursive: true, includeDirs: false, max: 6000, skipTop });
  if (files === null) return null;
  let buf = '', matches = 0, scanned = 0, truncated = false;
  const hitFiles = new Set();
  for (const f of files) {
    if (inc && !(inc.test(f.path) || inc.test(f.path.split('/').pop()))) continue;
    let text;
    try { const file = await f.handle.getFile(); if (file.size > FILE_TEXT_MAX) continue; text = await file.text(); } catch { continue; }
    if (/\x00/.test(text.slice(0, 4096))) continue;
    scanned++;
    const fl = text.split('\n');
    for (let i = 0; i < fl.length; i++) {
      if (!rx.test(fl[i])) continue;
      matches++; hitFiles.add(f.path);
      if (files_only) break;
      const row = `${f.path}:${i + 1}: ${fl[i].trim().slice(0, 300)}\n`;
      if (buf.length + row.length > FILE_TOOL_CAP) { truncated = true; break; }
      buf += row;
    }
    if (truncated) break;
  }
  return { buf, matches, scanned, truncated, hitFiles };
}

// Lazily obtain the cloud config from the page. The page pushes it once at load,
// but on FIRST login the OAuth code exchange completes AFTER that one-shot push
// already dead-ended on no connection — so without this, every cloud-needing tool
// reports 'not connected' until a page reload. When the worker lacks a config it
// asks the page (cloud-config-request -> cloud-config-ack) and waits for the push;
// ok:false (or timeout) means truly unconnected → error out instead of stalling.
async function _ensureCloud(timeoutMs = 4000) {
  if (_cloud()) return true;
  // A request already in flight answers this caller too. Each call used to REPLACE the pending
  // one, so the page's answer reached only the last caller and every earlier one waited out its
  // whole timeout: two walios runs started together without a cloud cost the first 1.5 s
  // (tests/walios/bench-concurrency.mjs, 2026-11-23). Each caller still keeps its own limit.
  await new Promise((resolve) => {
    const prev = _cloudCfgReq;
    if (prev) {
      const before = prev.resolve;
      prev.resolve = (ok) => { before(ok); resolve(ok); };
      setTimeout(() => resolve(false), timeoutMs);
      return;
    }
    const req = { id: ++_cloudReqSeq, resolve, timer: null };
    // The slot is freed when it times out, so a page that never answered is asked again next time.
    req.timer = setTimeout(() => { if (_cloudCfgReq === req) _cloudCfgReq = null; req.resolve(false); }, timeoutMs);
    _cloudCfgReq = req;
    try { self.postMessage({ type: 'cloud-config-request', id: req.id }); } catch (_) {}
  });
  return !!_cloud();
}

// Unified search. Path-aware: inside the working root it greps local files and
// (when dehydrated) merges cloud content-search hits for un-downloaded files;
// an absolute cloud path OUTSIDE the working root does a pure cloud search.
async function tool_search({ pattern, path, include, files_only, ignore_case, offset, scope }, ctx) {
  if (!pattern) return { result: 'Error: pattern (a regular expression) is required.' };
  if (_pcFolder(ctx) && !_isCloudScope(scope)) return _pcSearch({ pattern, path, include, files_only, ignore_case, offset }, ctx);
  // Desktop app with a non-PC folder selected: plain searches still target this PC
  // (default root C:\); scope:"cloud" keeps searching the connected cloud.
  if (_onPc(ctx, path) && !_isCloudScope(scope)) return _pcSearch({ pattern, path, include, files_only, ignore_case, offset }, ctx);
  if (_cfFolder(ctx) && !_isCloudScope(scope)) return _cfSearch({ pattern, path, include, files_only, ignore_case, offset }, ctx);
  let rx; try { rx = new RegExp(pattern, ignore_case === false ? '' : 'i'); }
  catch (e) { return { result: 'Error: invalid regex: ' + (e && e.message || e) }; }

  await _ensureCloud();   // first-login race: the config may not have reached the worker yet
  const connected = !!_cloud();

  const wr = _cloudRoot();
  const raw = (path == null) ? '' : String(path).trim();
  const relIfAbs = raw.startsWith('/') ? _relUnderRoot(raw) : undefined;

  // `scope` decides local-vs-cloud — don't infer it from the path.
  //  - 'cloud' (alias 'dropbox') → search the connected cloud; `path` (absolute)
  //    narrows it, default = all of it. A bare "/" means the WORKSPACE root,
  //    not the cloud (consistent with read_file / list_files).
  //  - otherwise (workspace = default) → grep the working root; but an absolute
  //    path that falls OUTSIDE the workspace still cloud-searches there, so passing
  //    e.g. /R+D+I directly works without scope.
  const wantCloud = _isCloudScope(scope)
    || (raw.startsWith('/') && raw !== '/' && relIfAbs == null);

  if (wantCloud) {
    if (!connected) return { result: 'Error: a cloud search needs ' + _cloudName() + ' connected.' };
    let cs;
    if (_isCloudScope(scope)) cs = (raw === '' || raw === '/') ? '' : (raw.startsWith('/') ? raw : '/' + raw);
    else cs = raw;                                   // implicit: an absolute path outside the workspace
    const cloudScope = cs.replace(/\/+$/, '');
    const label = cloudScope || ('all of ' + _cloudName());
    const lits = _searchLiterals(pattern);
    if (!lits.length) return { result: 'To search ' + _cloudName() + ', give a keyword (≥3 chars). Cloud search matches file NAMES + text contents by keyword (regex is reduced to its literal words).' };
    const exts = _globExtensions(include);            // `include` → server-side file-type filter
    let r; try { r = await _cloudSearchPaths(lits.join(' '), cloudScope, false, exts); }
    catch (e) { return { result: e.message }; }
    let paths = r.paths;
    if (include) { const ig = globToRegExp(include); paths = paths.filter(p => ig.test(p) || ig.test(p.split('/').pop())); }
    let clabel = label; if (include) clabel += ' [' + include + ']';
    if (!paths.length) return { result: `No cloud files found for "${lits.join(' ')}" in ${clabel}.` };
    return { result: _formatCloudPage({ paths, hasMore: r.hasMore }, lits.join(' '), clabel, offset) };
  }

  // WORKSPACE scope → local grep (+ dehydrated cloud merge within the workspace).
  const norm = raw.startsWith('/') ? (relIfAbs || '') : normFilesPath(raw);
  const cloudScope = wr + (norm ? '/' + norm : '');
  let local = await _localGrep(rx, norm, include, files_only);
  if (local === null) {
    // No local folder. Say which of the three it is: a folder only in the cloud (dehydrated →
    // the cloud leg below still searches it), a file, or nothing at all. "not a directory" for
    // a missing path read as "exists but is something else" and models chased it.
    let idx = []; try { idx = norm ? await _cloudEntriesUnder(norm, false) : []; } catch (_) {}
    if (idx.length) local = { buf: '', matches: 0, scanned: 0, truncated: false, hitFiles: new Set() };
    else {
      let isFile = false;
      if (norm) { try { await _opfsGetFile(norm); isFile = true; } catch (_) {} }
      if (isFile) return { result: `Error: /${norm} is a file — search takes a folder as path. Pass its folder, or read_file it.` };
      return { result: 'Error: not found: /' + (norm || 'files/') + ' (no such folder)' };
    }
  }
  const where = norm ? '/' + norm : '/files/';

  // Dehydrated → also surface matching cloud files not downloaded locally.
  let cloudExtra = '';
  if (_dehydrated && connected) {
    const lits = _searchLiterals(pattern);
    if (lits.length) {
      try {
        // team:false — cloudScope is under the workspace root, i.e. the user's own space.
        const r = await _cloudSearchPaths(lits.join(' '), cloudScope, false, _globExtensions(include), false);
        const CAP = 100;
        const cloudOnly = [];
        let scanned = 0;
        for (const p of r.paths) {
          if (cloudOnly.length >= CAP || scanned >= 500) break;   // bound the per-path OPFS checks
          scanned++;
          const rel = _relUnderRoot(p);
          if (rel == null || _relExempt(rel)) continue;
          if (local.hitFiles.has(rel)) continue;        // already shown with line matches
          if (await _opfsExists(rel)) continue;          // hydrated locally → already grepped
          cloudOnly.push(rel);
        }
        if (cloudOnly.length) {
          cloudExtra = `\n\nCloud files also matching "${lits.join(' ')}" (not downloaded — open with read_file):\n` + cloudOnly.sort().join('\n');
          if (cloudOnly.length >= CAP || r.hasMore) cloudExtra += `\n(More cloud files match — narrow the path/pattern to list them all.)`;
        }
      } catch (_) { /* cloud leg is best-effort */ }
    }
  }

  if (files_only) {
    const head = local.hitFiles.size
      ? `${local.hitFiles.size} local file(s) match (scanned ${local.scanned}):\n` + [...local.hitFiles].sort().join('\n')
      : `No local files contain /${pattern}/ in ${where}. Scanned ${local.scanned}.`;
    return { result: head + cloudExtra };
  }
  if (!local.matches) return { result: `No local matches for /${pattern}/ in ${where}. Scanned ${local.scanned} files.` + cloudExtra };
  const head = `${local.matches} match${local.matches === 1 ? '' : 'es'} in ${local.hitFiles.size} file${local.hitFiles.size === 1 ? '' : 's'} (scanned ${local.scanned})${local.truncated ? ' — truncated; narrow the pattern or path' : ''}:\n`;
  return { result: head + local.buf.replace(/\n$/, '') + cloudExtra };
}

// Installed shared packages live under this root. Edits there are allowed and
// write back to the hub via sharing.js (editor write-back, rev-gated); the
// constant is still used by the fork helper to lift copies out of this area.
const SHARED_ROOT = 'sandpie/shared-installed/';

// If a destination already exists in OPFS, append _2/_3/… before the extension.
async function _opfsAutorename(rel) {
  const exists = async (r) => { try { await opfsReadBytes(r); return true; } catch (_) { return false; } };
  if (!(await exists(rel))) return rel;
  const slash = rel.lastIndexOf('/'), dir = slash >= 0 ? rel.slice(0, slash + 1) : '';
  const base = slash >= 0 ? rel.slice(slash + 1) : rel;
  const dot = base.lastIndexOf('.'), stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : '';
  for (let i = 2; i < 1000; i++) { const cand = dir + stem + '_' + i + ext; if (!(await exists(cand))) return cand; }
  return dir + stem + '_' + base.length + ext;
}

// Fork a LOCAL workspace file (e.g. a read-only shared package) into an editable
// location. No cloud needed. Files only for now — folder forking arrives with
// the package registry.
async function _forkLocal(src, dest, ctx) {
  const srcRel = normFilesPath(src);
  let destRel;
  if (dest != null && String(dest).trim()) {
    destRel = normFilesPath(String(dest).trim());
  } else {
    const base = srcRel.split('/').pop();
    destRel = base;   // lift out of the managed area to the workspace root (visible — the sandbox is system-only)
  }
  if (!destRel || destRel.split('/').some(s => s === '..')) return { result: 'Error: invalid "dest".' };
  if (destRel.startsWith(SHARED_ROOT)) return { result: 'Error: "dest" cannot be inside sandpie/shared-installed/ — that area is managed by the hub sync. Pick an editable location outside it.' };
  let bytes;
  try { bytes = await _readOrHydrate(srcRel); }   // packages/skills are on demand
  catch (_) { return { result: `Error: "${srcRel}" not found in your workspace. (If it's a folder, fork individual files — folder forking isn't supported yet.)` }; }
  destRel = await _opfsAutorename(destRel);
  try {
    await opfsWriteBytes(destRel, bytes);
    self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [destRel], owner: ctx && ctx.agentId } });
    return { result: `Forked ${srcRel} → ${destRel} — your editable copy. Edit "${destRel}"; the shared original stays managed and keeps auto-updating.` };
  } catch (e) { return { result: `Fork failed: ${(e && e.message) || e}` }; }
}

// ---- copy_to_workspace with a folder on this PC: copy INTO that folder. The source
// is a workspace path (file or folder, fetched on demand) or an absolute cloud path
// (file or folder). Files elsewhere on the PC are copied with shell (it can read
// anywhere and write only in the folder).
const PC_COPY_MAX_FILES = 500, PC_COPY_MAX_BYTES = 512 * 1024 * 1024;
async function _pcCopyIn({ src, dest }, ctx) {
  const folder = _pcFolder(ctx);
  const from = String(src == null ? '' : src).trim();
  if (!from) return { result: 'Error: "src" is required (a workspace path, or an absolute cloud path from search).' };
  if (/^[A-Za-z]:[\\/]/.test(from) || from.startsWith('\\\\')) return { result: 'To copy a file from elsewhere on this PC into the folder, use shell (e.g. Copy-Item -LiteralPath "<source>" -Destination .).' };
  const baseName = from.replace(/\/+$/, '').split('/').pop();
  let target = (dest != null && String(dest).trim()) ? _pcPath(String(dest), folder) : baseName;
  if (!target || target === '.') return { result: 'Error: invalid "dest".' };
  // Collect [relative path under the copy, () => bytes]
  const items = [];
  let total = 0;
  if (from.startsWith('/')) {   // cloud
    await _ensureCloud();
    const cloud = _cloud();
    if (!cloud) return { result: 'Error: ' + _cloudName() + ' is not connected.' };
    const meta = await cloud.stat(from, { team: true }).catch(() => null);
    if (!meta) return { result: 'Copy failed — cannot read "' + from + '" in ' + _cloudName() + '.' };
    const dl = (p) => cloud.download(p, { team: true });
    if (meta.kind === 'directory') {
      const ents = await cloud.list(from, { recursive: true, team: true });
      const lead = (meta.pathLower || from.toLowerCase()).replace(/\/+$/, '') + '/';
      for (const e of ents) {
        if (e.kind !== 'file') continue;
        const relp = String(e.path).slice(lead.length);
        items.push([relp, () => dl(e.pathLower || e.path)]); total += e.size || 0;
      }
    } else { items.push(['', () => dl(from)]); total = meta.size || 0; }
  } else {                      // workspace
    const srcRel = normFilesPath(from);
    let bytes = null; try { bytes = await _readOrHydrate(srcRel); } catch (_) {}
    if (bytes) { items.push(['', async () => bytes]); total = bytes.length; }
    else {
      const seen = new Set();
      try { for (const it of await opfsCollect(srcRel, { recursive: true, includeDirs: false, max: PC_COPY_MAX_FILES + 1 })) seen.add(it.path); } catch (_) {}
      try { for (const row of await _cloudEntriesUnder(srcRel, true)) if (row.kind === 'file') seen.add(row.path); } catch (_) {}
      if (!seen.size) return { result: `Error: "${srcRel}" not found in your workspace.` };
      for (const p of seen) items.push([p.slice(srcRel.length + 1), () => _readOrHydrate(p)]);
    }
  }
  if (items.length > PC_COPY_MAX_FILES) return { result: `Error: that folder has more than ${PC_COPY_MAX_FILES} files — copy a subfolder instead.` };
  if (total > PC_COPY_MAX_BYTES) return { result: 'Error: that is more than 512 MB — copy less at a time.' };
  // Don't overwrite: a copy gets " (2)", " (3)" … like the workspace copy does.
  const opts = { root: folder, encoding: 'base64', turn: _turnOf(ctx) };
  for (let n = 2; ; n++) {
    const st = await _desktopCall('fs.stat', { path: target, opts: { root: folder } }, ctx);
    if (!st.ok) break;
    target = target.replace(/( \(\d+\))?(\.[^./\\]*)?$/, (m, _n, ext) => ` (${n})${ext || ''}`);
    if (n > 50) return { result: 'Error: could not find a free name for the copy.' };
  }
  let written = 0, bytesOut = 0;
  for (const [relp, get] of items) {
    let b; try { b = await get(); } catch (e) { return { result: `Copy stopped after ${written} file(s): ${(e && e.message) || e}` }; }
    const p = relp ? target.replace(/[\\/]+$/, '') + '/' + relp : target;
    const w = await _desktopCall('fs.write', { path: p, data: _b64bytes(b), opts }, ctx);
    if (!w.ok) return { result: `Copy stopped after ${written} file(s): ` + _desktopErr(w).replace(/^Error: /, '') };
    if (w.value && w.value.path) _ftLoc(ctx, _pcLoc(w.value.path));
    written++; bytesOut += b.length;
  }
  return { result: items.length === 1 && !items[0][0] ? `Copied ${from} into this conversation's folder as ${target} (${bytesOut} bytes).` : `Copied ${written} file(s) from ${from} into this conversation's folder under ${target}.` };
}

// ---- copy_to_workspace — fork a local workspace file (e.g. a read-only shared
// package) into an editable copy, OR import a file from elsewhere in the cloud INTO
// the working root. READ-ONLY on the source either way.
//
// A file: pull the bytes down into OPFS as a NEW local file; it has no sync-state
// entry, so the next sync pushes it up to the workspace. A folder: the provider's
// server-side copyIntoWorkspace (a team folder and the workspace may sit in different
// namespaces; the provider module knows how to spell that).
// Only offered when the cloud is connected (gated in tools.js toolDefs).
async function tool_copy_to_workspace({ src, dest }, ctx) {
  await _ensureCloud();   // first-login race: the config may not have reached the worker yet (cloud import)
  const from = (src == null ? '' : String(src)).trim();
  if (!from) return { result: 'Error: "src" is required (a source path — anywhere in ' + _cloudName() + ' — to copy into your workspace).' };
  // Non-absolute path → a LOCAL workspace file (e.g. sandpie/shared-installed/…): fork in OPFS, no cloud needed.
  if (!from.startsWith('/')) return _forkLocal(from, dest, ctx);
  // Absolute path → import from elsewhere in the user's cloud (needs it connected).
  const cloud = _cloud();
  if (!cloud) return { result: 'Error: ' + _cloudName() + ' is not connected.' };
  const wr = cloud.workingRoot();
  if (!wr) return { result: 'Error: your workspace folder is not resolved yet — try again in a moment.' };
  let rel = (dest != null && String(dest).trim())
    ? normFilesPath(String(dest).trim())
    : from.split('/').filter(Boolean).pop();
  if (!rel || rel.split('/').some(s => s === '..')) return { result: 'Error: invalid "dest".' };
  // What is the source? Determines file (pull bytes) vs folder (server-side copy).
  // team:true — the source is browsed/searched in the team area.
  let meta = null;
  try { meta = await cloud.stat(from, { team: true }); }
  catch (e) { return { result: 'Copy failed — cannot read "' + from + '": ' + ((e && e.message) || e) }; }
  if (!meta) return { result: 'Copy failed — "' + from + '" was not found in ' + _cloudName() + '.' };

  if (meta.kind === 'directory') {
    let fm;
    try { fm = await cloud.copyIntoWorkspace(from, rel); }
    catch (e) { return { result: 'Folder copy failed: ' + ((e && e.message) || e) + '\nYour workspace is in your own ' + _cloudName() + ', so copying a whole team folder across is not always possible — copy the individual files you need instead.' }; }
    const finalRel = rel.replace(/[^/]+$/, (fm && fm.name) || rel.split('/').pop());

    return { result: `Copied folder into your workspace as ${finalRel}/. Its files appear after the next sync; then use list_files / read_file on them.` };
  }

  // File: pull the bytes straight into OPFS.
  const finalRel = rel;
  try { await opfsWriteBytes(finalRel, await cloud.download(from, { team: true })); }
  catch (e) { return { result: 'Copy failed — cannot download "' + from + '": ' + ((e && e.message) || e) }; }

  // Deliberately NOT _reportHydrated(): that would record the file as an already-
  // synced cloud copy. It must be marked DIRTY (sw-opfs-changed → syncedMtime:0),
  // like every other file writer: that is what makes the next sync UPLOAD it into
  // the workspace. Without the post the page had no sync-state entry at all, and
  // the sync's orphan cleanup (a local file absent from the cloud, no state, not
  // pending) DELETED the copy within a minute of the tool reporting success.
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [finalRel], owner: ctx && ctx.agentId } }); } catch (_) {}
  return { result: `Copied into your workspace as ${finalRel}${meta.size != null ? ' (' + meta.size + ' bytes)' : ''} — ready to use now, and uploaded to your ${_cloudName()} on the next sync. Use read_file or python3 in run_walios on "${finalRel}".` };
}

const KNOWN_TOOLS = ['run_python','pyodide','shell','bash','screen','run_walios','walios','run_vm','write_file','edit_file','read_file','list_files','search','web_search','read_url','copy_to_workspace','show_artifact','load_skill','write_skill','write_routine','load_image','share','html_console','screenshot','page','ocr','diagram','ask'];

// ============================================================
// Desktop app (desktop/ in the repo): a conversation can work in ONE folder on
// this PC (ctx._desktop.folder, from run config `desktop`). Then `shell` and the
// workspace file tools (read/write/edit/delete/list_files) act in that folder —
// through window.sandpieDesktop, which exists only on the page, so each call is a
// forward-to-page 'desktop-request' that modules/desktop.js answers. Every call
// carries the folder as its root; the bridge refuses any path outside it.
// ------------------------------------------------------------
const _desktopReqs = new Map();
// The desktop bridge answers every call within its own bounds (desktop/bridge.js
// withShadow: up to 90s to prepare a folder + 30s of sync-back on top of the work), so
// these deadlines only catch a desktop app that is gone. Too tight, they turned a slow
// first preparation into "did not answer" and a retry storm (mfeijen, 2026-10-26).
const DESKTOP_TIMEOUT = 150000;
const DESKTOP_SLACK = 150;   // seconds on top of a command's own timeout
// The turn a bridge write belongs to (`turn`): the desktop bridge tells its calls apart by chat
// and turn with it. It lives on the turn's own ctx (runAgent sets ctx._turnId), never in a
// module global: two chats run side by side in this worker, and a shared id mixed one chat's
// changes up with the other's. Walios kernels carry the running call's turn as k.turn, next
// to k.owner.
const _turnOf = (c) => (c && c._turnId) || null;
const DESKTOP_OUT_CAP = 40000;   // chars of shell output handed to the model (head + tail)
// → { ok:true, value } | { ok:false, code, error }. Bridge errors arrive as "CODE: message".
function _desktopCall(method, params, ctx, opts) {
  opts = opts || {};
  // a read of a folder THIS chat's walios run holds a session on goes through that session
  // (_pcLive, keyed by folder + the run's agent id); never through another chat's
  if (/^fs.(read|stat|list)$/.test(method) && params && params.opts && !params.opts.session && _pcLive.size && ctx && ctx.agentId != null) {
    const r = _pcRootKey(params.opts.root), id = r && _pcLive.get(r + '|' + ctx.agentId);
    if (id) params = Object.assign({}, params, { opts: Object.assign({}, params.opts, { session: id }) });
  }
  const id = 'dsk_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (d) => {
      if (settled) return; settled = true;
      clearTimeout(timer); _desktopReqs.delete(id);
      if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      if (!d || !d.ok) {
        const m = /^([A-Z]+): ([\s\S]*)$/.exec(String((d && d.error) || 'unknown error'));
        d = m ? { ok: false, code: m[1], error: m[2] } : { ok: false, code: 'EBRIDGE', error: String((d && d.error) || 'unknown error') };
      }
      resolve(d);
    };
    const onAbort = () => { if (opts.onAbort) opts.onAbort(); finish({ ok: false, error: 'ABORTED: aborted (turn stopped).' }); };
    const timer = setTimeout(() => finish({ ok: false, error: 'ETIMEOUT: the desktop app did not answer in time (it may be closed, asleep or stuck).' }), opts.timeoutMs || DESKTOP_TIMEOUT);
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) { finish({ ok: false, error: 'ABORTED: aborted (turn stopped).' }); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    _desktopReqs.set(id, { resolve: finish });
    try { self.postMessage({ type: 'forward-to-page', payload: { type: 'desktop-request', replyType: 'desktop-result', id, args: { method, params } } }); }
    catch (e) { finish({ ok: false, error: 'EBRIDGE: could not reach the page (' + ((e && e.message) || e) + ')' }); }
  });
}
function _desktopErr(d) {
  if (d.code === 'ENOROOT') return 'Error: this conversation has no folder on this PC (or it is no longer approved). Ask the user to choose one with the folder chip under the message box (the folder name next to the timer).';
  if (d.code === 'ENOENT') return 'Error: not found: ' + d.error.replace(/^ENOENT: /, '');
  return 'Error: ' + d.error;
}
// The conversation's folder, or null (then the workspace tools act on /files as usual).
const _pcFolder = (ctx) => (ctx && ctx._desktop && ctx._desktop.folder) || null;
// Why a desktop conversation has no folder on this PC (folders.js: its workspace folder has no
// local Dropbox copy here), as " (reason)" for the tools' errors; '' when unknown.
const _noFolderWhy = (ctx) => (ctx && ctx._desktop && ctx._desktop.noFolder) ? ' (' + ctx._desktop.noFolder + ')' : '';

// ============================================================
// Workspace folder (browser + desktop): a conversation can instead work in ONE
// folder of the sandpie workspace (ctx._wsFolder, run config `folder`, e.g.
// "projects/acme"). Then every workspace path a tool takes is resolved inside it
// (runTool → _wsContain): the model's paths are relative to the folder, and
// nothing outside it can be read or written — except copying IN (copy_to_workspace
// src), loading skills (load_skill) and writing skills (write_skill), which have
// their own fixed homes. walios and run_python see only the folder as /root (the
// OPFS bridge's scope). A PC folder (desktop) wins when both are somehow set.
// ------------------------------------------------------------
const _wsFolder = (ctx) => (ctx && !_pcFolder(ctx) && !_cfFolder(ctx) && ctx._wsFolder) || null;
// Auto v2: the chat works in its Auto folder — auto/<YYYY-MM>/<name> in the workspace, or the
// local Dropbox copy of it on the desktop (…uto\<YYYY-MM>\<name>).
const _inAutoFolder = (ctx) => /^auto(\/|$)/i.test(String(_wsFolder(ctx) || '')) || /[\\/]auto[\\/]\d{4}-\d{2}[\\/][^\\/]+[\\/]?$/i.test(String(_pcFolder(ctx) || ''));
// → { path } (full workspace path, inside the folder) | { error }
// A relative path is in the folder; one starting with "/" (or "/files/") is from the
// workspace root. read: true (read_file / list_files / search) may resolve anywhere
// in the workspace — reading is allowed everywhere; otherwise the result must be
// inside the folder, or the call is refused (never silently redirected).
function _wsPath(p, folder, read) {
  const raw = String(p == null ? '' : p).trim();
  let s = normFilesPath(raw);
  const abs = raw.startsWith('/') || /^files(\/|$)/.test(raw);
  // sandpie's own data (installed packages, skills, memory) is read where it is: a relative
  // "sandpie/…" path is never inside the conversation's folder.
  const sys = !!read && /^sandpie\//i.test(s);
  // A relative path that already spells the folder ("projects/acme/x") is the same file.
  const base = abs || sys || s === folder || s.startsWith(folder + '/') ? [] : folder.split('/');
  const segs = base.slice();
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!segs.length) return { error: `Refused: ${p} is outside the workspace.` }; segs.pop(); continue; }
    segs.push(seg);
  }
  const out = segs.join('/');
  if (!read && !(out === folder || out.startsWith(folder + '/'))) return { error: `Refused: ${p} is outside this conversation's folder "${folder}" — files can only be created or changed inside it (reading elsewhere is fine). Use a path relative to the folder.` };
  return { path: out };
}
// Read-only tools: their paths may point anywhere in the workspace.
// (load_image / screenshot / html_console only read the file: they were refused outside
// the folder "files can only be created or changed inside it".)
const _WS_READ_TOOLS = new Set(['read_file', 'list_files', 'search', 'ocr', 'diagram', 'load_image', 'screenshot', 'html_console']);
// Tool → which args are workspace paths. list_files/search keep a scope:"cloud"
// call as it is (the connected cloud, read-only, same as with a PC folder).
const _WS_PATH_ARGS = {
  read_file: ['path'], write_file: ['path'], edit_file: ['path'], delete_file: ['path'],
  show_artifact: ['path'], load_image: ['path'], html_console: ['path'], screenshot: ['path'],
  share: ['path'], run_python: ['path'], pyodide: ['path'], list_files: ['path'], search: ['path'],
  ocr: ['path'], diagram: ['path'],
  // registered in libreoffice.js; "files" is a list (inputs are reads, outdir a write)
  edit_document: ['file'], libreoffice: ['files', 'outdir'],
};
// Located keys as path arguments: kept where they belong (a PC key in the desktop app, a
// cloud key in a Dropbox-folder chat; _pcPath / _cfAbs read them), a key naming a workspace
// file becomes its workspace path, anything else is refused with what to do.
// → { args } | { error }
function _locArgs(name, args, ctx) {
  const keys = _WS_PATH_ARGS[name];
  if (!keys || !args) return { args };
  const one = (v) => {
    const u = _unlocate(v);
    if (!u) return { v };
    if (u.kind === 'pc') return (ctx && ctx._desktop) ? { v } : { error: `Error: ${v} is a file on a PC; only the sandpie desktop app can read it.` };
    if (_cfFolder(ctx)) return { v };
    const rel = u.team ? null : _relUnderRoot(u.abs);   // the workspace is in the home namespace
    if (rel != null) return { v: '/' + rel };
    return { error: `Error: ${v} is in ${_cloudName()}, outside this conversation's folder. Copy it in first: copy_to_workspace("${u.abs}"), or in the shell dbx get "${u.abs}".` };
  };
  const a = Object.assign({}, args);
  for (const k of keys) {
    if (a[k] == null) continue;
    if (Array.isArray(a[k])) {
      const out = [];
      for (const x of a[k]) { const r = one(x); if (r.error) return r; out.push(r.v); }
      a[k] = out;
    } else { const r = one(a[k]); if (r.error) return r; a[k] = r.v; }
  }
  return { args: a };
}
// → { args } | { error }
function _wsContain(name, args, ctx) {
  const folder = _wsFolder(ctx);
  if (!folder) return { args };
  // sandpie/ is sandpie's own data: never a conversation folder (the picker hides it;
  // this backs that up for a folder that arrived some other way, e.g. synced meta).
  if (/^sandpie(\/|$)/i.test(folder)) return { error: `Refused: this conversation's folder "${folder}" is inside sandpie's own data, which can't be a working folder. Ask the user to choose another folder with the folder chip under the message box (the folder name next to the timer).` };
  const a = Object.assign({}, args || {});
  if ((name === 'list_files' || name === 'search') && _isCloudScope(a.scope)) return { args: a };
  if (name === 'copy_to_workspace') {   // src may be anywhere (copy-in); dest lands in the folder
    const src = String(a.src == null ? '' : a.src).trim();
    const d = (a.dest != null && String(a.dest).trim()) ? String(a.dest) : (src.split('/').filter(Boolean).pop() || '');
    const r = _wsPath(d, folder); if (r.error) return r;
    if (r.path === folder) return { error: 'Error: "dest" must name a file or folder inside this conversation\'s folder.' };
    a.dest = r.path;
    return { args: a };
  }
  const keys = _WS_PATH_ARGS[name];
  if (!keys) return { args: a };
  // desktop without a PC folder: an absolute PC path stays one (_onPc), never a folder path
  const pcAbs = (x) => !!(ctx && ctx._desktop) && _isPcAbs(x);
  for (const k of keys) {
    const v = a[k];
    // An omitted path means the folder itself (list/search) — except html_console,
    // whose omitted path means "the last artifact shown".
    if (v == null || String(v).trim() === '') {
      if (name === 'list_files' || name === 'search') a[k] = folder;
      continue;
    }
    const read = _WS_READ_TOOLS.has(name) || (name === 'libreoffice' && k === 'files');
    if (Array.isArray(v)) {
      const out = [];
      for (const x of v) { if (pcAbs(x)) { out.push(x); continue; } const r = _wsPath(x, folder, read); if (r.error) return r; out.push(r.path); }
      a[k] = out;
      continue;
    }
    if (pcAbs(v)) continue;
    const r = _wsPath(v, folder, read); if (r.error) return r;
    a[k] = r.path;
  }
  return { args: a };
}
// Guest path for a workspace path when /root is scoped to `folder`.
const _wsGuest = (rel, folder) => '/root' + (folder && (rel === folder || rel.startsWith(folder + '/')) ? rel.slice(folder.length) : (rel ? '/' + rel : ''));
// ============================================================
// PATHS: where a tool's path points, decided in ONE place.
// A conversation works in one of: the workspace (OPFS), a workspace folder, a folder on
// this PC (desktop), or a Dropbox folder. Every tool resolves its paths with the helpers
// below (_onPc / _pcPath / _cfAbs / _wsPath) and names files in its results with _locKey,
// so a path that works in one tool works in all of them, and the page's cards (opfs.located)
// can always find the file. Before, each tool had its own branch: load_image read a PC
// folder fine but handed its card the relative path ("image not found" on every desktop
// card), and no tool accepted the keys the cards and notes give back.
// Accepted everywhere: a path relative to the conversation's folder, "/files/…" or "/…"
// workspace habits, an absolute path on this PC (desktop), and a located key
// ("pc:C:\…", "pc:<device>:C:\…", "cloud:team:/…", "cloud:home:/…").
// Desktop without a folder (its workspace folder has no local copy here): relative paths
// are the workspace, as in the browser; absolute PC paths are this PC. Reads and writes
// follow the same rule (before, reads went to C:\ and writes to the workspace).
// Guard: desktop/test/paths-matrix-e2e.mjs runs one tool script in every place.
// ------------------------------------------------------------
// A located key → { kind:'pc', abs } | { kind:'cloud', team, abs } | null.
function _unlocate(p) {
  const s = String(p == null ? '' : p).trim();
  let m = /^cloud:(home|team):(\/.*)$/.exec(s);
  if (m) return { kind: 'cloud', team: m[1] === 'team', abs: m[2] };
  m = /^pc:(?:d[0-9a-z]{4,16}:)?([A-Za-z]:[\\/].*|\\\\.+)$/.exec(s);
  return m ? { kind: 'pc', abs: m[1] } : null;
}
const _isPcAbs = (p) => { const s = String(p == null ? '' : p).trim(); return /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\') || (_unlocate(s) || {}).kind === 'pc'; };
// Does this path live on this PC? (a PC folder chat: always; desktop without a folder: an absolute PC path)
const _onPc = (ctx, p) => !!_pcFolder(ctx) || !!(ctx && ctx._desktop && !_cfFolder(ctx) && _isPcAbs(p));
// The ONE name a result gives a file: a located key for a PC / Dropbox file, else the
// workspace path. → { key } | { error }
function _locKey(p, ctx) {
  if (_onPc(ctx, p)) {
    const folder = _pcFolder(ctx);
    const r = _pcPath(p, folder || 'C:\\');
    if (_isPcAbs(r)) return { key: _pcLoc(r) };
    if (!folder) return { error: `Error: ${p} is not a path on this PC.` };
    return { key: _pcLoc(folder.replace(/[\\/]+$/, '') + '\\' + r.replace(/\//g, '\\')) };
  }
  const cf = _cfFolder(ctx);
  if (cf) { const u = _unlocate(p); return { key: u && u.kind === 'cloud' ? (u.team ? 'cloud:team:' : 'cloud:home:') + u.abs : _cfLoc(cf, _cfAbs(p, cf)) }; }
  const ws = _wsFolder(ctx);
  if (ws) { const r = _wsPath(p, ws, true); return r.error ? { error: r.error } : { key: r.path }; }
  return { key: normFilesPath(p) };
}
// Paths the model sends are relative to the folder. Workspace habits ("/files/x",
// "/x") become relative; an absolute path is kept (the bridge checks it); a located
// key ("pc:C:\…", from a card or a "loaded earlier" note) is its absolute path.
function _pcPath(p, folder) {
  const s = String(p == null ? '' : p).trim();
  if (!s) return '';
  const u = _unlocate(s);
  if (u && u.kind === 'pc') return u.abs;
  // macOS folder: an absolute POSIX path is kept as it is -- the bridge reads
  // it anywhere and refuses to write outside the approved folder.
  if (typeof folder === 'string' && folder.startsWith('/') && s.startsWith('/')) return s;
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\')) return s;
  const n = (x) => x.replace(/\\/g, '/').replace(/\/+$/, '');
  if (s.startsWith('/') && (n(s) === n(folder) || n(s).startsWith(n(folder) + '/'))) return s;
  return s.replace(/^\/+/, '').replace(/^files(\/|$)/, '');
}
function _capOutput(s) {
  if (s.length <= DESKTOP_OUT_CAP) return s;
  const half = DESKTOP_OUT_CAP / 2;
  return s.slice(0, half) + `\n…[${s.length - DESKTOP_OUT_CAP} chars omitted]…\n` + s.slice(-half);
}

// Office through COM made in the command itself can't work: commands run sandboxed (low
// integrity), and Office started there can't open any document — it fails with a false
// "not enough memory or disk space" — while the user's own Office is invisible to it.
// The apps:true proxies are the way in. Closing the user's Office apps is never right
// either (unsaved work). Caught before running, with what to do instead.
const _OFFICE_APP = '(?:Word|Excel|PowerPoint|Outlook)\\.Application';
function _shellOfficeMisuse(cmd) {
  if (new RegExp('New-Object\\s+(?:-Com(?:Object)?\\s+)?[\'"]?' + _OFFICE_APP + '|-ComObject\\s+[\'"]?' + _OFFICE_APP + '|GetActiveObject\\(\\s*[\'"]' + _OFFICE_APP + '|\\[(?:System\\.)?Activator\\]::CreateInstance\\(\\s*\\[(?:System\\.)?Type\\]::GetTypeFromProgID\\(\\s*[\'"]' + _OFFICE_APP, 'i').test(cmd)) {
    return 'Error: not run — Office cannot be created with COM inside a command: commands run sandboxed, and Office started there cannot open documents (it fails with a false "not enough memory or disk space" error) and cannot see the user\'s open windows. '
      + 'Call shell with apps:true (or open the block with <|shell apps|>) and use the ready proxies instead of New-Object / GetActiveObject: $excel, $word, $powerpoint, $outlook are the user\'s own apps (started if not running). Example:\n'
      + "<|shell apps|>\n$wb = $excel.Workbooks.Add()\n$wb.Worksheets.Item(1).Range('A1').Value2 = 'hi'\n$wb.SaveAs('<absolute path in the folder>\\book.xlsx')\n<|end_shell|>\nDo not assign to $excel/$word yourself.";
  }
  if (/(?:Stop-Process|kill|taskkill)\b[^\n;|]*\b(?:EXCEL|WINWORD|POWERPNT|OUTLOOK)\b|\b(?:EXCEL|WINWORD|POWERPNT|OUTLOOK)\b[^\n;]*\|\s*(?:Stop-Process|kill)\b/i.test(cmd)) {
    return 'Error: not run — never close the user\'s Office apps (they may hold unsaved work). With apps:true you get their running Excel/Word/PowerPoint/Outlook as $excel/$word/$powerpoint/$outlook; work in your own workbook/document and close only what you opened (.Close(0)).';
  }
  return null;
}

// shell, desktop flavour: one fresh process per call on this PC (PowerShell on
// Windows). Stopping the turn cancels it — the bridge kills the whole tree.
// A command the folder lock stopped (desktop/bridge.js: commands run at low integrity and
// may only change the conversation's folder): access denied on a path, Python's WinError 5,
// or Git for Windows' sh.exe failing to start.
const _LOCK_HIT = /Access to the path '[^']*' is denied|Acceso a la ruta '[^']*' denegad|\bAccess is denied\b|Acceso denegado|UnauthorizedAccessException|PermissionError: \[WinError 5\]|NtCreateDirectoryObject\([^)]*\): 0xC0000022/i;
async function _tool_shell_pc({ command, stdin, cwd, timeout, apps, unfenced, shell, tool }, ctx) {
  const folder = _pcFolder(ctx);
  if (!folder) return { result: 'Error: this conversation has no folder on this PC' + _noFolderWhy(ctx) + ', so commands cannot run. Tell the user why; they can choose a folder on this PC with the folder chip under the message box (the folder name next to the timer). The file tools still work in the conversation folder.' };
  // Only a bridge that fences commands' writes to the folder may run them (desktop 0.3.0+).
  if (!ctx._desktop.fence) return { result: 'Error: commands are switched off until the sandpie desktop app updates itself (it downloads the update in the background; restart the app to install it). This version cannot keep commands inside the conversation folder.' };
  const office = _shellOfficeMisuse(String(command));
  if (office) return { result: office };
  let t = Number(timeout); if (!isFinite(t) || t <= 0) t = 60; t = Math.min(600, Math.round(t));
  const execId = 'sh_' + Math.random().toString(36).slice(2);
  const params = { command: String(command), root: folder, timeout: t, id: execId, tool: tool || 'shell', turn: _turnOf(ctx) };
  if (shell) params.shell = shell;
  if (stdin != null && stdin !== '') params.stdin = String(stdin);
  if (cwd) params.cwd = _pcPath(cwd, folder) || '.';
  if (apps === true || apps === 'true') params.apps = true;   // $word / $excel / … (desktop/office.js)
  const wantUnfenced = unfenced === true || unfenced === 'true';
  if (wantUnfenced) params.unfenced = true;   // outside the folder lock: the user is asked first (bridge)
  // Secrets the command names: env vars for this command only ($env:NAME), like run_python.
  if (ctx._secEnv && Object.keys(ctx._secEnv).length) params.env = ctx._secEnv;
  const cancel = () => { try { self.postMessage({ type: 'forward-to-page', payload: { type: 'desktop-cancel', execId } }); } catch (_) {} };
  const d = await _desktopCall('exec', params, ctx, { timeoutMs: (t + DESKTOP_SLACK) * 1000, onAbort: cancel });
  if (!d.ok) {
    if (d.code === 'ABORTED') return { result: 'Error: command aborted (turn stopped).' };
    if (d.code === 'ETIMEOUT') cancel();
    return { result: _desktopErr(d) };
  }
  const v = d.value || {};
  let out = '';
  if (v.stdout) out += String(v.stdout).replace(/\s+$/, '');
  if (v.stderr) out += (out ? '\n' : '') + '--- stderr ---\n' + String(v.stderr).replace(/\s+$/, '');
  out = _capOutput(out);
  if (v.truncated) out += (out ? '\n' : '') + '[output truncated by the bridge at 4 MB per stream]';
  // Interactive input (desktop/bridge.js watchdog): commands here have no human at the
  // keyboard. A prompt goes to the hidden console, not to stdout/stderr, so show it.
  const _con = v.console ? String(v.console).replace(/\s+$/, '').slice(-1500) : '';
  const _noInput = 'Nothing can answer a prompt here (no keyboard, stdin is closed). Make the command non-interactive: pass the answer as an argument or a flag (--yes, -y, --non-interactive, ssh -o BatchMode=yes), give it the key or credential file it needs (ssh -i <key>), or feed the answer through the stdin parameter.';
  if (v.inputWait) {
    out += (out ? '\n' : '') + '[stopped: waiting for interactive input. It wrote this to the terminal and waited for a reply:\n' + _con + '\n]\n' + _noInput;
  } else if (v.timedOut) {
    out += (out ? '\n' : '') + `[killed: still running after ${t}s. For a long job, start it in the background and poll a log file.]`;
    if (_con) out += '\n[on the terminal when it was killed:\n' + _con + '\n]\nIf that is a prompt: ' + _noInput;
    else if (!v.stdout && !v.stderr) out += '\nIt printed nothing at all. If it should have finished by now, it is probably blocked waiting for something - often input (a password, passphrase or confirmation). ' + _noInput;
  }
  out += (out ? '\n' : '') + '[exit ' + (v.code != null ? v.code : '?') + ']';
  out += _pcChangesNote(v);
  // Ran outside the folder lock (the user allowed it). Nothing outside the folder is backed up.
  if (v.unfenced) {
    out += '\n[ran outside the folder lock' + (v.unfenced.prompted ? ' (the user allowed it)' : ' (allowed by the user\'s rule for this folder)') + '; nothing it changed outside the folder is backed up]';
  } else if (!wantUnfenced && ctx._desktop.unfenced && _LOCK_HIT.test(String(v.stdout || '') + '\n' + String(v.stderr || ''))) {
    out += '\n[blocked by the folder lock: commands may only change files inside this conversation\'s folder. For scratch files use $env:TEMP. If changing something outside the folder is really needed for what the user asked, run this command again with unfenced:true — the user gets a permission prompt; never use it to get around a "no".]';
  }
  // The bridge ran it in the folder itself (its sandbox copy could not be set up).
  if (v.direct) out += '\n[note: this folder\'s sandbox copy could not be set up (' + String(v.direct).slice(0, 200) + '), so changes went straight into the folder and were not locked to it. The user was warned once; mention it if you change or delete files.]';
  // What the Office apps saved (the previous version is kept) or were stopped from saving.
  for (const ev of (Array.isArray(v.office) ? v.office : [])) {
    if (ev.event === 'saved') out += `\n[${ev.path} saved by the app${ev.backup ? '; the previous version is kept' : ''}]`;
    else if (ev.event === 'blocked') out += `\n[a save to ${ev.path || '(unknown path)'} was stopped: apps may only save inside this conversation's folder]`;
    else if (ev.event === 'asked') out += `\n[the user was asked to allow controlling ${ev.app}: ${ev.allowed ? 'ALLOWED' : 'DENIED — do not ask again in this turn'}]`;
  }
  _pcSurfaceChanges(ctx, folder, v.changes);
  // This chat's earlier changes whose copy-back outlived its command (the bridge kept the outcome).
  for (const l of (Array.isArray(v.lateSync) ? v.lateSync : []).slice(0, 10)) {
    out += '\n[earlier: ' + (l.label || 'a change') + ' — ' + (l.errors && l.errors.length ? 'copy-back problem: ' + l.errors.slice(0, 3).join('; ') : (l.changed || 0) + ' change' + (l.changed === 1 ? '' : 's') + ' now copied back into the folder') + ']';
  }
  return { result: out };
}
// What a command / file tool changed in the folder (the bridge's shadow sync-back),
// so the model knows what landed — and about a conflict with the user's own edit.
// A command's changes in the PC folder (the shadow's list, folder-relative): its files
// surface in the dock like the file tools' writes.
function _pcSurfaceChanges(ctx, folder, changes) {
  if (!Array.isArray(changes) || !changes.length || !folder) return;
  const sep = String(folder).includes('\\') ? '\\' : '/';
  const abs = (rel) => /^[A-Za-z]:[\\/]|^\//.test(String(rel)) ? String(rel) : String(folder).replace(/[\\/]+$/, '') + sep + String(rel).replace(/[\\/]/g, sep);
  for (const ch of changes) {
    if (!ch || !ch.path || ch.op === 'mkdir' || ch.op === 'conflict') continue;
    if (ch.op === 'deleted' || ch.op === 'deleted-dir') _ftLoc(ctx, _pcLoc(abs(ch.path)), true);
    else { if (ch.op === 'moved' && ch.from) _ftLoc(ctx, _pcLoc(abs(ch.from)), true); _ftLoc(ctx, _pcLoc(abs(ch.path))); }
  }
}
function _pcChangesNote(v) {
  const ch = Array.isArray(v && v.changes) ? v.changes : [];
  let s = '';
  const conflicts = ch.filter((c) => c.op === 'conflict');
  const rest = ch.filter((c) => c.op !== 'conflict');
  if (rest.length) {
    const shown = rest.slice(0, 25).map((c) => c.path + ' (' + (c.op === 'moved' ? 'moved from ' + c.from : c.op) + ')');
    s += '\n[changed in the folder: ' + shown.join(', ') + (rest.length > 25 ? `, … ${rest.length - 25} more` : '') + ']';
  }
  for (const c of conflicts) s += `\n[CONFLICT: the user changed ${c.path} while you were working; their version was kept and yours saved next to it as "${c.from}". Tell the user.]`;
  if (Array.isArray(v && v.syncErrors) && v.syncErrors.length) s += '\n[not applied to the folder: ' + v.syncErrors.slice(0, 5).join('; ') + ']';
  return s;
}

// ============================================================
// Cloud folder: the conversation works in a folder of the connected cloud that is
// OUTSIDE the synced workspace (folders.js kind 'cloud'; run config cloudFolder =
// { path: absolute cloud path, team: team-space namespace }). The file tools act on
// it in place through self.SandpieCloud — nothing is copied into OPFS. A relative
// path is inside the folder; an absolute "/…" path is anywhere in the cloud and may
// be READ (the other namespace is tried when it is not found); creating, changing and
// deleting stay inside the folder. Python and run_walios work on a staged copy
// (_cfStage*).
// ============================================================
const _cfFolder = (ctx) => (ctx && !_pcFolder(ctx) && ctx._cloudFolder && ctx._cloudFolder.path) ? ctx._cloudFolder : null;
const _cfRef = (cf) => (cf.team ? 'cloud:team:' : 'cloud:home:') + cf.path;
function _cfAbs(raw, cf) {
  const u = _unlocate(raw);   // a located key (from a card / note) is its absolute path
  if (u && u.kind === 'cloud') raw = u.abs;
  const s = String(raw == null ? '' : raw).trim().replace(/\\/g, '/');
  const segs = [];
  for (const seg of s.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') { segs.pop(); continue; } segs.push(seg); }
  if (s.startsWith('/')) return '/' + segs.join('/');
  return segs.length ? cf.path + '/' + segs.join('/') : cf.path;
}
const _cfInside = (abs, cf) => { const a = String(abs).toLowerCase(), r = cf.path.toLowerCase(); return a === r || a.startsWith(r + '/'); };
const _cfShow = (abs, cf) => _cfInside(abs, cf) ? (String(abs).slice(cf.path.length).replace(/^\/+/, '') || '.') : abs;
function _cfGuard(abs, cf) {
  if (!_cfInside(abs, cf)) return `Refused: changes are limited to this conversation's folder "${cf.path}" in ${_cloudName()}. "${abs}" is outside it (reading anywhere is fine).`;
  return null;
}
function _cfClient() { const c = _cloud(); if (!c) throw new Error(_cloudName() + ' is not connected — reconnect it in Settings → Cloud sync.'); return c; }
const _cfErr = (e) => 'Error: ' + String((e && e.message) || e).replace(/^Error: /, '');
async function _cfRetry(fn) {
  let delay = 600;
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!(e && e.retryable) || i >= 4) throw e;
      await new Promise((r) => setTimeout(r, e.retryAfterS ? e.retryAfterS * 1000 : delay)); delay = Math.min(delay * 2, 8000);
    }
  }
}
// stat; anyNs = also try the other namespace for a path outside the folder (read-anywhere).
async function _cfStat(abs, cf, anyNs) {
  const c = _cfClient();
  let st = await _cfRetry(() => c.stat(abs, { team: !!cf.team }));
  if (st) return Object.assign(st, { team: !!cf.team });
  if (!anyNs || _cfInside(abs, cf)) return null;
  st = await _cfRetry(() => c.stat(abs, { team: !cf.team }));
  return st ? Object.assign(st, { team: !cf.team }) : null;
}
function _cfTouch(ctx, cf, changes) {
  try { _cfFsCache.clear(); } catch (_) {}
  if (!changes || !changes.length) return;
  for (const ch of changes) if (ch && ch.path) _ftLoc(ctx, _cfLoc(cf, ch.path), ch.op === 'deleted');
}
const _cfText = (bytes) => new TextDecoder().decode(bytes);

async function _cfReadFile({ path, offset, limit }, ctx) {
  const cf = _cfFolder(ctx);
  if (!path) return { result: 'Error: path is required.' };
  const abs = _cfAbs(path, cf);
  try {
    const st = await _cfStat(abs, cf, true);
    if (!st) return { result: `File not found: ${abs}` };
    if (st.kind !== 'file') return { result: `Error: ${abs} is a folder — use list_files.` };
    if (st.size > FILE_TEXT_MAX) return { result: `Error: ${abs} is ${st.size} bytes — too large to read as text. Process it with python3 in run_walios instead.` };
    const bytes = await _cfRetry(() => _cfClient().download(st.path || abs, { team: st.team }));
    const text = _cfText(bytes);
    if (/\x00/.test(text.slice(0, 4096))) return { result: `Error: ${abs} looks binary. Process it with python3 in run_walios instead.` };
    return { result: _numberedSlice(abs, text, bytes.byteLength, offset, limit) };
  } catch (e) { return { result: _cfErr(e) }; }
}

async function _cfWriteFile({ path, content, overwrite }, ctx) {
  const cf = _cfFolder(ctx);
  if (!path) return { result: 'Error: path is required.' };
  if (typeof content !== 'string') return { result: 'Error: content is required.' };
  const abs = _cfAbs(path, cf);
  const g = _cfGuard(abs, cf); if (g) return { result: g };
  if (abs.toLowerCase() === cf.path.toLowerCase()) return { result: "Error: that is the conversation's folder itself; give a file name." };
  try {
    const st = await _cfStat(abs, cf, false);
    if (st) {
      if (st.kind !== 'file') return { result: `Error: ${_cfShow(abs, cf)} is a folder.` };
      if (!overwrite) return { result: `Error: ${_cfShow(abs, cf)} already exists (${st.size} bytes); nothing was written. Pass overwrite:true to replace it, or use edit_file for a small change.` };
    }
    const bytes = new TextEncoder().encode(content);
    await _cfRetry(() => _cfClient().upload(abs, bytes, { team: !!cf.team }));
    _cfTouch(ctx, cf, [st ? { op: 'modified', path: abs, rev: st.rev || null, size: st.size } : { op: 'new', path: abs }]);
    return { result: `${st ? 'Overwrote' : 'Created'} ${_cfShow(abs, cf)} (${bytes.byteLength} bytes) in ${_cloudName()}.` };
  } catch (e) { return { result: _cfErr(e) }; }
}

async function _cfEditFile({ path, old_str, new_str = '' }, ctx) {
  const cf = _cfFolder(ctx);
  if (!path) return { result: 'Error: path is required.' };
  if (!old_str) return { result: 'Error: old_str is required.' };
  const abs = _cfAbs(path, cf);
  const g = _cfGuard(abs, cf); if (g) return { result: g };
  try {
    const st = await _cfStat(abs, cf, false);
    if (!st) return { result: `File not found: ${_cfShow(abs, cf)}. Use write_file to create it.` };
    if (st.kind !== 'file') return { result: `Error: ${_cfShow(abs, cf)} is a folder.` };
    const current = _cfText(await _cfRetry(() => _cfClient().download(abs, { team: !!cf.team })));
    const res = applyEdit(current, old_str, new_str);
    if (res.error) return { result: res.error };
    await _cfRetry(() => _cfClient().upload(abs, new TextEncoder().encode(res.updated), { team: !!cf.team }));
    _cfTouch(ctx, cf, [{ op: 'modified', path: abs, rev: st.rev || null, size: st.size }]);
    const head = `Edited ${_cfShow(abs, cf)}${res.note ? ' (' + res.note + ')' : ''}`;
    const rep = _editReport(current, res.updated);
    if (rep.added === 0 && rep.removed === 0) return { result: `${head} — no line changes (content is identical).` };
    if (rep.diff) return { result: `${head} (+${rep.added} -${rep.removed})\n${rep.diff}` };
    return { result: `${head} — +${rep.added} -${rep.removed} line(s); diff too large to show inline.` };
  } catch (e) { return { result: 'Edit failed: ' + _cfErr(e).replace(/^Error: /, '') }; }
}

async function _cfDeleteFile({ path, recursive }, ctx) {
  const cf = _cfFolder(ctx);
  const abs = _cfAbs(path, cf);
  if (!path || abs.toLowerCase() === cf.path.toLowerCase()) return { result: "Refused: cannot delete the conversation's folder itself." };
  const g = _cfGuard(abs, cf); if (g) return { result: g };
  try {
    const st = await _cfStat(abs, cf, false);
    if (!st) return { result: `Not found: ${_cfShow(abs, cf)}` };
    let changes;
    if (st.kind !== 'file') {
      if (!recursive) return { result: `Error: ${_cfShow(abs, cf)} is a folder; pass recursive:true to delete it with its contents.` };
      const rows = await _cfRetry(() => _cfClient().list(abs, { recursive: true, team: !!cf.team, cap: 5000 }));
      changes = rows.filter((r) => r.kind === 'file').map((r) => ({ op: 'deleted', path: r.path, rev: r.rev || null, size: r.size }));
    } else changes = [{ op: 'deleted', path: abs, rev: st.rev || null, size: st.size }];
    await _cfRetry(() => _cfClient().remove(abs, { team: !!cf.team }));
    _ftLoc(ctx, _cfLoc(cf, abs), true);
    _cfTouch(ctx, cf, changes.filter((x) => x.rev));
    return { result: `Deleted ${_cfShow(abs, cf)}${st.kind !== 'file' ? ' (' + changes.length + ' file' + (changes.length === 1 ? '' : 's') + ')' : ''}. ${_cloudName()} keeps the previous version${changes.length === 1 ? '' : 's'}.` };
  } catch (e) { return { result: _cfErr(e) }; }
}

async function _cfListFiles({ path, pattern, recursive }, ctx) {
  const MAX = 500;
  const cf = _cfFolder(ctx);
  const abs = _cfAbs(path || '.', cf);
  const rx = pattern ? globToRegExp(pattern) : null;
  let rows;
  try {
    try { rows = await _cfRetry(() => _cfClient().list(abs, { recursive: !!recursive, team: !!cf.team, cap: recursive ? 4000 : MAX + 1 })); }
    catch (e) {
      if (!(e && e.notFound) || _cfInside(abs, cf)) throw e;
      rows = await _cfRetry(() => _cfClient().list(abs, { recursive: !!recursive, team: !cf.team, cap: recursive ? 4000 : MAX + 1 }));   // read-anywhere: the other namespace
    }
  } catch (e) {
    // A file's path: say what it is instead of failing (models list a file to check it exists).
    let st = null; try { st = await _cfStat(abs, cf, true); } catch (_) {}
    if (st && st.kind === 'file') return { result: `${abs} (${_cloudName()}) is a file, not a folder:\n${String(abs).split('/').pop()}\t${st.size != null ? st.size + ' B' : ''}\t${st.cloudMtime ? String(st.cloudMtime).slice(0, 16).replace('T', ' ') : ''}` };
    return { result: e && e.notFound ? `Not found: ${abs}` : _cfErr(e) };
  }
  const fmtSize = (n) => n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const fmtTime = (iso) => iso ? String(iso).slice(0, 16).replace('T', ' ') : '';
  const base = abs.toLowerCase();
  const items = rows.map((r) => ({ r, rel: String(r.path).toLowerCase().startsWith(base + '/') ? String(r.path).slice(abs.length + 1) : r.name || r.path }))
    .filter(({ r, rel }) => rel && (!rx || rx.test(r.name || rel.split('/').pop()) || rx.test(rel)))
    .sort((a, b) => (a.r.kind === 'directory') === (b.r.kind === 'directory') ? a.rel.localeCompare(b.rel) : a.r.kind === 'directory' ? -1 : 1);
  const capped = items.length > MAX || !!rows.capped;
  const shown = items.slice(0, MAX).map(({ r, rel }) => r.kind === 'directory' ? `${rel}/\t\t` : `${rel}\t${fmtSize(r.size)}\t${fmtTime(r.cloudMtime)}`);
  const head = `${abs} (${_cloudName()}) — ${shown.length} entr${shown.length === 1 ? 'y' : 'ies'}${capped ? ` (stopped at ${MAX}; list a subfolder for more)` : ''}`;
  return { result: shown.length ? head + '\n' + shown.join('\n') : head + (rx ? ' (nothing matches)' : ' (empty folder)') };
}

// search: regex over the text files of the folder (or an absolute folder), downloaded on
// the fly: up to CF_SEARCH_FILES files of at most 2 MB each, binaries skipped.
const CF_SEARCH_FILES = 400, CF_SEARCH_MAX = 200;
const CF_BINARY_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|tgz|7z|rar|exe|dll|so|bin|wasm|mp3|mp4|mov|avi|wav|ogg|webm|woff2?|ttf|otf|docx?|xlsx?|pptx?|psd|sqlite|db)$/i;
async function _cfSearch({ pattern, path, include, files_only, ignore_case, offset }, ctx) {
  if (!pattern) return { result: 'Error: pattern is required.' };
  let rx; try { rx = new RegExp(pattern, ignore_case === false ? '' : 'i'); } catch (e) { return { result: 'Error: invalid regex: ' + e.message }; }
  const cf = _cfFolder(ctx);
  const abs = _cfAbs(path || '.', cf);
  const inc = include ? globToRegExp(include) : null;
  let rows;
  try { rows = await _cfRetry(() => _cfClient().list(abs, { recursive: true, team: !!cf.team, cap: 8000 })); }
  catch (e) { return { result: e && e.notFound ? `Not found: ${abs}` : _cfErr(e) }; }
  const files = rows.filter((r) => r.kind === 'file' && (r.size || 0) <= 2 * 1048576 && !CF_BINARY_EXT.test(r.name || r.path) && (!inc || inc.test(r.name || String(r.path).split('/').pop())));
  const scan = files.slice(0, CF_SEARCH_FILES);
  const hits = [];
  let next = 0;
  const work = async () => {
    while (next < scan.length) {
      const r = scan[next++];
      let text; try { text = _cfText(await _cfRetry(() => _cfClient().download(r.path, { team: !!cf.team }))); } catch (_) { continue; }
      if (/\x00/.test(text.slice(0, 4096))) continue;
      const shown = _cfShow(r.path, cf);
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!rx.test(lines[i])) continue;
        if (files_only) { hits.push({ k: shown, line: 0, s: shown }); break; }
        const t = lines[i].trim();
        hits.push({ k: shown, line: i + 1, s: `${shown}:${i + 1}: ${t.length > 300 ? t.slice(0, 300) + '…' : t}` });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, scan.length) }, work));
  hits.sort((a, b) => a.k.localeCompare(b.k) || a.line - b.line);
  const skip = Math.max(0, Number(offset) | 0);
  const page = hits.slice(skip, skip + CF_SEARCH_MAX);
  const note = files.length > scan.length ? ` (searched the first ${scan.length} of ${files.length} text files; narrow "path" or "include" for the rest)` : '';
  if (!hits.length) return { result: `No matches for /${pattern}/ in ${abs}${note}.` };
  const more = hits.length > skip + page.length ? ` — ${hits.length} total; call again with offset=${skip + page.length} for more` : '';
  return { result: `${hits.length} ${files_only ? 'file' : 'match'}${hits.length === 1 ? '' : 'es'} for /${pattern}/ in ${abs} (showing ${skip + 1}-${skip + page.length}${more})${note}:\n` + page.map((h) => h.s).join('\n') };
}

// copy_to_workspace, in a cloud folder: copies INTO that folder — from the workspace
// (a relative path) or from anywhere in the cloud (an absolute path; one file).
async function _cfCopyIn({ src, dest }, ctx) {
  const cf = _cfFolder(ctx);
  if (!src) return { result: 'Error: "src" is required.' };
  const s = String(src).trim();
  const name = s.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  const to = _cfAbs(dest ? String(dest) : name, cf);
  const g = _cfGuard(to, cf); if (g) return { result: g };
  try {
    let bytes;
    if (s.startsWith('/')) {
      const st = await _cfStat(s, cf, true);
      if (!st) return { result: `Not found in ${_cloudName()}: ${s}` };
      if (st.kind !== 'file') return { result: `Error: ${s} is a folder — copy its files one by one.` };
      bytes = await _cfRetry(() => _cfClient().download(st.path || s, { team: st.team }));
    } else {
      const rel = normFilesPath(s);
      try { bytes = await opfsReadBytes(rel); }
      catch (_) { let got = false; try { got = await hydrateAsync(rel); } catch (_) {} if (!got) return { result: `Not found in the workspace: ${rel}` }; bytes = await opfsReadBytes(rel); }
    }
    const prev = await _cfStat(to, cf, false);
    if (prev && prev.kind !== 'file') return { result: `Error: ${_cfShow(to, cf)} is a folder.` };
    await _cfRetry(() => _cfClient().upload(to, bytes, { team: !!cf.team }));
    _cfTouch(ctx, cf, [prev ? { op: 'modified', path: to, rev: prev.rev || null, size: prev.size } : { op: 'new', path: to }]);
    return { result: `Copied ${s} to ${_cfShow(to, cf)} (${bytes.byteLength} bytes) in ${_cloudName()}.` };
  } catch (e) { return { result: _cfErr(e) }; }
}

// walios /root served from a cloud folder (see _waliosBridge): the fs.* calls of
// walios-pc-fs.js, with folder-relative paths, answered against the cloud. Shapes match the
// desktop bridge's. Metadata is cached for a few seconds (Python's import machinery stats
// /root repeatedly); any change through here clears the cache.
// 'stat|list' + team|home + abs lower → { t, v }. The namespace is in the key: the same path
// names different folders in the team and home spaces (audit W7).
const _cfFsCache = new Map();
const CF_FS_TTL = 3000;
async function _cfFsCached(kind, abs, fn, team) {
  const key = kind + (team ? '|team|' : '|home|') + abs.toLowerCase(), hit = _cfFsCache.get(key);
  if (hit && Date.now() - hit.t < CF_FS_TTL) return hit.v;
  const v = await fn();
  _cfFsCache.set(key, { t: Date.now(), v });
  if (_cfFsCache.size > 2000) _cfFsCache.clear();
  return v;
}
function _unb64(s) { const bin = atob(String(s || '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
// bytes -> base64. Went out with the run_python pool (fe758c55) while four callers still use
// it: walios reads in a Dropbox folder (every open failed EIO), diagram's and the copy's
// writes to a PC folder, and run_vm's folder sync.
function _b64bytes(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function _cfFsCall(cf, method, params, owner) {
  const c = _cloud();
  if (!c) return { ok: false, code: 'EIO', error: _cloudName() + ' is not connected' };
  const o = (params && params.opts) || {};
  const r = String((params && params.path) || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const abs = r && r !== '.' ? _cfAbs(r, cf) : cf.path;
  if (!_cfInside(abs, cf)) return { ok: false, code: 'EOUTSIDE', error: 'outside the folder' };
  const ns = { team: !!cf.team };
  const ENOENT = { ok: false, code: 'ENOENT', error: 'not found' };
  try {
    if (method === 'fs.stat') {
      if (abs.toLowerCase() === cf.path.toLowerCase()) return { ok: true, value: { type: 'dir', size: 0, mtime: 0, path: abs } };
      const st = await _cfFsCached('stat', abs, () => _cfRetry(() => c.stat(abs, ns)), ns.team);
      if (!st) return ENOENT;
      return { ok: true, value: { type: st.kind === 'directory' ? 'dir' : 'file', size: st.size || 0, mtime: st.cloudMtime ? Date.parse(st.cloudMtime) : 0, path: abs } };
    }
    if (method === 'fs.list') {
      let rows;
      try { rows = await _cfFsCached('list', abs, () => _cfRetry(() => c.list(abs, Object.assign({ recursive: false }, ns))), ns.team); }
      catch (e) { if (e && e.notFound) return ENOENT; throw e; }
      return { ok: true, value: { path: abs, entries: rows.map((x) => ({ name: x.name || String(x.path).split('/').pop(), type: x.kind === 'directory' ? 'dir' : 'file', size: x.size || 0, mtime: x.cloudMtime ? Date.parse(x.cloudMtime) : 0 })) } };
    }
    if (method === 'fs.read') {
      let b;
      try { b = await _cfRetry(() => c.download(abs, ns)); }
      catch (e) { if (e && e.notFound) return ENOENT; throw e; }
      return { ok: true, value: o.encoding === 'base64' ? _b64bytes(b) : _cfText(b) };
    }
    if (method === 'fs.write') {
      const bytes = o.encoding === 'base64' ? _unb64(params.data) : new TextEncoder().encode(String(params.data || ''));
      const prev = await _cfRetry(() => c.stat(abs, ns));
      await _cfRetry(() => c.upload(abs, bytes, ns));
      _cfFsCache.clear();
      _cfTouch(owner, cf, [prev ? { op: 'modified', path: abs, rev: prev.rev || null, size: prev.size } : { op: 'new', path: abs }]);
      return { ok: true, value: { path: abs, bytes: bytes.byteLength } };
    }
    if (method === 'fs.trash') {
      if (abs.toLowerCase() === cf.path.toLowerCase()) return { ok: false, code: 'EPERM', error: "the conversation's folder itself" };
      const prev = await _cfRetry(() => c.stat(abs, ns));
      if (!prev) return ENOENT;
      let changes = [];
      if (prev.kind === 'directory') changes = (await _cfRetry(() => c.list(abs, Object.assign({ recursive: true, cap: 5000 }, ns)))).filter((x) => x.kind === 'file' && x.rev).map((x) => ({ op: 'deleted', path: x.path, rev: x.rev, size: x.size }));
      else if (prev.rev) changes = [{ op: 'deleted', path: abs, rev: prev.rev, size: prev.size }];
      await _cfRetry(() => c.remove(abs, ns));
      _cfFsCache.clear();
      if (!changes.length) _ftLoc(owner, _cfLoc(cf, abs), true);
      _cfTouch(owner, cf, changes);
      return { ok: true, value: { path: abs, kept: 'trash' } };
    }
    if (method === 'fs.mkdir') {
      await _cfRetry(() => c.mkdir(abs, ns));
      _cfFsCache.clear();
      return { ok: true, value: { path: abs } };
    }
    return { ok: false, code: 'EINVAL', error: 'unsupported ' + method };
  } catch (e) {
    return { ok: false, code: 'EIO', error: String((e && e.message) || e) };
  }
}

// Same numbered-slice shape as read_file.
function _numberedSlice(label, text, size, offset, limit) {
  const lines = text.split('\n'); const total = lines.length;
  let start = Number.isInteger(offset) && offset > 0 ? offset : 1;
  if (start > total) start = total;
  const lim = Number.isInteger(limit) && limit > 0 ? limit : 2000;
  const end = Math.min(total, start - 1 + lim);
  let buf = `${label} — ${total} line${total === 1 ? '' : 's'}, ${size} bytes` + (start > 1 || end < total ? ` (showing ${start}-${end})` : '') + '\n';
  let lastShown = start - 1, truncated = false;
  for (let i = start; i <= end; i++) {
    const row = i + '\t' + lines[i - 1] + '\n';
    if (buf.length + row.length > FILE_TOOL_CAP) { truncated = true; break; }
    buf += row; lastShown = i;
  }
  if (truncated) buf += `…[truncated at line ${lastShown}; call again with offset=${lastShown + 1} for more]`;
  return buf.replace(/\n$/, '');
}

// read_file / write_file / edit_file / delete_file / list_files, desktop flavour
// (the conversation has a folder): same result shapes as the workspace versions.
async function _pcReadFile({ path, offset, limit }, ctx) {
  const folder = _pcFolder(ctx) || 'C:\\', opts = { root: folder, anywhere: true };   // reading may leave the folder; no PC folder selected: the whole PC
  const p = _pcPath(path, folder);
  if (!p) return { result: 'Error: path is required.' };
  const st = await _desktopCall('fs.stat', { path: p, opts }, ctx);
  if (!st.ok) return { result: _desktopErr(st) };
  if (st.value.type !== 'file') return { result: `Error: ${st.value.path} is a folder — use list_files.` };
  if (st.value.size > FILE_TEXT_MAX) return { result: `Error: ${st.value.path} is ${st.value.size} bytes — too large to read as text. Process it with shell instead.` };
  const r = await _desktopCall('fs.read', { path: st.value.path, opts }, ctx);
  if (!r.ok) return { result: _desktopErr(r) };
  const text = String(r.value);
  if (/\x00/.test(text.slice(0, 4096))) return { result: `Error: ${st.value.path} looks binary. Use shell to process it.` };
  return { result: _numberedSlice(st.value.path, text, st.value.size, offset, limit) };
}

async function _pcWriteFile({ path, content, overwrite }, ctx) {
  const folder = _pcFolder(ctx), opts = { root: folder };
  const p = _pcPath(path, folder);
  if (!p) return { result: 'Error: path is required.' };
  if (typeof content !== 'string') return { result: 'Error: content is required.' };
  const st = await _desktopCall('fs.stat', { path: p, opts }, ctx);
  if (st.ok) {
    if (st.value.type !== 'file') return { result: `Error: ${st.value.path} is a folder.` };
    if (!overwrite) return { result: `Error: ${st.value.path} already exists (${st.value.size} bytes); nothing was written. Pass overwrite:true to replace it, or use edit_file for a small change.` };
  } else if (st.code !== 'ENOENT') return { result: _desktopErr(st) };
  const w = await _desktopCall('fs.write', { path: p, data: content, opts: Object.assign({ tool: 'write_file', label: p, turn: _turnOf(ctx) }, opts) }, ctx);
  if (!w.ok) return { result: _desktopErr(w) };
  _ftLoc(ctx, _pcLoc(w.value.path));
  return { result: `${st.ok ? 'Overwrote' : 'Created'} ${w.value.path} (${w.value.bytes} bytes).` + _pcChangesNote(w.value) };
}

async function _pcEditFile({ path, old_str, new_str = '' }, ctx) {
  const folder = _pcFolder(ctx), opts = { root: folder };
  const p = _pcPath(path, folder);
  if (!p) return { result: 'Error: path is required.' };
  if (!old_str) return { result: 'Error: old_str is required.' };
  const r = await _desktopCall('fs.read', { path: p, opts }, ctx);
  if (!r.ok) return { result: r.code === 'ENOENT' ? `File not found: ${path}. Use write_file to create it.` : _desktopErr(r) };
  const current = String(r.value);
  const res = applyEdit(current, old_str, new_str);
  if (res.error) return { result: res.error };
  const w = await _desktopCall('fs.write', { path: p, data: res.updated, opts: Object.assign({ tool: 'edit_file', label: p, turn: _turnOf(ctx) }, opts) }, ctx);
  if (!w.ok) return { result: 'Edit failed: ' + _desktopErr(w).replace(/^Error: /, '') };
  _ftLoc(ctx, _pcLoc(w.value.path));
  const head = `Edited ${w.value.path}${res.note ? ' (' + res.note + ')' : ''}` + (w.value.changes && w.value.changes.some((c) => c.op === 'conflict') ? _pcChangesNote(w.value) : '');
  const rep = _editReport(current, res.updated);
  if (rep.added === 0 && rep.removed === 0) return { result: `${head} — no line changes (content is identical).` };
  if (rep.diff) return { result: `${head} (+${rep.added} -${rep.removed})\n${rep.diff}` };
  return { result: `${head} — +${rep.added} -${rep.removed} line(s); diff too large to show inline.` };
}

async function _pcDeleteFile({ path, recursive }, ctx) {
  const folder = _pcFolder(ctx), opts = { root: folder };
  const p = _pcPath(path, folder);
  if (!p || p === '.') return { result: "Refused: cannot delete the conversation's folder itself." };
  const st = await _desktopCall('fs.stat', { path: p, opts }, ctx);
  if (!st.ok) return { result: _desktopErr(st) };
  if (st.value.type === 'dir' && !recursive) return { result: `Error: ${st.value.path} is a folder; pass recursive:true to delete it with its contents.` };
  const t = await _desktopCall('fs.trash', { path: st.value.path, opts: Object.assign({ tool: 'delete_file', label: p, turn: _turnOf(ctx) }, opts) }, ctx);
  if (!t.ok) return { result: _desktopErr(t) };
  _ftLoc(ctx, _pcLoc(t.value.path), true);
  return { result: `Deleted ${t.value.path}` + (t.value.kept === 'deleted' ? '.' : t.value.kept === 'history' ? ' (the desktop app kept a copy).' : t.value.kept && t.value.kept !== 'trash' ? ' (a copy is kept at ' + t.value.kept + ').' : ' (moved to the Recycle Bin / Trash).') };
}

// search, with a folder on this PC: Select-String through the fenced shell (it can
// read anywhere; it writes nothing). path: relative = in the folder, or any
// absolute path on this PC. Skips .git / node_modules and files over 5 MB.
const PC_SEARCH_MAX = 200;
// Windows Search index (WSearch) filename lookup - instant vs the recursive scan.
// Returns null when the index can't answer (service off, no hits, or COM error);
// the caller then falls back to the full recursive _pcSearch scan.
async function _pcIndexFilenames(term, ctx) {
  const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";
  const script = [
    "$ErrorActionPreference='Stop'",
    "$conn = New-Object -ComObject ADODB.Connection",
    "$conn.Open('Provider=Search.CollatorDSO;Extended Properties=''Application=Windows'';')",
    "$rs = New-Object -ComObject ADODB.Recordset",
    // The desktop exec wraps the command in double quotes (cmd-style), so the script must
    // contain NO double-quote characters at all: single-quoted PS strings only, and the SQL
    // term wrapped in doubled single quotes (CONTAINS(System.FileName,'term')).
    "$rs.Open('SELECT System.ItemPathDisplay FROM SystemIndex WHERE CONTAINS(System.FileName,''" + String(term).replace(/['\\]/g, '') + "'')', $conn)",
    "$n = 0; while (-not $rs.EOF) { $rs.Fields.Item(0).Value; $n++; $rs.MoveNext() }",
    "Write-Output ('__COUNT__ ' + $n)",
  ].join('; ');
  try {
    const d = await _desktopCall('exec', { command: script, root: _pcFolder(ctx) || 'C:\\', timeout: 30, id: 'idx_' + Math.random().toString(36).slice(2), turn: _turnOf(ctx) }, ctx, { timeoutMs: (30 + DESKTOP_SLACK) * 1000 });
    if (!d.ok) { ctx._indexSkip = String(d.error || 'bridge error').slice(0, 120); return null; }
    const out = String(d.value.stdout || '').replace(/\r/g, '');
    // PowerShell wraps stderr in CLIXML (#< CLIXML + <S S="Error">...): decode it.
    let errOut = String((d.value && d.value.stderr) || '');
    if (errOut.includes('CLIXML')) {
      errOut = errOut.replace(/<S S="Error">([\s\S]*?)<\/S>/g, (_, t) => t.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16))) + '\n').replace(/<[^>]+>/g, '');
    }
    const err = /\b(Exception from HRESULT[^\r\n]*|The term [^\r\n]*|is not recognized[^\r\n]*|cannot be loaded[^\r\n]*|fully qualified[^\r\n]*)/.exec(out + '\n' + errOut);
    const m = /^__COUNT__ (\d+)$/m.exec(out);
    if (!m) { ctx._indexSkip = err ? err[1].slice(0, 200) : (errOut ? errOut.trim().split('\n').filter(Boolean)[0].slice(0, 200) : 'no count line'); return null; }
    if (Number(m[1]) === 0) { ctx._indexSkip = 'no index hits'; return null; }
    ctx._indexSkip = null;
    return out.split('\n').filter((l) => l && !l.startsWith('__COUNT__'));
  } catch (e) { ctx._indexSkip = String((e && e.message) || e).slice(0, 120); return null; }
}

async function _pcSearch({ pattern, path, include, files_only, ignore_case, offset }, ctx) {
  const folder = _pcFolder(ctx) || 'C:\\';   // no PC folder selected: search the whole PC
  if (!ctx._desktop.fence) return { result: 'Error: searching this PC needs the updated desktop app (restart it to install the update).' };
  // Fast path: filename-only search with a plain term -> try the Windows Search
  // index first (instant). Falls back to the recursive scan when the index has
  // no answer (service off, term not indexed, or content search).
  if (files_only && !path && !include && /^[A-Za-z0-9_. -]{3,}$/.test(String(pattern)) && !/[\\^$.*+?()[\]{}|]/.test(String(pattern))) {
    const hits = await _pcIndexFilenames(String(pattern).trim(), ctx);
    if (hits) {
      const skip = Math.max(0, Number(offset) | 0);
      const page = hits.slice(skip, skip + PC_SEARCH_MAX);
      const more = hits.length > skip + page.length ? ` — ${hits.length} total; call again with offset=${skip + page.length} for more` : '';
      return { result: `${hits.length} file${hits.length === 1 ? '' : 's'} matching "${pattern}" on this PC via the Windows Search index (showing ${skip + 1}-${skip + page.length}${more}):\n` + page.join('\n') };
    }
  }
  const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";
  const where = (path && String(path).trim()) ? _pcPath(path, folder) || '.' : '.';
  const skip = Math.max(0, Number(offset) | 0);
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    '$files = Get-ChildItem -LiteralPath ' + q(where) + ' -Recurse -File | Where-Object { $_.Length -lt 5MB -and $_.FullName -notmatch "\\\\(\\.git|node_modules)\\\\" }' + (include ? ' | Where-Object { $_.Name -like ' + q(include) + ' }' : ''),
    '$hits = $files | Select-String -Pattern ' + q(pattern) + (ignore_case === false ? ' -CaseSensitive' : '') + (files_only ? ' -List' : ''),
    '$n = @($hits).Count',
    '"__TOTAL__ $n"',
    '$hits | Select-Object -Skip ' + skip + ' -First ' + PC_SEARCH_MAX + ' | ForEach-Object { ' + (files_only ? '$_.Path' : '$t = $_.Line.Trim(); if ($t.Length -gt 300) { $t = $t.Substring(0, 300) + "…" }; "{0}:{1}: {2}" -f $_.Path, $_.LineNumber, $t') + ' }',
  ].join('; ');
  const d = await _desktopCall('exec', { command: script, root: folder, timeout: 120, id: 'srch_' + Math.random().toString(36).slice(2), turn: _turnOf(ctx) }, ctx, { timeoutMs: (120 + DESKTOP_SLACK) * 1000 });
  if (!d.ok) return { result: _desktopErr(d) };
  const out = String(d.value.stdout || '').replace(/\r/g, '');
  const m = /^__TOTAL__ (\d+)$/m.exec(out);
  const total = m ? Number(m[1]) : 0;
  const lines = out.split('\n').filter((l) => l && !l.startsWith('__TOTAL__'));
  const shown = where === '.' ? folder : where;
  if (!total) return { result: `No matches for /${pattern}/ in ${shown}.${ctx._indexSkip ? ` (Windows Search index unavailable: ${ctx._indexSkip} — used the recursive scan)` : ''}` };
  const more = total > skip + lines.length ? ` — ${total} total; call again with offset=${skip + lines.length} for more` : '';
  return { result: `${total} ${files_only ? 'file' : 'match'}${total === 1 ? '' : 'es'} for /${pattern}/ in ${shown} (showing ${skip + 1}-${skip + lines.length}${more}):\n` + lines.join('\n') };
}

async function _pcListFiles({ path, pattern, recursive }, ctx) {
  const MAX = 500;
  const folder = _pcFolder(ctx) || 'C:\\', opts = { root: folder, anywhere: true };   // reading may leave the folder; no PC folder selected: the whole PC
  const rx = pattern ? globToRegExp(pattern) : null;
  const fmtSize = (n) => n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const fmtTime = (ms) => ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';
  const first = await _desktopCall('fs.list', { path: _pcPath(path, folder), opts }, ctx);
  if (!first.ok) {
    // A file's path: say what it is instead of failing (models list a file to check it exists).
    if (first.code === 'ENOTDIR') {
      const st = await _desktopCall('fs.stat', { path: _pcPath(path, folder), opts }, ctx);
      if (st.ok && st.value.type === 'file') return { result: `${st.value.path} is a file, not a folder:\n${String(st.value.path).split(/[\\/]/).pop()}\t${fmtSize(st.value.size)}\t${fmtTime(st.value.mtime)}` };
      // Desktop builds before 0.11.6 answer ENOTDIR for a path that doesn't exist at all.
      if (!st.ok && st.code === 'ENOENT') return { result: _desktopErr(st) };
    }
    return { result: _desktopErr(first) };
  }
  const base = first.value.path;
  const sep = base.includes('\\') ? '\\' : '/';
  const rows = [];
  const queue = [{ listing: first.value, rel: '' }];
  let capped = false;
  while (queue.length) {
    const { listing, rel } = queue.shift();
    const ents = listing.entries.slice().sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
    for (const e of ents) {
      if (rows.length >= MAX) { capped = true; break; }
      const name = rel + e.name;
      if (recursive && e.type === 'dir') queue.push({ dir: listing.path + sep + e.name, rel: name + sep });
      if (rx && !rx.test(e.name) && !rx.test(name.replace(/\\/g, '/'))) continue;
      rows.push(e.type === 'dir' ? `${name}${sep}\t\t${fmtTime(e.mtime)}` : `${name}\t${fmtSize(e.size)}\t${fmtTime(e.mtime)}`);
    }
    if (capped || listing.truncated) { capped = true; break; }
    while (queue.length && !queue[0].listing) {
      const next = queue.shift();
      const sub = await _desktopCall('fs.list', { path: next.dir, opts }, ctx);
      if (sub.ok) { queue.unshift({ listing: sub.value, rel: next.rel }); break; }
    }
  }
  const head = `${base} — ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}${capped ? ` (stopped at ${MAX}; list a subfolder for more)` : ''}`;
  return { result: rows.length ? head + '\n' + rows.join('\n') : head + (rx ? ' (nothing matches)' : ' (empty folder)') };
}

// ============================================================
// shell — a real terminal on the relay host, straight from the worker (no Pyodide).
// ------------------------------------------------------------
// One tool for everything: local commands, `ssh …` / `scp …` (the relay host's
// own shell + ~/.ssh do the work — nothing special here), and file writes via
// stdin. The command is sent as a bash -lc argv element so bash is the ONLY
// parser (exactly like typing at a prompt — no PowerShell, no wsl wrap, no tool
// re-splitting). Optional file/stdin content rides a separate base64 stdin field,
// so writing a file (`cat > f`, stdin=content) is escaping-proof.
async function tool_shell({ command, cwd, timeout, apps }, ctx) {
  // shell is desktop-only (this PC); the browser never offers it, so refuse a stray call.
  if (!(ctx && ctx._desktop)) return { result: 'Error: there is no shell tool here — it exists only in the sandpie desktop app. Use run_walios.' };
  // Like run_walios: the script comes in "command" or as a <|shell|> blob (parseShellBlobs).
  if (!command || !String(command).trim()) return { result: 'Error: "command" is required — pass the script as the "command" argument, or via the <|shell|>…<|end_shell|> blob form in your reply.' };
  return _tool_shell_pc({ command, cwd, timeout, apps }, ctx);
}
// bash — real bash (Git for Windows) on this PC, through the same exec bridge as shell.
// It CANNOT run inside the folder fence: bash is an msys2 binary and msys2 binaries
// cannot start at the low integrity the fence runs at (NtCreateDirectoryObject
// 0xC0000022; Git's own sh.exe failing to start is a known _LOCK_HIT symptom — verified
// 2026-11-29). So bash ALWAYS runs unfenced: the bridge asks the user once (yes / yes and
// don't ask again for this command in this folder / no). The command line handed to
// PowerShell is IDENTICAL on every call — & '<bash.exe>' --noprofile --norc -s — so one
// "don't ask again" covers every later call of the folder. The script rides the stdin
// channel and bash reads it with -s, so PowerShell never parses it. The command runs in
// the folder's sandbox copy, so writes made through relative paths still sync back into
// the folder; writes by absolute path, or outside the folder, are not fenced and not
// backed up (the description says so).
let _bashExe = null;   // probed once per worker: a real bash.exe (never WSL's System32 one)
async function _findBash(ctx) {
  if (_bashExe) return _bashExe;
  const folder = _pcFolder(ctx);
  if (!folder) return null;
  const probe = "$f=@('C:\\Program Files\\Git\\bin\\bash.exe','C:\\Program Files (x86)\\Git\\bin\\bash.exe',($env:LOCALAPPDATA+'\\Programs\\Git\\bin\\bash.exe'))|?{Test-Path -LiteralPath $_}|Select-Object -First 1;"
    + "if(!$f){$f=where.exe bash.exe 2>$null|?{$_ -notmatch 'System32'}|Select-Object -First 1}"
    + "if($f){$f}else{'NO_BASH'}";
  const d = await _desktopCall('exec', { command: probe, root: folder, timeout: 15, id: 'bash_' + Math.random().toString(36).slice(2), turn: _turnOf(ctx) }, ctx, { timeoutMs: 15 * 1000 + DESKTOP_SLACK * 1000 });
  if (!d.ok) return null;
  const out = String((d.value && d.value.stdout) || '').trim();
  if (!out || out === 'NO_BASH') return null;
  _bashExe = out.split('\n')[0].trim();
  return _bashExe;
}
async function tool_bash(args, ctx) {
  if (!(ctx && ctx._desktop)) return { result: 'Error: there is no bash tool here — it exists only in the sandpie desktop app. Use run_walios.' };
  const a = args || {};
  const script = a.command != null ? a.command : a.script;
  if (!script || !String(script).trim()) return { result: 'Error: "command" is required — pass the bash script as the "command" argument.' };
  if (a.apps === true || a.apps === 'true') return { result: 'Error: bash has no apps:true — the Office proxies ($word, $excel, …) are shell (PowerShell) variables. Call shell with apps:true instead.' };
  // CRLF would reach bash as \r in every line ("$'\r': command not found"): normalize.
  const s = String(script).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // Desktop 0.11.26+: the bridge runs the bash SHIPPED with the app — natively, inside
  // the folder fence, exactly like shell's PowerShell. No Git for Windows needed.
  if (ctx._desktop.bash || (ctx._desktop.bash === undefined && await _infoBash(ctx)))
    return _tool_shell_pc({ command: s, cwd: a.cwd, timeout: a.timeout, shell: 'bash', tool: 'bash' }, ctx);
  // Older desktop app: fall back to the machine's own Git Bash through the PowerShell
  // exec bridge. There bash cannot run inside the fence (msys2 at low integrity), so it
  // always runs unfenced: the bridge asks the user once per folder, and the command line
  // is identical on every call, so one "don't ask again" covers all later calls.
  const exe = await _findBash(ctx);
  if (!exe) return { result: 'Error: no bash is available. Update the sandpie desktop app — from 0.11.26 it ships its own bash — or install Git for Windows (https://git-scm.com/download/win) and retry.' };
  const r = await _tool_shell_pc({ command: "& '" + String(exe).replace(/'/g, "''") + "' --noprofile --norc -s", stdin: s, cwd: a.cwd, timeout: a.timeout, unfenced: true }, ctx);
  if (r && typeof r.result === 'string' && /NtCreateDirectoryObject[^\r\n]*0xC0000022/.test(r.result)) {
    r.result += nl + '[bash could not start: the msys2 runtime was refused access to its shared object (0xC0000022). Update the sandpie desktop app — 0.11.26 ships its own bash, which does not depend on this PC\'s Git install.]';
  }
  return r;
}
// Does the installed desktop bridge run the bundled bash natively? (info().bash, 0.11.26+)
async function _infoBash(ctx) {
  try { const i = await _desktopCall('info', {}, ctx, {}); return !!(i && i.ok && i.value && i.value.bash); }
  catch (_) { return false; }
}



// screen, desktop app (Windows) only: the user's screen, mouse and keyboard through the
// bridge (desktop/bridge.js screenAct). The bridge asks the user before the first use in a
// conversation, so a call may wait minutes for that answer.
async function tool_screen(args, ctx) {
  if (!(ctx && ctx._desktop)) return { result: 'Error: there is no screen tool here — it exists only in the sandpie desktop app.' };
  const folder = _pcFolder(ctx);
  if (!folder) return { result: 'Error: this conversation has no folder on this PC' + _noFolderWhy(ctx) + ', so screen control is not available. Tell the user why; they can choose a folder on this PC with the folder chip under the message box (the folder name next to the timer).' };
  const describe = args && args.action === 'describe';
  const d = await _desktopCall('screen', Object.assign({}, args || {}, describe ? { action: 'screenshot' } : {}, { root: folder, turn: _turnOf(ctx) }), ctx, { timeoutMs: 11 * 60 * 1000 });
  if (!d.ok) {
    if (d.code === 'ABORTED') return { result: 'Error: aborted (turn stopped).' };
    if (d.code === 'EINVAL' && /unknown desktop method/.test(d.error)) return { result: 'Error: this desktop app version has no screen control yet; it updates itself at the next start.' };
    return { result: _desktopErr(d) };
  }
  const v = d.value || {};
  let text = '';
  if (v.windows) text = 'Open windows, top first (hwnd · process · title · monitor):\n' + v.windows.map((w) => `${w.hwnd} · ${w.process} · ${w.title}${w.monitor != null ? ' · monitor ' + w.monitor : ''}${w.foreground ? '  [foreground]' : ''}${w.minimized ? '  [minimized]' : ''}`).join('\n');
  else if (v.monitors) text = 'Monitors:\n' + v.monitors.map((m) => `${m.index}${m.primary ? ' (primary)' : ''}: ${m.w}×${m.h}`).join('\n');
  else if (v.elements) text = `Controls of "${v.window}" (centre x,y in the last screenshot's pixels):\n` + (v.elements.map((e) => `${e.type} "${e.name}" @ ${e.x},${e.y}${e.enabled === false ? ' (disabled)' : ''}`).join('\n') || '(none found)') + (v.truncated ? '\n…(more not listed)' : '');
  if (!v.shot) return { result: text || 'Done.' };
  const s = v.shot;
  const vis = ctx._agentConfig && ctx._agentConfig.vision;
  const blind = !!(vis && !vis.canSee);
  if (describe) {
    const q = typeof args.question === 'string' && args.question.trim() ? '\n\nWhat the assistant needs to know: ' + args.question.trim().slice(0, 1000) : '';
    const cap = await _captionImage(s.image, ctx, '', "This is a screenshot of one monitor of the user's Windows PC. You are the eyes of an assistant that works in this computer's apps but cannot see. Say which apps and windows are visible and which one is in front, what each shows (open dialogs, selected items, pictures, icons and their meaning, error messages), and anything that blocks or changes what the next click would do. Transcribe important text verbatim. Say where things are (top left, centre of the right half…). Be factual and brief." + q);
    return { result: `Monitor ${s.monitor} of ${s.monitors}${s.window ? ', top window "' + s.window + '"' : ''} (described by a vision model):\n\n` + cap };
  }
  // s.mouse === false: the default, accessibility only (no ">>> mouse"); an older bridge sends
  // no flag and always may use the mouse.
  const noMouse = s.mouse === false;
  const doneBy = v.action === 'screenshot' ? '' : `Done: ${v.action} by ${v.how || 'unknown means'}.`;
  if (s.background) {
    // background mode: one window, captured as it is; the user keeps their mouse and focus
    text = (v.action === 'screenshot' ? 'Background screenshot' : doneBy + ' The window now')
      + ` — window "${s.window}" (hwnd ${s.hwnd}, monitor ${s.monitor}), ${s.w}×${s.h}px, ${s.foreground ? 'in front' : 'not in front: it was not brought forward'}${s.restored ? ' (it was minimized: restored behind the other windows)' : ''}.`
      + (noMouse ? ' Act on controls by number: click presses, type sets a field\'s whole text, scroll scrolls — all through accessibility; the mouse and keyboard are off.'
                 : ' Background mode: act on targets — click presses a control through accessibility (no mouse), type sets a field\'s whole text; a touch tap or the real mouse/keyboard only when that is impossible (key always needs the window in front). Screenshot without mode to leave it.');
  } else if (noMouse)
  text = (v.action === 'screenshot' ? 'Screenshot' : doneBy + ' The screen now') + ` — monitor ${s.monitor} of ${s.monitors}, ${s.w}×${s.h}px` + (s.window ? `, front window "${s.window}" (only its controls are numbered)` : '') + '. Act on controls by number (click, type, scroll) through accessibility; the mouse and keyboard are off.';
  else
  text = (v.action === 'screenshot' ? 'Screenshot' : `Done: ${v.action}. The screen now`) + ` — monitor ${s.monitor} of ${s.monitors}, ${s.w}×${s.h}px` + (s.window ? `, top window "${s.window}"` : '') + `; the mouse is at ${s.cursor.x},${s.cursor.y}.`;
  if (v.focused) text += v.focused.foreground ? ` "${v.focused.title}" is now in front (monitor ${v.focused.monitor}).` : ` Windows did not bring "${v.focused.title}" to the front (it is on monitor ${v.focused.monitor}); look below, or click its taskbar button.`;
  // A desktop app older than the targets (no s.targets at all): the only eyes are the vision model.
  if (blind && !Array.isArray(s.targets)) {
    const cap = await _captionImage(s.image, ctx, "a screenshot of the user's Windows desktop");
    return { result: text + ' Give x,y in this screenshot\'s pixels (1366 wide); this desktop app version has no numbered targets yet (it updates itself at the next start).\n\n(described by a vision model — this model cannot see images):\n\n' + cap };
  }
  const targets = s.targets || [];
  text += '\n\nTargets (act with target:N; centre x,y):\n' + (targets.map((t) => `[${t.id}] ${t.type} "${t.name}" @ ${t.x},${t.y}${t.enabled === false ? ' (disabled)' : ''}`).join('\n') || '(none found)');
  if (s.ocrError) text += '\n(text on screen could not be read: ' + s.ocrError + ')';
  if (blind) {
    if (s.map && s.map.length) text += `\n\nLayout map (you cannot see the image: brightness contrast drawn with " .:-=+*#%@", screen text written where it is; one character = ${s.cell.w}×${s.cell.h}px, so column c, row r ≈ x ${s.cell.w}·c, y ${s.cell.h}·r):\n` + s.map.join('\n');
    text += '\n\nFor pictures or icons without text, action "describe" asks a vision model.';
    return { result: text };
  }
  return { result: text + (noMouse ? '' : '\n\nThe image shows the mouse as a red crosshair.'), image: { path: 'screen.jpg', dataUrl: s.image } };
}

// ── walios headless tool ────────────────────────────────────────────────────
// Runs a shell script inside the WALI wasm-OS (the /walios/ app's syscall-host
// worker, same origin). No terminal: busybox ash -c <script>, pty:false. The
// script arrives in BLOB form (<|walios|>…<|end_walios|>) parsed by
// parseWaliosBlobCalls — never JSON-escaped by the model. /root is the FULL
// origin OPFS root (same namespace as the app's /files) — persistent across
// calls, and rm there deletes real workspace files. Networking goes through
// the WISP relay (wss://<host>/wisp): wget/nc/ssh/ping work.
const WALIOS_BASE = '/walios/';
// The backend definition is SHARED with /walios/terminal.html so the interactive terminal
// always runs the same CPython, package bundles and env as run_python does. Classic script,
// assigns self.WALIOS_BACKEND — this is a classic Worker and cannot use `import`.
importScripts('/modules/walios-backend.js?v=104-noidx');
importScripts('/modules/routine-schedule.js?v=1');   // write_routine validates schedules with the scheduler's parser
importScripts('/modules/ask-normalize.js?v=1');      // tool_ask cleans the model's questions the same way the page does
// Secrets: the shared scanner, then this worker's side (substitution before a tool
// runs, scrubbing after, the secrets tool). The page sends the vault: secrets-config.
importScripts('/modules/secrets-scan.js?v=11');
importScripts('/modules/secrets-worker.js?v=11');
const WB = self.WALIOS_BACKEND;
const WALIOS_BB = WB.BUSYBOX;   // one busybox for every host; the version (and what changed) lives in walios-backend.js
const WALIOS_WORKER_V = WB.WORKER_V;
// The program set is WB.manifest, shared with the terminal; this host adds nothing (the
// terminal adds only its page-side cc bridge). It used to list lua/ssh/make here while
// the terminal listed those plus qjs, which is how qjs exited 127 from this tool.
const WALIOS_MANIFEST = WB.manifest(WALIOS_BB);
// One kernel PER CONVERSATION (keyed by ctx.agentId; '' for a bare call), each with its own
// OPFS bridge and its own run queue. There used to be ONE kernel and ONE queue for the whole
// worker: two chats using git at the same time took turns -- one conversation's 2-minute
// clone parked the other's `git status` behind it until it timed out, and a timeout kill
// threw away the shared kernel, so the innocent conversation's next call paid a cold boot
// and re-faulted every directory. Runs within one conversation still serialise (they share
// /root state); runs of different conversations proceed in parallel, and a kill only ever
// costs the conversation that timed out. Idle kernels are reaped (see _waliosReap).
// Session JWT for guest-side HTTP (gasn2cloud proxy etc.). The walios guest has
// NO browser cookie jar: its urllib/requests go out as real TCP through the WISP
// relay, so a same-origin cookie never rides along and every /api call 401s.
// The host mints the session JWT (cookie-authed /auth/token, same re-mint the
// tools use) and injects it as an env var at kernel boot; skills read
// os.environ["SANDPIE_TOKEN"] and send Authorization: Bearer. 8h sliding TTL,
// kernel reaped after 10 min idle. That reap is the refresh path — but a BUSY
// conversation never idles, so its kernel (and its boot-time token) can live
// past the 8h TTL while the page's cookie is still perfectly alive: every guest
// /api call then 401s for the whole kernel life (fgarriga 2026-11-04, and again
// 2026-11-17: a tab left open overnight reused Monday's token on Tuesday). So the
// cached JWT is checked against its own exp before every run and re-minted when
// less than an hour is left: a run (≤300 s) can never outlive the token it got.
// /auth/token re-mints from the session cookie, or — once the 8h session has
// lapsed — from the 30-day refresh cookie, so a user with a live refresh token
// never sees a 401. Re-mints are rare (~1 per 7 h per tab: /auth/token rotates
// the refresh cookie) and single-flight (parallel conversations share one fetch).
// No URL (signed out) or a failed mint keeps the old token: never worse than before.
let _sandpieSessionToken = null, _sandpieMintFlight = null;
const _SANDPIE_TOKEN_MIN_LEFT_MS = 60 * 60 * 1000;
function _jwtClaims(t) {
  try {
    const p = String(t || '').split('.');
    if (p.length !== 3) return null;
    const c = JSON.parse(atob(p[1].replace(/-/g, '+').replace(/_/g, '/')));
    return (c && typeof c === 'object') ? c : null;
  } catch (_) { return null; }
}
// git inside walios commits as the signed-in user (name + email from the session token);
// signed out, walios-backend.js falls back to its placeholder identity.
function _waliosGitUser() {
  const c = _jwtClaims(_sandpieSessionToken);
  return c && c.email ? { name: String(c.name || c.email.split('@')[0]), email: String(c.email) } : null;
}
// A Sandpie session JWT (app.js sessionJwtFor: sub, email, name, org, iat, exp) — not
// a refresh, trial or office token, and not a third-party JWT (those carry iss/aud/scope).
function _isSandpieSessionJwt(t) {
  const c = _jwtClaims(t);
  return !!(c && c.sub && c.email && c.exp && !c.typ && !c.trial && !c.office && !c.iss && !c.aud && !c.scope);
}
async function _sandpieMintToken(ctx, force) {
  const c = _jwtClaims(_sandpieSessionToken);
  if (!force && c && c.exp && c.exp * 1000 - Date.now() > _SANDPIE_TOKEN_MIN_LEFT_MS) return _sandpieSessionToken;
  const url = ctx && (ctx._sandpieTokenUrl || ctx._authRefreshUrl);
  if (!url) return _sandpieSessionToken;
  if (!_sandpieMintFlight) _sandpieMintFlight = _refreshAuthToken(url).finally(() => { _sandpieMintFlight = null; });
  const t = await _sandpieMintFlight;
  if (t) _sandpieSessionToken = t;
  return _sandpieSessionToken;
}
// A saved secret whose value is THIS user's Sandpie session JWT (the scanner saves the
// bearer it sees in tool output, e.g. TOKEN_1B6C) is a frozen copy of a token that dies
// in 8 h; routines that wrote {{secret:TOKEN_1B6C}} into a script then 401 forever. For
// exec tools, every such copy the run uses (in its arguments or env) is swapped for the
// live token. Same email only; anything else — another user's token, a third-party JWT,
// no live token — is left exactly as it was. Never refuses a run.
const _EXEC_TOKEN_TOOLS = new Set(['shell', 'bash', 'run_walios', 'walios']);
async function _rebindOwnSessionCopies(name, args, ctx) {
  try {
    if (!_EXEC_TOKEN_TOOLS.has(name) || !self.SandpieSecretsWorker) return args;
    const list = (self.SandpieSecretsWorker._state && self.SandpieSecretsWorker._state.list) || [];
    const env = (ctx && ctx._secEnv) || {};
    const blob = JSON.stringify(args) + '\n' + JSON.stringify(env);
    const hit = list.filter(s => s && typeof s.value === 'string' && s.value.length > 40 && blob.includes(s.value) && _isSandpieSessionJwt(s.value));
    if (!hit.length) return args;
    const live = await _sandpieMintToken(ctx);
    const lc = _jwtClaims(live);
    if (!lc || !lc.email) return args;
    const mine = hit.filter(s => String(_jwtClaims(s.value).email).toLowerCase() === String(lc.email).toLowerCase() && s.value !== live);
    if (!mine.length) return args;
    const swap = (str) => { for (const s of mine) if (str.includes(s.value)) str = str.split(s.value).join(live); return str; };
    const map = (v) => typeof v === 'string' ? swap(v) : Array.isArray(v) ? v.map(map)
      : (v && typeof v === 'object') ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)])) : v;
    if (ctx && ctx._secEnv) ctx._secEnv = map(ctx._secEnv);
    return map(args);
  } catch (_) { return args; }
}
const _walios = new Map();          // key -> { key, w, ow, owner, flushResolve, last, busy }
const _waliosQueues = new Map();    // key -> tail of that conversation's run chain
const _waliosKey = (ctx) => (ctx && ctx.agentId != null) ? String(ctx.agentId) : '';
const WALIOS_IDLE_MS = 10 * 60 * 1000;

// The package index: the prebuilt repo (index.json), user-built binaries (pkgcache/)
// and the Alpine catalog, folded the way terminal.html folds them -- WB.pkgIndex is
// the one loader both hosts use. This tool used to read pkgcache alone, so every
// package the UI's "add" button offered was missing here, and the guest had no way
// to ask for one; `apk add` (seeded by WB.pkgBlobs) now asks through the frame
// channel. Cached once per worker lifetime; built-in WALIOS_MANIFEST entries win.
// Ubuntu-style "command not found" hints (bash's command-not-found handler; Alpine and
// busybox ash have none). The agent saw only `sh: pdftotext: not found` and gave up on
// tools that were one `apk add` away (16 conversations, 2026-11-10..17), so a run's
// output gets one line per missing command naming the package that provides it, plus a
// few fixed hints for the commands walios really lacks. Hint only: nothing is installed.
// idx: _waliosPkgIndex() result. Returns the lines to append (may be empty).
const _WALIOS_FIXED_HINTS = [
  [/(?:^|\n)\S*python3?: No module named pip\b/, "pip is a command here: run `pip install NAME` (not `python3 -m pip`); it sets itself up on first use. Pure-Python packages only."],
  [/find: unrecognized: -printf/, 'busybox find has no -printf: `apk add findutils`, then run GNU find as /bin/find (plain `find` stays busybox).'],
];
const _WALIOS_NO_PKG = {
  nohup: 'walios has no nohup: a command started with `&` already keeps running after this call ends.',
  time: 'walios has no time: s=$(date +%s); CMD; echo "$(( $(date +%s) - s ))s"',
  npm: 'walios has no npm (no package for it); node is available.',
  npx: 'walios has no npx (no npm package); node is available.',
};
let _waliosCmdMap = null, _waliosCmdMapIdx = null;
function _waliosCmdToPkg(idx) {
  if (_waliosCmdMap && _waliosCmdMapIdx === idx) return _waliosCmdMap;
  const m = new Map();
  const better = (a, b) => { const t = (n) => /-(utils|tools)$/.test(n) ? 0 : 1; return t(a) - t(b) || a.length - b.length || (a < b ? -1 : 1); };
  const put = (cmd, pkg) => { if (!cmd || !pkg) return; const cur = m.get(cmd); if (!cur || better(pkg, cur) < 0) m.set(cmd, pkg); };
  for (const [n, e] of Object.entries((idx && idx.pk) || {})) {
    if (!e) continue;
    const progs = /^programs: /.test(e.desc || '') ? e.desc.slice(10).split(/\s+/).filter(Boolean) : null;
    if (progs) progs.forEach(p => put(p, n));
    else if (e.kind === 'bin') put(e.cmd || n, n);
  }
  _waliosCmdMap = m; _waliosCmdMapIdx = idx;
  return m;
}
function _waliosNotFoundHints(text, idx) {
  const s = String(text || ''), out = [], seen = new Set();
  // (the agent loop prefixes a result id, "[r12] ", AFTER this runs; accepted anyway)
  const re = /(?:^|\n)(?:\[r\d+\] )?(?:[\w./-]*sh|env|xargs|exec)?:? ?(?:line \d+: |\d+: )?([A-Za-z0-9][\w.+-]{0,63}): (?:command )?not found\b/g;
  let mm;
  while ((mm = re.exec(s)) && out.length < 6) {
    const cmd = mm[1];
    if (seen.has(cmd)) continue; seen.add(cmd);
    const pkg = idx ? _waliosCmdToPkg(idx).get(cmd) : null;
    if (pkg) out.push("Command '" + cmd + "' not found, but can be installed with:\n  apk add " + pkg);
    else if (_WALIOS_NO_PKG[cmd]) out.push(_WALIOS_NO_PKG[cmd]);
  }
  for (const [re2, hint] of _WALIOS_FIXED_HINTS) if (re2.test(s) && !out.includes(hint)) out.push(hint);
  return out;
}
let _waliosPkgIdx = null;
function _waliosPkgIndex() {
  if (!_waliosPkgIdx) {
    _waliosPkgIdx = WB.pkgIndex(WALIOS_BASE, WALIOS_MANIFEST).catch(() => ({ pk: {}, buildOnly: {}, manifest: {}, lazyTars: {}, tsv: '', resolve() { return null; } }));
  }
  return _waliosPkgIdx;
}
// Wire an OPFS bridge worker for dehydrated (cloud-only) files: it lists them
// from the cloud index and downloads on first open, so the shell sees the same
// files the app's sidebar shows instead of an empty directory. Report each
// hydration so the page records a clean sync-state entry (as the file tools do).
// The bridge hydrates cloud-only files on open with the provider config it holds (it
// importScripts the same provider worker module). It used to get the token exactly
// once, when the bridge was created -- and a bridge lives as long as its kernel, across
// token rotations (~4h), so a long session hydrated with a dead token and every
// cloud-only open failed. Now: every config the page pushes is re-posted to every live
// bridge, and a run that starts without one asks the page first (the same first-login
// race _ensureCloud covers for the file tools).
// Lean harness: /root/sandpie is the app's store in folder-scoped kernels (opfs-worker.js
// shareStore). Follows the turn's config (sandpie-harness-nostore); live bridges are told
// when it flips, new ones get it on 'sab'.
let _waliosShareStore = false;
function _waliosSetShareStore(on) {
  on = !!on; if (on === _waliosShareStore) return; _waliosShareStore = on;
  for (const ow of [..._walios.values()].map((k) => k.ow)) { if (ow && ow._opfsBridge) { try { ow.postMessage({ t: 'share-store', on }); } catch (_) {} } }
}
// >>> lean in a Dropbox-folder or PC-folder conversation: /root is that folder (walios-pc-fs.js),
// so /root/sandpie would be <folder>/sandpie and the app would never see the memory, skills and
// routines the model writes there (the bug 63c3ff2b fixed for workspace folders). With
// shareStore on, the folder bridges send sandpie/... here, to the app's own store, as
// opfs-worker.js does. Same fs.* replies as the desktop bridge and _cfFsCall.
function _storeRel(p) {
  const r = String(p || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  return (r === 'sandpie' || r.startsWith('sandpie/')) ? r : null;
}
async function _storeFsCall(method, params, rel, k) {
  const o = (params && params.opts) || {};
  const ENOENT = { ok: false, code: 'ENOENT', error: 'not found' };
  const parts = rel.split('/'), name = parts.pop();
  try {
    if (method === 'fs.stat') {
      try { const f = await _opfsGetFile(rel); return { ok: true, value: { type: 'file', size: f.size, mtime: f.lastModified, path: rel } }; } catch (_) {}
      try { await opfsResolveDir(rel.split('/')); return { ok: true, value: { type: 'dir', size: 0, mtime: 0, path: rel } }; } catch (_) {}
      const idx = await _cloudEntriesUnder(parts.join('/'), false).catch(() => []);
      const hit = idx.find((e) => e.path === rel);
      return hit ? { ok: true, value: { type: hit.kind === 'directory' ? 'dir' : 'file', size: hit.size || 0, mtime: 0, path: rel } } : ENOENT;
    }
    if (method === 'fs.list') {
      const local = (await opfsCollect(rel, { recursive: false, includeDirs: true })) || [];
      const idx = await _cloudEntriesUnder(rel, false).catch(() => []);
      if (!local.length && !idx.length) { try { await opfsResolveDir(rel.split('/')); } catch (_) { return ENOENT; } }
      const seen = new Set(), entries = [];
      for (const e of local) {
        const nm = e.path.split('/').pop(); seen.add(nm);
        let size = 0, mtime = 0; if (e.handle) { try { const fl = await e.handle.getFile(); size = fl.size; mtime = fl.lastModified; } catch (_) {} }
        entries.push({ name: nm, type: e.kind === 'directory' ? 'dir' : 'file', size, mtime });
      }
      for (const e of idx) { const nm = e.path.split('/').pop(); if (!seen.has(nm)) entries.push({ name: nm, type: e.kind === 'directory' ? 'dir' : 'file', size: e.size || 0, mtime: e.cloudMtime ? (Date.parse(e.cloudMtime) || 0) : 0 }); }
      return { ok: true, value: { path: rel, entries } };
    }
    if (method === 'fs.read') {
      let b; try { b = await _readOrHydrate(rel); } catch (_) { return ENOENT; }
      return { ok: true, value: o.encoding === 'base64' ? _b64bytes(b) : new TextDecoder().decode(b) };
    }
    if (method === 'fs.write') {
      const bytes = o.encoding === 'base64' ? _unb64(params.data) : new TextEncoder().encode(String(params.data || ''));
      await opfsWriteBytes(rel, bytes);
      _invalidateFileCache(rel);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [rel] } });
      return { ok: true, value: { path: rel, bytes: bytes.byteLength } };
    }
    if (method === 'fs.trash') {
      if (rel === 'sandpie' || parts.length < 2) return { ok: false, code: 'EPERM', error: "the app's own folders cannot be deleted" };
      // An installed shared app lives on the team hub; this folder only mirrors it. rm deletes
      // it (or a file of it) THERE, for everyone — owner only (sharing.js removeInstalled).
      if (_isSharedPkgPath(rel)) {
        if (rel === 'sandpie/shared-installed') return { ok: false, code: 'EPERM', error: "the app's own folders cannot be deleted" };
        const p = await _pageCall('shared-remove-request', { paths: [rel] }, 60000);
        const r = p && Array.isArray(p.results) && p.results[0];
        if (r && r.ok) return { ok: true, value: { path: rel } };
        const why = (r && r.error) || 'the app page did not answer; nothing was deleted';
        if (k && !(r && r.code === 'ENOENT')) _waliosNote(k, 'walios: cannot delete /' + rel + ' - ' + why);
        return { ok: false, code: (r && r.code) || 'EIO', error: why };
      }
      const dir = await opfsResolveDir(parts);
      await dir.removeEntry(name, { recursive: true });
      _invalidateFileCache(rel);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'opfs-deleted-by-python', paths: [rel] } });
      return { ok: true, value: { path: rel } };
    }
    if (method === 'fs.mkdir') { await opfsResolveDir(rel.split('/'), true); return { ok: true, value: { path: rel } }; }
    return { ok: false, code: 'EINVAL', error: 'unsupported ' + method };
  } catch (e) {
    if (e && e.name === 'NotFoundError') return ENOENT;
    return { ok: false, code: 'EIO', error: String((e && e.message) || e) };
  }
}
// The folder bridges' call, with sandpie/ redirected to the store (shareStore), and the folder's
// root listing showing sandpie/ (it lives outside the folder; see opfs-worker.js's .ssh).
async function _folderFsCall(method, params, call, k) {
  const rel = _waliosShareStore ? _storeRel(params && params.path) : null;
  if (rel) return _storeFsCall(method, params, rel, k);
  const res = await call();
  if (_waliosShareStore && method === 'fs.list' && res && res.ok && res.value && Array.isArray(res.value.entries)) {
    const p = String((params && params.path) || '').replace(/^(\.\/)+/, '').replace(/^\/+|\/+$/g, '');
    if ((p === '' || p === '.') && !res.value.entries.some((e) => e && e.name === 'sandpie')) res.value.entries.push({ name: 'sandpie', type: 'dir', size: 0, mtime: 0 });
  }
  return res;
}
// shellfs: a cap on cloud-only files one command may download (opfs-worker.js / walios-pc-fs.js
// answer EDQUOT past it; the kernel says to use dbxsearch). Reset when each run is flushed.
const WALIOS_DL_BUDGET = { files: 200, bytes: 50 * 1024 * 1024 };
let _waliosDlBudget = null;
function _waliosSetDlBudget(b) {
  if (JSON.stringify(b) === JSON.stringify(_waliosDlBudget)) return; _waliosDlBudget = b;
  for (const ow of [..._walios.values()].map((k) => k.ow)) { if (ow && (ow._opfsBridge || ow._cloudBridge)) { try { ow.postMessage({ t: 'dl-budget', budget: b }); } catch (_) {} } }
}
// ls: this host answers 'host-req' cloud-ls (opfs-worker.js lsHost); an older one pushed an index instead.
function _waliosCloudMsg() { return { t: 'cloud', provider: _cloudCfg, dehydrated: _dehydrated, ls: true }; }
function _waliosBroadcastCloud() {
  const msg = _waliosCloudMsg();
  for (const ow of [..._walios.values()].map((k) => k.ow)) { if (ow) { try { ow.postMessage(msg); } catch (_) {} } }
}
async function _waliosFreshCloud(ow) {
  if (!_cloud()) { try { await _ensureCloud(1500); } catch (_) {} }
  if (ow) { try { ow.postMessage(_waliosCloudMsg()); } catch (_) {} }
}
// Notes a bridge raised during a run, appended to that run's result (once each).
function _waliosNote(k, msg) {
  if (!k || !msg) return;
  if (!k.notes) k.notes = [];
  if (!k.notes.includes(msg) && k.notes.length < 6) k.notes.push(msg);
}
function _waliosTakeNotes(k) {
  const n = (k && k.notes) || [];
  if (k) k.notes = [];
  return n.length ? '\n' + n.join('\n') : '';
}
// Bridge rels are workspace-relative; the guest sees them under /root, minus a folder scope.
function _waliosRootRel(rel) { return String(rel || '').replace(/^\/+/, ''); }
// ---- the tab's ONE OPFS bridge -----------------------------------------------
// Every kernel of this worker (each conversation's shell, each warm Python) used to get its own
// opfs-worker, and a sync access handle locks its file against every other worker: whichever
// bridge came second to a file got EBUSY ("OSError: [Errno 5] Input/output error" in Python).
// Now one opfs-worker serves them all, one CHANNEL per kernel (opfs-worker.js, WORKER_V
// bridge4): it reads without locks and shares a single write handle per file, so kernels of
// one tab cannot lock each other out. An _OwChannel stands in for the per-kernel worker the
// rest of this file talks to (postMessage / addEventListener / terminate), so nothing else
// changes: terminate() detaches the channel, releasing what that kernel held.
// One worker serves every channel concurrently only with Atomics.waitAsync; an engine without
// it keeps one bridge per kernel (the same opfs-worker, as its channel 0).
const _owShare = typeof Atomics === 'object' && typeof Atomics.waitAsync === 'function';
let _owWorker = null, _owChSeq = 0;
const _owChans = new Map();                 // ch -> _OwChannel
let _owIdx = { idxVer: undefined };         // the cloud-index version the shared bridge has
let _owOrphan = null;                       // receives what a DETACHED channel still reports (see _owGet)
function _owGet() {
  if (_owWorker) return _owWorker;
  const w = new Worker(WALIOS_BASE + 'opfs-worker.js?v=' + WALIOS_WORKER_V);
  _owWorker = w; _owIdx = { idxVer: undefined };
  w.addEventListener('message', (ev) => {
    const d = ev.data; if (!d || d.ch === undefined) return;
    const f = _owChans.get(d.ch);
    if (f) f._emit(ev);
    // A channel's kernel is gone but its bridge still reports: a private copy saved after the
    // run (its 'opfs-changed' must still reach the sync ledger, or the file is an orphan to
    // the sync and deleted). Handled like any bridge message, with no run owner.
    else if (_owOrphan) _owOrphan._emit(ev);
  });
  w.addEventListener('error', (e) => { try { console.error('[walios] shared OPFS bridge error', e && e.message); } catch (_) {} });
  if (!_owOrphan) { _owOrphan = new _OwChannel(true); _waliosWireOpfs(_owOrphan, { owner: null, flushResolve: null }); }
  return w;
}
class _OwChannel {
  constructor(orphan) { this.ch = orphan ? -1 : ++_owChSeq; this._l = []; this._opfsBridge = true; this.shared = true; this.dead = false; if (!orphan) _owChans.set(this.ch, this); }
  addEventListener(t, fn) { if (t === 'message') this._l.push(fn); }
  _emit(ev) { for (const fn of this._l) { try { fn(ev); } catch (e) { try { console.error('[walios] bridge message handler', e); } catch (_) {} } } }
  postMessage(m, tr) { if (this.dead) return; _owGet().postMessage(Object.assign({}, m, { ch: this.ch }), tr || []); }
  terminate() {
    if (this.dead) return;
    this.dead = true; _owChans.delete(this.ch);
    if (_owWorker && this.ch > 0) { try { _owWorker.postMessage({ t: 'detach', ch: this.ch }); } catch (_) {} }
  }
}
// The shared bridge itself stopped answering (a kernel saw no pickup for 20s). Its channels all
// live in that one worker, so it is replaced: every kernel on it is marked sick (each is
// retired after its current run and boots on a fresh channel of the new bridge).
function _owRestart(why) {
  const w = _owWorker; if (!w) return;
  _owWorker = null;
  try { console.error('[walios] replacing the shared OPFS bridge:', why); } catch (_) {}
  for (const f of [..._owChans.values()]) {
    f.dead = true; _owChans.delete(f.ch);
    if (f.holder) f.holder.sick = f.holder.sick || { phase: 'the shared file bridge was replaced', rel: '', ms: 0 };
  }
  try { w.terminate(); } catch (_) {}
}
// The KERNEL gave up on its OPFS bridge (no pickup in 20s: wali-worker.js opfsDead). That is
// permanent for the kernel -- every /root access answers EIO -- so it is sick exactly like a
// bridge that reported 'stuck': retired after this run, replaced before the next. A shared
// bridge that never picks up is dead for every kernel on it: replace it (_owRestart).
function _waliosBridgeDead(holder, d) {
  if (!holder) return;
  holder.sick = holder.sick || { phase: 'the file bridge never picked up a request', rel: '', ms: (d && d.ms) || 0 };
  _waliosNote(holder, 'walios: the workspace file bridge did not answer (' + Math.round(((d && d.ms) || 0) / 1000) + 's) - /root answered EIO; a fresh shell/interpreter replaces it automatically - retry the file operation.');
  if (holder.ow && holder.ow.shared && !holder.ow.dead) _owRestart('a kernel saw no answer for ' + Math.round(((d && d.ms) || 0) / 1000) + 's');
}
let _waliosDebugStall = null;
// The page's cloud index, forwarded to a kernel's or interpreter's OPFS bridge so it never has
// to read IndexedDB for it (opfs-worker.js pushedIdx). Versioned: a bridge is sent the index
// The team hub's installed-app files for the OPFS bridge (opfs-worker.js setShared): there,
// /root/sandpie/shared-installed lists exactly these. Sent at every run start, fresh from the
// page (the hub listing is the only truth); no answer keeps what the bridge had.
async function _waliosSendShared(holder) {
  const ow = holder && holder.ow;
  if (!ow || !ow._opfsBridge || ow.dead) return;
  const p = await _pageCall('shared-index-request', {}, 12000);
  if (!p || !Array.isArray(p.files)) return;
  try { ow.postMessage({ t: 'shared-index', files: p.files }); } catch (_) {}
}
function _waliosWireOpfs(ow, k) {
  k = k || { owner: null, flushResolve: null };   // the REPL's bridge: no run owner
  try { ow.postMessage(_waliosCloudMsg()); } catch (_) {}
  if (_waliosDebugStall) { try { ow.postMessage(_waliosDebugStall); } catch (_) {} }
  ow.addEventListener('message', (ev) => {
    const d = ev.data; if (!d) return;
    if (d.t === 'hydrated' && d.rel) { _hydratedSet.add(d.rel); _reportHydrated(d.rel); return; }
    // The bridge asks for what only the page can do: fetch a shared app's file from the team
    // hub, or delete one there (opfs-worker.js askHost).
    if (d.t === 'host-req') {
      (async () => {
        let payload = null;
        try {
          if (d.kind === 'hydrate') payload = { ok: await _pageHydrate(String(d.rel || '')) };
          else if (d.kind === 'cloud-ls') {   // a cloud folder's listing (opfs-worker.js lsDir)
            try { payload = { ok: true, list: await _cloudLs(String(d.rel || ''), !!d.recursive) }; }
            catch (e) { payload = { ok: false, error: String((e && e.message) || e) }; }
          }
          else if (d.kind === 'shared-remove') {
            payload = await _pageCall('shared-remove-request', { paths: [String(d.rel || '')] }, 60000);
            const r = payload && Array.isArray(payload.results) && payload.results[0];
            if (!r || (!r.ok && r.code !== 'ENOENT')) _waliosNote(k, 'walios: cannot delete /' + d.rel + ' - ' + ((r && r.error) || 'the app page did not answer; nothing was deleted'));
          }
        } catch (_) {}
        try { ow.postMessage({ t: 'host-res', id: d.id, payload }); } catch (_) {}
      })();
      return;
    }
    // /root IS the app's OPFS workspace, and the sync provider deletes any local file with no
    // sync-ledger entry as an orphan. A walios() script writing there was invisible to
    // the ledger, so its work — a `git clone`, say — was deleted by the next sync, the
    // same way the terminal's was before it started reporting. Reuse the page relays
    // the tools already use (this worker has no localStorage to mark with):
    //   sw-opfs-changed        -> the sync provider marks dirty (kept, then uploaded)
    //   opfs-deleted-by-python -> the delete handshake (remote delete + index trim)
    // A 'flushed' ack means the OPFS worker has posted every pending change batch;
    // the run may now resolve knowing its writes are recorded under its own owner.
    if (d.t === 'flushed') { const r = k.flushResolve; k.flushResolve = null; if (r) r(); return; }
    // Bridge health (opfs-worker.js 'bounded, never-hanging service'). 'stuck' = a request
    // stalled past its budget: the bridge answered EIO and is poisoned, so this kernel or
    // interpreter is SICK and is replaced by a fresh pair before/after the current run
    // (_waliosSick). 'note' = it degraded (no cloud list, no modes) and the model should be told.
    if (d.t === 'stuck') {
      k.sick = d;
      _waliosNote(k, 'walios: the workspace file bridge stalled (' + d.phase + (d.rel ? ' on ' + _waliosRootRel(d.rel) : '') + ', ' + Math.round(d.ms / 1000)
        + 's) and was answered with EIO; a fresh shell/interpreter replaces it automatically - retry the file operation.');
      try { console.error('[walios] bridge stalled', d); } catch (_) {}
      return;
    }
    if (d.t === 'note') { _waliosNote(k, d.msg); return; }
    if (d.t === 'slow') { try { console.warn('[walios] slow bridge request', d); } catch (_) {} return; }
    // owner = the agentId of the conversation this kernel belongs to, so these writes
    // surface as THIS conversation's touched-file cards (same owner-routing the pyodide
    // pool uses). A kernel serves one conversation, so the owner is unambiguous; the
    // flush-on-exit guarantees a late batch never lands after the run has resolved.
    if (d.t === 'opfs-changed' && Array.isArray(d.rels) && d.rels.length) {
      if (k.onChanged) { try { k.onChanged(d.rels); } catch (_) {} }
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: d.rels, owner: k.owner } }); } catch (_) {}
      return;
    }
    if (d.t === 'opfs-removed' && Array.isArray(d.rels) && d.rels.length) {
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'opfs-deleted-by-python', paths: d.rels, owner: k.owner } }); } catch (_) {}
      return;
    }
  });
  return ow;
}
// Ask the bridge to post its pending change batch and wait (bounded) for the ack. Used
// before the tool resolves AND before a kernel is dropped: a run killed on timeout used to
// lose its last unreported writes, and the sync provider deletes any local file with no ledger
// entry as an orphan -- so a `git clone` that ran a little too long had part of its .git
// swept away by the next sync, and the repo read as corrupt ("bad object HEAD") after.
// The /root bridge for a kernel or interpreter. scope '' = the whole workspace,
// "projects/x" = that workspace folder (OPFS bridge with a scope), "pc:<path>" = the
// conversation's folder on this PC (desktop app): walios-pc-fs.js, whose every call the
// desktop bridge pins to that folder.
const _waliosScope = (ctx) => _pcFolder(ctx) ? 'pc:' + _pcFolder(ctx) : _cfFolder(ctx) ? _cfRef(_cfFolder(ctx)) : (_wsFolder(ctx) || '');
// `port`: no SharedArrayBuffer on this page (no cross-origin isolation): the kernel runs
// its in-process engine and the bridge answers over this MessagePort instead of a SAB.
// PC and cloud folders go through walios-pc-fs.js, which answers over the port too (its
// servePort), so a Dropbox-folder conversation has a /root on the Android app as well.
function _waliosBridge(scope, k, sab, port) {
  // A cloud folder: the same bridge as a PC folder (walios-pc-fs.js speaks fs.* calls with
  // folder-relative paths), answered against the cloud by _cfFsCall — /root IS the cloud folder.
  const cm = /^cloud:(home|team):(\/.*)$/.exec(scope);
  if (cm) {
    const cf = { team: cm[1] === 'team', path: cm[2] };
    const ow = new Worker('/modules/walios-pc-fs.js?v=7');
    ow.addEventListener('message', async (ev) => {
      const d = ev.data; if (!d) return;
      if (d.t === 'flushed') { const r = k.flushResolve; k.flushResolve = null; if (r) r(); return; }
      if (d.t !== 'pc') return;
      const res = await _folderFsCall(d.method, d.params || {}, () => _cfFsCall(cf, d.method, d.params || {}, k), k);
      try { ow.postMessage({ t: 'pc-result', id: d.id, payload: res }); } catch (_) {}
    });
    ow._cloudBridge = true;   // the shellfs download budget applies (a PC folder's files are local)
    if (port) ow.postMessage({ t: 'sab', port, dlBudget: _waliosDlBudget }, [port]); else ow.postMessage({ t: 'sab', sab, dlBudget: _waliosDlBudget });
    return ow;
  }
  if (scope.startsWith('pc:')) {
    const folder = scope.slice(3);
    const ow = new Worker('/modules/walios-pc-fs.js?v=7');
    ow.addEventListener('message', async (ev) => {
      const d = ev.data; if (!d) return;
      if (d.t === 'flushed') { const r = k.flushResolve; k.flushResolve = null; if (r) r(); return; }
      if (d.t !== 'pc') return;
      // The folder comes from here, never from the guest side.
      const p = d.params || {};
      // In a run's session (_pcSession) the call acts in the folder's view: no copy-back of its own.
      const params = Object.assign({}, p, { opts: Object.assign({}, p.opts || {}, { root: folder, tool: 'walios', label: p.path || '', turn: k.turn || null }, k.pcSession ? { session: k.pcSession } : {}) });
      const res = await _folderFsCall(d.method, p, () => _desktopCall(d.method, params, null, { timeoutMs: 120000 }), k);
      if (res && res.ok && res.value && res.value.path && !_storeRel(res.value.path) && (d.method === 'fs.write' || d.method === 'fs.trash')) _ftLoc(k, _pcLoc(res.value.path), d.method === 'fs.trash');
      try { ow.postMessage({ t: 'pc-result', id: d.id, payload: res }); } catch (_) {}
    });
    if (port) ow.postMessage({ t: 'sab', port }, [port]); else ow.postMessage({ t: 'sab', sab });
    return ow;
  }
  // The tab's shared bridge (one channel per kernel), or -- without Atomics.waitAsync -- a
  // bridge of its own, as before.
  const ow = _owShare ? new _OwChannel() : new Worker(WALIOS_BASE + 'opfs-worker.js?v=' + WALIOS_WORKER_V);
  ow._opfsBridge = true;   // speaks the opfs-worker protocol (cloud-index pushes); the PC/cloud-folder bridges do not
  ow.holder = k;
  _waliosWireOpfs(ow, k);
  if (port) ow.postMessage({ t: 'sab', port, scope, shareStore: _waliosShareStore, dlBudget: _waliosDlBudget }, [port]);
  else ow.postMessage({ t: 'sab', sab, scope, shareStore: _waliosShareStore, dlBudget: _waliosDlBudget });
  return ow;
}
// The two bridges a kernel gets: SABs on an isolated page, MessageChannels otherwise
// (the kernel then runs every process in-process with JSPI; wali-worker.js INPROC).
// Returns { ow, wisp } -- either may be null (no OPFS here, no sockets here).
// The desktop app's local WISP relay (config.wispUrl), or null. Per PC, not per conversation:
// kernels started after a turn that carried it use it.
let _localWispUrl = null;
function _waliosWireBridges(w, scope, k) {
  const r = { ow: null, wisp: null };
  const sabs = false;   // the kernel takes message-port bridges only (walios JSPI-only, 2026-12-13); this frozen copy serves the pjdfstest harness
  try {   // OPFS bridge: persistent /root home. Optional.
    if (sabs) { const sab = new SharedArrayBuffer(32 + (1 << 20)); r.ow = _waliosBridge(scope, k, sab); w.postMessage({ t: 'opfs-sab', sab }); }
    else { const ch = new MessageChannel(); r.ow = _waliosBridge(scope, k, null, ch.port2); w.postMessage({ t: 'opfs-port', port: ch.port1 }, [ch.port1]); }
  } catch (_) { /* RAM-only VFS */ }
  try {   // WISP bridge: real TCP/UDP via the relay. Optional.
    // Desktop app: its relay on this PC (desktop/local-wisp.js, from the turn config), so a
    // guest's downloads never cross sandpie-server. Otherwise this origin's /wisp.
    // A connection the local relay cannot open (a proxy that wants a login, one that decrypts
    // HTTPS) is opened again through the server's relay: fallback (wisp-worker.js FALLBACK).
    const server = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/wisp';
    const url = _localWispUrl || server, fallback = _localWispUrl ? server : null;
    const ww = new Worker(WALIOS_BASE + 'wisp-worker.js?v=5');
    if (sabs) { const sab = new SharedArrayBuffer(32 + 65536); ww.postMessage({ t: 'sab', sab, url, fallback }); w.postMessage({ t: 'wisp-sab', sab }); }
    else { const ch = new MessageChannel(); ww.postMessage({ t: 'sab', port: ch.port2, url, fallback }, [ch.port2]); w.postMessage({ t: 'wisp-port', port: ch.port1 }, [ch.port1]); }
    r.wisp = ww;
  } catch (_) { /* no sockets */ }
  return r;
}
// A run in a PC folder as ONE sandbox session (one copy-back): the bridge begins the folder's shadow once,
// the run's file calls carry the session (no begin … end of their own: those cost 0.5-0.7 s
// EACH, so git in /root ran out of time — tuazwppe-2026-10-27), and it ends after the run's
// last write-back. Nested / concurrent runs on one bridge share the session. No session
// (an older desktop app, a folder without its shadow): the calls go one by one, as before.
// Live sessions by folder (lowercased root -> session id). While a walios run holds a PC
// folder's session, its writes sit in the folder's VIEW until the session ends, so every read
// of that folder -- the worker's (soffice, file reads) and the page's (look, page, screenshot,
// through opfs.located) -- must go through the same session, or it sees the folder as it was
// before the run (desktop lean e2e: `cat > p.html && look p.html` -> ENOENT, 2026-11-10).
// Keyed by folder AND by the run's owner (agent id): two chats' walios runs in one folder each
// hold their own session, and a read goes through the reading chat's own session only. Keyed by
// folder alone, chat A's reads went through chat B's session (saw B's unwritten files, missed
// its own) (audit W3). The page gets the chat id too (opfs.located reads by chat).
const _pcLive = new Map();   // root lower + '|' + agentId → session id
const _pcRootKey = (root) => String(root || '').replace(/[\\/]+$/, '').toLowerCase();
function _pcLiveSet(root, id, owner, conv) {
  const k = _pcRootKey(root) + '|' + (owner == null ? '' : owner);
  if (id) _pcLive.set(k, id); else _pcLive.delete(k);
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'pc-session', root: _pcRootKey(root), conv: conv || null, session: id || null } }); } catch (_) {}
}
async function _pcSession(k, scope, tool, label, fn, ctx) {
  if (!k || !String(scope || '').startsWith('pc:')) return fn();
  const owner = ctx && ctx.agentId != null ? ctx.agentId : null, conv = (ctx && ctx._conversation_file_name) || null;
  k.pcRefs = (k.pcRefs || 0) + 1;
  if (k.pcRefs === 1) {
    const b = await _desktopCall('fs.sessionBegin', { root: scope.slice(3), tool, label: String(label || '').slice(0, 160), turn: k.turn || null }, null, { timeoutMs: 150000 });
    k.pcSession = (b && b.ok && b.value && b.value.session) || null;
    if (k.pcSession) { k.pcOwner = owner; k.pcConv = conv; _pcLiveSet(scope.slice(3), k.pcSession, owner, conv); }
  }
  try { return await fn(); }
  finally {
    if (--k.pcRefs === 0 && k.pcSession) {
      // The run's open files are written back first (inside the session), then it ends.
      await _waliosFlush(k, 15000);
      const id = k.pcSession; k.pcSession = null;
      _pcLiveSet(scope.slice(3), null, k.pcOwner, k.pcConv);
      await _desktopCall('fs.sessionEnd', { session: id }, null, { timeoutMs: 150000 });
    }
  }
}
function _waliosFlush(k, ms) {
  return new Promise((res) => {
    if (!k || !k.ow) return res();
    let settled = false; const go = () => { if (settled) return; settled = true; res(); };
    k.flushResolve = go;
    try { k.ow.postMessage({ t: 'flush' }); } catch (_) { return go(); }
    setTimeout(go, ms || 600);
  });
}
// Terminate a conversation's kernel and its bridge together. The bridge goes AFTER the
// kernel (nothing can hold a call open against it any more) and after a flush, so its
// exclusive OPFS handles close and its last writes are reported. Other kernels are untouched.
async function _waliosDrop(k, flush) {
  if (!k) return;
  if (_walios.get(k.key) === k) _walios.delete(k.key);
  try { k.w.terminate(); } catch (_) {}
  if (flush) await _waliosFlush(k, 400);
  try { if (k.ow) k.ow.terminate(); } catch (_) {}
  k.ow = null; k.flushResolve = null;
}
// ---- per-conversation VM state ----
// A conversation's shell kernel is dropped after WALIOS_IDLE_MS idle, and everything it held
// in RAM went with it: /tmp, a `make install` into /usr/local, /opt, `apk add`ed packages.
// Now the dropped kernel's RAM state is saved (wali-worker.js vm-snapshot: a plain tar of
// those roots + the added packages), gzipped, in this browser's IndexedDB -- local only,
// never synced, invisible to the user -- keyed by the kernel key (conversation + folder).
// The conversation's next kernel boots with it as an extra tar, so the VM carries on.
// Saved only on the idle drop; a kernel killed for another reason (stopped turn, stalled
// bridge) keeps whatever was saved before. One entry per conversation, 64MB cap, entries
// older than 14 days pruned on each save.
const VM_STATELESS = /iP(hone|od|ad)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);   // iOS stateless mode (2026-11-29, user-approved): never restore saved VM state
const VM_DB = 'walios-vm', VM_STORE = 'snap', VM_MAX = 64 << 20, VM_TTL = 14 * 86400000;
const _vmSaving = new Map();   // kernel key -> the save in flight (a new kernel waits for it)
function _vmDb() {
  return new Promise((res) => {
    let r; try { r = indexedDB.open(VM_DB, 1); } catch (_) { return res(null); }
    const t = setTimeout(() => res(null), 5000);
    r.onupgradeneeded = () => { try { r.result.createObjectStore(VM_STORE); } catch (_) {} };
    r.onsuccess = () => { clearTimeout(t); res(r.result); };
    r.onerror = () => { clearTimeout(t); res(null); };
  });
}
async function _vmTx(mode, fn) {
  const db = await _vmDb(); if (!db) return null;
  try {
    return await new Promise((res) => {
      const tx = db.transaction(VM_STORE, mode), st = tx.objectStore(VM_STORE);
      const out = fn(st);
      tx.oncomplete = () => res(out && 'result' in out ? out.result : true);
      tx.onerror = tx.onabort = () => res(null);
    });
  } finally { try { db.close(); } catch (_) {} }
}
async function _waliosVmSave(k) {
  if (!k || !k.w) return;
  const snap = await new Promise((res) => {
    const id = Math.random().toString(36).slice(2);
    const t = setTimeout(() => { k.w.removeEventListener('message', h); res(null); }, 5000);
    const h = (ev) => { const m = ev.data; if (m && m.t === 'vm-snapshot' && m.id === id) { clearTimeout(t); k.w.removeEventListener('message', h); res(m); } };
    k.w.addEventListener('message', h);
    try { k.w.postMessage({ t: 'vm-snapshot', id, max: VM_MAX }); } catch (_) { clearTimeout(t); res(null); }
  });
  if (!snap || snap.error || snap.tooBig) return;
  if (!snap.files && !(snap.pkgs && snap.pkgs.length)) { await _vmTx('readwrite', (st) => st.delete(k.key)); return; }
  const gz = new Uint8Array(await new Response(new Blob([snap.buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const now = Date.now();
  await _vmTx('readwrite', (st) => {
    st.put({ gz, pkgs: snap.pkgs || [], files: snap.files, bytes: snap.bytes, at: now }, k.key);
    const cur = st.openCursor();
    cur.onsuccess = () => { const c = cur.result; if (!c) return; if (c.value && now - c.value.at > VM_TTL) c.delete(); c.continue(); };
  });
}
// The saved state for this kernel key, as run-message options ({tars, manifest, lazyTars}),
// or null. Waits for a save of the same key still in flight.
async function _waliosVmRestore(key) { if (VM_STATELESS) return null;   // stateless: no saved-VM restore on iPhone
  const pending = _vmSaving.get(key); if (pending) { try { await pending; } catch (_) {} }
  const v = await _vmTx('readonly', (st) => st.get(key));
  if (!v || !v.gz) return null;
  const url = URL.createObjectURL(new Blob([v.gz], { type: 'application/gzip' }));
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 120000);
  const manifest = {}, lazyTars = {};
  for (const p of v.pkgs || []) { if (p && p.name && p.url) { manifest[p.name] = p.url; if (Array.isArray(p.tars) && p.tars.length) lazyTars[p.url] = p.tars; if (p.lazyTars) Object.assign(lazyTars, p.lazyTars); } }
  return { tars: [[url, '/']], manifest, lazyTars, files: v.files, at: v.at };
}
// A conversation that has not used walios for WALIOS_IDLE_MS gives its kernel back (each
// warm kernel keeps busybox, git, python compiled in memory). Its next call boots fresh.
let _waliosReapTimer = null;
// ---- page connections into guest loopback servers (the X display pane) ----
// Which loopback ports have a guest server listening, per live kernel, most recently used
// first. A kernel that does not answer within ms (gone, or wedged) counts as none.
function _waliosListening(k, ms = 1500) {
  return new Promise((resolve) => {
    const id = Math.random(); let done = false;
    const fin = (p) => { if (done) return; done = true; try { k.w.removeEventListener('message', h); } catch (_) {} resolve(p); };
    const h = (ev) => { const d = ev.data; if (d && d.t === 'listening' && d.id === id) fin({ ports: d.ports || [], auto: d.auto || [] }); };
    try { k.w.addEventListener('message', h); k.w.postMessage({ t: 'listening', id }); } catch (_) { fin({ ports: [], auto: [] }); return; }
    setTimeout(() => fin({ ports: [], auto: [] }), ms);
  });
}
async function _waliosListeningAll() {
  const ks = [..._walios.values()].sort((a, b) => b.last - a.last);
  return Promise.all(ks.map(async (k) => ({ k, ...(await _waliosListening(k)) })));
}
// The page's end of a TCP connection to 127.0.0.1:dport in a guest: mp goes to the kernel
// (wali-worker.js 'tcp-open'), which pairs it with the listener's next accept(); the bytes
// then flow page <-> kernel directly. The kernel of agentId's conversation is preferred,
// else the most recently used one with something on that port. k.displays counts open
// connections so the idle reaper leaves a kernel alone while its screen is being watched.
async function _waliosTcpOpen(mp, dport, agentId) {
  if (!mp) return;
  const all = await _waliosListeningAll();
  const pref = agentId != null ? String(agentId) + '|' : null;
  // a running server first; else a kernel that would start one on this connection (autostart)
  const pick = (f) => (pref && all.find((x) => x.k.key.startsWith(pref) && f(x))) || all.find(f);
  const hit = pick((x) => x.ports.includes(dport)) || pick((x) => x.auto.includes(dport));
  if (!hit) {
    try { mp.postMessage({ t: 'refused', why: all.length ? 'nothing in walios is listening on 127.0.0.1:' + dport : 'walios is not running' }); mp.close(); } catch (_) {}
    return; }
  hit.k.displays = (hit.k.displays || 0) + 1;
  try { hit.k.w.postMessage({ t: 'tcp-open', dport, mp }, [mp]); } catch (_) { hit.k.displays--; }
}
// The page asks for Xvfb's framebuffer (see _waliosTcpOpen for the kernel pick): the kernel
// answers with the process's SharedArrayBuffer, base and length -- no pixel copies.
async function _waliosFbufOpen(mp, dport, agentId) {
  if (!mp) return;
  const all = await _waliosListeningAll();
  const pref = agentId != null ? String(agentId) + '|' : null;
  const pick = (f) => (pref && all.find((x) => x.k.key.startsWith(pref) && f(x))) || all.find(f);
  const hit = pick((x) => x.ports.includes(dport)) || pick((x) => x.auto.includes(dport));
  if (!hit) { try { mp.postMessage({ t: 'fbuf', ok: false, why: all.length ? 'no X display in walios' : 'walios is not running' }); mp.close(); } catch (_) {} return; }
  try { hit.k.w.postMessage({ t: 'fbuf-open', mp }, [mp]); } catch (_) {}
}
function _waliosReap(idle = WALIOS_IDLE_MS) {
  const now = Date.now();
  // A kernel whose X server someone is looking at (the display pane holds a connection) is
  // in use even when no command has run for a while.
  for (const k of [..._walios.values()]) if (!k.busy && !(k.displays > 0) && now - k.last >= idle) {
    if (_walios.get(k.key) === k) _walios.delete(k.key);
    const p = (k.sick ? Promise.resolve() : _waliosVmSave(k)).catch(() => {}).then(() => _waliosDrop(k, true));
    _vmSaving.set(k.key, p); p.finally(() => { if (_vmSaving.get(k.key) === p) _vmSaving.delete(k.key); });
  }
  if (!_walios.size && _waliosReapTimer) { clearInterval(_waliosReapTimer); _waliosReapTimer = null; }
  if (!_walios.size) { _pySnaps.clear(); _pySnapBuilding.clear(); _pySnapQueue = []; }   // their memory goes with the last kernel
}
// ---- Python snapshots, one set per tab (wali-worker.js pySnapPick) ----
// A python3 that imports the usual packages starts as a copy of one that already imported
// them. A kernel builds a layer when a run first needs it and the host says so; the finished
// snapshot comes here and goes to every kernel of the tab -- nothing is copied (its memory is a
// SharedArrayBuffer, its side modules are compiled modules). ONE build at a time in the tab
// (each is ~10s of a CPU core, and they are wanted exactly when routines all fire at once);
// the other requests wait in line, and one for a layer that got built meanwhile is answered
// with it. All dropped when the tab's last kernel is reaped, so an idle tab holds none.
// In-process kernels (Android: no SharedArrayBuffer) keep their own snapshots -- handing one
// over would copy it -- so their requests are per kernel ('local') and nothing is broadcast.
const _pySnaps = new Map();          // layer -> snapshot
const _pySnapBuilding = new Map();   // key -> { k, at } (at most one entry); key = layer, or kernel|layer if local
let _pySnapQueue = [];               // [{ k, layer, key, local }] waiting for the builder
const _pySnapKey = (k, layer, local) => (local ? k.key + '|' + layer : layer);
function _pySnapNext() {
  const live = new Set(_walios.values());
  for (const [key, b] of _pySnapBuilding) if (!live.has(b.k) || Date.now() - b.at > 180000) _pySnapBuilding.delete(key);
  while (!_pySnapBuilding.size && _pySnapQueue.length) {
    const { k, layer, key, local } = _pySnapQueue.shift();
    if (!live.has(k)) continue;
    const have = !local && _pySnaps.get(layer);
    if (have) { try { k.w.postMessage({ t: 'py-snap', snap: have }); } catch (_) {} continue; }
    _pySnapBuilding.set(key, { k, at: Date.now() });
    try { k.w.postMessage({ t: 'py-snap-build', layer }); } catch (_) { _pySnapBuilding.delete(key); }
  }
}
function _pySnapMsg(k, m) {
  const others = (fn) => { for (const o of _walios.values()) if (o !== k && o.w) { try { fn(o.w); } catch (_) {} } };
  if (m.t === 'py-snap-ready' && m.local) {
    _pySnapBuilding.delete(_pySnapKey(k, m.layer, true));
  } else if (m.t === 'py-snap-ready' && m.snap) {
    _pySnaps.set(m.snap.layer, m.snap); _pySnapBuilding.delete(m.snap.layer);
    others((w) => w.postMessage({ t: 'py-snap', snap: m.snap }));
  } else if (m.t === 'py-snap-need') {
    const local = !!m.local, key = _pySnapKey(k, m.layer, local);
    const have = !local && _pySnaps.get(m.layer);
    if (have) { try { k.w.postMessage({ t: 'py-snap', snap: have }); } catch (_) {} return; }
    if (_pySnapBuilding.has(key)) return;   // shared: it reaches every kernel when it lands
    if (!_pySnapQueue.some((q) => q.key === key)) _pySnapQueue.push({ k, layer: m.layer, key, local });
  } else if (m.t === 'py-snap-failed') {
    _pySnapBuilding.delete(m.layer); _pySnapBuilding.delete(_pySnapKey(k, m.layer, true));
    if (m.drop) { _pySnaps.delete(m.layer); others((w) => w.postMessage({ t: 'py-snap-drop', layer: m.layer })); }
    try { console.warn('[walios] python snapshot ' + m.layer + ': ' + m.why); } catch (_) {}
  }
  _pySnapNext();
}
// scope: the conversation's workspace folder ('' = the whole workspace). Part of the
// key, so changing a conversation's folder boots a kernel that sees only the new one.
function _waliosEnsure(key, scope) {
  scope = scope || '';
  key = key + '|' + scope;
  const have = _walios.get(key);
  if (have) return have;
  const w = new Worker(WALIOS_BASE + 'wali-worker.js?v=' + WALIOS_WORKER_V);
  const k = { key, w, ow: null, owner: null, flushResolve: null, last: Date.now(), busy: false };
  const br = _waliosWireBridges(w, scope, k);
  k.ow = br.ow;

  w.addEventListener('message', (ev) => {
    const d = ev.data; if (!d) return;
    if (d.t === 'bridge-dead') _waliosBridgeDead(k, d);
    else if (typeof d.t === 'string' && d.t.startsWith('py-snap')) _pySnapMsg(k, d);
    else if (d.t === 'vm-snap-bad') { try { _vmTx('readwrite', (st) => st.delete(key)).catch(() => {}); } catch (_) {} }   // the saved-kernel snapshot was unreadable: drop the stored entry so the next boot starts cold (iPhone exit-127 loop)
    // the walios monitor panel (modules/walios-monitor.js): one sample a second per live run
    else if (d.t === 'stats') { try { self.postMessage({ type: 'forward-to-page', payload: Object.assign({}, d, { type: 'walios-stats', t: undefined, kernel: key }) }); } catch (_) {} }
    else if (d.t === 'tcp-closed') k.displays = Math.max(0, (k.displays || 0) - 1);   // see _waliosTcpOpen
  });
  for (const snap of _pySnaps.values()) { try { w.postMessage({ t: 'py-snap', snap }); } catch (_) {} }
  if (br.wisp) {
    k.wisp = br.wisp;   // host policy per run (secrets: a run using a secret may only reach its hosts)
    br.wisp.addEventListener('message', (e) => { if (e.data && e.data.t === 'refused' && k.refused) k.refused.push(e.data.host); });
  }
  _walios.set(key, k);
  if (!_waliosReapTimer) _waliosReapTimer = setInterval(_waliosReap, 60 * 1000);
  return k;
}
// `soffice` inside the shell. LibreOffice is not a guest program here — it is the page's
// LibreOffice engine, reached through the `office` hostcall (see _officeConvertGuest). The
// command is a shebang wrapper plus the Python CLI in modules/walios-soffice.py, seeded
// into the VFS as run-message blobs. Blobs land 0644 and busybox will not exec a script
// without +x, so the user's script is prefixed — on the SAME line, so `sh: line N` error
// numbers are unchanged — with a chmod. The CLI speaks \x02…\x03 frames on stdout, which
// are stripped from the visible output and answered on stdin (the wali worker delivers a
// chunk pushed after stdin-eof ahead of the EOF, so the boot-time stdin-eof stays).
const WALIOS_SOFFICE_URL = './walios-soffice.py?v=3';
const WALIOS_PRELUDE = 'chmod +x /usr/bin/soffice /usr/bin/dbx /usr/bin/dbxsearch /usr/bin/websearch /usr/bin/sandpie /usr/bin/look /usr/bin/page /usr/bin/office 2>/dev/null; ';
// websearch / sandpie folder / look: modules/walios-host.sh, seeded like soffice's CLI.
const WALIOS_HOST_URL = './walios-host.sh?v=6';
let _waliosHostSrc = null;
// dbx / dbxsearch: the shell's client for the `dbx` hostcall (_dbxGuest). Same request/reply
// shape as `apk add` (one plain-JSON line each way on /dev/hostcall); the text comes back base64.
const WALIOS_DBX_SH = [
  '#!/bin/sh',
  '# dbx: Dropbox from the shell (sandpie).',
  '#   dbx search WORDS [FOLDER]   find files by name or content without downloading them (= dbxsearch)',
  '#   dbx ls /DROPBOX/PATH        list a Dropbox folder outside /root',
  '#   dbx get PATH [DEST]         copy into /root a Dropbox file (/abs/path) or a workspace file (sandpie/...)',
  '#   dbx share PATH DEPARTMENT   publish a file or folder to a department (the user approves it)',
  'usage() { sed -n "3,6s/^#   //p" "$0" >&2; exit 2; }',
  // Tabs and CRs too: a raw tab made the hostcall line invalid JSON, no reply came, and the
  // client waited 120 s in silence (seen with `dbx ls DIR | while read f; do dbx get "$f"`).
  'esc() { printf "%s" "$1" | tr -d "\\r" | sed -e \'s/\\\\/\\\\\\\\/g\' -e \'s/"/\\\\"/g\' -e \'s/\t/\\\\t/g\' | tr -d "\\n"; }',
  'abspath() { case "$1" in /*) printf "%s" "$1";; *) printf "%s/%s" "$PWD" "$1";; esac; }',
  'cmd=${1:-}; [ $# -gt 0 ] && shift',
  'case "$cmd" in',
  '  search) [ $# -ge 1 ] || usage; dir=""',
  '    if [ $# -ge 2 ]; then eval "last=\\${$#}"; case "$last" in /*|./*|.|..|../*) dir=$(abspath "$last");; esac; fi',
  '    q=""; n=$#; i=0; for w in "$@"; do i=$((i+1)); [ -n "$dir" ] && [ $i -eq $n ] && break; q="$q${q:+ }$w"; done',
  '    args=$(printf \'{"cmd":"search","q":"%s","path":"%s"}\' "$(esc "$q")" "$(esc "$dir")") ;;',
  '  ls) [ $# -eq 1 ] || usage; args=$(printf \'{"cmd":"ls","path":"%s"}\' "$(esc "$1")") ;;',
  '  get) [ $# -ge 1 ] || usage; d=""; [ $# -ge 2 ] && d=$(abspath "$2")',
  '    args=$(printf \'{"cmd":"get","path":"%s","dest":"%s"}\' "$(esc "$1")" "$(esc "$d")") ;;',
  '  share) [ $# -eq 2 ] || usage; max=0',
  '    args=$(printf \'{"cmd":"share","path":"%s","dept":"%s"}\' "$(esc "$(abspath "$1")")" "$(esc "$2")") ;;',
  '  *) usage ;;',
  'esac',
  '[ -e /dev/hostcall ] && exec 3<>/dev/hostcall || { echo "dbx: no /dev/hostcall (not running under sandpie)" >&2; exit 1; }',
  'id=$$',
  'printf \'{"t":"call","id":%s,"op":"dbx","plain":1,"args":%s}\\n\' "$id" "$args" >&3',
  'reply=""; n=0',
  '# share waits for the user (max=0: no limit; run_walios pauses its timer during host calls)',
  'max=${max:-1200}; while [ "$max" -eq 0 ] || [ $n -lt "$max" ]; do',
  '  if IFS= read -r line <&3; then case "$line" in *\'"id":\'"$id"[,\\}]*) reply=$line; break;; esac',
  '  else usleep 100000 2>/dev/null || sleep 1; fi',
  '  n=$((n+1))',
  'done',
  'exec 3>&-',
  'case "$reply" in',
  '  "") echo "dbx: no reply from sandpie" >&2; exit 1;;',
  '  *\'"ok_call":true\'*) printf "%s" "$reply" | sed -n \'s/.*"b64":"\\([^"]*\\)".*/\\1/p\' | base64 -d ;;',
  '  *) err=$(printf "%s" "$reply" | sed -n \'s/.*"error":"\\([^"]*\\)".*/\\1/p\'); echo "dbx: ${err:-failed}" >&2; exit 1;;',
  'esac',
  '',
].join('\n');
let _waliosSofficeSrc = null;
// Blobs only THIS host seeds: the soffice bridge (LibreOffice runs on the page, reached
// through the `office` hostcall). Everything every host needs -- TLS trust + gitconfig,
// apk + its index, python's import-miss shim -- is assembled by WB.runMessage, so the tool
// and the terminal cannot drift apart again.
async function _waliosBlobs() {
  if (_waliosSofficeSrc === null) {
    try { _waliosSofficeSrc = await (await fetch(WALIOS_SOFFICE_URL)).arrayBuffer(); }
    catch (_) { _waliosSofficeSrc = false; }
  }
  const b = {};
  b['/usr/bin/dbx'] = new TextEncoder().encode(WALIOS_DBX_SH).buffer;
  b['/usr/bin/dbxsearch'] = new TextEncoder().encode('#!/bin/sh\nexec dbx search "$@"\n').buffer;
  if (_waliosHostSrc === null) {
    try { const r = await fetch(WALIOS_HOST_URL); _waliosHostSrc = r.ok ? await r.arrayBuffer() : false; }
    catch (_) { _waliosHostSrc = false; }
  }
  if (_waliosHostSrc) {
    b['/usr/lib/sandpie/host.sh'] = _waliosHostSrc.slice(0);
    b['/usr/bin/websearch'] = new TextEncoder().encode('#!/bin/sh\nexec sh /usr/lib/sandpie/host.sh websearch "$@"\n').buffer;
    b['/usr/bin/sandpie'] = new TextEncoder().encode('#!/bin/sh\nexec sh /usr/lib/sandpie/host.sh sandpie "$@"\n').buffer;
    b['/usr/bin/page'] = new TextEncoder().encode('#!/bin/sh\nexec sh /usr/lib/sandpie/host.sh page "$@"\n').buffer;
    b['/usr/bin/look'] = new TextEncoder().encode('#!/bin/sh\nexec sh /usr/lib/sandpie/host.sh look "$@"\n').buffer;
    b['/usr/bin/office'] = new TextEncoder().encode('#!/bin/sh\nexec sh /usr/lib/sandpie/host.sh office "$@"\n').buffer;
  }
  if (_waliosSofficeSrc) {
    b['/usr/lib/sandpie/soffice.py'] = _waliosSofficeSrc.slice(0);
    b['/usr/bin/soffice'] = new TextEncoder().encode('#!/bin/sh\nexec python3 /usr/lib/sandpie/soffice.py "$@"\n').buffer;
  }
  return b;
}
// In a PC folder the run is one sandbox session (_pcSession), one copy-back instead of one per file it writes.
// ============================================================
// run_vm — the Linux VM (modules/vm.js + vm-worker.js, docs/plans/vm-fallback.md).
// ------------------------------------------------------------
// The VM lives on the page (one per device); this side owns the FILES: before a command the
// conversation's folder is copied into the VM's 9p share (/sp/<share> in the guest, bind-
// mounted at /root for that command), and after it every file the command created, changed
// or deleted is written back through the same folder adapter the file tools use (OPFS
// workspace, PC folder via the desktop bridge, cloud folder in place). A ledger per folder
// keeps later copies incremental; the page bumps an epoch whenever it empties the share
// (before a snapshot), which makes the next command copy everything again.
// Nothing is copied up front any more (files are read on first use), so there is no size cap;
// the file count still bounds the listing that builds the mount.
const VM_MAX_FILES = 20000;
const _vmLazySources = new Map();   // share -> { read(rel) }: the adapter lazy reads go through
const _vmReqs = new Map();
const _vmLedgers = new Map();   // share -> { epoch, src: Map(rel -> 'size:mtime'), guest: Map(rel -> 'size:mtime') }
function _vmCall(args, ctx, timeoutMs, transfer) {
  const id = 'vm_' + Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (d) => { if (settled) return; settled = true; clearTimeout(timer); _vmReqs.delete(id); if (ctx && ctx.signal) ctx.signal.removeEventListener('abort', onAbort); resolve(d || { ok: false, error: 'empty reply' }); };
    const onAbort = () => {
      // A stopped turn leaves nothing running: kill this conversation's commands in the VM.
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'vm-request', replyType: 'vm-result', id: id + 'k', args: { op: 'kill', conv: args.conv } } }); } catch (_) {}
      finish({ ok: false, error: 'ABORTED: aborted (turn stopped).' });
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'ETIMEOUT: the VM did not answer in time.' }), timeoutMs || 120000);
    if (ctx && ctx.signal) { if (ctx.signal.aborted) { onAbort(); return; } ctx.signal.addEventListener('abort', onAbort, { once: true }); }
    _vmReqs.set(id, { resolve: finish });
    try { self.postMessage({ type: 'forward-to-page', payload: { type: 'vm-request', replyType: 'vm-result', id, args } }, transfer || []); }
    catch (e) { finish({ ok: false, error: 'could not reach the page: ' + ((e && e.message) || e) }); }
  });
}
const _vmFs = (ctx, fsop, path, bytes) => _vmCall({ op: 'fs', fsop, path, bytes, conv: _vmConv(ctx) }, ctx, 120000, bytes ? [bytes.buffer] : []);
const _vmConv = (ctx) => String((ctx && ctx._conversation_file_name) || 'chat');

// The conversation's folder as one small interface: list() → [{rel, size, mtime}],
// read(rel) → bytes, write(rel, bytes), remove(rel). Same three kinds as walios' /root.
// sub: a subfolder of it ('' = the folder itself) that becomes /root instead.
function _vmFolder(ctx, sub) {
  const pc = _pcFolder(ctx), cf = _cfFolder(ctx), ws = _wsFolder(ctx);
  const enc = (s) => _b64bytes(s);
  sub = String(sub || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const pre = sub ? sub + '/' : '';
  if (pc) {
    const sep = pc.includes('\\') ? '\\' : '/';
    const top = pc.replace(/[\\/]+$/, '') + (sub ? sep + sub.split('/').join(sep) : '');
    const opts = { root: pc };
    const abs = (rel) => top + sep + rel.split('/').join(sep);
    return {
      label: top, key: 'pc:' + top,
      async list() {
        const out = [], queue = [{ dir: top, rel: '' }];
        while (queue.length) {
          const { dir, rel } = queue.shift();
          const r = await _desktopCall('fs.list', { path: dir, opts }, ctx);
          if (!r.ok && r.code === 'ENOENT' && !rel) return out;   // a subfolder that does not exist yet
          if (!r.ok) throw new Error(_desktopErr(r).replace(/^Error: /, ''));
          for (const e of r.value.entries) {
            const p = rel + e.name;
            if (e.type === 'dir') queue.push({ dir: r.value.path + sep + e.name, rel: p + '/' });
            else out.push({ rel: p, size: e.size || 0, mtime: e.mtime || 0 });
            if (out.length > VM_MAX_FILES) return out;
          }
        }
        return out;
      },
      async read(rel) { const r = await _desktopCall('fs.read', { path: abs(rel), opts: Object.assign({ encoding: 'base64' }, opts) }, ctx); if (!r.ok) throw new Error(r.error); return _unb64(r.value); },
      async write(rel, bytes) { const r = await _desktopCall('fs.write', { path: abs(rel), data: enc(bytes), opts: Object.assign({ encoding: 'base64', tool: 'run_vm', label: rel, turn: _turnOf(ctx) }, opts) }, ctx); if (!r.ok) throw new Error(r.error); _ftLoc(ctx, _pcLoc(r.value.path)); },
      async remove(rel) { const r = await _desktopCall('fs.trash', { path: abs(rel), opts: Object.assign({ tool: 'run_vm', label: rel, turn: _turnOf(ctx) }, opts) }, ctx); if (!r.ok && r.code !== 'ENOENT') throw new Error(r.error); },
    };
  }
  if (cf) {
    const owner = ctx;
    return {
      label: cf.path + (sub ? '/' + sub : ''), key: _cfRef(cf) + (sub ? '/' + sub : ''),
      async list() {
        const out = [], queue = [''];
        while (queue.length) {
          const rel = queue.shift();
          const r = await _cfFsCall(cf, 'fs.list', { path: (pre + rel).replace(/\/$/, '') || '.', opts: {} }, owner);
          if (!r.ok && r.code === 'ENOENT' && !rel) return out;
          if (!r.ok) throw new Error(r.error);
          for (const e of r.value.entries) {
            const p = rel ? rel + '/' + e.name : e.name;
            if (e.type === 'dir') queue.push(p); else out.push({ rel: p, size: e.size || 0, mtime: e.mtime || 0 });
            if (out.length > VM_MAX_FILES) return out;
          }
        }
        return out;
      },
      async read(rel) { const r = await _cfFsCall(cf, 'fs.read', { path: pre + rel, opts: { encoding: 'base64' } }, owner); if (!r.ok) throw new Error(r.error); return _unb64(r.value); },
      async write(rel, bytes) { const r = await _cfFsCall(cf, 'fs.write', { path: pre + rel, data: enc(bytes), opts: { encoding: 'base64' } }, owner); if (!r.ok) throw new Error(r.error); },
      async remove(rel) { const r = await _cfFsCall(cf, 'fs.trash', { path: pre + rel, opts: {} }, owner); if (!r.ok && r.code !== 'ENOENT') throw new Error(r.error); },
    };
  }
  // The workspace (OPFS): the conversation's folder, or without one its scratch folder —
  // the whole workspace is far too big to copy into a VM.
  const top = ws ? String(ws).replace(/^\/+|\/+$/g, '') : '.work/' + _vmConv(ctx).replace(/[^A-Za-z0-9._-]/g, '-');
  const base = sub ? top + '/' + sub : top;
  const full = (rel) => base + '/' + rel;
  return {
    label: base, key: 'ws:' + base, scratch: !ws && !sub,
    async list() {
      const root = await opfsRoot(); let dir = root;
      for (const p of base.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(p, { create: true });
      const out = [];
      const walk = async (d, rel) => {
        for await (const [name, h] of d.entries()) {
          if (out.length > VM_MAX_FILES) return;
          const p = rel ? rel + '/' + name : name;
          if (h.kind === 'directory') await walk(h, p);
          else { try { const f = await h.getFile(); out.push({ rel: p, size: f.size, mtime: f.lastModified }); } catch (_) {} }
        }
      };
      await walk(dir, '');
      // Files still only in the cloud (on demand): listed live, one list_folder call
      // (one-level calls, walked, capped), downloaded on the first read (_readOrHydrate).
      try {
        const have = new Set(out.map((x) => x.rel));
        for (const e of await cloudListUnder(base, VM_MAX_FILES - out.length)) {
          if (e.kind !== 'file' || !e.rel || have.has(e.rel)) continue;
          out.push({ rel: e.rel, size: e.size || 0, mtime: e.mtime || 0 });
        }
      } catch (_) {}
      return out;
    },
    read: (rel) => _readOrHydrate(full(rel)),
    async write(rel, bytes) {
      const norm = full(rel);
      await opfsWriteBytes(norm, bytes);
      _invalidateFileCache(norm);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [norm], owner: ctx && ctx.agentId } });
      try { if (ctx && ctx._filesTouched && !_ftUntracked(norm)) ctx._filesTouched.set(norm, Date.now()); } catch (_) {}
    },
    async remove(rel) {
      const norm = full(rel);
      if (/^sandpie(\/|$)/.test(norm)) return;   // the /root/sandpie guard walios has
      const parts = norm.split('/'); const name = parts.pop();
      let d = await opfsRoot(); for (const p of parts) d = await d.getDirectoryHandle(p);
      await d.removeEntry(name);
      self.postMessage({ type: 'forward-to-page', payload: { type: 'opfs-deleted-by-python', paths: [norm], owner: ctx && ctx.agentId } });
    },
  };
}
const _vmShareName = (key) => 'f' + _fnv1a(key).toString(16) + '-' + String(key).split(/[\\/:]/).filter(Boolean).pop().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40);

const _vmScratchSub = (ctx) => '.work/' + _vmConv(ctx).replace(/[^A-Za-z0-9._-]/g, '-');
async function tool_run_vm({ script, timeout, path }, ctx) {
  if (!script || !String(script).trim()) return { result: 'Error: "script" is required.' };
  let t = Number(timeout); if (!isFinite(t) || t <= 0) t = 120; t = Math.min(600, Math.round(t));
  const sub = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/^(root|files)(\/|$)/, '');
  if (sub.split('/').includes('..')) return { result: 'Error: "path" must be a subfolder of the conversation\'s folder (no "..").' };
  let folder = _vmFolder(ctx, sub), fallback = '';
  const conv = _vmConv(ctx);
  const ep = await _vmCall({ op: 'epoch', conv }, ctx, 300000);   // also starts (or restores) the VM
  if (!ep.ok) return { result: 'Error: ' + String(ep.error || 'the VM is not available').replace(/^E[A-Z]+: /, '') };
  // ---- copy in: what changed in the folder since the last command
  let files;
  try { files = await folder.list(); } catch (e) { return { result: 'Error: could not list the folder ' + folder.label + ': ' + ((e && e.message) || e) }; }
  let subUsed = sub;
  if (files.length > VM_MAX_FILES) {
    const what = folder.label + ' (over ' + VM_MAX_FILES + ' files)';
    if (sub) return { result: 'Error: ' + what + ' has too many files to mount in the VM (limit ' + VM_MAX_FILES + '). Pass a smaller "path".' };
    subUsed = _vmScratchSub(ctx);
    // The whole folder does not fit: run in this conversation's scratch subfolder instead of
    // refusing, so commands that don't need the folder's files (installs, tools, builds) work.
    folder = _vmFolder(ctx, _vmScratchSub(ctx));
    try { files = await folder.list(); } catch (_) { files = []; }
    fallback = "the conversation's folder " + what + ' has too many files to mount in the VM, so /root is its scratch subfolder ' + _vmScratchSub(ctx) + '/ instead. Pass "path" (a subfolder) to work on part of the folder';
  }
  // One share (and /home) per chat AND folder: two chats' run_vm in one folder each mirror it on
  // their own, so one's copy-out diff never takes the other's files (audit W6).
  const share = _vmShareName(folder.key + '|' + String((ctx && ctx._conversation_file_name) || ''));
  let L = _vmLedgers.get(share);
  if (!L || L.epoch !== ep.value) { L = { epoch: ep.value, src: new Map(), guest: new Map() }; _vmLedgers.set(share, L); }
  // Lazy reads go through an adapter without this turn's abort signal: a file left unread now
  // may be read by a later command, after this turn has ended.
  { const lazy = _vmFolder(Object.assign(Object.create(Object.getPrototypeOf(ctx || {})), ctx, { signal: null }), subUsed);
    _vmLazySources.set(share, { read: (rel) => lazy.read(rel) }); }
  const seen = new Set(), entries = [];
  for (const f of files) {
    seen.add(f.rel);
    const sig = f.size + ':' + f.mtime;
    if (L.src.get(f.rel) === sig) continue;
    entries.push({ rel: f.rel, size: f.size, mtime: f.mtime, key: 'sp:' + share + ':' + f.size + '-' + f.mtime + ':' + f.rel });
    L.src.set(f.rel, sig);
  }
  if (entries.length) {
    const r = await _vmFs(ctx, 'lazymany', share, new TextEncoder().encode(JSON.stringify(entries)));
    if (!r.ok) return { result: 'Error: could not mount the folder in the VM: ' + r.error };
  }
  const mounted = entries.length;
  for (const rel of [...L.src.keys()]) if (!seen.has(rel)) { await _vmFs(ctx, 'rm', share + '/' + rel); L.src.delete(rel); }
  await _vmFs(ctx, 'mkdirp', share);
  // The page empties the share when it snapshots (installs autosave): if that happened while
  // copying in, copy everything again rather than run against a half-empty /root.
  const ep2 = await _vmCall({ op: 'epoch', conv }, ctx, 60000);
  if (ep2.ok && ep2.value !== L.epoch && !(ctx && ctx._vmRetried)) return tool_run_vm({ script, timeout, path }, Object.assign(Object.create(Object.getPrototypeOf(ctx || {})), ctx, { _vmRetried: true }));
  const before = await _vmFs(ctx, 'walk', share);
  if (!before.ok) return { result: 'Error: ' + before.error };
  const pre = new Map(before.value.map((x) => [x.path, x.size + ':' + x.mtime]));
  // ---- run
  const r = await _vmCall({ op: 'exec', conv, title: (ctx && ctx._conversation_title) || conv, script: String(script), root: '/sp/' + share, home: '/home/' + share, timeoutMs: t * 1000 }, ctx, t * 1000 + 360000);
  if (!r.ok) return { result: 'Error: ' + String(r.error || 'the VM command failed').replace(/^E[A-Z]+: /, '') };
  const x = r.value;
  // ---- copy out: files the command created, changed or deleted under /root
  const after = await _vmFs(ctx, 'walk', share);
  const wrote = [], removed = [], failed = [];
  if (after.ok) {
    const post = new Map(after.value.map((y) => [y.path, y.size + ':' + y.mtime]));
    for (const [rel, sig] of post) {
      if (pre.get(rel) === sig) continue;
      const g = await _vmFs(ctx, 'get', share + '/' + rel);
      if (!g.ok) { failed.push(rel); continue; }
      try { await folder.write(rel, g.value); wrote.push(rel); } catch (e) { failed.push(rel + ' (' + ((e && e.message) || e) + ')'); }
    }
    for (const rel of pre.keys()) if (!post.has(rel)) { try { await folder.remove(rel); removed.push(rel); L.src.delete(rel); } catch (e) { failed.push(rel + ' (delete: ' + ((e && e.message) || e) + ')'); } }
    // What is in the folder now matches the share: no copy-in next time for these.
    try { for (const f of await folder.list()) if (post.has(f.rel)) L.src.set(f.rel, f.size + ':' + f.mtime); } catch (_) {}
  }
  const tail = (s, n) => s.length > n ? '…[' + (s.length - n) + ' chars cut]\n' + s.slice(-n) : s;
  let out = '';
  if (x.stdout) out += tail(x.stdout, 24000);
  if (x.stderr) out += (out && !out.endsWith('\n') ? '\n' : '') + '[stderr]\n' + tail(x.stderr, 12000);
  const head = x.timedOut ? `Killed after ${t}s (timeout).` : x.error ? 'Could not start: ' + x.error : `Exit ${x.code}${x.sig ? ' (signal ' + x.sig + ')' : ''} in ${(x.ms / 1000).toFixed(1)}s.`;
  const notes = [];
  if (mounted) notes.push(`mounted ${mounted} file${mounted === 1 ? '' : 's'} (read on first use)`);
  { const lf = await _vmFs(ctx, 'lazyfails', share); if (lf.ok && lf.value && lf.value.length) notes.push('COULD NOT READ (seen as empty): ' + lf.value.slice(0, 10).join('; ')); }
  if (wrote.length) notes.push('wrote back ' + wrote.slice(0, 20).join(', ') + (wrote.length > 20 ? ` (+${wrote.length - 20} more)` : ''));
  if (removed.length) notes.push('deleted ' + removed.slice(0, 20).join(', '));
  if (failed.length) notes.push('NOT written back: ' + failed.slice(0, 10).join(', '));
  if (fallback) notes.push(fallback);
  else if (folder.scratch && wrote.length) notes.push('(no conversation folder: /root is the scratch folder ' + folder.label + ')');
  else if (sub) notes.push('/root = ' + folder.label);
  return { result: head + (notes.length ? ' [VM: ' + notes.join('; ') + ']' : '') + '\n' + (out || '(no output)') };
}

// ── python3 for the app's own helpers (read_url, web_search, docx translation) ──────────────
// They used to run on the warm interpreter pool (and Pyodide before it). Now each call is a
// fresh python3 on ONE hidden walios shell per tab (kernel key 'sys:python', /root = the whole
// workspace), runs queued one at a time. A python3 starts from a snapshot (wali-worker.js
// pySnapPick), so a call costs a fraction of a second and nothing one call leaves behind
// (globals, imports) reaches the next. The kernel is reaped like any idle shell.
//   script   Python source; sys.argv[1:] = args, then argJson (JSON text) if given
//   result   { ok, code, out (stdout), err (stderr + why it failed) }
let _sysPyChain = Promise.resolve();
const _SYS_PY_KEY = 'sys:python';
function _sysPython(job) {
  const p = _sysPyChain.catch(() => {}).then(() => _sysPythonRun(job));
  _sysPyChain = p;
  return p;
}
async function _sysPythonRun({ script, args, argJson, timeout, signal }) {
  if (signal && signal.aborted) return { ok: false, code: -1, out: '', err: 'aborted (turn stopped)' };
  if (typeof SharedArrayBuffer !== 'function' && typeof WebAssembly.Suspending !== 'function')
    return { ok: false, code: -1, out: '', err: 'walios cannot run in this browser (no SharedArrayBuffer, no JSPI)' };
  let k;
  try {
    k = _waliosEnsure(_SYS_PY_KEY, '');
    if (k.sick && !k.busy) { await _waliosDrop(k, false); k = _waliosEnsure(_SYS_PY_KEY, ''); }
  } catch (e) { return { ok: false, code: -1, out: '', err: 'cannot start walios: ' + ((e && e.message) || e) }; }
  const w = k.w, te = new TextEncoder();
  const q = (x) => "'" + String(x).replace(/'/g, "'\\''") + "'";
  // The JSON argument can be megabytes (fetched pages): it travels as a file, and a two-line
  // prelude puts its text in sys.argv where the script expects it.
  const blobs = { '/tmp/.sys/run.py': te.encode("import sys as _s\nif len(_s.argv) > 1 and _s.argv[-1] == '@/tmp/.sys/arg.json':\n    _s.argv[-1] = open('/tmp/.sys/arg.json', encoding='utf-8').read()\n" + script).buffer };
  const argv = ['python3', '/tmp/.sys/run.py'].concat((args || []).map(String));
  if (argJson !== undefined) { blobs['/tmp/.sys/arg.json'] = te.encode(JSON.stringify(argJson)).buffer; argv.push('@/tmp/.sys/arg.json'); }
  let t = Number(timeout); if (!isFinite(t) || t <= 0) t = 120;
  k.busy = true; k.last = Date.now(); k.owner = null; k.onChanged = null;
  try {
    await _waliosFreshCloud(k.ow);   // a cloud-only workspace file reads through the bridge
    await _waliosSendShared(k);      // the team hub's apps, for /root/sandpie/shared-installed
    const pkgs = await _waliosPkgIndex();
    const runMsg = await WB.runMessage({ kind: 'tool', base: WALIOS_BASE, busybox: WALIOS_BB, pkgs, gitUser: _waliosGitUser(), manifest: WALIOS_MANIFEST,
      blobs, argv: ['busybox', 'sh', '-c', 'cd /root && exec ' + argv.map(q).join(' ')], pty: false, cols: 120, rows: 40, pySnap: true });
    return await new Promise((resolve) => {
      let out = '', err = '', done = false, timer = null, deadline = Date.now() + t * 1000;
      // The sys kernel runs every chat's web_search/read_url, one job after another: a stop must
      // reach only THIS job, so the listener goes when the job ends. Stopping chat A after its job
      // finished used to killall chat B's job running there next (audit W5).
      const onAbort = () => { if (done) return; try { w.postMessage({ t: 'killall' }); } catch (_) {} end({ ok: false, code: -1, out, err: 'aborted (turn stopped)' }); };
      const end = (r) => { if (done) return; done = true; clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); k.busy = false; k.last = Date.now(); if (k.sick) _waliosDrop(k, true); resolve(r); };
      const tick = () => {
        if (done) return;
        const left = deadline - Date.now();
        if (left > 0) { timer = setTimeout(tick, left); return; }
        try { w.postMessage({ t: 'killall' }); } catch (_) {}
        end({ ok: false, code: -1, out, err: err + '\n[stopped after ' + t + 's]' });
      };
      timer = setTimeout(tick, t * 1000);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const frames = WB.hostChannel({
        worker: w, pkgs,
        onScreen: (s) => { out += s; },
        onMountMs: (ms) => { deadline += ms; },
        onCall: (f) => { const t0 = Date.now(); return _waliosGuestCall(f).then((o) => { deadline += Date.now() - t0; return o; }); },
      });
      w.onmessage = (ev) => {
        if (done) return;
        const m = ev.data;
        if (m.t === 'tar-mounted') { frames.mounted(m); return; }
        if (m.t === 'hostcall') { frames.hostcall(m); return; }
        if (m.t === 'out') {
          if (m.fd === 2 && /^\[host\]/.test(m.s) && !WALIOS_HOST_NOTEWORTHY.test(m.s)) return;
          if (m.fd === 1) frames.feed(m.s); else err += m.s;
        } else if (m.t === 'boot') {
          if (m.ms > 0) deadline += m.ms;
          try { w.postMessage({ t: 'stdin-eof' }); } catch (_) {}
        } else if (m.t === 'exit') {
          frames.flush();
          end({ ok: m.code === 0, code: m.code, out, err });
        }
      };
      w.onerror = (e) => { k.sick = k.sick || { phase: 'worker crashed' }; end({ ok: false, code: -1, out, err: 'walios worker crashed: ' + ((e && e.message) || e) }); };
      w.postMessage(runMsg);
    });
  } catch (e) {
    k.busy = false;
    return { ok: false, code: -1, out: '', err: String((e && e.message) || e) };
  }
}

// run_python was removed on 2026-11-08 (the warm interpreter pool, and Pyodide with it):
// Python is python3 in run_walios, a fresh process per run that starts from a snapshot of
// an already-imported interpreter. Old conversations and skills can still name it.
const _NO_RUN_PYTHON = 'Error: there is no run_python tool. Run Python with run_walios: `python3 script.py` or `python3 - <<\'EOF\' ... EOF`. Each run is a fresh process, so keep intermediate results in files.';

function tool_walios(args, ctx) {
  const scope = _waliosScope(ctx);
  if (!scope.startsWith('pc:')) return _toolWaliosRun(args, ctx);
  let k; try { k = _waliosEnsure(_waliosKey(ctx), scope); } catch (_) { return _toolWaliosRun(args, ctx); }
  k.turn = _turnOf(ctx);
  return _pcSession(k, scope, 'walios', (args && args.resume ? 'resume' : String((args && args.script) || '').split('\n')[0]), () => _toolWaliosRun(args, ctx), ctx);
}
// Write-time memory check (config.memHint; off with localStorage sandpie-harness-memhint = 0).
// A run_walios call that wrote sandpie/memory notes gets, in its own result, what is off with
// them: a near-duplicate of an existing note, a project that is not an existing key, broken
// frontmatter, or a doctor-owned file (MEMORY.md, page-*.md) edited by hand. The model fixes
// it in the next call while it still has the fact in hand; the doctor sorts the rest later.
const _MEM_STOP = new Set('that this with from have will into used uses about when only their what which also there were been than then they them some more most other such your note notes fact user project reference feedback type name description created last_verified'.split(' '));
async function _memSnap() {
  const m = new Map();
  try {
    const dir = await opfsResolveDir(['sandpie', 'memory'], false);
    for await (const [nm, h] of dir.entries()) if (h.kind === 'file' && nm.endsWith('.md')) { const f = await h.getFile(); m.set(nm, f.lastModified + ':' + f.size); }
  } catch (_) {}
  return m;
}
async function _memWriteHints(before, wrote) {
  const after = await _memSnap();
  const touched = [...after.keys()].filter((n) => after.get(n) !== before.get(n) && (!wrote || wrote.has(n)));
  if (!touched.length) return '';
  const read = async (n) => { try { return await opfsReadText('sandpie/memory/' + n); } catch (_) { return ''; } };
  const fmOf = (t) => {
    const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/.exec(t); if (!m) return null;
    const o = {}; for (const l of m[1].split(/\r?\n/)) { const kv = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(l); if (kv) o[kv[1].toLowerCase()] = kv[2].trim(); }
    return o;
  };
  const words = (s) => new Set((String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((w) => !_MEM_STOP.has(w)));
  const isDoc = (n) => n === 'MEMORY.md' || /^page-.+\.md$/.test(n);
  const keys = [...after.keys()].filter((n) => /^page-.+\.md$/.test(n) && before.has(n)).map((n) => n.slice(5, -3)).filter((k) => k !== 'general');
  const keyList = keys.length ? ' Existing project keys: ' + keys.join(', ') + '.' : '';
  // The notes that were there before this run, for the near-duplicate check.
  const old = [];
  for (const n of after.keys()) {
    if (isDoc(n) || touched.includes(n) || n === 'USER.md' || n.endsWith('.lessons.md')) continue;
    const f = fmOf(await read(n)) || {};
    old.push({ n, d: f.description || '', w: words(n.slice(0, -3).replace(/-/g, ' ') + ' ' + (f.description || '')) });
  }
  const out = [];
  for (const n of touched) {
    const text = await read(n);
    if (isDoc(n)) {
      // The doctor itself may refresh them mid-run (memory.js auto-run): its files carry its mark.
      if (!/generated_by:\s*memory-doctor|sandpie memory \(memory doctor\)/.test(text))
        out.push(`- ${n}: MEMORY.md and page-*.md belong to the memory doctor, which builds them from the notes (a new project gets its page by itself). ` + (before.has(n) ? `Restore ${n} as it was` : `Delete it: rm /root/sandpie/memory/${n}`) + ` and keep the fact in its own note file with project: set.`);
      continue;
    }
    if (!n.endsWith('.md') || n === 'USER.md') continue;
    const f = fmOf(text);
    if (!f) { out.push(`- ${n}: the frontmatter is broken: the file must start with a --- line and the closing --- must be on a line of its own. Rewrite it.`); continue; }
    const p = f.project || '';
    if (p && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p)) {
      const flat = p.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const hit = keys.find((k) => k.replace(/-/g, '') === flat);
      out.push(`- ${n}: project: ${p} is not a key. ` + (hit ? `Use project: ${hit}.` : 'Use the existing key if the project has a page, else a short lowercase key with dashes and no accents.' + keyList));
    } else if (p && keys.length && !keys.includes(p)) {
      const hit = keys.find((k) => k.replace(/-/g, '') === p.replace(/-/g, ''));
      if (hit) out.push(`- ${n}: project: ${p} looks like the existing key ${hit}; use project: ${hit}.`);
    } else if (!p && f.type === 'project') {
      out.push(`- ${n}: type: project but no project: line. If it belongs to a project, add project: with its key (${keys.length ? 'existing: ' + keys.join(', ') + '; ' : ''}a new project gets a short lowercase key with dashes). If it is a general fact (a client, a supplier, a company practice), make it type: reference with no project line. Keep type: user/feedback only for facts about the user.`);
    }
    if (!before.has(n)) {
      // The project's own name is shared by every note of that project: it is not overlap.
      const pw = words(p.replace(/-/g, ' '));
      const w = new Set([...words(n.slice(0, -3).replace(/-/g, ' ') + ' ' + (f.description || ''))].filter((x) => !pw.has(x)));
      const sim = old.map((o) => ({ o, s: [...w].filter((x) => o.w.has(x)).length })).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s).slice(0, 3);
      if (sim.length) out.push(`- ${n} is new, and these notes look related:\n` + sim.map((x) => `    ${x.o.n} — ${x.o.d}`).join('\n')
        + `\n  If one of them already holds this fact (even with an older value), write the new fact into that file and delete ${n}; if they are only related, keep both.`);
    }
  }
  return out.length ? '\n[memory check] ' + out.length + ' thing(s) to fix in the notes this run wrote:\n' + out.join('\n') : '';
}

async function _toolWaliosRun({ script, timeout, resume }, ctx) {
  // resume:true continues the run the last deadline SUSPENDED, instead of starting a new
  // one. It is the only call shape that takes no script.
  const wantResume = resume === true || resume === 'true';
  if (!wantResume && (!script || !String(script).trim()))
    return { result: 'Error: "script" is required — pass it as the "script" argument, or via the <|walios|>…<|end_walios|> blob form in your reply.' };
  let t = Number(timeout); if (!isFinite(t) || t <= 0) t = 120; t = Math.min(300, Math.round(t));
  // Unlike run_python there is no second implementation to fall back to, so say why.
  // The kernel runs each process on its own worker over SharedArrayBuffers, which needs
  // cross-origin isolation (the app serves the COOP/COEP headers); without it, it runs
  // every process on its own thread with JSPI (Chromium, Firefox). A page with neither
  // cannot run the OS at all.
  if (typeof SharedArrayBuffer !== 'function' && typeof WebAssembly.Suspending !== 'function')
    return { result: 'Error: the walios shell needs SharedArrayBuffer (cross-origin isolation) or JSPI, and this browser has neither. '
                     + 'There is no other way to run programs or Python here.' };
  // This conversation's own kernel (see _walios). Everything the run writes to /root
  // surfaces as THIS conversation's touched-file cards: the bridge stamps k.owner.
  let k, w;
  try {
    k = _waliosEnsure(_waliosKey(ctx), _waliosScope(ctx));
    // A kernel whose file bridge stalled earlier is never reused: its bridge answers EIO to
    // everything (poisoned). Replace the pair now, so this run gets a working /root.
    if (k.sick && !k.busy) { await _waliosDrop(k, false); k = _waliosEnsure(_waliosKey(ctx), _waliosScope(ctx)); }
    w = k.w;
  } catch (e) { return { result: 'Error: cannot start the walios worker: ' + ((e && e.message) || e) }; }
  k.notes = [];
  k.owner = (ctx && ctx.agentId != null) ? ctx.agentId : null; k.turn = _turnOf(ctx); k.busy = true; k.last = Date.now();
  // Direct-stamp fallback (same as run_python above): an ownerless kernel's writes
  // were dropped by the strict owner routing — file synced, no dock card.
  // The memory notes THIS run wrote (names under sandpie/memory/), for the write-time memory
  // check: the before/after listing alone also caught notes another chat or the doctor wrote
  // meanwhile (audit W2).
  const memWrote = new Set();
  k.onChanged = (rels) => {
    try {
      for (const x of rels) {
        const rel = _toOpfsRel(x);
        if (rel && rel.startsWith('sandpie/memory/') && !rel.slice(15).includes('/')) memWrote.add(rel.slice(15));
        if (ctx && ctx._filesTouched && rel && !_ftUntracked(rel)) ctx._filesTouched.set(rel, Date.now());
      }
    } catch (_) {}
  };
  await _waliosFreshCloud(k.ow);   // current cloud config into the bridge before the run (asks the page if there is none)

  await _waliosSendShared(k);      // and the team hub's apps (/root/sandpie/shared-installed lists exactly these)
  await _sandpieMintToken(ctx);    // ensure a session JWT exists before it is baked into the boot env
  const pkgs = await _waliosPkgIndex();
  // ONE boot, shared with the terminal and the REPL (WB.runMessage). Only argv and the
  // soffice bridge are this host's own.
  // A suspended run and a NEW script cannot coexist: the parked processes would sit there
  // for the life of the kernel with nothing able to reach them. A script means "abandon it".
  if (k.suspended && !wantResume) {
    try { w.postMessage({ t: 'killall' }); } catch (_) {}
    k.suspended = false;
  }
  if (wantResume && !k.suspended)
    return { result: 'Error: there is no suspended run to resume. Pass a "script" to start one.' };
  // On resume the kernel already has the root process parked mid-run; we re-attach to it
  // and send SIGCONT instead of booting a second one.
  // The conversation's saved VM state (see _waliosVmSave), on this kernel's FIRST run only.
  let vm = null;
  if (!k.vmChecked) { k.vmChecked = true; try { vm = await _waliosVmRestore(k.key); } catch (_) { vm = null; } }
  const runMsg = wantResume ? null
    : await WB.runMessage({ kind: 'tool', base: WALIOS_BASE, busybox: WALIOS_BB, pkgs, gitUser: _waliosGitUser(),
        manifest: vm ? Object.assign({}, WALIOS_MANIFEST, vm.manifest) : WALIOS_MANIFEST,
        tars: vm ? vm.tars : undefined, lazyTars: vm ? vm.lazyTars : undefined,
        env: Object.assign(_sandpieSessionToken ? { SANDPIE_TOKEN: _sandpieSessionToken } : {}, (ctx && ctx._secEnv) || {}),
        blobs: await _waliosBlobs(), argv: ['busybox', 'sh', '-c', WALIOS_PRELUDE + String(script)], pty: false, cols: 120, rows: 40,
        pySnap: true });
  // Secrets host binding: while this run is going, connections go only to the hosts of
  // the secrets it uses (null = no restriction). Cleared when the run ends.
  const _secAllow = (ctx && ctx._secAllow) || null;
  k.refused = _secAllow ? [] : null;
  const memBefore = (ctx && ctx._memHint) ? await _memSnap() : null;
  try { if (k.wisp) k.wisp.postMessage({ t: 'policy', allow: _secAllow }); } catch (_) {}
  return await new Promise((resolve) => {
    const chunks = []; let outLen = 0, truncated = false, done = false;
    const push = (s) => { if (!truncated) { chunks.push(s); outLen += s.length; if (outLen > 65536) truncated = true; } };
    // Movable deadline, not a one-shot timer: time the host spends converting a document
    // on the guest's behalf is credited back, so a 60s LibreOffice boot cannot eat a 120s
    // budget meant for the guest's own work (same rule as the warm REPL's _wpyCredit).
    let deadline = Date.now() + t * 1000, timer = null, hostBusy = 0, hostUser = 0, hostSince = 0;
    const tick = () => {
      if (done) return;
      const left = deadline - Date.now();
      if (left > 0) { timer = setTimeout(tick, left); return; }
      // The guest is waiting for the HOST (soffice's LibreOffice job, dbx, an apk fetch): that
      // time is not the guest's budget -- it was credited only after the call returned, so a
      // first LibreOffice conversion (60-130 s) suspended the run mid-job, and soffice, which
      // polls for the reply, could not park (A/B 2026-11-09). Check again once it is answered.
      // Bounded: a host call that waits on the USER (a share or folder-change confirmation)
      // has no limit; any other gets 12 min (the LibreOffice job limit is 10), so a stuck host
      // job ends the run instead of hanging the turn (soffice csv of every sheet, 2026-11-09).
      if (hostUser > 0 || (hostBusy > 0 && Date.now() - hostSince < 12 * 60 * 1000)) { timer = setTimeout(tick, 1000); return; }
      suspend('Error: walios run exceeded ' + t + 's.');
    };
    // A sick kernel (its bridge stalled during this run) is dropped as the run ends, so the
    // next call boots a fresh kernel + bridge instead of meeting the poisoned one.
    const retire = () => { if (k.sick) { _waliosDrop(k, true); } };
    const finish = (result) => { if (done) return; done = true; clearTimeout(timer); k.busy = false; k.last = Date.now(); if (_secAllow) { try { k.wisp && k.wisp.postMessage({ t: 'policy', allow: null }); } catch (_) {} if (ctx) ctx._secRefused = k.refused; k.refused = null; } resolve({ result: result + _waliosTakeNotes(k) }); retire(); };
    // DEADLINE: stop the processes, KEEP the session. The kernel, /tmp, the compiled
    // modules and the OPFS bridge all stay, so the next call continues where this one
    // stopped instead of starting from nothing. This used to call kill(), which dropped
    // the whole kernel -- a build that ran out of budget threw away everything it had
    // already done, which is exactly the trap a long ./configure falls into.
    // ABORT still uses kill(): a stopped turn must leave nothing running.
    // DEADLINE: SUSPEND the run. The processes are parked with SIGSTOP and kept, so the
    // work IN FLIGHT survives, not just the filesystem -- the next call resumes the very
    // same ./configure at the instruction it reached. It used to killall(), which kept
    // /tmp but destroyed the run, and configure is not resumable, so a build that ran out
    // of budget started over every time. That is what forced the "background it yourself"
    // workaround, which is the wrong tool to hand a model on a phone: a backgrounded
    // runaway keeps burning CPU with nobody watching it.
    //
    // A process that will not park is KILLED. Parking is honoured at the next blocking
    // syscall, so a pure-compute runaway would otherwise be left running behind a reply
    // that claimed it was suspended -- exactly the leak suspending is meant to avoid.
    const suspend = (why) => {
      if (done) return; done = true; clearTimeout(timer);
      let partial = chunks.join(''); if (partial.length > 65536) partial = partial.slice(0, 65536) + '\n…[truncated]';
      const tail = partial ? '\n--- partial output ---\n' + partial.replace(/\n+$/, '') : '';
      let settled = false;
      const land = (msg) => {
        if (settled) return; settled = true;
        k.busy = false; k.last = Date.now();
        resolve({ result: why + msg + tail + _waliosTakeNotes(k) });
        retire();
      };
      const onStopped = (ev) => {
        const m = ev && ev.data;
        if (!m || m.t !== 'stopped-all') return;
        w.removeEventListener('message', onStopped);
        if (m.parked >= m.live && m.live > 0) {
          k.suspended = true;
          land(' The run is SUSPENDED, not lost: ' + m.parked + ' process(es) are parked exactly where they were.'
            + ' Call walios again with resume:true (no script) to continue it -- a long ./configure or make picks up'
            + ' mid-work rather than starting over. Sending a script instead abandons the suspended run.');
        } else {
          // Could not park everything. Either a process is computing without syscalls, or --
          // the case seen in prod -- it is BLOCKED inside one (waiting on the file bridge or
          // the network), which can never reach a park point. Killing the processes and
          // keeping the kernel kept whatever they were stuck on, so the next call hung the
          // same way (312 probes in one conversation, 2026-11-07). Drop the whole kernel and
          // its bridges instead: the next call boots a fresh one. Files already written to
          // /root are kept; /tmp goes with the kernel.
          k.suspended = false;
          const stuckOn = k.sick ? ' (blocked on the workspace file bridge: ' + k.sick.phase + ')' : '';
          k.sick = k.sick || { phase: 'unparkable process' };
          land(' It could not be suspended (' + m.parked + ' of ' + m.live + ' processes parked' + stuckOn
            + '), so the shell was restarted: the next walios call gets a fresh one. Files written under /root are kept; /tmp was cleared.');
        }
      };
      w.addEventListener('message', onStopped);
      try { w.postMessage({ t: 'stopall' }); } catch (_) { }
      // The kernel must answer; if it cannot, fall back to the old behaviour rather than hang.
      setTimeout(() => {
        if (settled) return;
        w.removeEventListener('message', onStopped);
        // The kernel itself did not answer: it is wedged. Restart it (see the not-parked case).
        k.suspended = false;
        k.sick = k.sick || { phase: 'kernel did not answer' };
        land(' The kernel did not respond, so the shell was restarted: the next walios call gets a fresh one.'
          + ' Files written under /root are kept; /tmp was cleared.');
      }, 3000);
    };
    const kill = (why) => {
      if (done) return; done = true; clearTimeout(timer);
      // The OPFS bridge dies WITH the kernel (its exclusive handles would otherwise stay
      // locked: EBUSY, "not a git repository" for the next run) -- but only after it has
      // reported the killed run's writes, or the sync deletes them as orphans (_waliosDrop).
      // Only THIS conversation's kernel goes; the others keep running.
      let partial = chunks.join(''); if (partial.length > 65536) partial = partial.slice(0, 65536) + '\n…[truncated]';
      _waliosDrop(k, true).then(() => { k.busy = false; resolve({ result: why + (partial ? '\n--- partial output ---\n' + partial.replace(/\n+$/, '') : '') + _waliosTakeNotes(k) }); });
    };
    timer = setTimeout(tick, t * 1000);
    if (ctx && ctx.signal) {
      if (ctx.signal.aborted) return kill('Error: walios run aborted (turn stopped).');
      ctx.signal.addEventListener('abort', () => kill('Error: walios run aborted (turn stopped).'), { once: true });
    }
    // Frame channel on fd 1: a host call from a guest program (soffice) is serviced here,
    // answered on stdin, and never shown. The host's time is credited to the deadline.
    // The SAME channel terminal.html uses — one implementation, in walios-backend.js.
    // `mount` is serviced inside it because it needs THIS worker: the bundle is extracted
    // into this guest's filesystem, so it cannot go through _waliosGuestCall.
    const frames = WB.hostChannel({
      worker: w,
      onScreen: push,
      pkgs,                                          // `apk add` -> 'pkg' op -> add-pkg to this worker
      onMountMs: (ms) => { deadline += ms; },        // host time is not the guest's budget
      onCall: (f) => {
        const t0 = Date.now();
        const user = f.op === 'folder' || (f.op === 'dbx' && f.args && f.args.cmd === 'share');
        if (!hostBusy) hostSince = t0;
        hostBusy++; if (user) hostUser++;
        const end = () => { hostBusy--; if (user) hostUser--; deadline += Date.now() - t0; };
        // a host op that READS what the script just wrote (look, page, soffice, dbx share/get,
        // office): the file bridge first writes back what it holds -- a PC folder's bridge keeps
        // written files in memory until a flush, so `cat > p.html && look p.html` read nothing
        // from disk (desktop lean e2e, 2026-11-10)
        const reads = f.op === 'look' || f.op === 'page' || f.op === 'soffice' || f.op === 'office' || f.op === 'edit' || f.op === 'dbx';
        return (reads ? _waliosFlush(k, 3000) : Promise.resolve()).then(() => _waliosGuestCall(f, ctx)).then((o) => { end(); return o; }, (e) => { end(); throw e; });
      },
    });
    w.onmessage = (ev) => {
      if (done) return;
      const m = ev.data;
      if (m.t === 'tar-mounted') { frames.mounted(m); return; }
      if (m.t === 'hostcall') { frames.hostcall(m); return; }     // a /dev/hostcall request (soffice, apk, pip, ...)
      if (m.t === 'out') {
        // Host diagnostics are noise for the model -- EXCEPT the trap report: an exit 139
        // used to arrive with no reason at all, so the model guessed (wrongly) at stack
        // sizes and build flags when the actual cause was one line the host had printed.
        // ...nor the "failed to start" line: a binary the kernel refuses (private memory,
        // stale cached build) surfaced as a bare exit 127 the model read as "not found".
        if (m.fd === 2 && /^\[host\]/.test(m.s) && !WALIOS_HOST_NOTEWORTHY.test(m.s)) return;
        if (m.fd === 1) frames.feed(m.s); else push(m.s);
      } else if (m.t === 'boot') {
        // A fresh kernel downloads and unpacks its images before the script starts; on a phone
        // on mobile data that alone can take minutes. The deadline is the SCRIPT's budget.
        if (m.ms > 0) deadline += m.ms;
        try { w.postMessage({ t: 'stdin-eof' }); } catch (_) {}   // non-interactive: stdin reads get EOF
      } else if (m.t === 'exit') {
        // A backgrounded process DOES outlive the call that started it, deliberately. This
        // briefly reaped everything on exit, to stop `&` being used to dodge the deadline --
        // but that killed the legitimate case with the abusive one. A daemon is precisely a
        // thing whose job is to outlive the command that started it: a local proxy, a
        // server the next call talks to, a warm worker. Suspending the deadline already
        // removed the REASON to background a long build (resume:true continues it), so what
        // was left being prevented was mostly the useful kind.
        //
        // Nothing here is unbounded: the kernel is dropped WALIOS_IDLE_MS (10 min) after
        // this conversation's last walios call, and everything in it goes with it.
        frames.flush();
        let text = chunks.join('');
        if (truncated) text = text.slice(0, 65536) + '\n…[output truncated at 64KB]';
        text = text.replace(/\n+$/, '');
        try { const h = _waliosNotFoundHints(text, pkgs); if (h.length) text += '\n' + h.join('\n'); } catch (_) {}   // Ubuntu-style: which package has the missing command
        text += (text ? '\n' : '') + '[walios exit ' + m.code + (m.ms != null ? ' · ' + Math.round(m.ms) + 'ms' : '') + ']';
        // Drain the OPFS worker's pending change batch (250ms debounce) BEFORE resolving,
        // so every file this run wrote is forwarded — under THIS run's owner — and lands
        // as a touched-file card. Bounded: a missing ack must never hang the tool.
        const out = text || '[no output]';
        _waliosFlush(k, 600).then(async () => {
          let o = out;
          if (memBefore) { try { o += await _memWriteHints(memBefore, memWrote); } catch (_) {} }
          finish(o);
        });
      }
    };
    w.onerror = (e) => kill('Error: walios worker crashed: ' + ((e && e.message) || e));
    // Resume: the parked root process is still there and its stdout still lands on this
    // worker's 'out' messages, which the handler above is already collecting -- so the only
    // thing needed is the SIGCONT. The run then ends the way any run does, with 'exit'.
    if (wantResume) { k.suspended = false; try { w.postMessage({ t: 'contall' }); } catch (_) {} }
    else w.postMessage(runMsg);
  });
}


// Kernel [host] lines are noise for the model, EXCEPT the ones that say walios just did
// something a Linux box would not -- a crash, a binary it refused, or a limit it hit and
// worked around (no threads in this engine, no sockets, a signal handler it could not
// reach). Hidden, those read as unexplained misbehaviour: an e2e suite sat at 3/7 for
// weeks because "handler set ... default action" went nowhere.
const WALIOS_HOST_NOTEWORTHY = /^\[host\] (trap in pid|pid \d+ failed to start|failed to load|saved kernel snapshot|fatal:|.*(threads are unavailable|defines its own memory|older wali-musl|default action|has a handler but|no WISP bridge|did not finish in|did not answer in|WASI stub|FAILED \(\w+\): the data was NOT saved))/;
function _cacheLayout(allTools, layout) {
  if (!Array.isArray(allTools) || !allTools.length || !layout || !layout.folder || !layout.work) return null;
  const { folder, work } = layout;
  const generic = (text) => String(text)
    .split(' ("' + folder + '")').join('')
    .split(' "' + folder + '"').join('')
    .split('"' + folder + '"').join("this conversation's folder")
    .split(work).join('.work/<chat-id>/');
  const tools = allTools.map(t => t && t.function && typeof t.function.description === 'string'
    ? { ...t, function: { ...t.function, description: generic(t.function.description) } } : t);
  const block = '\n\n## This conversation\n- Its folder is "' + folder + '" (the folder the file tools act in; /root in run_walios).\n- Its working-files folder is "' + work + '" (the .work/<chat-id>/ of the tool descriptions).';
  return { tools, block, folder, work };
}

async function unknownTool(name) {
  const n = String(name || '').trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9_-]*$/.test(n)) {
    try { await _readOrHydrate('sandpie/skills/' + n + '/SKILL.md'); return { result: 'Error: "' + name + '" is a skill, not a tool. Call load_skill({"name":"' + n + '"}) to use it.' }; } catch {}
  }
  return { result: 'Error: unknown tool "' + name + '". Available tools: ' + KNOWN_TOOLS.concat([..._pluginTools.keys()].filter(k => !KNOWN_TOOLS.includes(k))).join(', ') + '.' };
}

// git commands run exactly as written: no clone redirect into .work/, no "already have a checkout"
// refusal, no promotion on commit (removed 2026-11-23: a clone landed in one chat's scratch and
// the next session could not find it).
async function runTool(name, args, ctx) { return _runToolCore(name, args, ctx); }

// ============================================================================
// Supervisor (>>> lean; sandpie-harness-supervisor). Lean has no loop guard, drift reminders
// or metacog nudges. Instead, a cheap side judge looks at the turn when it may be stuck and
// speaks only if it sees something concrete. Backtested 2026-11-07 (docs/analysis/loop-guard,
// c234d4f5): caught 51 of 60 stuck prod turns (current guard 16), 2 of 30 false alarms;
// its message ended 190/190 replayed loops. Replayed 2026-11-10 on 80 long turns: the
// repetition triggers fired on 35 of 41 stuck turns at a median call 7.
//   When:  after a tool round, if (a) the 3rd near-identical call in the last 10 (digits,
//          temp names and walios timings stripped), (b) 3 bad results in a row, (c) the same
//          result 3 times in a row -- or every SUP_EVERY calls. After an "on track" verdict on
//          a repetition, the same repetition gets one second look SUP_SECOND calls later.
//   Judge: one non-streaming request to the conversation's own model, session_id
//          'Supervisor:<session>' (the server keeps it as its own transcript for analysis).
//   Shown: only when it speaks, as a subagent() call + its result, added to the conversation
//          as if the agent had called it (the model cannot call subagent itself: refused).
//   Stop:  enforced. A model that calls another tool after a "stop" (prod 2026-11-12: one
//          ignored 25 stops, ~650 calls) gets its next request with no tools at all, so that
//          round is its answer and the turn ends.
// ============================================================================
const SUP_EVERY = 25, SUP_SECOND = 5, SUP_WINDOW = 10, SUP_RECENT = 12;
const _SUP_SKIP = new Set(['respond', 'write_todos', 'scratch', 'remember', 'recall', 'tool_search', 'subagent', 'ask']);
const _supText = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p && p.text) || '').join('\n') : JSON.stringify(c || '');
const _supNormArgs = (a) => String(a || '').replace(/[0-9]+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 2000);
const _supNormRes = (r) => _supText(r).replace(/^\[r\d+\] /, '').replace(/\[walios exit (\d+) · \d+ms\]/g, '[exit $1]').replace(/[0-9]+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 2000);
const _supBad = (r) => { const t = _supNormRes(r); return !t || t === '[exit #]' || /^(error|traceback)\b|traceback \(most recent|no such file|not found|failed|fatal/i.test(t.slice(0, 240)); };
// The turn's work calls so far, oldest first: { name, args, title, result }.
function _supCalls(messages, from) {
  const res = new Map(), out = [];
  for (let i = from; i < messages.length; i++) { const m = messages[i]; if (m && m.role === 'tool') res.set(m.tool_call_id, m.content); }
  for (let i = from; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls) || m._supervisor) continue;
    for (const tc of m.tool_calls) {
      const name = tc.function && tc.function.name;
      if (!name || _SUP_SKIP.has(name) || !res.has(tc.id)) continue;
      let title = ''; try { title = String(JSON.parse(tc.function.arguments || '{}').title || ''); } catch (_) {}
      out.push({ name, args: String(tc.function.arguments || ''), title, result: res.get(tc.id) });
    }
  }
  return out;
}
// The repetition trigger at the newest call, or null: { kind, sig }.
function _supRepetition(calls) {
  const n = calls.length; if (n < 3) return null;
  const sig = (c) => c.name + '|' + _supNormArgs(c.args);
  const last = calls[n - 1], win = calls.slice(Math.max(0, n - SUP_WINDOW));
  if (win.filter((c) => sig(c) === sig(last)).length >= 3) return { kind: 'same call 3x', sig: 'call:' + sig(last) };
  const l3 = calls.slice(n - 3);
  if (l3.every((c) => _supBad(c.result))) return { kind: '3 bad results', sig: 'bad:' + l3.map(sig).join('||') };
  const r = _supNormRes(last.result);
  if (r && l3.every((c) => _supNormRes(c.result) === r)) return { kind: 'same result 3x', sig: 'res:' + r.slice(0, 400) };
  return null;
}
function _supPrompt(request, calls, earlier) {
  const clip = (s, k) => { s = String(s || ''); return s.length > k ? s.slice(0, k) + ' …[' + (s.length - k) + ' more chars]' : s; };
  const from = Math.max(0, calls.length - SUP_RECENT);
  const tally = {}; for (const c of calls) tally[c.name] = (tally[c.name] || 0) + 1;
  const recent = calls.slice(from).map((c, i) => '#' + (from + i + 1) + ' ' + c.name + (c.title ? ' "' + c.title + '"' : '') + '(' + clip(c.args, 600) + ')\n=> ' + (clip(_supText(c.result).replace(/^\[r\d+\] /, ''), 500) || '(empty)')).join('\n\n');
  return [
    { role: 'system', content: 'You are a supervisor watching an AI agent that works with tools for a user. You step in rarely. Answer with JSON only.' },
    { role: 'user', content:
`Look at what the agent is doing for the user and decide whether to step in.
- "silent" (the default): it is making progress, or you have nothing concrete to add. Most checks should be silent.
- "advise": you see a SPECIFIC problem: it is repeating something that cannot change, misreading a result (e.g. an empty or error result that is actually the answer), working on the wrong thing, or ignoring a cheaper route. Write ONE or TWO sentences to the agent naming exactly what you see and what to do instead. Never generic advice like "be careful" or "stop repeating".
- "stop": continuing is hopeless or wasteful (the same dead end many times, a missing resource it cannot get, your earlier advice ignored). The agent will be told to stop and tell the user what is blocking it. Write that instruction, naming the blocker.
Write the message in the language of the user's request.

USER REQUEST:
${clip(request, 1500)}

Calls so far by tool: ${Object.entries(tally).map(([k, v]) => k + ' ' + v).join(', ')}
${earlier.length ? '\nYOUR EARLIER MESSAGES TO THE AGENT THIS TURN (oldest first):\n' + earlier.map((e) => '- at call #' + e.at + ' (' + e.action + '): ' + e.message).join('\n') + '\n' : ''}
RECENT CALLS (oldest first; #${calls.length} just ran):
${recent}

Reply JSON: {"action":"silent"|"advise"|"stop","message":"<to the agent; empty if silent>"}` }];
}
async function _supJudge(ctx, msgs) {
  const cfg = ctx._agentConfig;
  if (!cfg || !cfg.url) return { error: 'no endpoint' };
  const t0 = Date.now();
  try {
    const body = { model: cfg.model, messages: msgs, stream: false, max_tokens: 8000, temperature: 0, session_id: 'Supervisor:' + ctx._sessionId };
    const sig = AbortSignal.any ? AbortSignal.any([AbortSignal.timeout(120000)].concat(ctx.signal ? [ctx.signal] : [])) : ctx.signal;
    const res = await fetch(cfg.url, { method: 'POST', headers: Object.assign({}, cfg.headers, { 'Content-Type': 'application/json' }), body: JSON.stringify(body), signal: sig });
    const j = await res.json();
    const t = String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
    const m = /\{[\s\S]*\}/.exec(t);
    let v = null; if (m) { try { v = JSON.parse(m[0]); } catch (_) { try { v = JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } catch (_) {} } }
    if (!v || !v.action) return { error: 'unparsable: ' + t.slice(0, 200), ms: Date.now() - t0, raw: t };
    const action = String(v.action).toLowerCase().replace(/^advice$/, 'advise');
    return { action: /^(silent|advise|stop)$/.test(action) ? action : 'silent', message: String(v.message || '').trim(), ms: Date.now() - t0, raw: t };
  } catch (e) { return { error: String((e && e.message) || e), ms: Date.now() - t0 }; }
}
// After a tool round: maybe judge; if the judge speaks, add a subagent() call + result.
async function _supervise(ctx, messages, turnStart, emitAdded) {
  const st = ctx._sup || (ctx._sup = { checkedAt: 0, okSigs: new Map(), earlier: [] });
  const calls = _supCalls(messages, turnStart);
  const n = calls.length;
  if (st.stopAt != null && n > st.stopAt && !ctx._supHalt) {
    ctx._supHalt = true;   // runAgent: the next request offers no tools
    try { self.postMessage({ type: 'forward-to-page', payload: { type: 'supervisor-check', meta: { conv: ctx._conversation_file_name || '', calls: n, trigger: 'ignored stop', action: 'halt', ms: 0 } } }); } catch (_) {}
    return;
  }
  if (!n || n === st.checkedAt) return;
  let trigger = null;
  const rep = _supRepetition(calls);
  if (rep) {
    const okAt = st.okSigs.get(rep.sig);   // judged on track before: one second look, SUP_SECOND later
    if (okAt === undefined || (okAt >= 0 && n - okAt >= SUP_SECOND)) trigger = rep.kind + (okAt >= 0 ? ' (second look)' : '');
  }
  if (!trigger && n >= SUP_EVERY && Math.floor(n / SUP_EVERY) > Math.floor(st.checkedAt / SUP_EVERY)) trigger = 'every ' + SUP_EVERY + ' calls';
  if (!trigger) return;
  st.checkedAt = n;
  // the user's request: the turn's first real user message
  let request = '';
  for (let i = turnStart; i >= 0; i--) { const m = messages[i]; if (m && m.role === 'user' && !m._loadedImage) { request = _supText(m.content); break; } }
  const v = await _supJudge(ctx, _supPrompt(request, calls, st.earlier));
  try { self.postMessage({ type: 'forward-to-page', payload: { type: 'supervisor-check', meta: { conv: ctx._conversation_file_name || '', calls: n, trigger, action: v.action || 'error', ms: v.ms || 0, error: v.error || undefined } } }); } catch (_) {}
  // a repetition gets a first check and ONE second look SUP_SECOND calls later (after "silent"
  // in case it was wrong, after advice to see whether it took); then only the 25-call backstop
  if (rep && trigger.startsWith(rep.kind)) st.okSigs.set(rep.sig, /second look/.test(trigger) ? -1 : n);
  if (v.error || v.action === 'silent' || !v.message) return;
  st.earlier.push({ at: n, action: v.action, message: v.message });
  if (v.action === 'stop' && st.stopAt == null) st.stopAt = n;
  // As if the agent had called subagent(): the call, then its result -- shown as a tool box,
  // kept in the conversation, and read by the model on the next round.
  const id = 'sup_' + Math.random().toString(36).slice(2, 10);
  const tc = { id, type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ agent: 'supervisor', reason: trigger, title: v.action === 'stop' ? 'Supervisor: stop and report' : 'Supervisor: advice' }) } };
  const am = { role: 'assistant', content: '', tool_calls: [tc], _supervisor: true };
  messages.push(am); await emitAdded(am);
  ctx.emit({ type: 'tool_started', tc });
  const body = (v.action === 'stop'
    ? '[Supervisor, on behalf of the user] Stop working on this now. ' + v.message + ' Do not call any more tools: reply to the user with what you were doing, what is blocking you, and what you suggest.'
    : '[Supervisor, on behalf of the user] ' + v.message);
  ctx.emit({ type: 'tool_result', id, result: body });
  const tm = { role: 'tool', tool_call_id: id, content: body };
  messages.push(tm); await emitAdded(tm);
}

async function _runToolCore(name, args, ctx) {
  if (name === 'subagent') return { result: 'Error: subagent is run by the app (the supervisor), not a tool you can call. Continue with your task.' };
  const convFileName = ctx._conversation_file_name || 'unknown';
  // Conversation folder on this PC: copying in lands in that folder, and share reads from it.
  if (_pcFolder(ctx) && name === 'copy_to_workspace') return _pcCopyIn(args, ctx);
  if (_cfFolder(ctx) && name === 'copy_to_workspace') return _cfCopyIn(args || {}, ctx);
  // Conversation in a Dropbox folder: the share reads the file/folder from Dropbox as its source.
  if (_cfFolder(ctx) && name === 'share' && !(args && args.source)) {
    const cf = _cfFolder(ctx);
    try { args = Object.assign({}, args, { source: await _dbxShareSource(_cfAbs(String((args && args.path) || '.'), cf), !!cf.team) }); }
    catch (e) { return { result: _cfErr(e) }; }
  }
  if (_pcFolder(ctx) && name === 'share' && !(args && args.source)) args = Object.assign({}, args, { pc: { root: _pcFolder(ctx), path: _pcPath(args && args.path, _pcFolder(ctx)) } });
  // Located keys ("pc:…", "cloud:…": what cards and "loaded earlier" notes hand back) as path
  // arguments, for every tool at once.
  const located = _locArgs(name, args, ctx);
  if (located.error) return { result: located.error };
  args = located.args;
  // Conversation folder in the workspace: resolve every path argument inside it.
  const contained = _wsContain(name, args, ctx);
  if (contained.error) return { result: contained.error };
  args = contained.args;
  // Secrets (secrets-worker.js): placeholders → real values for shell/python/walios,
  // the write-back rule for files a secret was read from, and the vault read guard.
  // Runs on the RESOLVED paths, so reads and writes key a file the same way.
  if (self.SandpieSecretsWorker) {
    const sp = self.SandpieSecretsWorker.prepare(name, args, ctx);
    if (sp.error) return { result: sp.error };
    args = sp.args;
    args = await _rebindOwnSessionCopies(name, args, ctx);   // saved copies of the user's session JWT → the live one
  }
  // Registered tools (Sandpie.registerTool) win over the built-in switch.
  { const h = _pluginTools.get(name); if (h) return _runPluginTool(h, name, args, ctx); }
  switch (name) {
    case 'write_skill':   return tool_write_skill(args, ctx);
    case 'write_routine': return tool_write_routine(args, ctx);
    case 'run_python':    return { result: _NO_RUN_PYTHON };   // removed 2026-11-08: Python is python3 in run_walios
    case 'shell':         return tool_shell(args, ctx);
    case 'bash':         return tool_bash(args, ctx);
    case 'screen':        return tool_screen(args, ctx);
    case 'run_walios': case 'walios': { // 'walios' = the pre-verb name, kept for older conversations and model habit
      // Serialise runs WITHIN a conversation (they share one kernel and its /root state);
      // different conversations run on their own kernels, in parallel (see _walios).
      const key = _waliosKey(ctx);
      // `look` in the script collects its pictures here; they ride back on this result
      const run = async () => {
        ctx._lookImages = [];
        try {
          const r = await tool_walios(args, ctx);
          const ims = ctx._lookImages || [];
          if (ims.length && r && typeof r === 'object') {
            r.images = (r.images || []).concat(ims.slice(0, LOOK_MAX));
            if (ims.length > LOOK_MAX && typeof r.result === 'string') r.result += '\n[look: only the first ' + LOOK_MAX + ' of ' + ims.length + ' images are attached; look at the rest in another run]';
          }
          return r;
        } finally { ctx._lookImages = null; }
      };
      const q = (_waliosQueues.get(key) || Promise.resolve()).then(run, run);
      _waliosQueues.set(key, q);
      q.then(() => { if (_waliosQueues.get(key) === q) _waliosQueues.delete(key); }, () => {});
      return q; }
    case 'run_vm': {   // one at a time per conversation: the copy in/out around a command must not interleave
      const key = 'vm:' + _vmConv(ctx);
      const q = (_waliosQueues.get(key) || Promise.resolve()).then(() => tool_run_vm(args, ctx), () => tool_run_vm(args, ctx));
      _waliosQueues.set(key, q);
      q.then(() => { if (_waliosQueues.get(key) === q) _waliosQueues.delete(key); }, () => {});
      return q; }
    case 'show_artifact': return tool_show_artifact(args, ctx);
    case 'share':         return tool_share(args, ctx);
    case 'html_console':  return tool_html_console(args, ctx);
    case 'screenshot':    return tool_screenshot(args, ctx);
    case 'page':          return tool_page(args, ctx);
    case 'ocr':           return tool_ocr(args, ctx);
    case 'diagram':       return tool_diagram(args, ctx);
    case 'change_folder': return tool_change_folder(args, ctx);
    case 'ask':           return tool_ask(args, ctx);
    case 'load_image':    return tool_load_image(args, ctx);
    case 'load_skill':    return tool_load_skill(args, ctx);
    case 'read_file':     return tool_read_file({...args, _conv: convFileName}, ctx);
    case 'read_output':   return tool_read_output(args, ctx);
    case 'list_files':    return tool_list_files(args, ctx);
    case 'search':        return tool_search(args, ctx);
    case 'web_search':    return tool_web_search(args, ctx);
    case 'read_url':      return tool_read_url(args, ctx);
    case 'copy_to_workspace': return tool_copy_to_workspace(args, ctx);
    case 'pyodide':       return { result: _NO_RUN_PYTHON };          // former wire name of run_python (older conversations)
    case 'write_file':    return tool_write_file({...args, _conv: convFileName}, ctx);
    case 'edit_file':     return tool_edit_file(args, ctx);
    case 'delete_file':   return tool_delete_file(args, ctx);
    case 'remember':      return tool_remember(args, ctx);
    case 'recall':        return tool_recall(args, ctx);
    case 'secrets':       return self.SandpieSecretsWorker ? self.SandpieSecretsWorker.tool(args, ctx) : { result: 'Error: secrets are unavailable in this session.' };
    default:              return unknownTool(name);
  }
}

// Every tool result passes through here before the model (or the page) sees it:
// known secret values become {{secret:NAME}} and new ones are registered. If the
// check itself fails, the output is withheld rather than passed through unchecked.
async function runToolGuarded(name, args, ctx) {
  const out = await runTool(name, args, ctx);
  if (!self.SandpieSecretsWorker) return out;
  try { return await self.SandpieSecretsWorker.result(name, out, ctx); }
  catch (e) {
    console.warn('[secrets] output check failed:', e && e.message);
    return { result: 'Error: the tool ran, but its output could not be checked for secrets, so it is withheld. Try again.' };
  }
}

// ============================================================
// Auto-retry for transient upstream errors.
// ============================================================
// 413 (Payload Too Large) is deliberately NOT retryable: resending the same
// oversized body can't shrink it, so retrying would loop. A provider that caps
// request size answers 413 and the error surfaces immediately (non-retryable).
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
function isRetryableError(e) {
  if (!e || e.name === 'AbortError') return false;
  if (typeof e.status === 'number' && RETRYABLE_STATUS.has(e.status)) return true;
  if (e instanceof TypeError) return true;
  return false;
}
// An over-context rejection: the request exceeded the model's window. Arrives
// as HTTP 413 (some providers) OR as a mid-stream/body error — usually code 400
// — whose message says so ("maximum context length…", "context_length_exceeded",
// "reduce the length of the messages"). Both mean the same thing and take the
// same cure: fold and retry. Keyed on the MESSAGE, not just status, because
// providers disagree on the code (400/422/413) for this condition.
function isContextOverflowError(e) {
  if (!e) return false;
  if (e.status === 413) return true;
  const m = String((e && e.message) || '');
  return /context[_ ]length|maximum context|reduce the length|too many tokens|prompt is too long|exceeds the available context|exceed_context_size/i.test(m);
}
// Convert an in-stream provider error object ({code, message} — OpenRouter's
// mid-stream error event, per-choice error, or a bare JSON error body on a 200)
// into a throwable with `status` set so isRetryableError can classify it. An
// upstream connect timeout / transient failure with no usable numeric code maps
// to 502 so it retries; a genuine 4xx (bad request, key…) surfaces immediately.
function _sseErrorToThrow(errObj) {
  const code = errObj && (errObj.code ?? errObj.status);
  const msg = (errObj && (errObj.message || errObj.msg)) || 'provider reported an error mid-stream';
  const status = (typeof code === 'number' && code >= 400 && code < 600) ? code : 502;
  return Object.assign(new Error('Provider stream error: ' + msg), { status });
}
function swSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(id); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  });
}
// One-shot silent re-mint of an expired managed session token (JWT). The token
// lapses while the SSO cookie stays valid, so /auth/token — cookie-authed and
// same-origin — returns a fresh one. A same-origin worker fetch carries the
// (HttpOnly) SSO cookie automatically. Returns null if the SSO session is gone.
async function _refreshAuthToken(url) {
  try {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    return (d && d.token) || null;
  } catch (_) { return null; }
}

// Shared provider-call retry: exponential backoff on transient/5xx/network
// errors (never gives up — same as a standard completion, so a 504 never drops
// the work) plus a single transparent managed-token re-mint on 401. `attemptFn`
// runs ONE call against `headers` (mutated in place on re-mint so later attempts
// reuse the fresh token) and throws on failure with Error.status set for HTTP.
// EVERY provider call routes through here — main generation (via the
// round loop), and compaction — so none of them can block a turn on a transient
// failure that the others would have retried. Throws 'aborted' if the signal fires.
async function _withProviderRetry(ctx, headers, label, attemptFn) {
  const BACKOFF_MS = [1000, 2000, 5000, 10000];
  const RETRY_BUDGET_MS = 300000;   // stop after 5 min of consecutive retryable failures
  let authRefreshed = false;   // at most one transparent token re-mint
  let degenRetries = 0;        // a model that loops on every attempt must not retry forever
  let firstRetryAt = 0;        // wall clock of the current retry streak
  for (let attempt = 0; ; attempt++) {
    if (ctx.signal?.aborted) throw new Error('aborted');
    try {
      if (attempt > 0) ctx.emit({ type: 'info', message: null });
      return await attemptFn(headers);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      // Managed session token expired → re-mint from the still-valid SSO cookie
      // and retry once. A fresh token that still 401s means the SSO session is
      // gone — surface it.
      if (e && e.status === 401 && ctx._authRefreshUrl && !authRefreshed) {
        authRefreshed = true;
        const tok = await _refreshAuthToken(ctx._authRefreshUrl);
        if (tok) {
          headers['Authorization'] = 'Bearer ' + tok;
          self.postMessage({ type: 'managed-token-refreshed', token: tok });
          continue;
        }
        ctx.emit({ type: 'session_expired', message: 'Session expired — redirecting to login…' });
      }
      // Managed provider (routed through the sandpie server): a 404 is a
      // server-side condition — a catalog/routing misconfig or a mid-deploy
      // window — never the user's fault, and the admin fix hot-reloads. Treat
      // it like a 429 and keep retrying. Personal providers keep 404 fatal:
      // there it usually means a typo'd endpoint URL that no retry can fix.
      if (e && e.degeneration && ++degenRetries > 2) {
        throw Object.assign(new Error('The model kept producing looping output (3 attempts) — stopped. ' + e.message), { degeneration: true });
      }
      const managed404 = !!(e && e.status === 404 && ctx._authRefreshUrl);
      if (!isRetryableError(e) && !managed404) throw e;
      // Long outage (e.g. the local model's tunnel down): a visible failure after a
      // bounded window beats an invisible multi-hour spinner. Thrown WITHOUT e.status
      // (plain Error) so no downstream isRetryableError() check retries it again.
      if (!firstRetryAt) {
        firstRetryAt = Date.now();
      } else if (Date.now() - firstRetryAt > RETRY_BUDGET_MS) {
        throw new Error(label + ' has been failing for ' + Math.round(RETRY_BUDGET_MS / 60000) + ' minutes (last: ' + (e.status || 'network') + (e.message ? ' - ' + String(e.message).slice(0, 140) : '') + '). Stopped retrying - check the provider and resend.');
      }
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      // Flaky providers throw transient 5xx constantly and the retry usually
      // succeeds within a couple of seconds — a popup for every blip is noise.
      // Stay silent for the first two errors; surface it from the 3rd error on
      // (attempt is 0-based) or when the wait is long enough (≥10s) to explain.
      if (attempt >= 2 || delay >= 10000) {
        ctx.emit({ type: 'info', message: `${label} error (${e.status || 'network'}) — retrying in ${delay / 1000}s… (attempt ${attempt + 1})` });
      }
      await swSleep(delay, ctx.signal);
    }
  }
}

async function streamOneRoundWithRetry(reqUrl, headers, body, ctx) {
  return _withProviderRetry(ctx, headers, 'Provider', (hdrs) => {
    ctx._hermesMode = body && body._hermesMode;
    return streamOneRound(reqUrl, hdrs, body, ctx);
  });
}

function parseLeakedToolCalls(text) {
  const toolCalls = [];
  if (typeof text !== 'string' || text.indexOf('<|tool_call') === -1) return { toolCalls, stripped: text };
  const callRe = /<\|tool_call_begin\|>\s*functions\.([A-Za-z0-9_.\-]+):(\d+)\s*<\|tool_call_argument_begin\|>([\s\S]*?)<\|tool_call_end\|>/g;
  let m;
  while ((m = callRe.exec(text)) !== null) {
    const [, name, idx, rawArgs] = m;
    toolCalls.push({ id: 'call_' + (++_toolCallSeq), type: 'function', function: { name, arguments: (rawArgs || '').trim() } });
  }
  const stripped = text.replace(/<\|tool_calls_section_begin\|>[\s\S]*?<\|tool_calls_section_end\|>/g, '').replace(/<\|tool_calls_section_begin\|>[\s\S]*$/g, '').trim();
  return { toolCalls, stripped };
}

// Blob-form tool calls for write_file / edit_file. The payload rides in the
// message body as RAW text between sentinels, so the model never has to escape
// newlines / quotes / backslashes into a JSON string — the #1 tool-call failure
// mode on weaker models. We extract the raw text and build the call's arguments
// by JSON.stringify-ing it OURSELVES, so the escaping is always correct.
//   write_file:  <|write_file:PATH|>\n…content…\n<|end_write_file|>
//   edit_file:   <|edit_file:PATH|>\n<<<<<<< SEARCH\n…old…\n=======\n…new…\n>>>>>>> REPLACE\n<|end_edit_file|>
// One SEARCH/REPLACE per edit block; multiple blocks ⇒ multiple calls, in order.
function parseBlobToolCalls(text) {
  const toolCalls = [];
  if (typeof text !== 'string' || (text.indexOf('<|write_file:') === -1 && text.indexOf('<|edit_file:') === -1)) {
    return { toolCalls, stripped: text };
  }
  const blockRe = /<\|(write_file|edit_file):([^\n|]+?)(\|overwrite)?\|>([\s\S]*?)<\|end_\1\|>/g;
  const srRe = /<{5,9} SEARCH\r?\n([\s\S]*?)\r?\n={3,}\r?\n([\s\S]*?)\r?\n>{5,9} REPLACE/;
  const spans = [];   // consumed [start,end) ranges, stripped from content afterward
  let m;
  while ((m = blockRe.exec(text)) !== null) {
    const [full, kind, rawPath, owFlag, body] = m;
    const path = rawPath.trim();
    if (!path) continue;
    let args;
    if (kind === 'write_file') {
      // Drop only the single newline adjacent to each sentinel; keep the rest byte-exact.
      args = { path, content: body.replace(/^\r?\n/, '').replace(/\r?\n$/, '') };
      if (owFlag) args.overwrite = true;   // <|write_file:PATH|overwrite|> variant
    } else {
      const sr = srRe.exec(body);
      if (!sr) continue;   // malformed edit body → leave as text so the model can retry
      args = { path, old_str: sr[1], new_str: sr[2] };
    }
    toolCalls.push({ id: 'call_blob_' + (++_toolCallSeq), type: 'function', function: { name: kind, arguments: JSON.stringify(args) } });
    spans.push([m.index, m.index + full.length]);
  }
  let stripped = text;
  for (let i = spans.length - 1; i >= 0; i--) stripped = stripped.slice(0, spans[i][0]) + stripped.slice(spans[i][1]);
  return { toolCalls, stripped: stripped.trim() };
}

// Blob-form walios calls: <|walios|>\n…script…\n<|end_walios|> (or <|walios:90|>
// for a per-call timeout in seconds). The script rides as RAW text — the model
// never JSON-escapes it. Multiple blocks ⇒ multiple calls, in order.
function parseWaliosBlobCalls(text) {
  const toolCalls = [];
  if (typeof text !== 'string' || text.indexOf('<|walios') === -1) return { toolCalls, stripped: text };
  const blockRe = /<\|walios(?::(\d+))?\|>([\s\S]*?)<\|end_walios\|>/g;
  const spans = [];
  let m;
  while ((m = blockRe.exec(text)) !== null) {
    const [full, tmo, body] = m;
    const args = { script: body.replace(/^\r?\n/, '').replace(/\r?\n$/, '') };
    if (tmo) args.timeout = Number(tmo);
    toolCalls.push({ id: 'call_walios_' + (++_toolCallSeq), type: 'function', function: { name: 'run_walios', arguments: JSON.stringify(args) } });
    spans.push([m.index, m.index + full.length]);
  }
  let stripped = text;
  for (let i = spans.length - 1; i >= 0; i--) stripped = stripped.slice(0, spans[i][0]) + stripped.slice(spans[i][1]);
  return { toolCalls, stripped: stripped.trim() };
}

// The shell tool (desktop app) takes its script in "command" or in blob form — the blob
// needs no JSON escaping of long PowerShell:
//   <|shell|>\n…script…\n<|end_shell|>
//   <|shell apps timeout=120 cwd=sub|> … <|end_shell|>   (options in the opener, any order;
//   <|shell:120|> also sets the timeout). Multiple blocks ⇒ multiple calls, in order.
// A round may also carry native shell calls without a script (the model "calls" shell and
// writes the blob in its text): those get the blobs, in order.
function parseShellBlobs(text) {
  const blobs = [];
  if (typeof text !== 'string' || text.indexOf('<|shell') === -1) return { blobs, stripped: text };
  const blockRe = /<\|shell(?::(\d+))?((?:\s+[a-z_]+(?:=[^\s|]+)?)*)\s*\|>([\s\S]*?)<\|end_shell\|>/g;
  const spans = [];
  let m;
  while ((m = blockRe.exec(text)) !== null) {
    const [full, tmo, opts, body] = m;
    const args = { command: body.replace(/^\r?\n/, '').replace(/\r?\n\s*$/, '') };
    if (tmo) args.timeout = Number(tmo);
    for (const o of String(opts || '').trim().split(/\s+/).filter(Boolean)) {
      const [k, v] = o.split('=');
      if (k === 'apps') args.apps = v == null ? true : v !== 'false';
      else if (k === 'timeout' && v) args.timeout = Number(v);
      else if (k === 'cwd' && v) args.cwd = v.replace(/^["']|["']$/g, '');
    }
    blobs.push(args);
    spans.push([m.index, m.index + full.length]);
  }
  let stripped = text;
  for (let i = spans.length - 1; i >= 0; i--) stripped = stripped.slice(0, spans[i][0]) + stripped.slice(spans[i][1]);
  return { blobs, stripped: stripped.trim() };
}
// Native calls first: a shell call without a script takes the next blob; blobs left over
// become calls of their own, after the native ones.
function attachShellBlobs(toolCalls, content) {
  const { blobs, stripped } = parseShellBlobs(content);
  if (!blobs.length) return { toolCalls, content };
  const out = toolCalls.slice();
  for (const tc of out) {
    if (!blobs.length) break;
    if (!tc || !tc.function || String(tc.function.name || '').replace(/^functions\./, '') !== 'shell') continue;
    let a = {}; try { a = JSON.parse(tc.function.arguments || '{}') || {}; } catch (_) {}
    if (a.command && String(a.command).trim()) continue;
    const b = blobs.shift();
    for (const k of ['apps', 'timeout', 'cwd']) if (b[k] == null && a[k] != null) b[k] = a[k];
    tc.function.arguments = JSON.stringify(b);
  }
  for (const b of blobs) out.push({ id: 'call_shell_' + (++_toolCallSeq), type: 'function', function: { name: 'shell', arguments: JSON.stringify(b) } });
  return { toolCalls: out, content: stripped };
}

function scrubFramingTokens(s) { return typeof s === 'string' ? s.replace(/<\|[\s\S]*?\|>/g, '').replace(/<｜[\s\S]*?｜>/g, '') : s; }

// FRAMING LEAK in a STRING ARGUMENT. GLM-family models emit tool calls as text
// (`<tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value>...</tool_call>`) and
// occasionally RESTART the opener mid-value: seen live 2026-09-07 (GLM-5.3-Flash,
// transcript turn 27605) -- `<tool_call>respond<arg_key>text</arg_key><arg_value>` was
// emitted twice inside one call, the provider's non-nesting parser took the whole
// span up to the single closer as the value, and the user saw the reply twice with
// the raw marker between the copies. 7 such turns in the week before this fix.
// Rule: everything up to and including the LAST opener is a discarded false start;
// the final segment is the one the model actually closed. Trailing closers and any
// dangling `<arg_key>` tail are stripped. -> { text, leaked }
function scrubArgFraming(text) {
  if (typeof text !== 'string' || text.indexOf('<') < 0) return { text, leaked: false };
  const hasMarker = /<tool_call>|<\/tool_call>|<arg_value>|<\/arg_value>|<arg_key>/.test(text);
  if (!hasMarker) return { text, leaked: false };
  let t = text;
  const lastCall = t.lastIndexOf('<tool_call>');
  if (lastCall >= 0) {
    // RESTARTED OPENER: the value is whatever follows the last opener's <arg_value> (or its
    // <arg_key>..</arg_key> block, or the bare opener) -- the earlier copy is the false start.
    const val = t.indexOf('<arg_value>', lastCall);
    const key = t.indexOf('</arg_key>', lastCall);
    if (val >= 0) t = t.slice(val + '<arg_value>'.length);
    else if (key >= 0) t = t.slice(key + '</arg_key>'.length);
    else t = t.slice(lastCall + '<tool_call>'.length);
  } else if (t.startsWith('<arg_value>')) {
    t = t.slice('<arg_value>'.length);
  }
  // NO opener: the value ENDS at the first closer -- what follows is a dangling second argument
  // the parser failed to split off (`...</arg_value><arg_key>language</arg_key><arg_value>en`).
  const tail = t.indexOf('</arg_value>');
  if (tail >= 0) t = t.slice(0, tail);
  t = t.replace(/<\/?tool_call>/g, '').replace(/<arg_key>[\s\S]*$/, '');
  return { text: t.trim(), leaked: true };
}

function firstBalancedObject(s) {
  const start = s.indexOf('{'); if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
    else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}


function parseHermesToolCalls(text) {
  const toolCalls = [];
  if (typeof text !== 'string') return { toolCalls, stripped: text };
  const callRe = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g;
  let m;
  // idx replaced by module-scope _toolCallSeq
  while ((m = callRe.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && parsed.name) {
        toolCalls.push({
          id: 'call_hermes_' + (++_toolCallSeq),
          type: 'function',
          function: {
            name: String(parsed.name),
            arguments: JSON.stringify(parsed.arguments || {})
          }
        });
      }
    } catch (_) {}
  }
  if (toolCalls.length === 0) {
    const altRe = /<tool_call>([\s\S]*?)<\/tool_call>/g;
    while ((m = altRe.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(m[1].trim());
        if (parsed && parsed.name) {
          toolCalls.push({
            id: 'call_hermes_' + (++_toolCallSeq),
            type: 'function',
            function: {
              name: String(parsed.name),
              arguments: JSON.stringify(parsed.arguments || {})
            }
          });
        }
      } catch (_) {}
    }
  }
  const stripped = text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<tool_call>/g, '').replace(/<\/tool_call>/g, '').trim();
  return { toolCalls, stripped };
}

// Recovery parser for Anthropic-style function-call XML that some served models
// (e.g. GLM / DeepSeek variants) emit as TEXT instead of structured tool_calls,
// often wrapped in their own special tokens rendered with FULLWIDTH pipes, e.g.
//   <｜DSML｜tool_calls><｜DSML｜invoke name="walios"><｜DSML｜parameter name="timeout">30</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>
// Also matches the plain <function_calls><invoke>…</invoke> shape. Framing-agnostic:
// keys on `invoke name="…"` / `parameter name="…"`, tolerating any wrapper token
// (ASCII or fullwidth) around the tag names. An invoke with no parameters yields
// {} so the call still fires (the empty-invoke leak seen live). Same class as
// parseLeakedToolCalls / parseHermesToolCalls; only runs when no real tool_calls.
function parseInvokeToolCalls(text) {
  const toolCalls = [];
  if (typeof text !== 'string' || !/\binvoke\s+name\s*=\s*"/i.test(text)) return { toolCalls, stripped: text };
  const invokeRe = /<[^>]*?\binvoke\s+name\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\s*\/[^>]*?\binvoke\b[^>]*>/gi;
  const paramRe  = /<[^>]*?\bparameter\s+name\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\s*\/[^>]*?\bparameter\b[^>]*>/gi;
  const spans = [];
  let m;
  while ((m = invokeRe.exec(text)) !== null) {
    const name = m[1], body = m[2] || '', args = {};
    let p; paramRe.lastIndex = 0;
    while ((p = paramRe.exec(body)) !== null) args[p[1]] = p[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    toolCalls.push({ id: 'call_invoke_' + (++_toolCallSeq), type: 'function', function: { name: String(name), arguments: JSON.stringify(args) } });
    spans.push([m.index, m.index + m[0].length]);
  }
  let stripped = text;
  for (let i = spans.length - 1; i >= 0; i--) stripped = stripped.slice(0, spans[i][0]) + stripped.slice(spans[i][1]);
  // Drop any leftover tool_calls / function_calls wrapper framing.
  if (spans.length) stripped = stripped.replace(/<\s*\/?\s*[^>]*?(?:tool_calls|function_calls)\b[^>]*>/gi, '').trim();
  return { toolCalls, stripped };
}

function normalizeToolArgs(raw) {
  const s0 = raw == null ? '' : String(raw);
  // Already-valid JSON short-circuits regardless of content: a legit string value
  // may itself contain "<|" (e.g. blob-written file content), which must NOT be scrubbed.
  try { JSON.parse(s0); return s0; } catch (_) {}
  const s = scrubFramingTokens(s0).trim(); if (!s) return '{}';
  const tryParse = (t) => { try { return JSON.stringify(JSON.parse(t)); } catch (_) { return null; } };
  const escStray = (t) => t.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
  let out = tryParse(s) || tryParse(escStray(s));
  if (out) return out;
  const obj = firstBalancedObject(s);
  if (obj) { out = tryParse(obj) || tryParse(escStray(obj)); if (out) return out; }
  return '{}';
}

// ── RunawayRepeatDetector (tool-call ARGUMENT loops) ────────────────────────
// DegenerationDetector reads content/reasoning only; tool-call arguments are
// code/data, where its trigram + identical-line signals would false-positive
// (5 "</div>" lines in a row is normal HTML). The failure seen in args is a
// short unit repeated until max_tokens: `..\\..\\..\\…` thousands of times in
// a run_python path. Signal: the stream is periodic with period p <= maxPeriod
// for >= tripChars consecutive chars. run[p] counts consecutive chars equal to
// the char p back; O(maxPeriod)/char, constant memory.
// Calibrated on all 28,113 prod tool calls >= 500 chars (2026-10-29): longest
// legit run 2,415 chars (a "─" banner); the 14 runaway calls ran 19,699-
// 99,714 chars (..\\ paths, "machines, machines", "/tmp /tmp", ANSI escapes).
class RunawayRepeatDetector {
  constructor(opts = {}) {
    this.maxPeriod = opts.maxPeriod ?? 64;
    this.tripChars = opts.tripChars ?? 4000;
    this._hist = new Array(this.maxPeriod).fill(null);   // ring of the last maxPeriod chars
    this._pos = 0;
    this._run = new Int32Array(this.maxPeriod + 1);
    this.chars = 0;
    this.tripped = false;
    this.reason = null;
  }

  push(delta) {
    if (this.tripped || !delta) return;
    const P = this.maxPeriod, h = this._hist, run = this._run;
    for (const ch of String(delta)) {
      for (let p = 1; p <= P; p++) {
        if (h[(this._pos - p + P) % P] === ch) {
          if (++run[p] >= this.tripChars) {
            const unit = [];
            for (let k = p; k >= 1; k--) unit.push(h[(this._pos - k + P) % P]);
            this.tripped = true;
            this.reason = `tool-call arguments repeat a ${p}-char unit for ${run[p]}+ chars: "${unit.join('').slice(0, 40)}"`;
            return;
          }
        } else run[p] = 0;
      }
      h[this._pos] = ch;
      this._pos = (this._pos + 1) % P;
      this.chars++;
    }
  }
}

// ── DegenerationDetector (streaming repetition-degeneration detector) ──────
// Cheap O(1)/token signals evaluated incrementally as deltas stream in, valid
// for ANY provider (every stream funnels through streamOneRound):
//   1. sliding-window DISTINCT-TRIGRAM ratio over word trigrams — healthy
//      prose/code stays >= ~0.5; a loop ("de de de de…") collapses toward 0.
//   2. consecutive IDENTICAL-LINE counter (>= 5 identical non-trivial lines).
//   3. LONG-TOKEN repeat counter (same >=20-char token 5x in a row — base64 /
//      hex / URL garbage loops).
// Validated offline against real /admin transcripts: the one real degeneration
// case (uv1hzwjo turn 15373, "de de de…" loop) trips 17% into the stream;
// 1,197 healthy texts from 14 sessions produced 0 false positives; repeated
// code blocks, numbered lists, tables, hashes and base64 blobs do NOT trip.
// Bounded window (400 trigram keys) => constant memory, ~µs per word.
class DegenerationDetector {
  constructor(opts = {}) {
    this.win = opts.window ?? 400;        // trigrams kept in the sliding window
    this.checkEvery = opts.checkEvery ?? 25; // evaluate ratio every N new trigrams
    this.ratioTrip = opts.ratioTrip ?? 0.20; // distinct-trigram ratio below this = bad
    this.lineTrip = opts.lineTrip ?? 5;      // consecutive identical non-trivial lines to trip
    this.tokTrip = opts.tokTrip ?? 5;        // same long token repeated N times in a row
    this.tokMinLen = opts.tokMinLen ?? 20;   // ...and the token must be at least this long
    this.maxPending = opts.maxPending ?? 64; // flush a pending partial word at this length
    this.minWords = opts.minWords ?? 120;    // arm the ratio check after this many words
    this.sustain = opts.sustain ?? 2;        // consecutive bad ratio-checks required to trip
    this.reset();
  }

  reset() {
    this.words = 0;            // total words seen
    this._wbuf = [];           // last 2 words (to form trigrams)
    this._tris = [];           // sliding window of trigram keys
    this._counts = new Map();  // trigram key -> count in window
    this._sinceCheck = 0;
    this._badChecks = 0;
    this._lastRatio = 1;
    this._minRatio = 1;
    this._curLine = null;      // normalized current line
    this._lineRun = 0;
    this._maxLineRun = 0;
    this._lastTok = null;      // last long token (for token-repeat counter)
    this._tokRun = 0;
    this._pending = '';        // partial word held across deltas
    this.tripped = false;
    this.reason = null;
  }

  _normLine(s) {
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  push(delta) {
    if (this.tripped || !delta) return;
    // Split keeping line structure: process line fragments so the line-repeat
    // counter works incrementally across deltas.
    const parts = String(delta).split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) this._endLine();
      this._pushFragment(parts[i]);
    }
  }

  _endLine() {
    const l = this._normLine(this._curLine ?? '');
    if (l.length >= 3) {
      if (l === this._curNorm) {
        this._lineRun++;
      } else {
        this._curNorm = l;
        this._lineRun = 1;
      }
      if (this._lineRun > this._maxLineRun) this._maxLineRun = this._lineRun;
      if (this._lineRun >= this.lineTrip && !this.tripped) {
        this.tripped = true;
        this.reason = `line repeated ${this._lineRun}x: "${l.slice(0, 60)}"`;
      }
    } else {
      this._curNorm = null;
      this._lineRun = 0;
    }
    this._curLine = null;
  }

  _pushFragment(frag) {
    if (!frag) return;
    if (this._curLine === null) this._curLine = '';
    this._curLine += frag;
    // Tokenize with a pending-partial-word buffer so tokenization is
    // IDENTICAL no matter where stream deltas split words (live SSE deltas
    // arrive mid-token). A pending token is flushed early once it exceeds
    // maxPending chars — that is how no-whitespace loops (minified JSON,
    // base64) still get counted instead of buffering forever.
    let buf = this._pending + frag;
    const endsWS = /\s$/.test(buf);
    const toks = buf.split(/\s+/).filter(Boolean);
    this._pending = '';
    if (!endsWS && toks.length) {
      const last = toks.pop();
      if (last.length >= this.maxPending) {
        // Giant token (minified JSON / base64 / no-space loop): split into
        // single CHARACTERS so repetition inside it is visible to the trigram
        // window regardless of where the loop period falls.
        for (const ch of last) toks.push(ch);
      } else {
        this._pending = last; // hold back the incomplete word
      }
    }
    for (const t of toks) {
      this._tok(t);
      if (this.tripped) return;
    }
  }

  _tok(t) {
    const w = t.toLowerCase();
    // Long-token repeat counter: the same long token many times in a row
    // (base64/hex/URL garbage loops). Short words are exempt — natural
    // prose repeats them constantly.
    if (w.length >= this.tokMinLen) {
      if (w === this._lastTok) {
        this._tokRun++;
        if (this._tokRun >= this.tokTrip && !this.tripped) {
          this.tripped = true;
          this.reason = `token repeated ${this._tokRun}x: "${w.slice(0, 40)}…"`;
          return;
        }
      } else {
        this._lastTok = w;
        this._tokRun = 1;
      }
    } else {
      this._lastTok = null;
      this._tokRun = 0;
    }
    this.words++;
    this._wbuf.push(w);
    if (this._wbuf.length === 3) {
      const key = this._wbuf.join(' ');
      this._tris.push(key);
      this._counts.set(key, (this._counts.get(key) || 0) + 1);
      if (this._tris.length > this.win) {
        const old = this._tris.shift();
        const c = this._counts.get(old) - 1;
        if (c <= 0) this._counts.delete(old); else this._counts.set(old, c);
      }
      this._wbuf.shift(); // keep last 2 words so the next trigram slides
      this._sinceCheck++;
      if (this._sinceCheck >= this.checkEvery) {
        this._sinceCheck = 0;
        this._evalRatio();
      }
    }
  }

  _evalRatio() {
    const n = this._tris.length;
    if (!n || this.words < this.minWords) return;
    const ratio = this._counts.size / n;
    this._lastRatio = ratio;
    if (ratio < this._minRatio) this._minRatio = ratio;
    if (ratio < this.ratioTrip) {
      this._badChecks++;
      if (this._badChecks >= this.sustain && !this.tripped) {
        this.tripped = true;
        this.reason = `distinct-trigram ratio ${ratio.toFixed(3)} < ${this.ratioTrip} for ${this._badChecks} checks (window ${n})`;
      }
    } else {
      this._badChecks = 0;
    }
  }

  // Flush any pending partial line/word (call before final check()).
  flush() {
    if (this._pending) { const p = this._pending; this._pending = ''; this._tok(p); }
    if (this._curLine !== null) this._endLine();
  }

  // Snapshot: { tripped, reason, ratio, minRatio, maxLineRepeat, words }
  check() {
    this.flush();
    return {
      tripped: this.tripped,
      reason: this.reason,
      ratio: this._lastRatio,
      minRatio: this._minRatio,
      maxLineRepeat: this._maxLineRun,
      words: this.words,
    };
  }
}

// Scrub lone UTF-16 surrogates from every string in an outgoing LLM payload.
// A memory/skill/attachment/message can carry an unpaired surrogate (half of an
// emoji/symbol pair); JSON.stringify escapes it verbatim as \uD83X and strict
// upstream parsers (NPAW/SGLang) reject the whole request with 400 json_invalid
// "no low surrogate in string" (seen live 2026-09-24, session b8zejpyz). A lone
// surrogate has no visual representation, so dropping it loses nothing legible.
// Applied at every fetch funnel in this worker (chat, compaction, localizer,
// web-search) — measured cost ~0.4 ms on a 300 KB body.
function _scrubSurrogates(v) {
  const scrub = (s) => String(s).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  const walk = (x) => {
    if (typeof x === 'string') return scrub(x);
    if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) x[i] = walk(x[i]); return x; }
    if (x && typeof x === 'object') { for (const k of Object.keys(x)) x[k] = walk(x[k]); return x; }
    return x;
  };
  return (v && typeof v === 'object') ? walk(v) : v;
}

// Local-only wall-clock transition timestamps. No UI or token accounting reads
// these; durations are derived on demand, and missing endpoints mean unknown.
function _createTimestampLog() {
  const turn = { startedAt: Date.now(), requests: [], events: [] };
  let phase = null, phaseEvents = [], request = null;
  const toolStarts = new Map();
  const closePhase = (at) => { if (phase) phaseEvents.push(at, phase + '-end'); phase = null; };
  return {
    turn,
    requestStart() {
      closePhase(Date.now());
      request = { type: 'request-start', at: Date.now() };
      turn.requests.push(request);
    },
    delta(d) {
      if (!d) return;
      const at = Date.now();
      if (request && request.firstDeltaAt == null) request.firstDeltaAt = at;
      const next = (d.reasoning_content != null || d.reasoning != null)
        ? 'thinking' : (typeof d.content === 'string' && d.content ? 'prose' : null);
      if (next && next !== phase) {
        closePhase(at);
        phase = next;
        phaseEvents.push(at, phase + '-start');
      }
      if (d.tool_calls?.length) closePhase(at);
    },
    message(m) {
      if (!m) return;
      const at = Date.now();
      if (m.role === 'assistant') {
        closePhase(at);
        if (phaseEvents.length) m.timestamps = [...(m.timestamps || []), ...phaseEvents];
        phaseEvents = [];
      } else if (m.role === 'tool' && toolStarts.has(m.tool_call_id)) {
        m.timestamps = [toolStarts.get(m.tool_call_id), 'tool-start', at, 'tool-end'];
      }
    },
    toolStart(tc) {
      if (!tc?.id) return;
      closePhase(Date.now());
      const at = Date.now();
      toolStarts.set(tc.id, at);
      turn.events.push({ type: 'tool-start', call: tc.id, at });
    },
    finish(outcome) {
      closePhase(Date.now());
      turn.endedAt = Date.now();
      turn.outcome = outcome;
      if (phaseEvents.length) {
        turn.events.push({ type: 'segment', timestamps: phaseEvents.slice() });
        phaseEvents = [];
      }
      return turn;
    },
  };
}
function _attachTimestampLog(ctx) {
  const log = ctx._timestampLog;
  ctx._takeTimestamps = () => log.finish(ctx.signal?.aborted ? 'stopped' : 'finished');
  const emit = ctx.emit;
  ctx.emit = (ev) => {
    switch (ev?.type) {
      case 'delta': log.delta(ev.delta); break;
      case 'message_added': log.message(ev.message); break;
      case 'tool_started': log.toolStart(ev.tc); break;
    }
    return emit(ev);
  };
}
// The model receives a clean message shape even when a caller bypasses the
// normal page-side history projection or a context-transform preserves fields.
function _stripTimestampFields(m) {
  if (!m || typeof m !== 'object') return m;
  const { timestamps, ...clean } = m;
  return clean;
}

async function streamOneRound(reqUrl, headers, body, ctx) {
  // OpenRouter prompt-cache grouping: pin a stable per-conversation session id
  // (set once in runAgent) so the re-sent prefix across tool rounds caches.
  // Applied here — the single funnel for every generation request, including the
  // 413-compaction retry — rather than only on the first-round body.
  if (ctx && ctx._sessionId) body.session_id = ctx._sessionId;
  // Conversation title for the server-side transcript capture (/admin).
  if (ctx && ctx._conversationTitle) body.conversation_title = ctx._conversationTitle;
  // Chat turns are always captured server-side (>>> incognito was removed 2026-11-19);
  // only internal page calls (memory doctor, graders) send incognito, and not through here.
  if (body.incognito) delete body.incognito;
  ctx?._timestampLog?.requestStart();
  const payload = JSON.stringify(_scrubSurrogates({ ...body, messages: body.messages?.map(_stripTimestampFields) }));
  // We deliberately do NOT pre-block oversized bodies here: some providers cap the
  // request body (~1 MB) and reply 413, others don't. So let the provider decide and
  // surface its own 413 (handled just below; 413 is non-retryable). We still measure
  // real UTF-8 bytes to include an accurate size in the 413 diagnostic hint.
  let bytes; try { bytes = new Blob([payload]).size; } catch (_) { bytes = payload.length; }
  if (ctx && ctx._presend) {
    const ps = ctx._presend; ctx._presend = null;
    try { ctx.emit({ type: 'presend', fetch_ms: Math.round(performance.timeOrigin + performance.now() - ps.epoch), marks: ps.marks || {}, bytes }); } catch (_) {}
  }
  // Pre-headers watchdog: a connection that dies while waiting for the provider's
  // response headers can leave this fetch pending FOREVER (observed 2026-11-28 with
  // a slow-to-first-byte local model: the socket closed browser-side, the provider
  // finished the generation into the void, and this promise never settled - no
  // retry, no error event, UI stuck on "Preparing response"). Race a 90s
  // no-headers timer: on timeout abort the attempt and throw a RETRYABLE 408 so
  // _withProviderRetry re-issues it. Providers that answer headers within seconds
  // never hit it, and ctx.signal still aborts the fetch instantly on Stop.
  const _hdrCtl = new AbortController();
  const _onHdrStop = () => { try { _hdrCtl.abort(); } catch (_) {} };
  if (ctx.signal.aborted) _onHdrStop(); else ctx.signal.addEventListener('abort', _onHdrStop, { once: true });
  let _hdrTimedOut = false;
  const HEADER_WATCHDOG_MS = 90000;   // vision prefill on CPU takes ~47s and 128K-context text prefill can exceed 12s - 12s killed legitimate requests with spurious 408s
  const _hdrTimer = setTimeout(() => { _hdrTimedOut = true; _onHdrStop(); }, HEADER_WATCHDOG_MS);
  let res;
  try {
    res = await fetch(reqUrl, { method: 'POST', headers, body: payload, signal: _hdrCtl.signal });
  } catch (e) {
    clearTimeout(_hdrTimer);
    ctx.signal.removeEventListener('abort', _onHdrStop);
    if (_hdrTimedOut && !ctx.signal.aborted) {
      ctx.emit({ type: 'info', message: 'Provider took too long to answer - retrying...' });
      throw Object.assign(new Error('provider sent no response headers in 90s'), { status: 408 });
    }
    throw e;
  }
  clearTimeout(_hdrTimer);
  ctx.signal.removeEventListener('abort', _onHdrStop);
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    if (res.status === 413) {
      // Body too large for this provider: the caller folds and retries.
      throw Object.assign(new Error('Payload Too Large'), { status: 413, payloadBytes: bytes });
    }
    throw Object.assign(new Error(res.status + ': ' + text), { status: res.status });
  }
  // If a previous attempt of THIS round already streamed deltas to the UI before
  // failing mid-stream, tell the renderer to reset so the retry doesn't append a
  // duplicate copy of the partial text. _attemptStreamed is cleared at round_start.
  if (ctx && ctx._attemptStreamed) { ctx.emit({ type: 'round_retry' }); ctx._attemptStreamed = false; }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  // TTFT split: mark when the FIRST generated token (content/reasoning/tool-call)
  // arrives; everything after it is decode. The wait before it (already inside the
  // caller's completion_ms window) is prefill. A leading role-only delta doesn't
  // count — only actual generated output starts the decode clock.
  const _pnow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let _firstTokAt = 0;
  let buffer = '', content = '', reasoningText = '';
  // Degeneration detector: fresh per attempt, O(1)/token, bounded window.
  const _degen = new DegenerationDetector();
  const _argRep = new RunawayRepeatDetector();   // tool-call arguments (code/data)
  // Benchmark providers stream deliberately repetitive lorem to stress the
  // client render/loop paths — that would trip the detector on every run. Bypass
  // it (only) for them, matched by model id or endpoint URL containing "bench".
  const _benchMode = /bench/i.test(String(body && body.model || '')) || /bench/i.test(String(reqUrl || ''));
  // Bench-only: measure the SSE RECEIVE rate here in the worker (how fast tokens
  // arrive off the wire, before postMessage to the page). Compare against the
  // page's on-screen live render rate: worker >> page ⇒ the main-thread render
  // loop is the bottleneck; worker ≈ page ⇒ it's the network / server pacing.
  let _benchRecvChars = 0, _benchRecvT0 = 0, _benchRecvLast = 0;
  const toolCalls = []; let usage = null, sawDone = false;
  let finishReason = null, streamErr = null;
  // Stall watchdog: a dead upstream connection can leave reader.read() pending
  // forever with no error event and no [DONE]. If no chunk arrives for STALL_MS,
  // throw a retryable 408 so _withProviderRetry re-issues the request.
  const STALL_MS = 180000;
  const readWithStall = () => {
    let timer;
    return Promise.race([
      reader.read(),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('Provider stream stalled (no data for ' + (STALL_MS / 1000) + 's)'), { status: 408 })), STALL_MS); }),
    ]).finally(() => clearTimeout(timer));
  };
  while (!sawDone && !streamErr) {
    const { done, value } = await readWithStall(); if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n'); buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6); if (data === '[DONE]') { sawDone = true; break; }
      try {
        const parsed = JSON.parse(data);
        // OpenRouter delivers mid-stream failures (upstream connect timeout, provider
        // 5xx…) as an SSE event carrying an `error` object — the HTTP status was
        // already 200 by then, so res.ok can't catch it. Without this check the error
        // is swallowed and the round returns looking like a normal short completion.
        // Throw (below, outside this swallow-all catch) so _withProviderRetry
        // backs off and retries like any other transient provider failure.
        const errObj = (parsed && parsed.error) || (parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].error);
        if (errObj) { streamErr = _sseErrorToThrow(errObj); break; }
        if (parsed && parsed.usage) usage = parsed.usage;
        if (parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].finish_reason) finishReason = parsed.choices[0].finish_reason;
        if (finishReason === 'error') { streamErr = _sseErrorToThrow(null); break; }
        const delta = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].delta;
        if (!delta) continue;
        if (!_firstTokAt && (delta.content || typeof delta.reasoning_content === 'string' || typeof delta.reasoning === 'string' || (delta.tool_calls && delta.tool_calls.length))) {
          _firstTokAt = _pnow();
          // Bench-only: inter-round gap = previous round's stream end → this round's
          // first token. Captures everything sandpie does BETWEEN rounds that the
          // in-stream receive rate can't see: tool execution + request assembly +
          // full-history re-serialization (fixToolPairing) + fetch TTFT. This is the
          // real per-round-boundary cost, independent of the server's round pacing.
          if (_benchMode && ctx && ctx._benchLastStreamEndAt) {
            console.log('[bench] round gap ~' + Math.round(_firstTokAt - ctx._benchLastStreamEndAt) + 'ms (prev round end → this round first token)');
            ctx._benchLastStreamEndAt = 0;
          }
        }
        if (delta.content) {
          if (typeof delta.content === 'string') { content += delta.content; if (!_benchMode) _degen.push(delta.content); }
          else if (Array.isArray(delta.content)) {
            // Mistral (La Plateforme) reasoning models deliver thinking as typed blocks
            // INSIDE delta.content: [{type:'thinking',thinking:[{type:'text',text:...}]}, {type:'text',...}].
            // String-concat would render "[object Object]" garbage, so split them:
            // thinking blocks -> reasoningText (same sink as reasoning_content), text blocks -> content.
            for (const _cb of delta.content) {
              if (_cb && _cb.type === 'thinking' && Array.isArray(_cb.thinking)) {
                for (const _ct of _cb.thinking) { if (_ct && typeof _ct.text === 'string') { reasoningText += _ct.text; if (!_benchMode) _degen.push(_ct.text); } }
              } else if (_cb && _cb.type === 'text' && typeof _cb.text === 'string') { content += _cb.text; if (!_benchMode) _degen.push(_cb.text); }
            }
          }
        }
        if (typeof delta.reasoning_content === 'string') { reasoningText += delta.reasoning_content; if (!_benchMode) _degen.push(delta.reasoning_content); }
        else if (typeof delta.reasoning === 'string') { reasoningText += delta.reasoning; if (!_benchMode) _degen.push(delta.reasoning); }
        if (_benchMode) {
          const _n = (delta.content ? delta.content.length : 0)
                   + (typeof delta.reasoning_content === 'string' ? delta.reasoning_content.length : 0)
                   + (typeof delta.reasoning === 'string' ? delta.reasoning.length : 0);
          if (_n > 0) {
            const _now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            if (!_benchRecvT0) { _benchRecvT0 = _now; _benchRecvChars = _n; _benchRecvLast = _now; }
            else {
              _benchRecvChars += _n;
              if (_now - _benchRecvLast >= 1000) {
                const _s = (_now - _benchRecvT0) / 1000;
                console.log('[bench] worker SSE receive ~' + Math.round((_benchRecvChars / 4) / _s) + ' tok/s (chars/4 over ' + _s.toFixed(1) + 's)');
                _benchRecvLast = _now;
              }
            }
          }
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const i = tc.index || 0;
            if (!toolCalls[i]) toolCalls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) {
              // Defensive dedupe: if the same provider id appears twice (some
              // models reuse call ids across rounds), append a unique suffix so
              // _toolBoxEl on the page finds the correct box.
              if (typeof _seenTcIds === 'undefined') var _seenTcIds = new Set();
              if (_seenTcIds.has(tc.id)) toolCalls[i].id = tc.id + '_' + (++_toolCallSeq);
              else { toolCalls[i].id = tc.id; _seenTcIds.add(tc.id); }
            }
            if (tc.function?.name) toolCalls[i].function.name += tc.function.name;
            if (tc.function?.arguments) { toolCalls[i].function.arguments += tc.function.arguments; if (!_benchMode) _argRep.push(tc.function.arguments); }
          }
        }
        const _trip = _benchMode ? null : _degen.tripped ? _degen : _argRep.tripped ? _argRep : null;
        if (_trip) {
          // Degeneration: the provider is looping ("de de de…", repeated lines,
          // garbage-token runs, a `..\..\` tool argument). Abort the attempt as a
          // RETRYABLE error so _withProviderRetry re-issues it (round_retry resets
          // the partial render), and tell the page so it reports the trip to the
          // server for provider attribution in /admin. Via streamErr + break, like
          // SSE errors: a throw here would land in this line's swallow-all catch,
          // keep the looping stream running and re-report on every later delta.
          ctx.emit({ type: 'degeneration', session_id: ctx._sessionId || null, model: body.model || null, reason: _trip.reason, words: _degen.words, ratio: _degen._minRatio });
          ctx.emit({ type: 'info', message: 'Output degeneration detected — retrying…' });
          streamErr = Object.assign(new Error('Provider output degeneration: ' + _trip.reason), { status: 502, degeneration: true });
          break;
        }
        ctx.emit({ type: 'delta', delta });
        if (ctx) ctx._attemptStreamed = true;
      } catch (_) {}
    }
  }
  try { reader.cancel(); } catch (_) {}
  // Bench-only: also report the SSE receive rate at STREAM END, so short rounds
  // (< 1s each, e.g. 1s-rounds / tool-loop bench) — which never cross the 1000ms
  // in-loop log threshold, and whose counters reset per stream — still emit one
  // true per-round decode figure to compare against the page's painted rate.
  if (_benchMode && _benchRecvT0) {
    const _s = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - _benchRecvT0) / 1000;
    if (_s > 0) console.log('[bench] worker SSE receive (round end) ~' + Math.round((_benchRecvChars / 4) / _s) + ' tok/s (chars/4 over ' + _s.toFixed(2) + 's)');
  }
  // Bench-only: stamp this round's stream end so the NEXT round can measure the
  // inter-round gap (see the first-token site above). Set even when no content
  // arrived so a tool-only round still anchors the following gap.
  if (_benchMode && ctx) ctx._benchLastStreamEndAt = _pnow();
  // Accumulate this attempt's decode span (first token → stream end) onto the
  // turn's _prof. prefill is derived as completion_ms - decode_ms at emit, so an
  // attempt that never produced a token contributes nothing here and its whole
  // wait correctly lands in prefill.
  if (_firstTokAt && ctx && ctx._prof) {
    ctx._prof.decodeMs += (_pnow() - _firstTokAt);
    if (usage) ctx._prof.completionTokens += (usage.completion_tokens | 0);   // for the page's rate popup
  }
  if (streamErr) throw streamErr;
  // A 200 response whose body was a bare JSON error (not SSE-framed) never matches
  // the `data: ` prefix, so the loop drains it into `buffer` and we'd return an
  // empty round. Detect and surface it as a retryable provider error instead.
  if (!sawDone && !content && !toolCalls.length && !finishReason && buffer.trim()) {
    try {
      const tail = JSON.parse(buffer.trim());
      if (tail && tail.error) throw _sseErrorToThrow(tail.error);
    } catch (e) { if (e && e.status) throw e; }
  }
  // Some upstreams (seen: GMICloud via OpenRouter) report failures as a NORMAL
  // completion: the error text ("Connect timeout, please try again later.")
  // arrives as delta.content with finish_reason "stop" and no error object —
  // indistinguishable from a real answer except that usage is all zeros
  // (prompt_tokens 0 is impossible for a genuine round: the prompt was sent).
  // Treat zero-usage rounds as a transient provider failure and retry.
  if (usage && (usage.prompt_tokens | 0) === 0 && (usage.completion_tokens | 0) === 0) {
    throw _sseErrorToThrow({ code: 502, message: 'zero-usage round (upstream failure disguised as a completion): ' + String(content || '').slice(0, 200) });
  }
  let keptToolCalls = toolCalls.filter(tc => tc && tc.id && tc.function && tc.function.name);
  if (!keptToolCalls.length) {
    const blob = parseBlobToolCalls(content);
    if (blob.toolCalls.length) { keptToolCalls = blob.toolCalls; content = blob.stripped; }
  }
  if (!keptToolCalls.length) {
    const wal = parseWaliosBlobCalls(content);
    if (wal.toolCalls.length) { keptToolCalls = wal.toolCalls; content = wal.stripped; }
  }
  // <|shell|> blobs — alone, or filling native shell calls that came without a command.
  { const sh = attachShellBlobs(keptToolCalls, content); keptToolCalls = sh.toolCalls; content = sh.content; }
  if (!keptToolCalls.length) {
    let parsed = parseLeakedToolCalls(content);
    if (parsed.toolCalls.length) { keptToolCalls = parsed.toolCalls; content = parsed.stripped; }
    else if (!content.trim()) { parsed = parseLeakedToolCalls(reasoningText); if (parsed.toolCalls.length) keptToolCalls = parsed.toolCalls; }
  }
  if (!keptToolCalls.length) {
    // Anthropic-style <invoke name="…"> XML leaked as text (DSML / fullwidth-pipe
    // framing) — model-agnostic, so not gated on _hermesMode.
    let inv = parseInvokeToolCalls(content);
    if (inv.toolCalls.length) { keptToolCalls = inv.toolCalls; content = inv.stripped; }
    else if (!content.trim()) { inv = parseInvokeToolCalls(reasoningText); if (inv.toolCalls.length) keptToolCalls = inv.toolCalls; }
  }
  if (!keptToolCalls.length && ctx._hermesMode) {
    const hermesParsed = parseHermesToolCalls(content);
    if (hermesParsed.toolCalls.length) { keptToolCalls = hermesParsed.toolCalls; content = hermesParsed.stripped; }
  }
  // Truncation detection: when the provider cut the response at its output-token
  // cap (finish_reason "length"), a tool call streamed mid-arguments arrives as
  // unparseable JSON. normalizeToolArgs salvages it (usually to '{}'), which makes
  // the failure invisible to the model — it sees "missing parameter" errors, blames
  // its own call, and retries the identical oversized write forever (seen live:
  // GLM via NPAW, 4000-token default cap, write_file loop). Record which calls
  // were salvaged under a length-cut so the tool loop can report the REAL cause.
  const truncatedIds = [];
  for (const tc of keptToolCalls) {
    if (!tc || !tc.function) continue;
    if (typeof tc.function.name === 'string') tc.function.name = scrubFramingTokens(tc.function.name).trim().replace(/^functions\./, '');
    const rawArgs = tc.function.arguments;
    tc.function.arguments = normalizeToolArgs(rawArgs);
    if (finishReason === 'length') {
      let rawParses = false;
      try { JSON.parse(rawArgs == null ? '' : String(rawArgs)); rawParses = true; } catch (_) {}
      if (!rawParses) truncatedIds.push(tc.id);
    }
  }
  // Per-round decode span (first generated token -> end of stream) for the live
  // tok/s readout: exact completion_tokens over decode-only time, emitted by the
  // agent loop right after this round's usage event.
  return { content, tool_calls: keptToolCalls, usage, reasoning_content: reasoningText, finish_reason: finishReason, decode_ms: _firstTokAt ? (_pnow() - _firstTokAt) : 0, truncated_tool_ids: truncatedIds };
}

// Text of a message content (string or parts), for fixToolPairing's recovered results.
function _cmpTextOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (p && p.type === 'text') ? (p.text || '') : '').join(' ');
  return '';
}

// Request-funnel guard: strict providers (DeepSeek) reject histories where a
// role:'tool' message is not an immediate response to a preceding assistant
// tool_calls entry — "Messages with role 'tool' must be a response to a
// preceding message with 'tool_calls'" (400). Compaction splices, steered
// messages, or old persisted conversations can break the pairing, and lenient
// hosts mask it. Walk the outgoing history and repair BOTH directions:
//  - orphaned tool result (no open matching call) → re-shaped as a user message
//    carrying the same text, deferred until no tool_calls block is open so it
//    can't split an assistant/tool group;
//  - assistant tool_calls left unanswered before the next non-tool message →
//    synthetic '[tool result missing]' fillers so the group is complete.
// Loop-guard view collapse (2026-10-22, see docs/analysis/loop-guard.md). Prod
// census: once a call has been repeated verbatim twice, the next call is a copy
// 84-99% of the time, and the LOOP GUARD text in between changes nothing — the
// model completes the pattern in its own history. So the REQUEST (never the
// persisted transcript) folds a run of consecutive identical call+result pairs
// into its first pair plus one note: the fact "this is a dead end" survives, the
// pattern to copy does not. Identical = same tool, same argument text, and the
// same result (ignoring the [rN] tag) or a guard refusal of it. A call whose
// arguments OR result differ is never folded, so polls with changing output and
// corrected retries always reach the model in full.
const _lgNorm = s => String(s == null ? '' : s).replace(/^\[r\d+\] /, '');
const _LG_UNFOLDABLE = new Set(['respond', 'write_todos', 'scratch']);
function collapseRepeats(msgs) {
  const unitAt = (i) => {
    const a = msgs[i], t = msgs[i + 1];
    if (!a || a.role !== 'assistant' || !Array.isArray(a.tool_calls) || a.tool_calls.length !== 1) return null;
    const tc = a.tool_calls[0], f = tc && tc.function;
    if (!f || _LG_UNFOLDABLE.has(f.name) || !t || t.role !== 'tool' || t.tool_call_id !== tc.id || typeof t.content !== 'string') return null;
    return { key: f.name + '\u0000' + (f.arguments || ''), res: _lgNorm(t.content) };
  };
  const out = [];
  let run = null;   // { key, res, at: index in out of the kept tool result, extra }
  const flush = () => {
    if (run && run.extra) out[run.at] = { ...out[run.at], content: out[run.at].content
      + '\n\n[harness: this exact call was repeated ' + run.extra + ' more time' + (run.extra > 1 ? 's' : '')
      + ' in a row right after this, with the same result each time. It is a dead end; repeating it cannot help.]' };
    run = null;
  };
  for (let i = 0; i < msgs.length; i++) {
    const u = unitAt(i);
    if (u && run && u.key === run.key && (u.res === run.res || /^LOOP GUARD/.test(u.res))) { run.extra++; i++; continue; }
    flush();
    if (u) { out.push(msgs[i], msgs[i + 1]); run = { key: u.key, res: u.res, at: out.length - 1, extra: 0 }; i++; continue; }
    out.push(msgs[i]);
  }
  flush();
  return out;
}

// Turn-boundary folding (2026-10-30, request view only). A turn whose reply was
// delivered (respond() ran) is folded once the NEXT user message exists: its user
// message and the reply stay, and the tool calls and results in between become one
// note on the reply's tool result. Nothing is lost: the persisted transcript is
// untouched and read_output fetches any folded result by its [rN] id. Old turns
// change the request prefix once each (at the start of the next turn), so the
// provider's prompt cache survives within a turn; the current turn is never folded,
// so work in progress keeps all its evidence. A turn without a delivered reply
// (stopped, failed) is kept whole.
// What one request is made of, in chars (the context popup turns them into tokens):
// the system prompt split into base / skills / memories (pp: block sizes from the page),
// tool definitions, tool calls, tool results, and the messages' own text. A skill loaded
// with load_skill counts as skills, call and result. Pictures are counted, not sized.
function contextParts(msgs, tools, pp) {
  const len = (x) => { try { return typeof x === 'string' ? x.length : JSON.stringify(x).length; } catch (_) { return 0; } };
  const p = { base: 0, skills: 0, memories: 0, toolDefs: tools ? len(tools) : 0, toolCalls: 0, toolResults: 0, messages: 0, images: 0 };
  const skillIds = new Set();
  for (const m of msgs) {
    if (!m) continue;
    if (m.role === 'system') {
      const n = len(m.content || '');
      p.skills += Math.min(n, (pp && pp.skills) || 0);
      p.memories += Math.min(n - Math.min(n, (pp && pp.skills) || 0), (pp && pp.memories) || 0);
      p.base += Math.max(0, n - ((pp && pp.skills) || 0) - ((pp && pp.memories) || 0));
    } else if (m.role === 'tool') {
      p[skillIds.has(m.tool_call_id) ? 'skills' : 'toolResults'] += len(m.content || '');
    } else {
      for (const tc of m.tool_calls || []) {
        const isSkill = tc.function && tc.function.name === 'load_skill';
        if (isSkill) skillIds.add(tc.id);
        p[isSkill ? 'skills' : 'toolCalls'] += len(tc);
      }
      if (Array.isArray(m.content)) for (const part of m.content) { if (part && part.type === 'image_url') p.images++; else p.messages += len((part && part.text) || ''); }
      else p.messages += len(m.content || '');
      p.messages += len(m.reasoning || m.reasoning_content || '');
    }
  }
  return p;
}
const HANDS_FREE_NOTE = 'The user is hands-free (for example driving) and will only HEAR the first paragraph of your final reply, read aloud. '
  + 'Make that first paragraph the complete answer in one or two short spoken sentences: plain words, no lists, symbols, URLs, code or markdown, numbers as you would say them. '
  + 'Put any details after it, for reading later.';
const FOLD_MIN_CHARS = 2000;   // folding less than this is not worth a prefix change
// The last agent message is a completed plain-text reply only when it is an assistant
// message with no tool calls and non-empty text. Lean turns end this way (no respond()).
function _plainTextReplyIndex(msgs, from, to) {
  for (let i = to - 1; i >= from; i--) {
    const m = msgs[i];
    if (!m || (m.role !== 'assistant' && m.role !== 'tool')) continue;
    return m.role === 'assistant' && !(m.tool_calls || []).length && typeof m.content === 'string' && m.content.trim() ? i : -1;
  }
  return -1;
}
// Remove only a complete canonical folded-work notice echoed at the end of newly
// generated prose. Other harness-labelled text and incomplete/inline quotes survive.
function _stripFoldNoticeEcho(text) {
  if (typeof text !== 'string' || !text.includes('[harness:')) return text;
  const trailing = /(?:\r?\n){0,2}\[harness: (?:the work behind this reply|this turn ended without a reply; its work) was folded out of context(?: to fit the context window)?: \d+ tool calls? \([^\r\n]*\)\.[^\r\n]*\][ \t]*$/.exec(text);
  return trailing ? text.slice(0, trailing.index) : text;
}
// One turn with no respond(): its tool calls and results become a separate system
// message after the plain-text reply, or at the start of the folded span without one.
// A turn that loaded a skill is left whole (skills stay verbatim).
function _foldUnanswered(msgs, from, to, drop, notes, shellfs) {
  const span = [];
  for (let i = from; i < to; i++) if (msgs[i] && (msgs[i].role === 'assistant' || msgs[i].role === 'tool')) span.push(i);
  if (!span.length) return;
  if (span.some(i => (msgs[i].tool_calls || []).some(tc => tc.function && tc.function.name === 'load_skill'))) return;
  if (span.reduce((s, i) => s + JSON.stringify(msgs[i]).length, 0) < FOLD_MIN_CHARS) return;
  const replyIdx = _plainTextReplyIndex(msgs, from, to);
  const counts = {}, errors = [], rids = [];
  for (const i of span) {
    const m = msgs[i];
    if (i === replyIdx) continue;
    if (m.role === 'tool') {
      const c = typeof m.content === 'string' ? m.content : '';
      const rm = /^\[(r\d+)\] /.exec(c); if (rm) rids.push(+rm[1].slice(1));
      const body = c.replace(/^\[r\d+\] /, '');
      if (/^(Error|Traceback|CALL TRUNCATED)/.test(body)) errors.push(body.split('\n').filter(Boolean).slice(-1)[0].slice(0, 160));
    } else for (const tc of m.tool_calls || []) if (tc.function) counts[tc.function.name] = (counts[tc.function.name] || 0) + 1;
  }
  const n = Object.values(counts).reduce((s, x) => s + x, 0);
  if (!n) return;
  const range = rids.length ? (rids.length === 1 ? 'r' + rids[0] : 'r' + Math.min(...rids) + '–r' + Math.max(...rids)) : '';
  const note = '[harness: ' + (replyIdx >= 0 ? 'the work behind this reply' : 'this turn ended without a reply; its work') + ' was folded out of context to fit the context window: '
    + n + ' tool call' + (n === 1 ? '' : 's') + ' (' + Object.entries(counts).map(([k, v]) => k + '×' + v).join(', ') + ').'
    + (errors.length ? ' Errors met: ' + errors.slice(-2).join(' | ') + '.' : '')
    + _foldNote(range, shellfs) + _foldCalls(msgs, span)
    + ']';
  notes.set(replyIdx >= 0 ? replyIdx : span[0], note);
  span.forEach(i => { if (i !== replyIdx) drop.add(i); });
}
// recovery (overflow only, see runAgent): also fold turns with no respond() — ended in
// plain text (the text stays as the reply) or with no reply (stopped / failed) — except
// the current turn: nothing from recovery.turnUser (this turn's user message) onward,
// so work in progress, steers included, is never folded.
function foldDeliveredTurns(msgs, recovery, shellfs) {
  // Turn boundaries are the user's own messages. The pictures screenshot / load_image
  // hand back ride as role 'user' messages mid-turn (_loadedImage); counting them split
  // a turn in two, the part before the picture had no respond() and was never folded.
  const users = [];
  // _tail = the per-round clock/plan and reminder messages appended after the history:
  // role 'user', but not a user turn. Counted, they made the tail the "last user
  // message" of every request, so the reasoning strip below removed the CURRENT
  // turn's thinking too and no reasoning ever reached the provider (2026-11-07).
  msgs.forEach((m, i) => { if (m && m.role === 'user' && !m._loadedImage && !m._tail && !m._ladderIndex) users.push(i); });
  foldDeliveredTurns.last = { turns: 0, chars: 0 };
  if (users.length < 2) return msgs;
  const isRespond = (m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0
    && m.tool_calls.some(tc => tc.function && tc.function.name === 'respond');   // often sent with a last write_todos
  const parse = (s) => { try { return JSON.parse(s || '{}'); } catch (_) { return {}; } };
  const drop = new Set(), notes = new Map(), keep = new Map();   // keep: index → trimmed replacement
  const turnAt = recovery && recovery.turnUser ? msgs.indexOf(recovery.turnUser) : -1;
  for (let k = 0; k < users.length - 1; k++) {
    const from = users[k] + 1, to = users[k + 1];   // [from, to): this turn's agent messages
    const resp = [];
    for (let i = from; i < to; i++) if (isRespond(msgs[i])) resp.push(i);
    if (!resp.length) {
      // Lean has no respond(): a final plain assistant message marks the completed turn.
      // No-reply turns remain recovery-only; the current turn is never folded.
      if (_plainTextReplyIndex(msgs, from, to) >= 0 || (turnAt >= 0 && to <= turnAt)) _foldUnanswered(msgs, from, to, drop, notes, shellfs);
      continue;
    }
    const respIds = new Set(resp.flatMap(i => msgs[i].tool_calls.map(tc => tc.id)));
    const span = [];
    for (let i = from; i < to; i++) {
      const m = msgs[i];
      if (!m || resp.includes(i)) continue;
      if (m.role === 'tool' && respIds.has(m.tool_call_id)) continue;
      if (m.role === 'assistant' || m.role === 'tool') span.push(i);
    }
    if (!span.length) continue;
    if (span.reduce((s, i) => s + JSON.stringify(msgs[i]).length, 0) < FOLD_MIN_CHARS) continue;
    const respCalls = resp.flatMap(i => msgs[i].tool_calls.filter(tc => tc.function && tc.function.name === 'respond'));
    const reply = respCalls.map(tc => parse(tc.function.arguments).text || '').join('\n');
    const counts = {}, files = [], errors = [], rids = [];
    for (const i of span) {
      const m = msgs[i];
      if (m.role === 'tool') {
        const c = typeof m.content === 'string' ? m.content : '';
        const rm = /^\[(r\d+)\] /.exec(c); if (rm) rids.push(+rm[1].slice(1));
        const body = c.replace(/^\[r\d+\] /, '');
        if (/^(Error|Traceback|CALL TRUNCATED)/.test(body)) errors.push(body.split('\n').filter(Boolean).slice(-1)[0].slice(0, 160));
        continue;
      }
      for (const tc of m.tool_calls || []) {
        const f = tc.function || {}, a = parse(f.arguments);
        counts[f.name] = (counts[f.name] || 0) + 1;
        const lines = (s) => typeof s === 'string' ? s.split('\n').length : 0;
        const said = a.path && reply.includes(String(a.path).split('/').pop()) ? ', delivered' : '';
        if (f.name === 'write_file' && a.path) files.push(a.path + ' (written, ' + lines(a.content) + ' lines' + said + ')');
        else if (f.name === 'edit_file' && a.path) files.push(a.path + ' (edited +' + lines(a.new_str != null ? a.new_str : a.new_string) + ' -' + lines(a.old_str != null ? a.old_str : a.old_string) + said + ')');
        else if (f.name === 'delete_file' && a.path) files.push(a.path + ' (deleted)');
      }
    }
    // Skills stay verbatim: a load_skill call and its result survive the fold (the
    // message keeps only its load_skill calls, so the pairing stays exact).
    const skillIds = new Set();
    for (const i of span) {
      const m = msgs[i];
      if (m.role !== 'assistant') continue;
      const sk = (m.tool_calls || []).filter(tc => tc.function && tc.function.name === 'load_skill');
      if (!sk.length) continue;
      sk.forEach(tc => skillIds.add(tc.id));
      keep.set(i, { role: 'assistant', content: '', tool_calls: sk });
    }
    span.forEach(i => { if (!keep.has(i) && !(msgs[i].role === 'tool' && skillIds.has(msgs[i].tool_call_id))) drop.add(i); });
    const tr = msgs.findIndex((m, i) => i > resp[0] && i < to && m && m.role === 'tool' && m.tool_call_id === respCalls[0].id);
    if (tr < 0) continue;
    const n = Object.values(counts).reduce((s, x) => s + x, 0);
    const range = rids.length ? (rids.length === 1 ? 'r' + rids[0] : 'r' + Math.min(...rids) + '–r' + Math.max(...rids)) : '';
    notes.set(tr, '[harness: the work behind this reply was folded out of context: ' + n + ' tool call' + (n === 1 ? '' : 's') + ' ('
      + Object.entries(counts).map(([k, v]) => k + '×' + v).join(', ') + ').'
      + ([...new Set(files)].length ? ' Files: ' + [...new Set(files)].join('; ') + '.' : '')
      + (errors.length ? ' Errors met: ' + errors.slice(-2).join(' | ') + '.' : '')
      + _foldNote(range, shellfs) + _foldCalls(msgs, span)
      + ']');
  }
  // Reasoning of earlier turns is dropped from the request (the current turn keeps its
  // own: providers need it to continue a tool-call chain, not to remember old turns).
  const lastUser = users[users.length - 1];
  // What this fold took out of the request (the context popup shows it): chars of the
  // dropped messages and trimmed ones, less the notes left in their place.
  let removed = 0;
  const len = (m) => { try { return JSON.stringify(m).length; } catch (_) { return 0; } };
  drop.forEach(i => { removed += len(msgs[i]); });
  keep.forEach((m, i) => { removed += len(msgs[i]) - len(m); });
  notes.forEach((t) => { removed -= t.length; });
  foldDeliveredTurns.last = { turns: notes.size + [...keep.values()].filter(m => !m.tool_calls).length, chars: Math.max(0, removed) };
  return msgs.flatMap((m, i) => {
    const notice = notes.get(i);
    if (drop.has(i)) return notice ? [{ role: 'system', content: notice }] : [];
    let out = keep.get(i) || m;
    // A think-overrun round (cut at the output cap, no action) never goes back with its
    // truncated thinking either: resent, it invites the model to resume it and hit the
    // same cap again (the runaway-thinking loop). It stays in the transcript.
    const _cutThinking = out.role === 'assistant' && out.finish_reason === 'length' && !(out.tool_calls && out.tool_calls.length);
    if ((i < lastUser || _cutThinking) && out.role === 'assistant' && (out.reasoning || out.reasoning_details || out.reasoning_content)) {
      out = { ...out }; delete out.reasoning; delete out.reasoning_details; delete out.reasoning_content;
    }
    return notice ? [out, { role: 'system', content: notice }] : [out];
  });
}
// The fold note's pointer back to a folded turn's results. shellfs (no read_output): the long
// ones are files in the chat's scratch folder (see the result tagging in the loop).
// A chat's scratch folder name (.work/<name>) lives on its turn's ctx (ctx._foldShellfs): two chats
// run side by side here, and a module global sent chat A's saved results and fold notes into
// chat B's folder (audit W1, 2026-11-27).
const _shellfsOf = (ctx) => (ctx && ctx._foldShellfs) || '';
const RESULT_FILE_MIN = 2000;
// Each folded call by its result id and title (every tool takes a title), so the model can
// tell which one to read back instead of redoing the work: ' Calls: r3 "Reading report 1"; …'.
function _foldCalls(msgs, span) {
  const byId = new Map();
  for (const i of span) for (const tc of (msgs[i] && msgs[i].role === 'assistant' && msgs[i].tool_calls) || []) byId.set(tc.id, tc);
  const out = [];
  for (const i of span) {
    const m = msgs[i];
    if (!m || m.role !== 'tool' || typeof m.content !== 'string') continue;
    const rm = /^\[(r\d+)\] /.exec(m.content), tc = byId.get(m.tool_call_id);
    if (!rm || !tc) continue;
    let a = {}; try { a = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch (_) {}
    const label = String(a.title || a.script || a.path || (tc.function && tc.function.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    out.push(rm[1] + (label ? ' "' + label + '"' : ''));
  }
  if (!out.length) return '';
  return ' Calls: ' + out.slice(-12).join('; ') + (out.length > 12 ? ' (and ' + (out.length - 12) + ' earlier)' : '') + '.';
}
function _foldNote(range, shellfs) {
  if (!range) return '';
  if (shellfs) return ' Its results (' + range + ') over 2 KB are saved as /root/.work/' + shellfs + '/out/<id>.txt (cat or grep them); files are on disk — cat them for their current content.';
  return ' Any of its results (' + range + ') can be read again with read_output({id}); files are on disk — read_file them for their current content.';
}
// In-turn result clearing. OFF unless localStorage sandpie-harness-clear = 1 | 2 (config.clear).
// After Anthropic's context editing (clear_tool_uses: trigger / keep / clear_at_least) and the
// warning its memory tool pairs with it. Once the request passes `trigger` tokens, the CURRENT
// turn's older tool results (all but the last `keep`; only those saved as a file; never a
// skill) are replaced, in the request only, by a one-line stub naming the file. A cleared
// result stays cleared for the rest of the turn (the prefix is stable between clears), and a
// clear happens only when it frees at least `min` tokens (each one costs the prompt cache).
// mode 2 = the notification: one round before a clear, the model is told to write down what
// it still needs. Returns that warning's text when this round carries it, else null.
const _CLR_WARN = (dir) => '<system-reminder>Context is filling up. After your next step the older tool results of this turn are cleared from context (the last few stay). '
  + 'Before that, write down everything from them you still need to finish — facts, numbers, names, paths, decisions, what is left to do — by appending to ' + dir + '/notes.md with one command (a heredoc). '
  + 'Write the values themselves, not where they were. Then carry on with the task. Cleared results stay on disk as ' + dir + '/out/<id>.txt.</system-reminder>';
function _clrStep(ctx, messages, turnStart) {
  const c = ctx._clr;
  if (!c || !c.lastPrompt) return null;
  const len = (m) => { try { return JSON.stringify(m).length; } catch (_) { return 0; } };
  let added = 0;
  for (let i = c.atLen; i < messages.length; i++) added += len(messages[i]);
  const est = c.lastPrompt + Math.round(added / 4);
  const skills = new Set(), results = [];
  for (let i = turnStart; i < messages.length; i++) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'assistant') for (const tc of m.tool_calls || []) if (tc.function && tc.function.name === 'load_skill') skills.add(tc.id);
    if (m.role === 'tool' && typeof m.content === 'string') results.push(m);
  }
  const cand = results.slice(0, Math.max(0, results.length - c.keep)).filter((m) => !c.cleared.has(m.tool_call_id) && !skills.has(m.tool_call_id)
    && m.content.length > RESULT_FILE_MIN + 100 && /^\[r\d+\] /.test(m.content));
  const chars = cand.reduce((s, m) => s + m.content.length, 0);
  const dir = '/root/.work/' + _shellfsOf(ctx);
  // mode 3 = no warning before; instead every later request ends with one line naming what was
  // cleared (the tail is never cached, so it costs no cache), so the model knows to read it back.
  const note = () => (c.mode === 3 && c.labels.length)
    ? '<system-reminder>Cleared from context earlier in this turn (only a stub is left of each): ' + c.labels.join('; ') + '. Before you use anything from one of them, read it again from ' + dir + '/out/<id>.txt. Never rebuild their values from memory or from a pattern.</system-reminder>'
    : null;
  if (chars / 4 < c.min) return note();
  if (est >= c.trigger && (c.mode !== 2 || c.warned)) {
    const calls = new Map();
    for (let i = turnStart; i < messages.length; i++) for (const tc of (messages[i] && messages[i].tool_calls) || []) calls.set(tc.id, tc);
    for (const m of cand) {
      const rid = /^\[(r\d+)\]/.exec(m.content)[1];
      c.cleared.set(m.tool_call_id, _foldStub(rid, _callLabel(messages, m.tool_call_id), m.content.length, dir));
      let label = '';
      try { const a = JSON.parse((calls.get(m.tool_call_id) || {}).function.arguments || '{}'); label = String(a.title || a.script || a.path || '').replace(/\s+/g, ' ').slice(0, 60); } catch (_) {}
      c.labels.push(rid + (label ? ' (' + label + ')' : ''));
    }
    c.warned = false; c.clears++;
    c.lastPrompt = Math.max(1, c.lastPrompt - Math.round(chars / 4));
    ctx.emit({ type: 'reminder', kind: 'clear', text: 'cleared ' + cand.length + ' results, ' + chars + ' chars, at ~' + est + ' tokens' });
    return note();
  }
  if (c.mode === 2 && !c.warned && est >= c.trigger * 0.8) { c.warned = true; return _CLR_WARN(dir); }
  return note();
}
// The call behind a tool result: its title (every tool takes one) or, failing that, its
// command / path, so a stub says what was folded and the model can judge whether to read it back.
function _callLabel(messages, toolCallId) {
  for (let i = messages.length - 1; i >= 0; i--) for (const tc of (messages[i] && messages[i].tool_calls) || []) {
    if (tc.id !== toolCallId) continue;
    let a = {}; try { a = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch (_) {}
    return String(a.title || a.script || a.path || (tc.function && tc.function.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  return '';
}
function _foldStub(rid, label, chars, dir) {
  return '[' + rid + '] [harness: the output of ' + (label ? '"' + label + '"' : 'this call') + ' (' + chars + ' chars) was folded out of context to fit the context window. Full text: ' + dir + '/out/' + rid + '.txt (cat or grep it if you need it again).]';
}
// On an overflow only: fold every tool result of the running turn except the last `keep`
// (only results saved to a file, i.e. over RESULT_FILE_MIN; never a skill). Uses the same
// request-only map as in-turn clearing, so a folded result stays folded for the rest of the
// turn. Returns how many results it folded now.
function _overflowFoldTurn(ctx, messages, turnStart, keep) {
  if (!ctx._clr) ctx._clr = { mode: 0, trigger: Infinity, keep: 3, min: 0, cleared: new Map(), labels: [], warned: false, lastPrompt: 0, atLen: 0, clears: 0 };
  const c = ctx._clr, dir = '/root/.work/' + _shellfsOf(ctx), skills = new Set(), results = [];
  for (let i = turnStart; i < messages.length; i++) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'assistant') for (const tc of m.tool_calls || []) if (tc.function && tc.function.name === 'load_skill') skills.add(tc.id);
    if (m.role === 'tool' && typeof m.content === 'string') results.push(m);
  }
  let n = 0;
  for (const m of results.slice(0, Math.max(0, results.length - keep))) {
    if (c.cleared.has(m.tool_call_id) || skills.has(m.tool_call_id) || m.content.length <= RESULT_FILE_MIN + 100 || !/^\[r\d+\] /.test(m.content)) continue;
    const rid = /^\[(r\d+)\]/.exec(m.content)[1];
    c.cleared.set(m.tool_call_id, _foldStub(rid, _callLabel(messages, m.tool_call_id), m.content.length, dir));
    n++;
  }
  if (n) _emittedFileHashes.clear();   // a read-dedupe stub may point at a result just folded
  return n;
}
// ============================================================
// The fold ladder (docs/plans/context-overflow-ladder.md): what happens when a conversation no
// longer fits the context window. Nothing is ever summarized. When a request's estimated size
// reaches the window (or the provider rejects it), climb one rung at a time, oldest item first
// inside a rung, until the request is at LADDER_TARGET of the window:
//   1 this turn's tool outputs over 2,100 chars, keeping the last 3 (the last 3, then 1, are
//     folded only after rung 8, and only to fit)
//   2 images (not the current user message's, not the newest picture of this turn)
//   3 this turn's tool-call arguments over 2,000 chars (not the last 3 calls)
//   4 this turn's tool outputs of 500..2,100 chars (not the last 3)
//   5 replies over 1,500 chars, outside the last 2 completed turns
//   6 user messages over 2,000 chars, outside the last 2 completed turns
//   7 whole oldest turns, outside the last 2 completed turns (one index line each)
//   8 rungs 2, 5 and 6 on the last 2 completed turns
// Every stub names the file that holds what it replaced (written when it is folded). A fold is
// STICKY: its key (by message index) is kept for the whole conversation (the page persists
// ctx._ladder.folds), so later requests fold the same way and the provider's prompt cache holds.
const LADDER_TARGET = 0.5, LADDER_KEEP_TURNS = 2;
// Size in chars for the token estimate. A picture is not its base64: it counts as 6,000 chars
// (~1,500 tokens), so one screenshot never looks like a megabyte of text.
function _sizeChars(x) {
  let pics = 0;
  const n = JSON.stringify(x, (k, v) => (k === 'url' && typeof v === 'string' && v.startsWith('data:')) ? (pics++, '') : v).length;
  return n + pics * 6000;
}
const _ladderDir = (ctx) => '.work/' + _shellfsOf(ctx);
function _ladderWrite(ctx, rel, data) {
  const ws = _wsFolder(ctx);
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  _diagramWriteBytes(ws ? ws + '/' + rel : rel, bytes, ctx).catch(() => {});
}
const _msgText = (m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.type === 'text' && p.text) || '').join('\n') : '';
const _isUserTurn = (m) => m && m.role === 'user' && !m._loadedImage && !m._tail && !m._ladderIndex;
// Turn structure of `messages`: [{ start (its user message), end (exclusive) }], oldest first.
function _ladderTurns(messages) {
  const starts = []; messages.forEach((m, i) => { if (_isUserTurn(m)) starts.push(i); });
  return starts.map((s, k) => ({ start: s, end: k + 1 < starts.length ? starts[k + 1] : messages.length }));
}
// The view the request is built from: `messages` with every sticky fold applied (copy on write).
function _ladderApply(messages, ctx) {
  const L = ctx._ladder;
  if (!L || !L.folds.size) return messages;
  const dir = '/root/' + _ladderDir(ctx);
  const out = messages.slice(), dropped = [];
  const turns = _ladderTurns(messages);
  for (const key of L.folds) {
    const [kind, a, b] = key.split(':'), i = +a, m = out[i];
    if (!m) continue;
    if (kind === 'turn') {
      const t = turns.find((x) => x.start === i); if (!t) continue;
      const reply = [...messages.slice(t.start + 1, t.end)].reverse().find((x) => x && x.role === 'assistant' && typeof x.content === 'string' && x.content.trim());
      dropped.push({ i, line: `- "${_msgText(messages[t.start]).replace(/\s+/g, ' ').trim().slice(0, 80)}" → "${reply ? reply.content.replace(/\s+/g, ' ').trim().slice(0, 80) : '(no reply)'}"` });
      for (let k = t.start; k < t.end; k++) out[k] = null;
    } else if (kind === 'img' && Array.isArray(m.content)) {
      const p = +b, part = m.content[p]; if (!part || part.type !== 'image_url') continue;
      const cap = (m._visionCaptions && m._visionCaptions[p]) ? '; it showed: ' + String(m._visionCaptions[p]).slice(0, 300) : '';
      out[i] = { ...m, content: m.content.map((x, k) => k === p ? { type: 'text', text: `[image folded out of context to fit the context window, saved at ${dir}/images/m${i}-${p}.png${cap}; run look on it to see it again]` } : x) };
    } else if (kind === 'args' && m.tool_calls) {
      const c = +b, tc = m.tool_calls[c]; if (!tc) continue;
      let args = {}; try { args = JSON.parse(tc.function.arguments || '{}'); } catch (_) {}
      const full = tc.function.arguments || '';
      const short = { ...(args.title ? { title: args.title } : {}), script: String(args.script || full).slice(0, 300) + ` [… ${full.length} chars of arguments folded out of context; what it wrote is on disk]` };
      out[i] = { ...m, tool_calls: m.tool_calls.map((x, k) => k === c ? { ...x, function: { ...x.function, arguments: JSON.stringify(short) } } : x) };
    } else if (kind === 'out' && m.role === 'tool') {
      const rid = (/^\[(r\d+)\]/.exec(String(m.content)) || [])[1] || 'r' + i;
      out[i] = { ...m, content: _foldStub(rid, _callLabel(messages, m.tool_call_id), String(m.content).length, dir) };
    } else if (kind === 'reply' && m.role === 'assistant') {
      const t = _msgText(m);
      out[i] = { ...m, content: t.slice(0, 400) + `\n[harness: the rest of this reply (${t.length} chars) was folded out of context to fit the context window; full text: ${dir}/turns/m${i}-reply.md]` };
    } else if (kind === 'user' && m.role === 'user') {
      const t = _msgText(m), imgs = Array.isArray(m.content) ? m.content.filter((x) => x && x.type === 'image_url') : [];
      const text = t.slice(0, 600) + `\n[harness: the rest of this message (${t.length} chars) was folded out of context to fit the context window; full text: ${dir}/turns/m${i}-user.md]`;
      out[i] = { ...m, content: imgs.length ? [{ type: 'text', text }, ...imgs] : text };
    }
  }
  let view = out.filter(Boolean);
  if (dropped.length) {
    dropped.sort((x, y) => x.i - y.i);
    view = [{ role: 'user', _ladderIndex: true, content: `[harness: ${dropped.length} older turn${dropped.length === 1 ? ' is' : 's are'} out of view to fit the context window (still saved in this conversation's transcript):\n` + dropped.map((d) => d.line).join('\n') + ']' }, ...view];
  }
  return view;
}
const _hasDeepFolds = (ctx) => !!(ctx._ladder && [...ctx._ladder.folds].some((k) => /^(reply|user|turn):/.test(k)));
// Candidates of one rung, oldest first: [{ key, saved (chars), fold() (writes the file) }].
function _ladderCands(rung, messages, turnStart, ctx) {
  const L = ctx._ladder, turns = _ladderTurns(messages), cur = turns.length ? turns[turns.length - 1] : { start: turnStart - 1, end: messages.length };
  const done = turns.slice(0, -1), recent = new Set(done.slice(-LADDER_KEEP_TURNS).map((t) => t.start));
  const inTurn = (t) => rung === 8 ? recent.has(t.start) : !recent.has(t.start);
  const older = done.filter(inTurn), dir = _ladderDir(ctx), out = [];
  const add = (key, saved, fold) => { if (!L.folds.has(key) && saved > 0) out.push({ key, saved, fold }); };
  const outputs = () => { const r = []; for (let i = cur.start + 1; i < messages.length; i++) if (messages[i] && messages[i].role === 'tool' && typeof messages[i].content === 'string') r.push(i); return r; };
  if (rung === 2 || rung === 8) {
    const spans = rung === 2 ? [...older, cur] : older;
    let newest = -1; for (let i = messages.length - 1; i > cur.start; i--) if (messages[i] && messages[i]._loadedImage) { newest = i; break; }
    for (const t of spans) for (let i = t.start; i < t.end; i++) {
      const m = messages[i];
      if (!m || m.role !== 'user' || !Array.isArray(m.content) || i === cur.start || i === newest) continue;
      m.content.forEach((p, k) => {
        if (!p || p.type !== 'image_url') return;
        const url = (p.image_url && p.image_url.url) || '';
        add(`img:${i}:${k}`, 5800, () => { const mm = /^data:[^;]+;base64,(.*)$/.exec(url); if (mm) { try { _ladderWrite(ctx, `${dir}/images/m${i}-${k}.png`, Uint8Array.from(atob(mm[1]), (c) => c.charCodeAt(0))); } catch (_) {} } });
      });
    }
  }
  if (rung === 3) {
    const calls = []; for (let i = cur.start + 1; i < messages.length; i++) (messages[i] && messages[i].tool_calls || []).forEach((tc, c) => calls.push([i, c, tc]));
    for (const [i, c, tc] of calls.slice(0, Math.max(0, calls.length - 3))) { const n = ((tc.function && tc.function.arguments) || '').length; if (n > 2000) add(`args:${i}:${c}`, n - 400, null); }
  }
  if (rung === 4) {
    const outs = outputs();
    for (const i of outs.slice(0, Math.max(0, outs.length - 3))) {
      const m = messages[i], n = m.content.length;
      if (n < 500 || n > RESULT_FILE_MIN + 100 || (ctx._clr && ctx._clr.cleared.has(m.tool_call_id))) continue;
      const rid = (/^\[(r\d+)\]/.exec(m.content) || [])[1] || 'r' + i;
      add(`out:${i}`, n - 250, () => _ladderWrite(ctx, `${dir}/out/${rid}.txt`, m.content.replace(/^\[r\d+\] /, '')));
    }
  }
  if (rung === 5 || rung === 8) for (const t of older) for (let i = t.start + 1; i < t.end; i++) {
    const m = messages[i]; if (!m || m.role !== 'assistant') continue;
    const tx = _msgText(m); if (tx.length > 1500) add(`reply:${i}`, tx.length - 550, () => _ladderWrite(ctx, `${dir}/turns/m${i}-reply.md`, tx));
  }
  if (rung === 6 || rung === 8) for (const t of older) {
    const m = messages[t.start], tx = _msgText(m);
    if (tx.length > 2000) add(`user:${t.start}`, tx.length - 750, () => _ladderWrite(ctx, `${dir}/turns/m${t.start}-user.md`, tx));
  }
  if (rung === 7) for (const t of older) {
    let n = 0; for (let i = t.start; i < t.end; i++) { try { n += JSON.stringify(messages[i]).length; } catch (_) {} }
    add(`turn:${t.start}`, n - 200, null);
  }
  return out;
}
// Climb until the request built by build() is at LADDER_TARGET of the window. force: climb even
// when the estimate says it fits (the provider rejected the request: the estimate was wrong).
// Returns the final estimate in tokens (or null without a known window).
function _ladderClimb(ctx, messages, turnStart, build, force) {
  const L = ctx._ladder, W = L && L.window;
  if (!W) return null;
  const size = () => { try { return _sizeChars(build()) * L.ratio; } catch (_) { return 0; } };
  let est = size();
  if (!force && est < W) return est;
  const target = LADDER_TARGET * W, before = est, n0 = L.folds.size;
  // The recent past (this turn's last outputs, the last 2 turns) is folded only to FIT the
  // window, never just to reach the target.
  const fits = 0.95 * W;
  if (est > target && _overflowFoldTurn(ctx, messages, turnStart, 3)) { ctx._foldKeep = 3; est = size(); }
  for (const rung of [2, 3, 4, 5, 6, 7, 8]) {
    if (est <= (rung === 8 ? fits : target)) break;
    for (const c of _ladderCands(rung, messages, turnStart, ctx)) {
      if (est <= (rung === 8 ? fits : target)) break;
      L.folds.add(c.key); L.rungs.add(rung);
      if (c.fold) c.fold();
      est -= c.saved * L.ratio;
    }
    est = size();
  }
  // last resort: this turn's newest outputs (keep 1, then none)
  for (const keep of [1, 0]) { if (est <= fits) break; if (_overflowFoldTurn(ctx, messages, turnStart, keep)) { ctx._foldKeep = keep; est = size(); } }
  if (L.folds.size !== n0) {
    if ([...L.folds].slice(n0).some((k) => k.startsWith('turn:')) && !L.toldTurns) { L.toldTurns = true; ctx.emit({ type: 'info', message: 'Older turns are out of the model\'s view to fit its context window (still saved in this conversation).' }); }
    ctx.emit({ type: 'ladder', folds: [...L.folds], ratio: L.ratio, window: L.window, rungs: [...L.rungs], before: Math.round(before), after: Math.round(est) });
  }
  return est;
}

function _clrApply(msgs, ctx) {
  const c = ctx._clr;
  if (!c || !c.cleared.size) return msgs;
  return msgs.map((m) => (m && m.role === 'tool' && c.cleared.has(m.tool_call_id)) ? { ...m, content: c.cleared.get(m.tool_call_id) } : m);
}
// read_output: a tool result by its [rN] id, from the full history (folded turns included).
async function tool_read_output({ id, offset, limit, pattern }, ctx) {
  const rid = String(id || '').replace(/^\[|\]$/g, '').trim();
  const hist = (ctx && ctx._history) || [];
  const hit = hist.find(m => m && m.role === 'tool' && typeof m.content === 'string' && m.content.startsWith('[' + rid + '] '));
  if (!hit) return { result: 'Error: no result "' + rid + '" in this conversation.' };
  let call = '';
  for (const m of hist) for (const tc of (m && m.role === 'assistant' && m.tool_calls) || []) if (tc.id === hit.tool_call_id) call = tc.function.name + ' ' + String(tc.function.arguments || '').slice(0, 300);
  const text = hit.content.slice(rid.length + 3);
  const lines = text.split('\n'), CAP = 12000;
  let rows = [], start = 1;
  if (pattern) {
    let re; try { re = new RegExp(pattern, 'i'); } catch (e) { return { result: 'Error: bad pattern: ' + e.message }; }
    lines.forEach((l, i) => { if (re.test(l)) rows.push((i + 1) + '\t' + l); });
    if (!rows.length) return { result: rid + ': no line matches /' + pattern + '/ (' + lines.length + ' lines)' };
  } else {
    start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, lines.length) : 1;
    const lim = Number.isInteger(limit) && limit > 0 ? limit : 200;
    rows = lines.slice(start - 1, start - 1 + lim).map((l, i) => (start + i) + '\t' + l);
  }
  let buf = rid + (call ? ' (from ' + call + ')' : '') + ' — ' + lines.length + ' lines:\n', shown = 0;
  for (const r of rows) { if (buf.length + r.length > CAP) break; buf += r + '\n'; shown++; }
  if (shown < rows.length) buf += '…[' + (rows.length - shown) + ' more; ' + (pattern ? 'narrow the pattern' : 'continue with offset=' + (start + shown)) + ']';
  return { result: buf.replace(/\n$/, '') };
}

function fixToolPairing(msgs) {
  const out = [];
  let open = null;          // Set of tool_call_ids awaiting their results
  let held = [];            // orphans converted to user msgs, flushed once the group closes
  const closeOpen = () => {
    if (open) for (const id of open) out.push({ role: 'tool', tool_call_id: id, content: '[tool result missing]' });
    open = null;
    if (held.length) { out.push(...held); held = []; }
  };
  for (const m of msgs) {
    if (!m) continue;
    if (m.role === 'tool') {
      const id = m.tool_call_id;
      if (open && id && open.has(id)) { out.push(m); open.delete(id); if (!open.size) { open = null; if (held.length) { out.push(...held); held = []; } } }
      else {
        const conv = { role: 'user', content: '[recovered tool result]\n' + _cmpTextOf(m.content) };
        if (open) held.push(conv); else out.push(conv);
      }
      continue;
    }
    closeOpen();
    out.push(m);
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      open = new Set(m.tool_calls.map(tc => tc && tc.id).filter(Boolean));
      if (!open.size) open = null;
    }
  }
  closeOpen();
  return out;
}

// ============================================================
// remember — write a durable fact to sandpie/memory/<slug>.md
// ------------------------------------------------------------
// The page injects every memory file into the system prompt (SandpieMemory),
// so writing the file IS the whole operation; no index to maintain here. If a
// file with the same slug exists we preserve its `created` date and update.
function _memSlug(s) { return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'note'; }

// Project label for a new memory → one of the real repos. Mirrors memory.js so
// injection/graph group by the same key. Strong path signals beat weak; if paths
// give nothing, fall back to content keywords. Keep in sync with memory.js.
function _projPathStrong(p) {
  if (/(^|\/)(crates|riscv-core|riscv-supervisor|riscv-harness|riscv-devices|riscv-test-harness)(\/|$)|(^|\/)riscv-vm(\/|$)|vmlinuz|oneshot_alpine|(^|\/)kernels\/|gen_dtb/i.test(p)) return 'riscv-vm';
  if (/(^|\/)(opt\/)?sandpie-server(\/|$)/.test(p)) return 'sandpie-server';
  let m = /(^|\/)skills\/([^/]+)/.exec(p); if (m) return m[2];
  m = /(^|\/)files\/projects\/([^/]+)/.exec(p); if (m) return /impag/i.test(m[2]) ? 'impagados' : m[2];
  return '';
}
function _projPathWeak(p) {
  if (/(^|\/)modules\//.test(p) || /^[^/]+\.(js|css|wasm)$/.test(p) || /coiserver|(^|\/)sandpie\.(html|css)|(^|\/)sw\.js|(^|\/)opfs\.js|univer\.js|file-viewer\.js/.test(p)) return 'sandpie';
  if (/aging_|dashboard_live|slartran|IONAPI/i.test(p)) return 'impagados';
  return '';
}
function _projKeyword(hay) {
  hay = String(hay || '').toLowerCase();
  if (/\briscv\b|\balpine\b|vmlinuz|\bdtb\b|\bmmu\b|kernel|setup_smp|clint|ebreak|udelay|\bsatp\b|\bsepc\b|oneshot|emulator|boot_alpine|c\.bnez/.test(hay)) return 'riscv-vm';
  if (/tecnec|\bcapex\b|\bopex\b|bombas.?calor/.test(hay)) return 'tecnec_proposals';
  if (/impagados|impagats|ion.?api|slartran|\baging\b|factura/.test(hay)) return 'impagados';
  if (/sandpie-server|\bnpaw\b|nginx|ai-balancer/.test(hay)) return 'sandpie-server';
  if (/sandpie|\bopfs\b|univer|logprob|compaction|second.brain|webgpu|html-editor|service.worker|\bsw\.js\b|artifact|zetaoffice|busytex|dropbox|loop.lab|arxiv|adreno|cross-origin|\bfont\b|distiller|tool_remember|worker/.test(hay)) return 'sandpie';
  return '';
}
function _projFromPaths(paths, hay) {
  const vote = (fn) => { const v = {}; for (const p of paths) { const l = fn(p); if (l) v[l] = (v[l] || 0) + 1; } return Object.entries(v).sort((a, b) => b[1] - a[1])[0]; };
  const s = vote(_projPathStrong); if (s) return s[0];
  const w = vote(_projPathWeak); if (w) return w[0];
  return _projKeyword(hay);
}

async function tool_remember({ name, description, type, body, links, project, supersedes }, ctx) {
  if (!name || !body || !String(body).trim()) return { result: 'Error: both name and body are required.' };
  if (!description || !String(description).trim()) return { result: 'Error: description is required — one line summarizing the fact (the header shown for it in context). Call remember again with it.' };
  // Provenance from THIS turn (back to the previous user message):
  //  - tool_calls: the [rN] result IDs (capped — was dumping the whole turn).
  //  - paths: REAL file paths from the tool CALL ARGUMENTS (args.path/src/dest +
  //    shell write-targets), NOT regexed from result text. Text-scraping produced
  //    garbage (code fragments, //, URLs, :line:col, truncations); structured args
  //    are always qualified real paths. edit/write targets outrank mere reads.
  const toolCallIds = [];
  const pathScore = new Map();   // path -> best weight seen (write/edit=2, read/other=1)
  const WRITE_TOOLS = new Set(['edit_file', 'write_file', 'apply_patch', 'create_file', 'str_replace', 'str_replace_editor']);
  const _looksPath = t => typeof t === 'string' && t && (t.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(t)) && !/^\/dev\//.test(t);
  const _addPath = (p, w) => { if (_looksPath(p)) pathScore.set(p, Math.max(pathScore.get(p) || 0, w)); };
  // Unambiguous WRITE targets from a shell command (redirects + tee), heredoc bodies stripped.
  const _shellWrites = (cmd) => {
    if (typeof cmd !== 'string' || !cmd) return;
    let scan = cmd.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^[ \t]*\2[ \t]*$/gm, ' <<HD ').replace(/<<-?\s*(['"]?)\w+\1[\s\S]*$/g, ' <<HD ');
    for (const m of scan.matchAll(/\d*>>?\s*("[^"]+"|'[^']+'|[^\s|&;<>()]+)/g)) _addPath(m[1].replace(/^['"]|['"]$/g, ''), 2);
    for (const m of scan.matchAll(/\btee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s|&;<>()]+)/g)) _addPath(m[1].replace(/^['"]|['"]$/g, ''), 2);
  };
  if (ctx && ctx._messages) {
    for (let i = ctx._messages.length - 1; i >= 0; i--) {
      const m = ctx._messages[i];
      if (m && m.role === 'user') break; // stop at previous user turn
      if (m && m.role === 'tool' && typeof m.content === 'string') {
        const rid = /^\[r(\d+)\]/.exec(m.content);
        if (rid && !toolCallIds.includes('r' + rid[1])) toolCallIds.push('r' + rid[1]);
      }
      if (m && m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const nm = tc && tc.function && tc.function.name;
          let a = {}; try { a = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch (_) {}
          const w = WRITE_TOOLS.has(nm) ? 2 : 1;
          _addPath(a.path, w); _addPath(a.src, w); _addPath(a.dest, w);
          if (nm === 'shell') _shellWrites(a.command);
        }
      }
    }
  }
  // Rank write>read (stable → recent-first within a tier since we walked backward); cap at 6.
  const toolPaths = [...pathScore.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6).map(e => e[0]);
  // Evidence gate: project/reference facts must cite a tool result as evidence;
  // user/feedback (stable preferences, how-to-work corrections) don't require it.
  if (type !== 'user' && type !== 'feedback' && toolCallIds.length === 0)
    return { result: 'Error: remember() for project/reference facts requires at least one tool call result as evidence. Use a tool first, then remember the lesson.' };
  const slug = _memSlug(name);
  const t = ['user', 'feedback', 'project', 'reference'].includes(type) ? type : 'reference';
  const today = new Date().toISOString().slice(0, 10);
  // (USER.md is gone, 2026-11-18: facts about the user are notes like any other; memory.js)
  const path = 'sandpie/memory/' + slug + '.md';
  let created = today, verb = 'Remembered';
  try { const ex = await opfsReadText(path); const m = /^created:[ \t]*(.+)$/m.exec(ex); if (m) { created = m[1].trim(); verb = 'Updated memory'; } } catch (_) {}
  const desc = String(description || '').replace(/\s*\n\s*/g, ' ').trim();
  const convId = ctx && ctx._conversation_file_name ? ctx._conversation_file_name : 'unknown';
  // project = the model's explicit hint if given, else derived from the top path.
  // First-class grouping key for tiered injection + the graph (memory.js).
  // Auto v2: a chat in its Auto folder (auto/…) is not in a project, so its facts carry no
  // project and no paths — they live in the user tier only (docs/plans/auto-folder-and-repos.md).
  const inAuto = _inAutoFolder(ctx);
  if (inAuto) toolPaths.length = 0;
  const projLabel = inAuto ? '' : ((project && String(project).trim()) || _projFromPaths(toolPaths, name + ' ' + (description || '') + ' ' + body));
  let out = '---\n' + `name: ${slug}\n` + `description: ${desc}\n` + `type: ${t}\n` + `created: ${created}\n` + `last_verified: ${today}\n` + `conversation: ${convId}\n` + `tool_calls: ${toolCallIds.slice(0, 8).join(', ')}\n`;
  if (toolPaths.length) out += `paths: ${toolPaths.join(', ')}\n`;
  if (projLabel) out += `project: ${projLabel}\n`;
  // Explicit supersession: name the memory(ies) this replaces. The page-side
  // consolidation pass archives them to .pruned/ (recoverable) with correct sync.
  if (supersedes) { const sup = (Array.isArray(supersedes) ? supersedes : [supersedes]).map(_memSlug).filter(s => s && s !== slug); if (sup.length) out += `supersedes: ${[...new Set(sup)].join(', ')}\n`; }
  out += '---\n' + String(body).trim() + '\n';
  if (Array.isArray(links) && links.length) out += '\n' + links.map(l => '[[' + _memSlug(l) + ']]').join(' ') + '\n';
  try { await opfsWriteText(path, out); } catch (e) { return { result: 'Error saving memory: ' + ((e && e.message) || e) }; }
  // Notify the page so sync-state marks this file dirty — otherwise the next
  // cloud reconciliation deletes it as an orphan (not in cloud, not dirty)
  // BEFORE it's ever pushed. Same mechanism tool_write_file uses.
  self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [path], owner: ctx && ctx.agentId } });
  return { result: verb + ' "' + slug + '" (' + t + ').' };
}

// recall — pull memory facts NOT currently shown in full. Tiered injection shows
// only the active project's memories in full + a 1-line index of the rest; this
// loads any indexed fact by keyword. Deterministic term-overlap scan over the store.
async function tool_recall({ query, limit }, ctx) {
  const terms = [...new Set(String(query || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || [])];
  if (!terms.length) return { result: 'recall: provide a query (keywords or a memory name).' };
  let dir; try { dir = await opfsResolveDir(['sandpie', 'memory'], false); } catch (_) { return { result: 'recall: no memory store found.' }; }
  const scored = [];
  try {
    for await (const [nm, h] of dir.entries()) {
      if (h.kind !== 'file' || !nm.endsWith('.md') || nm === 'MEMORY.md' || nm === 'USER.md' || nm.endsWith('.lessons.md')) continue;
      let text = ''; try { text = await opfsReadText('sandpie/memory/' + nm); } catch (_) { continue; }
      const hay = text.toLowerCase();
      let score = 0; for (const t of terms) if (hay.includes(t)) score++;
      if (nm.toLowerCase().includes(terms[0])) score += 2;   // name match is a strong signal
      if (score) scored.push({ nm, score, text });
    }
  } catch (_) { return { result: 'recall: could not read the memory store.' }; }
  if (!scored.length) return { result: 'recall: no memory matched "' + query + '".' };
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, Math.max(1, Math.min(limit || 3, 6)));
  const out = top.map(m => '### ' + m.nm.replace(/\.md$/, '') + '\n' + m.text.replace(/^﻿?---[\s\S]*?\r?\n---[ \t]*\r?\n/, '').trim());
  return { result: out.join('\n\n') };
}

// Build the OpenRouter-native `reasoning` parameter from the provider config.
// We always speak OpenRouter's `reasoning` shape ({ effort, max_tokens, exclude })
// instead of the OpenAI-only `reasoning_effort`, so the thinking level is honored
// for every reasoning model OpenRouter fronts (Claude, DeepSeek, Qwen, GLM, …),
// not just OpenAI o-series. `config.reasoning` is the raw OpenRouter value the UI
// captured; `config.reasoningEffort` is the OpenAI-style effort string we map in.
function _openRouterReasoning(config) {
  const r = config && config.reasoning;
  if (r !== undefined && r !== null && r !== '' && r !== 'auto') {
    if (typeof r === 'string' || typeof r === 'number') return { effort: String(r).toLowerCase() };
    return r; // already an object: { effort, max_tokens?, exclude? }
  }
  const eff = config && config.reasoningEffort;
  if (!eff) return null;
  const e = String(eff).toLowerCase();
  if (e === 'off') return { enabled: false };  // slider 'off': disable thinking outright
  const effort = e === 'minimal' ? 'low' : e; // OpenRouter effort vocab is low|medium|high
  return { effort };
}

// 'off' must also reach the DeepSeek/Qwen chat-template flag (vLLM / SGLang /
// DeepSeek's own API) — the same pair completeOnce() sends for title calls.
// Sent alongside reasoning:{enabled:false}; strict servers that reject unknown
// params are handled by the existing _REASONING_KEYS undo path.
function _offThinkingKwargs(config) {
  const eff = config && config.reasoningEffort;
  if (!eff || String(eff).toLowerCase() !== 'off') return null;
  return { thinking: false, enable_thinking: false };
}

// The reply when the model ended a turn empty twice (the EMPTY END re-ask in runAgent):
// what the turn did, from its own tool calls, so the user can tell whether to continue.
function _emptyTurnSummary(turnMsgs) {
  const steps = [];
  for (const m of turnMsgs || []) {
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = tc && tc.function && tc.function.name;
      if (!name) continue;
      let a = {}; try { a = JSON.parse(tc.function.arguments || '{}') || {}; } catch (_) {}
      const what = a.path || a.file || a.name || a.query || a.url || '';
      steps.push(what ? name + ' ' + String(what).split(/[\\/]/).pop().slice(0, 60) : name);
    }
  }
  const last = steps.slice(-5);
  return 'I stopped without writing an answer.'
    + (last.length ? ' Last steps this turn: ' + last.join(', ') + (steps.length > last.length ? ' (' + steps.length + ' in all)' : '') + '.' : ' Nothing was done this turn.')
    + ' Ask me to continue and I will pick up from there.';
}

async function runAgent(config, ctx) {
  const convFileName = config.conversation_file_name || 'unknown';
  ctx._conversation_file_name = convFileName;
  const messages = config.messages.slice();
  ctx._timestampLog = _createTimestampLog();
  _attachTimestampLog(ctx);
  // Tools reach the provider endpoint and live transcript through ctx._agentConfig
  // (tools that need the run's settings read it).
  ctx._agentConfig = config;
  ctx._messages = messages;
  // ---- Worker-side JSONL persistence -------------------------------------
  // The page passes where to append (config.jsonl_path) and how many messages
  // are already on disk (config.persisted_count). Every committed message is
  // appended here at EOF (O(1) SyncAccessHandle) as it is emitted, so the
  // transcript on disk tracks the stream live: no throttled 1.2s page timer to
  // starve while hidden, no giant backlog to serialize when the user stops.
  ctx._persistPath = config.jsonl_path || '';
  ctx._persistCount = Number(config.persisted_count) || 0;
  const _gate = _persistGates.get(ctx.agentId) || null;
  const persistMessage = async (m) => {
    if (_gate && !_gate.done) {
      // The page's user-message save must land first (see _persistGates). Its count
      // replaces the config's, which predates that save.
      await Promise.race([_gate.promise, new Promise((r) => { if (ctx.signal) ctx.signal.addEventListener('abort', r, { once: true }); })]);
      if (!_gate.done) { _gate.done = true; if (_gate.count != null) ctx._persistCount = _gate.count; }
    }
    if (!ctx._persistPath || (ctx.signal && ctx.signal.aborted)) return false;
    try {
      // On-demand conversation bodies: if the file isn't here but earlier lines
      // should be, never create a tail-only file (sync would upload it over the
      // full history) — hand persistence to the page for the rest of the turn
      // (its save fetches the file first). Not just this message: mixing worker
      // and page appends would desync the persisted counters and duplicate lines.
      if (!ctx._persistVerified && ctx._persistCount > 0) {
        try { await _opfsGetFile(ctx._persistPath); } catch (_) { ctx._persistPath = ''; return false; }
      }
      await enqueueAppend(ctx._persistPath, JSON.stringify(m) + '\n');
      ctx._persistVerified = true;
      ctx._persistCount++;
      // Mark the file dirty for the cloud cursor-delta sync (same relay the
      // write_file tool uses) so the turn-end sync pushes the new lines.
      try { self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [ctx._persistPath], owner: ctx && ctx.agentId } }); } catch (_) {}
      return true;
    } catch (e) {
      // Append failed (e.g. exclusive lock) — do NOT advance the counter, and do
      // NOT report a count: the page then falls back to its own incremental save
      // for this message, so nothing is silently lost.
      try { console.warn('[sandpie] worker JSONL append failed:', e && e.message); } catch (_) {}
      return false;
    }
  };
  // message_added carries the running JSONL line count ONLY when the worker
  // actually wrote the line (persist succeeded). Absent count → page fallback.
  const emitAdded = async (m) => {
    const ok = await persistMessage(m);
    ctx.emit({ type: 'message_added', message: m, ...(ok ? { persistedCount: ctx._persistCount } : {}) });
  };
  // Stable per-conversation cache key, generated ONCE and persisted in the
  // conversation meta (see ensureSessionId in conversations.js). Reuse it so
  // OpenRouter prompt-cache grouping survives across turns, refreshes, and
  // devices. The page always supplies config.session_id; the fallback (file
  // name) only protects non-conversation callers and stays unique per file.
  ctx._sessionId = config.session_id || (config.conversation_file_name || 'unknown');
  ctx._conversationTitle = String(config.conversation_title || '').slice(0, 300);
  // Managed provider only: URL to silently re-mint an expired session token on a
  // 401 (see streamOneRoundWithRetry). null/absent for personal providers.
  ctx._authRefreshUrl = config.authRefreshUrl || null;
  // Signed in (any provider): where the walios SANDPIE_TOKEN is minted from. Separate
  // from _authRefreshUrl, which also decides whether a provider 401 is retried with a
  // Sandpie token — wrong for a personal provider's own key.
  ctx._sandpieTokenUrl = config.sandpieTokenUrl || null;
  // Relay base URL for the `shell` tool (worker has no localStorage).
  // Desktop app only ({ platform, shell, home, folder }): shell + file tools act in the conversation's folder on this PC.
  ctx._desktop = config.desktop || null;
  if (typeof config.wispUrl === 'string' && /^ws:\/\/127\.0\.0\.1:\d+\/wisp\?/.test(config.wispUrl)) _localWispUrl = config.wispUrl;
  // The conversation's folder in the workspace ("projects/acme"), or null: see _wsContain.
  ctx._wsFolder = (typeof config.folder === 'string' && normFilesPath(config.folder)) || null;
  // A cloud folder outside the workspace ({path, team}): the file tools act on it in place (_cf*).
  ctx._cloudFolder = (config.cloudFolder && config.cloudFolder.path) ? { path: String(config.cloudFolder.path), team: !!config.cloudFolder.team } : null;
  // A folder switch that arrived between the 'agent' message and this point (the page's
  // 'folder' message, see the handler) wins over the config it was built from.
  if (ctx._folderSwitch) { ctx._desktop = ctx._folderSwitch.desktop || null; ctx._wsFolder = (typeof ctx._folderSwitch.folder === 'string' && normFilesPath(ctx._folderSwitch.folder)) || null; ctx._cloudFolder = ctx._folderSwitch.cloudFolder || null; ctx._folderSwitch = null; }
  // Not awaited here: it can take a desktop or cloud round trip, and the first
  // completion request does not need it. Tools wait for it before they run.
  ctx._workExcluded = _ensureWorkExcluded(ctx).catch(() => {});
  // Send click → first fetch(): the page's marks ride in config.presend (see streamOneRound).
  ctx._presend = (config.presend && Number.isFinite(config.presend.epoch)) ? config.presend : null;
  // Team skill names (folded), so write_skill refuses one the hub would replace.
  ctx._teamSkills = Array.isArray(config.teamSkills) ? config.teamSkills.map(String) : [];
  // Localization target ({code,name}) for this turn, or null. When set, a
  // deliverable shown via show_artifact is localized (its text translated) so the
  // user's file is in their language, while the model authored it in English.
  ctx._localize = config.localize || null;
  ctx._replyLang = config.replyLanguage || null;   // session reply language (even when localize is null)
  ctx._fluent = Array.isArray(config.fluent) ? config.fluent.map(c => String(c).split(/[-_]/)[0].toLowerCase()) : null;
  // Drain any user messages steered in since the last round and splice them into
  // the loop as user turns. Called at the round boundary — after the previous
  // round's tool results are already appended — so a steer can never land between
  // an assistant tool_calls message and its tool results. Each is echoed back as
  // message_added (flagged _steer) so the page renders + persists it in order.
  const drainSteers = async () => {
    const arr = _agentSteers.get(ctx.agentId);
    if (!arr || !arr.length) return false;
    _agentSteers.set(ctx.agentId, []);
    for (const s of arr) {
      const raw = s && s.content !== undefined ? s.content : s;
      const forModel = s && s.modelContent !== undefined && s.modelContent !== null ? s.modelContent : raw;
      messages.push({ role: 'user', content: forModel });           // what the provider gets
      await emitAdded({ role: 'user', content: raw, _steer: true });  // what the conversation stores
    }
    return true;
  };

  // Files this turn touched (path → last-touch ts). Filled by the postMessage
  // interceptor while a tool call is in flight; announced PROGRESSIVELY after
  // each tool call (partial events — the user sees deliverables appear and
  // build live via artifact auto-reload) and consolidated at turn end (full
  // list → authoritative order + deliverable localization).
  ctx._filesTouched = new Map();
  ctx._memHint = !!config.memHint;
  ctx._replyTexts = [];
  ctx._layout = _cacheLayout(config.tools, config.layout);   // generic tool text + this conversation's paths at the system tail
  if (ctx._layout && config.systemPrompt && typeof config.systemPrompt.content === 'string') config.systemPrompt = { ...config.systemPrompt, content: config.systemPrompt.content + ctx._layout.block };
  ctx._ftAnnounced = new Map();   // path → last ts already announced mid-turn
  // One id per turn ('<chat>:t…'), sent with every desktop bridge call of the turn so the
  // bridge can tell which chat and turn a call belongs to (sub-agents share the turn's id).
  ctx._turnId = String(ctx._conversation_file_name || 'chat').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) + ':t' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  // Register this run's sink under its agentId so owner-stamped writes (direct
  // tools + pool-relayed python writes) route here and NOWHERE else. Unregistered
  // in the agent-message finally.
  if (ctx.agentId != null) _touchSinks.set(ctx.agentId, ctx._filesTouched);
  // Citable result ids (F1): every tool result is prefixed "[rN]" so the model
  // can cite it as evidence when closing a claim-todo. Recover the counter and
  // the set of already-issued ids from the persisted transcript, so claims can
  // cite evidence produced in earlier turns of this conversation.
  ctx._resultIds = new Set(); ctx._resultSeq = 0;
  for (const m of messages) {
    if (!m || m.role !== 'tool' || typeof m.content !== 'string') continue;
    const rm = /^\[r(\d+)\]/.exec(m.content);
    if (rm) { ctx._resultIds.add('r' + rm[1]); const n = +rm[1]; if (n > ctx._resultSeq) ctx._resultSeq = n; }
  }
  // HOW A TURN ENDS: a round with no tool calls -- its prose is the reply, and the turn
  // ends. Nothing re-prompts a model that stopped. (A respond() call, which only old
  // conversations taught, is read as that prose: see RESPOND below.)
  // THINKING OVERRUN: a round cut at the provider's output cap (finish_reason=length)
  // with NO tool call and NO content — the whole budget went to reasoning. Seen live
  // 2026-09-06 (GLM-5.3-Flash-Thinking, maxOutput 16000, session ...12-16-48): three
  // 16000-token reasoning-only rounds in a row; the first two were misdiagnosed by the
  // force-respond branch as "plain text without respond()", the third silently ended
  // the turn with todos open because the no-tool-call branch never read finish_reason,
  // and the 63k chars of reasoning were dropped from history. Now: classify it first,
  // keep the truncated round, nudge the model to ACT (not re-think), and after this
  // many overruns end the turn VISIBLY.
  const MAX_THINK_OVERRUNS = 2;
  ctx._thinkOverruns = 0;
  ctx._emptyReasked = false;   // EMPTY END (below): one re-ask per turn
  const _turnStart = messages.length;
  // This turn's user message: the recovery fold (overflow only) never folds from it onward.
  const _turnUser = (messages[_turnStart - 1] && messages[_turnStart - 1].role === 'user') ? messages[_turnStart - 1] : null;
  ctx._recoveryFold = false; ctx._foldKeep = null;
  // The fold ladder: sticky folds and the tokens-per-char ratio come from the page (persisted per conversation).
  ctx._ladder = { window: Math.min(+config.ctxWindow || Infinity, (config.ladder && +config.ladder.window) || Infinity), folds: new Set((config.ladder && config.ladder.folds) || []), ratio: (config.ladder && +config.ladder.ratio) || 0.25, rungs: new Set(), toldTurns: false, reqChars: 0 };
  if (!isFinite(ctx._ladder.window)) ctx._ladder.window = 0;
  { const n = messages.length; for (const k of [...ctx._ladder.folds]) if (+k.split(':')[1] >= n) ctx._ladder.folds.delete(k); }   // a rewound conversation
  // In-turn result clearing (_clrStep): off unless the page sends config.clear.
  ctx._clr = (config.clear && config.clear.mode) ? { mode: config.clear.mode, trigger: config.clear.trigger || 100000, keep: config.clear.keep || 3, min: config.clear.min || 5000, cleared: new Map(), labels: [], warned: false, lastPrompt: 0, atLen: 0, clears: 0 } : null;
  const _recoveryOpt =() => (ctx._recoveryFold && _turnUser ? { turnUser: _turnUser } : undefined);
  // One harness (lean): no loop guards, nudges or 'required' tool_choice; memory, skills and
  // routines are files (/root/sandpie is the app's store); no delete_file/list_files/search/
  // read_output, so long results go to files the shell can read and cloud downloads per
  // command are capped; no read_url (curl in run_walios); the supervisor watches for loops.
  _waliosSetShareStore(true);
  ctx._foldShellfs = String(ctx._conversation_file_name || 'chat').replace(/[^A-Za-z0-9._-]/g, '-');
  _waliosSetDlBudget(WALIOS_DL_BUDGET);
  // Ephemeral, request-only reminder for the NEXT round. Never pushed into
  // `messages`, so it is neither persisted nor resent on later rounds; it is
  // echoed to the page as a `reminder` event purely so the user can watch the
  // guard fire while debugging.
  let pendingReminder = null;
  const setReminder = (kind, text, meta) => { pendingReminder = { kind, text, meta: meta || null }; };


  let _roundNo = 0;   // rounds this turn (reported in the timing event)

  // ---- Per-turn profiling ----------------------------------------------------
  // Splits the turn's wall time into: completion (waiting on the model stream),
  // tool compute (each tool timed individually — run_python IS the pyodide cost),
  // and mid-turn compaction (summarizer model calls). Emitted once as a `timing`
  // event just before agent_done; the page forwards it to /api/usage/timing for
  // the admin profiling panel.
  const _profNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const _prof = {
    completionMs: 0, completionCalls: 0,
    // decodeMs = time from the first generated token to end-of-stream, summed over
    // every attempt that reached a first token (see streamOneRound). prefill is
    // derived at emit as completionMs - decodeMs (the wait before the 1st token:
    // queue + connect + prompt prefill, plus any pre-token retry/backoff wait).
    decodeMs: 0, completionTokens: 0,
    toolMs: 0, toolCalls: 0, tools: Object.create(null),
    wallStart: _profNow(),
    // Suspension accounting (see heartbeat below). suspendMs = total wall time the
    // turn was frozen; suspendHiddenMs = the slice of that while the tab was hidden.
    suspendMs: 0, suspendHiddenMs: 0, suspendEvents: 0, suspendMaxMs: 0,
    _hbTimer: 0,
  };
  ctx._prof = _prof;
  // ---- Suspension heartbeat --------------------------------------------------
  // performance.now()-based timers can't reliably see a suspended tab (the clock
  // may pause or the whole context freezes), so suspension hides inside wall_ms.
  // A plain wall-clock (Date.now) tick measures it directly: when the tab is
  // throttled or frozen the interval can't fire on schedule, so the next callback
  // observes a gap far larger than HB_MS — that overshoot IS the suspended time.
  // Cleared before the timing emit below.
  const HB_MS = 2000, HB_FLOOR = 1000;   // ignore <1s of ordinary timer jitter
  {
    let _hbLast = Date.now();
    _prof._hbTimer = setInterval(() => {
      const now = Date.now();
      const drift = now - _hbLast - HB_MS;
      _hbLast = now;
      if (drift > HB_FLOOR) {
        _prof.suspendMs += drift;
        _prof.suspendEvents++;
        if (drift > _prof.suspendMaxMs) _prof.suspendMaxMs = drift;
        if (_pageHidden) _prof.suspendHiddenMs += drift;
      }
    }, HB_MS);
  }
  // The python tool is called `pyodide` on BOTH backends, so tool_timing could not
  // tell walios apart from Pyodide — asking "what is walios' error rate?" had no
  // answer in the data, only a blended one. Bucket it per backend instead. The
  // server stores whatever string arrives, so this needs no schema change; the rows
  // simply become pyodide:walios / pyodide:pyodide from here on.
  const _profToolName = (name) => name;
  const _profTool = (rawName, ms, isErr) => {
    const name = _profToolName(rawName);
    const t = _prof.tools[name] || (_prof.tools[name] = { ms: 0, calls: 0, errors: 0 });
    t.ms += ms; t.calls++; if (isErr) t.errors++;
    _prof.toolMs += ms; _prof.toolCalls++;
  };
  // Emit the per-turn profiling report exactly once, on ANY terminal path. The
  // message handler's finally calls this too, so a turn that THROWS (e.g. a
  // suspended tab whose model stream died and exhausted retries) still reports
  // its suspend_ms — otherwise the very suspensions we care about are discarded
  // with the failed turn and never reach the panel. Idempotent.
  let _timingEmitted = false;
  const _emitTiming = () => {
    if (_timingEmitted) return;
    _timingEmitted = true;
    if (_prof._hbTimer) { try { clearInterval(_prof._hbTimer); } catch (_) {} _prof._hbTimer = 0; }
    ctx.emit({ type: 'timing', timing: {
      session_id: ctx._sessionId || null,
      completion_ms: Math.round(_prof.completionMs),
      completion_calls: _prof.completionCalls,
      // Split of completion_ms: decode = streaming tokens; prefill = the wait
      // before the first token (queue/connect/prompt-prefill). prefill+decode
      // ~= completion_ms (clamped ≥0; old clients report 0/0 → panel falls back).
      decode_ms: Math.round(_prof.decodeMs),
      completion_tokens: Math.round(_prof.completionTokens),
      prefill_ms: Math.max(0, Math.round(_prof.completionMs - _prof.decodeMs)),
      tool_ms: Math.round(_prof.toolMs),
      tool_calls: _prof.toolCalls,
      wall_ms: Math.round(_profNow() - _prof.wallStart),
      // Suspension: total frozen ms, the hidden-tab slice, event count, worst gap.
      suspend_ms: Math.round(_prof.suspendMs),
      suspend_hidden_ms: Math.round(_prof.suspendHiddenMs),
      suspend_events: _prof.suspendEvents,
      suspend_max_ms: Math.round(_prof.suspendMaxMs),
      rounds: _roundNo,
      timestamps: ctx._takeTimestamps ? ctx._takeTimestamps() : undefined,
      tools: Object.fromEntries(Object.entries(_prof.tools).map(
        ([k, v]) => [k, { ms: Math.round(v.ms), calls: v.calls, errors: v.errors }])),
    } });
  };
  ctx._reportTiming = _emitTiming;

  // ---- Vision pre-step (not a round) ---------------------------------------
  // The conversation model cannot see (vision.canSee false) and the user's message
  // carries image parts: ask the vision fallback ONCE, with NO tools, to describe
  // each image for the user's request, and replace the image parts with that text.
  // The whole agent loop below then runs on config.model. The description is echoed
  // to the page (vision_caption) so it is persisted on the user message and later
  // turns keep it (the page strips image parts for a text-only model).
  // History: the page used to point the WHOLE turn at the fallback (2026-09-11:
  // a 20-round agentic turn ran on Kimi, which looped on ask()).
  if (config.vision && !config.vision.canSee && config.vision.fallback && config.vision.fallback.model) {
    const vUser = (() => { for (let i = messages.length - 1; i >= 0; i--) { const m = messages[i]; if (m && m.role === 'user') return m; } return null; })();
    const parts = vUser && Array.isArray(vUser.content) ? vUser.content : null;
    if (parts && parts.some(p => p && p.type === 'image_url')) {
      const askText = parts.filter(p => p && p.type === 'text').map(p => p.text).join('\n').trim();
      const fbModel = config.vision.fallback.model;
      const captions = [];
      for (const p of parts) {
        if (!(p && p.type === 'image_url' && p.image_url && p.image_url.url)) continue;
        if (ctx.signal && ctx.signal.aborted) break;
        const c = await _describeUserImage(p.image_url.url, ctx, askText);
        captions.push(c);
      }
      if (captions.length) {
        let ci = 0;
        vUser.content = parts.map(p => (p && p.type === 'image_url')
          ? { type: 'text', text: '[Attached image ' + (++ci) + ', described by the vision model ' + fbModel + ' (you cannot see images):\n' + captions[ci - 1] + ']' }
          : p);
        ctx.emit({ type: 'vision_caption', model: fbModel, captions });
      }
    }
  }

  while (true) {
    if (ctx.signal && ctx.signal.aborted) break;
    _roundNo++;
    await drainSteers();
    if (ctx.signal && ctx.signal.aborted) break;
    ctx.emit({ type: 'round_start' });
    ctx._attemptStreamed = false;   // fresh round: no partial text to reset on retry
    // Consume the ephemeral reminder for exactly this round: append it to the
    // request body only (never to `messages`), and echo it to the page so the
    // guard is observable without polluting the stored conversation.
    // Once the ladder folded this turn's outputs, keep folding to the same depth before each
    // request, instead of letting every later round climb (or be rejected) again.
    if (ctx._foldKeep != null) _overflowFoldTurn(ctx, messages, _turnStart, ctx._foldKeep);
    {
      const w = _clrStep(ctx, messages, _turnStart);
      if (w) pendingReminder = pendingReminder ? { ...pendingReminder, text: pendingReminder.text + '\n\n' + w } : { kind: ctx._clr.mode === 3 ? 'clear-note' : 'clear-warn', text: w, meta: null };
    }
    let reminderMsg = null;
    if (pendingReminder) {
      reminderMsg = { role: 'user', _tail: true, content: pendingReminder.text };
      ctx.emit({ type: 'reminder', kind: pendingReminder.kind, text: pendingReminder.text, meta: pendingReminder.meta });
      pendingReminder = null;
    }
    // Folder switched mid-turn (page 'folder' message): one ephemeral note, this round only.
    if (ctx._folderNote) {
      const note = ctx._folderNote; ctx._folderNote = null;
      reminderMsg = { role: 'user', _tail: true, content: reminderMsg ? reminderMsg.content + '\n\n' + note : note };
      ctx.emit({ type: 'reminder', kind: 'folder', text: note });
    }
    // Ephemeral volatile-context tail: the minute-level clock + whatever the page
    // passed in config.volatileContext (Recent paths). Lives at the END of the
    // request — the system prompt stays byte-stable so the provider's prompt
    // cache holds across turns; this tail only ever invalidates itself. Rebuilt
    // fresh each round, never persisted to the conversation.
    let volatileMsg = null;
    try {
      const _now = new Date();
      const _tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      let _vt = 'Current local date and time: ' + _now.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + (_tz ? ' (' + _tz + ')' : '') + '. Treat this as "now".';
      // (config.volatileContext / Recent paths removed 2026-09-02)
      // Hands-free turn ("OK SandPie", e.g. driving): only the reply's first paragraph is
      // spoken (tts.js). Tail-only like the clock, so the cached prefix is untouched.
      if (config.handsFree) _vt += ' ' + HANDS_FREE_NOTE;
      volatileMsg = { role: 'user', _tail: true, content: '<system-reminder>' + _vt + '</system-reminder>' };
    } catch (_) {}
    const _availTools = ctx._layout ? ctx._layout.tools : config.tools;
    ctx._history = messages;   // read_output reads folded results from here
    const _reqTools = ctx._supHalt ? [] : _availTools;   // the supervisor's stop, ignored: answer now (_supervise)
    // The request's messages: sticky ladder folds, then the usual folds. A one-line note at the end
    // when replies, user messages or whole turns are folded (the tail is not cached).
    const _buildMsgs = () => {
      const view = _ladderApply(messages, ctx);
      const note = _hasDeepFolds(ctx) ? { role: 'user', _tail: true, content: '<context-note>Older parts of this conversation are folded to fit the context window: each stub says where its full text is. Read one back before relying on it; never rebuild it from memory.</context-note>' } : null;
      return fixToolPairing(_clrApply(foldDeliveredTurns(collapseRepeats([config.systemPrompt, ...view, volatileMsg, reminderMsg, note].filter(Boolean)), _recoveryOpt(), _shellfsOf(ctx)), ctx));
    };
    {
      const est = _ladderClimb(ctx, messages, _turnStart, () => ({ m: _buildMsgs(), t: _reqTools }), false);
      // the current user message alone is over the window: nothing can make this turn fit
      if (est != null && ctx._ladder.window && _turnUser && _sizeChars(_turnUser) * ctx._ladder.ratio > ctx._ladder.window) {
        ctx.emit({ type: 'error', message: 'This message is larger than the model\'s context window. Send it in smaller parts, or attach it as a file.' });
        break;
      }
    }
    const reqBody = {
      model: config.model,
      messages: _buildMsgs(),
      stream: true,
      stream_options: { include_usage: true },
      tools: (_reqTools && _reqTools.length) ? _reqTools : undefined,   // lite mode: no tools key at all
    };
    if (foldDeliveredTurns.last) {   // context popup: what was folded out, and what the request is made of
      let parts = null;
      try { parts = contextParts(reqBody.messages, reqBody.tools, config.promptParts); } catch (_) {}
      ctx.emit({ type: 'fold', fold: foldDeliveredTurns.last, parts });
    }
    const reasoning = _openRouterReasoning(config);
    if (config.maxTokens != null) reqBody[reasoning ? 'max_completion_tokens' : 'max_tokens'] = config.maxTokens;
    if (config.temperature != null) reqBody.temperature = config.temperature;
    if (config.topP != null) reqBody.top_p = config.topP;
    if (reasoning) reqBody.reasoning = reasoning;
    const _offKw = _offThinkingKwargs(config);
    if (_offKw) reqBody.chat_template_kwargs = _offKw;
    // OpenRouter upstream routing ({ order: [...], allow_fallbacks }): prefer these
    // providers in order, e.g. ['deepseek'] to hit DeepSeek's own endpoint first.
    if (config.providerRouting) reqBody.provider = config.providerRouting;
    let round;
    try { ctx._ladder.reqChars = _sizeChars({ m: reqBody.messages, t: reqBody.tools }); } catch (_) {}
    const _cWaitStart = _profNow();
    try {
      round = await streamOneRoundWithRetry(config.url, config.headers, reqBody, ctx);
      _prof.completionMs += _profNow() - _cWaitStart; _prof.completionCalls++;
    } catch (e) {
      _prof.completionMs += _profNow() - _cWaitStart;   // the failed wait still cost wall time
      if (isContextOverflowError(e)) {
        // Request exceeded the model's context window (HTTP 413, or a 400/422
        // "maximum context length…" the provider streamed back). Same cure:
        // fold and retry: earlier turns first, then this turn's own older tool results.
        // The retry request, rebuilt from the (now further folded) messages.
        const _retryBody = () => {
          const b = {
            model: config.model,
            messages: _buildMsgs(),
            stream: true,
            stream_options: { include_usage: true },
            tools: (_availTools && _availTools.length) ? _availTools : undefined,   // lite mode: no tools key at all
          };
          if (config.maxTokens != null) b[config.reasoningEffort ? 'max_completion_tokens' : 'max_tokens'] = config.maxTokens;
          if (config.temperature != null) b.temperature = config.temperature;
          if (config.topP != null) b.top_p = config.topP;
          if (config.reasoningEffort) b.reasoning_effort = config.reasoningEffort;
          if (config.providerRouting) b.provider = config.providerRouting;
          return b;
        };
        // 1. Fold harder (earlier turns that ended in plain text or with no reply; never this
        //    turn) and retry. Only here, on an actual overflow — never in normal requests.
        let _overErr = e;
        if (!ctx._recoveryFold && _turnUser) {
          ctx._recoveryFold = true;   // stays on for the rest of this turn: it is overflowing
          ctx.emit({ type: 'info', message: 'Context window exceeded — folding earlier turns and retrying…' });
          try {
            const _cWaitStart1 = _profNow();
            round = await streamOneRoundWithRetry(config.url, config.headers, _retryBody(), ctx);
            _prof.completionMs += _profNow() - _cWaitStart1; _prof.completionCalls++;
          } catch (e1) { if (!isContextOverflowError(e1)) throw e1; _overErr = e1; }
        }
        // 2. Still over: the size estimate was wrong. Raise the tokens-per-char ratio by 10% and
        //    climb the fold ladder (this turn's outputs, images, arguments, long replies, long user
        //    messages, oldest turns) down to half the window, then retry. Twice at most.
        // The provider's real limit is below what was just sent, whatever the catalog says: fold
        // against 95% of this request's size from now on (kept for the conversation).
        try { const sent = _sizeChars({ m: reqBody.messages, t: reqBody.tools }) * ctx._ladder.ratio; if (sent > 0) ctx._ladder.window = Math.min(ctx._ladder.window || Infinity, Math.round(sent * 0.95)); } catch (_) {}
        for (let attempt = 0; attempt < 2 && !round; attempt++) {
          ctx._ladder.ratio *= 1.1;
          const n0 = ctx._ladder.folds.size, k0 = ctx._clr ? ctx._clr.cleared.size : 0;
          _ladderClimb(ctx, messages, _turnStart, () => ({ m: _buildMsgs(), t: _availTools }), true);
          if (ctx._ladder.folds.size === n0 && (ctx._clr ? ctx._clr.cleared.size : 0) === k0) break;   // nothing left to fold
          ctx.emit({ type: 'info', message: 'Context window exceeded — folding older parts of the conversation and retrying…' });
          try {
            const _cWaitStart2 = _profNow();
            round = await streamOneRoundWithRetry(config.url, config.headers, _retryBody(), ctx);
            _prof.completionMs += _profNow() - _cWaitStart2; _prof.completionCalls++;
          } catch (e2) { if (!isContextOverflowError(e2)) throw e2; _overErr = e2; }
        }
        if (!round) {
          ctx.emit({ type: 'error', message: 'This turn no longer fits the model\'s context window, even with everything older folded. Start a new conversation, or pick a model with a larger window.' });
          throw _overErr;
        }
      } else {
        throw e;
      }
    }
    // RESPOND: respond() is no longer offered, but a model that learned it from an old
    // conversation's history may still call it. Its text is read as the round's prose:
    // the reply, ending the turn (other calls batched with it are dropped).
    const _respondCall = round.tool_calls.find(tc => tc && tc.function && tc.function.name === 'respond');
    if (_respondCall) {
      let _a = {}; try { _a = JSON.parse(_respondCall.function.arguments || '{}'); } catch (_) {}
      const _t = scrubArgFraming(String(_a.text ?? '')).text;
      round.content = _t.trim() ? _t : (round.content || '');
      round.tool_calls = [];
    }
    round.content = _stripFoldNoticeEcho(round.content);
    const _thinkOverrun = round.finish_reason === 'length' && !round.tool_calls.length && !(round.content || '').trim();
    let _thinkOverrunFinal = false;
    if (_thinkOverrun) {
      ctx._thinkOverruns++;
      _thinkOverrunFinal = ctx._thinkOverruns > MAX_THINK_OVERRUNS;
    }
    // EMPTY END: no tool call, no prose, not an overrun — the model stopped and said
    // nothing (seen after a non-image went through load_image: calba, jpujol, 10-27).
    // Asked ONCE; a second empty round ends with what the turn did.
    const _emptyEnd = !round.tool_calls.length && !(round.content || '').trim() && !_thinkOverrun;
    const _emptyReask = _emptyEnd && !ctx._emptyReasked && !ctx.signal?.aborted;
    let respondLocaleOverride = null;
    if (_thinkOverrun) {
      // nothing to show (no content); the retry/nudge lives in the no-tool-call block below
    } else if (round.tool_calls.length) {
      // A working round's prose is the model's progress note to the user
      // (the page draws it as a timeline node before its tool calls). It stays the
      // message's content, so the model sees what it said and a reload redraws it.
      round.content = (round.content || '').trim();
    } else if (_emptyReask) {
      // nothing to show yet: the re-ask lives in the no-tool-call block below
    } else {
      if (!(round.content || '').trim()) round.content = _emptyTurnSummary(messages.slice(_turnStart));
      (ctx._replyTexts || (ctx._replyTexts = [])).push(round.content);   // .work/ files it names get a card
      respondLocaleOverride = ctx._localize || null;   // the session reply language; the page localizes the reply
    }
    ctx.emit({ type: 'round_end', content: round.content, tool_calls: round.tool_calls, locale: respondLocaleOverride || undefined });
    // model: the one that actually served this round (the vision round runs on the
    // fallback) so the page's usage rows attribute tokens to the real model.
    if (round.usage) ctx.emit({ type: 'usage', usage: round.usage, model: reqBody.model });
    if (round.usage && round.usage.prompt_tokens > 0 && ctx._ladder.reqChars > 0) {
      const r = round.usage.prompt_tokens / ctx._ladder.reqChars;
      if (r > 0.01 && r < 2 && Math.abs(r - ctx._ladder.ratio) > 0.005) { ctx._ladder.ratio = r; ctx.emit({ type: 'ladder', folds: [...ctx._ladder.folds], ratio: r, window: ctx._ladder.window, rungs: [...ctx._ladder.rungs] }); }
    }
    if (ctx._clr && round.usage && round.usage.prompt_tokens > 0) { ctx._clr.lastPrompt = round.usage.prompt_tokens; ctx._clr.atLen = messages.length; }
    // Per-round live rate: exact completion_tokens over this round's decode span
    // (first token -> stream end). The page paints it into the live msg-timer so
    // tok/s updates at every ROUND boundary, not only when the whole turn ends.
    if (round.usage && (round.usage.completion_tokens | 0) > 0 && round.decode_ms > 0) {
      ctx.emit({ type: 'rate', completion_tokens: round.usage.completion_tokens, decode_ms: Math.round(round.decode_ms), bench: /bench/i.test(String(config.model || '')) });
    }
    if (!round.tool_calls.length) {
      if (_thinkOverrun) {
        const _capTok = round.usage && round.usage.completion_tokens ? round.usage.completion_tokens : null;
        // NEVER drop the round: the truncated reasoning stays in history and in the
        // thinking box, flagged, so the transcript shows what actually happened.
        const tm = { role: 'assistant',
          content: '[reasoning cut at the output cap' + (_capTok ? ' (' + _capTok + ' tokens)' : '') + ' before any action was emitted]',
          finish_reason: 'length' };
        if (round.reasoning_content) tm.reasoning = round.reasoning_content;
        messages.push(tm);
        await emitAdded(tm);
        if (!_thinkOverrunFinal && !ctx.signal?.aborted) {
          setReminder('think-overrun',
            '<system-reminder>OUTPUT CAP HIT WHILE REASONING (finish_reason=length' + (_capTok ? ', ' + _capTok + ' completion tokens' : '') + '): '
            + 'your entire output budget was spent thinking and NO tool call and NO reply was emitted. Nothing you reasoned reached the user or the tools. '
            + 'Do NOT resume or redo that reasoning; it will hit the same cap. Act now: emit the single next tool call (or your answer) immediately, '
            + 'with at most a few sentences of reasoning. If the step is large, split it into smaller tool calls. '
            + '(overrun ' + ctx._thinkOverruns + '/' + MAX_THINK_OVERRUNS + ')</system-reminder>',
            { attempt: ctx._thinkOverruns, completion_tokens: _capTok });
          continue;
        }
        // Retries exhausted (or aborted): end the turn VISIBLY, never silently.
        ctx.emit({ type: 'error', message: 'Output-token cap hit ' + ctx._thinkOverruns + ' times in a row while reasoning; no action was produced. Turn ended with unfinished work.' });
        if (round.content) {
          const fm = { role: 'assistant', content: round.content, finish_reason: 'length' };
          messages.push(fm);
          await emitAdded(fm);
        }
        break;
      }
      if (_emptyReask) {
        ctx._emptyReasked = true;
        setReminder('empty-reply',
          '<system-reminder>Your last message was EMPTY: no reply and no tool call, so the user saw nothing. '
          + 'Answer the user now in plain text, with no tool call: what you did this turn, what the result is, and what is left (or what you need from them). '
          + 'Do not start new work.</system-reminder>');
        continue;
      }
      // No tool calls: the turn ends here, on this prose (delivered above as the reply).
      if (round.content) {
        const m = { role: 'assistant', content: round.content, finish_reason: round.finish_reason };
        messages.push(m);
        await emitAdded(m);
      }
      // Except: a message the user steered in during this round gets answered now
      // instead of stranded until a fresh turn.
      if (!ctx.signal?.aborted && ((_agentSteers.get(ctx.agentId) || []).length)) { await drainSteers(); continue; }
      break;
    }
    const asstMsg = { role: 'assistant', content: round.content, tool_calls: round.tool_calls, finish_reason: round.finish_reason };
    // Preserve the model's reasoning on the tool-call turn and resend it. Across
    // multi-step tool calls the next round re-sends this assistant message, and the
    // provider needs its prior reasoning in context — dropping it makes the provider
    // error. We use OpenRouter's unified `reasoning` field (not OpenAI's
    // `reasoning_content`) so thinking survives for every reasoning model OpenRouter
    // fronts, not just OpenAI o-series. Attached only when non-empty, so models
    // that don't emit reasoning never see the field.
    if (round.reasoning_content) asstMsg.reasoning = round.reasoning_content;
    messages.push(asstMsg);
    await emitAdded(asstMsg);
    const loadedImages = [];
    for (const tc of round.tool_calls) {
      if (ctx.signal && ctx.signal.aborted) break;
      if (!tc.function?.name) continue;
      // Truncated-at-cap calls: the arguments never fully arrived — the provider cut
      // the response at its output-token cap mid-JSON. Running the tool would produce
      // a misleading "missing parameter" error the model blames on itself and retries
      // verbatim, looping until interrupted. Name the real cause and demand a smaller
      // output instead.
      if (round.truncated_tool_ids && round.truncated_tool_ids.includes(tc.id)) {
        const _capTok = round.usage && round.usage.completion_tokens ? round.usage.completion_tokens : null;
        const trunc = 'CALL TRUNCATED: the arguments of this ' + tc.function.name + ' call were CUT OFF mid-stream — '
          + 'the response hit the provider\'s output-token cap (finish_reason=length'
          + (_capTok ? ', ' + _capTok + ' completion tokens' : '') + ') before the JSON finished. '
          + 'What you wrote never arrived; the arguments shown in history ("{}" or partial) are a salvage artifact, not your mistake. '
          + 'Do NOT retry the same call — it will be truncated at the same point again. '
          + 'Produce LESS output per call: write a much shorter first version of the file, then grow it with follow-up edit_file calls '
          + '(e.g. leave a <!-- MORE --> marker and replace it with the next chunk), or simplify the content itself.';
        ctx.emit({ type: 'tool_started', tc });
        ctx.emit({ type: 'tool_result', id: tc.id, result: trunc });
        const tmsg = { role: 'tool', tool_call_id: tc.id, content: trunc };
        messages.push(tmsg);
        await emitAdded(tmsg);
        continue;
      }
      let parsedArgs = {}; try { parsedArgs = JSON.parse(tc.function.arguments || '{}'); } catch (_) {}
      ctx.emit({ type: 'tool_started', tc });
      ctx._currentToolCallId = tc.id;   // tools that emit nested events tag them to this box
      let toolOut;
      if (ctx._workExcluded) { await ctx._workExcluded; ctx._workExcluded = null; }   // .work/ excluded from git before any tool writes
      const _toolStart = _profNow();
      let _toolErr = false;
      // Touched-file attribution is by OWNER STAMP (ctx.agentId on each write's
      // forward-to-page payload), routed by the postMessage interceptor to this
      // run's registered sink — not a shared armed pointer. So a python write
      // relayed after this call returns still lands in the RIGHT conversation
      // even while another chat's tool is mid-flight.
      const _wallStart = Date.now();
      try { toolOut = await runToolGuarded(tc.function.name, parsedArgs, ctx); }
      catch (e) { toolOut = { result: 'Error: ' + (e && e.message || e) }; _toolErr = true; }
      // Profiling: per-tool wall time (run_python == pyodide). Count as an error
      // when the call threw or the tool returned an "Error:" result.
      _profTool(tc.function.name, _profNow() - _toolStart,
        _toolErr || /^(\[r\d+\] )?Error:/.test((toolOut && toolOut.result) || ''));
      // Progressive file surfacing: announce files this call just touched so the
      // user sees the deliverable appear NOW (its card auto-reloads on later
      // writes); the turn-end emit re-sends the full list for final ordering.
      if (ctx._filesTouched && ctx._filesTouched.size) {
        try {
          const fresh = [];
          for (const [p, ts] of ctx._filesTouched) {
            if (!p || _ftExcluded(p)) continue;
            if ((ctx._ftAnnounced.get(p) || 0) >= ts) continue;
            ctx._ftAnnounced.set(p, ts); fresh.push({ path: p, ts });
          }
          if (fresh.length) ctx.emit({ type: 'files_touched', files: fresh, partial: true });
        } catch (_) {}
      }
      let safeResult = truncateToolResult(toolOut.result);
      // Citable result id: every result is tagged "[rN]", so the model can point at it.
      {
        const rid = 'r' + (++ctx._resultSeq);
        (ctx._resultIds || (ctx._resultIds = new Set())).add(rid);
        // No read_output: a long result is also a file in the chat's scratch folder,
        // so the model can cat/grep it after it is truncated here or folded out of context.
        {
          const full = typeof toolOut.result === 'string' ? toolOut.result : (() => { try { return JSON.stringify(toolOut.result); } catch (_) { return String(toolOut.result); } })();
          if (full.length > RESULT_FILE_MIN) {
            const rel = '.work/' + _shellfsOf(ctx) + '/out/' + rid + '.txt';
            const ws = _wsFolder(ctx);
            _diagramWriteBytes(ws ? ws + '/' + rel : rel, new TextEncoder().encode(full), ctx).catch(() => {});
            safeResult = safeResult.replace('[truncated: tool result exceeded 30kB]', '[truncated at 30kB; the full output is in /root/' + rel + ']');
          }
        }
        safeResult = '[' + rid + '] ' + safeResult;
      }
      // shot: the saved screenshot's key, for the picture inside the tool's box (live, and on
      // reload from the saved copy; never sent to the model).
      const shot = toolOut && toolOut.shot ? toolOut.shot : null;
      ctx.emit({ type: 'tool_result', id: tc.id, result: safeResult, ...(shot ? { shot } : {}) });
      const toolMsg = { role: 'tool', tool_call_id: tc.id, content: safeResult };
      messages.push(toolMsg);
      await emitAdded(shot ? Object.assign({}, toolMsg, { _shot: shot }) : toolMsg);
      if (toolOut && toolOut.image && toolOut.image.dataUrl) loadedImages.push(Object.assign({ from: tc.function.name }, toolOut.image));
      if (toolOut && Array.isArray(toolOut.images)) for (const im of toolOut.images) if (im && im.dataUrl) loadedImages.push(Object.assign({ from: tc.function.name }, im));
    }
    // The supervisor: after the round, a side judge when the turn may be stuck (see _supervise)
    if (!(ctx.signal && ctx.signal.aborted)) {
      try { await _supervise(ctx, messages, _turnStart, emitAdded); } catch (e) { console.warn('[supervisor]', e); }
    }
    if (loadedImages.length) {
      messages.push({ role: 'user', _loadedImage: true, content: loadedImages.map(im => ({ type: 'image_url', image_url: { url: im.dataUrl } })) });
      const imgMsg = { role: 'user', _loadedImage: true, content: loadedImages.map(im => ({ type: 'image_url', image_url: { url: 'opfs://' + im.path }, from: im.from, ...(im.saved ? { saved: im.saved } : {}), ...(im.page ? { page: im.page } : {}) })) };
      await emitAdded(imgMsg);
    }
    // Nothing is summarized, ever (compaction removed 2026-11-23): folding keeps the request
    // small, and an over-context rejection folds harder (the catch around the request above).
  }
  await _ensureWorkExcluded(ctx);   // a repo cloned or init-ed in the folder this turn
  // Touched-file surfacing (main loop only): the deduped, oldest-first list of
  // files this turn touched — the page renders one card per file (newest at the
  // bottom; .html/images auto-expand, the rest collapse to a clickable card).
  // This REPLACES show_artifact: surfacing is harness-owned, the model cannot
  // forget it. Deliverable localization (the old show_artifact side effect)
  // triggers here too, off-turn, for translatable deliverable formats.
  if (ctx._filesTouched && ctx._filesTouched.size) {
    try {
      // A .work/ file the reply names gets a card — unless a file of the same name already
      // has one (it was built in .work/ and then moved or copied out).
      const _base = (p) => String(p).split(/[\\/]/).pop().toLowerCase();
      const shownNames = new Set([...ctx._filesTouched.keys()].filter(p => p && !_ftExcluded(p)).map(_base));
      // A .work/ file is a result when the reply names it (a reply often walks through its
      // scratch files without delivering them). Cards follow the order the files were touched.
      const files = [...ctx._filesTouched.entries()]
        .filter(([p]) => p && (!_ftExcluded(p) || (_ftWork(p) && !shownNames.has(_base(p)) && _ftNamedInReply(p, ctx._replyTexts))))
        .map(([path, ts]) => ({ path, ts }))
        .sort((a, b) => a.ts - b.ts);
      if (files.length) {
        ctx.emit({ type: 'files_touched', files, partial: false });
        const lx = ctx._localize;
        if (lx && lx.code) for (const f of files) if (!_isLocated(f.path) && /\.(html?|docx|md)$/i.test(f.path)) _localizeArtifactOffTurn(f.path, ctx, lx);
      }
    } catch (_) {}
  }
  // Per-turn profiling report (main loop only — see _emitTiming above). Also
  // called from the message handler's finally so a thrown turn still reports.
  _emitTiming();
  ctx.emit({ type: 'agent_done', persistedCount: ctx._persistCount });
}

// ============================================================
// write_file / edit_file
// ============================================================
async function tool_write_file({ path, content, overwrite, _conv }, ctx) {
  if (_onPc(ctx, path)) return _pcWriteFile({ path, content, overwrite }, ctx);
  if (_cfFolder(ctx)) return _cfWriteFile({ path, content, overwrite }, ctx);
  if (!path) return { result: 'Error: path is required.' };
  const norm = normFilesPath(path);
  let existed = false;
  if (!overwrite) try {
    const root = await opfsRoot();
    const parts = norm.split('/').filter(Boolean); const name = parts.pop();
    let dir = root;
    for (const p of parts) { dir = await dir.getDirectoryHandle(p, { create: false }); }
    try {
      await dir.getFileHandle(name);
      let existing = ''; try { existing = new TextDecoder().decode(await opfsReadBytes(norm)); } catch (_) {}
      // Writing byte-identical content over itself is a no-op, not a conflict.
      if ((content || '') === existing) return { result: `${norm} already contains exactly this content (${existing.length} bytes) — no write needed.` };
      // Refusal echo dedupe: if this exact content was already emitted into the
      // conversation (a prior read or refusal), don't re-echo it.
      const echoKey = (_conv || '') + '|' + norm + '|refusal';
      const hint = `Pick ONE: (a) small change → edit_file it in place; (b) full replacement intended → call write_file again with overwrite:true. NEVER save a renamed copy like ${name.replace(/(\.[^.]*)?$/, '_v2$1')}.`;
      const h = _fnv1a(existing);
      if (_emittedFileHashes.get(echoKey) === h) {
        return { result: `${norm} already exists (${existing.length} bytes, unchanged since it last appeared in your context) — NOT overwritten. ${hint}` };
      }
      _emittedFileHashes.set(echoKey, h);
      const CAP = 2000;
      const shown = existing.length > CAP ? existing.slice(0, CAP) + `\n…(truncated; ${existing.length} bytes total — read_file to see the rest)` : existing;
      return { result: `${norm} already exists (${existing.length} bytes) — NOT overwritten. ${hint} Current content (head):\n\n${shown}` };
    } catch (e) { if (e.name !== 'NotFoundError') throw e; }
  } catch (_) {}
  else try {
    // Overwrite path: only note whether the file existed, for an honest verb.
    const root = await opfsRoot();
    const parts = norm.split('/').filter(Boolean); const name = parts.pop();
    let dir = root;
    for (const p of parts) { dir = await dir.getDirectoryHandle(p, { create: false }); }
    await dir.getFileHandle(name); existed = true;
  } catch (_) {}
  try {
    await opfsWriteBytes(norm, new TextEncoder().encode(content || ''));
    _invalidateFileCache(norm);   // content changed → a re-read must re-emit, not stub
    // Notify the page so sync state marks this file dirty (prevents sync deletion).
    self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [norm], owner: ctx && ctx.agentId } });
    // Keep the Pyodide pool's MEMFS coherent with this OPFS write so a following
    // run_python sees it (per-worker FIFO ⇒ this lands before any later run).
    return { result: `${existed ? 'Overwrote' : 'Created'}: ${norm} (${new Blob([content]).size} bytes)` };
  } catch (e) { return { result: `Write failed: ${e.message}` }; }
}

// ============================================================
// delete_file
// ============================================================
// Removes a file (or directory) from OPFS and propagates the deletion the same
// way a python-side os.remove does: the page relays `opfs-deleted-by-python`
// (name is historical — it is the generic deletion channel) to the sync provider,
// which deletes the cloud copy through the confirm-before-trim handshake and
// fans `opfs-removed` out to the Pyodide pool so sibling interpreters drop
// their MEMFS copies. sandpie/ is refused: it holds system state (memories,
// skills, conversation JSONL) that has its own flows.
async function tool_delete_file({ path, recursive }, ctx) {
  if (_isSharedPkgPath(path)) ctx = _wsCtx(ctx);   // shared apps: the hub, from any conversation
  if (_onPc(ctx, path)) return _pcDeleteFile({ path, recursive }, ctx);
  if (_cfFolder(ctx)) return _cfDeleteFile({ path, recursive }, ctx);
  if (!path) return { result: 'Error: path is required.' };
  const norm = normFilesPath(path);
  if (!norm) return { result: 'Refused: cannot delete the /files/ root.' };
  // An installed shared app (or a file of it): deleted on the team hub, for everyone — owner
  // only (sharing.js removeInstalled). Same as `rm` in walios.
  if (_isSharedPkgPath(norm) && norm !== 'sandpie/shared-installed') {
    const rel = norm.replace(/^files\//, '');
    if (rel.split('/').length === 3 && !recursive) return { result: `Refused: ${rel} is a whole shared app — pass recursive:true to delete it from the team hub for everyone.` };
    const p = await _pageCall('shared-remove-request', { paths: [rel] }, 60000);
    const r = p && Array.isArray(p.results) && p.results[0];
    if (r && r.ok) { _invalidateFileCache(rel); return { result: `Deleted from the team hub: ${rel}` }; }
    if (r && r.code === 'ENOENT') return { result: `Not found: ${rel} — the team hub does not list it.` };
    return { result: `Refused: ${rel} — ${(r && r.error) || 'the app page did not answer; nothing was deleted'}` };
  }
  // sandpie/ is protected EXCEPT skills/: individual skill folders are user-manageable
  // (install/remove at will), so deleting under sandpie/skills/ is allowed.
  if (norm === 'sandpie' || (norm.startsWith('sandpie/') && !norm.startsWith('sandpie/skills/'))) {
    return { result: `Refused: ${norm} is under sandpie/ — system data (memories, conversations, scripts). Not deletable with this tool. (Exception: sandpie/skills/ IS deletable.)` };
  }
  try {
    const root = await opfsRoot();
    const parts = norm.split('/').filter(Boolean); const name = parts.pop();
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: false });
    await dir.removeEntry(name, { recursive: !!recursive });
    _invalidateFileCache(norm);   // gone → a re-read must NOT claim "unchanged, in your context"
    _wsGone.set(norm, Date.now());
    self.postMessage({ type: 'forward-to-page', payload: { type: 'opfs-deleted-by-python', paths: [norm], owner: ctx && ctx.agentId } });
    return { result: `Deleted: ${norm}` };
  } catch (e) {
    if (e && e.name === 'NotFoundError') {
      // Only in the cloud (dehydrated): list_files shows it, so delete it there too (the page's
      // delete handshake removes the cloud copy), instead of "not found".
      const parent = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
      let inCloud = null;
      try { inCloud = (await _cloudEntriesUnder(parent, false)).find((x) => x.path === norm) || null; } catch (_) {}
      if (inCloud && (inCloud.kind !== 'directory' || recursive)) {
        _wsGone.set(norm, Date.now());
        self.postMessage({ type: 'forward-to-page', payload: { type: 'opfs-deleted-by-python', paths: [norm], owner: ctx && ctx.agentId } });
        return { result: `Deleted: ${norm}` };
      }
      if (inCloud) return { result: `Refused: ${norm} is a directory — pass recursive:true to delete it and everything inside.` };
      return { result: `Not found: ${norm} — nothing to delete.` };
    }
    if (e && (e.name === 'InvalidModificationError' || /not empty/i.test((e && e.message) || ''))) {
      return { result: `Refused: ${norm} is a non-empty directory — pass recursive:true to delete it and everything inside.` };
    }
    return { result: `Delete failed: ${(e && e.message) || e}` };
  }
}

function _matchEol(orig, lf) { return /\r\n/.test(orig) ? lf.replace(/\n/g, '\r\n') : lf; }
function _lineNosOf(text, str) {
  const out = []; let i = -1;
  while (str && (i = text.indexOf(str, i + 1)) !== -1) out.push(text.slice(0, i).split('\n').length);
  return out;
}
function _closestLines(fileLines, oldLines) {
  const target = (oldLines.find(l => l.trim()) || '').trim(); if (!target) return [];
  const pre = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };
  const scored = [];
  fileLines.forEach((l, i) => { const t = l.trim(); if (!t) return; const score = t === target ? 1e9 : (t.includes(target) || target.includes(t)) ? 1e6 : pre(t, target); if (score >= 6) scored.push({ i, t, score }); });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map(s => `  line ${s.i + 1}: ${s.t.slice(0, 120)}`);
}
function applyEdit(current, oldStr, newStr) {
  let nos = _lineNosOf(current, oldStr);
  if (nos.length === 1) return { updated: current.replace(oldStr, () => newStr) };
  if (nos.length > 1) return { error: `old_str matches ${nos.length} times (lines ${nos.join(', ')}) — add surrounding context so it matches exactly one place.` };
  const curLF = current.replace(/\r\n?/g, '\n'), oldLF = oldStr.replace(/\r\n?/g, '\n'), newLF = newStr.replace(/\r\n?/g, '\n');
  nos = _lineNosOf(curLF, oldLF);
  if (nos.length === 1) return { updated: _matchEol(current, curLF.replace(oldLF, () => newLF)), note: 'matched ignoring line endings' };
  if (nos.length > 1) return { error: `old_str matches ${nos.length} times (lines ${nos.join(', ')}) — add surrounding context so it matches exactly one place.` };
  const fileLines = curLF.split('\n'), oldLines = oldLF.split('\n');
  const rstrip = s => s.replace(/[ \t]+$/, '');
  const fN = fileLines.map(rstrip), oN = oldLines.map(rstrip);
  const hits = [];
  for (let i = 0; i + oN.length <= fN.length; i++) { let ok = true; for (let j = 0; j < oN.length; j++) if (fN[i + j] !== oN[j]) { ok = false; break; } if (ok) hits.push(i); }
  if (hits.length === 1) { const i = hits[0]; const merged = fileLines.slice(0, i).concat(newLF.split('\n'), fileLines.slice(i + oldLines.length)).join('\n'); return { updated: _matchEol(current, merged), note: 'matched ignoring trailing whitespace' }; }
  if (hits.length > 1) return { error: `old_str matches ${hits.length} places (ignoring trailing whitespace), at lines ${hits.map(i => i + 1).join(', ')} — add surrounding context to disambiguate.` };
  const near = _closestLines(fileLines, oldLines);
  return { error: 'old_str not found (tried exact, line-ending, and trailing-whitespace-tolerant matching). Read the file and copy the exact text into old_str.' + (near.length ? '\nClosest lines in the file:\n' + near.join('\n') : '') };
}

// Longest-common-subsequence line diff (classic DP + backtrack). Returns an
// ordered op list: {t:' '|'-'|'+', s}. Only ever run on the differing CORE of an
// edit (common prefix/suffix already trimmed), so the table stays small.
function _lcsDiff(o, n) {
  const m = o.length, k = n.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(k + 1));
  for (let i = m - 1; i >= 0; i--)
    for (let j = k - 1; j >= 0; j--)
      dp[i][j] = o[i] === n[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < k) {
    if (o[i] === n[j]) { ops.push({ t: ' ', s: o[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', s: o[i] }); i++; }
    else { ops.push({ t: '+', s: n[j] }); j++; }
  }
  while (i < m) { ops.push({ t: '-', s: o[i++] }); }
  while (j < k) { ops.push({ t: '+', s: n[j++] }); }
  return ops;
}

// Line-level report for a single edit_file change, for the tool result — so the
// model (and the user, in the tool box) sees exactly what changed and where.
// Trims the common prefix/suffix (cheap, O(n)) then LCS-diffs only the differing
// core, so interior unchanged lines render as CONTEXT rather than bogus -/+ churn
// and `added`/`removed` are the true minimal line counts. Returns
// { added, removed, diff } where `diff` is a unified-style, line-numbered hunk
// (counts in the @@ header include context, per convention), or '' when there's
// nothing to show (identical) or the change is too large to diff/print inline —
// in which case `added`/`removed` still carry accurate (or, for a very large
// core, upper-bound) counts for the caller's summary.
function _editReport(oldText, newText, ctx = 3) {
  const o = oldText.split('\n'), n = newText.split('\n');
  let p = 0;
  while (p < o.length && p < n.length && o[p] === n[p]) p++;
  let s = 0;
  while (s < o.length - p && s < n.length - p && o[o.length - 1 - s] === n[n.length - 1 - s]) s++;
  const oEnd = o.length - s, nEnd = n.length - s;
  const oCore = o.slice(p, oEnd), nCore = n.slice(p, nEnd);
  if (!oCore.length && !nCore.length) return { added: 0, removed: 0, diff: '' };
  // Guard the O(m·k) LCS table: on a huge differing core, skip the diff and
  // return the coarse prefix/suffix span (an upper bound) as the counts.
  if (oCore.length * nCore.length > 250000) return { added: nCore.length, removed: oCore.length, diff: '' };

  const ops = _lcsDiff(oCore, nCore);
  let added = 0, removed = 0;
  for (const op of ops) { if (op.t === '+') added++; else if (op.t === '-') removed++; }
  if (added + removed === 0) return { added: 0, removed: 0, diff: '' };
  if (added + removed > 200) return { added, removed, diff: '' };   // too big — caller summarizes

  const lead = Math.min(ctx, p), trail = Math.min(ctx, o.length - oEnd);
  const body = [];
  let oi = p - lead, ni = p - lead;
  for (let i = 0; i < lead; i++) { body.push({ t: ' ', s: o[oi], oi, ni }); oi++; ni++; }
  for (const op of ops) {
    if (op.t === ' ') { body.push({ t: ' ', s: op.s, oi, ni }); oi++; ni++; }
    else if (op.t === '-') { body.push({ t: '-', s: op.s, oi }); oi++; }
    else { body.push({ t: '+', s: op.s, ni }); ni++; }
  }
  for (let i = 0; i < trail; i++) { body.push({ t: ' ', s: o[oEnd + i], oi: oEnd + i, ni: nEnd + i }); }

  const oldLen = body.reduce((a, b) => a + (b.t !== '+' ? 1 : 0), 0);
  const newLen = body.reduce((a, b) => a + (b.t !== '-' ? 1 : 0), 0);
  const start = (p - lead) + 1;
  const pad = String(Math.max(oEnd, nEnd, 1) + trail).length;
  const num = k => String(k).padStart(pad, ' ');
  const out = [`@@ -${start},${oldLen} +${start},${newLen} @@`];
  for (const b of body) {
    if (b.t === ' ') out.push(`  ${num(b.ni + 1)}  ${b.s}`);
    else if (b.t === '-') out.push(`- ${num(b.oi + 1)}  ${b.s}`);
    else out.push(`+ ${num(b.ni + 1)}  ${b.s}`);
  }
  return { added, removed, diff: out.join('\n') };
}

async function tool_edit_file({ path, old_str, new_str = '' }, ctx) {
  if (_onPc(ctx, path)) return _pcEditFile({ path, old_str, new_str }, ctx);
  if (_cfFolder(ctx)) return _cfEditFile({ path, old_str, new_str }, ctx);
  if (!path) return { result: 'Error: path is required.' };
  if (!old_str) return { result: 'Error: old_str is required.' };
  const norm = normFilesPath(path);
  let current;
  try { current = new TextDecoder().decode(await opfsReadBytes(norm)); }
  catch {
    // Dehydrated: edit a not-yet-downloaded cloud file by hydrating it first.
    try {
      if (!(await hydrateAsync(norm))) return { result: `File not found: ${norm}. Use write_file to create it.` };
      current = new TextDecoder().decode(await opfsReadBytes(norm));
    } catch { return { result: `File not found: ${norm}. Use write_file to create it.` }; }
  }
  const res = applyEdit(current, old_str, new_str);
  if (res.error) return { result: res.error };
  try {
    await opfsWriteBytes(norm, new TextEncoder().encode(res.updated));
    _invalidateFileCache(norm);   // content changed → a re-read must re-emit, not stub
    // Notify the page so sync state marks this file dirty (prevents sync deletion).
    self.postMessage({ type: 'forward-to-page', payload: { type: 'sw-opfs-changed', paths: [norm], owner: ctx && ctx.agentId } });
    const head = `Edited ${norm}${res.note ? ' (' + res.note + ')' : ''}`;
    const rep = _editReport(current, res.updated);
    let result;
    if (rep.added === 0 && rep.removed === 0) result = `${head} — no line changes (content is identical).`;
    else if (rep.diff) result = `${head} (+${rep.added} -${rep.removed})\n${rep.diff}`;
    else result = `${head} — +${rep.added} -${rep.removed} line(s); diff too large to show inline.`;
    return { result };
  } catch (e) { return { result: `Edit failed: ${e.message}` }; }
}
