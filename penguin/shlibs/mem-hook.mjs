// HOOK for run-chrome.mjs (t-shlibs-desktop.sh with MEM=1): as size-hook.mjs, and the whole browser's memory once the desktop has
// settled: every process under this node process (the browser and its helpers), summed. macOS: resident memory (ps rss) and the
// physical footprint (footprint, what Activity Monitor shows as Memory). Prints
//   @m browser <n> processes, rss <bytes>, footprint <bytes>   and one @mp line per process.
// The guest (shlibs/desktop-guest.sh) prints "settled" while the desktop still runs; the sample is taken then.
import { execFileSync } from 'node:child_process'; import fs from 'node:fs';
export { init } from './size-hook.mjs';
const raw = new Map();   // footprint's full output per pid: its categories (malloc, JIT, IOSurface, the shared memory...)
let heaps = null, infra = null;
// Chromium: its own memory dump (memory-infra trace, detailed dumps) of the renderer: bytes per allocator, V8 per isolate
async function memInfra(pg) {
  if (!b.startTracing) return null;
  try { const c = await b.newBrowserCDPSession(), ev = []; c.on('Tracing.dataCollected', (m) => ev.push(...m.value)); const done = new Promise((r) => c.on('Tracing.tracingComplete', r));
    await c.send('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], memoryDumpConfig: { triggers: [] } }, transferMode: 'ReportEvents' });
    const md = await c.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' }).catch((e) => ({ err: String(e) })); await c.send('Tracing.end'); await done; console.log('@mi dump ' + JSON.stringify(md));
    const vs = ev.filter((e) => e.ph === 'v'); let dumps = vs.filter((e) => e.args?.dumps?.level_of_detail === 'detailed'); if (!dumps.length) dumps = vs; console.log('@mi ' + ev.length + ' events, ' + vs.length + ' dumps, ' + dumps.length + ' used'); const by = new Map();
    for (const d of dumps) by.set(d.pid, d);   // the last detailed dump per process
    const out = []; for (const [pid, d] of by) { const a = d.args.dumps.allocators || {}; const sz = (x) => parseInt(x?.attrs?.size?.value || '0', 16);
      const top = {}; for (const [k, v] of Object.entries(a)) { const depth = k.split('/').length; if (depth === 1 || /^v8\/(main|workers)\/[^/]+$|^v8\/[^/]+\/(heap|wasm|malloc|zone)/.test(k) || /^partition_alloc\/partitions\/[^/]+$/.test(k) || /^malloc\/partitions\/[^/]+$/.test(k)) top[k.replace(/0x[0-9a-f]+/g, '*')] = (top[k.replace(/0x[0-9a-f]+/g, '*')] || 0) + sz(v); }
      out.push([pid, top]); } return out; } catch (e) { console.log('@mi err ' + e); return null; } }
// Chromium: the JS heap of the page and of every worker (DevTools protocol, Runtime.getHeapUsage; it answers while a worker waits)
async function workerHeaps() {
  try { const v = await (await fetch('http://127.0.0.1:9339/json/version')).json(); const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const wait = new Map(); const kids = []; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === 'Target.attachedToTarget') { kids.push([m.params.targetInfo.type, m.params.sessionId]); send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, m.params.sessionId); } };
    const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (wait.has(i)) { wait.delete(i); r({ error: 'timeout' }); } }, 5000); });
    const t = (await send('Target.getTargets')).result?.targetInfos || []; const out = [];
    for (const x of t.filter((x) => /worker|page/.test(x.type))) { const a = await send('Target.attachToTarget', { targetId: x.targetId, flatten: true }); const sid = a.result?.sessionId; if (!sid) continue;
      if (x.type === 'page') { await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid); await new Promise((r) => setTimeout(r, 1500)); }
      const h = await send('Runtime.getHeapUsage', {}, sid); out.push([x.type, h.result ? h.result.usedSize : -1, h.result ? h.result.totalSize : -1, h.result?.embedderHeapUsedSize ?? 0, h.result?.backingStorageSize ?? 0]); }
    for (let n = -1, k = 0; n !== kids.length && k < 10; k++) { n = kids.length; await new Promise((r) => setTimeout(r, 1500)); }
    for (const [ty, sid] of kids) { const h = await send('Runtime.getHeapUsage', {}, sid); out.push(['sub-' + ty, h.result ? h.result.usedSize : -1, h.result ? h.result.totalSize : -1, h.result?.embedderHeapUsedSize ?? 0, h.result?.backingStorageSize ?? 0]); }
    ws.close(); return out; } catch (e) { return [['err ' + e, 0, 0, 0, 0]]; } }
let uasm = null;   // Chromium's own split of the page's memory (JS heaps of the page and each worker, wasm), taken with the sample
let b = null, timer = null, sample = null, busy = false, polls = 0, seen = 0, err = '', last = null, lastAt = 0;   // last: a sample every 2 s, for a page whose output the poll cannot read (Firefox gave stale output)
const kids = () => {   // pid -> [ppid, rss KB, command] of everything under this process
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/));
  const by = new Map(rows.map(([p, pp, r, ...c]) => [+p, [+pp, +r, c.join(' ')]])), out = [];
  const under = (p) => { for (let q = by.get(p)?.[0]; q; q = by.get(q)?.[0]) if (q === process.pid) return true; return false; };
  // WebKit on macOS starts its web content and networking processes through XPC (their parent is launchd): those of Playwright's WebKit build
  // count too (the queue runs one test at a time)
  const wk = (c) => process.env.BROWSER === 'webkit' && /ms-playwright\/webkit|WebKit\.framework|com\.apple\.WebKit\./.test(c) && /playwright/i.test(c);
  for (const [p, v] of by) if (under(p) || wk(v[2])) out.push([p, ...v]); return out; };
const footprint = (pids) => {   // bytes per pid, from macOS footprint (no root needed for one's own processes)
  const r = new Map(); for (const p of pids) { try { const o = execFileSync('footprint', ['-p', String(p)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); raw.set(p, o);
    const m = o.match(/Footprint:\s*([\d.]+)\s*([KMG]?B)/i); if (m) r.set(p, Math.round(+m[1] * { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[m[2].toUpperCase()])); } catch {} } return r; };
function take() {
  if (process.platform !== 'darwin') return { note: 'not macOS (' + process.platform + '): no sample' };
  const k = kids().filter(([, , , c]) => !/(^|\/)(ps|footprint)( |$)/.test(c)), f = footprint(k.map(([p]) => p));
  return { n: k.length, rss: k.reduce((s, [, , r]) => s + r * 1024, 0), fp: [...f.values()].reduce((s, x) => s + x, 0), procs: k.map(([p, , r, c]) => [p, r * 1024, f.get(p) ?? -1, c]), raw: new Map(raw) };
}
export async function launch(kind) {
  const prof = process.env.BROWSER === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-');
  if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
  const args = process.env.BROWSER === 'chromium' || !process.env.BROWSER ? { args: ['--enable-features=ForceEagerMeasureMemory', '--enable-precise-memory-info', '--remote-debugging-port=9339', ...(process.env.JSFLAGS ? ['--js-flags=' + process.env.JSFLAGS] : [])] } : {};   // performance.measureUserAgentSpecificMemory() without waiting for a GC
  b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true, ...args });
  let hooked = null; const page = () => { const ps = b.pages ? b.pages() : b.contexts().flatMap((c) => c.pages()); return ps.find((p) => /linux\.html/.test(p.url())); };   // WebKit's persistent context has a blank page first
  timer = setInterval(async () => { if (sample || busy) return; busy = true; try { const pg = page(); polls++; if (!pg) return;
    if (hooked !== pg) { hooked = pg; pg.on('console', (m) => { if (!sample && /settled after/.test(m.text())) { sample = take(); clearInterval(timer); heaps = workerHeaps(); infra = memInfra(pg); uasm = pg.evaluate(async () => { try { const r = await performance.measureUserAgentSpecificMemory(); const by = {}; for (const e of r.breakdown) { const k = (e.types || []).join('+') + ' ' + (e.attribution || []).map((a) => a.scope + (a.url ? ':' + a.url.split('/').pop().slice(0, 30) : '')).join(','); by[k] = (by[k] || 0) + e.bytes; } return { total: r.bytes, by }; } catch (e) { return { err: String(e) }; } }).catch((e) => ({ err: String(e) })); } }); }   // MIRROR=1: the guest's output as console events
    const out = await pg.evaluate(() => window.__out || '').catch((e) => { err = 'evaluate: ' + e.message.split('\n')[0]; return ''; }); seen = out.length;
    if (/settled after/.test(out)) { sample = take(); clearInterval(timer); } else if (Date.now() - lastAt > 2000) { last = take(); lastAt = Date.now(); } } catch (e) { err = e.message.split('\n')[0]; } finally { busy = false; } }, 500);
  return b;
}
export async function after() {
  clearInterval(timer); if (!sample && last) { sample = last; console.log('@m (the last sample before the end: "settled" not seen in ' + seen + ' bytes of output; the desktop still runs then)'); }
  if (!sample) { console.log('@m no sample: ' + polls + ' polls, ' + seen + ' bytes of output seen' + (err ? ', ' + err : '')); return; }
  if (sample.note) { console.log('@m ' + sample.note); return; }
  console.log('@m browser ' + sample.n + ' processes, rss ' + sample.rss + ' bytes, footprint ' + sample.fp + ' bytes');
  for (const [p, r, f, c] of sample.procs.sort((x, y) => y[1] - x[1])) console.log('@mp ' + p + ' rss ' + r + ' footprint ' + f + ' ' + c.split(' ')[0].split('/').pop().slice(0, 60));
  if (infra) { const r = await infra; if (r) for (const [pid, top] of r) { const tot = Object.values(top).reduce((a, x) => a + x, 0); if (tot < 50e6) { console.log('@mi pid ' + pid + ' total ' + tot); continue; } console.log('@mi pid ' + pid); for (const [k, v] of Object.entries(top).sort((x, y) => y[1] - x[1]).slice(0, 25)) if (v > 2e6) console.log('@mi ' + v + ' ' + k); } }
  if (heaps) { const h = await heaps; const sum = (i, f) => h.filter(f).reduce((a, x) => a + x[i], 0); const w = (x) => x[0] !== 'page';
    console.log('@mh ' + h.filter(w).length + ' workers: JS heap used ' + sum(1, w) + ' total ' + sum(2, w) + ' backing ' + sum(4, w) + '; page used ' + sum(1, (x) => !w(x)) + ' total ' + sum(2, (x) => !w(x)));
    for (const x of h.sort((a, b) => b[2] - a[2]).slice(0, 5)) console.log('@mh ' + x.join(' ')); }
  if (uasm) { const u = await uasm; if (u.err) console.log('@mu ' + u.err); else { console.log('@mu total ' + u.total); const agg = {}; for (const [k, v] of Object.entries(u.by)) { const kk = k.replace(/[0-9a-f-]{20,}/g, '*'); agg[kk] = (agg[kk] || 0) + v; } for (const [k, v] of Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log('@mu ' + v + ' ' + k); } }
  const big = sample.procs[0]; if (big && sample.raw?.get(big[0])) for (const l of sample.raw.get(big[0]).split('\n').filter((x) => /\S/.test(x)).slice(0, 40)) console.log('@mf ' + l);
}
