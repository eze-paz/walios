// One shared memory for every program. Each program lives in a block of it: [header page][its memory][spare page].
// A block is "held" while its program runs or Linux copies to or from it. When space runs out, blocks whose programs
// wait in a system call are moved together or copied out by the swap worker; a block that is out comes back, possibly
// somewhere else, before its program or Linux touches it again. How it stays correct, and why: notes/memory.md.
//
// Rules that keep it free of deadlocks:
// - the LOCK is held for finite work only (placing, copying), never while waiting for a program;
// - who waits for a program to let go holds no block itself (except the old block during a fork, which never waits: see alloc);
// - a running program can always be asked to let go: GATE plus its loop-check word (see Pool.want and Block.ticked).
const PAGE = 65536, LOCK = 0, REQ = 2, OP = 3, RID = 4, RBASE = 5, RSIZE = 6, TOTAL = 7, GEN = 15, TOKEN = 18, NOW = 19, HIGH = 20, QUIET = 21, BELL = 22, WAITERS = 23, B0 = 64, STRIDE = 16, MAXB = 1000;
// per block. KEPT: pages of it stored by the swap worker (it may have grown while out). SEQ: counts releases. IN: when it came in (ms). WAIT: since when it waits for room (0: it does not)
const USED = 0, STATE = 1, BASE = 2, SIZE = 3, LAST = 4, REFS = 5, GATE = 6, KEPT = 7, SEQ = 8, IN = 9, WAIT = 10;
// FB, FBLEN: where in the block a display's framebuffer lies (Xvfb's -fbdir mmap; the adapter marks it), for the page to read in place
// (x11-fbuf.js). A marked block is never moved or sent out for others, so the address the page was given stays right.
export const FB = 11, FBLEN = 12;
const BUSY = -1, OUT = -2;                         // STATE: n >= 0 = in memory with n holders
const STAY = 100;                                  // ms a running program keeps its place at least
// The shared memory grows by at least this many pages, so that grows are rare. Only WebKit's Windows build needs it (40 ms per grow); on the Mac a grow takes under 1 ms (penguin-webkit).
export const STEP = 1024;
export const WORDS = 65532;                               // the block's loop-check word is this far before its start, its size 4 bytes after that (fixed by to-block.js: the header page's start)
export const STATS = { outs: 8, ins: 9, outPages: 10, moves: 11, peak: 12, failed: 13, waits: 14, denied: 16, usMoved: 17, asked: 24, blocks: 25, ticks: 26, slid: 27, given: 28, touched: 29 };   // touched: pages ever used and not given back, the real memory this costs
export const ctlBytes = (B0 + STRIDE * MAXB) * 4 + 65536;
// limit: tests use it to make the browser's memory end before `pages`
export function createPool(pages, limit = 65536) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: limit, shared: true }), ctl = new SharedArrayBuffer(ctlBytes);
  new Int32Array(ctl)[TOTAL] = Math.min(pages, 65535); return { memory, ctl };   // never all 4 GB: to-block.js's 'pick' sends a bad address to the last byte, which must not exist
}
// (address, length) -> the pages read as zero and cost no real memory any more; null in a browser without memory.discard
export function freer(memory) { const b = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 2, 127, 127, 0, 2, 11, 1, 1, 101, 1, 109, 2, 3, 1, 128, 128, 4, 3, 2, 1, 0, 7, 5, 1, 1, 100, 0, 0, 10, 11, 1, 9, 0, 32, 0, 32, 1, 252, 18, 0, 11]);
  try { return WebAssembly.validate(b) ? new WebAssembly.Instance(new WebAssembly.Module(b), { e: { m: memory } }).exports.d : null; } catch { return null; } }
// A page that reads as zero costs no real memory as long as nobody writes it, and nothing gives a written page back: zeroing, copying
// and moving pages below never write a page that would stay zero (and reading a page is cheaper than writing it).
const zeroAt = (u8, at) => { const w = new Int32Array(u8.buffer, at, PAGE >> 2); for (let k = 0; k < w.length; k += 8) if ((w[k] | w[k + 1] | w[k + 2] | w[k + 3] | w[k + 4] | w[k + 5] | w[k + 6] | w[k + 7]) !== 0) return false; return true; };
// n pages from byte s to byte d (page aligned, may overlap): the result of copyWithin
const copyPages = (u8, d, s, n) => { if (d === s) return; const one = (k) => { const a = s + k * PAGE, b = d + k * PAGE; if (!zeroAt(u8, a)) u8.copyWithin(b, a, a + PAGE); else if (!zeroAt(u8, b)) u8.fill(0, b, b + PAGE); };
  if (d < s) for (let k = 0; k < n; k++) one(k); else for (let k = n - 1; k >= 0; k--) one(k); };
const ms = () => (Date.now() | 0) || 1;
export class Pool {
  constructor({ memory, ctl }) { this.memory = memory; this.holding = 0; this.c = new Int32Array(ctl, 0, B0 + STRIDE * MAXB); this.dirty = new Uint8Array(ctl, (B0 + STRIDE * MAXB) * 4); }
  f(id, k) { return B0 + id * STRIDE + k; }
  lock() { while (Atomics.compareExchange(this.c, LOCK, 0, 1) !== 0) Atomics.wait(this.c, LOCK, 1, 50); }
  unlock() { Atomics.store(this.c, LOCK, 0); Atomics.notify(this.c, LOCK, 1); }
  locked(f) { this.lock(); try { return f(); } finally { this.unlock(); } }
  // Waits until some block was let go, moved or dropped, at most t ms.
  pause(t) { const c = this.c, g = Atomics.load(c, GEN); Atomics.add(c, WAITERS, 1); Atomics.add(c, STATS.waits, 1); Atomics.wait(c, GEN, g, t); Atomics.sub(c, WAITERS, 1); }
  stir() { const c = this.c; if (Atomics.load(c, WAITERS)) { Atomics.add(c, GEN, 1); Atomics.notify(c, GEN); } }
  ring() { const c = this.c; Atomics.store(c, QUIET, 0); Atomics.add(c, BELL, 1); Atomics.notify(c, BELL); }

  // --- with the lock, up to place()
  ask(op, id, base, size) { const c = this.c; c[OP] = op; c[RID] = id; c[RBASE] = base; c[RSIZE] = size; Atomics.store(c, REQ, 1); Atomics.add(c, BELL, 1); Atomics.notify(c, BELL);
    while (Atomics.load(c, REQ) === 1) Atomics.wait(c, REQ, 1); const r = Atomics.load(c, REQ); Atomics.store(c, REQ, 0); return r === 2; }
  // the blocks in memory, lowest first: [first page with its header, page after its spare page, id]
  resident() { const c = this.c, r = []; for (let i = 0; i < c[HIGH]; i++) { const o = this.f(i, 0); if (c[o + USED] && c[o + BASE] > 0) r.push([c[o + BASE] - 1, c[o + BASE] + c[o + SIZE] + 1, i]); } return r.sort((a, b) => a[0] - b[0]); }
  // The shared memory as this worker sees it, at least `end` bytes long. A worker does not notice by itself that another one enlarged it (grow(0) tells it).
  bytes(end) { if (this.memory.buffer.byteLength < end) this.memory.grow(0); return this.memory.buffer; }
  // Makes the pages up to `end` exist. The browser may refuse: then this is all the memory there is, found out while running.
  reach(end) { const c = this.c; if (this.memory.buffer.byteLength >= end * PAGE) return true; const have = this.memory.grow(0); if (have >= end) return true;
    for (const to of [Math.min(Math.max(end, have + STEP), c[TOTAL]), end]) try { if (to >= end) { this.memory.grow(to - have); return true; } } catch { /* refused */ }
    for (let k = STEP; k >= 1; k >>= 1) try { this.memory.grow(k); } catch { /* take what there is */ }
    const now = this.memory.grow(0); if (now >= end) return true; if (now < c[TOTAL]) c[TOTAL] = now; return false; }
  // Pages [base, base + n) become usable. Those used before are zeroed, except [a, z) counted from base: the caller overwrites these.
  claim(base, n, a = 0, z = 0) { const u8 = new Uint8Array(this.bytes((base + n + 1) * PAGE)), d = this.dirty; if (base + n + 1 > this.c[STATS.peak]) this.c[STATS.peak] = base + n + 1;
    for (let i = base; i < base + n; i++) { if (d[i] && (i < base + a || i >= base + z) && !zeroAt(u8, i * PAGE)) u8.fill(0, i * PAGE, (i + 1) * PAGE); this.touch(i); } return u8; }
  header(base, n) { const h = new Int32Array(this.bytes(base * PAGE), base * PAGE - WORDS, 2); h[0] = 0; h[1] = n * PAGE; this.touch(base - 1); this.touch(base + n); }
  touch(i) { if (!this.dirty[i]) { this.dirty[i] = 1; this.c[STATS.touched]++; } }
  // May this waiting block be moved out now? Not when it just came in and is in use again and again: two programs would only take turns moving.
  idle(id, seen) { const c = this.c, o = this.f(id, 0); if (Atomics.load(c, o + STATE) !== 0) return false; const t = ms(); if (!seen || t - c[o + IN] >= STAY || t - c[o + LAST] >= 20) return true;
    const s = seen.get(id); if (s && s[0] === c[o + SEQ]) return t - s[1] >= 2; seen.set(id, [c[o + SEQ], t]); return false; }
  evict(id) { const c = this.c, o = this.f(id, 0); if (Atomics.compareExchange(c, o + STATE, 0, BUSY) !== 0) return false;
    const ok = this.sendOut(id, c[o + BASE], c[o + SIZE]); Atomics.store(c, o + STATE, ok ? OUT : 0); Atomics.notify(c, o + STATE); return ok; }
  sendOut(id, base, n) { const c = this.c, o = this.f(id, 0); if (!this.ask(1, id, base, n)) return false; c[STATS.outs]++; c[STATS.outPages] += n; c[o + KEPT] = n; c[o + BASE] = 0; return true; }
  // Moves a waiting block to a lower place inside the same run of free space and waiting blocks.
  slide(id, to) { const c = this.c, o = this.f(id, 0), from = c[o + BASE], n = c[o + SIZE]; if (from === to) return true; if (Atomics.compareExchange(c, o + STATE, 0, BUSY) !== 0) return false;
    this.claim(to, n, 0, n); copyPages(new Uint8Array(this.bytes((Math.max(from, to) + n) * PAGE)), to * PAGE, from * PAGE, n); this.header(to, n); c[o + BASE] = to; c[STATS.slid]++; Atomics.store(c, o + STATE, 0); Atomics.notify(c, o + STATE); return true; }
  // Finds room for n pages with a header and a spare page, or for `fixed`: exactly there. Returns the first page, -1 when nothing fits now.
  // can(id): whether a block may make way. Cheapest first: a free place, waiting blocks moved together, waiting blocks moved out.
  place(n, seen, { self = -1, fixed = 0, can = (id) => this.idle(id, seen), slide = true } = {}) { const c = this.c, need = n + 2, may = can; can = (id) => !c[this.f(id, FB)] && may(id);
    for (;;) { const total = c[TOTAL]; if (need > total) return -1;
      const R = this.resident().filter((r) => !fixed || r[2] !== self), N = R.length, start = (i) => (i ? R[i - 1][1] : 0), stop = (i) => (i < N ? R[i][0] : total), top = c[STATS.peak]; let hit = 0;
      if (fixed) { const near = R.filter((r) => r[1] > fixed - 1 && r[0] < fixed + n + 1); if (fixed + n + 1 > total || !near.every((r) => can(r[2])) || !near.every((r) => this.evict(r[2]))) return -1; hit = fixed; }
      else {
        // free places, lowest first, with room to grow if possible; memory never used before only when nothing else will do cheaply
        for (const gap of [Math.max(48, n >> 2), 48, 0]) { for (let i = 0; i <= N && !hit; i++) if (Math.min(stop(i), Math.max(top, start(i))) - start(i) >= need + gap) hit = start(i) + 1; if (hit) break; }
        let fresh = 0; if (!hit) for (const gap of [Math.max(48, n >> 2), 48, 0]) { for (let i = 0; i <= N && !fresh; i++) if (stop(i) - start(i) >= need + gap) fresh = start(i) + 1; if (fresh) break; }
        let best = null; if (!hit) for (let i = 0; i <= N; i++) { let pages = 0, young = -2147483648, j = i;   // the blocks i .. j - 1 make way
          for (;; j++) { const end = fresh ? Math.min(stop(j), Math.max(top, start(i))) : stop(j); if (j > i && end - start(i) >= need + pages && slide) { const cost = pages; if ((!fresh || cost <= n >> 2) && (!best || cost < best.cost)) best = { slide: true, i, j, cost }; break; }
            if (j > i && end - start(i) >= need && !fresh) { const cost = 2 * pages + Math.max(0, 1000 - Math.max(0, ms() - young)); if (!best || cost < best.cost) best = { i, j, cost }; }
            if (j >= N || !can(R[j][2])) break; const o = this.f(R[j][2], 0); pages += R[j][1] - R[j][0]; young = Math.max(young, c[o + LAST]); if (pages > (fresh ? n >> 2 : total)) break; } }
        if (!hit && fresh && !best) hit = fresh;
        if (!hit) { if (!best) return -1;
          if (best.slide) { let to = start(best.i); for (let k = best.i; k < best.j; k++) { const id = R[k][2], b = to + 1; if (!this.slide(id, b)) break; to = b + c[this.f(id, SIZE)] + 1; } continue; }
          for (let k = best.i; k < best.j; k++) if (!this.evict(R[k][2])) { if (Atomics.load(c, this.f(R[k][2], STATE)) === 0) return -1; break; }   // refused: no room to store it
          continue; }
      }
      if (this.reach(hit + n + 1)) return hit; } }

  // Asks every running program to enter Linux soon. Skipped while somebody is moving blocks. Returns how many run.
  tickAll() { const c = this.c; if (Atomics.compareExchange(c, LOCK, 0, 1) !== 0) return 1; let n = 0; try { for (let i = 0; i < c[HIGH]; i++) if (this.poke(i)) n++; } finally { this.unlock(); } c[STATS.ticks]++; return n; }
  poke(id) { const c = this.c, o = this.f(id, 0); if (!c[o + USED] || Atomics.load(c, o + STATE) <= 0) return false; if (c[o + BASE] <= 0) return true;
    const at = c[o + BASE] * PAGE - WORDS; Atomics.store(new Int32Array(this.bytes(at + 4), at, 1), 0, 1); return true; }
  anyRuns() { const c = this.c; for (let i = 0; i < c[HIGH]; i++) { const o = this.f(i, 0); if (c[o + USED] && Atomics.load(c, o + STATE) > 0) return true; } return false; }
  // Gives free pages back to the computer, in browsers that can (see freer).
  giveBack(give) { const c = this.c; this.locked(() => { const busy = new Uint8Array(c[STATS.peak] + 2); for (const [a, b] of this.resident()) busy.fill(1, a, b);
    for (let i = 1; i < busy.length; i++) { if (busy[i] || !this.dirty[i]) continue; let j = i; while (j < busy.length && !busy[j] && this.dirty[j]) j++; try { give(i * PAGE, (j - i) * PAGE); } catch { return; } this.dirty.fill(0, i, j); c[STATS.given] += j - i; c[STATS.touched] -= j - i; i = j; } }); }
  // Waits until nobody holds the blocks in ids (their gates are closed, so nobody takes them again). The caller holds none of them.
  want(ids, until) { const c = this.c; let spin = 0; for (;;) { const left = ids.filter((id) => c[this.f(id, USED)] && Atomics.load(c, this.f(id, STATE)) > 0); if (!left.length) return true; if (performance.now() > until) return false;
    this.locked(() => left.forEach((id) => this.poke(id))); Atomics.add(c, STATS.asked, 1); this.pause(spin++ < 5 ? 0.2 : 1); } }
  close(id) { return Atomics.compareExchange(this.c, this.f(id, GATE), 0, 1) === 0; }
  open(id) { const g = this.f(id, GATE); Atomics.store(this.c, g, 0); Atomics.notify(this.c, g); }

  // --- without the lock
  // A new block, held once by the caller; -1 when nothing fits. from: pages at the start of copyFrom that need no copy (dead stack).
  // A copy never waits for room, because the caller holds the block it copies: it starts moved out instead (allocOut).
  alloc(n, copyFrom, from = 0) { const c = this.c; this.allocOut = false;
    const id = this.locked(() => { if (n + 2 > c[TOTAL]) return -1; let id = 0; while (id < MAXB && c[this.f(id, USED)]) id++; if (id >= MAXB) return -1;
      const o = this.f(id, 0); for (let k = 1; k < STRIDE; k++) c[o + k] = 0; c[o + SIZE] = n; c[o + REFS] = 1; c[o + STATE] = OUT; c[o + LAST] = c[NOW] = ms();
      if (copyFrom !== undefined) { const b = this.place(n, null); if (b > 0) { const s = c[this.f(copyFrom, BASE)] * PAGE; this.claim(b, n, from, n); copyPages(new Uint8Array(this.bytes(Math.max(b * PAGE, s) + n * PAGE)), (b + from) * PAGE, s + from * PAGE, n - from); this.header(b, n); c[o + BASE] = b; c[o + IN] = ms(); c[o + STATE] = 1; }
        else if (this.sendOutCopy(id, c[this.f(copyFrom, BASE)], n)) this.allocOut = true; else return -1; }
      if (id >= c[HIGH]) c[HIGH] = id + 1; c[STATS.blocks]++; Atomics.store(c, o + USED, 1); return id; });
    if (id < 0) { Atomics.add(c, STATS.failed, 1); return -1; }
    if (copyFrom === undefined) { if (!this.acquire(id)) { this.drop(id); Atomics.add(c, STATS.failed, 1); return -1; } } else if (!this.allocOut) this.awake(); return id; }
  sendOutCopy(id, base, n) { const c = this.c; if (!this.ask(1, id, base, n)) return false; c[STATS.outs]++; c[STATS.outPages] += n; c[this.f(id, KEPT)] = n; return true; }
  awake() { if (Atomics.load(this.c, QUIET)) this.ring(); }

  // Holds the block; brings it in first if it is out. False only for a new block that turns out not to fit. `nested`: this worker holds it already, so it must not stop at the gate.
  acquire(id, nested) { const c = this.c, s = this.f(id, STATE), g = this.f(id, GATE); for (;;) { const v = Atomics.load(c, s);
    if (v >= 0) { if (!nested && Atomics.load(c, g)) { Atomics.wait(c, g, 1, 50); continue; } if (Atomics.compareExchange(c, s, v, v + 1) === v) { if (Atomics.load(c, QUIET)) this.ring(); return true; } continue; }
    if (v === BUSY) { Atomics.wait(c, s, BUSY, 100); continue; }
    if (Atomics.compareExchange(c, s, OUT, BUSY) === OUT) return this.bring(id); } }
  release(id) { const c = this.c, o = this.f(id, 0); c[o + LAST] = c[NOW]; c[o + SEQ]++; if (Atomics.sub(c, o + STATE, 1) === 1 && Atomics.load(c, WAITERS)) this.stir(); }
  // Holds it only if that needs no waiting.
  tryAcquire(id) { const c = this.c, s = this.f(id, STATE); return !Atomics.load(c, this.f(id, GATE)) && Atomics.compareExchange(c, s, 0, 1) === 0; }

  // The caller made the block BUSY; it ends up in memory with one holder. Waits as long as it takes: Linux may be in the middle of a copy,
  // so there is nothing to fail with. It always ends while programs can be stored, because each running program is asked to make way in turn.
  bring(id) { const c = this.c, o = this.f(id, 0), seen = new Map(), t0 = performance.now(); let mine = false, said = false; c[o + WAIT] = ms(); this.awake();
    const settle = (b) => { const n = c[o + SIZE], k = c[o + KEPT]; this.claim(b, n, 0, k); if (k && !this.ask(2, id, b, k)) { Atomics.store(c, o + STATE, OUT); throw new Error('a program moved out could not be read back'); }
      this.header(b, n); if (k) c[STATS.ins]++; c[o + KEPT] = 0; c[o + BASE] = b; c[o + IN] = ms(); c[o + LAST] = c[NOW]; c[o + WAIT] = 0; Atomics.store(c, o + STATE, 1); Atomics.notify(c, o + STATE); return true; };
    try { for (;;) {
      const r = this.locked(() => { c[NOW] = ms();
        if (c[o + SIZE] + 2 > c[TOTAL]) { if (!c[o + KEPT]) { c[o + WAIT] = 0; Atomics.store(c, o + STATE, OUT); return -1; } c[o + SIZE] = c[o + KEPT]; }   // it grew while out, then the browser's limit was found: back to the old size, grow() sees that
        const b = this.place(c[o + SIZE], seen); if (b > 0) return settle(b) ? 1 : 0; if (!mine) mine = this.oldest(id) && Atomics.compareExchange(c, TOKEN, 0, id + 1) === 0; return 0; }); if (r) return r > 0;
      if (mine && this.squeeze(c[o + SIZE], settle)) return true;
      if (!said && performance.now() - t0 > 20000) { said = true; console.error('[pool] a program has waited 20 s for room'); }
      this.pause(mine ? 2 : 5); } }
    finally { if (mine) Atomics.store(c, TOKEN, 0); this.stir(); } }
  oldest(id) { const c = this.c, w = c[this.f(id, WAIT)]; for (let i = 0; i < c[HIGH]; i++) { const o = this.f(i, 0); if (i !== id && c[o + USED] && c[o + WAIT] && (c[o + WAIT] - w < 0 || (c[o + WAIT] === w && i < id))) return false; } return true; }
  // Running programs make way, those that had their turn. Only one waiting program at a time does this (TOKEN).
  squeeze(n, settle) { const c = this.c, ids = []; const t = ms();
    const turn = (id) => { const o = this.f(id, 0), s = Atomics.load(c, o + STATE); return s >= 0 && !c[o + FB] && t - c[o + IN] >= STAY && (!Atomics.load(c, o + GATE) || ids.includes(id)); };
    if (!this.locked(() => { const w = this.window(n, turn); if (!w) return false; for (const id of w) if (this.close(id)) ids.push(id); if (ids.length === w.length) return true; ids.splice(0).forEach((id) => this.open(id)); return false; })) return false;
    try { if (!this.want(ids, performance.now() + 2000)) return false;
      return this.locked(() => { const b = this.place(n, null, { can: (id) => Atomics.load(c, this.f(id, STATE)) === 0, slide: true }); return b > 0 && settle(b); }); }
    finally { ids.forEach((id) => this.open(id)); this.stir(); } }
  // The neighbouring blocks that are cheapest to move so that n pages fit.
  window(n, can) { const c = this.c, R = this.resident(), total = c[TOTAL]; let best = null; for (let i = 0; i < R.length; i++) { let pages = 0; const a = i ? R[i - 1][1] : 0;
    for (let j = i; j < R.length && can(R[j][2]); j++) { pages += R[j][1] - R[j][0]; if ((j + 1 < R.length ? R[j + 1][0] : total) - a >= n + 2) { if (!best || pages < best.pages) best = { pages, ids: R.slice(i, j + 1).map((r) => r[2]) }; break; } } } return best && best.ids; }

  // For `blk`, held by the caller: add pages. Returns the old size in pages, or -1 (the program gets ENOMEM). Other threads of the
  // program let go meanwhile, so each looks at the new size (its limit) before it runs on, and nobody uses an old address.
  grow(blk, add) { const c = this.c, id = blk.id, o = this.f(id, 0); if (!add) return c[o + SIZE]; if (c[o + SIZE] + add > blk.max || c[o + SIZE] + add + 2 > c[TOTAL]) return this.deny();
    const had = blk.held, stay = this.holding > had, until = performance.now() + 20000; let gate = false;
    if (had !== 1 || Atomics.compareExchange(c, o + STATE, 1, BUSY) !== 1) { while (blk.held > 0) blk.release();
      while (!(gate = this.close(id))) { Atomics.wait(c, o + GATE, 1, 50); if (performance.now() > until) break; }
      let got = false; while (gate && !got) { const v = Atomics.load(c, o + STATE); if (v === 0 || v === OUT) got = Atomics.compareExchange(c, o + STATE, v, BUSY) === v; else if (v === BUSY) Atomics.wait(c, o + STATE, BUSY, 50); else if (!this.want([id], until)) break; }
      if (!got) { if (gate) this.open(id); for (let i = 0; i < had; i++) blk.acquire(); return this.deny(); } }
    blk.held = 0; let old = c[o + SIZE], ok = false, out = true; const seen = new Map(), soon = performance.now() + (c[o + FB] ? 3000 : 10);
    try { if (old + add <= blk.max && old + add + 2 <= c[TOTAL]) for (;;) { const r = this.locked(() => this.resize(id, old + add, seen, performance.now() > soon, stay)); if (r) { ok = r > 0; break; } this.pause(1); } }
    finally { out = !c[o + BASE]; if (!ok) old = -1; if (!out) blk.held = 1; Atomics.store(c, o + STATE, out ? OUT : 1); Atomics.notify(c, o + STATE); if (gate) this.open(id); this.stir(); }
    while (blk.held < had) blk.acquire(); while (blk.held > had) blk.release(); return ok && c[o + SIZE] >= old + add ? old : this.deny(); }
  deny() { Atomics.add(this.c, STATS.denied, 1); return -1; }
  // Waiting blocks in the way of block `self` growing in place to n pages go elsewhere, if that is less to copy than the growing block.
  // 1: done, 0: no, -1: not now, one of them runs at this moment.
  aside(self, n) { const c = this.c, b = c[this.f(self, BASE)], from = b - 1, to = b + n + 1; if (to > c[TOTAL]) return 0; const R = this.resident(), near = R.filter((r) => r[2] !== self && r[1] > from && r[0] < to);
    if ((near.reduce((s, r) => s + r[1] - r[0], 0) > c[this.f(self, SIZE)] && !c[this.f(self, FB)]) || near.some((r) => c[this.f(r[2], FB)])) return 0; if (!near.every((r) => Atomics.load(c, this.f(r[2], STATE)) === 0)) return -1;
    for (const r of near) { const need = r[1] - r[0], at = [...this.resident().filter((x) => x[2] !== r[2]), [from, to]].sort((x, y) => x[0] - y[0]); let p = 0; for (const x of [...at, [c[TOTAL]]]) { if (x[0] - p >= need) break; if (x[1] > p) p = x[1]; }
      if (p + need > c[TOTAL] || !this.reach(p + need) || !this.slide(r[2], p + 1)) return 0; } return 1; }
  // 1: done, 0: not now, -1: cannot. With the lock; nobody else uses the block. last: rather move it out than wait longer (stay: but not while this worker holds another block).
  resize(id, n, seen, last, stay) { const c = this.c, o = this.f(id, 0), b = c[o + BASE], old = c[o + SIZE]; if (!b) { c[o + SIZE] = n; return 1; } if (n + 2 > c[TOTAL]) return -1;
    const x = this.resident().find((r) => r[0] >= b + old), wide = () => { this.claim(b + old, n - old); this.header(b, n); c[o + SIZE] = n; return 1; };
    const a = !x || x[0] >= b + n + 1 ? 1 : this.aside(id, n); if (a < 0 && (old > 256 || c[o + FB]) && !last) return 0;   // better wait a moment than copy a big program, or move a display (the page reads it in place)
    if (a > 0 && b + n + 1 <= c[TOTAL] && this.reach(b + n + 1)) return wide();
    let h = this.place(n, seen, { self: id }); if (h > 0) { this.claim(h, n, 0, old); copyPages(new Uint8Array(this.bytes((Math.max(h, b) + old) * PAGE)), h * PAGE, b * PAGE, old); this.header(h, n); c[o + BASE] = h; c[o + SIZE] = n; c[STATS.moves]++; return 1; }
    h = this.place(n, seen, { self: id, fixed: b }); if (h > 0) return wide();
    if (!last) return 0; if (stay || n + 2 > c[TOTAL] || !this.sendOut(id, b, old)) return -1; c[o + SIZE] = n; return 1; }

  // The display's framebuffer, if a block in memory has one: { base, len } in bytes of the shared memory, or null.
  display() { const c = this.c; for (let i = 0; i < c[HIGH]; i++) { const o = this.f(i, 0); if (c[o + USED] && c[o + FB] && c[o + BASE] > 0 && Atomics.load(c, o + STATE) !== OUT) return { base: c[o + BASE] * PAGE + c[o + FB], len: c[o + FBLEN], id: i }; } return null; }
  ref(id) { Atomics.add(this.c, this.f(id, REFS), 1); }
  drop(id) { const c = this.c, o = this.f(id, 0); if (Atomics.sub(c, o + REFS, 1) !== 1) return; this.locked(() => { if (c[o + KEPT]) this.ask(3, id, 0, 0); c[o + KEPT] = c[o + BASE] = 0; c[STATS.blocks]--; Atomics.store(c, o + USED, 0); while (c[HIGH] > 0 && !c[this.f(c[HIGH] - 1, USED)]) c[HIGH]--; }); this.stir(); }
}
// One worker's use of one block.
// tells a converted module where its block starts and ends (modules of the first converter exported the two globals)
const place = (e, g, l) => { if (e.__blk_set) e.__blk_set(g, l); else { e.__blk_G.value = g; e.__blk_L.value = l; } };
export class Block {
  constructor(pool, id, max) { this.pool = pool; this.id = id; this.max = max; this.h = 0; this.inst = null; this.sides = []; this.g = this.l = -1; }
  get base() { return this.pool.c[this.pool.f(this.id, BASE)] * PAGE; } get size() { return this.pool.c[this.pool.f(this.id, SIZE)] * PAGE; }
  get held() { return this.h; } set held(n) { this.pool.holding += n - this.h; this.h = n; }   // the pool counts what this worker holds
  // The program's limit and place. Both change only while no thread holds the block, and each thread comes through here when it takes it.
  sync() { const i = this.inst; if (!i) return; const b = this.base, l = this.size; if (b !== this.g || l !== this.l) { this.g = b; this.l = l; for (const s of [i, ...this.sides]) place(s.exports, b, l); } }
  // a .so linked into this program: same block, same limit, and the table slot of the program's loop-check function
  adopt(s) { const e = s.exports; place(e, this.g, this.l); e.__blk_T.value = this.slot; this.sides.push(s); if (e.__blk_start) e.__blk_start(); }
  // The loop checks read this word; poke() sets it, the program clears it and makes a system call. If somebody needs the block, it lets go here first.
  ticked() { const p = this.pool, n = this.held; Atomics.store(new Int32Array(p.bytes(this.base), this.base - WORDS, 1), 0, 0); if (n && Atomics.load(p.c, p.f(this.id, GATE))) { while (this.held > 0) this.release(); while (this.held < n) this.acquire(); } }
  acquire() { this.pool.acquire(this.id, this.held > 0); this.held++; this.sync(); } release() { if (this.held > 0) { this.held--; this.pool.release(this.id); } }
  tryAcquire() { if (!this.pool.tryAcquire(this.id)) return false; this.held++; this.sync(); return true; }
  grow(n) { const r = this.pool.grow(this, n); this.sync(); return r; }
  drop() { while (this.held > 0) this.release(); this.pool.drop(this.id); }
}
