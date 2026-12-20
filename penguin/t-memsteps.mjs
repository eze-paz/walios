// node -r ./pw-159.cjs t-memsteps.mjs: where an idle Penguin tab's memory goes, step by step, through the same host as t-idlemem.mjs
// (a classic worker with walios's walios-backend.js and kernel/tab.js). At each mark: the browser's processes summed (Mac footprint),
// the footprint's categories summed over them (dirty MB per category), Penguin's own parts, and in Chromium with GCTRACE=1 V8's heaps
// (every isolate's spaces at its last garbage collection, from --trace-gc-verbose on the browser's output).
// MODE=steps (default): host loaded; Linux up with pengd; a terminal shell (pty); one command typed into it; Python typed into it; idle IDLE s.
// MODE=bare: the kernel alone (init is `sleep`, no pengd, no devices unless DEVS=files,pkg,net), marks after SETTLE and 20 s.
// SETTLE=<s> between marks (default 8); machine options in PENGUIN_OPTS (JSON; default {"restMs":3000} so each mark is after the rest).
// BROWSER=chromium|firefox|webkit. FOOTRAW=1: every process's footprint at the last mark. ENGINE=walios: the same steps on walios's kernel.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process'; import { WALIOS } from './walios-dir.mjs';
const TMO = +(process.env.TMO || 108) * 1000, WAL = path.resolve(WALIOS), HERE = path.resolve('.'), MODE = process.env.MODE || 'steps', ENGINE = process.env.ENGINE || 'penguin';
const IDLE = +(process.env.IDLE || 30), SETTLE = +(process.env.SETTLE || 8), BROWSER = process.env.BROWSER || 'chromium', GC = !!process.env.GCTRACE && BROWSER === 'chromium';
const OPTS = { restMs: 3000, ...JSON.parse(process.env.PENGUIN_OPTS || '{}') };
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();
// V8's per-isolate trace, read off Playwright's browser log (DEBUG=pw:browser must be set before Playwright loads)
const iso = new Map(); let gcLines = 0;
const WH = { commit: 0, decommit: 0, alloc: 0, free: 0, modules: 0 };
if (GC || /wasm-native-heap/.test(process.env.JSFLAGS || '')) { process.env.DEBUG = 'pw:browser'; const w = process.stderr.write.bind(process.stderr);
  process.stderr.write = (c, ...a) => { const t = String(c); if (!/pw:browser/.test(t)) return w(c, ...a);
    for (const l of t.split('\n')) { const h = l.match(/(New NativeModule|Code alloc|Code free|Commit|Decommit|Discard)\b[^+]*\+(\d+)/i); if (h) { const k = /^New/.test(h[1]) ? 'modules' : /alloc/i.test(h[1]) ? 'alloc' : /free/i.test(h[1]) ? 'free' : /^Commit/i.test(h[1]) ? 'commit' : 'decommit'; WH[k] += k === 'modules' ? 1 : +h[2]; continue; } const m = l.match(/\[(\d+):(0x[0-9a-f]+)(?::\d+)?\]\s+(?:\d+ ms: )?\s*([A-Za-z][\w -]*?),\s+used:\s*(\d+) KB(?:, available:\s*\d+ KB)?(?:, committed:\s*(\d+) KB)?/);
      const e = l.match(/\[(\d+):(0x[0-9a-f]+)(?::\d+)?\].*External memory reported:\s*(\d+) KB/);
      if (m) { gcLines++; const k = m[1] + ':' + m[2], o = iso.get(k) || {}; o[m[3].trim()] = +(m[5] ?? m[4]); o.at = Date.now(); iso.set(k, o); }
      else if (e) { const k = e[1] + ':' + e[2], o = iso.get(k) || {}; o.External = +e[3]; iso.set(k, o); } } return true; }; }
if (ENGINE === 'penguin') await import('./kernel/build.mjs');
let bare = null; if (MODE === 'bare') { const { rootfs } = await import('./rootfs.mjs'); bare = rootfs('exec sleep 2147483647'); }
const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };

// --- memory of the browser's processes: footprint per process, and its categories
const mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; }).filter((p) => NAMES.test(p.name));
const UNIT = { B: 1, KB: 1024, MB: 1048576, GB: 2 ** 30 }, mb = (x) => Math.round(x / 1048576);
const fp = (id) => { try { return execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return ''; } };
let old; const used = (raw) => { const l = list().filter((p) => !old.has(p.id)), cats = {}; let own = 0, outRaw = '';
  for (const p of l) { const t = mac ? fp(p.id) : ''; const m = t.match(/Footprint: ([\d.]+) (\w?B)/); p.own = m ? m[1] * UNIT[m[2]] : 0; own += p.own; if (raw) outRaw += t + '\n';
    for (const r of t.split('\n')) { const c = r.match(/^\s*([\d.]+) ([KMG]?B)\s+([\d.]+) ([KMG]?B)\s+([\d.]+) ([KMG]?B)\s+(\d+)\s+(\S.*?)\s*$/); if (c) { cats[c[8]] = (cats[c[8]] || 0) + c[1] * UNIT[c[2]]; if (/Tag 1[46]$/.test(c[8])) p['t' + c[8].slice(-2)] = c[1] * UNIT[c[2]]; } } }
  const top = Object.entries(cats).filter(([, v]) => v >= 1048576).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + '=' + mb(v)).join(' ');
  return { own: mb(own), ram: mb(l.reduce((s, p) => s + p.ram, 0)), procs: l.filter((p) => p.own > 5 * 1048576).sort((a, b) => b.own - a.own).map((p) => p.name.split('/').pop().replace(/chrome-headless-shell/, 'chrome').slice(0, 24) + ':' + mb(p.own) + (p.t14 || p.t16 ? '(pa ' + mb(p.t14 || 0) + ', v8 ' + mb(p.t16 || 0) + ')' : '')).join(' '), top, raw: outRaw }; };
const wasmHeap = () => WH.modules || WH.commit ? ` | wasm code: ${WH.modules} modules, committed ${mb(WH.commit - WH.decommit)} MB, allocated ${mb(WH.alloc - WH.free)} MB` : '';
const v8 = () => { if (!GC) return wasmHeap(); const all = [...iso.values()], sum = {}; for (const o of all) for (const [k, v] of Object.entries(o)) if (k !== 'at') sum[k] = (sum[k] || 0) + v;
  const tot = all.map((o) => o['All spaces'] || 0).sort((a, b) => a - b), med = tot[tot.length >> 1] || 0;
  return `v8: ${all.length} isolates seen (${gcLines} lines), committed MB: ` + Object.entries(sum).map(([k, v]) => k.replace(/ space$/, '') + '=' + Math.round(v / 1024)).join(' ') + ` | per isolate median ${(med / 1024).toFixed(1)} max ${((tot.at(-1) || 0) / 1024).toFixed(1)}` + wasmHeap(); };

const host = String.raw`
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
const PENGUIN = ${JSON.stringify(ENGINE === 'penguin')}, MODE = ${JSON.stringify(MODE)}, SETTLE = ${SETTLE}, IDLE = ${IDLE};
if (PENGUIN) { importScripts('/walios/penguin/kernel/tab.js'); PenguinTab.patch(); PenguinTab.options = ${JSON.stringify(OPTS)}; }
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: ['/root/app/secrets'] };
const log = (s) => postMessage({ t: 'log', s }); let fails = 0, oks = 0;
const ok = (c, what, extra) => { if (c) oks++; else fails++; log((c ? 'ok   ' : 'FAIL ') + what + (extra !== undefined ? '   ' + JSON.stringify(extra).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now();
let OW = null, owN = 0; const pkgs = WB.pkgIndex(BASE);
function ensure() {
  OW ||= new Worker(BASE + 'opfs-worker.js'); if (owN === 0) OW.postMessage(CFG);
  const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
  const ch = owN++, scope = 'conv' + ch, sab = new SharedArrayBuffer(32 + (1 << 20));
  OW.postMessage(ch ? { t: 'sab', ch, sab, scope } : { t: 'sab', sab, scope }); w.postMessage({ t: 'opfs-sab', sab, scope });
  return { w, scope };
}
// a terminal shell that stays: output collected; type(line, n) waits for the marker __C<n>__ in its output
async function shell(k) {
  const runMsg = await WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, pkgs, manifest: {}, blobs: {}, argv: ['busybox', 'sh'], pty: true, cols: 120, rows: 40 });
  k.out = ''; let booted; const up = new Promise((r) => { booted = r; });
  k.w.onmessage = (ev) => { const m = ev.data; if (m.t === 'out') k.out += m.s; else if (m.t === 'boot') booted(); else if (m.t === 'exit') { k.exited = m.code; booted(); } };
  k.w.postMessage(runMsg); await up;
  for (let i = 0; i < 200 && !/[#$] $/.test(k.out); i++) await sleep(50);
  return /[#$] $/.test(k.out);
}
async function type(k, line, n, ms = 60000) { const t0 = now(), from = k.out.length; k.w.postMessage({ t: 'stdin', data: line + '; echo __C$((' + n + '))__\n' });
  while (now() - t0 < ms && !k.out.slice(from).includes('__C' + n + '__')) await sleep(25); return { done: k.out.slice(from).includes('__C' + n + '__'), out: k.out.slice(from), ms: Math.round(now() - t0) }; }
const WLIST = ${!!process.env.WLIST}; let WL = null;
let acked = null; self.onmessage = (e) => { if (e.data && e.data.t === 'ack' && acked) { const a = acked; acked = null; a(); } };
async function mark(label) {
  let parts = '';
  if (WLIST && PENGUIN && (label === 'python' || label === 'idle')) {   // every worker and every Linux task, at the start and the end of the idle period
    const m = await PenguinTab.mem(true), t = await PenguinTab.ctl(['/bin/sh', '-c', 'for d in /proc/[0-9]*; do echo "$(basename $d) $(cat $d/comm 2>/dev/null)|$(awk \"/ctxt_switches/ {s += \\$2} END {print s}\" $d/status 2>/dev/null)|$(head -c1 $d/cmdline 2>/dev/null | wc -c)"; done']);
    const tasks = Object.fromEntries(t.out.trim().split('\n').map((l) => { const [a, v, u] = l.split('|'); return [a, [+v || 0, +u]]; }));
    if (label === 'python') WL = { w: m.extra.workers, tasks };
    else { const w0 = WL.w; log('[workers] ' + m.extra.workers.length + ' made by the Linux worker: name, messages out/in during the idle period, ended\n' + m.extra.workers.map((r, i) => '  ' + r[0] + ' ' + (r[1] - (w0[i]?.[1] ?? 0)) + '/' + (r[2] - (w0[i]?.[2] ?? 0)) + (r[3] ? ' ended' : '')).join('\n'));
      log('[tasks] pid comm: context switches during the idle period (k: kernel thread)\n' + Object.entries(tasks).map(([k, [v, u]]) => '  ' + k + (u ? '' : ' k') + ': ' + (v - (WL.tasks[k]?.[0] ?? 0)) + (WL.tasks[k] ? '' : ' (new)')).join('\n')); } }
  if (PENGUIN && label !== 'host') { const m = await PenguinTab.mem(), p = m.pool || {}; parts = 'pool touched=' + Math.round((p.touched || 0) * 64 / 1024) + 'MB ' + JSON.stringify(p) + ' | ' + JSON.stringify(m.extra || {});
    if (MODE !== 'bare') { const r = await PenguinTab.ctl(['/bin/sh', '-c', 'grep -E "^(MemTotal|MemFree|Cached|Shmem|Slab|KernelStack|PageTables):" /proc/meminfo | tr -s " " | tr "\\n" " "; echo; n=0; k=0; for d in /proc/[0-9]*; do n=$((n+1)); [ -n "$(head -c1 $d/cmdline 2>/dev/null)" ] || k=$((k+1)); done; echo "tasks=$n kthreads=$k"']);
      parts += ' | ' + r.out.replace(/\s+$/, '').replace(/\n/g, ' | '); } }
  postMessage({ t: 'mark', label, parts }); await new Promise((r) => { acked = r; });
}
async function main() {
  await sleep(1000); await mark('host');
  if (MODE === 'bare') { const cpio = new Uint8Array(await (await fetch('/bare.cpio')).arrayBuffer()); PenguinTab.options = { bare: 3000, plugs: ${JSON.stringify(process.env.DEVS || '')}, ...PenguinTab.options, initcpio: cpio };
    PenguinTab.boot(); for (let i = 0; i < 600 && !PenguinTab.bootMs; i++) await sleep(100); ok(!!PenguinTab.bootMs, 'kernel up (bare)', Math.round(PenguinTab.bootMs || 0) + ' ms');
    await sleep(SETTLE * 1000); await mark('kernel'); await sleep(Math.max(0, 20 - SETTLE) * 1000); await mark('kernel-20s'); postMessage({ t: 'done', oks, fails }); return; }
  if (PENGUIN) { PenguinTab.boot(); const r = await PenguinTab.ctl(['/bin/true']); ok(r.code === 0, 'Linux up with pengd', Math.round(PenguinTab.bootMs || 0) + ' ms'); if (${JSON.stringify(process.env.DIAG || '')}) { const d = await PenguinTab.ctl(['/bin/sh', '-c', ${JSON.stringify(process.env.DIAG || '')}]); log('[diag]\n' + d.out + d.err); } await sleep(SETTLE * 1000); await mark('pengd'); }
  const A = ensure(); ok(await shell(A), 'shell prompt', A.out.slice(-60)); await sleep(SETTLE * 1000); await mark('shell');
  let r = await type(A, 'ls / | wc -l', 1); ok(r.done, 'one command', r.ms + ' ms'); await sleep(SETTLE * 1000); await mark('command');
  r = await type(A, 'python3 -c "import json, sys; print(json.dumps({\'v\': sys.version_info[0]}))"', 2); ok(r.done && /"v": 3/.test(r.out), 'python', r.done ? r.ms + ' ms' : r.out.slice(-300)); await sleep(SETTLE * 1000); await mark('python');
  await sleep(Math.max(0, IDLE - SETTLE) * 1000); await mark('idle');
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
  if (p === '/host.js') return send(host, 'text/javascript');
  if (p === '/bare.cpio' && bare) return send(bare, 'application/octet-stream');
  if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
  const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404, H); return r.end(); }
  r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright'), kind = pw[BROWSER];
old = new Set(list().map((p) => p.id));
const jf = [process.env.JSFLAGS, GC ? '--trace-gc --trace-gc-verbose' : ''].filter(Boolean).join(' '), args = BROWSER === 'chromium' && jf ? { args: ['--js-flags=' + jf] } : {};
const prof = ((BROWSER === 'webkit' && mac) || process.env.PERSIST) && fs.mkdtempSync('/tmp/penguin-prof-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true, ...args }) : await kind.launch({ headless: true, ...args }), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('crash', () => console.log('[page crashed]')); pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console] ' + m.text().slice(0, 300)));
const show = (label, u, t0, parts) => console.log(`MEM ${label} ${u.own} MB (ram ${u.ram})${t0 ? `  [${((Date.now() - t0) / 1000).toFixed(1)} s]` : ''}\n    procs: ${u.procs}\n    cats: ${u.top}${v8() ? '\n    ' + v8() : ''}${parts ? '\n    ' + parts : ''}`);
await new Promise((r) => setTimeout(r, 1500)); show('empty-browser', used(), 0, '');
const t0 = Date.now(); let last = '', marks = 0;
try { await pg.goto(O + '/'); const end = Date.now() + TMO;
  while (Date.now() < end) { const o = await pg.evaluate(() => window.__out); if (o.length > last.length) { process.stdout.write(o.slice(last.length)); last = o; }
    const m = await pg.evaluate(() => window.__marks.shift()); if (m) { await new Promise((r) => setTimeout(r, 1000)); marks++; const isLast = m.label === 'idle' || m.label === 'kernel-20s', u = used(process.env.FOOTRAW && isLast);
      show(m.label, u, t0, m.parts); if (u.raw) fs.writeFileSync('memsteps-footprint.txt', u.raw);
      if (process.env.VMMAP && mac && (isLast || process.env.VMMAP === 'all')) { const top = list().filter((p) => !old.has(p.id)).map((p) => ({ ...p, f: +(fp(p.id).match(/Footprint: ([\d.]+) MB/) || [0, 0])[1] })).sort((a, b) => b.f - a.f)[0];
        try { const v = execFileSync('vmmap', ['-w', '-interleaved', String(top.id)], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); fs.writeFileSync('memsteps-vmmap-' + m.label + '.txt', v);
          const rows = v.split('\n').map((l) => { const r = l.match(/\[\s*([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\]/); const k = { K: 1 / 1024, M: 1, G: 1024 }; return r && { l: l.replace(/\s+/g, ' ').slice(0, 150), virt: r[1] * k[r[2]], res: r[3] * k[r[4]], dirty: r[5] * k[r[6]] }; }).filter(Boolean);
          console.log('    vmmap ' + top.id + ', regions over 3 MB dirty or 64 MB virtual:\n' + rows.filter((r) => r.dirty > 3 || r.virt > 64).sort((a, b) => b.dirty - a.dirty).slice(0, 30).map((r) => '      ' + r.l).join('\n')); } catch (e) { console.log('vmmap: ' + e.message.split('\n')[0]); } } await pg.evaluate(() => window.__ack()); }
    if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 250)); }
  const o = await pg.evaluate(() => window.__out); if (o.length > last.length) process.stdout.write(o.slice(last.length));
  if (!(await pg.evaluate(() => window.__done))) console.log('FAIL: not done in ' + TMO / 1000 + ' s');
} catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); }
console.log('[' + ENGINE + ' ' + MODE + ', ' + BROWSER + ', ' + Math.round((Date.now() - t0) / 1000) + ' s]'); await b.close(); srv.close(); process.exit(0);
