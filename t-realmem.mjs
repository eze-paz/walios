// BROWSER=chromium|firefox|webkit node -r ./pw-*.cjs t-realmem.mjs [MB]: what freed blocks cost in real memory. A page uses the shared memory alone
// (no Linux): fill blocks, drop them, wait, fill the same places again. Prints the memory of the browser's processes (private, and in RAM) after each step.
import './queue.mjs'; import http from 'node:http'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; import { createRequire } from 'node:module';
const MB = +(process.argv[2] || 300), H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }, flags = (process.env.FLAGS || '').split(' ').filter(Boolean);
const srv = http.createServer((q, r) => { if (q.url === '/') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end('<!doctype html>'); } if (!/^\/host\//.test(q.url)) { r.writeHead(404); return r.end(); } r.writeHead(200, { ...H, 'Content-Type': 'text/javascript' }); r.end(fs.readFileSync('.' + q.url)); }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const ps = (c) => execFileSync('powershell', ['-NoProfile', '-Command', c]).toString();
const mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom/i;
// [memory the browser's processes own, part of it in RAM] in MB. Mac: what the system counts against the process (footprint), and resident. The processes started since `old`.
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; })
  : JSON.parse(ps('Get-CimInstance Win32_Process | select ProcessId,Name,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress')).map((p) => ({ id: p.ProcessId, name: p.Name, own: +p.PrivatePageCount, ram: +p.WorkingSetSize }))).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
const old = new Set(list().map((p) => p.id)), used = () => { const l = list().filter((p) => !old.has(p.id)); if (mac) for (const p of l) p.own = print(p.id); return [l.reduce((s, p) => s + p.own, 0), l.reduce((s, p) => s + p.ram, 0)].map((x) => Math.round(x / 1048576)); };
const b = await createRequire(import.meta.url)('playwright')[process.env.BROWSER || 'chromium'].launch({ headless: true, args: flags }), pg = await b.newPage(); await pg.goto('http://127.0.0.1:' + srv.address().port + '/');
const say = async (what) => { await new Promise((r) => setTimeout(r, 1500)); const [p, w] = used(); console.log((process.env.BROWSER || 'chromium') + '  ' + what.padEnd(46) + String(p).padStart(6) + ' MB own' + String(w).padStart(7) + ' MB in RAM'); };
await say('empty page');
console.log('memory.discard: ' + await pg.evaluate(async () => { const P = await import('/host/dist/pool.js'); window.raw = P.createPool(65535); const src = `import { Pool } from '${location.origin}/host/dist/pool.js'; let p, ids = []; onmessage = ({ data: m }) => { if (m.raw) p = new Pool(m.raw);
    if (m.fill) for (let i = 0; i < m.fill; i++) { const id = p.alloc(160); if (id < 0) throw Error('full'); ids.push(id); const b = p.c[p.f(id, 2)] * 65536; const u = new Uint8Array(p.memory.buffer, b, 160 * 65536); for (let k = 0; k < u.length; k += 8) u[k] = k * 31 >> 3; }
    if (m.drop) for (const id of ids.splice(0)) { p.release(id); p.drop(id); }
    if (m.zero) new Uint8Array(p.memory.buffer, 65536, p.c[12] * 65536 - 65536 * 2).fill(0);
    postMessage(p.c[12]); }`;
  window.sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage(raw); await new Promise((r) => { sw.onmessage = r; }); window.w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), { type: 'module' }); window.ask = (m) => new Promise((r) => { w.onmessage = (e) => r(e.data); w.onerror = (e) => r('error ' + e.message); w.postMessage(m); }); await ask({ raw }); return !!P.freer(raw.memory); }));
const n = Math.round(MB / 10); await say('4 GB reserved, nothing used');
for (const [m, what] of [[{ fill: n }, 'programs of 10 MB: ' + n], [{ drop: 1 }, 'all ended'], [{ fill: n }, 'the same again'], [{ drop: 1 }, 'all ended'], [{ zero: 1 }, 'filled with zeros']]) { const r = await pg.evaluate((m) => window.ask(m), m); await say(what + ' (highest page ' + r + ')'); }
await new Promise((r) => setTimeout(r, 5000)); await say('5 s later');
await pg.evaluate(async () => { w.terminate(); sw.terminate(); w = sw = raw = null; for (let i = 0; i < 40; i++) { new ArrayBuffer(50e6); await new Promise((r) => setTimeout(r, 50)); } }); await say('the whole shared memory thrown away'); await b.close(); srv.close(); process.exit(0);
