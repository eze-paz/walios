// One conversation's walios bridge (fs-walios-bridge.js) in a worker of its own, so that a bridge that waits (a stalled channel, a cloud-only
// file being downloaded: up to 10 minutes) holds up only its own conversation, not the others on the same device (fs-walios-multi.js).
//   bridgeInWorker(o) -> a backend for fs-fuse.js / fs-walios-multi.js that asks the worker; nodes are { $n: id } here, the bridge's own there.
// Reads and writes hand Linux's memory (views of a SharedArrayBuffer) to the worker as they are: the bridge copies into them itself.
import { fsError } from './fs-fuse.js';

const NODE = new Set(['lookup', 'mknod', 'mkdir', 'symlink', 'link']);

export async function bridgeInWorker(o) {
  const w = new Worker(new URL('./fs-walios-bridge-worker.js', import.meta.url), { type: 'module' });
  const wait = new Map(), nodes = new Map(); let seq = 0, ready, info = { stats: {}, state: null };
  const node = (i) => { if (i === null || i === undefined) return i; let n = nodes.get(i); if (!n) nodes.set(i, (n = { $n: i })); return n; };
  const started = new Promise((r) => { ready = r; });
  if (o.peer) o.peer.onmessage = (ev) => w.postMessage({ t: 'peer', x: ev.data });
  w.onmessage = (ev) => { const m = ev.data;
    if (m.t === 'emit') return o.emit?.(m.x); if (m.t === 'peer') return o.peer?.postMessage(m.x); if (m.t === 'ready') return ready(m);
    if (m.stats) info.stats = m.stats; if (m.state) info.state = m.state;
    const p = wait.get(m.id); if (!p) return; wait.delete(m.id);
    if (m.err) { const e = new Error(m.err.message); e.code = e.name = m.err.code; if (m.err.errno) e.errno = m.err.errno; p[1](e); } else p[0](m.r); };   // (fs-fuse.js turns a browser's error name into its errno)
  w.onerror = (e) => { const err = fsError('EIO', 'walios bridge worker: ' + (e.message || e)); for (const p of wait.values()) p[1](err); wait.clear(); };
  const ask = (f, ...a) => new Promise((res, rej) => { const id = ++seq; wait.set(id, [res, rej]); w.postMessage({ id, f, a }); });
  const { emit: _e, peer: _p, ...plain } = o;
  w.postMessage({ t: 'init', o: plain, peer: !!o.peer });
  const r = await started;
  const b = { root: node(r.root), valid: r.valid, freshDirs: r.freshDirs, get stats() { return info.stats; }, state: () => info.state,
    list: (d) => ask('list', d).then((l) => l.map((e) => ({ ...e, node: node(e.node) }))),
    destroy: () => ask('destroy').finally(() => w.terminate()) };
  for (const f of ['attr', 'kind', 'readlink', 'read', 'write', 'setattr', 'unlink', 'rmdir', 'rename', 'flush', 'fsync', 'syncfs', 'statfs', 'hold', 'forget', 'about', 'call', 'lock', 'changed', 'idle', ...NODE])
    if (r.has.includes(f)) b[f] = NODE.has(f) ? (...a) => ask(f, ...a).then(node) : (...a) => ask(f, ...a);
  return b;
}

// ---- the worker
if (typeof WorkerGlobalScope !== 'undefined' && !globalThis.document && new URL(import.meta.url).pathname === new URL(self.location.href).pathname) {
  let b = null, peer = null; const ids = new Map(), byId = new Map(); let seq = 0;
  const idOf = (n) => { if (!n || typeof n !== 'object') return n; let i = ids.get(n); if (!i) { i = ++seq; ids.set(n, i); byId.set(i, n); } return i; };
  const arg = (x) => (x && typeof x === 'object' && x.$n !== undefined ? byId.get(x.$n) : x);
  const out = (f, r) => (NODE.has(f) ? idOf(r) : f === 'list' ? r.map((e) => ({ ...e, node: idOf(e.node) })) : r);
  self.onmessage = async (ev) => { const m = ev.data;
    if (m.t === 'peer') return peer?.onmessage?.({ data: m.x });
    if (m.t === 'init') {
      const { waliosBridgeBackend } = await import('./fs-walios-bridge.js');
      if (m.peer) peer = { onmessage: null, postMessage: (x) => postMessage({ t: 'peer', x }) };
      b = waliosBridgeBackend({ ...m.o, peer, emit: (x) => postMessage({ t: 'emit', x }) });
      return postMessage({ t: 'ready', root: idOf(b.root), valid: b.valid, freshDirs: b.freshDirs, has: Object.keys(b).filter((k) => typeof b[k] === 'function') });
    }
    try { let r = b[m.f](...m.a.map(arg)); if (r && typeof r.then === 'function') r = await r;
      postMessage({ id: m.id, r: out(m.f, r), stats: m.f === 'call' ? b.stats : undefined, state: m.f === 'call' ? b.state?.() : undefined }); }
    catch (e) { postMessage({ id: m.id, err: { code: e?.code || e?.name || 'EIO', errno: e?.errno, message: String(e?.message || e) } }); }
  };
}
