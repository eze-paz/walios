#!/usr/bin/env node
// Runs bench.py on one engine and writes results-<engine>.json next to this file.
//
//   node tests/bench/python/run.mjs <native|walios|pyodide|unkernel|tablinux|v86|c2w|webvm> [reps]
//
// Every browser engine runs in headless Chromium, served from a local server, with the
// same bench.py. The timings are measured INSIDE Python (time.perf_counter around each
// workload, after a warm-up), so they exclude download and startup; startup is reported
// separately as the time from page load to the first line bench.py runs (BENCH_START). For a VM
// on a serial console the time this harness takes to type the file in is left out. Every engine's
// files come from this machine, so the internet is not in the number: what Pyodide and Walios
// download goes through /mirror/ below, which a throwaway first run fills.
//
//   native   the runner's own CPython (reference)
//   walios   this repo's site (index.html + demos/), OS images from the package CDN
//   pyodide  Pyodide from jsDelivr (PYODIDE_VERSION)
//   unkernel unkernel (GPL-2.0): the Linux kernel compiled to wasm, aarch64 programs on its JIT
//            (UNKERNEL_DIR = the unpacked npm package; UNKERNEL_CPUS, default 1; its kernel
//            runs in a Web Worker). Alpine's python3 is fetched once into UNKERNEL_CACHE.
//            Node 24 needs --experimental-wasm-jspi for that fetch.
//   tablinux TabLinux, this project's own RISC-V JIT VM (its live page, TABLINUX_URL)
//   v86      copy's open-source x86 emulator (wasm JIT), Alpine image built with python3 (V86_DIR)
//   c2w      container2wasm (Apache-2.0): QEMU x86_64 compiled to wasm with its TCG wasm JIT,
//            running a python:alpine image with bench.py baked in as its command
//            (C2W_DIR = c2w --to-js output + its examples/emscripten-simple page)
//   webvm    CheerpX from Leaning Technologies' CDN with WebVM's public Debian disk
//            (CHEERPX_VERSION, WEBVM_DISK); its python3 is Debian buster's 3.7
import http from 'node:http';
import os from 'node:os';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const engine = process.argv[2], reps = process.argv[3] || '5';
const SRC = fs.readFileSync(path.join(HERE, 'bench.py'), 'utf8');
const PYODIDE_VERSION = process.env.PYODIDE_VERSION || '314.0.8';
const CHEERPX_VERSION = process.env.CHEERPX_VERSION || '1.4.0';
const WEBVM_DISK = process.env.WEBVM_DISK || 'wss://disks.webvm.io/debian_buster_large_permis_fixed_01-06-2026.ext2';
const TABLINUX_URL = process.env.TABLINUX_URL || 'https://eze-paz.github.io/TabLinux/web/';
const TIMEOUT =+(process.env.BENCH_TIMEOUT_S || 1200) * 1000;

function parse(text) {
  const rows = {};
  // A serial console may print a result right after the shell prompt ("localhost:~# BENCH ...").
  for (const m of text.matchAll(/^(?:.*?# )?BENCH (\w+) ([\d.]+) ([\d.]+)\s*$/gm)) rows[m[1]] = { median_ms: +m[2], min_ms: +m[3] };
  const done = text.match(/^(?:.*?# )?BENCH_DONE (\S+)/m);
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

// ---- unkernel: its Alpine image, and python3's .apk files (fetched by its own apk under Node) ----
const UK = engine === 'unkernel' && { dir: path.resolve(process.env.UNKERNEL_DIR || 'node_modules/unkernel'),
  cache: path.resolve(process.env.UNKERNEL_CACHE || 'unkernel-cache'), cpus: +(process.env.UNKERNEL_CPUS || 1) };
if (UK) {
  process.env.UNKERNEL_CACHE_DIR = UK.cache;
  UK.version = JSON.parse(fs.readFileSync(path.join(UK.dir, 'package.json'), 'utf8')).version;
  UK.apks = path.join(UK.cache, 'apks');
  const { createKernel, fetchDistro, directBackend, nodeFs } = await import(pathToFileURL(path.join(UK.dir, 'dist', 'node.mjs')));
  UK.distro = await fetchDistro('alpine');
  if (!fs.existsSync(UK.apks) || !fs.readdirSync(UK.apks).some((n) => n.startsWith('python3-'))) {
    fs.mkdirSync(UK.apks, { recursive: true });
    const vm = await createKernel({ distro: UK.distro, net: directBackend(), mounts: { '/mnt/apks': nodeFs(UK.apks) } });
    const r = await vm.exec('sh', ['-c', 'apk update && mkdir /tmp/a && apk fetch -R -o /tmp/a python3 && cp /tmp/a/*.apk /mnt/apks/'], { user: 'root' });
    if (r.exitCode) { console.log(r.stdout + r.stderr); process.exit(1); }
    vm.stop();
  }
}

// ---- /mirror/<host>/<path>: a copy on disk of a file on the internet, fetched the first time ----
const MIRROR = path.join(os.tmpdir(), 'walios-bench-mirror'), mirrored = new Map();
function mirror(url) {
  if (!mirrored.has(url)) mirrored.set(url, (async () => {
    const f = path.join(MIRROR, createHash('sha256').update(url).digest('hex'));
    if (fs.existsSync(f)) return f;
    if (!process.env.BENCH_PRIME) console.log('[mirror] not on this machine yet: ' + url.slice(0, 120));
    const res = await fetch(url);
    if (!res.ok) throw new Error(url + ': HTTP ' + res.status);
    fs.mkdirSync(MIRROR, { recursive: true });
    fs.writeFileSync(f + '.part', Buffer.from(await res.arrayBuffer())); fs.renameSync(f + '.part', f);
    return f;
  })());
  return mirrored.get(url);
}
if (/^(pyodide|walios)$/.test(engine) && !process.env.BENCH_PRIME)
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), engine, '1'], { env: { ...process.env, BENCH_PRIME: '1' }, stdio: 'ignore' });

// ---- local server: the walios site under /walios/, the harness pages under /tests/bench/ ----
const COI = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.py': 'text/plain' };
const PAGES = {
  '/tests/bench/pyodide.html': `<!doctype html><meta charset="utf-8"><title>pyodide bench</title>
<script src="/mirror/cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.js"></script>
<script>
window.__out = ''; window.__t0 = 0;
(async () => {
  try {
    const py = await loadPyodide({ stdout: (s) => { if (!window.__first) window.__first = performance.now(); window.__out += s + '\\n'; } });
    const src = await (await fetch('/tests/bench/bench.py')).text();
    py.globals.set('__src', src);
    await py.runPythonAsync('import sys; sys.argv = ["bench.py", "${reps}"]; exec(compile(__src, "bench.py", "exec"), {"__name__": "__main__"})');
  } catch (e) { window.__out += 'ERROR ' + e + '\\n'; }
  window.__done = true;
})();
</script>`,
  '/tests/bench/unkernel.html': UK && `<!doctype html><meta charset="utf-8"><title>unkernel bench</title>
<script type="module">
import { createKernel } from '/unkernel/dist/web.mjs';
window.__out = ''; window.__t0 = 0;
try {
  const get = async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer()), files = {};
  for (const n of ${JSON.stringify(fs.readdirSync(UK.apks))}) files[n] = await get('/unkernel-apks/' + n);
  files['bench.py'] = await get('/tests/bench/bench.py');
  const vm = await createKernel({ worker: true, cpus: ${UK.cpus}, distro: '/unkernel-distro/alpine.erofs', memoryMiB: 1024, mounts: { '/mnt/b': files } });
  const inst = await vm.exec('sh', ['-c', 'apk add --no-network /mnt/b/*.apk && cp /mnt/b/bench.py /tmp/b.py'], { user: 'root' });
  if (inst.exitCode) throw new Error(inst.stdout + inst.stderr);
  const run = await vm.spawn('python3', ['-u', '/tmp/b.py', '${reps}'], { pty: false }), dec = new TextDecoder();
  const read = async (st) => { for await (const b of st) { window.__out += dec.decode(b); if (!window.__first && /BENCH_START/.test(window.__out)) window.__first = performance.now(); } };
  await Promise.all([read(run.stdout), read(run.stderr)]);
  window.__stats = JSON.stringify(await vm.stats(), (k, v) => typeof v === 'bigint' ? Number(v) : v);
} catch (e) { window.__out += 'ERROR ' + (e && e.stack || e) + '\\n'; }
window.__done = true;
</script>`,
  '/tests/bench/webvm.html': `<!doctype html><meta charset="utf-8"><title>webvm bench</title>
<script type="module">
import * as CheerpX from "https://cxrtnc.leaningtech.com/${CHEERPX_VERSION}/cx.esm.js";
window.__out = ''; window.__t0 = 0;
try {
  const cloud = await CheerpX.CloudDevice.create(${JSON.stringify(WEBVM_DISK)});
  const idb = await CheerpX.IDBDevice.create('bench-' + Date.now());
  const overlay = await CheerpX.OverlayDevice.create(cloud, idb);
  const data = await CheerpX.DataDevice.create();
  await data.writeFile('/bench.py', await (await fetch('/tests/bench/bench.py')).text());
  const cx = await CheerpX.Linux.create({ mounts: [
    { type: 'ext2', path: '/', dev: overlay }, { type: 'dir', path: '/data', dev: data }, { type: 'devs', path: '/dev' } ] });
  const dec = new TextDecoder();
  cx.setCustomConsole((buf) => { const s = dec.decode(buf); if (!window.__first && /BENCH_START/.test(window.__out + s)) window.__first = performance.now(); window.__out += s; }, 120, 40);
  const r = await cx.run('/usr/bin/python3', ['/data/bench.py', '${reps}'], {
    env: ['HOME=/home/user', 'USER=user', 'LANG=C.UTF-8', 'PATH=/usr/bin:/bin'], cwd: '/home/user', uid: 1000, gid: 1000 });
  window.__out += '\\nEXIT ' + r.status + '\\n';
} catch (e) { window.__out += 'ERROR ' + (e && e.stack || e) + '\\n'; }
window.__done = true;
</script>`,
  '/v86/__bench.html': `<!doctype html><meta charset="utf-8"><title>v86 bench</title>
<script src="/v86/build/libv86.js"></script>
<script>
window.__buf = ''; window.__last = performance.now(); window.__t0 = 0;
const emu = new V86({ wasm_path: '/v86/build/v86.wasm', memory_size: 512 * 1024 * 1024, vga_memory_size: 8 * 1024 * 1024,
  bios: { url: '/v86/bios/seabios.bin' }, vga_bios: { url: '/v86/bios/vgabios.bin' },
  filesystem: { baseurl: '/v86/images/alpine-rootfs-flat', basefs: '/v86/images/alpine-fs.json' },
  autostart: true, bzimage_initrd_from_filesystem: true,
  cmdline: 'rw root=host9p rootfstype=9p rootflags=trans=virtio,cache=loose modules=virtio_pci tsc=reliable console=ttyS0' });
emu.add_listener('serial0-output-byte', (b) => { window.__buf += String.fromCharCode(b); window.__last = performance.now();
  if (!window.__first && /BENCH_START/.test(window.__buf.slice(-300))) window.__first = performance.now(); });
window.__send = (s) => emu.serial0_send(s);
</script>`,
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/mirror/')) {
    const type = /\.m?js$/.test(p) ? 'text/javascript' : TYPES[path.extname(p)] || 'application/octet-stream';
    mirror('https://' + req.url.slice('/mirror/'.length)).then((mf) => { res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(mf).size, 'Access-Control-Allow-Origin': '*', ...COI, 'Cross-Origin-Resource-Policy': 'cross-origin' });
      fs.createReadStream(mf).pipe(res); }, (e) => { console.log('[mirror] ' + e.message); res.writeHead(502); res.end(); });
    return;
  }
  if (PAGES[p]) { res.writeHead(200, { 'Content-Type': 'text/html', ...(/webvm|unkernel/.test(p) ? COI : {}) }); return res.end(PAGES[p]); }
  if (p === '/tests/bench/bench.py') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cross-Origin-Resource-Policy': 'same-origin' }); return res.end(SRC); }
  if (UK && p.startsWith('/unkernel')) {                       // its package, the distro image (read by range), the .apk files
    const [, top, rest] = p.match(/^\/([^/]+)\/(.*)$/) || [];
    const ud = { unkernel: UK.dir, 'unkernel-distro': path.dirname(UK.distro), 'unkernel-apks': UK.apks }[top];
    const uf = ud && path.join(ud, rest);
    if (!uf || !uf.startsWith(ud) || !fs.existsSync(uf) || fs.statSync(uf).isDirectory()) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(uf).size, m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const h = { 'Content-Type': path.extname(uf) === '.mjs' ? 'text/javascript' : TYPES[path.extname(uf)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', ...COI };
    if (!m) { res.writeHead(200, { ...h, 'Content-Length': size }); return fs.createReadStream(uf).pipe(res); }
    const start = +m[1], end = Math.min(m[2] ? +m[2] : size - 1, size - 1);
    res.writeHead(206, { ...h, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` });
    return fs.createReadStream(uf, { start, end }).pipe(res);
  }
  if (p.startsWith('/v86/') && process.env.V86_DIR) {          // the v86 checkout: build/, bios/, images/
    const vd = path.resolve(process.env.V86_DIR), vf = path.join(vd, p.slice('/v86/'.length));
    if (!vf.startsWith(vd) || !fs.existsSync(vf) || fs.statSync(vf).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(vf)] || 'application/octet-stream' });
    return fs.createReadStream(vf).pipe(res);
  }
  if (engine === 'c2w' && process.env.C2W_DIR && !p.startsWith('/walios/')) {
    const cd = path.resolve(process.env.C2W_DIR);
    if (p === '/__bench.html') {
      // its example page, with the guest console captured (xterm-pty's slave is what the
      // emscripten TTY writes to) and xterm-pty pinned to the version QEMU was built with
      let html = fs.readFileSync(path.join(cd, 'index.html'), 'utf8');
      const sub = (a, b) => { if (!html.includes(a)) throw new Error('c2w page changed: ' + a); html = html.replace(a, b); };
      sub("https://unpkg.com/xterm-pty/index.js", "https://unpkg.com/xterm-pty@0.10.1/index.js");
      sub("Module.pty = slave;", `Module.pty = slave;
      window.__out = ''; window.__t0 = 0; { const w = slave.write.bind(slave), dec = new TextDecoder();
        slave.write = (d) => { window.__out += typeof d === 'string' ? d : dec.decode(Uint8Array.from(d));
          if (!window.__first && /BENCH_START/.test(window.__out)) window.__first = performance.now(); return w(d); }; }`);
      html = html.replace(/https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//g, '/mirror/$1/');
      res.writeHead(200, { 'Content-Type': 'text/html', ...COI }); return res.end(html);
    }
    const cf = path.join(cd, p);
    if (!cf.startsWith(cd) || !fs.existsSync(cf) || fs.statSync(cf).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(cf)] || 'application/octet-stream', ...COI });
    return fs.createReadStream(cf).pipe(res);
  }
  if (!p.startsWith('/walios/')) { res.writeHead(404); return res.end(); }
  let f = path.join(ROOT, p.slice('/walios/'.length));
  if (p.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', ...COI });
  if (p === '/walios/package-index.json') return res.end(fs.readFileSync(f, 'utf8').replaceAll('"https://', `"${origin}/mirror/`));
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const outside = new Set();
page.context().on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(origin)) outside.add(r.url().slice(0, 140)); });
page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
page.on('crash', () => console.log('[page crash] renderer died at ' + new Date().toISOString()));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[console ${m.type()}] ` + m.text().slice(0, 300)); });
page.on('worker', (w) => { console.log('[worker] ' + w.url()); w.on('close', () => console.log('[worker closed] ' + w.url())); });
let result;
// A VM driven over its serial console (the page keeps window.__buf / __send / __last):
// wait for a quiet prompt, turn echo off, send bench.py as a heredoc, run it.
async function serialBench(prompt, py, version) {
  const waitFor = (re, timeout) => page.waitForFunction((src) => new RegExp(src, 'm').test(window.__buf), re.source, { timeout, polling: 250 });
  // Progress for the CI log: the console's tail once a minute, so a stall shows where it is.
  const trace = setInterval(async () => { try { const t = await page.evaluate(() => window.__buf.slice(-400));
    console.log('[console tail] ' + JSON.stringify(t)); } catch (e) { console.log('[console tail] page gone: ' + e.message.split(String.fromCharCode(10))[0]); } }, 60000);
  try { return await serialRun(waitFor, prompt, py, version); } finally { clearInterval(trace); }
}
async function serialRun(waitFor, prompt, py, version) {
  await page.waitForFunction((p) => window.__buf.includes(p) && performance.now() - window.__last > 1500, prompt, { timeout: 300000, polling: 200 });
  const booted = await page.evaluate(() => window.__last - window.__t0);     // the prompt's last byte
  await page.evaluate(() => window.__send('stty -echo 2>/dev/null; echo __READY__\n'));
  await waitFor(/^__READY__/, 60000);
  const payload = "cat > /tmp/b.py <<'PYEOF'\n" + SRC.replace(/\n?$/, '\n') + "PYEOF\necho __WROTE__\n";
  for (let i = 0; i < payload.length; i += 256) {     // the tty takes it a line buffer at a time
    await page.evaluate((s) => window.__send(s), payload.slice(i, i + 256));
    await new Promise((r) => setTimeout(r, 40));
  }
  await waitFor(/__WROTE__/, 120000);     // after stty -echo only the output carries the marker
  const typed = await page.evaluate((c) => { const t = performance.now(); window.__send(c); return t; }, `${py} /tmp/b.py ${reps} 2>&1; echo __END__\n`);
  await waitFor(/__END__/, TIMEOUT);
  const { out, first } = await page.evaluate(() => ({ out: window.__buf, first: window.__first }));
  console.log(`boot to prompt ${(booted / 1000).toFixed(1)} s, python3 to its first line ${((first - typed) / 1000).toFixed(1)} s`);
  if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
  return { ...parse(out.replace(/\r/g, '')), startup_s: first ? +((booted + first - typed) / 1000).toFixed(1) : null, version };
}
try {
  if (engine === 'pyodide' || engine === 'webvm' || engine === 'unkernel') {
    await page.goto(`${origin}/tests/bench/${engine}.html`);
    await page.waitForFunction(() => window.__done === true, null, { timeout: TIMEOUT, polling: 1000 });
    const { out, t0, first } = await page.evaluate(() => ({ out: window.__out, t0: window.__t0, first: window.__first }));
    if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
    if (UK) console.log('[stats] ' + (await page.evaluate(() => window.__stats || '')).slice(0, 1500));
    result = { ...parse(out), startup_s: first ? +((first - t0) / 1000).toFixed(1) : null,
      version: UK ? `unkernel ${UK.version} (aarch64 JIT, Alpine, ${UK.cpus} CPU)` : engine === 'pyodide' ? `Pyodide ${PYODIDE_VERSION}` : `CheerpX ${CHEERPX_VERSION}, WebVM Debian disk` };
  } else if (engine === 'tablinux') {
    // TabLinux's VM worker only runs on its own origin, so serve a tiny driver page there
    // (Playwright answers the request; nothing is added to that site) that starts
    // ./vm-worker.js exactly as TabLinux's own web/bench.html does, and talk to the serial
    // console: bench.py goes in as a heredoc, the BENCH lines come back out.
    const base = TABLINUX_URL.replace(/\/?$/, '/');
    await page.route(base + '__bench.html', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
<script type="module">
window.__buf = ''; window.__last = performance.now(); window.__t0 = 0;
const w = new Worker('./vm-worker.js', { type: 'module' }), dec = new TextDecoder();
w.onmessage = (e) => { const m = e.data; if (!m.console) return; window.__buf += dec.decode(m.console); window.__last = performance.now();
  if (!window.__first && /BENCH_START/.test(window.__buf)) window.__first = performance.now(); };
w.onerror = (e) => { window.__buf += '\\n[worker error] ' + (e.message || '') + '\\n'; };
window.__send = (s) => { const b = new TextEncoder().encode(s); w.postMessage({ input: b }, [b.buffer]); };
</script>` }));
    // The live image has no python3. TabLinux's own Python benchmark uses kernels/disk-python.img
    // (its mkpydisk.py: Alpine riscv64 CPython on a 256 MiB ext4), so seed the VM's
    // persistent disk with that image (TABLINUX_DISK, gzipped) instead of the default one;
    // it is mounted at /mnt/disk. A fresh browser profile has no disk yet, so it seeds.
    // TABLINUX_WORKER: a vm-worker.js from a TabLinux checkout, to test an engine change
    // before it is on the live site.
    if (process.env.TABLINUX_WORKER) {
      const w = fs.readFileSync(process.env.TABLINUX_WORKER, 'utf8');
      await page.route(base + 'vm-worker.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: w }));
    }
    if (process.env.TABLINUX_DISK) {
      const disk = fs.readFileSync(process.env.TABLINUX_DISK);
      await page.route(/\/kernels\/disk-ext4\.img\.gz/, (route) => route.fulfill({ status: 200, contentType: 'application/gzip', body: disk }));
    }
    await page.goto(base + '__bench.html');
    result = await serialBench('~ # ', process.env.TABLINUX_PY || 'LD_LIBRARY_PATH=/mnt/disk/usr/lib PYTHONHOME=/mnt/disk/usr /mnt/disk/usr/bin/python3',
      'TabLinux (RISC-V JIT, Alpine riscv64)');
  } else if (engine === 'v86') {
    // v86 (x86 emulator with a wasm JIT) booting the Alpine 9p image built by v86's own
    // tools/docker/alpine recipe with python3 added (V86_DIR = a v86 checkout holding
    // build/, bios/ and images/). Root auto-logs in on ttyS0, which is what we drive.
    await page.goto(`${origin}/v86/__bench.html`);
    result = await serialBench('# ', 'python3', `v86 ${process.env.V86_VERSION || ''} (x86 JIT, Alpine i386)`.replace('  ', ' '));
  } else if (engine === 'c2w') {
    // The image's command is `python3 /bench.py N; echo __END__`, then the guest powers off.
    await page.goto(`${origin}/__bench.html`);
    const trace = setInterval(async () => { try { const t = await page.evaluate(() => (window.__out || '').slice(-300));
      console.log('[console tail] ' + JSON.stringify(t)); } catch (e) { console.log('[console tail] page gone: ' + e.message.split(String.fromCharCode(10))[0]); } }, 60000);
    try { await page.waitForFunction(() => /__END__/.test(window.__out || ''), null, { timeout: TIMEOUT, polling: 1000 }); }
    finally { clearInterval(trace); }
    const { out, t0, first } = await page.evaluate(() => ({ out: window.__out, t0: window.__t0, first: window.__first }));
    if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
    result = { ...parse(out.replace(/\r/g, '')), startup_s: first ? +((first - t0) / 1000).toFixed(1) : null,
      version: `container2wasm ${process.env.C2W_VERSION || ''} (QEMU x86_64 TCG wasm JIT, python:alpine)`.replace('  ', ' ') };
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
    await page.waitForFunction(() => /BENCH_START/.test((() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
      null, { timeout: TIMEOUT, polling: 50 });
    const first = Date.now();
    await page.waitForFunction(() => /BENCH_DONE|Traceback|Error/.test((() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
      null, { timeout: TIMEOUT, polling: 1000 });
    const out = await screen();
    if (!/BENCH_DONE/.test(out)) console.log(out.slice(-2000));
    result = { ...parse(out), startup_s: +((first - t0) / 1000).toFixed(1), version: 'walios (this repo, site build)' };
  } else { console.log('unknown engine ' + engine); process.exit(2); }
} catch (e) {
  console.log('FAIL: ' + e.message.split('\n')[0]);
  console.log((await page.evaluate(() => window.__out || window.__buf || '').catch(() => '')).slice(-1500));
  result = { rows: {}, python: null };
}
console.log(outside.size ? 'from the internet:\n  ' + [...outside].join('\n  ') : 'nothing came from the internet');
await browser.close();
server.close();
save(result);
