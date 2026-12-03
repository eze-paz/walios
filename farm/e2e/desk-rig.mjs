// Desktop (XFCE) rig: runs a shell script in the REAL walios kernel (wali-worker.js in headless
// Chromium, through harness.html) with local program builds and data tars -- the loop for the
// XFCE port before anything is in a farm index. No window is ever shown (headless).
//
//   node farm/e2e/desk-rig.mjs --kernel <dir: wali-worker.js wali-proc-worker.js opfs-worker.js> \
//        --rt <dir: busybox.wasm busybox.links rootfs.tar.gz> --script <file.sh> \
//        [--prog name=file.wasm,...] [--tars a.tar.gz,b.tar.gz] [--engine coi|nocoi] [--timeout s]
//
// --prog: each program is on the run's manifest under its name (so `name` on PATH runs it).
// --tars: mounted at / before the script runs, like apk add mounts a package.
// The script's output (stdout+stderr) is printed; exit code = the script's.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const KERNEL = path.resolve(arg('kernel')), RT = path.resolve(arg('rt'));
const ENGINE = arg('engine', 'coi'), TIMEOUT = Number(arg('timeout', '240')) * 1000;
const SCRIPT = fs.readFileSync(arg('script'), 'utf8');

const files = {}, manifest = {}, tars = [];
for (const kv of (arg('prog', '') || '').split(',').filter(Boolean)) {
  const [name, f] = kv.split('='); const u = '/f/p-' + name + '.wasm'; files[u] = path.resolve(f); manifest[name] = u;
}
for (const t of (arg('tars', '') || '').split(',').filter(Boolean)) { const u = '/f/t-' + path.basename(t); files[u] = path.resolve(t); tars.push([u, '/']); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(HERE, 'harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : files[u] || path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  const h = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' };
  if (ENGINE === 'coi') Object.assign(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.writeHead(200, h); fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const LINKS = fs.existsSync(path.join(RT, 'busybox.links')) ? fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/')) : [];
const msg = {
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: Object.assign({ busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm' }, manifest),
  tars: [['/rt/rootfs.tar.gz', '/'], ...tars],
  env: { HOME: '/root', PATH: '/bin:/usr/bin:/usr/sbin', TERM: 'dumb', LC_ALL: 'C.UTF-8' }, cwd: '/',
  argv: ['busybox', 'sh', '-c', SCRIPT], appletLinks: LINKS,
};

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('console', (m) => { if (process.env.RIG_VERBOSE) console.log('[page]', m.text()); });
await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
console.log('engine', await page.evaluate(() => window.walEngine));
const t0 = Date.now();
const r = await page.evaluate(([m, t]) => window.walRun(m, t), [msg, TIMEOUT]);
await browser.close(); server.close();
console.log(r.out || '');
console.log(`__rig: code ${r.code}${r.timeout ? ' TIMEOUT' : ''} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(r.timeout ? 124 : (r.code | 0));
