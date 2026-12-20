// The tab's one Linux: a module worker that holds the machine (machine.js) and serves every conversation of the tab.
// Made by tab.js. Messages: {t:'open', sid, port} a conversation on its own MessagePort (walios's kernel messages both ways);
// {t:'end', sid} it is over; {t:'boot'} start Linux now; {t:'mem', id} -> {t:'mem', id, pool, sessions, bootMs};
// {t:'ctl', id, argv, stdin} -> {t:'ctl', id, code, out, err}: a command in Linux's base namespace (tests, diagnosis).
// Out: {t:'machine-up', ms}, {t:'machine-dead', why}.
import { startMachine } from './machine.js';
import { wiredPlugs } from './walios-plugs.js';
let mach = null, booting = null;
const convs = new Map();   // sid -> { s, port, ended }
const log = (s) => { if (self.PENGUIN_DEBUG) console.log(s); };
// node's worker (wali-adapter.js serveNode), made here because a program's worker never returns to its event loop. It ends when node
// says so (exit), when the program saw node done (word 14), or when the program has not beaten (word 12) for 3 s outside a call (word 13):
// the program was killed. As walios's kernel: node's lib/ is read once and shared (node-lib), and two workers wait loaded for the next,
// compiling the builtins the last node used (node-warm). A waiting one is told a stand-in control block and memory; the run tells it the
// program's (init again: it keeps what it compiled).
let nodeLib = null, nodeWarm = null; const nodeSpare = new Map();   // url -> [Worker]
const nodeWorker = (url) => {
  const w = new Worker(url);
  w.onmessage = ({ data: m }) => { if (m && m.t === 'node-lib') { if (!nodeLib) nodeLib = { sab: m.sab, index: m.index }; } else if (m && m.t === 'node-warm') { if (Array.isArray(m.ids)) nodeWarm = m.ids; } else w.on?.(m); };
  if (nodeLib) w.postMessage({ t: 'init', ctl: new SharedArrayBuffer(256), names: [], sigs: null, memory: new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }), nodeLib, spare: true, nodeWarm: nodeWarm || undefined });
  return w;
};
self.penguinNode = ({ url, ctl, names, memory }) => {
  const c = new Int32Array(ctl), q = nodeSpare.get(url) || []; nodeSpare.set(url, q); let w, beat = -1, still = 0, t = 0;
  const end = () => { clearInterval(t); try { w.terminate(); } catch (_) {} };
  const fail = (code, why) => { console.warn('[node] ' + why); Atomics.store(c, 3, code); Atomics.store(c, 0, 3); Atomics.notify(c, 0); end(); };
  try { w = q.shift() || nodeWorker(url); } catch (e) { fail(127, url + ': ' + ((e && e.message) || e)); return; }
  w.on = (m) => { if (m && m.t === 'exit') setTimeout(end, 50); else if (m && m.t === 'trap') console.warn('[node] ' + m.error); };
  w.onerror = (e) => fail(70, (e && e.message) || 'worker error');
  t = setInterval(() => { if (Atomics.load(c, 14)) return end(); const b = Atomics.load(c, 12); if (b !== beat || Atomics.load(c, 13)) { beat = b; still = 0; } else if (++still >= 3) end(); }, 1000);
  w.postMessage({ t: 'init', ctl, names, sigs: null, memory, nodeLib: nodeLib || undefined }); w.postMessage({ t: 'run' });
  setTimeout(() => { while (q.length < 2) { try { q.push(nodeWorker(url)); } catch (_) { break; } } }, 0);
};
function get() {
  if (mach && !mach.dead) return Promise.resolve(mach);
  return (booting ??= wiredPlugs().then((plugs) => startMachine({ post: (m) => self.postMessage(m), log, plugs })).then((m) => {
    mach = m; booting = null; self.postMessage({ t: 'machine-up', ms: m.bootMs });
    m.onDead = (e) => { self.postMessage({ t: 'machine-dead', why: String((e && e.message) || e) }); for (const [sid, c] of convs) if (c.s && c.s.mach === m) { try { c.port.postMessage({ t: '__error', message: 'the Linux machine stopped' }); } catch (_) {} } };
    return m;
  }, (e) => { booting = null; throw e; }));
}
self.onmessage = async ({ data: d }) => {
  if (d.url && (d.t === 'open' || !self.PENGUIN_WALIOS_BASE)) self.PENGUIN_WALIOS_BASE = d.url;   // walios's kernel url (relative manifest entries): the host's own wins
  if (d.t === 'open') {
    const c = { s: null, port: d.port, q: [], ended: false }; convs.set(d.sid, c);
    c.port.onmessage = (e) => { if (c.s) c.s.handle(e.data); else c.q.push(e.data); };
    try { const M = await get(); if (c.ended) return; c.s = M.session(d.sid, (m, tr) => c.port.postMessage(m, tr || [])); for (const m of c.q) c.s.handle(m); c.q = null; }
    catch (e) { try { c.port.postMessage({ t: '__error', message: 'Linux did not start: ' + ((e && e.message) || e) }); } catch (_) {} }
  } else if (d.t === 'end') {
    const c = convs.get(d.sid); if (!c) return; convs.delete(d.sid); c.ended = true; try { c.port.close(); } catch (_) {}
    if (c.s) await c.s.end();
  } else if (d.t === 'boot') get().catch(() => {});
  else if (d.t === 'ctl') { try { const M = await get(); self.postMessage({ t: 'ctl', id: d.id, ...(await M.ctl(d.argv, { stdin: d.stdin })) }); } catch (e) { self.postMessage({ t: 'ctl', id: d.id, code: -1, out: '', err: String(e) }); } }   // a command in the base namespace (tests, diagnosis)
  else if (d.t === 'mem') self.postMessage({ t: 'mem', id: d.id, pool: mach && mach.memory(), sessions: mach ? mach.sessions.size : 0, bootMs: mach && mach.bootMs });
};
