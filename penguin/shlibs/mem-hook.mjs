// HOOK for run-chrome.mjs (t-shlibs-desktop.sh with MEM=1): as size-hook.mjs, and the whole browser's memory once the desktop has
// settled: every process under this node process (the browser and its helpers), summed. macOS: resident memory (ps rss) and the
// physical footprint (footprint, what Activity Monitor shows as Memory). Prints
//   @m browser <n> processes, rss <bytes>, footprint <bytes>   and one @mp line per process.
// The guest (shlibs/desktop-guest.sh) prints "settled" while the desktop still runs; the sample is taken then.
import { execFileSync } from 'node:child_process'; import fs from 'node:fs';
export { init } from './size-hook.mjs';
const raw = new Map();   // footprint's full output per pid: its categories (malloc, JIT, IOSurface, the shared memory...)
let heaps = null, infra = null; const gcl = [];   // GCTRACE: the browser's output lines (Playwright's pw:browser debug log, taken off stderr)
if (process.env.GCTRACE) { process.env.DEBUG = 'pw:browser'; const w = process.stderr.write.bind(process.stderr);
  process.stderr.write = (c, ...a) => { const t = String(c); if (/pw:browser/.test(t)) { if (gcl.length < 3e6) gcl.push(t); return true; } return w(c, ...a); }; }
// Chromium: its own memory dump (memory-infra trace, a deterministic detailed dump) of every process: bytes per allocator (malloc,
// partition_alloc, v8 with each worker isolate's spaces, blink_gc...). Without deterministic: true the renderer's dump fails.
async function memInfra() {
  if (!b.newBrowserCDPSession) return null;
  try { const c = await b.newBrowserCDPSession(), ev = []; c.on('Tracing.dataCollected', (m) => ev.push(...m.value)); const done = new Promise((r) => c.on('Tracing.tracingComplete', r));
    await c.send('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } }, transferMode: 'ReportEvents' });
    await new Promise((r) => setTimeout(r, 500)); const md = await c.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' }).catch((e) => ({ err: String(e) })); await c.send('Tracing.end'); await done;
    const by = new Map(); for (const d of ev.filter((e) => e.ph === 'v' && e.args?.dumps?.allocators)) if (Object.keys(d.args.dumps.allocators).length > Object.keys(by.get(d.pid)?.args.dumps.allocators || {}).length) by.set(d.pid, d);
    const sz = (x) => parseInt(x?.attrs?.size?.value || '0', 16), out = [];
    for (const [pid, d] of by) { const agg = {}, iso = {}; for (const [k, v] of Object.entries(d.args.dumps.allocators)) { const kk = k.replace(/isolate_0x[0-9a-f]+/g, 'isolate_*').replace(/0x[0-9a-f]+/g, '*'); if (kk.split('/').length <= 4) agg[kk] = (agg[kk] || 0) + sz(v);
        const m = k.match(/^v8\/(main|workers)\/heap\/[^/]+\/(isolate_0x[0-9a-f]+)$/); if (m) iso[m[2]] = (iso[m[2]] || 0) + sz(v); }
      out.push([pid, agg, Object.values(iso).sort((x, y) => y - x)]); } return { md, out }; } catch (e) { console.log('@mi err ' + e); return null; } }
// Chromium: the JS heap of the page and of every worker, nested ones included (DevTools protocol over the browser's debugging port: the page
// session auto-attaches its workers, each worker session its own). SNAP=n: a heap snapshot of the n biggest workers, summed by object kind.
async function workerHeaps() {
  try { const v = await (await fetch('http://127.0.0.1:9339/json/version')).json(); const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const wait = new Map(), kids = [], chunks = new Map();
    const send = (method, params = {}, sessionId, tmo = 8000) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (wait.has(i)) { wait.delete(i); r({ error: 'timeout' }); } }, tmo); });
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); }
      else if (m.method === 'HeapProfiler.addHeapSnapshotChunk') chunks.get(m.sessionId)?.push(m.params.chunk);
      else if (m.method === 'Target.attachedToTarget') { kids.push([m.params.targetInfo.type, m.params.sessionId, m.params.targetInfo.targetId]); send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, m.params.sessionId); } };
    const p = (await send('Target.getTargets')).result.targetInfos.find((x) => x.type === 'page' && /linux\.html/.test(x.url)); const sid = (await send('Target.attachToTarget', { targetId: p.targetId, flatten: true })).result.sessionId;
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid);
    for (let n = -1, k = 0; n !== kids.length && k < 10; k++) { n = kids.length; await new Promise((r) => setTimeout(r, 1500)); }
    const tg = (await send('Target.getTargets')).result.targetInfos, seenT = new Set(kids.map((k) => k[2]));
    console.log('@mh targets: ' + tg.filter((x) => x.type === 'worker').length + ' workers listed, ' + kids.length + ' auto-attached');
    for (const x of tg.filter((x) => x.type === 'worker' && !seenT.has(x.targetId))) { const a = await send('Target.attachToTarget', { targetId: x.targetId, flatten: true }); if (a.result) kids.push(['worker', a.result.sessionId, x.targetId]); }
    const out = []; for (const [ty, s] of [['page', sid], ...kids]) { const h = (await send('Runtime.getHeapUsage', {}, s)).result; out.push({ ty, s, used: h ? h.usedSize : -1, total: h ? h.totalSize : -1, emb: h?.embedderHeapUsedSize ?? 0, back: h?.backingStorageSize ?? 0 }); }
    const snaps = []; for (const w of out.filter((x) => x.ty !== 'page').sort((x, y) => y.total - x.total).slice(0, +(process.env.SNAP || 0))) {
      chunks.set(w.s, []); await send('HeapProfiler.enable', {}, w.s); const r = await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, w.s, 60000); const j = chunks.get(w.s).join(''); chunks.delete(w.s);
      if (r.error) { snaps.push({ total: w.total, err: JSON.stringify(r.error) }); continue; }
      const sn = JSON.parse(j), f = sn.snapshot.meta.node_fields, nt = sn.snapshot.meta.node_types[0], N = f.length, ti = f.indexOf('type'), ni = f.indexOf('name'), si = f.indexOf('self_size'), agg = {};
      for (let i = 0; i < sn.nodes.length; i += N) { const t = nt[sn.nodes[i + ti]], nm = t === 'string' || t === 'concatenated string' || t === 'sliced string' ? '' : sn.strings[sn.nodes[i + ni]].slice(0, 40), k = t + ' ' + nm; agg[k] = (agg[k] || 0) + sn.nodes[i + si]; }
      snaps.push({ total: w.total, top: Object.entries(agg).sort((x, y) => y[1] - x[1]).slice(0, 20) }); }
    ws.close(); return { out, snaps }; } catch (e) { return { out: [], snaps: [], err: String(e) }; } }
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
  // GCTRACE=1: V8 prints every isolate's spaces at each garbage collection (the renderer's stdout, through Playwright's logger): the only
  // per-worker numbers when the workers never return to their event loop (they then answer neither the memory dump nor the DevTools protocol)
  const jf = [process.env.JSFLAGS, process.env.GCTRACE ? '--trace-gc --trace-gc-verbose' : ''].filter(Boolean).join(' ');
  const args = process.env.BROWSER === 'chromium' || !process.env.BROWSER ? { args: ['--enable-precise-memory-info', '--remote-debugging-port=9339', ...(jf ? ['--js-flags=' + jf] : [])],
  } : {};
  b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true, ...args });
  let hooked = null; const page = () => { const ps = b.pages ? b.pages() : b.contexts().flatMap((c) => c.pages()); return ps.find((p) => /linux\.html/.test(p.url())); };   // WebKit's persistent context has a blank page first
  timer = setInterval(async () => { if (sample || busy) return; busy = true; try { const pg = page(); polls++; if (!pg) return;
    if (hooked !== pg) { hooked = pg; pg.on('console', (m) => { if (!sample && /settled after/.test(m.text())) { sample = take(); clearInterval(timer); infra = memInfra(); heaps = infra.then(() => workerHeaps()); } }); }   // MIRROR=1: the guest's output as console events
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
  if (infra) { const r = await infra; if (r) { console.log('@mi dump ' + JSON.stringify(r.md)); for (const [pid, agg, iso] of r.out) { const tot = (agg.malloc || 0) + (agg.partition_alloc || 0) + (agg.v8 || 0) + (agg.blink_gc || 0); if (tot < 50e6) { console.log('@mi pid ' + pid + ' malloc+partition_alloc+v8+blink_gc ' + tot); continue; }
    console.log('@mi pid ' + pid + ' malloc+partition_alloc+v8+blink_gc ' + tot); for (const [k, v] of Object.entries(agg).sort()) if (v > 4e6) console.log('@mi ' + v + ' ' + k);
    if (iso.length) console.log('@mi ' + iso.length + ' worker isolates, V8 heap ' + iso.reduce((a, x) => a + x, 0) + ' bytes; biggest ' + iso.slice(0, 8).join(' ') + '; smallest ' + iso.slice(-3).join(' ')); } } }
  if (heaps) { const { out: h, snaps, err: he } = await heaps; if (he) console.log('@mh err ' + he); const w = h.filter((x) => x.ty !== 'page'), pg = h.filter((x) => x.ty === 'page'), sum = (a, k) => a.reduce((s, x) => s + Math.max(0, x[k]), 0);
    console.log('@mh ' + w.length + ' workers (' + w.filter((x) => x.used < 0).length + ' did not answer): JS heap used ' + sum(w, 'used') + ' total ' + sum(w, 'total') + ' embedder ' + sum(w, 'emb') + '; page used ' + sum(pg, 'used') + ' total ' + sum(pg, 'total'));
    console.log('@mh per worker (total): ' + w.map((x) => x.total).sort((a, b) => b - a).join(' '));
    for (const sn of snaps) { console.log('@ms worker heap ' + sn.total + (sn.err ? ' snapshot failed ' + sn.err : '')); for (const [k, v] of sn.top || []) console.log('@ms ' + v + ' ' + k); } }
  if (gcl.length) { const last = new Map(), sp = /\[(\d+):(0x[0-9a-f]+)\]\s+(?:[\d.]+ ms: )?([A-Za-z -]+?),\s+used:\s*(\d+) KB.*?committed:\s*(\d+) KB/, ex = /\[(\d+):(0x[0-9a-f]+)\]\s+(?:[\d.]+ ms: )?(External memory reported|Backing store memory|External memory global):?\s*(\d+) KB/;
    let n = 0; for (const l of gcl) for (const x of l.split('\n')) { let m = x.match(sp); if (m) { n++; (last.get(m[2]) || last.set(m[2], {}).get(m[2]))[m[3].trim()] = [+m[4] * 1024, +m[5] * 1024]; continue; } m = x.match(ex); if (m) (last.get(m[2]) || last.set(m[2], {}).get(m[2]))[m[3]] = [+m[4] * 1024, +m[4] * 1024]; }
    console.log('@mg ' + gcl.length + ' output lines, ' + n + ' space lines, ' + last.size + ' isolates (their last garbage collection)'); const tot = {}; for (const v of last.values()) for (const [k, [u, c]] of Object.entries(v)) { tot[k] ||= [0, 0]; tot[k][0] += u; tot[k][1] += c; }
    for (const [k, [u, c]] of Object.entries(tot)) console.log('@mg ' + k + ': used ' + u + ', committed ' + c);
    console.log('@mg per isolate, all spaces committed: ' + [...last.values()].map((v) => v['All spaces']?.[1] || 0).sort((a, b) => b - a).join(' '));
    if (!n) for (const l of gcl.slice(0, 15)) console.log('@mg? ' + l.slice(0, 200)); }
  const big = sample.procs[0]; if (big && sample.raw?.get(big[0])) for (const l of sample.raw.get(big[0]).split('\n').filter((x) => /\S/.test(x)).slice(0, 40)) console.log('@mf ' + l);
}
