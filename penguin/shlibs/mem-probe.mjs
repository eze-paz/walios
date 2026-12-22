import '../queue.mjs';
// node -r ./pw-159.cjs shlibs/mem-probe.mjs: which of Chromium's memory tools work headless on the Mac. A cross-origin isolated page starts
// workers (one nested) that compile and instantiate a wasm module, then: performance.measureUserAgentSpecificMemory(), a memory-infra dump
// over CDP Tracing, and Runtime.getHeapUsage on every worker target (nested ones through auto-attach). Tries Playwright's headless shell and
// the full Chromium (channel 'chromium') if it is installed.
import http from 'node:http'; import { createRequire } from 'node:module';
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
// a wasm module with N exported functions, each a little code
const mod = (n) => { const u = (x) => { const o = []; do { let b = x & 127; x >>>= 7; if (x) b |= 128; o.push(b); } while (x); return o; }, s = (id, b) => [id, ...u(b.length), ...b];
  const body = [0, 0x20, 0, 0x41, 3, 0x6c, 0x41, 7, 0x6a, 0x0b], code = []; for (let i = 0; i < n; i++) code.push(...u(body.length), ...body);
  const ex = []; for (let i = 0; i < n; i++) { const nm = [...Buffer.from('f' + i)]; ex.push(...u(nm.length), ...nm, 0, ...u(i)); }
  return Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...s(1, [1, 0x60, 1, 0x7f, 1, 0x7f]), ...s(3, [...u(n), ...Array(n).fill(0)]), ...s(7, [...u(n), ...ex]), ...s(10, [...u(n), ...code])]); };
const wasm = mod(20000);
const wk = `onmessage = async (e) => { const m = await WebAssembly.compile(e.data.w); globalThis.keep = []; for (let i = 0; i < 4; i++) keep.push(await WebAssembly.instantiate(m));
  if (e.data.nest) { const w = new Worker('/w.js'); w.postMessage({ w: e.data.w }); globalThis.kid = w; } postMessage('ok'); };`;
const page = `<script>window.R = (async () => { const w = await (await fetch('/m.wasm')).arrayBuffer(); const ws = [];
  for (let i = 0; i < 3; i++) { const x = new Worker('/w.js'); ws.push(new Promise((r) => x.onmessage = r)); x.postMessage({ w, nest: i === 0 }); window['w' + i] = x; }
  await Promise.all(ws); await new Promise((r) => setTimeout(r, 1500)); return { coi: crossOriginIsolated, mu: typeof performance.measureUserAgentSpecificMemory }; })();</script>`;
const srv = http.createServer((q, r) => { const p = q.url; if (p === '/') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/w.js') { r.writeHead(200, { ...H, 'Content-Type': 'text/javascript' }); return r.end(wk); } if (p === '/m.wasm') { r.writeHead(200, { ...H, 'Content-Type': 'application/wasm' }); return r.end(wasm); } r.writeHead(404); r.end(); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright');
for (const opt of [{}, { channel: 'chromium' }]) {
  console.log('== ' + JSON.stringify(opt)); let b;
  try { b = await pw.chromium.launch({ headless: true, ...opt, args: ['--enable-features=ForceEagerMeasureMemory', '--enable-precise-memory-info', '--remote-debugging-port=9339'] }); } catch (e) { console.log('launch: ' + e.message.split('\n')[0]); continue; }
  console.log('version ' + b.version());
  const ctx = await b.newContext(), pg = await ctx.newPage(); await pg.goto(O + '/'); console.log('page ' + JSON.stringify(await pg.evaluate(() => window.R)));
  console.log('mu ' + JSON.stringify(await pg.evaluate(async () => { try { const r = await performance.measureUserAgentSpecificMemory(); return { bytes: r.bytes, br: r.breakdown.map((e) => [e.bytes, e.types.join('+'), e.attribution.map((a) => a.scope + ':' + (a.url || '').split('/').pop()).join(',')]) }; } catch (e) { return String(e); } })));
  // memory-infra
  try { const c = await b.newBrowserCDPSession(), ev = []; c.on('Tracing.dataCollected', (m) => ev.push(...m.value)); const done = new Promise((r) => c.on('Tracing.tracingComplete', r));
    await c.send('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } }, transferMode: 'ReportEvents' });
    await new Promise((r) => setTimeout(r, 500)); const md = await c.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' }).catch((e) => ({ err: String(e) }));
    await c.send('Tracing.end'); await done; const vs = ev.filter((e) => e.ph === 'v'); console.log('infra ' + JSON.stringify(md) + ' events ' + ev.length + ' dumps ' + vs.length);
    const big = vs.reduce((m, d) => Object.keys(d.args?.dumps?.allocators || {}).length > Object.keys(m?.args?.dumps?.allocators || {}).length ? d : m, null); const a = big.args.dumps.allocators, agg = {};
    const sz = (x) => parseInt(x?.attrs?.size?.value || '0', 16); for (const [k, v] of Object.entries(a)) { const kk = k.replace(/0x[0-9a-f]+/g, '*'); agg[kk] = (agg[kk] || 0) + sz(v); }
    for (const [k, v] of Object.entries(agg).sort()) if (v > 1e6 && k.split('/').length <= 5) console.log('  ' + v + ' ' + k); console.log('  attrs of a v8 isolate: ' + JSON.stringify(Object.entries(a).filter(([k]) => /^v8\/workers\/[^/]+$/.test(k) || /wasm/.test(k)).slice(0, 6)).slice(0, 1500)); } catch (e) { console.log('infra err ' + e); }
  // workers over raw CDP (flat sessions): auto-attach from the page, and from every worker for its nested ones
  try { const v = await (await fetch('http://127.0.0.1:9339/json/version')).json(); const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const wait = new Map(), kids = []; const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (wait.has(i)) { wait.delete(i); r({ error: 'timeout' }); } }, 8000); });
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === 'Target.attachedToTarget') { kids.push([m.params.targetInfo.type, m.params.sessionId, m.sessionId || '']); send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, m.params.sessionId).then((x) => console.log('  autoattach in ' + m.params.targetInfo.type + ': ' + JSON.stringify(x.error || 'ok'))); } };
    const t = (await send('Target.getTargets')).result.targetInfos; console.log('targets ' + t.map((x) => x.type).join(' '));
    const p = t.find((x) => x.type === 'page'); const sid = (await send('Target.attachToTarget', { targetId: p.targetId, flatten: true })).result.sessionId;
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid); await new Promise((r) => setTimeout(r, 2500));
    for (const [ty, s, parent] of kids) { const h = await send('Runtime.getHeapUsage', {}, s); console.log('  ' + ty + (parent === sid ? ' (top)' : ' (nested)') + ' heap ' + JSON.stringify(h.result || h.error));
      await send('HeapProfiler.enable', {}, s); const ch = []; const on = ws.onmessage; let n = 0; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'HeapProfiler.addHeapSnapshotChunk' && m.sessionId === s) { ch.push(m.params.chunk); n++; } else on(e); };
      const r = await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, s); ws.onmessage = on; console.log('   snapshot ' + JSON.stringify(r.error || 'ok') + ' ' + ch.join('').length + ' chars'); }
    ws.close(); } catch (e) { console.log('workers err ' + e); }
  await b.close(); }
srv.close(); process.exit(0);
