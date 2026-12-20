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
// worker_threads: a node process's workers, its main one and one per thread (the program asks with {thread: {entry, tid, startArg}}:
// a Linux thread of the process serves that worker's calls). As walios's kernel (threadSpawn, nodeThreadRoute): a worker posts
// {t:'node-thread', to, data} and the worker of thread `to` (0 or the pid: the main one) gets {t:'node-thread', from, data}.
const nodeProcs = new Map();   // proc -> { main, pid, threads: Map(tid -> Worker) }
const nodeRoute = (P, m, from) => {
  const to = m.to | 0, target = to === 0 || to === P.pid ? P.main : P.threads.get(to);
  if (!target) { if (to && !P.gone?.has(to)) { (P.early ||= new Map()).set(to, [...(P.early.get(to) || []), [m, from]]); } return; }   // a thread whose start has not reached here yet
  if (m.data && m.data.kind === 'setup' && target !== P.main) target._parentTid = from;
  if (m.data && m.data.kind === 'exit') { const src = P.threads.get(from); if (src) src._exitRouted = true; }
  try { target.postMessage({ t: 'node-thread', from, data: m.data }); } catch (e) { console.warn('[node] node-thread message from ' + from + ' to ' + to + ': ' + e); }
  // terminate() is handled on the thread's own loop: one spinning in JS never gets to it. Node stops it regardless; here its worker ends
  if (m.data && m.data.kind === 'terminate' && target !== P.main) setTimeout(() => { if (P.threads.get(to) === target) { target._kill(); nodeRoute(P, { to: from, data: { kind: 'exit', code: 1 } }, to); } }, 100);
};
self.penguinNode = ({ url, ctl, names, memory, proc, pid, thread }) => {
  const c = new Int32Array(ctl), q = nodeSpare.get(url) || []; nodeSpare.set(url, q); let w, beat = -1, still = 0, t = 0;
  let P = proc && nodeProcs.get(proc); if (!P) { P = { main: null, pid: pid | 0, threads: new Map() }; if (proc && !thread) nodeProcs.set(proc, P); }
  const me = thread ? thread.tid : 0;
  const end = () => {
    clearInterval(t); try { w.terminate(); } catch (_) {}
    if (thread) {
      if (P.threads.get(me) === w) P.threads.delete(me); (P.gone ||= new Set()).add(me);
      if (!w._exitRouted && w._parentTid !== undefined) { w._exitRouted = true; nodeRoute(P, { to: w._parentTid, data: { kind: 'exit', code: Atomics.load(c, 3) | 0 } }, me); }
      const st = Atomics.load(c, 0); if (st !== 3 && st !== 4) { Atomics.store(c, 0, 4); Atomics.notify(c, 0); }   // its Linux thread ends too
    } else if (P.main === w) { for (const x of P.threads.values()) x._kill(); P.threads.clear(); nodeProcs.delete(proc); }
  };
  const fail = (code, why) => { console.warn('[node] ' + why); Atomics.store(c, 3, code); Atomics.store(c, 0, 3); Atomics.notify(c, 0); end(); };
  try { w = q.shift() || nodeWorker(url); } catch (e) { fail(127, url + ': ' + ((e && e.message) || e)); return; }
  w._kill = () => { w._exitRouted = true; end(); };
  if (thread) P.threads.set(me, w); else P.main = w;
  if (thread && P.early?.has(me)) { const e = P.early.get(me); P.early.delete(me); setTimeout(() => { for (const [m, from] of e) nodeRoute(P, m, from); }, 0); }
  w.on = (m) => { if (m && m.t === 'exit') setTimeout(end, thread ? 1000 : 50); else if (m && m.t === 'node-thread') nodeRoute(P, m, me); else if (m && m.t === 'trap') console.warn('[node] ' + m.error); };
  w.onerror = (e) => fail(70, (e && e.message) || 'worker error');
  t = setInterval(() => { if (Atomics.load(c, 14)) return end(); const b = Atomics.load(c, 12); if (b !== beat || Atomics.load(c, 13)) { beat = b; still = 0; } else if (++still >= 3) end(); }, 1000);
  w.postMessage({ t: 'init', ctl, names, sigs: null, memory, nodeLib: nodeLib || undefined });
  w.postMessage(thread ? { t: 'run', mode: 'thread', entry: thread.entry, tid: thread.tid, startArg: thread.startArg } : { t: 'run' });
  setTimeout(() => { while (q.length < 2) { try { q.push(nodeWorker(url)); } catch (_) { break; } } }, 0);
};
