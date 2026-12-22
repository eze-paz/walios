// A walios kernel rig for reliability tests: the real wali-worker.js (plus its OPFS and WISP
// workers) driven straight from a small page in HEADLESS Chromium -- no host app, no
// model, nothing on the screen. Used by the e2e-reliab-*.mjs and soak-*.mjs tests.
//
//   const rig = await startRig({ kernelDir, wisp, cdnCache, phone });   (always cross-origin isolated: SAB is walios's only engine)
//   const k = await rig.page.evaluate(...)   // or the helpers below
//   await rig.close();
//   o.browser / BROWSER = chromium | webkit | firefox; o.userAgent (an iPhone's: the kernel's iOS mode)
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
// Package files (rclone is 67 MB) are fetched from the mirrors (package-index.json) once and kept in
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
//                                 e.g. a copy of a host's /walios/)
const WAL_DIRS = [path.join(repoRoot, 'kernel'), process.env.WALIOS_ASSETS].filter(Boolean).map((d) => path.resolve(d));
const walFile = (name) => { for (const d of WAL_DIRS) { const f = path.join(d, name); if (fs.existsSync(f) && !fs.statSync(f).isDirectory()) return f; } return null; };
const served = (f) => [repoRoot, ...WAL_DIRS].some((d) => f.startsWith(d));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.wasm': 'application/wasm', '.gz': 'application/gzip', '.pem': 'text/plain', '.py': 'text/x-python', '.svg': 'image/svg+xml' };
const KERNEL_FILES = new Set(['wali-worker.js', 'wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js', 'duk-v8.js']);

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
  // package-index.json of this checkout, with one more mirror, "rig": this server's /cdn/<file>, which
  // downloads each file node-side once (Dropbox, else Cloudflare) and keeps it on disk. The page's
  // walios-backend.js gets WALIOS_CONFIG pointing at it (prefix below).
  const idx = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-index.json'), 'utf8'));
  for (const [k, f] of Object.entries(idx.files)) f.rig = '/cdn/' + k + '?v=' + f.sha256.slice(0, 8);
  // o.localPkgs {name: path}: serve a locally built program instead of the farm's (A/B a runtime patch)
  const localPkgs = o.localPkgs || (process.env.LOCAL_PKGS ? JSON.parse(process.env.LOCAL_PKGS) : {});
  for (const [n, p] of Object.entries(localPkgs)) {
    const k = '__localpkg/' + n + '.wasm';
    idx.files[k] = { size: fs.statSync(p).size, rig: '/' + k + '?m=' + fs.statSync(p).mtimeMs };
    if (!idx.packages[n]) idx.packages[n] = { kind: 'exe', ver: 'local' };
    idx.packages[n].file = k;
  }
  const idxBody = Buffer.from(JSON.stringify(idx));
  const inflight = new Map();
  const cdnGet = (key) => {
    const e = idx.files[key]; if (!e || !e.sha256) return Promise.reject(new Error('not in package-index.json: ' + key));
    const f = path.join(cache, e.sha256.slice(0, 16) + '-' + key.replace(/[\\/:*?"<>|]/g, '_'));
    if (fs.existsSync(f)) return Promise.resolve(f);
    if (!inflight.has(key)) inflight.set(key, fetchBuf(e.dropbox).catch(() => fetchBuf(e.cloudflare))
      .then((b) => { fs.writeFileSync(f + '.part', b); fs.renameSync(f + '.part', f); return f; }).finally(() => inflight.delete(key)));
    return inflight.get(key);
  };
  const prefix = 'self.WALIOS_CONFIG = Object.assign({ packageIndex: self.location.origin + "/__package-index.json", mirrors: ["rig"] }, self.WALIOS_CONFIG || {});\n';
  const stats = { requests: 0 };
  const server = http.createServer(async (req, res) => {
    stats.requests++;
    let rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    if (rel.startsWith('walios/kernel/')) rel = 'walios/' + rel.slice(14);   // the kernel/ folder of the walios repo
    if (rel === 'walios/settings.json') rel = 'settings.json';
    const h = { 'cache-control': 'no-store', 'cross-origin-resource-policy': 'cross-origin',
      'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': (o.browser || process.env.BROWSER) === 'webkit' ? 'require-corp' : 'credentialless',   // (Safari has no credentialless)
      // the Android WebView isolates only an allowlisted origin that also sends this (as a host's server does)
      'document-isolation-policy': 'isolate-and-require-corp' };
    try {
      if (rel === '__rig.html') { res.writeHead(200, { ...h, 'content-type': 'text/html' }); return res.end(RIG_HTML); }
      if (rel === '__rig.js') { res.writeHead(200, { ...h, 'content-type': 'text/javascript' }); return res.end(RIG_PAGE_JS); }
      if (rel === '__package-index.json') {
        // o.indexCacheControl: serve the index as a host once did ('public, max-age=86400')
        const body = JSON.stringify(idx), etag = '"' + createRequire(import.meta.url)('node:crypto').createHash('sha1').update(body).digest('hex') + '"';
        if (o.indexCacheControl && req.headers['if-none-match'] === etag) { res.writeHead(304, { ...h, 'cache-control': o.indexCacheControl, etag }); return res.end(); }
        res.writeHead(200, { ...h, 'content-type': 'application/json', ...(o.indexCacheControl ? { 'cache-control': o.indexCacheControl, etag } : {}) });
        return res.end(body);
      }
      if (rel.startsWith('__localpkg/')) { const n = rel.slice(11).replace(/.wasm$/, ''); if (localPkgs[n]) { res.writeHead(200, { ...h, 'content-type': 'application/wasm' }); return fs.createReadStream(localPkgs[n]).pipe(res); } }
      if (rel.startsWith('cdn/')) { const f = await cdnGet(rel.slice(4)); res.writeHead(200, { ...h, 'content-type': MIME[path.extname(rel)] || 'application/octet-stream' }); return fs.createReadStream(f).pipe(res); }
      if (o.route) { const r = await o.route(rel, req, res, h); if (r) return; }
      let file = rel.startsWith('walios/') ? (walFile(rel.slice(7)) || path.join(repoRoot, rel)) : path.join(repoRoot, rel);
      if (kdir && rel.startsWith('walios/') && KERNEL_FILES.has(rel.slice(7))) file = path.join(kdir, rel.slice(7));
      // o.kernels {name: dir}: a second (third...) kernel in the same page, at /k/<name>/ (boot's base)
      const km = o.kernels ? /^k\/([A-Za-z0-9_-]+)\/(.+)$/.exec(rel) : null;
      if (km && o.kernels[km[1]]) {
        const kf = path.join(o.kernels[km[1]], km[2]);
        if (KERNEL_FILES.has(km[2]) && fs.existsSync(kf)) { res.writeHead(200, { ...h, 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(kf)); }
        file = walFile(km[2]) || path.join(repoRoot, 'kernel', km[2]);   // everything else the kernel fetches relative to itself: /walios/'s
      }
      if (!served(file) && !(kdir && file.startsWith(path.resolve(kdir)))) { res.writeHead(404); return res.end('nf'); }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('nf'); }
      let body = fs.readFileSync(file);
      if (rel === 'walios/walios-backend.js') body = Buffer.concat([Buffer.from(prefix), body]);
      res.writeHead(200, { ...h, 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch (e) { try { res.writeHead(500); res.end(String(e)); } catch (_) {} }
  });
  // WISP relay for outbound sockets (walios's network/wisp.js; RIG_SERVER_DIR: another copy), when one is wanted
  if (o.wisp) {
    const srv = [process.env.RIG_SERVER_DIR, path.join(repoRoot, 'network')].filter(Boolean).find((d) => fs.existsSync(path.join(d, 'wisp.js')));
    if (!srv) throw new Error('network/wisp.js not found (needed for a WISP relay)');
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
  let pw;   // PLAYWRIGHT: the folder of another copy
  try { pw = require(process.env.PLAYWRIGHT || 'playwright'); } catch (_) { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
  const { chromium } = pw;
  // Headless, always: tests never open a window in front of the person using the PC.
  // o.cdp (e.g. 'http://127.0.0.1:9334'): drive a REAL phone's WebView over DevTools instead of a
  // local browser -- an Android debug app whose WebView allowlists http://127.0.0.1:8139,
  // with `adb forward tcp:9334 localabstract:webview_devtools_remote_<pid>` and `adb reverse
  // tcp:8139 tcp:8139`, and o.port 8139. Nothing is launched on this PC; close() disconnects.
  if (o.cdp) {
    const browser = await chromium.connectOverCDP(o.cdp);
    const ctx = browser.contexts()[0];
    const page = ctx.pages()[0] || await ctx.newPage();
    const logs = [];
    page.on('console', (m) => { logs.push(m.type() + ': ' + m.text()); if (logs.length > 2000) logs.shift(); });
    page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
    const base = 'http://127.0.0.1:' + port;
    await page.goto(base + '/__rig.html');
    await page.waitForFunction(() => window.RIG && window.RIG.ready, null, { timeout: 120000 });
    const close = async () => { try { await browser.close(); } catch (_) {} await new Promise((r) => server.close(r)); };
    const call = (fn, ...args) => page.evaluate(([fn, args]) => window.RIG[fn](...args), [fn, args]);
    const dropRelay = () => { const n = wsSocks.size; for (const s of wsSocks) { try { s.destroy(); } catch (_) {} } return n; };
    const blockRelay = (on) => { relayBlocked = !!on; if (on) dropRelay(); };
    return { browser, page, port, base, logs, close, stats, call, dropRelay, blockRelay, server, index: idx, wispUrl: 'ws://127.0.0.1:' + port + '/wisp' };
  }
  // o.persist: a profile on disk (a new one, removed at close): WebKit gives a private window no OPFS
  const type = pw[o.browser || process.env.BROWSER || 'chromium'], profile = o.persist ? fs.mkdtempSync(path.join(os.tmpdir(), 'walios-rig-')) : null;
  let browser = profile ? null : await type.launch({ headless: true, args: o.args || [] });
  const ctxOpts = o.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' } : o.userAgent ? { userAgent: o.userAgent } : {};
  const ctx = profile ? await type.launchPersistentContext(profile, { headless: true, args: o.args || [], ...ctxOpts }) : await browser.newContext(ctxOpts);
  if (profile) browser = { close: async () => { await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); } };
  const page = await ctx.newPage();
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
  const close = async () => { try { await browser.close(); } catch (_) {} await new Promise((r) => server.close(r)); };
  // closes the browser even when the test throws or the process is killed
  const onExit = () => { try { browser.close(); } catch (_) {} };
  process.once('exit', onExit); process.once('SIGINT', () => { onExit(); process.exit(130); }); process.once('SIGTERM', () => { onExit(); process.exit(143); });
  const call = (fn, ...args) => page.evaluate(([fn, args]) => window.RIG[fn](...args), [fn, args]);
  // dropRelay(): cut every relay WebSocket now (a network drop); blockRelay(true) keeps
  // refusing new ones until blockRelay(false)
  const dropRelay = () => { const n = wsSocks.size; for (const s of wsSocks) { try { s.destroy(); } catch (_) {} } return n; };
  const blockRelay = (on) => { relayBlocked = !!on; if (on) dropRelay(); };
  return { browser, page, port, base, logs, close, stats, call, dropRelay, blockRelay, server, index: idx, wispUrl: 'ws://127.0.0.1:' + port + '/wisp' };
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
const wallabyRender = (d) => {
  try {
    console.log('[wallaby] render request ' + d.id + ', html ' + d.html.length + 'B');
    const i32 = new Int32Array(d.sab);
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-same-origin allow-scripts';
    frame.style.cssText = 'position:fixed;right:8px;bottom:8px;width:1280px;height:820px;border:3px solid #0f0;background:#fff;z-index:99999;box-shadow:0 0 24px #0008';
    document.body.appendChild(frame);
    let html = d.html;
    if (d.base && !/<base\s/i.test(html)) html = html.replace(/<head([^>]*)>/i, '<head$1><base href="' + d.base + '">');
    frame.srcdoc = html;
    frame.onload = () => {
      setTimeout(() => {
        const done = (w, h, px) => { try { i32[1] = w; i32[2] = h; i32[3] = px ? px.length : 0; if (px) new Uint8Array(d.sab, 64, px.length).set(px); Atomics.store(i32, 0, 1); Atomics.notify(i32, 0); } catch (e) { i32[0] = -1; Atomics.notify(i32, 0); } };
        try {
          const doc = frame.contentDocument;
          if (!doc || !doc.documentElement) return done(0, 0, null);
          let wbCss = ''; try { for (const sh of [...doc.styleSheets]) { try { wbCss += [...sh.cssRules].map(r => r.cssText).join('\n') + '\n'; } catch (_) {} } } catch (_) {}
          const W = Math.min(1280, Math.max(320, doc.documentElement.scrollWidth || 1280));
          const H = Math.min(2400, Math.max(200, doc.documentElement.scrollHeight || 800));
          const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:' + W + 'px"><style>' + wbCss + '</style>' + new XMLSerializer().serializeToString(doc.body) + '</div></foreignObject></svg>';   // body-only: nesting <html> inside foreignObject failed the SVG parse
          const img = new Image();
          img.onload = () => { console.log('[wallaby] SVG image loaded, drawing'); const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H); cx.drawImage(img, 0, 0); done(W, H, cx.getImageData(0, 0, W, H).data); };
          img.onerror = (e) => { console.log('[wallaby] SVG image failed'); done(0, 0, null); };
          img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);   // data URL: a blob-URL SVG taints the canvas in Chrome (getImageData throws); the data-URL form does not
        } catch (e) { done(0, 0, null); }
        console.log('[wallaby] iframe settled, rasterizing');
      }, 3000);
    };
  } catch (e) { const i32 = new Int32Array(d.sab); i32[0] = -1; Atomics.notify(i32, 0); }
};

      if (d.t === 'wallaby-render') { wallabyRender(d); return; } if (d.t === 'out') { if (!k.cur) { k.events.push({ t: 'stray-out', fd: d.fd, s: String(d.s).slice(0, 300) }); return; } if (d.fd === 2) k.cur.err += d.s; else k.chan.feed(d.s); return; }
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
      const ow = new Worker(base + 'opfs-worker.js');
      ow.postMessage(hostCfg);
      ow.addEventListener('message', (ev) => { const d = ev.data; if (d && (d.t === 'stuck' || d.t === 'recovered' || d.t === 'note' || d.t === 'slow' || d.t === 'host-req')) {
        k.events.push(Object.assign({}, d, { from: 'opfs', at: Date.now() }));
        if (d.t === 'host-req') { const ms = (window.RIG_HOST_DELAY || 0); setTimeout(() => ow.postMessage({ t: 'host-res', id: d.id, payload: { ok: true } }), ms); } } });
      { const sab = new SharedArrayBuffer(32 + (1 << 20)); ow.postMessage({ t: 'sab', sab, scope: o.scope || '' }); w.postMessage({ t: 'opfs-sab', sab, scope: o.scope || '' }); }
      k.ow = ow;
    }
    if (o.wisp) {
      const url = o.wisp === true ? (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/wisp' : o.wisp;
      const ww = new Worker(base + 'wisp-worker.js');
      ww.addEventListener('message', (ev) => { const d = ev.data; if (d && d.t) k.events.push(Object.assign({}, d, { from: 'wisp', at: Date.now() })); });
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
    // test-only fields the backend's runMessage does not carry
    for (const f of ['footprintBudgetMB', 'strace']) if (extra && extra[f] !== undefined) msg[f] = extra[f];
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
  function terminate(id) { const k = K.get(id); if (!k) return false; try { k.w.terminate(); } catch (_) {} B.endTcp(k.conns, 'the walios kernel ended'); try { k.ow && k.ow.terminate(); } catch (_) {} try { k.ww && k.ww.terminate(); } catch (_) {} K.delete(id); return true; }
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
  window.RIG = { boot, run, kstats, opfsMsg, autostart, relay, terminate, events, http, K, ready: true };
})();
`;
