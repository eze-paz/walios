// CPU profile of every worker of a page, by raw CDP. start(port) -> {stop()}. Profiles rotate every few
// seconds, because a worker that ends takes its profile with it.
export async function start(port) {
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map(), W = new Map(), auto = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pend.set(i, [res, rej]); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (pend.delete(i)) rej(new Error('cdp timeout ' + method)); }, 20000); });
  const add = (w, p) => { const dt = p.timeDeltas, by = new Map(p.nodes.map((n) => [n.id, n])); w.span += (p.endTime - p.startTime) / 1e3;
    for (let i = 0; i < p.samples.length; i++) { const f = by.get(p.samples[i]).callFrame, k = (f.functionName || '(anon)') + '|' + f.url.split('/').slice(-1)[0].split('?')[0] + '|' + (f.url.startsWith('wasm') ? f.url.slice(-8) : f.lineNumber + 1); w.self.set(k, (w.self.get(k) || 0) + (dt[i + 1] ?? 1000) / 1e3); } };
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data);
    if (m.id) { const p = pend.get(m.id); pend.delete(m.id); if (p) m.error ? p[1](new Error(m.error.message)) : p[0](m.result); return; }
    if (m.method === 'Target.detachedFromTarget') { const w = W.get(m.params.sessionId); if (w) w.dead = true; }
    if (m.method === 'Target.attachedToTarget') { const s = m.params.sessionId, t = m.params.targetInfo;
      (async () => { try { await send('Target.setAutoAttach', auto, s);
        if (t.type === 'worker') { const w = { url: t.url.split('/').pop().split('?')[0], self: new Map(), span: 0, s }; W.set(s, w);
          await send('Profiler.enable', {}, s); await send('Profiler.setSamplingInterval', { interval: 1000 }, s); await send('Profiler.start', {}, s); w.on = true; }
      } catch (e) { console.log('# prof attach', e.message); } finally { send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {}); } })(); } };
  const { targetInfos } = await send('Target.getTargets');
  for (const t of targetInfos.filter((t) => t.type === 'page')) { const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true }); await send('Target.setAutoAttach', auto, sessionId); }
  const turn = async (last) => Promise.all([...W.values()].filter((w) => w.on && !w.dead && !w.busy).map(async (w) => { w.busy = true; try { const { profile } = await send('Profiler.stop', {}, w.s); add(w, profile); if (!last) await send('Profiler.start', {}, w.s); const q = await send('Runtime.evaluate', { expression: 'self.__st ? JSON.stringify(self.__st) : "{}"', returnByValue: true }, w.s); w.st = JSON.parse(q.result.value); if (!last) { w.busy = false; return; } } catch {} w.busy = false; }));
  const iv = setInterval(() => turn(false), 3000);
  return { async stop() { clearInterval(iv); await new Promise((r) => setTimeout(r, 300)); await turn(true); ws.close(); return [...W.values()]; } };
}
const KERN = /^(wali-worker|opfs-worker|wali-proc-worker|wisp-worker)/;
export function report(ws, tag, all = []) {
  const cls = {}, fn = new Map(), gen = new Map(), wk = [], st = {};
  for (const w of [...all, ...ws.map((w) => w.st || {})]) for (const k in w) st[k] = (st[k] || 0) + w[k];
  for (const w of ws) { let busy = 0;
    for (const [k, ms] of w.self) { const [f, u, x] = k.split('|'); if (f === '(idle)' || f === '(root)' || f === 'park' || f === 'kPoll' || f === 'kPollSoon') continue;
      let c; if (/^g_[0-9a-f]+_\d+$/.test(f)) { cls.generated = (cls.generated || 0) + ms; busy += ms; const kk = 'GEN ' + f; gen.set(kk, (gen.get(kk) || 0) + ms); continue; } if (f === '(garbage collector)') c = 'gc'; else if (f === '(program)') c = 'program';
      else if (/^[0-9a-f]{6,}|^blink-/.test(u) || u === '' || /^wasm/.test(x)) c = /^(wasm-function|\d+$|f\d*$)/.test(f) ? 'generated' : 'blink';
      else c = (w.url.startsWith('wali-worker') ? 'kernel:' : 'js:') + u;
      if (c === 'generated') { cls[c] = (cls[c] || 0) + ms; busy += ms; continue; }
      cls[c] = (cls[c] || 0) + ms; busy += ms; const kk = c + ' ' + f + (c === 'blink' ? '' : ':' + x); fn.set(kk, (fn.get(kk) || 0) + ms); }
    if (busy > 300) wk.push(`${w.url} ${(busy / 1e3).toFixed(1)}/${(w.span / 1e3).toFixed(1)}`); }
  console.log('vprof', tag, 'class_s', Object.entries(cls).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v / 1e3).toFixed(1)}`).join(', '));
  console.log('vprof', tag, 'workers busy/span', wk.slice(0, 12).join(', '));
  const N = 'DISPATCH JITRUN BLOCKRUN INSNS ICACHE TLB BUILD XPAGE XSAME XRET XIND XFB XIN XATTN XLINK XCALL CHAIN MODULES GROWN BYTES INS LAND LANDLD BACK BACKLD BACKST SELF DYNIN FWDLD FWDST OUTST SAMEMOD STATIC'.split(' ');
  if (Object.keys(st).length) { console.log('vprof', tag, 'stats M', N.map((n, i) => st[i] ? n + ' ' + (st[i] / 1e6).toFixed(2) : '').filter(Boolean).join(', '));
    for (const [b, l] of [[0x2000, 'handler-calls M'], [0x1000, 'interpreted M']]) console.log('vprof', tag, l, Object.entries(st).filter(([k]) => k >= b && k < b + 2048).sort((x, y) => y[1] - x[1]).slice(0, 45).map(([k, v]) => (k - b).toString(16) + ':' + (v / 1e6).toFixed(2)).join(' ')); }
  const G = [...gen].sort((a, b) => b[1] - a[1]), T = G.reduce((a, b) => a + b[1], 0); let acc = 0; console.log('vprof', tag, 'regions', G.length, [10, 30, 100, 300, 1000, 3000].map((n) => 'top' + n + ' ' + (G.slice(0, n).reduce((a, b) => a + b[1], 0) / 1e3).toFixed(1)).join(', '));
  for (const [k, v] of G.slice(0, 25)) console.log('vprof', tag, (v / 1e3).toFixed(2).padStart(7), k);
  for (const [k, v] of [...fn].sort((a, b) => b[1] - a[1]).slice(0, 32)) console.log('vprof', tag, (v / 1e3).toFixed(2).padStart(7), k);
}
