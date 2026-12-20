// The page and server of the core's tests (t-core-walios.mjs): a page starts a classic worker (the host), which loads walios's
// kernel/walios-backend.js and kernel/tab.js, calls PenguinTab.patch(), and drives `new Worker('/walios/kernel/wali-worker.js')` as a
// walios host does. The host body (a string of JavaScript) gets the helpers below. A part may reload the page: the host posts {t:'reload'},
// the page is opened again with ?phase=<n+1> (same browser profile: IndexedDB and OPFS stay).
// runPage({ body, phases, tmo }) prints the host's log lines and returns { oks, fails }.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
const WAL = path.resolve(WALIOS), HERE = path.resolve('.');

// helpers every host body gets: ensure() a conversation's kernel (with walios's file and network workers), run(k, script, o), want(k, t),
// ok(c, what, extra), log(s), sleep(ms), WB (walios-backend), BASE, CFG, PHASE (1 on the first page), idx (the package index), chan(k) (walios's
// host channel for apk and mounts on k)
const prelude = (relay) => String.raw`
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
importScripts('/walios/penguin/kernel/tab.js'); PenguinTab.patch();
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: ['/root/app/secrets'] };
const PHASE = +(new URLSearchParams(self.location.search).get('phase') || 1);
const log = (s) => postMessage({ t: 'log', s }); let fails = 0, oks = 0;
const ok = (c, what, extra) => { if (c) oks++; else fails++; log((c ? 'ok   ' : 'FAIL ') + what + (extra !== undefined ? '   ' + JSON.stringify(extra).slice(0, 600) : '')); return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now();
let OW = null, owN = 0;
const RELAY = ${JSON.stringify(relay || '')};
function ensure(o = {}) {   // what a host does for a conversation's kernel (sandpie-worker.js _waliosEnsure)
  const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
  if (o.opfs !== false) { if (!OW) { OW = new Worker(BASE + 'opfs-worker.js'); OW.postMessage(CFG); }
    const ch = owN++, scope = o.scope || 'conv' + ch, sab = new SharedArrayBuffer(32 + (1 << 20));
    OW.postMessage(ch ? { t: 'sab', ch, sab, scope } : { t: 'sab', sab, scope }); w.postMessage({ t: 'opfs-sab', sab, scope }); }
  let ww = null; if (RELAY && o.net !== false) { ww = new Worker(BASE + 'wisp-worker.js'); const wsab = new SharedArrayBuffer(32 + 65536 + 4104); ww.postMessage({ t: 'sab', sab: wsab, url: RELAY }); w.postMessage({ t: 'wisp-sab', sab: wsab }); }
  const t = w.terminate.bind(w); w.terminate = () => { t(); ww && ww.terminate(); };
  const k = { w }; k.chan = WB.hostChannel({ worker: w, onScreen: (s) => { k.screen = (k.screen || '') + s; }, pkgs: WB.pkgIndex(BASE, WB.manifest(WB.BUSYBOX)) });
  w.addEventListener('message', (ev) => { const m = ev.data || {}; if (m.t === 'tar-mounted') k.chan.mounted(m); else if (m.t === 'hostcall') k.chan.hostcall(m); });
  return k;
}
const want = (k, t, f) => new Promise((r) => { const h = (ev) => { if (ev.data && ev.data.t === t && (!f || f(ev.data))) { k.w.removeEventListener('message', h); r(ev.data); } }; k.w.addEventListener('message', h); });
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => ({ timeout: what + ': nothing in ' + ms + ' ms' }))]);
async function runMsg(script, o = {}) {
  const m = await WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, pkgs: WB.pkgIndex(BASE, WB.manifest(WB.BUSYBOX)), manifest: o.manifest || {}, tars: o.tars, lazyTars: o.lazyTars, blobs: o.blobs || {},
    argv: ['busybox', 'sh', '-c', script], pty: !!o.pty, cols: o.cols || 120, rows: o.rows || 40, cwd: o.cwd, env: o.env, autostart: o.autostart });
  if (o.edit) o.edit(m); return m;
}
// one run: stdout through walios's host channel (frames of apk and mounts are taken out), as sandpie does
async function run(k, script, o = {}) {
  const m = await runMsg(script, o);
  return new Promise((resolve) => { const t0 = now(); let out = '', err = '', bootMs = null; const ts = [];
    const h = (ev) => { const d = ev.data; ts.push(d.t);
      if (d.t === 'out') { if (d.fd === 1) { const s0 = k.screen || ''; k.chan.feed(d.s); out += (k.screen || '').slice(s0.length); } else err += d.s; o.onOut && o.onOut(d, out); }
      else if (d.t === 'boot') { bootMs = d.ms; if (!o.keepStdin) k.w.postMessage({ t: 'stdin-eof' }); o.onBoot && o.onBoot(); }
      else if (d.t === 'exit') { k.w.removeEventListener('message', h); k.w.onerror = null; k.chan.flush(); resolve({ code: d.code, out, err, ms: d.ms, total: now() - t0, bootMs, ts }); } };
    k.w.addEventListener('message', h);
    k.w.onerror = (e) => { k.w.removeEventListener('message', h); resolve({ code: -1, out, err: err + ' [worker error: ' + e.message + ']', total: now() - t0, ts }); };
    k.w.postMessage(m); });
}
const idxP = fetch('/local-index.json').then((r) => r.json());
`;

export async function runPage({ body, phases = 1, tmo = 100000, relay = true, servers }) {
  const S = servers ?? (relay ? await (async () => { const { startServers } = await import('./net-testservers.mjs'), { startRelay } = await import('./net-relay.mjs'); const s = await startServers(), r = await startRelay({ ...s, streams: 32 }); return { url: r.url, close() { s.close(); r.close?.(); } }; })() : null);
  const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
  for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
  const host = prelude(S && S.url) + '\n' + body + `\nmain().catch((e) => { log('FAIL harness: ' + (e.stack || e)); fails++; }).then((r) => postMessage(r === 'reload' ? { t: 'reload', oks, fails } : { t: 'done', oks, fails }));`;
  const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };
  // the page: the host worker, and what a host hands to its page (an X display's ports: walios-x11.js on a canvas)
  const page = `<!doctype html><meta charset=utf-8><script src="/walios/kernel/walios-x11.js"></script><body><script>
window.__out = ''; const w = new Worker('/host.js' + location.search); const L = (s) => { window.__out += s + '\\n'; };
w.onmessage = async (e) => { const d = e.data;
  if (d.t === 'log') L(d.s);
  else if (d.t === 'done' || d.t === 'reload') { L('oks ' + d.oks + ', fails ' + d.fails); window.__done = d.t; }
  else if (d.t === 'x11') {   // demos/desktop.html connect(): the display on a canvas, the framebuffer in place
    const c = document.createElement('canvas'); c.width = d.w; c.height = d.h; document.body.append(c); let fb = null;
    const s = WaliosX11.attach(d.port, c, { fbufPort: d.fport, onfbuf: (ok, why) => { fb = ok || why; }, log: (m) => L('     x11: ' + m) });
    const px = (x, y) => Array.from(c.getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3));
    window.__x11 = { s, c, px };
    try { const info = await s.ready; for (let i = 0; i < 60 && fb === null; i++) await new Promise((r) => setTimeout(r, 100)); w.postMessage({ t: 'x11', info, fb, stats: s.stats }); }
    catch (err) { w.postMessage({ t: 'x11', error: String(err && err.message || err) }); }
  } else if (d.t === 'px') { const X = window.__x11; let p = null; for (let i = 0; i < (d.wait || 1); i++) { p = X.px(d.x, d.y); if (!d.want || p.join() === d.want.join()) break; await new Promise((r) => setTimeout(r, 100)); } w.postMessage({ t: 'px', p, stats: X.s.stats, a: X.c.getContext('2d').getImageData(d.x, d.y, 1, 1).data[3], lost: X.c.getContext('2d').isContextLost ? X.c.getContext('2d').isContextLost() : null, mid: Array.from(X.c.getContext('2d').getImageData(320, 240, 1, 1).data) }); }
  else if (d.t === 'key') { const X = window.__x11; X.c.focus(); for (const k of d.keys) { X.c.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); X.c.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true })); } w.postMessage({ t: 'key', inputs: X.s.stats.inputs }); }
  else if (d.t === 'click') { const X = window.__x11, r = X.c.getBoundingClientRect(), o = { clientX: r.left + d.x, clientY: r.top + d.y, button: 0, bubbles: true }; X.c.dispatchEvent(new MouseEvent('mousemove', o)); X.c.dispatchEvent(new MouseEvent('mousedown', o)); X.c.dispatchEvent(new MouseEvent('mouseup', o)); w.postMessage({ t: 'click', inputs: X.s.stats.inputs }); }
};
w.onerror = (e) => { L('host worker error: ' + e.message); window.__done = 'done'; };
</script>`;
  const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
    const send = (b, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(b); };
    if (p === '/' || p === '/index.html') return send(page, 'text/html');
    if (p === '/host.js') return send(host, 'text/javascript');
    if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
    const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
    if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404, H); return r.end(); }
    r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
  const pw = createRequire(import.meta.url)('playwright'), B = process.env.BROWSER || 'chromium', kind = pw[B];
  const prof = B === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true });
  if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
  const ctx = prof ? b : await b.newContext(), pg = await ctx.newPage();
  pg.on('console', (m) => { if (process.env.VERBOSE) console.log('[console] ' + m.text().slice(0, 300)); }); pg.on('crash', () => console.log('[page crashed]'));
  pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
  const t0 = Date.now(), end = Date.now() + tmo; let res = { oks: 0, fails: 0 };
  try {
    for (let ph = 1; ph <= phases; ph++) {
      await pg.goto(O + '/?phase=' + ph); let last = '';
      while (Date.now() < end) { const o = await pg.evaluate(() => window.__out); if (o.length > last.length) { process.stdout.write(o.slice(last.length)); last = o; } if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 300)); }
      const m = /oks (\d+), fails (\d+)\n$/.exec(last); if (m) { res.oks += +m[1]; res.fails += +m[2]; }
      const d = await pg.evaluate(() => window.__done);
      if (!d) { console.log('FAIL: not done in ' + tmo / 1000 + ' s'); res.fails++; break; }
      if (d !== 'reload') break;
      console.log('[page reloaded: phase ' + (ph + 1) + ']');
    }
  } catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); res.fails++; }
  console.log('[' + B + ', ' + Math.round((Date.now() - t0) / 1000) + ' s] oks ' + res.oks + ', fails ' + res.fails);
  await b.close(); srv.close(); S?.close?.(); return res;
}
