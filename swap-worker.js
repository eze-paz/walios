// Holds the memory of programs moved out: in its own ordinary buffers, or in a browser storage file.
// While programs run, it also asks them every TICK ms to enter Linux (see pool.js). When none runs it sleeps without a timer;
// the next program that starts to run rings it (Pool.ring).
import { Pool, STATS, STEP, freer } from './pool.js';
const REQ = 2, NOW = 19, QUIET = 21, BELL = 22, TICK = 10, REST = 1000, go = async ({ memory, ctl, file }) => {
  const pool = new Pool({ memory, ctl }), c = new Int32Array(ctl), PAGE = 65536, kept = new Map(); let h = null, end = 0, gaps = [];
  if (file) { const d = await navigator.storage.getDirectory(); h = await (await d.getFileHandle('penguin-swap', { create: true })).createSyncAccessHandle(); h.truncate(0); }
  const slot = (n) => { const i = gaps.findIndex((g) => g[1] >= n); if (i < 0) { const a = end; end += n; return a; } const g = gaps[i], a = g[0]; g[0] += n; g[1] -= n; if (!g[1]) gaps.splice(i, 1); return a; };
  // a free part of the file, joined with the free parts next to it
  const free = ([at, n]) => { gaps.push([at, n]); gaps.sort((a, b) => a[0] - b[0]); const r = []; for (const g of gaps) { const l = r[r.length - 1]; if (l && l[0] + l[1] === g[0]) l[1] += g[1]; else r.push(g); } gaps = r; const l = r[r.length - 1]; if (l && l[0] + l[1] === end) { end = l[0]; r.pop(); h.truncate(end); } };
  const put = (id, b) => { if (h) { const at = slot(b.length); try { if (h.write(b, { at }) === b.length) { kept.set(id, { at, n: b.length }); return; } } catch { /* storage is full */ } free([at, b.length]); } kept.set(id, b); };   // then in a buffer
  const get = (k, to) => { if (!h || k instanceof Uint8Array) { to.set(k); return; } const b = new Uint8Array(k.n); if (h.read(b, { at: k.at }) !== k.n) throw Error('short read'); to.set(b); };
  const forget = (id) => { const k = kept.get(id); kept.delete(id); if (k && !(k instanceof Uint8Array)) free([k.at, k.n]); };
  const serve = () => { const op = c[3], id = c[4], base = c[5] * PAGE, len = c[6] * PAGE; let ok = 2; const t = performance.now();
    try { if (memory.buffer.byteLength < base + len) memory.grow(0);
      if (op === 1) { const b = new Uint8Array(len); b.set(new Uint8Array(memory.buffer, base, len)); put(id, b); }
      else { if (op === 2) get(kept.get(id), new Uint8Array(memory.buffer, base, len)); forget(id); }
    } catch (e) { ok = 3; console.error('[swap] ' + e.message); }
    c[STATS.usMoved] += Math.round((performance.now() - t) * 1000); Atomics.store(c, REQ, ok); Atomics.notify(c, REQ); };
  postMessage('ready');
  try { const n = Math.min(c[7], 2 * STEP) - memory.grow(0); if (n > 0) memory.grow(n); } catch { /* later, when a program needs it */ }   // room for the first programs, made while Linux boots
  let still = 0, next = 0, rested = false; const give = freer(memory);
  for (;;) { const bell = Atomics.load(c, BELL); if (Atomics.load(c, REQ) === 1) { serve(); continue; }
    const left = next - performance.now(); if (left > 0 && still < 3) { Atomics.wait(c, BELL, bell, left); continue; }
    if (still < 3) { next = performance.now() + TICK; c[NOW] = Date.now() | 0; still = pool.tickAll() ? 0 : still + 1; rested = false; continue; }
    // nobody ran for three ticks. QUIET first, then one more look: a program that starts now either is seen here or sees QUIET
    if (!Atomics.load(c, QUIET)) { Atomics.store(c, QUIET, 1); if (pool.anyRuns()) { Atomics.store(c, QUIET, 0); still = 0; continue; } }
    const r = Atomics.wait(c, BELL, bell, give && !rested ? REST : Infinity);
    if (r === 'timed-out') { rested = true; pool.giveBack(give); } else if (!Atomics.load(c, QUIET)) { still = 0; next = 0; } }
};
if (globalThis.process?.versions?.node) { const w = await import('node:worker_threads'); globalThis.postMessage = (m) => w.parentPort.postMessage(m); w.parentPort.once('message', go); } else onmessage = (e) => go(e.data);
