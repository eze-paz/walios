// allocation profile of the kernel worker (sampling heap profiler, objects already collected included)
// node prof.mjs <kernel dir> <body.js>   env BROWSER_EXE, CAP
import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
process.env.RIG_SERVER_DIR = 'C:/w/pool-tools/srv';
const { startRig } = await import(new URL('../../tests/lib/_rig-img.mjs', import.meta.url).href);
const KDIR = process.argv[2], BODY = fs.readFileSync(process.argv[3], 'utf8');
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
const PROD = 'C:/w/bench-ri/prod'; const PH = [];
const AUTO = `<!doctype html><meta charset="utf-8"><script>
(async () => { const sl = (ms) => new Promise((r) => setTimeout(r, ms));
  const ph = async (s, w) => { await fetch('/phase/' + encodeURIComponent(s)); await sl(w === undefined ? 6000 : w); };
  const note = (s) => fetch('/phase/' + encodeURIComponent('# ' + s));
  const load = (u) => new Promise((res, rej) => { const e = document.createElement('script'); e.src = u; e.onload = res; e.onerror = rej; document.head.appendChild(e); });
  ${BODY}
  await ph('end', 0); })().catch((e) => fetch('/phase/err ' + encodeURIComponent(String(e && e.stack || e)).slice(0, 300)));</script>`;
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('phase/')) { PH.push(rel.slice(6)); res.writeHead(200, h); res.end('ok'); return true; }
  if (rel === 'auto.html') { res.writeHead(200, { ...h, 'content-type': 'text/html' }); res.end(AUTO); return true; }
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7).split('?')[0]);
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel.split('?')[0]);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: KDIR }, route, wisp: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'nodt-')); const port = 9400 + Math.floor(Math.random() * 400);
const ch = spawn(process.env.BROWSER_EXE, ['--headless=new', `--user-data-dir=${ud}`, '--no-first-run', '--no-proxy-server', '--no-sandbox', '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=' + port, 'about:blank'], { stdio: 'ignore' });
let ws, id = 0; const pend = new Map(); let ksess = null;
const send = (method, params, sessionId) => new Promise((res, rej) => { const i = ++id; pend.set(i, [res, rej]); ws.send(JSON.stringify({ id: i, method, params: params || {}, ...(sessionId ? { sessionId } : {}) })); });
try {
  let ver = null; for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch (_) { await sl(200); } }
  ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data);
    if (m.id) { const p = pend.get(m.id); pend.delete(m.id); if (p) (m.error ? p[1](new Error(m.error.message)) : p[0](m.result)); return; }
    if (m.method === 'Target.attachedToTarget') { const s = m.params.sessionId, t = m.params.targetInfo;
      (async () => { try {
        if (t.type === 'worker' && /wali-worker\.js/.test(t.url) && !ksess) { ksess = s; await send('HeapProfiler.enable', {}, s);
          await send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true }, s); console.log('sampling ' + t.url.split('/').pop()); }
      } catch (e) { console.log('attach err ' + e.message); } finally { send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {}); } })(); } };
  const { targetInfos } = await send('Target.getTargets'); const page = targetInfos.find((t) => t.type === 'page');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  await send('Page.navigate', { url: rig.base + '/auto.html' }, sessionId);
  const t0 = Date.now(); let reset = false;
  for (;;) { if (Date.now() - t0 > +(process.env.CAP || 100000)) { console.log('CAP'); break; }
    const p = PH.shift(); if (!p) { await sl(100); continue; } let d = p; try { d = decodeURIComponent(d); } catch (_) {}
    if (d.startsWith('# ')) { console.log('   ' + d.slice(0, 300)); continue; }
    if (d === 'measure' && ksess && !reset) { reset = true; await send('HeapProfiler.stopSampling', {}, ksess); await send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true }, ksess); console.log('-- measuring'); }
    if (d === 'end' || d.startsWith('err')) { console.log(d); break; } }
  if (ksess) { const { profile } = await send('HeapProfiler.stopSampling', {}, ksess);
    const agg = new Map(); let total = 0;
    const walk = (n, parent) => { const cf = n.callFrame, k = (cf.functionName || '(anon)') + ':' + (cf.lineNumber + 1);
      if (n.selfSize) { total += n.selfSize; const e = agg.get(k) || { self: 0, by: new Map() }; e.self += n.selfSize; e.by.set(parent, (e.by.get(parent) || 0) + n.selfSize); agg.set(k, e); }
      for (const c of n.children || []) walk(c, k); };
    walk(profile.head, '');
    console.log('total sampled MB ' + (total / 1048576).toFixed(1));
    for (const [k, e] of [...agg].sort((a, b) => b[1].self - a[1].self).slice(0, +(process.env.TOP || 28))) {
      const by = [...e.by].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p, n]) => p + ' ' + (n / 1048576).toFixed(1)).join(', ');
      console.log((e.self / 1048576).toFixed(1).padStart(7) + '  ' + k.padEnd(34) + ' <- ' + by); }
  } else console.log('no kernel worker session');
} finally { try { ws && ws.close(); } catch (_) {} try { ch.kill(); } catch (_) {} await rig.close(); await sl(1200); try { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (_) {} }
