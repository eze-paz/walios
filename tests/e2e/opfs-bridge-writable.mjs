// walios/opfs-worker.js, the multi-folder scope ("*<folder>\n<folder>…", 2026-11-30): /root is the
// whole workspace, writes go only into the listed folders (and the home's dotfolders), reads
// anywhere. Protocol level, no kernel (same client as opfs-bridge-protocol.mjs).
// Run: node tests/e2e/opfs-bridge-writable.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); }

const CLIENT = `
const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11 };
const te = new TextEncoder(), td = new TextDecoder();
let ctl, data;
function call(op, a0, a1, a2, bytes) {
  if (bytes) data.set(bytes, 0);
  ctl[2] = op; ctl[3] = a0 | 0; ctl[4] = a1 | 0; ctl[5] = a2 | 0;
  const prev = Atomics.load(ctl, 1);
  Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
  const t0 = Date.now();
  while (Atomics.load(ctl, 1) === prev) { if (Date.now() - t0 > 10000) return { res: -999, aux: 0 }; Atomics.wait(ctl, 1, prev, 200); }
  return { res: ctl[6], aux: ctl[7] };
}
const path = (op, p, a1 = 0) => { const b = te.encode(p); return call(op, b.length, a1, 0, b); };
onmessage = (e) => {
  const m = e.data;
  if (m.sab) { ctl = new Int32Array(m.sab, 0, 8); data = new Uint8Array(m.sab, 32); postMessage({ ok: 1 }); return; }
  const out = [];
  for (const s of m.steps) {
    if (s[0] === 'mkdir') out.push(path(OP.MKDIR, s[1]).res);
    else if (s[0] === 'open') { const r = path(OP.OPEN, s[1], s[2] || 0); out.push([r.res, r.aux]); self.last = r.res; }
    else if (s[0] === 'write') { const b = te.encode(s[1]); out.push(call(OP.WRITE, self.last, s[2] || 0, b.length, b).res); }
    else if (s[0] === 'read') { const r = call(OP.READ, self.last, s[1] || 0, 4096); out.push([r.res, r.aux, r.res > 0 ? td.decode(data.slice(0, r.res)) : '']); }
    else if (s[0] === 'close') out.push(call(OP.CLOSE, self.last, 0, 0).res);
    else if (s[0] === 'readdir') { const r = path(OP.READDIR, s[1]); out.push(r.res > 0 ? JSON.parse(td.decode(data.slice(0, r.res))).map((x) => x.n).join(',') : 'ERR' + r.res); }
    else if (s[0] === 'release') out.push(call(OP.RELEASE, 0, 0, 0).res);
  }
  postMessage(out);
};`;

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const H = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' };
  if (u === '/client.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(CLIENT); return; }
  if (u === '/opfs-worker.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(fs.readFileSync(path.join(repoRoot, 'kernel', 'opfs-worker.js'))); return; }
  res.writeHead(200, { ...H, 'content-type': 'text/html' }); res.end('<!doctype html><title>p</title>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const engine = process.env.BROWSER || 'chromium';
const browser = await pw[engine].launch({ headless: true, executablePath: process.env.CHROME || undefined });
let passed = 0, failed = 0;
const check = (n, c, d) => { if (c) { passed++; console.log('  ok  ' + n); } else { failed++; console.log('  FAIL ' + n + (d !== undefined ? '\n        ' + JSON.stringify(d).slice(0, 800) : '')); } };
try {
  const page = await browser.newPage();
  await page.goto('http://localhost:' + server.address().port + '/');
  console.log('engine: ' + engine + ' ' + browser.version());
  const res = await page.evaluate(async () => {
    const R = {};
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry('mw', { recursive: true }); } catch (_) {}
    const client = async (sab) => { const c = new Worker('/client.js'); await new Promise((r) => { c.onmessage = r; c.postMessage({ sab }); }); return c; };
    const run = (c, steps) => new Promise((r) => { c.onmessage = (e) => r(e.data); c.postMessage({ steps }); });
    // setup, unscoped: a file outside the writable folders, to read
    const ob = new Worker('/opfs-worker.js');
    const sab0 = new SharedArrayBuffer(32 + (1 << 20));
    ob.postMessage({ t: 'sab', ch: 0, sab: sab0, scope: '' });
    const c0 = await client(sab0);
    R.setup = await run(c0, [['mkdir', 'mw'], ['mkdir', 'mw/other'], ['open', 'mw/other/keep.txt', 1], ['write', 'other'], ['close']]);
    // the multi-folder channel: /root = whole workspace, writes only into mw/a and mw/b
    const sab1 = new SharedArrayBuffer(32 + (1 << 20));
    ob.postMessage({ t: 'sab', ch: 1, sab: sab1, scope: '*mw/a\nmw/b' });
    const c1 = await client(sab1);
    R.a = await run(c1, [['mkdir', 'mw/a'], ['open', 'mw/a/f.txt', 1], ['write', 'in-a'], ['close']]);
    R.b = await run(c1, [['mkdir', 'mw/b'], ['mkdir', 'mw/b/sub'], ['open', 'mw/b/sub/g.txt', 1], ['write', 'in-b'], ['close']]);
    R.outMk = await run(c1, [['mkdir', 'mw/c']]);
    R.outOpen = await run(c1, [['open', 'mw/other/new.txt', 1]]);
    R.outPrefix = await run(c1, [['open', 'mw/ab.txt', 1]]);   // "mw/a" is not a prefix of "mw/ab.txt"
    R.readOther = await run(c1, [['open', 'mw/other/keep.txt'], ['read'], ['close']]);
    R.ls = await run(c1, [['readdir', 'mw']]);
    R.dot = await run(c1, [['mkdir', '.mwcache'], ['open', '.mwcache/x', 1], ['write', 'c'], ['close']]);
    // storeDirs (host-cfg): the app's further folders, seen from a chat scoped to one folder
    R.store = {};
    for (const on of [false, true]) {
      const o2 = new Worker('/opfs-worker.js'); o2.postMessage({ t: 'host-cfg', appDir: 'mwapp', ...(on ? { storeDirs: ['mwapp-old', '/mwapp-none/'] } : {}) });
      const s0 = new SharedArrayBuffer(32 + (1 << 20)), s2 = new SharedArrayBuffer(32 + (1 << 20));
      o2.postMessage({ t: 'sab', ch: 0, sab: s0, scope: '' }); const u = await client(s0);
      await run(u, [['mkdir', 'mwapp-old'], ['open', 'mwapp-old/o.txt', 1], ['write', 'old!'], ['close']]);
      o2.postMessage({ t: 'sab', ch: 1, sab: s2, scope: 'mw/a', shareStore: true }); const c2 = await client(s2);
      R.store[on] = await run(c2, [['open', 'mwapp-old/o.txt'], ['readdir', ''], ['readdir', 'mwapp-old'], ['readdir', 'mwapp-none'], ['open', 'mwapp-oldish', 0]]);
      o2.terminate();
    }
    try { await root.removeEntry('mwapp-old', { recursive: true }); } catch (_) {}
    try { await root.removeEntry('mw', { recursive: true }); } catch (_) {}
    try { await root.removeEntry('.mwcache', { recursive: true }); } catch (_) {}
    return R;
  });
  const EROFS = -30;
  check('setup: an unscoped channel writes anywhere', res.setup.every((x) => (Array.isArray(x) ? x[0] >= 0 : x >= 0)), res.setup);
  check('writable folder A: mkdir + create + write', res.a[0] === 0 && res.a[1][0] > 0 && res.a[2] === 4 && res.a[3] === 0, res.a);
  check('writable folder B: nested mkdir + create + write', res.b[0] === 0 && res.b[1] === 0 && res.b[2][0] > 0 && res.b[3] === 4, res.b);
  check('outside: mkdir is EROFS', res.outMk[0] === EROFS, res.outMk);
  check('outside: create is EROFS', res.outOpen[0][0] === EROFS, res.outOpen);
  check('outside: a sibling sharing the prefix is EROFS', res.outPrefix[0][0] === EROFS, res.outPrefix);
  // (open without create = a read; READ itself is not checked here: the shared client's READ step
  // is stale against the current protocol, see opfs-bridge-protocol.mjs)
  check('outside: opening to read is fine', res.readOther[0][0] > 0 && res.readOther[0][1] === 5, res.readOther);
  check('the whole workspace is listed', /a/.test(res.ls[0]) && /b/.test(res.ls[0]) && /other/.test(res.ls[0]), res.ls);
  check('home dotfolders (caches) are writable', res.dot[0] === 0 && res.dot[1][0] > 0 && res.dot[2] === 1, res.dot);
  const st = res.store;
  check('without storeDirs: a scoped chat does not see the folder', st.false[0][0] < 0 && !/mwapp-old/.test(st.false[1]), st.false);
  check('storeDirs: it opens and lists there, and / shows it', st.true[0][0] > 0 && st.true[0][1] === 4 && /mwapp-old/.test(st.true[1]) && st.true[2] === 'o.txt', st.true);
  check('storeDirs: one not made yet is empty, a longer name is not one', st.true[3] === '' || Array.isArray(st.true[3]) ? st.true[4][0] < 0 : false, st.true);
} catch (e) { failed++; console.log('  FAIL harness: ' + ((e && e.stack) || e)); }
finally { await browser.close(); server.close(); }
console.log(`
opfs-bridge-writable: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
