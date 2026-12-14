// Where do the bridge's ~1.4 ms per small file go, and how fast can a kernel worker read OPFS synchronously?
// One dedicated worker (like the kernel) times, over N files of KB each:
//   per-file opens (async walk, cached dirs, sync handle, FileReaderSync) vs range reads out of ONE packed segment
//   (sync handle, read-only sync handle, File snapshot + FileReaderSync), 1 MB read-ahead, and the SAB hop alone.
// Headless; Chromium, Firefox and WebKit (Playwright builds; WebKit on Windows is not iOS Safari).
//   node tests/bench/kernel/bench-opfs-reads.mjs [chromium,firefox,webkit]   env: N (5000), KB (4)
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module'; import { execSync } from 'node:child_process';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch (_) { pw = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
const N = +(process.env.N || 5000), KB = +(process.env.KB || 4);
const ENGINES = (process.argv[2] || 'chromium,firefox,webkit').split(',');

const PAGE = `<!doctype html><script>
window.run = (N, KB) => new Promise((ok) => {
  const sab = new SharedArrayBuffer(8), p = new Worker('/p.js'), w = new Worker('/w.js');
  p.postMessage(sab);
  w.onmessage = (e) => { p.terminate(); ok(e.data); };
  w.onerror = (e) => ok({ error: e.message });
  w.postMessage({ N, KB, sab });
});
</script>`;

const PINGER = `onmessage = (e) => { const a = new Int32Array(e.data); let n = 0;
  for (;;) { Atomics.wait(a, 0, n); n = Atomics.load(a, 0); if (n < 0) break; Atomics.store(a, 1, n); Atomics.notify(a, 1); } };`;

const WORKER = `
const R = {}, ms = (s, n) => n ? +((performance.now() - s) / n * 1000).toFixed(1) : +(performance.now() - s).toFixed(0);
const run = async (k, n, f) => { const s = performance.now(); try { const v = await f(); R[k] = { us_per: ms(s, n), total_ms: ms(s), note: v }; } catch (e) { R[k] = { err: e.name + ': ' + e.message }; } };
onmessage = async (e) => { const { N, KB, sab } = e.data, SZ = KB * 1024, buf = new Uint8Array(SZ).fill(97);
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry('rb', { recursive: true }); } catch (_) {}
  const rb = await root.getDirectoryHandle('rb', { create: true }), dirs = [];
  // setup: N small files in N/100 dirs, plus one packed segment with the same bytes
  let s0 = performance.now();
  for (let d = 0; d * 100 < N; d++) { const dh = await rb.getDirectoryHandle('m' + d, { create: true }); dirs.push(dh);
    for (let j = 0; j < 100 && d * 100 + j < N; j++) { const h = await (await dh.getFileHandle('f' + j, { create: true })).createSyncAccessHandle(); h.write(buf, { at: 0 }); h.flush(); h.close(); } }
  const segH = await rb.getFileHandle('seg', { create: true });
  { const h = await segH.createSyncAccessHandle(); const big = new Uint8Array(1 << 20).fill(97); for (let o = 0; o < N * SZ; o += big.length) h.write(big.subarray(0, Math.min(big.length, N * SZ - o)), { at: o }); h.flush(); h.close(); }
  R.setup_ms = ms(s0);
  const out = new Uint8Array(SZ); let bytes = 0;
  const each = (f) => async () => { bytes = 0; for (let i = 0; i < N; i++) bytes += await f(i); return bytes === N * SZ ? 'ok' : 'bytes ' + bytes; };

  await run('A1 async walk root->dir->file + getFile + arrayBuffer (bridge-like, minus the hop)', N, each(async (i) => {
    const r = await navigator.storage.getDirectory(); const d = await (await r.getDirectoryHandle('rb')).getDirectoryHandle('m' + (i / 100 | 0));
    return (await (await (await d.getFileHandle('f' + (i % 100))).getFile()).arrayBuffer()).byteLength; }));
  await run('A2 cached dir handle: getFileHandle + getFile + arrayBuffer', N, each(async (i) =>
    (await (await (await dirs[i / 100 | 0].getFileHandle('f' + (i % 100))).getFile()).arrayBuffer()).byteLength));
  await run('A3 cached dir: getFileHandle + getFile + FileReaderSync', N, each(async (i) =>
    new FileReaderSync().readAsArrayBuffer(await (await dirs[i / 100 | 0].getFileHandle('f' + (i % 100))).getFile()).byteLength));
  await run('A4 cached dir: getFileHandle + createSyncAccessHandle + read + close', N, each(async (i) => {
    const h = await (await dirs[i / 100 | 0].getFileHandle('f' + (i % 100))).createSyncAccessHandle(); const n = h.read(out, { at: 0 }); h.close(); return n; }));
  const fhs = []; for (let i = 0; i < N; i++) fhs.push(await dirs[i / 100 | 0].getFileHandle('f' + (i % 100)));
  await run('A5 cached FILE handle: getFile + FileReaderSync', N, each(async (i) => new FileReaderSync().readAsArrayBuffer(await fhs[i].getFile()).byteLength));

  // one packed segment
  await run('B1 segment, sync handle (readwrite), ' + KB + ' KB range reads', N, async () => {
    const h = await segH.createSyncAccessHandle(); try { bytes = 0; for (let i = 0; i < N; i++) bytes += h.read(out, { at: i * SZ }); } finally { h.close(); } return bytes === N * SZ ? 'ok' : 'bytes ' + bytes; });
  await run('B2 segment, read-only sync handle + a 2nd read-only handle at once (multi-reader)', N, async () => {
    const h = await segH.createSyncAccessHandle({ mode: 'read-only' }); let h2, multi;
    try { h2 = await segH.createSyncAccessHandle({ mode: 'read-only' }); multi = 'second reader ok'; } catch (e) { multi = 'second reader refused: ' + e.name; }
    try { bytes = 0; for (let i = 0; i < N; i++) bytes += h.read(out, { at: i * SZ }); } finally { h.close(); h2 && h2.close(); }
    return (bytes === N * SZ ? 'ok' : 'bytes ' + bytes) + '; ' + multi; });
  let snap;
  await run('B3 segment, one File snapshot + FileReaderSync slice per read', N, async () => {
    snap = await segH.getFile(); const fr = new FileReaderSync(); bytes = 0; for (let i = 0; i < N; i++) bytes += fr.readAsArrayBuffer(snap.slice(i * SZ, (i + 1) * SZ)).byteLength; return bytes === N * SZ ? 'ok' : 'bytes ' + bytes; });
  const RA = 1 << 20, nra = Math.ceil(N * SZ / RA);
  await run('C1 read-ahead: segment in 1 MB sync-handle reads (whole set)', 1, async () => {
    const h = await segH.createSyncAccessHandle(), b = new Uint8Array(RA); try { bytes = 0; for (let o = 0; o < N * SZ; o += RA) bytes += h.read(b, { at: o }); } finally { h.close(); } return nra + ' reads, ' + (bytes === N * SZ ? 'ok' : 'bytes ' + bytes); });
  await run('C2 read-ahead: segment in 1 MB FileReaderSync slices (whole set)', 1, async () => {
    const f = await segH.getFile(), fr = new FileReaderSync(); bytes = 0; for (let o = 0; o < N * SZ; o += RA) bytes += fr.readAsArrayBuffer(f.slice(o, o + RA)).byteLength; return nra + ' reads, ' + (bytes === N * SZ ? 'ok' : 'bytes ' + bytes); });
  await run('D1 snapshot survives an append to the same file?', 1, async () => {
    const h = await segH.createSyncAccessHandle(); h.write(buf, { at: h.getSize() }); h.flush(); h.close();
    try { return 'yes, read ' + new FileReaderSync().readAsArrayBuffer(snap.slice(0, SZ)).byteLength; } catch (e) { return 'NO: ' + e.name; } });
  await run('D2 read-only handle open while a writer opens the file?', 1, async () => {
    const r = await segH.createSyncAccessHandle({ mode: 'read-only' }); let w;
    try { w = await segH.createSyncAccessHandle(); return 'writer ok (not exclusive)'; } catch (e) { return 'writer refused: ' + e.name; } finally { r.close(); w && w.close(); } });
  // the hop alone: SAB + Atomics round trip to another worker (the bridge pays this per op)
  await run('E1 SAB/Atomics round trip to another worker', N, () => { const a = new Int32Array(sab);
    for (let i = 1; i <= N; i++) { Atomics.store(a, 0, i); Atomics.notify(a, 0); while (Atomics.load(a, 1) !== i) Atomics.wait(a, 1, i - 1, 1000); }
    Atomics.store(a, 0, -1); Atomics.notify(a, 0); return 'ok'; });
  try { await root.removeEntry('rb', { recursive: true }); } catch (_) {}
  postMessage(R);
};`;

const srv = http.createServer((req, res) => {
  const h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
  const body = req.url === '/w.js' ? WORKER : req.url === '/p.js' ? PINGER : PAGE;
  res.writeHead(200, { ...h, 'content-type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(body);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + srv.address().port + '/';
console.log(`${N} files x ${KB} KB (us per file; ms total)`);
for (const name of ENGINES) {
  let b;
  try {
    // a real on-disk profile: a default (incognito) context keeps OPFS in memory behind IPC, which is not what users run
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opfs-bench-'));
    b = await pw[name].launchPersistentContext(dir, { headless: true });
    const page = b.pages()[0] || await b.newPage();
    await page.goto(url);
    const R = await page.evaluate(([n, kb]) => window.run(n, kb), [N, KB]);
    console.log(`\n== ${name}  (setup ${R.setup_ms} ms)`);
    if (R.error) console.log('  worker error: ' + R.error);
    for (const [k, v] of Object.entries(R)) if (k !== 'setup_ms' && k !== 'error')
      console.log('  ' + k.padEnd(84) + (v.err ? 'ERR ' + v.err : (String(v.us_per).padStart(8) + ' us' + String(v.total_ms).padStart(8) + ' ms' + (v.note ? '  ' + v.note : ''))));
  } catch (e) { console.log(`\n== ${name}: ${e.message.split('\n')[0]}`); }
  finally { b && await b.close(); }
}
srv.close();
