// mm.mjs: the whole browser's memory with walios in it (macOS footprint of every browser process, MB), and where it sits.
//   PW=<playwright/index.js> node mm.mjs <idle|desk|chromium> [name]     (needs demos/coi.py on PORT, default 8797)
// idle: the terminal page after a few commands, SETTLE s later. desk: the XFCE desktop, SETTLE s after it is drawn.
// chromium: the same, then Chromium started from the dock with a page loaded, SETTLE s later.
// DETAIL=1: after the reading, the renderer's regions (vmmap), each worker's heap and buffers, the kernel's own report.
import { createRequire } from 'node:module'; import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const [mode = 'desk', name = 'run'] = process.argv.slice(2), PORT = process.env.PORT || 8797, SETTLE = +(process.env.SETTLE || 20);
const pw = createRequire(import.meta.url)(process.env.PW || os.homedir() + '/penguin/pw/node_modules/playwright/index.js'), B = process.env.BROWSER || 'chromium';
const NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|headless_shell|networking/i, U = { B: 1, KB: 1024, MB: 1048576, GB: 2 ** 30 }, mb = (x) => Math.round(x / 1048576);
const run = (c, a) => { try { return execFileSync(c, a, { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return ''; } };
const list = () => run('ps', ['-axo', 'pid=,comm=']).trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(.*)/); return { id: +m[1], name: m[2] }; }).filter((p) => NAMES.test(p.name));
const old = new Set(list().map((p) => p.id));
const used = () => { const l = list().filter((p) => !old.has(p.id)); for (const p of l) { const m = run('footprint', ['-p', String(p.id)]).match(/Footprint: ([\d.]+) (\w?B)/); p.own = m ? m[1] * U[m[2]] : 0; } l.sort((a, b) => b.own - a.own); return { l, mb: mb(l.reduce((s, p) => s + p.own, 0)) }; };
const prof = process.env.PROF || path.join(os.homedir(), 'memmin/prof-' + B), wait = (s) => new Promise((r) => setTimeout(r, s * 1000)), t0 = Date.now(), T = () => +((Date.now() - t0) / 1000).toFixed(1);
if (process.env.FRESH) fs.rmSync(path.join(prof, 'Default/File System'), { recursive: true, force: true });   // FRESH=1: nothing unpacked yet (the downloads stay)
const c = await pw[B].launchPersistentContext(prof, { headless: true, viewport: { width: 1280, height: 800 } }), pg = c.pages()[0] || await c.newPage(), R = { name, mode };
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
  if (mode === 'chromium') { await wait(12); await pg.mouse.click(664, 776); await pg.waitForFunction(() => /^Starting/.test(document.getElementById('note').textContent), null, { timeout: 90000 }); R.starting = T(); await wait(+(process.env.LOAD || 25)); }
}
await wait(SETTLE); const u = used(); on = false; await watch; if (process.env.LOG) { await pg.getByText('Log', { exact: true }).click(); await wait(1); } if (process.env.LOG) console.log((await pg.evaluate(() => (document.getElementById('log') || {}).textContent || '')).slice(-1500)); R.mb = u.mb; R.peak = peak; R.procs = u.l.map((p) => p.name.split('/').pop().slice(0, 28) + ' ' + mb(p.own)).join(', ');
const shot = await pg.screenshot({ path: name + '.png' });
if (mode !== 'idle') R.drawn = shot.length > 60000;   // a desktop that never drew is a black PNG of a few KB: its memory reading means nothing
console.log(JSON.stringify(R));
if (process.env.DETAIL && B === 'chromium') {
  const id = u.l[0].id, k = { K: 1 / 1024, M: 1, G: 1024 }, v = run('vmmap', ['-w', '-interleaved', String(id)]); fs.writeFileSync(name + '.vmmap', v);
  const rows = v.split('\n').map((l) => { const r = l.match(/\[\s*([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\]/), a = l.match(/([0-9a-f]{6,})-([0-9a-f]{6,})/); return r && a && { type: l.slice(0, 24).trim(), a: parseInt(a[1], 16), virt: r[1] * k[r[2]], d: r[5] * k[r[6]] + r[7] * k[r[8]], prot: (l.match(/ ([r-][w-][x-])\//) || [])[1] }; }).filter(Boolean);
  const by = {}; for (const r of rows) { const o = (by[r.type + (r.prot === 'rwx' ? ' rwx' : '')] ||= { n: 0, d: 0 }); o.n++; o.d += r.d; }
  console.log('[regions, dirty MB (count)] ' + Object.entries(by).filter((x) => x[1].d >= 2).sort((a, b) => b[1].d - a[1].d).map(([t, o]) => `${t}=${Math.round(o.d)}(${o.n})`).join(' '));
  const hist = {}; for (const r of rows) { const s = r.type + ' ' + (r.d < 1 ? '<1' : r.d < 4 ? '1-4' : r.d < 16 ? '4-16' : r.d < 64 ? '16-64' : '64+'); const o = (hist[s] ||= { n: 0, d: 0 }); o.n++; o.d += r.d; }
  console.log('[by region size] ' + Object.entries(hist).filter((x) => x[1].d >= 8).sort((a, b) => b[1].d - a[1].d).map(([t, o]) => `${t}: ${Math.round(o.d)} (${o.n})`).join(' | '));
  const mk = (raw) => { let i = 0; const pend = new Map(), s = { kids: new Map(), send: (method, params = {}) => new Promise((r) => { const n = ++i; pend.set(n, r); raw(JSON.stringify({ id: n, method, params })); setTimeout(r, 8000, null); }),
    on(m) { if (m.id) { pend.get(m.id)?.(m.result || null); pend.delete(m.id); } else if (m.method === 'Target.attachedToTarget') add(s.kids, m.params, (x) => s.send('Target.sendMessageToTarget', { sessionId: m.params.sessionId, message: x })); else if (m.method === 'Target.receivedMessageFromTarget') s.kids.get(m.params.sessionId)?.on(JSON.parse(m.params.message)); } }; return s; };
  const all = [], AA = { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }, add = (kids, p, raw) => { const w = mk(raw); w.info = p.targetInfo; kids.set(p.sessionId, w); all.push(w); w.send('Target.setAutoAttach', AA); };
  const cdp = await c.newCDPSession(pg), kids = new Map();
  cdp.on('Target.attachedToTarget', (p) => add(kids, p, (x) => cdp.send('Target.sendMessageToTarget', { sessionId: p.sessionId, message: x }).catch(() => {})));
  cdp.on('Target.receivedMessageFromTarget', (p) => kids.get(p.sessionId)?.on(JSON.parse(p.message)));
  await cdp.send('Target.setAutoAttach', AA); await wait(4);
  const by2 = {}; const hs = await Promise.all(all.map((w) => w.send('Runtime.getHeapUsage')));   // no answer in 8 s: blocked in a system call
  for (const [i, w] of all.entries()) { const h = hs[i]; const o = (by2[(w.info.url || '').split('/').pop().split('?')[0]] ||= { n: 0, used: 0, total: 0, ab: 0, e: 0, big: [] }); o.n++; if (!h) { o.none = (o.none || 0) + 1; continue; } o.used += h.usedSize; o.total += h.totalSize; o.ab += h.backingStorageSize || 0; o.e += h.embedderHeapUsedSize || 0; if (h.backingStorageSize > 3e6) o.big.push(mb(h.backingStorageSize)); }
  for (const [n, o] of Object.entries(by2)) console.log(`[worker] ${n}: ${o.n}${o.none ? ' (' + o.none + ' silent)' : ''}, heap ${mb(o.used)}/${mb(o.total)}, buffers ${mb(o.ab)} (${o.big.join(' ')})`);
  const K = all.find((w) => /wali-worker\.js/.test(w.info.url)); const ev = async (e) => { const r = await K.send('Runtime.evaluate', { expression: e, returnByValue: true }); return r?.result?.value ?? JSON.stringify(r?.exceptionDetails || r).slice(0, 400); };
  if (K) { console.log(await ev('memStatText()'));
    // every buffer alive in the kernel's worker, biggest first
    for (const T of ['ArrayBuffer', 'SharedArrayBuffer', 'WebAssembly.Memory', 'WebAssembly.Module']) { const p = await K.send('Runtime.evaluate', { expression: T + '.prototype' }), q = await K.send('Runtime.queryObjects', { prototypeObjectId: p?.result?.objectId, objectGroup: 'q' });
      const r = q && await K.send('Runtime.callFunctionOn', { objectId: q.objects.objectId, returnByValue: true, functionDeclaration: 'function () { const z = this.map((b) => b.byteLength ?? (b.buffer ? b.buffer.byteLength : 0)).sort((x, y) => y - x); return this.length + ", " + Math.round(z.reduce((n, x) => n + x, 0) / 1048576) + " MB: " + z.slice(0, 60).map((x) => (x / 1048576).toFixed(1)).join(" "); }' });
      console.log('[' + T + '] ' + (r?.result?.value ?? JSON.stringify(r || q))); await K.send('Runtime.releaseObjectGroup', { objectGroup: 'q' }); }
    // each process: its memory's length, the pages of it that hold anything (reading a page brings it into RAM, so this comes last)
    console.log(await ev(`[...procs.values()].map((P) => { let n = 0, z = 0; try { const b = new Int32Array(P.memory.buffer); z = b.byteLength; for (let p = 0; p + 4096 <= b.length; p += 4096) for (let i = p; i < p + 4096; i++) if (b[i]) { n++; break; } } catch (_) {} return P.pid + ' ' + String(P.modKey || (P.argv || [])[0]).slice(-40) + ' threads ' + (P._threads ? P._threads.length : 0) + ' len ' + (z >> 20) + ' nonzero ' + (n >> 6); }).join('\\n')`)); }
}
await c.close(); process.exit(0);
