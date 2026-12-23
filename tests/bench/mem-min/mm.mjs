// mm.mjs: the whole browser's memory with walios in it (macOS footprint of every browser process, MB), and where it sits.
//   PW=<playwright/index.js> node mm.mjs <idle|desk|chromium> [name]     (needs demos/coi.py on PORT, default 8797)
// idle: the terminal page after a few commands, SETTLE s later. desk: the XFCE desktop, SETTLE s after it is drawn.
// chromium: the same, then Chromium started from the dock with a page loaded, SETTLE s later.
// DETAIL=1: after the reading, the renderer's regions (vmmap), each worker's heap and buffers, the kernel's own report.
import { createRequire } from 'node:module'; import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const [mode = 'desk', name = 'run'] = process.argv.slice(2), PORT = process.env.PORT || 8797, SETTLE = +(process.env.SETTLE || 20);
const pw = createRequire(import.meta.url)(process.env.PW || os.homedir() + '/memmin/pw/node_modules/playwright/index.js'), B = process.env.BROWSER || 'chromium';
const NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|headless_shell|networking/i, U = { B: 1, KB: 1024, MB: 1048576, GB: 2 ** 30 }, mb = (x) => Math.round(x / 1048576);
const run = (c, a) => { try { return execFileSync(c, a, { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return ''; } };
// (only the browser this run started, others may be running: its processes descend from this one, but WebKit's belong to launchd, so there it goes by the build's folder)
const list = () => { const all = run('ps', ['-axo', 'pid=,ppid=,comm=']).trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], up: +m[2], name: m[3] }; });
  const up = new Map(all.map((p) => [p.id, p.up])), mine = (p) => { for (let i = p.id, n = 0; i > 1 && n < 20; i = up.get(i), n++) if (i === process.pid) return true; return B === 'webkit' && /ms-playwright\/webkit/.test(p.name); };
  return all.filter((p) => NAMES.test(p.name) && mine(p)); };
const old = new Set(list().map((p) => p.id));
const used = () => { const l = list().filter((p) => !old.has(p.id)); for (const p of l) { const m = run('footprint', ['-p', String(p.id)]).match(/Footprint: ([\d.]+) (\w?B)/); p.own = m ? m[1] * U[m[2]] : 0; } l.sort((a, b) => b.own - a.own); return { l, mb: mb(l.reduce((s, p) => s + p.own, 0)) }; };
const prof = process.env.PROF || path.join(os.homedir(), 'memmin/prof-' + B), wait = (s) => new Promise((r) => setTimeout(r, s * 1000)), t0 = Date.now(), T = () => +((Date.now() - t0) / 1000).toFixed(1);
if (process.env.FRESH) fs.rmSync(path.join(prof, 'Default/File System'), { recursive: true, force: true });   // FRESH=1: nothing unpacked yet (the downloads stay)
const c = await pw[B].launchPersistentContext(prof, { headless: true, viewport: { width: 1280, height: 800 } }), pg = c.pages()[0] || await c.newPage(), R = { name, mode };
// what is in the Chromium window's page area: the share of light pixels, and how many dark ones (text)
const look = (png) => pg.evaluate(async (b64) => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d'); c.drawImage(im, 0, 0);
  const d = c.getImageData(200, 130, 700, 370).data; let n = 0, k = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200) n++; else if (d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60) k++; } return { light: n / (d.length / 4), dark: k }; }, png.toString('base64'));
let peak = 0, on = true; const watch = (async () => { while (on) { peak = Math.max(peak, used().mb); await wait(1); } })();
pg.on('crash', () => { console.log('[page crashed]'); });
const Q = process.env.QUERY ? '&' + process.env.QUERY : '';
if (mode === 'idle') {
  await pg.goto(`http://127.0.0.1:${PORT}/demos/terminal.html?noreadme${Q}`);
  await pg.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 60000 }); await wait(3); await pg.focus('.xterm-helper-textarea');
  const text = () => pg.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].map((d) => d.textContent).join('\n'));
  const cmd = async (s, w) => { await pg.keyboard.type(s + '\n'); for (let i = 0; i < 600; i++) { if ((await text()).includes(w)) return; await wait(0.1); } throw new Error('no answer to ' + s + '\n' + await text()); };
  await cmd('ls / | wc -l; echo A$((1+1))A', 'A2A'); await cmd('python3 -c "import json,re;print(6*7*100)"', '4200'); await cmd('git --version | tr g G', 'Git version'); R.ready = T();
} else {
  await pg.goto(`http://127.0.0.1:${PORT}/demos/desktop.html?noreadme&autostart${Q}`);
  await pg.waitForFunction(() => !!(self.__desktop && self.__desktop.stats), null, { timeout: 90000 }); R.ready = T();
  if (mode === 'chromium') { await wait(12); await pg.mouse.click(664, 776); await pg.waitForFunction(() => /^Starting/.test(document.getElementById('note').textContent), null, { timeout: 90000 }); R.starting = T();
    // page: seconds from Chromium's start to its page's text on the screen
    for (const t1 = Date.now(), end = t1 + 1000 * (process.env.LOAD || 25); Date.now() < end; await wait(0.25)) if (!R.page) { const l = await look(await pg.screenshot()); if (l.light > 0.5 && l.dark > 500) { R.page = +((Date.now() - t1) / 1000).toFixed(1); if (process.env.QUICK) break; } } }
}
if (process.env.QUICK) { console.log(JSON.stringify(R)); await Promise.race([c.close(), wait(5)]); process.exit(0); }
await wait(SETTLE); R.at20 = used().mb; await wait(process.env.LONG === '0' ? 0 : 40); const u = used(); on = false; await watch; if (process.env.LOG) { await pg.getByText('Log', { exact: true }).click(); await wait(1); } if (process.env.LOG) console.log((await pg.evaluate(() => (document.getElementById('log') || {}).textContent || '')).slice(-1500)); R.mb = u.mb; R.peak = peak; R.procs = u.l.map((p) => p.name.split('/').pop().slice(0, 28) + ' ' + mb(p.own)).join(', ');
const shot = await pg.screenshot({ path: name + '.png' });
if (mode !== 'idle') R.drawn = shot.length > 60000;   // a desktop that never drew is a black PNG of a few KB: its memory reading means nothing
// Chromium: its own window must be there (the tab strip's light pixels), not only the desktop behind it.
if (mode === 'chromium') { R.window = (await look(shot)).light > 0.5; if (!R.window) R.drawn = false; }
console.log(JSON.stringify(R));
// EXP='js;;js': each evaluated in the page (k: in the kernel's worker is not reachable from here), the footprint after it
for (const x of (process.env.EXP || '').split(';;').filter(Boolean)) { const t = Date.now(); const r = await pg.evaluate(x).catch((e) => e.message); const dt = Date.now() - t; await wait(4); const y = used(); console.log(`[exp] ${x.slice(0, 90)} -> ${JSON.stringify(r)?.slice(0, 200)} in ${dt} ms: ${y.mb} MB, renderer ${mb(y.l[0].own)}`); }
if (process.env.DETAIL && B === 'chromium') {
  const id = u.l[0].id, k = { K: 1 / 1024, M: 1, G: 1024 }, v = run('vmmap', ['-w', '-interleaved', String(id)]); fs.writeFileSync(name + '.vmmap', v);
  const rows = v.split('\n').map((l) => { const r = l.match(/\[\s*([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\]/), a = l.match(/([0-9a-f]{6,})-([0-9a-f]{6,})/); return r && a && { type: l.slice(0, 24).trim(), a: parseInt(a[1], 16), virt: r[1] * k[r[2]], d: r[5] * k[r[6]] + r[7] * k[r[8]], prot: (l.match(/ ([r-][w-][x-])\//) || [])[1] }; }).filter(Boolean);
  const by = {}; for (const r of rows) { const o = (by[r.type + (r.prot === 'rwx' ? ' rwx' : '')] ||= { n: 0, d: 0 }); o.n++; o.d += r.d; }
  console.log('[regions, dirty MB (count)] ' + Object.entries(by).filter((x) => x[1].d >= 2).sort((a, b) => b[1].d - a[1].d).map(([t, o]) => `${t}=${Math.round(o.d)}(${o.n})`).join(' '));
  const hist = {}; for (const r of rows) { const s = r.type + ' ' + (r.d < 1 ? '<1' : r.d < 4 ? '1-4' : r.d < 16 ? '4-16' : r.d < 64 ? '16-64' : '64+'); const o = (hist[s] ||= { n: 0, d: 0 }); o.n++; o.d += r.d; }
  console.log('[by region size] ' + Object.entries(hist).filter((x) => x[1].d >= 8).sort((a, b) => b[1].d - a[1].d).map(([t, o]) => `${t}: ${Math.round(o.d)} (${o.n})`).join(' | '));
  if (process.env.INFRA) { const cdp = await c.newCDPSession(pg), ev = []; cdp.on('Tracing.dataCollected', (p) => ev.push(...p.value)); const done = new Promise((r) => cdp.on('Tracing.tracingComplete', r));   // Chromium's own allocator dump
    await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } } });
    await cdp.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' }); await cdp.send('Tracing.end'); await Promise.race([done, wait(20)]); const sum = {};
    for (const e of ev) { const al = e.args?.dumps?.allocators; if (!al || !Object.keys(al).some((k) => k.startsWith('v8'))) continue; for (const [k, v] of Object.entries(al)) { const z = parseInt(v.attrs?.size?.value || '0', 16), n = k.replace(/0x[0-9a-f]+/gi, 'X').replace(/\d{3,}/g, 'N').replace(/thread_\d+/g, 'T'); const o = (sum[n] ||= [0, 0]); o[0] += z; o[1]++; } }
    console.log('[infra, MB (count)] events ' + ev.length + '\n' + Object.entries(sum).filter((x) => x[1][0] > 2e6).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => '  ' + k + ' ' + (v[0] / 1048576).toFixed(1) + ' (' + v[1] + ')').join('\n')); }
  const mk = (raw) => { let i = 0; const pend = new Map(), s = { kids: new Map(), send: (method, params = {}) => new Promise((r) => { const n = ++i; pend.set(n, r); raw(JSON.stringify({ id: n, method, params })); setTimeout(r, 8000, null); }),
    on(m) { if (m.id) { pend.get(m.id)?.(m.result || null); pend.delete(m.id); } else if (m.method === 'Target.attachedToTarget') add(s.kids, m.params, (x) => s.send('Target.sendMessageToTarget', { sessionId: m.params.sessionId, message: x })); else if (m.method === 'Target.receivedMessageFromTarget') s.kids.get(m.params.sessionId)?.on(JSON.parse(m.params.message)); } }; return s; };
  const all = [], AA = { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }, add = (kids, p, raw) => { const w = mk(raw); w.info = p.targetInfo; kids.set(p.sessionId, w); all.push(w); w.send('Target.setAutoAttach', AA); };
  const cdp = await c.newCDPSession(pg), kids = new Map();
  cdp.on('Target.attachedToTarget', (p) => add(kids, p, (x) => cdp.send('Target.sendMessageToTarget', { sessionId: p.sessionId, message: x }).catch(() => {})));
  cdp.on('Target.receivedMessageFromTarget', (p) => kids.get(p.sessionId)?.on(JSON.parse(p.message)));
  await cdp.send('Target.setAutoAttach', AA); await wait(4);
  if (process.env.GC) { const K0 = all.find((w) => /wali-worker\.js/.test(w.info.url)); const say = (t) => { const x = used(); console.log('[after ' + t + '] ' + x.mb + ' MB, renderer ' + mb(x.l[0].own)); }; say('attaching');
    await K0.send('HeapProfiler.collectGarbage'); await wait(3); say('a full collection in the kernel worker'); await cdp.send('HeapProfiler.collectGarbage'); await wait(3); say('and in the page');
    await Promise.all(all.map((w) => w.send('HeapProfiler.collectGarbage'))); await wait(3); say('and in the process workers that answer'); }
  const by2 = {}; const hs = await Promise.all(all.map((w) => w.send('Runtime.getHeapUsage')));   // no answer in 8 s: blocked in a system call
  for (const [i, w] of all.entries()) { const h = hs[i]; const o = (by2[(w.info.url || '').split('/').pop().split('?')[0]] ||= { n: 0, used: 0, total: 0, ab: 0, e: 0, big: [] }); o.n++; if (!h) { o.none = (o.none || 0) + 1; continue; } o.used += h.usedSize; o.total += h.totalSize; o.ab += h.backingStorageSize || 0; o.e += h.embedderHeapUsedSize || 0; if (h.backingStorageSize > 3e6) o.big.push(mb(h.backingStorageSize)); }
  for (const [n, o] of Object.entries(by2)) console.log(`[worker] ${n}: ${o.n}${o.none ? ' (' + o.none + ' silent)' : ''}, heap ${mb(o.used)}/${mb(o.total)}, buffers ${mb(o.ab)} (${o.big.join(' ')})`);
  const K = all.find((w) => /wali-worker\.js/.test(w.info.url)); const ev = async (e) => { const r = await K.send('Runtime.evaluate', { expression: e, returnByValue: true }); return r?.result?.value ?? JSON.stringify(r?.exceptionDetails || r).slice(0, 400); };
  // SNAP=1: a heap snapshot of the kernel, and what holds each WebAssembly.Memory in it
  if (K && process.env.SNAP) { let js = ''; const on0 = K.on; K.on = (m) => { if (m.method === 'HeapProfiler.addHeapSnapshotChunk') js += m.params.chunk; else on0(m); };
    await K.send('HeapProfiler.enable'); K.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); let n = -1; while (js.length !== n || !n) { n = js.length; await wait(4); } K.on = on0;
    const H = JSON.parse(js), M = H.snapshot.meta, nf = M.node_fields.length, ef = M.edge_fields.length, NT = M.node_types[0], ET = M.edge_types[0], N = H.nodes, E = H.edges, S = H.strings, cnt = N.length / nf, iEC = M.node_fields.indexOf('edge_count'), who = Array.from({ length: cnt }, () => []);
    for (let i = 0, e = 0; i < cnt; i++) for (let k = 0; k < N[i * nf + iEC]; k++, e += ef) { const t = ET[E[e]]; if (t !== 'weak') who[E[e + 2] / nf].push([i, t === 'element' || t === 'hidden' ? '[' + E[e + 1] + ']' : S[E[e + 1]]]); }
    const nm = (i) => S[N[i * nf + 1]].slice(0, 40), paths = {}, dist = new Int32Array(cnt).fill(-1), q = [0]; dist[0] = 0; const kids = Array.from({ length: cnt }, () => []); who.forEach((w, i) => w.forEach(([f]) => kids[f].push(i))); for (let h = 0; h < q.length; h++) for (const x of kids[q[h]]) if (dist[x] < 0) { dist[x] = dist[q[h]] + 1; q.push(x); }
    for (let i = 0; i < cnt; i++) if (nm(i) === 'WebAssembly.Memory' || nm(i) === 'Memory') { const p = []; let x = i; for (let d = 0; d < 14 && x; d++) { const w = who[x].filter((y) => dist[y[0]] >= 0).sort((a, b) => dist[a[0]] - dist[b[0]])[0]; if (!w) break; p.push(nm(w[0]) + '.' + w[1].slice(0, 30)); x = w[0]; } const k = p.join(' < ').replace(/\d{2,}/g, 'N'); paths[k] = (paths[k] || 0) + 1; }
    for (const [k, n2] of Object.entries(paths).sort((a, b) => b[1] - a[1])) console.log('[held] ' + n2 + ' x ' + k); }
  if (K) { console.log(await ev('memStatText()'));
    // every buffer alive in the kernel's worker, biggest first
    for (const T of ['ArrayBuffer', 'SharedArrayBuffer', 'WebAssembly.Memory', 'WebAssembly.Module']) { const p = await K.send('Runtime.evaluate', { expression: T + '.prototype' }), q = await K.send('Runtime.queryObjects', { prototypeObjectId: p?.result?.objectId, objectGroup: 'q' });
      const r = q && await K.send('Runtime.callFunctionOn', { objectId: q.objects.objectId, returnByValue: true, functionDeclaration: 'function () { const z = this.map((b) => b.byteLength ?? (b.buffer ? b.buffer.byteLength : 0)).sort((x, y) => y - x); return this.length + ", " + Math.round(z.reduce((n, x) => n + x, 0) / 1048576) + " MB: " + z.slice(0, 60).map((x) => (x / 1048576).toFixed(1)).join(" "); }' });
      console.log('[' + T + '] ' + (r?.result?.value ?? JSON.stringify(r || q))); await K.send('Runtime.releaseObjectGroup', { objectGroup: 'q' }); }
    // each process: its memory's length, the pages of it that hold anything (reading a page brings it into RAM, so this comes last)
    console.log(await ev(`[...procs.values()].map((P) => { let n = 0, z = 0; try { const b = new Int32Array(P.memory.buffer); z = b.byteLength; for (let p = 0; p + 4096 <= b.length; p += 4096) for (let i = p; i < p + 4096; i++) if (b[i]) { n++; break; } } catch (_) {} return P.pid + ' ' + String(P.modKey || (P.argv || [])[0]).slice(-40) + ' threads ' + (P._threads ? P._threads.length : 0) + ' len ' + (z >> 20) + ' nonzero ' + (n >> 6); }).join('\\n')`)); }
}
await c.close(); process.exit(0);
