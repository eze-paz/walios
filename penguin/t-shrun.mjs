// node -r ./pw-159.cjs t-shrun.mjs '<shell>' ['<shell>' ...] (pg-two-bugs): shell commands through the same host as t-tmpmem.mjs
// (walios-backend.js, PenguinTab.patch(), a 'tool' run each, so cc, strip and the packages are there), one after the other in one tab,
// REPEAT=n times over (default 1). Prints each run's exit code, time and output. A run that exits with a code other than 0 counts as a
// failure; STOP=1 ends at the first. KIND=terminal: a terminal's run (its /root is the disk image, as in a host's terminal), not a tool's. BROWSER=chromium|firefox|webkit. ENGINE=walios: walios's own kernel instead of Penguin. PENGUIN_OPTS='{"cpus":4}': machine options.
// RELEASE=1: the deployable build (release/), see release.mjs.
// Files the runs need: put them in bin/ (served as /pbin/<name>, used before Dropbox for the package index's files of that name).
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
const TMO = +(process.env.TMO || 105) * 1000, WAL = path.resolve(WALIOS), HERE = path.resolve('.'), ENGINE = process.env.ENGINE || 'penguin', REPEAT = +(process.env.REPEAT || 1), RELEASE = process.env.RELEASE;
const CMDS = process.argv.slice(2); if (!CMDS.length) { console.log('usage: t-shrun.mjs <shell> [<shell> ...]'); process.exit(2); }
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();
if (ENGINE === 'penguin' && RELEASE !== '1') await import('./kernel/build.mjs');   // a release needs nothing made here
const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };

const host = String.raw`
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
const PENGUIN = ${JSON.stringify(ENGINE === 'penguin')}, CMDS = ${JSON.stringify(CMDS)}, REPEAT = ${REPEAT}, STOP = ${!!process.env.STOP};
if (PENGUIN) { importScripts('/walios/penguin/${process.env.RELEASE ? 'release/' : ''}kernel/tab.js'); PenguinTab.options = ${process.env.PENGUIN_OPTS || 'null'}; PenguinTab.patch(); }
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: ['/root/app/secrets'] };
const log = (s) => postMessage({ t: 'log', s }), now = () => performance.now();
const OW = new Worker(BASE + 'opfs-worker.js'); OW.postMessage(CFG);
const pkgs = WB.pkgIndex(BASE);
const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
{ const sab = new SharedArrayBuffer(32 + (1 << 20)); OW.postMessage({ t: 'sab', sab, scope: 'conv0' }); w.postMessage({ t: 'opfs-sab', sab, scope: 'conv0' }); }
async function run(script) {
  const runMsg = await WB.runMessage({ kind: ${JSON.stringify(process.env.KIND || 'tool')}, base: BASE, busybox: WB.BUSYBOX, pkgs, manifest: {}, blobs: {}, argv: ['busybox', 'sh', '-c', script], pty: false, cols: 120, rows: 40 });
  return new Promise((resolve) => { const t0 = now(); let out = '', err = '';
    w.onmessage = (ev) => { const m = ev.data;
      if (m.t === 'out') { if (m.fd === 1) out += m.s; else err += m.s; }
      else if (m.t === 'boot') w.postMessage({ t: 'stdin-eof' });
      else if (m.t === 'exit') resolve({ code: m.code, out, err, ms: Math.round(now() - t0) }); };
    w.onerror = (e) => resolve({ code: -1, out, err: err + ' [worker error: ' + e.message + ']', ms: Math.round(now() - t0) });
    w.postMessage(runMsg); });
}
(async () => { let oks = 0, fails = 0;
  // a terminal's /root is the disk image once walios moved its files there (walios-backend.js rootImage)
  if (${JSON.stringify(process.env.KIND || '')} === 'terminal') await (await (await navigator.storage.getDirectory()).getDirectoryHandle('.walios-image', { create: true })).getFileHandle('migrated.json', { create: true });
  for (let k = 1; k <= REPEAT; k++) for (let i = 0; i < CMDS.length; i++) {
    const r = await run(CMDS[i]); if (r.code === 0) oks++; else fails++;
    log((r.code === 0 ? 'ok   ' : 'FAIL ') + '#' + k + '.' + (i + 1) + ' code ' + r.code + ' ' + r.ms + ' ms' + (r.out.trim() ? '\n  out: ' + r.out.trim().slice(-600).replace(/\n/g, '\n       ') : '') + (r.err.trim() && (r.code !== 0 || ${!!process.env.ERR}) ? '\n  err: ' + r.err.trim().slice(-1500).replace(/\n/g, '\n       ') : ''));
    if (r.code !== 0 && STOP) { postMessage({ t: 'done', oks, fails }); return; } }
  postMessage({ t: 'done', oks, fails }); })().catch((e) => { log('FAIL harness: ' + (e.stack || e)); postMessage({ t: 'done', oks: 0, fails: 1 }); });
`;
const page = `<!doctype html><meta charset=utf-8><script>
window.__out = ''; const w = new Worker('/host.js');
w.onmessage = (e) => { const d = e.data; if (d.t === 'log') window.__out += d.s + '\\n'; else if (d.t === 'done') { window.__out += 'oks ' + d.oks + ', fails ' + d.fails + '\\n'; window.__done = true; } };
w.onerror = (e) => { window.__out += 'host worker error: ' + e.message + '\\n'; window.__done = true; };
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  const send = (body, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(body); };
  if (p === '/' || p === '/index.html') return send(page, 'text/html');
  if (p === '/host.js') return send((process.env.PENGUIN_OPTS ? 'self.PENGUIN_MACHINE = ' + process.env.PENGUIN_OPTS + ';\n' : '') + host, 'text/javascript');
  // RELEASE=1: the deployable build (release/) and nothing else of penguin/; RELEASE=local: its binaries from bin/release/, not from Dropbox
  if (RELEASE && p.startsWith('/walios/penguin/') && !p.startsWith('/walios/penguin/release/')) { console.log('FAIL outside release/: ' + p); r.writeHead(404, H); return r.end(); }
  if (RELEASE === 'local' && p === '/walios/penguin/release/files.json') { const l = JSON.parse(fs.readFileSync('bin/release/files.json', 'utf8')); for (const n in l) l[n].dropbox = '/rbin/' + n + '.gz'; return send(JSON.stringify(l), 'application/json'); }
  if (RELEASE === 'local' && p.startsWith('/rbin/')) return send(fs.readFileSync('bin/release/' + path.basename(p)), 'application/octet-stream');
  if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
  const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { if (RELEASE) console.log('FAIL 404: ' + p); r.writeHead(404, H); return r.end(); }
  r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'], saved = process.platform !== 'win32';   // saved: WebKit has the browser's own storage only with a profile on disk
const prof = process.env.BROWSER === 'webkit' && saved && fs.mkdtempSync('/tmp/penguin-webkit-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true }), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('crash', () => console.log('[page crashed]')); pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console] ' + m.text().slice(0, +process.env.VERBOSE > 1 ? +process.env.VERBOSE : 400)));
const t0 = Date.now(); let last = '';
try { await pg.goto(O + '/'); const end = Date.now() + TMO;
  while (Date.now() < end) { const o = await pg.evaluate(() => window.__out); if (o.length > last.length) { process.stdout.write(o.slice(last.length)); last = o; }
    if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 250)); }
  const o = await pg.evaluate(() => window.__out); if (o.length > last.length) process.stdout.write(o.slice(last.length));
  if (!(await pg.evaluate(() => window.__done))) console.log('FAIL: not done in ' + TMO / 1000 + ' s');
} catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); }
console.log('[' + ENGINE + ', ' + (process.env.BROWSER || 'chromium') + ', ' + Math.round((Date.now() - t0) / 1000) + ' s]'); await b.close(); srv.close(); process.exit(0);
