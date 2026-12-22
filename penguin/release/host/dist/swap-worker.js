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
  // Buffers are made once, in pieces of 1 MB, and used again. A new buffer for each program moved out froze WebKit: it does not free
  // old buffers while this worker never rests, and after about 90 programs the computer's memory was gone.
  const PIECE = 1 << 20, spare = []; let copy = null; const piece = () => spare.pop() || new Uint8Array(PIECE);
  const put = (id, from, len) => {
    if (h) { const at = slot(len); copy ||= new Uint8Array(PIECE); let i = 0; try { for (; i < len; i += PIECE) { const k = Math.min(PIECE, len - i), b = copy.subarray(0, k); b.set(from.subarray(i, i + k)); if (h.write(b, { at: at + i }) !== k) break; } } catch { i = -1; /* storage is full */ } if (i >= len) { kept.set(id, { at, n: len }); return; } free([at, len]); }   // then in buffers
    const l = []; try { for (let i = 0; i < len; i += PIECE) { const b = piece(); l.push(b); const part = from.subarray(i, Math.min(len, i + PIECE)); b.set(part); } } catch (e) { spare.push(...l); throw e; } kept.set(id, l); };
  const get = (k, to) => { if (Array.isArray(k)) { k.forEach((b, i) => { const at = i * PIECE; to.set(to.length - at < PIECE ? b.subarray(0, to.length - at) : b, at); }); return; }
    copy ||= new Uint8Array(PIECE); for (let i = 0; i < k.n; i += PIECE) { const b = copy.subarray(0, Math.min(PIECE, k.n - i)); if (h.read(b, { at: k.at + i }) !== b.length) throw Error('short read'); to.set(b, i); } };
  const forget = (id) => { const k = kept.get(id); kept.delete(id); if (Array.isArray(k)) spare.push(...k); else if (k) free([k.at, k.n]); };
  const serve = () => { const op = c[3], id = c[4], base = c[5] * PAGE, len = c[6] * PAGE; let ok = 2; const t = performance.now();
    try { if (memory.buffer.byteLength < base + len) memory.grow(0);
      if (op === 1) put(id, new Uint8Array(memory.buffer, base, len), len);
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
