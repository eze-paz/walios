// A walios kernel rig for reliability tests: the real wali-worker.js (plus its OPFS and WISP
// workers) driven straight from a small page in HEADLESS Chromium -- no host app, no
// model, nothing on the screen. Used by the e2e-reliab-*.mjs and soak-*.mjs tests.
//
//   const rig = await startRig({ kernelDir, wisp, cdnCache, phone });   (always cross-origin isolated: SAB is walios's only engine)
//   const k = await rig.page.evaluate(...)   // or the helpers below
//   await rig.close();
//
// Page API (window.RIG), all promise-returning:
//   boot(id, { wisp: url|true|false, fallback, opfs: true|false, base })  a kernel worker (+ bridges);
//                            base '/k/<name>/' = a kernel from startRig's o.kernels[name]
//   run(id, sh, ms)          one `sh -c` run -> { code, out, err, ms } ; code 'timeout' after ms (then killall)
//   autostart(id, list)      register servers started on their first client
//   http(id, port, req, ms)  page -> guest loopback TCP (the 'tcp-open' bridge): raw request
//                            bytes in, { ok, status, body, ms, why } out
//   relay(id, url, fallback) point a live kernel's WISP worker at another relay
//   terminate(id)            drop the kernel (as a host's reaper does)
//   events(id)               kernel messages the rig did not consume (bridge-dead, stuck, ...)
//
// Package files (rclone is 67 MB) are fetched from the farm's GitHub Releases once and kept in
// cdnCache (default: the OS temp dir), so a soak does not re-download them.
//
// Env: KERNEL_DIR serves wali-worker.js / wali-proc-worker.js / opfs-worker.js /
// wisp-worker.js from that directory (e.g. a walios checkout's kernel/) instead of walios/.
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Where the page's files come from, in this repo:
//   /walios/<f>                   kernel/ (the source), then WALIOS_ASSETS (files only the box serves,
//                                 e.g. a copy of a host's /walios/), then browser/
const WAL_DIRS = [path.join(repoRoot, 'kernel'), process.env.WALIOS_ASSETS, path.join(repoRoot, 'browser')].filter(Boolean).map((d) => path.resolve(d));
const walFile = (name) => { for (const d of WAL_DIRS) { const f = path.join(d, name); if (fs.existsSync(f) && !fs.statSync(f).isDirectory()) return f; } return null; };
const served = (f) => [repoRoot, ...WAL_DIRS].some((d) => f.startsWith(d));
const CDN = 'https://github.com/eze-paz/walios/releases/download/';   // the farm's GitHub Releases, downloaded node-side
const DEFAULT_INDEX = CDN + 'farm-2026-11-30-92m-merge-x11e/index.json';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.wasm': 'application/wasm', '.gz': 'application/gzip', '.pem': 'text/plain', '.py': 'text/x-python', '.svg': 'image/svg+xml' };
const KERNEL_FILES = new Set(['wali-worker.js', 'wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js']);

function fetchBuf(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return fetchBuf(new URL(res.headers.location, url).href).then(resolve, reject); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(url + ' HTTP ' + res.statusCode)); }
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => resolve(Buffer.concat(parts))); res.on('error', reject);
    }).on('error', reject);
  });
}

export async function startRig(o = {}) {
  if (o.nocoi) throw new Error('startRig: nocoi is gone -- walios needs a cross-origin isolated page (SharedArrayBuffer is its only engine)');
  const kdir = o.kernelDir || process.env.KERNEL_DIR || '';
  const cache = o.cdnCache || path.join(os.tmpdir(), 'walios-rig-cdn');
  fs.mkdirSync(cache, { recursive: true });
  const indexUrl = o.index || DEFAULT_INDEX;
  // the farm index with every file re-pointed at this server's /cdn/ (cached on disk)
  const idxFile = path.join(cache, encodeURIComponent(indexUrl));
  if (!fs.existsSync(idxFile)) fs.writeFileSync(idxFile, await fetchBuf(indexUrl));
  const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
  for (const v of Object.values(idx.packages || {})) if (v.file) v.file = '/cdn/' + new URL(v.file, indexUrl).href.slice(CDN.length);
  // o.localPkgs {name: path}: serve a locally built program instead of the farm's (A/B a runtime patch)
  const localPkgs = o.localPkgs || (process.env.LOCAL_PKGS ? JSON.parse(process.env.LOCAL_PKGS) : {});
  for (const [n, p] of Object.entries(localPkgs)) { if (!idx.packages[n]) idx.packages[n] = { kind: 'exe', ver: 'local' }; idx.packages[n].file = '/__localpkg/' + n + '.wasm?m=' + fs.statSync(p).mtimeMs;
    const b = fs.readFileSync(p); idx.packages[n].size = b.length; idx.packages[n].sha256 = (await import('node:crypto')).createHash('sha256').update(b).digest('hex'); }   // the farm's size/hash were for ITS file
  const idxBody = Buffer.from(JSON.stringify(idx));
  const inflight = new Map();
  const cdnGet = (rel) => {
    const f = path.join(cache, rel.replace(/[\\/:*?"<>|]/g, '_'));
    if (fs.existsSync(f)) return Promise.resolve(f);
    if (!inflight.has(rel)) inflight.set(rel, fetchBuf(CDN + rel).then((b) => { fs.writeFileSync(f + '.part', b); fs.renameSync(f + '.part', f); return f; }).finally(() => inflight.delete(rel)));
    return inflight.get(rel);
  };
  const prefix = 'self.WALIOS_FARM_INDEX = self.location.origin + "/__farm-index.json";\n';
  const stats = { requests: 0 };
  const server = http.createServer(async (req, res) => {
    stats.requests++;
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    const h = { 'cache-control': 'no-store', 'cross-origin-resource-policy': 'cross-origin',
      'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
    try {
      if (rel === '__rig.html') { res.writeHead(200, { ...h, 'content-type': 'text/html' }); return res.end(RIG_HTML); }
      if (rel === '__rig.js') { res.writeHead(200, { ...h, 'content-type': 'text/javascript' }); return res.end(RIG_PAGE_JS); }
      if (rel === '__farm-index.json') { res.writeHead(200, { ...h, 'content-type': 'application/json' }); return res.end(idxBody); }
      if (rel.startsWith('__localpkg/')) { const n = rel.slice(11).replace(/.wasm$/, ''); if (localPkgs[n]) { res.writeHead(200, { ...h, 'content-type': 'application/wasm' }); return fs.createReadStream(localPkgs[n]).pipe(res); } }
      if (rel.startsWith('cdn/')) { const f = await cdnGet(rel.slice(4)); res.writeHead(200, { ...h, 'content-type': MIME[path.extname(rel)] || 'application/octet-stream' }); return fs.createReadStream(f).pipe(res); }
      if (o.route) { const r = await o.route(rel, req, res, h); if (r) return; }
      let file = rel.startsWith('walios/') ? (walFile(rel.slice(7)) || path.join(repoRoot, rel)) : path.join(repoRoot, rel);
      if (kdir && rel.startsWith('walios/') && KERNEL_FILES.has(rel.slice(7))) file = path.join(kdir, rel.slice(7));
      // o.kernels {name: dir}: a second (third...) kernel in the same page, at /k/<name>/ (boot's base)
      const km = o.kernels ? /^k\/([A-Za-z0-9_-]+)\/(.+)$/.exec(rel) : null;
      if (process.env.RIG_LOCAL_ART && process.env.RIG_LOCAL_ART.split(',').some((n) => rel.endsWith(n))) console.log('[rig] served ' + rel);
      if (km && o.kernels[km[1]]) {
        const kf = path.join(o.kernels[km[1]], km[2]);
        if (KERNEL_FILES.has(km[2]) && fs.existsSync(kf)) { res.writeHead(200, { ...h, 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(kf)); }
        // everything else the kernel fetches relative to itself: /walios/'s -- unless that kernel's own
        // dir has the file (a per-kernel asset, e.g. another git.wasm for a libc A/B)
        file = fs.existsSync(kf) && !fs.statSync(kf).isDirectory() ? kf : (walFile(km[2]) || path.join(repoRoot, 'kernel', km[2]));
        if (file === kf) { res.writeHead(200, { ...h, 'content-type': MIME[path.extname(kf)] || 'application/octet-stream' }); return res.end(fs.readFileSync(kf)); }
      }
      if (!served(file) && !(kdir && file.startsWith(path.resolve(kdir)))) { res.writeHead(404); return res.end('nf'); }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('nf'); }
      let body = fs.readFileSync(file);
      if (rel === 'walios/walios-backend.js') {
        // RIG_LOCAL_ART: these OS_FILES names come from the rig, not Dropbox -- relative to each kernel, so
        // a kernel dir can carry its own copy (o.kernels; a git.wasm A/B)
        for (const n of (process.env.RIG_LOCAL_ART || '').split(',').filter(Boolean)) {
          const t = body.toString('utf8'), re = new RegExp('\\n\\s*"' + n.replace(/[.?*+]/g, '\\$&') + '":\\s*"[^"]*",');
          if (!re.test(t)) throw new Error('RIG_LOCAL_ART: no OS_FILES entry ' + n);
          body = Buffer.from(t.replace(re, ''));
        }
        body = Buffer.concat([Buffer.from(prefix), body]);
      }
      res.writeHead(200, { ...h, 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch (e) { try { res.writeHead(500); res.end(String(e)); } catch (_) {} }
  });
  // WISP relay for outbound sockets (walios's relay/wisp.js; RIG_SERVER_DIR: another copy), when one is wanted
  if (o.wisp) {
    const srv = [process.env.RIG_SERVER_DIR, path.join(repoRoot, 'relay')].filter(Boolean).find((d) => fs.existsSync(path.join(d, 'wisp.js')));
    if (!srv) throw new Error('relay/wisp.js not found (needed for a WISP relay)');
    process.env.WISP_ENABLED = '1'; process.env.WISP_ALLOW_HOSTS = '*'; process.env.WISP_ALLOW_PORTS = o.wispPorts || process.env.WISP_ALLOW_PORTS || '80,443';
    const require = createRequire(import.meta.url);
    if (o.wispLoopback) {
      // Test relay may reach this PC's loopback (the rig's own HTTP fixtures); names in
      // o.wispHosts ({name: ip}) resolve to what they map to. Never in production: there
      // netguard refuses private and loopback addresses.
      const ng = require.resolve(path.join(srv, 'netguard.js'));
      const map = o.wispHosts || {};
      require.cache[ng] = { id: ng, filename: ng, loaded: true, exports: {
        isBlockedIp: () => false,
        resolvePublicHost: async (h) => { if (map[h]) return map[h]; const net = await import('node:net'); if (net.isIP(h)) return h; const dns = await import('node:dns'); return (await dns.promises.lookup(h, { family: 4 })).address; } } };
      // The guest's 127.x is its OWN loopback, so a fixture on this PC's 127.0.0.1 is given a
      // fake 10.x address (o.wispNat {fake: real}) and the relay's connect is re-pointed here.
      // (Listening on a LAN address instead could pop a Windows Firewall prompt.)
      const nat = o.wispNat || {};
      const net = require('node:net'); const c0 = net.connect;
      net.connect = function (opt, ...rest) { if (opt && typeof opt === 'object' && nat[opt.host]) opt = { ...opt, host: nat[opt.host] }; const sk = c0.call(this, opt, ...rest);
        if (process.env.RIG_RELAY_TRACE) { let n = 0; const w0 = sk.write; sk.write = function (d, ...r) { n += d.length; return w0.call(this, d, ...r); }; sk.on('close', () => console.log('[relay->' + opt.host + ':' + opt.port + '] wrote ' + n)); }
        return sk; };
    }
    require(path.join(srv, 'wisp.js')).attachWisp(server, { log: () => {}, warn: () => {}, error: () => {} });
  }
  // relay fault injection: every upgraded (WebSocket) socket, so a test can drop them all
  const wsSocks = new Set();
  server.on('upgrade', (req, sock) => { wsSocks.add(sock); sock.on('close', () => wsSocks.delete(sock)); sock.on('error', () => {}); });
  let relayBlocked = false;
  server.on('upgrade', (req, sock) => { if (relayBlocked) { try { sock.destroy(); } catch (_) {} } });
  await new Promise((r) => server.listen(o.port || 0, '127.0.0.1', r));
  const port = server.address().port;
  const require = createRequire(import.meta.url);
  let pw;
  try { pw = require('playwright'); } catch (_) { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
  // o.browser (or RIG_BROWSER): 'chromium' (default) or 'firefox' -- Firefox has OPFS sync handles
  // without modes, so the disk image takes its no-shared-handles path there
  const chromium = pw[o.browser || process.env.RIG_BROWSER || 'chromium'];
  const exe = process.env.RIG_EXE ? { executablePath: process.env.RIG_EXE } : {};   // a browser build other than Playwright's own
  // Headless, always (CLAUDE.md: tests never open a window in front of the owner).
  let ctxOpts = o.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' } : {};
  // RIG_DEVICE (e.g. 'iPhone 13' with RIG_BROWSER=webkit): a Playwright device profile -- an iPhone user
  // agent puts the kernel in its iOS low-memory profile (LOWMEM), as on a real iPhone
  if (process.env.RIG_DEVICE) { const d = pw.devices[process.env.RIG_DEVICE]; if (!d) throw new Error('no Playwright device ' + process.env.RIG_DEVICE); const { defaultBrowserType, ...rest } = d; ctxOpts = rest; }
  // o.disk (or RIG_DISK=1): a real on-disk profile in a fresh temp dir. The default context is
  // incognito, whose OPFS lives in memory behind IPC: every sync-handle read there costs ~1 ms
  // (6 us on disk), so speed measurements need this.
  let browser, ctx;
  if (o.disk || process.env.RIG_DISK === '1') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-img-'));
    ctx = await chromium.launchPersistentContext(dir, { headless: true, args: o.args || [], ...exe, ...ctxOpts });
    browser = { close: async () => { await ctx.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} } };
  } else {
    browser = await chromium.launch({ headless: true, args: o.args || [], ...exe });
    ctx = await browser.newContext(ctxOpts);
  }
  const page = ctx.pages()[0] || await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { logs.push(m.type() + ': ' + m.text()); if (logs.length > 2000) logs.shift(); });
  page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
  if (o.phone) {
    // phone profile: CPU throttled through the DevTools protocol (4x, a mid-range phone)
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: o.cpuRate || 4 });
  }
  const base = 'http://127.0.0.1:' + port;
  await page.goto(base + '/__rig.html');
  await page.waitForFunction(() => window.RIG && window.RIG.ready, null, { timeout: 60000 });
  // server.close waits for every open connection: WISP websockets (rclone's) and keep-alives end here
  const close = async () => { try { await browser.close(); } catch (_) {} for (const s of wsSocks) { try { s.destroy(); } catch (_) {} } try { server.closeAllConnections(); } catch (_) {} await new Promise((r) => server.close(r)); };
  // closes the browser even when the test throws or the process is killed
  const onExit = () => { try { browser.close(); } catch (_) {} };
  process.once('exit', onExit); process.once('SIGINT', () => { onExit(); process.exit(130); }); process.once('SIGTERM', () => { onExit(); process.exit(143); });
  const call = (fn, ...args) => page.evaluate(([fn, args]) => window.RIG[fn](...args), [fn, args]);
  // dropRelay(): cut every relay WebSocket now (a network drop); blockRelay(true) keeps
  // refusing new ones until blockRelay(false)
  const dropRelay = () => { const n = wsSocks.size; for (const s of wsSocks) { try { s.destroy(); } catch (_) {} } return n; };
  const blockRelay = (on) => { relayBlocked = !!on; if (on) dropRelay(); };
  return { browser, page, port, base, logs, close, stats, call, dropRelay, blockRelay, server, wispUrl: 'ws://127.0.0.1:' + port + '/wisp' };
}

// A check counter that prints as it goes.
export function checker() {
  const c = { passed: 0, failed: 0, fails: [] };
  c.check = (name, cond, detail) => {
    if (cond) { c.passed++; console.log('  ok   ' + name); }
    else { c.failed++; c.fails.push(name); console.log('  FAIL ' + name + (detail !== undefined ? '\n         ' + String(detail).slice(0, 1500).replace(/\n/g, '\n         ') : '')); }
    return !!cond;
  };
  return c;
}

const RIG_HTML = '<!doctype html><meta charset="utf-8"><title>walios rig</title><script src="/walios/walios-backend.js"></script><script src="/__rig.js"></script>';

const RIG_PAGE_JS = String.raw`
'use strict';
(() => {
  const B = window.WALIOS_BACKEND;
  const pkgs = B.pkgIndex('/walios/');
  const K = new Map();   // id -> kernel record
  const te = new TextEncoder(), td = new TextDecoder();
  function boot(id, o) {
    o = o || {};
    const base = o.base || '/walios/';   // where this kernel's workers come from (see startRig o.kernels)
    const w = new Worker(base + 'wali-worker.js');
    // the host's settings (wali-worker/opfs-worker 'host-cfg'): o.hostCfg, or in these rigs the
    // OPFS scope is the app's own folder (protected, never migrated into a disk image)
    const hostCfg = Object.assign({ t: 'host-cfg' }, o.hostCfg || (o.scope ? { appDir: o.scope } : {}));
    w.postMessage(hostCfg);
    const k = { id, w, runs: 0, cur: null, events: [], ow: null, ww: null, chan: null, kq: new Map(), kseq: 0, conns: new Set() };
    k.chan = B.hostChannel({ worker: w, pkgs, onScreen: (s) => { if (k.cur) k.cur.out += s; } });
    w.addEventListener('message', (ev) => {
      const d = ev.data; if (!d) return;
      if (d.t === 'out') { if (!k.cur) { k.events.push({ t: 'stray-out', fd: d.fd, s: String(d.s).slice(0, 300) }); return; } if (d.fd === 2) k.cur.err += d.s; else k.chan.feed(d.s); return; }
      if (d.t === 'kstats') { const r = k.kq.get(d.id); if (r) { k.kq.delete(d.id); r(d); } return; }
      if (d.t === 'hostcall') { k.chan.hostcall(d); return; }
      if (d.t === 'tar-mounted') { k.chan.mounted(d); return; }
      if (d.t === 'exit') { const c = k.cur; k.cur = null; if (c) { k.chan.flush(); clearTimeout(c.timer); c.resolve({ code: d.code, out: c.out, err: c.err, ms: Math.round(performance.now() - c.t0) }); } return; }
      if (d.t === 'boot' || d.t === 'stats' || d.lag !== undefined || d.t === 'listening' || d.t === 'tcp-closed' || d.t === 'killed-all') return;
      k.events.push(d.t ? Object.assign({}, d, { at: Date.now() }) : { raw: Object.keys(d) });
      if (k.events.length > 500) k.events.shift();
    });
    w.addEventListener('error', (e) => k.events.push({ t: 'worker-error', msg: e.message }));
    const sabs = typeof SharedArrayBuffer === 'function';
    if (!sabs) throw new Error('rig: no SharedArrayBuffer (the page is not cross-origin isolated)');
    if (o.opfs) {
      // o.sharedOpfs: ONE opfs-worker for every kernel of the page, a channel each (as a host may share one)
      const ow = (o.sharedOpfs && window.__sow) || new Worker(base + 'opfs-worker.js'); if (o.sharedOpfs) window.__sow = ow;
      ow.postMessage(hostCfg);
      const chId = o.sharedOpfs ? (window.__sowN = (window.__sowN || 0) + 1) : undefined; k.owShared = !!o.sharedOpfs;
      ow.addEventListener('message', (ev) => { const d = ev.data; if (d && (d.t === 'stuck' || d.t === 'recovered' || d.t === 'note' || d.t === 'slow' || d.t === 'host-req')) {
        k.events.push(Object.assign({}, d, { from: 'opfs', at: Date.now() }));
        if (d.t === 'host-req') { const ms = (window.RIG_HOST_DELAY || 0); setTimeout(() => ow.postMessage({ t: 'host-res', id: d.id, payload: { ok: true } }), ms); } } });
      { const sab = new SharedArrayBuffer(32 + (1 << 20)); ow.postMessage({ t: 'sab', sab, scope: o.scope || '', ch: chId }); w.postMessage({ t: 'opfs-sab', sab, scope: o.scope || '' }); }
      k.ow = ow;
    }
    if (o.wisp) {
      const url = o.wisp === true ? (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/wisp' : o.wisp;
      const ww = new Worker(base + 'wisp-worker.js');
      ww.addEventListener('message', async (ev) => { const d = ev.data; if (!d || !d.t) return;
        // o.svc [names]: host services (wisp-worker.js), answered by the test's window.__svc (page.exposeFunction)
        if (d.t === 'svc-req') {
          const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
          const unb64 = (s) => Uint8Array.from(atob(s || ''), (c) => c.charCodeAt(0));
          try {
            const r = await window.__svc({ host: d.host, method: d.method, path: d.path, headers: d.headers, body: b64(new Uint8Array(d.body || new ArrayBuffer(0))) });
            ww.postMessage({ t: 'svc-res', rid: d.rid, status: r.status, statusText: 'X', headers: r.headers || [] });
            const b = unb64(r.body).buffer; ww.postMessage({ t: 'svc-data', rid: d.rid, b }, [b]);
            ww.postMessage({ t: 'svc-end', rid: d.rid });
          } catch (e) { ww.postMessage({ t: 'svc-end', rid: d.rid, err: String(e && e.message || e) }); }
          return;
        }
        if (d.t === 'svc-abort') return;
        k.events.push(Object.assign({}, d, { from: 'wisp', at: Date.now() })); });
      if (o.svc) ww.postMessage({ t: 'svc', hosts: o.svc });
      { const sab = new SharedArrayBuffer(32 + 65536 + (o.oldSab ? 0 : 4104)); ww.postMessage({ t: 'sab', sab, url, fallback: o.fallback || null }); w.postMessage({ t: 'wisp-sab', sab }); }
      k.ww = ww;
    }
    K.set(id, k);
    return { sabs, coi: !!self.crossOriginIsolated };
  }
  async function run(id, sh, ms, extra) {
    const k = K.get(id); if (!k) throw new Error('no kernel ' + id);
    while (k.cur) await new Promise((r) => setTimeout(r, 20));
    const msg = await B.runMessage(Object.assign({ kind: 'tool', argv: ['sh', '-c', sh], pkgs, autostart: false }, extra || {}));
    if (extra && extra.disk) msg.disk = extra.disk;
    if (extra && extra.opfs !== undefined) msg.opfs = extra.opfs;   // null: no OPFS mount (a kernel whose /root is something else)
    if (extra) for (const key of ['diskPrefix', 'diskWritable', 'diskMigrate', 'diskStore', 'diskVerify', 'cwd', 'binds', 'diskAs', 'diskCache', 'diskShare', 'diskBlob', 'diskFailReload']) if (extra[key] !== undefined) msg[key] = extra[key];
    if (k.runs++) msg.tars = [];   // a kernel installs a run's tars on EVERY run: first run only (as a host does)
    return new Promise((resolve) => {
      const c = { out: '', err: '', t0: performance.now(), resolve };
      c.timer = setTimeout(() => { if (k.cur !== c) return; k.cur = null; try { k.w.postMessage({ t: 'killall' }); } catch (_) {} resolve({ code: 'timeout', out: c.out, err: c.err, ms: Math.round(performance.now() - c.t0) }); }, ms || 120000);
      k.cur = c;
      k.w.postMessage(msg);
    });
  }
  function kstats(id, ms) { const k = K.get(id); if (!k) return Promise.resolve(null); const q = ++k.kseq;
    return new Promise((res) => { const t = setTimeout(() => { k.kq.delete(q); res({ timeout: true }); }, ms || 10000); k.kq.set(q, (d) => { clearTimeout(t); res(d); }); k.w.postMessage({ t: 'kstats', id: q }); }); }
  function autostart(id, list) { K.get(id).w.postMessage({ t: 'autostart', list }); return true; }
  function opfsMsg(id, msg) { K.get(id).ow.postMessage(msg); return true; }
  function relay(id, url, fallback) { const k = K.get(id); k.ww.postMessage({ t: 'relay', url, fallback: fallback || null }); return true; }
  function terminate(id) { const k = K.get(id); if (!k) return false; try { k.w.terminate(); } catch (_) {} B.endTcp(k.conns, 'the walios kernel ended'); try { if (k.ow && !k.owShared) k.ow.terminate(); } catch (_) {} try { k.ww && k.ww.terminate(); } catch (_) {} K.delete(id); return true; }
  function fsop(id, m) { const k = K.get(id); return new Promise((res) => { const q = 'f' + (++k.kseq); const h = (ev) => { if (ev.data && ev.data.t === 'fsop-r' && ev.data.id === q) { k.w.removeEventListener('message', h); const d = ev.data; if (d.data) d.text = new TextDecoder().decode(d.data); delete d.data; res(d); } }; k.w.addEventListener('message', h); const mm = Object.assign({ t: 'fsop', id: q }, m); if (typeof mm.text === 'string') { mm.data = new TextEncoder().encode(mm.text).buffer; delete mm.text; } k.w.postMessage(mm); }); }
  async function opfsList(dir) { let d = await navigator.storage.getDirectory(); for (const s of String(dir).split('/').filter(Boolean)) d = await d.getDirectoryHandle(s); const o = []; for await (const [n] of d.entries()) o.push(n); return o.sort(); }
  function events(id) { const k = K.get(id); return k ? k.events.splice(0) : []; }
  // One raw request over the page->guest loopback bridge; the answer is everything the
  // server sent until it closed (HTTP/1.0) or ms passed.
  function http(id, port, req, ms) {
    const k = K.get(id); if (!k) return Promise.resolve({ ok: false, why: 'no kernel' });
    ms = ms || 60000;
    const ch = new MessageChannel(), p = ch.port1, t0 = performance.now();
    return new Promise((resolve) => {
      const parts = []; let done = false, sent = false, opened = false;
      const fin = (r) => { if (done) return; done = true; clearTimeout(timer); try { p.postMessage({ t: 'close' }); p.close(); } catch (_) {}
        const n = parts.reduce((a, b) => a + b.length, 0), all = new Uint8Array(n); let off = 0; for (const b of parts) { all.set(b, off); off += b.length; }
        const text = td.decode(all); const m = /^HTTP\/1\.[01] (\d+)/.exec(text); const at = text.indexOf('\r\n\r\n');
        resolve(Object.assign({ status: m ? +m[1] : 0, body: at >= 0 ? text.slice(at + 4) : text, bytes: n, ms: Math.round(performance.now() - t0), opened }, r)); };
      const timer = setTimeout(() => fin({ ok: false, why: 'timeout' }), ms);
      p.onmessage = (ev) => { const m = ev.data || {};
        if (m.t === 'open') { opened = true; if (!sent) { sent = true; const b = te.encode(req).buffer; p.postMessage({ t: 'data', b }, [b]); } }
        else if (m.t === 'data' && m.b) parts.push(new Uint8Array(m.b));
        else if (m.t === 'eof') fin(m.why ? { ok: false, why: 'eof: ' + m.why } : { ok: true });
        else if (m.t === 'refused') fin({ ok: false, why: 'refused: ' + (m.why || '') }); };
      p.start();
      B.tcpRelay(k.w, ch.port2, port, k.conns);   // the host can end it (terminate)
    });
  }
  window.RIG = { boot, run, fsop, opfsList, kstats, opfsMsg, autostart, relay, terminate, events, http, K, ready: true };
})();
`;
