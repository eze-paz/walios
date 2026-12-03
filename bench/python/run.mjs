#!/usr/bin/env node
// Runs bench.py on one engine and writes results-<engine>.json next to this file.
//
//   node bench/python/run.mjs <native|walios|pyodide|webvm> [reps]
//
// Every browser engine runs in headless Chromium, served from a local server, with the
// same bench.py. The timings are measured INSIDE Python (time.perf_counter around each
// workload, after a warm-up), so they exclude download and startup; startup is reported
// separately as the time from page load to the first result line.
//
//   native   the runner's own CPython (reference)
//   walios   this repo's site (index.html + browser/), OS images from the package CDN
//   pyodide  Pyodide from jsDelivr (PYODIDE_VERSION)
//   webvm    CheerpX from Leaning Technologies' CDN with WebVM's public Debian disk
//            (CHEERPX_VERSION, WEBVM_DISK); its python3 is Debian buster's 3.7
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const engine = process.argv[2], reps = process.argv[3] || '5';
const SRC = fs.readFileSync(path.join(HERE, 'bench.py'), 'utf8');
const PYODIDE_VERSION = process.env.PYODIDE_VERSION || '314.0.8';
const CHEERPX_VERSION = process.env.CHEERPX_VERSION || '1.4.0';
const WEBVM_DISK = process.env.WEBVM_DISK || 'wss://disks.webvm.io/debian_buster_large_permis_fixed_01-06-2026.ext2';
const TIMEOUT = +(process.env.BENCH_TIMEOUT_S || 1200) * 1000;

function parse(text) {
  const rows = {};
  for (const m of text.matchAll(/^BENCH (\w+) ([\d.]+) ([\d.]+)\s*$/gm)) rows[m[1]] = { median_ms: +m[2], min_ms: +m[3] };
  const done = text.match(/^BENCH_DONE (\S+)/m);
  return { rows, python: done ? done[1] : null };
}
function save(res) {
  const out = { engine, reps: +reps, date: new Date().toISOString(), ...res };
  fs.writeFileSync(path.join(HERE, `results-${engine}.json`), JSON.stringify(out, null, 1) + '\n');
  for (const [k, v] of Object.entries(res.rows)) console.log(`${k.padEnd(14)} ${String(v.median_ms).padStart(9)} ms`);
  console.log(`python ${res.python}  startup ${res.startup_s ?? '-'} s`);
  if (!res.python || Object.keys(res.rows).length < 7) { console.log('INCOMPLETE'); process.exit(1); }
}

if (engine === 'native') {
  const py = process.env.PYTHON || 'python3';
  const r = spawnSync(py, [path.join(HERE, 'bench.py'), reps], { encoding: 'utf8' });
  if (r.status !== 0) { console.log(r.stderr); process.exit(1); }
  save({ ...parse(r.stdout), startup_s: null, version: 'CPython (runner)' });
  process.exit(0);
}

// ---- local server: the walios site under /walios/, the harness pages under /bench/ ----
const COI = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.py': 'text/plain' };
const PAGES = {
  '/bench/pyodide.html': `<!doctype html><meta charset="utf-8"><title>pyodide bench</title>
<script src="https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.js"></script>
<script>
window.__out = ''; window.__t0 = performance.now();
(async () => {
  try {
    const py = await loadPyodide({ stdout: (s) => { if (!window.__first) window.__first = performance.now(); window.__out += s + '\\n'; } });
    const src = await (await fetch('/bench/bench.py')).text();
    py.globals.set('__src', src);
    await py.runPythonAsync('import sys; sys.argv = ["bench.py", "${reps}"]; exec(compile(__src, "bench.py", "exec"), {"__name__": "__main__"})');
  } catch (e) { window.__out += 'ERROR ' + e + '\\n'; }
  window.__done = true;
})();
</script>`,
  '/bench/webvm.html': `<!doctype html><meta charset="utf-8"><title>webvm bench</title>
<script type="module">
import * as CheerpX from "https://cxrtnc.leaningtech.com/${CHEERPX_VERSION}/cx.esm.js";
window.__out = ''; window.__t0 = performance.now();
try {
  const cloud = await CheerpX.CloudDevice.create(${JSON.stringify(WEBVM_DISK)});
  const idb = await CheerpX.IDBDevice.create('bench-' + Date.now());
  const overlay = await CheerpX.OverlayDevice.create(cloud, idb);
  const data = await CheerpX.DataDevice.create();
  await data.writeFile('/bench.py', await (await fetch('/bench/bench.py')).text());
  const cx = await CheerpX.Linux.create({ mounts: [
    { type: 'ext2', path: '/', dev: overlay }, { type: 'dir', path: '/data', dev: data }, { type: 'devs', path: '/dev' } ] });
  const dec = new TextDecoder();
  cx.setCustomConsole((buf) => { const s = dec.decode(buf); if (!window.__first && /BENCH/.test(window.__out + s)) window.__first = performance.now(); window.__out += s; }, 120, 40);
  const r = await cx.run('/usr/bin/python3', ['/data/bench.py', '${reps}'], {
    env: ['HOME=/home/user', 'USER=user', 'LANG=C.UTF-8', 'PATH=/usr/bin:/bin'], cwd: '/home/user', uid: 1000, gid: 1000 });
  window.__out += '\\nEXIT ' + r.status + '\\n';
} catch (e) { window.__out += 'ERROR ' + (e && e.stack || e) + '\\n'; }
window.__done = true;
</script>`,
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (PAGES[p]) { res.writeHead(200, { 'Content-Type': 'text/html', ...(p.includes('webvm') ? COI : {}) }); return res.end(PAGES[p]); }
  if (p === '/bench/bench.py') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cross-Origin-Resource-Policy': 'same-origin' }); return res.end(SRC); }
  if (!p.startsWith('/walios/')) { res.writeHead(404); return res.end(); }
  let f = path.join(ROOT, p.slice('/walios/'.length));
  if (p.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', ...COI });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
let result;
try {
  if (engine === 'pyodide' || engine === 'webvm') {
    await page.goto(`${origin}/bench/${engine}.html`);
    await page.waitForFunction(() => window.__done === true, null, { timeout: TIMEOUT, polling: 1000 });
    const { out, t0, first } = await page.evaluate(() => ({ out: window.__out, t0: window.__t0, first: window.__first }));
    if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
    result = { ...parse(out), startup_s: first ? +((first - t0) / 1000).toFixed(1) : null,
      version: engine === 'pyodide' ? `Pyodide ${PYODIDE_VERSION}` : `CheerpX ${CHEERPX_VERSION}, WebVM Debian disk` };
  } else if (engine === 'walios') {
    const screen = () => page.evaluate(() => { const b = term.buffer.active, o = [];
      for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); });
    const t0 = Date.now();
    await page.goto(`${origin}/walios/`);
    await page.waitForFunction(() => typeof term !== 'undefined' && term.buffer &&
      /walios:\S*\$\s*$/.test((() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
      null, { timeout: 120000 });
    // /root is this origin's OPFS: put bench.py there from the page, then run it.
    await page.evaluate(async (src) => { const d = await navigator.storage.getDirectory();
      const w = await (await d.getFileHandle('bench.py', { create: true })).createWritable(); await w.write(src); await w.close(); }, SRC);
    await page.evaluate((cmd) => term.paste(cmd), `python3 /root/bench.py ${reps}\n`);
    await page.waitForFunction(() => /BENCH \w+ /.test((() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
      null, { timeout: TIMEOUT, polling: 500 });
    const first = Date.now();
    await page.waitForFunction(() => /BENCH_DONE|Traceback|Error/.test((() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
      null, { timeout: TIMEOUT, polling: 1000 });
    const out = await screen();
    if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
    result = { ...parse(out), startup_s: +((first - t0) / 1000).toFixed(1), version: 'walios (this repo, site build)' };
  } else { console.log('unknown engine ' + engine); process.exit(2); }
} catch (e) {
  console.log('FAIL: ' + e.message.split('\n')[0]);
  console.log((await page.evaluate(() => window.__out || '').catch(() => '')).slice(-2000));
  result = { rows: {}, python: null };
}
await browser.close();
server.close();
save(result);
