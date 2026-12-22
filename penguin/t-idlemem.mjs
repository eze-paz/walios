// ENGINE=penguin|walios node -r ./pw-159.cjs t-idlemem.mjs: memory of a tab that ran a few commands and then rests, for walios's kernel
// and for Penguin, through the same host (a classic worker that loads walios's walios-backend.js, as sandpie does; for Penguin it also
// loads kernel/tab.js and calls PenguinTab.patch()). At each "mark" the memory of every process the browser started is added up
// (Mac: footprint) and, for Penguin, the parts are listed. Phases: idle after a few commands; after a busy run (Python with 300 MB);
// 15 s later; the same commands again (they must still work). BROWSER=chromium|firefox|webkit. DETAIL=1: each process.
// NOPY=1: no Python at all. IDLE=<s> how long to rest before measuring (default 10). PENGUIN_OPTS='{"cpus":2}' options for the machine (self.PENGUIN_MACHINE).
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process'; import os from 'node:os'; import { WALIOS } from './walios-dir.mjs';
const TMO = +(process.env.TMO || 105) * 1000, WAL = path.resolve(WALIOS), HERE = path.resolve('.'), ENGINE = process.env.ENGINE || 'penguin', IDLE = +(process.env.IDLE || 10);
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();
if (ENGINE === 'penguin') await import('./kernel/build.mjs');
const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };

// --- memory of the browser's processes (as t-tabmem.mjs)
const mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; })
  : JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | select ProcessId,Name,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress']).toString()).map((p) => ({ id: p.ProcessId, name: p.Name, own: +p.PrivatePageCount, ram: +p.WorkingSetSize }))).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
let old; const used = () => { const l = list().filter((p) => !old.has(p.id)); if (mac) for (const p of l) p.own = print(p.id); const mb = (x) => Math.round(x / 1048576);
  if (process.env.FOOT && mac && l.length) { const top = l.reduce((a, b) => (b.own > a.own ? b : a)); try { console.log(execFileSync('footprint', ['-p', String(top.id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n').filter((x) => /\d+ [KMG]B/.test(x)).slice(0, +process.env.FOOT || 25).join('\n')); } catch (e) { console.log('footprint: ' + e.message); } }
  return { own: mb(l.reduce((s, p) => s + p.own, 0)), ram: mb(l.reduce((s, p) => s + p.ram, 0)), detail: l.filter((p) => p.own > 10 * 1048576).sort((a, b) => b.own - a.own).map((p) => p.name.split('/').pop().slice(0, 24) + ':' + mb(p.own)).join(' ') }; };

const host = String.raw`
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
const NOPY = ${!!process.env.NOPY}, PENGUIN = ${JSON.stringify(ENGINE === 'penguin')}, DIAG = ${JSON.stringify(process.env.DIAG || '')};
if (PENGUIN) { importScripts('/walios/penguin/kernel/tab.js'); PenguinTab.patch(); }
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: ['/root/app/secrets'] };
const log = (s) => postMessage({ t: 'log', s }); let fails = 0, oks = 0;
const ok = (c, what, extra) => { if (c) oks++; else fails++; log((c ? 'ok   ' : 'FAIL ') + what + (extra !== undefined ? '   ' + JSON.stringify(extra).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now();
const OW = new Worker(BASE + 'opfs-worker.js'); OW.postMessage(CFG); let owN = 0;
const pkgs = WB.pkgIndex(BASE);
function ensure() {
  const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
  const ch = owN++, scope = 'conv' + ch, sab = new SharedArrayBuffer(32 + (1 << 20));
  OW.postMessage(ch ? { t: 'sab', ch, sab, scope } : { t: 'sab', sab, scope }); w.postMessage({ t: 'opfs-sab', sab, scope });
  return { w, scope };
}
async function run(k, script) {
  const runMsg = await WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, pkgs, manifest: {}, blobs: {}, argv: ['busybox', 'sh', '-c', script], pty: false, cols: 120, rows: 40 });
  return new Promise((resolve) => { const t0 = now(); let out = '', err = '';
    k.w.onmessage = (ev) => { const m = ev.data;
      if (m.t === 'out') { if (m.fd === 1) out += m.s; else err += m.s; }
      else if (m.t === 'boot') k.w.postMessage({ t: 'stdin-eof' });
      else if (m.t === 'exit') resolve({ code: m.code, out, err, ms: Math.round(now() - t0) }); };
    k.w.onerror = (e) => resolve({ code: -1, out, err: err + ' [worker error: ' + e.message + ']', ms: Math.round(now() - t0) });
    k.w.postMessage(runMsg); });
}
let acked = null; self.onmessage = (e) => { if (e.data && e.data.t === 'ack' && acked) { const a = acked; acked = null; a(); } };
async function mark(label, k) {
  let parts = '';
  if (PENGUIN) { const m = await PenguinTab.mem(), p = m.pool || {};
    const r = await PenguinTab.ctl(['/bin/sh', '-c', 'grep -E "^(MemTotal|MemFree|Cached|Shmem|Buffers|Slab|SReclaimable|KernelStack|PageTables|Percpu):" /proc/meminfo | tr -s " " | tr "\\n" " "; echo; n=0; k=0; for d in /proc/[0-9]*; do n=$((n+1)); [ -n "$(head -c1 $d/cmdline 2>/dev/null)" ] || k=$((k+1)); done; echo "tasks=$n kthreads=$k"; cat /proc/[0-9]*/comm 2>/dev/null | sed -E "s/[0-9]+(:[0-9]+H?)?$//; s/-[0-9]+$//" | sort | uniq -c | sort -rn | head -14 | tr -s " " | tr "\\n" ","']);
    if (DIAG && label === 'idle') { const d = await PenguinTab.ctl(['/bin/sh', '-c', DIAG]); log('[diag]\n' + d.out + d.err); }
    parts = 'pool touched=' + Math.round((p.touched || 0) * 64 / 1024) + 'MB peak=' + Math.round((p.peak || 0) * 64 / 1024) + 'MB | ' + (m.extra ? JSON.stringify(m.extra) + ' | ' : '') + r.out.replace(/\s+$/, '').replace(/\n/g, ' | '); }
  postMessage({ t: 'mark', label, parts }); await new Promise((r) => { acked = r; });
}
const CMDS = [
  ['echo hello; uname -s; ls / | wc -l', /hello/],
  ['seq 1 50000 | sort -rn | head -1', /^50000$/m],
  ['cd /tmp && mkdir -p d && for i in $(seq 1 50); do echo $i > d/f$i; done && tar cf d.tar d && tar tf d.tar | wc -l && rm -r d d.tar', /^51$/m],
  ['echo x > /root/idlemem.txt && cat /root/idlemem.txt && rm /root/idlemem.txt', /^x$/m],
  ['python3 -c "import json, sys; print(json.dumps({\'v\': sys.version_info[0]}))"', /"v": 3/],
];
async function cmds(k, tag) { for (const [c, re] of CMDS) { if (NOPY && /python/.test(c)) continue; const r = await run(k, c); ok(r.code === 0 && re.test(r.out), tag + ': ' + c.slice(0, 40), r.code === 0 && re.test(r.out) ? r.ms + ' ms' : { code: r.code, out: r.out.slice(-200), err: r.err.slice(-300) }); } }
async function main() {
  const A = ensure();
  await cmds(A, 'first');
  await sleep(${IDLE} * 1000); await mark('idle', A);
  const r = NOPY ? { code: 0, out: '314572800', ms: 0 } : await run(A, 'python3 -c "x = bytearray(300 << 20); x[-1] = 1; print(len(x))"'); ok(r.code === 0 && /314572800/.test(r.out), 'busy: Python with 300 MB', r.code === 0 ? r.ms + ' ms' : { code: r.code, out: r.out, err: r.err.slice(-300) });
  await mark('after-busy', A);
  await sleep(15000); await mark('busy+15s', A);
  await cmds(A, 'again');
  await sleep(${IDLE} * 1000); await mark('idle-again', A);
  postMessage({ t: 'done', oks, fails });
}
main().catch((e) => { log('FAIL harness: ' + (e.stack || e)); postMessage({ t: 'done', oks, fails: fails + 1 }); });
`;
const page = `<!doctype html><meta charset=utf-8><script>
window.__out = ''; window.__marks = []; const w = new Worker('/host.js'); window.__ack = () => w.postMessage({ t: 'ack' });
w.onmessage = (e) => { const d = e.data; if (d.t === 'log') window.__out += d.s + '\\n'; else if (d.t === 'mark') window.__marks.push(d); else if (d.t === 'done') { window.__out += 'oks ' + d.oks + ', fails ' + d.fails + '\\n'; window.__done = true; } };
w.onerror = (e) => { window.__out += 'host worker error: ' + e.message + '\\n'; window.__done = true; };
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  const send = (body, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(body); };
  if (p === '/' || p === '/index.html') return send(page, 'text/html');
  if (p === '/host.js') return send((process.env.PENGUIN_OPTS ? 'self.PENGUIN_MACHINE = ' + process.env.PENGUIN_OPTS + ';\n' : '') + host, 'text/javascript');
  if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
  const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404, H); return r.end(); }
  r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const HEAPPORT = process.env.HEAPBIG && (process.env.BROWSER || 'chromium') === 'chromium' ? 9300 + (process.pid % 400) : 0;   // HEAPBIG=1 (Chromium, PERSIST=1): at the idle mark, what holds each big buffer (heapbig.mjs)
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'];
old = new Set(list().map((p) => p.id));
// PERSIST=1 (pg-mem-opts): a profile on disk in every browser, as a person's browser has; without it Playwright's off-the-record profile keeps OPFS and the HTTP cache in RAM (about 93 MB in Chromium)
const prof = ((process.env.BROWSER === 'webkit' && mac) || process.env.PERSIST) && fs.mkdtempSync((mac ? '/tmp/' : os.tmpdir() + '/') + 'penguin-prof-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true, args: HEAPPORT ? ['--remote-debugging-port=' + HEAPPORT] : [] }) : await kind.launch({ headless: true }), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('crash', () => console.log('[page crashed]')); pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console] ' + m.text().slice(0, 300)));
await new Promise((r) => setTimeout(r, 1500)); { const u = used(); console.log(`MEM empty-browser ${u.own} MB (ram ${u.ram})${process.env.DETAIL ? ' | ' + u.detail : ''}`); }
const t0 = Date.now(); let last = '';
try { await pg.goto(O + '/'); const end = Date.now() + TMO;
  while (Date.now() < end) { const o = await pg.evaluate(() => window.__out); if (o.length > last.length) { process.stdout.write(o.slice(last.length)); last = o; }
    const m = await pg.evaluate(() => window.__marks.shift()); if (m) { await new Promise((r) => setTimeout(r, 1000)); const u = used(); console.log(`MEM ${m.label} ${u.own} MB (ram ${u.ram})  [${((Date.now() - t0) / 1000).toFixed(1)} s]${process.env.DETAIL ? ' | ' + u.detail : ''}${m.parts ? '\n    ' + m.parts : ''}`); if (HEAPPORT && m.label === 'idle') { try { console.log(await (await import('./heapbig.mjs')).heapBig(HEAPPORT)); } catch (e) { console.log('[heapbig] ' + e.message); } } await pg.evaluate(() => window.__ack()); }
    if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 250)); }
  const o = await pg.evaluate(() => window.__out); if (o.length > last.length) process.stdout.write(o.slice(last.length));
  if (!(await pg.evaluate(() => window.__done))) console.log('FAIL: not done in ' + TMO / 1000 + ' s');
} catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); }
console.log('[' + ENGINE + ', ' + (process.env.BROWSER || 'chromium') + ', ' + Math.round((Date.now() - t0) / 1000) + ' s]'); await b.close(); srv.close(); process.exit(0);
