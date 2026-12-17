// One shared memory for every program. Each program lives in a block of it: [header page][its memory][spare page].
// A block is "held" while its program runs or Linux copies to or from it. When space runs out, the block
// waiting longest in a system call is copied out by the swap worker and its space is reused; it comes back,
// possibly somewhere else, before its program or Linux touches it again.
export const STEP = 1024;
const PAGE = 65536, LOCK = 0, CLOCK = 1, REQ = 2, OP = 3, RID = 4, RBASE = 5, RSIZE = 6, TOTAL = 7, GEN = 15, B0 = 64, STRIDE = 8, MAXB = 1000;
const USED = 0, STATE = 1, BASE = 2, SIZE = 3, LAST = 4, REFS = 5;
const BUSY = -1, OUT = -2;                         // STATE: n >= 0 = in memory with n holders
export const STATS = { outs: 8, ins: 9, outPages: 10, moves: 11, peak: 12, failed: 13, waits: 14, denied: 16, usMoved: 17 };
export const ctlBytes = (B0 + STRIDE * MAXB) * 4 + 65536;
export function createPool(pages) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }), ctl = new SharedArrayBuffer(ctlBytes);
  new Int32Array(ctl)[TOTAL] = pages; return { memory, ctl };
}
export class Pool {
  constructor({ memory, ctl }) { this.memory = memory; this.c = new Int32Array(ctl, 0, B0 + STRIDE * MAXB); this.dirty = new Uint8Array(ctl, (B0 + STRIDE * MAXB) * 4); }
  f(id, k) { return B0 + id * STRIDE + k; }
  lock() { while (Atomics.compareExchange(this.c, LOCK, 0, 1) !== 0) Atomics.wait(this.c, LOCK, 1, 50); }
  unlock() { Atomics.store(this.c, LOCK, 0); Atomics.notify(this.c, LOCK, 1); }
  bytes() { return this.memory.buffer; }
  ask(op, id, base, size) { const c = this.c; c[OP] = op; c[RID] = id; c[RBASE] = base; c[RSIZE] = size; Atomics.store(c, REQ, 1); Atomics.notify(c, REQ);
    while (Atomics.load(c, REQ) === 1) Atomics.wait(c, REQ, 1); const r = Atomics.load(c, REQ); Atomics.store(c, REQ, 0); return r === 2; }
  // --- the rest up to acquire() runs with the lock
  resident(skip) { const c = this.c, r = []; for (let i = 0; i < MAXB; i++) { const o = this.f(i, 0); if (c[o + USED] && c[o + BASE] > 0 && i !== skip) r.push([c[o + BASE] - 1, c[o + BASE] + c[o + SIZE] + 1, i]); } return r.sort((a, b) => a[0] - b[0]); }
  hole(n) { const total = this.c[TOTAL]; for (const gap of [48, 0]) { let at = 0; for (const [a, b] of [...this.resident(-1), [total, total]]) { if (a - at >= n + 2 + gap) return at + 1; at = b; } } return -1; }
  evict(id) { const c = this.c, o = this.f(id, 0); if (Atomics.compareExchange(c, o + STATE, 0, BUSY) !== 0) return false;
    const ok = this.ask(1, id, c[o + BASE], c[o + SIZE]); if (ok) { c[STATS.outs]++; c[STATS.outPages] += c[o + SIZE]; c[o + BASE] = 0; } Atomics.store(c, o + STATE, ok ? OUT : 0); Atomics.notify(c, o + STATE); return ok; }
  room(n) { if (n + 2 > this.c[TOTAL]) return -1; const c = this.c; for (;;) { const h = this.hole(n); if (h > 0) return h;
    const idle = this.resident(-1).filter((r) => Atomics.load(c, this.f(r[2], STATE)) === 0).sort((x, y) => c[this.f(x[2], LAST)] - c[this.f(y[2], LAST)]);
    if (!idle.some((r) => this.evict(r[2]))) return -1; } }
  claim(base, n, keep, from = 0) { // make [base, base + n) usable; pages used before are zeroed unless the caller overwrites them
    const end = base + n + 1, seen = this.memory.buffer.byteLength / PAGE; if (seen < end) { const have = this.memory.grow(0); if (have < end) this.enlarge(end, have); } const u8 = new Uint8Array(this.memory.buffer);
    for (let i = base; i < base + n; i++) { if (this.dirty[i] && (!keep || i < base + from)) u8.fill(0, i * PAGE, (i + 1) * PAGE); this.dirty[i] = 1; }
    if (end > this.c[STATS.peak]) this.c[STATS.peak] = end; return u8; }
  // In steps of 64 MB: WebKit takes about 40 ms for every grow of a 4 GB shared memory, even by one page, and Python's first start made dozens.
  enlarge(end, have) { const n = Math.min(Math.max(end - have, STEP), this.c[TOTAL] - have); try { this.memory.grow(Math.max(n, end - have)); } catch { this.memory.grow(end - have); } }
  header(base, n) { new Int32Array(this.memory.buffer, base * PAGE - 8, 1)[0] = n * PAGE; }
  // Asks every running program to enter Linux soon. Skipped while somebody is moving blocks.
  tickAll() { const c = this.c; if (Atomics.compareExchange(c, LOCK, 0, 1) !== 0) return; try { let m = null; for (let i = 0; i < MAXB; i++) { const o = this.f(i, 0); if (!c[o + USED] || Atomics.load(c, o + STATE) <= 0 || c[o + BASE] <= 0) continue;
    const at = c[o + BASE] * PAGE - 12; m ||= this.memory.buffer; if (m.byteLength < at + 12) { this.memory.grow(0); m = this.memory.buffer; } Atomics.store(new Int32Array(m, at, 1), 0, 1); } } finally { this.unlock(); } }
  // Runs `get` under the lock until it finds room, giving running programs a moment to start waiting.
  retry(get, ms) { const until = performance.now() + ms; for (;;) { this.lock(); let r; try { r = get(); } finally { this.unlock(); } if (r > 0 || performance.now() > until) return r; Atomics.add(this.c, STATS.waits, 1); Atomics.wait(this.c, GEN, Atomics.load(this.c, GEN), 5); } }
  alloc(n, copyFrom, from = 0) { // new block, held once by the caller; -1 when nothing fits. from: pages at the start of copyFrom that need no copy (dead stack)
    const c = this.c; let id = -1;
    let out = false;
    const base = this.retry(() => { const b = this.room(n); if (b < 0 && copyFrom !== undefined) { // no room for a fork's copy next to its parent: the copy starts moved out
        for (id = 0; c[this.f(id, USED)]; id++); const o = this.f(id, 0); if (id >= MAXB || !this.ask(1, id, c[this.f(copyFrom, BASE)], n)) return -1;
        c[o + BASE] = 0; c[o + SIZE] = n; c[o + REFS] = 1; c[o + STATE] = OUT; Atomics.store(c, o + USED, 1); c[STATS.outs]++; c[STATS.outPages] += n; out = true; return 1; } if (b < 0) return b; for (id = 0; c[this.f(id, USED)]; id++); if (id >= MAXB) return -1; const u8 = this.claim(b, n, copyFrom !== undefined, from); if (copyFrom !== undefined) { const s = c[this.f(copyFrom, BASE)] * PAGE; u8.copyWithin((b + from) * PAGE, s + from * PAGE, s + n * PAGE); } this.header(b, n);
      const o = this.f(id, 0); c[o + BASE] = b; c[o + SIZE] = n; c[o + REFS] = 1; c[o + LAST] = c[CLOCK]; c[o + STATE] = 1; Atomics.store(c, o + USED, 1); return b; }, 2000);
    if (base < 0) { Atomics.add(c, STATS.failed, 1); return -1; } this.allocOut = out; return id;
  }
  grow(id, add, max) { // the caller holds it; returns the old size in pages or -1
    const c = this.c, o = this.f(id, 0), old = c[o + SIZE], n = old + add; if (!add) return old; if (n > max) return -1;
    const r = this.retry(() => { const b = c[o + BASE], total = c[TOTAL], near = () => this.resident(id).filter((r) => r[1] > b + old && r[0] < b + n + 1), fits = b + n + 1 <= total;
      const inPlace = () => { this.claim(b + old, add); this.header(b, n); Atomics.store(c, o + SIZE, n); return 1; };
      if (fits && !near().length) return inPlace();
      const move = (h) => { const u8 = this.claim(h, n, false); u8.copyWithin(h * PAGE, b * PAGE, (b + old) * PAGE); this.header(h, n); c[o + BASE] = h; Atomics.store(c, o + SIZE, n); c[STATS.moves]++; return 1; };
      const alone = Atomics.load(c, o + STATE) === 1 && c[o + REFS] === 1; let h; if (alone && (h = this.hole(n)) > 0) return move(h);
      if (fits && near().every((r) => Atomics.load(c, this.f(r[2], STATE)) === 0) && near().every((r) => this.evict(r[2])) && !near().length) return inPlace();
      if (!alone || n + 2 > total) return -1; if ((h = this.room(n)) > 0) return move(h);
      // still no room for old and new together: go out, and come back larger (or at the old size if others are still running)
      if (!this.ask(1, id, b, old)) return -1; c[o + BASE] = 0; c[STATS.outs]++; c[STATS.outPages] += old; h = this.room(n); const got = h > 0 ? n : old; if (h < 0) h = this.room(old);
      this.claim(h, got, false); this.ask(2, id, h, old); this.header(h, got); c[o + BASE] = h; Atomics.store(c, o + SIZE, got); c[STATS.ins]++; return got === n ? 1 : -1; }, 0);
    return r < 0 ? -1 : old;
  }
  acquire(id) { const c = this.c, s = this.f(id, STATE); for (;;) { const v = Atomics.load(c, s);
    if (v >= 0) { if (Atomics.compareExchange(c, s, v, v + 1) === v) return; continue; }
    if (v === BUSY) { Atomics.wait(c, s, BUSY, 100); continue; }
    if (Atomics.compareExchange(c, s, OUT, BUSY) !== OUT) continue;
    const o = this.f(id, 0), n = c[o + SIZE];
    const b = this.retry(() => { const h = this.room(n); if (h < 0) return h; this.claim(h, n, true); if (!this.ask(2, id, h, n)) return -1; this.header(h, n); c[o + BASE] = h; c[STATS.ins]++; return h; }, 30000);
    if (b < 0) { Atomics.store(c, s, OUT); Atomics.notify(c, s); throw new Error('no room to bring a program back'); }
    Atomics.store(c, s, 1); Atomics.notify(c, s); return; } }
  release(id) { const c = this.c, o = this.f(id, 0); c[o + LAST] = Atomics.add(c, CLOCK, 1); if (Atomics.sub(c, o + STATE, 1) === 1 && Atomics.load(c, LOCK)) { Atomics.add(c, GEN, 1); Atomics.notify(c, GEN); } }
  ref(id) { Atomics.add(this.c, this.f(id, REFS), 1); }
  drop(id) { const c = this.c, o = this.f(id, 0); if (Atomics.sub(c, o + REFS, 1) !== 1) return; this.lock(); try { if (Atomics.load(c, o + STATE) === OUT) this.ask(3, id, 0, 0); c[o + BASE] = 0; Atomics.store(c, o + USED, 0); } finally { this.unlock(); } Atomics.add(c, GEN, 1); Atomics.notify(c, GEN); }
}
// One worker's use of one block.
export class Block {
  constructor(pool, id, max) { this.pool = pool; this.id = id; this.max = max; this.held = 0; this.inst = null; this.sides = []; this.g = this.l = -1; }
  get base() { return this.pool.c[this.pool.f(this.id, BASE)] * PAGE; } get size() { return this.pool.c[this.pool.f(this.id, SIZE)] * PAGE; }
  // With threads there is no limit check: another thread may have grown the block since this one last looked.
  sync() { const i = this.inst; if (!i) return; const b = this.base, l = this.pool.c[this.pool.f(this.id, REFS)] > 1 ? 0xffffffff : this.size; if (b !== this.g) { i.exports.__blk_G.value = this.g = b; for (const s of this.sides) s.exports.__blk_G.value = b; } if (l !== this.l) { i.exports.__blk_L.value = this.l = l; for (const s of this.sides) s.exports.__blk_L.value = l; } }
  // a .so linked into this program: same block, same limit, and the table slot of the program's loop-check function
  adopt(s) { const e = s.exports; e.__blk_G.value = this.g; e.__blk_L.value = this.l; e.__blk_T.value = this.slot; this.sides.push(s); if (e.__blk_start) e.__blk_start(); }
  // the loop checks read this word; tickAll sets it, the program clears it and makes a system call
  ticked() { Atomics.store(new Int32Array(this.pool.memory.buffer, this.base - 12, 1), 0, 0); }
  acquire() { this.pool.acquire(this.id); this.held++; this.sync(); } release() { if (this.held > 0) { this.held--; this.pool.release(this.id); } }
  grow(n) { const p = this.pool, until = performance.now() + 20000; for (;;) { const r = p.grow(this.id, n, this.max); this.sync(); if (r >= 0) return r;
    // step aside while waiting, so that another program that is growing can finish
    if (this.size / PAGE + n > Math.min(this.max, p.c[TOTAL] - 2) || performance.now() > until || this.held !== 1) { Atomics.add(p.c, STATS.denied, 1); return -1; }
    Atomics.add(p.c, STATS.waits, 1); this.release(); Atomics.wait(p.c, GEN, Atomics.load(p.c, GEN), 10); this.acquire(); } }
  drop() { while (this.held > 0) this.release(); this.pool.drop(this.id); }
}
