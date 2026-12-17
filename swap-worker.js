// Holds the memory of programs moved out: in its own ordinary buffers, or in a browser storage file.
// Every TICK ms it also asks the running programs to enter Linux (see pool.js).
import { Pool, STEP } from './pool.js';
const TICK = 10, go = async ({ memory, ctl, file }) => {
  const pool = new Pool({ memory, ctl }), c = new Int32Array(ctl), PAGE = 65536, kept = new Map(); let h = null, end = 0; const gaps = [];
  if (file) { const d = await navigator.storage.getDirectory(); h = await (await d.getFileHandle('penguin-swap', { create: true })).createSyncAccessHandle(); h.truncate(0); }
  const slot = (n) => { const i = gaps.findIndex((g) => g[1] >= n); if (i < 0) { const a = end; end += n; return a; } const g = gaps[i], a = g[0]; g[0] += n; g[1] -= n; if (!g[1]) gaps.splice(i, 1); return a; };
  postMessage('ready');
  try { const n = Math.min(c[7], 2 * STEP) - memory.grow(0); if (n > 0) memory.grow(n); } catch { /* later, when a program needs it */ }   // room for the first programs, made while Linux boots
  for (;;) { if (Atomics.wait(c, 2, 0, TICK) === 'timed-out') { pool.tickAll(); continue; } if (Atomics.load(c, 2) !== 1) { Atomics.wait(c, 2, 2, 1); continue; }
    const op = c[3], id = c[4], base = c[5] * PAGE, len = c[6] * PAGE; let ok = 2; const t = performance.now();
    try { if (memory.buffer.byteLength < base + len) memory.grow(0);
      if (op === 1) { const b = new Uint8Array(len); b.set(new Uint8Array(memory.buffer, base, len)); if (h) { const at = slot(len); if (h.write(b, { at }) !== len) throw Error('short write'); kept.set(id, [at, len]); } else kept.set(id, b); }
      else { const k = kept.get(id); if (op === 2) { if (h) { const b = new Uint8Array(len); if (h.read(b, { at: k[0] }) !== len) throw Error('short read'); new Uint8Array(memory.buffer, base, len).set(b); } else new Uint8Array(memory.buffer, base, len).set(k); } if (h && k) gaps.push(k); kept.delete(id); }
    } catch (e) { ok = 3; console.error('[swap] ' + e.message); }
    c[17] += Math.round((performance.now() - t) * 1000); Atomics.store(c, 2, ok); Atomics.notify(c, 2); }
};
if (globalThis.process?.versions?.node) { const w = await import('node:worker_threads'); globalThis.postMessage = (m) => w.parentPort.postMessage(m); w.parentPort.once('message', go); } else onmessage = (e) => go(e.data);
