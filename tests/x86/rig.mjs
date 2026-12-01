// walios x86 user mode -- end-to-end rig: a COOP/COEP static server for this checkout's
// kernel (kernel/ first, then browser/ for the big assets), a headless Chromium tab (never
// a visible window), and one walios kernel per command. Prints each command's stdout,
// stderr, exit code and wall time.
//
//   node tests/x86/rig.mjs [--tar URL=PREFIX ...] [--env K=V ...] -- 'sh command' ['sh command' ...]
// e.g.
//   node tests/x86/rig.mjs --tar /srv/x86root-m1.tar.gz=/ -- '/opt/x86/bin/hello-musl a b; echo rc=$?'
//
// SRV=<dir> serves extra files at /srv/ (the x86 root tars). WISP=1 starts a local WISP relay
// (sandpie-server scripts/wisp-standalone.mjs) and proxies /wisp to it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const SRV = process.env.SRV || 'C:/w/x86u/srv';
const PORT = Number(process.env.PORT || 8771);
const argv = process.argv.slice(2);
const tars = [], envAdd = {}, blobs = {}; let cmds = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--tar') { const [u, p] = argv[++i].split('='); tars.push([u, p || '/']); }
  else if (argv[i] === '--env') { const s = argv[++i]; const k = s.indexOf('='); envAdd[s.slice(0, k)] = s.slice(k + 1); }
  else if (argv[i] === '--blob') { const [g, l] = argv[++i].split('='); blobs[g] = [...fs.readFileSync(l)]; }
  else if (argv[i] === '--') { cmds = argv.slice(i + 1); break; }
}
const TIMEOUT = Number(process.env.TIMEOUT_MS || 280000);

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.gz': 'application/gzip', '.json': 'application/json', '.css': 'text/css' };
function send(res, file) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size,
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}
const PAGE = `<!doctype html><meta charset=utf-8><title>x86 rig</title><body><script>
window.__run = (cfg) => new Promise((resolve) => {
  const w = new Worker('/walios/wali-worker.js?v=' + Date.now());
  const out = [], err = []; const t0 = performance.now(); let boot = null;
  w.onmessage = (ev) => { const m = ev.data;
    if (m.t === 'out') (m.fd === 2 ? err : out).push(m.s);
    else if (m.t === 'boot') boot = m.ms;
    else if (m.t === 'exit') { w.terminate(); resolve({ code: m.code, out: out.join(''), err: err.join(''), ms: performance.now() - t0, kernelMs: m.ms, boot, syscalls: m.syscalls }); }
  };
  w.onerror = (e) => { resolve({ code: -1, out: out.join(''), err: err.join('') + '\\nworker error ' + (e.message || e), ms: performance.now() - t0 }); };
  if (cfg.wisp) {   // sockets: a WISP bridge worker sharing a SAB with the kernel (as sandpie does)
    const ww = new Worker('/walios/wisp-worker.js'); const sab = new SharedArrayBuffer(32 + 65536);
    ww.postMessage({ t: 'sab', sab, url: cfg.wisp }); w.postMessage({ t: 'wisp-sab', sab });
    const t = w.terminate.bind(w); w.terminate = () => { ww.terminate(); t(); };
  }
  if (cfg.msg.blobs) for (const k of Object.keys(cfg.msg.blobs)) cfg.msg.blobs[k] = new Uint8Array(cfg.msg.blobs[k]).buffer;
  w.postMessage(cfg.msg);
});
</script>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p === '/' || p === '/x86test.html') { res.writeHead(200, { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }); res.end(PAGE); return; }
  if (p.startsWith('/walios/')) {
    const rel = p.slice(8);
    if (rel.includes('..')) { res.writeHead(400); res.end(); return; }
    const k = path.join(REPO, 'kernel', rel);
    if (fs.existsSync(k)) return send(res, k);
    return send(res, path.join(REPO, 'browser', rel));
  }
  if (p.startsWith('/srv/')) { const rel = p.slice(5); if (rel.includes('..')) { res.writeHead(400); res.end(); return; } return send(res, path.join(SRV, rel)); }
  res.writeHead(404); res.end();
});
// /wisp -> local relay
let wispProc = null;
if (process.env.WISP) {
  const script = process.env.WISP_SCRIPT || 'C:/Users/aezequiel/Desktop/AI_Projects/sandpie-server/scripts/wisp-standalone.mjs';
  wispProc = spawn(process.execPath, [script, '6971'], { env: { ...process.env, WISP_ENABLED: '1', WISP_ALLOW_HOSTS: '*', WISP_ALLOW_PORTS: '53,80,443', WISP_ALLOW_ORIGINS: 'http://localhost:' + PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
  wispProc.stderr.on('data', (d) => { if (process.env.WISP_LOG) process.stderr.write('[wisp] ' + d); });
  server.on('upgrade', (req, sock, head) => {
    if (!req.url.startsWith('/wisp')) { sock.destroy(); return; }
    const up = net.connect(6971, '127.0.0.1', () => {
      const lines = [`GET ${req.url} HTTP/1.1`]; for (const [k, v] of Object.entries(req.headers)) lines.push(`${k}: ${v}`);
      up.write(lines.join('\r\n') + '\r\n\r\n'); if (head && head.length) up.write(head); sock.pipe(up); up.pipe(sock);
    });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
}
await new Promise((r) => server.listen(PORT, r));

const require = createRequire(import.meta.url);
const { chromium } = require(execSync('npm root -g').toString().trim() + '/playwright');
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
const consoleLines = [];
page.on('console', (m) => consoleLines.push('[' + m.type() + '] ' + m.text()));
page.on('pageerror', (e) => consoleLines.push('[pageerror] ' + e));
await page.goto(`http://localhost:${PORT}/x86test.html`);
const iso = await page.evaluate(() => self.crossOriginIsolated);
if (!iso) { console.log('NOT cross-origin isolated'); process.exit(2); }
let rc = 0;
for (const cmd of cmds) {
  const msg = {
    t: 'run', wasm: 'busybox.wasm', argv: ['sh', '-c', cmd], cwd: '/root',
    manifest: { busybox: 'busybox.wasm', x86run: 'x86/x86-stub.wasm' },
    tars: [['rootfs.tar.gz', '/'], ...tars.map(([u, p]) => [new URL(u, `http://localhost:${PORT}/`).href, p])],
    env: Object.assign({ HOME: '/root', PATH: '/bin:/usr/bin:/opt/x86/bin', TERM: 'dumb', LC_ALL: 'C' }, envAdd),
    blobs,
  };
  if (process.env.PY) {   // walios' CPython (as browser/walios-backend.js sets it up)
    msg.manifest.python3 = msg.manifest.python = 'python_cxx.wasm';
    msg.tars.push(['pylib.tar.gz', '/py'], ['walios-ext.tar.gz', '/ext']);
    Object.assign(msg.env, { PYTHONHOME: '/py', PYTHONPATH: '/py/Lib:/ext', PYTHONDONTWRITEBYTECODE: '1' });
  }
  if (process.env.WISP) msg.wisp = `ws://localhost:${PORT}/wisp`;
  const t0 = Date.now();
  const r = await Promise.race([page.evaluate((a) => window.__run({ msg: a.m, wisp: a.w }), { m: msg, w: msg.wisp }), new Promise((res) => setTimeout(() => res({ code: 'TIMEOUT', out: '', err: '', ms: Date.now() - t0 }), TIMEOUT))]);
  console.log('================ $ ' + cmd);
  if (r.out) process.stdout.write(r.out.endsWith('\n') ? r.out : r.out + '\n');
  if (r.err) process.stdout.write('[stderr]\n' + (r.err.endsWith('\n') ? r.err : r.err + '\n'));
  console.log(`[exit ${r.code}] wall ${Math.round(r.ms)} ms (kernel boot ${r.boot != null ? Math.round(r.boot) : '?'} ms, run ${r.kernelMs != null ? Math.round(r.kernelMs) : '?'} ms, syscalls ${r.syscalls})`);
  if (r.code !== 0) rc = 1;
  if (r.code === 'TIMEOUT') break;
}
if (process.env.CONSOLE && consoleLines.length) console.log(consoleLines.slice(0, 80).join('\n'));
await browser.close(); server.close(); if (wispProc) wispProc.kill();
process.exit(rc);
