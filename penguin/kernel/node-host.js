// node's worker for wali-adapter.js serveNode, made by the thread that holds the machine (machine-worker.js, or wali-worker.js used
// directly as walios's per-conversation worker): the adapter asks with {type: 'penguin_node'} and host/dist/index.js calls self.penguinNode.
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
