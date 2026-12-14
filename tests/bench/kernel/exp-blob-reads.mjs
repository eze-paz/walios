// Experiment: can a kernel read the disk image by range WITHOUT a sync access handle, while another
// worker holds the exclusive handle and appends? (File.slice + FileReaderSync in a worker.) This
// decides the on-demand path for browsers without shared handles (Firefox, Safari/iOS).
// Prints JSON. Headless.
//   node tests/bench/kernel/exp-blob-reads.mjs [chromium|firefox|webkit]   env: RIG_EXE (browser build)
import http from 'node:http'; import path from 'node:path'; import { execSync } from 'node:child_process'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch (_) { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
const which = process.argv[2] || 'chromium';

const W1 = `// the writer: holds the exclusive handle, appends
let h;
onmessage = async (e) => { const m = e.data;
  try {
    if (m.t === 'open') { const d = await navigator.storage.getDirectory(); const fh = await d.getFileHandle('exp.img', { create: true }); h = await fh.createSyncAccessHandle(); h.truncate(0);
      const b = new Uint8Array(m.size); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + 1) & 255; h.write(b, { at: 0 }); h.flush(); postMessage({ ok: true, size: h.getSize() }); }
    else if (m.t === 'append') { const b = new Uint8Array(m.n).fill(m.v); h.write(b, { at: h.getSize() }); if (m.flush) h.flush(); postMessage({ ok: true, size: h.getSize() }); }
    else if (m.t === 'close') { h.close(); postMessage({ ok: true }); }
  } catch (err) { postMessage({ ok: false, err: err.name + ': ' + err.message }); } };`;

const W2 = `// the reader: no handle, File.slice + FileReaderSync
let F = null;
const pat = (i) => (i * 7 + 1) & 255;
const rd = (f, a, b) => new Uint8Array(new FileReaderSync().readAsArrayBuffer(f.slice(a, b)));
const tryRd = (f, a, b, chk) => { try { const u = rd(f, a, b); if (u.length !== b - a) return 'short ' + u.length; if (chk && !chk(u)) return 'wrong bytes'; return 'ok'; } catch (e) { return e.name + ': ' + e.message; } };
const okOld = (a) => (u) => { for (let i = 0; i < u.length; i += 997) if (u[i] !== pat(a + i)) return false; return true; };
const okNew = (v) => (u) => u.every((x) => x === v);
const pct = (xs) => { xs.sort((a, b) => a - b); return { p50: +xs[xs.length >> 1].toFixed(4), p99: +xs[Math.floor(xs.length * 0.99)].toFixed(4) }; };
onmessage = async (e) => { const m = e.data;
  try {
    const d = await navigator.storage.getDirectory(), fh = await d.getFileHandle('exp.img');
    if (m.t === 'take') { F = await fh.getFile(); postMessage({ ok: true, size: F.size }); }
    else if (m.t === 'old') postMessage({ r: tryRd(F, m.a, m.b, okOld(m.a)) });
    else if (m.t === 'fresh') { let g, r; try { g = await fh.getFile(); r = tryRd(g, m.a, m.b, okNew(m.v)); } catch (err) { r = 'getFile ' + err.name + ': ' + err.message; } postMessage({ r, size: g && g.size }); }
    else if (m.t === 'time') { const g = await fh.getFile(); const out = {};
      for (const [n, sz] of [[5000, 4096], [5000, 65536], [300, 1 << 20]]) { const xs = []; const max = Math.max(1, Math.floor(m.size / sz) - 1);
        for (let i = 0; i < n; i++) { const a = ((i * 2654435761) % max) * sz; const t = performance.now(); rd(g, a, a + sz); xs.push(performance.now() - t); }
        out[sz] = pct(xs); }
      postMessage({ ok: true, out }); }
    else if (m.t === 'stream') { const g = await fh.getFile(); const t = performance.now(); let s = 0; for (let a = 0; a < g.size; a += 1 << 20) { const u = rd(g, a, Math.min(g.size, a + (1 << 20))); s += u[0]; }
      postMessage({ ok: true, ms: performance.now() - t, mb: g.size / 1048576 }); }
  } catch (err) { postMessage({ ok: false, err: err.name + ': ' + err.message }); } };`;

const PAGE = `<!doctype html><script>
const mk = (src) => new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
const call = (w, m) => new Promise((r) => { w.onmessage = (e) => r(e.data); w.postMessage(m); });
window.run = async () => {
  const w1 = mk(${JSON.stringify(W1)}), w2 = mk(${JSON.stringify(W2)}), R = { ua: navigator.userAgent };
  const SIZE = 64 << 20;
  R.open = await call(w1, { t: 'open', size: SIZE });
  R.take = await call(w2, { t: 'take' });
  R.oldBeforeAppend = (await call(w2, { t: 'old', a: 4096, b: 8192 })).r;
  await call(w1, { t: 'append', n: 4096, v: 9, flush: false });
  R.oldAfterAppendNoFlush = (await call(w2, { t: 'old', a: 4096, b: 8192 })).r;
  await call(w1, { t: 'append', n: 4096, v: 9, flush: true });
  R.oldAfterAppendFlush = (await call(w2, { t: 'old', a: 4096, b: 8192 })).r;
  R.freshNewRange = await call(w2, { t: 'fresh', a: SIZE, b: SIZE + 8192, v: 9 });
  R.time = await call(w2, { t: 'time', size: SIZE });
  // 300 MB streamed (memory should stay flat)
  for (let i = 0; i < 236; i++) await call(w1, { t: 'append', n: 1 << 20, v: 3, flush: i % 32 === 31 });
  await call(w1, { t: 'append', n: 1, v: 3, flush: true });
  R.stream = await call(w2, { t: 'stream' });
  R.oldAfterBig = (await call(w2, { t: 'old', a: 4096, b: 8192 })).r;
  await call(w1, { t: 'close' });
  return R; };
window.ready = true;
</script>`;

const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' }); res.end(PAGE); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const fs = await import('node:fs'); const os = await import('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-blob-'));
const ctx = await pw[which].launchPersistentContext(dir, { headless: true, ...(process.env.RIG_EXE ? { executablePath: process.env.RIG_EXE } : {}) });   // headless (CLAUDE.md), on-disk profile
try {
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  await page.waitForFunction(() => window.ready);
  const R = await page.evaluate(() => window.run());
  console.log(JSON.stringify({ browser: which, ...R }, null, 1));
} finally { await ctx.close(); server.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
