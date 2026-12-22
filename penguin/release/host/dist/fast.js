// Fast program start. Workers are not ended when their program ends: each resets itself while nobody waits for
// it (new kernel instance, cleaned memory, program instance ready) and takes the next program. A worker that starts
// a program hands it straight to an idle worker over a port of its own; the page is only asked for new workers.
// Compiled programs are kept, found again by comparing the whole file, and given to every worker.
const PAGE = 65536, IDLE = 0, NEXT = 1, HELD = 2, HOLD = 3, STARTS = 4, KSTARTS = 5, MAXID = 60000, ST = 16, GONE = 0, READY = 1, BUSY = 2, FULL = 3;   // FULL: idle, with an empty memory and a program instance ready
export const KEEP = 12, SPARE_PAGES = 512;          // idle workers kept; a program that grew past 32 MB takes its worker with it
// Rest: after REST_MS without a program start (kernel threads that come and go do not count), idle workers beyond REST_KEEP end (each costs a few MB: a JavaScript VM and a kernel instance,
// and a FULL one a spare block). The next start makes new ones as needed. globalThis.PENGUIN_REST_MS (default 5000, 0: never; it was 20000 with a 5 s tick, so the XFCE desktop still held 13 idle workers, about 170 MB, 20 s after it was drawn) and PENGUIN_REST_KEEP
// (default 2), read when the machine boots, change it.
// SLOTS: scratch places for comparing a program being started with those kept, 256 KB each; every one used becomes dirty for good (64 cost 16 MB)
const SLOTS = 8, CHUNK = 262144, IMAGES = SLOTS * CHUNK, IMAGES_MAX = 2048 * PAGE, MAXIMG = 256;
// (a, b, n) -> 1 when the n bytes at a and b are the same
const SAME = Uint8Array.from([0,97,115,109,1,0,0,0, 1,8,1,96,3,127,127,127,1,127, 2,11,1,1,101,1,109,2,3,1,128,128,4, 3,2,1,0, 7,5,1,1,99,0,0,
  10,77,1,75,0, 2,64, 2,64, 3,64, 32,2,65,8,73,13,1, 32,0,41,3,0,32,1,41,3,0,82,13,2, 32,0,65,8,106,33,0, 32,1,65,8,106,33,1, 32,2,65,8,107,33,2, 12,0, 11, 11,
  3,64, 32,2,69,4,64,65,1,15,11, 32,0,45,0,0,32,1,45,0,0,71,13,1, 32,0,65,1,106,33,0, 32,1,65,1,106,33,1, 32,2,65,1,107,33,2, 12,0, 11, 11, 65,0, 11]);
{ let i = SAME.indexOf(10, 42); const body = SAME.length - i - 4; SAME[i + 1] = body + 2; SAME[i + 3] = body; }
export const createShared = () => ({ table: new SharedArrayBuffer((ST + MAXID) * 4), images: new WebAssembly.Memory({ initial: IMAGES / PAGE, maximum: IMAGES_MAX / PAGE, shared: true }), index: new SharedArrayBuffer((16 + SLOTS + MAXIMG * 8) * 4) });

// --- the page: makes workers, passes ports on, gives every worker each compiled program
import { hibPage } from "./hib.js";
export function createFleet(spawn, base, want) {
  // When nothing has started for a while, every worker forgets its compiled programs
  // (the WebAssembly.Module objects are the cost; the next start compiles again).
  // FLEET_IMG_DROP ms, 0 = never. Only while every worker is idle.
  const imgDrop = +(globalThis.FLEET_IMG_DROP ?? 15000);
  let lastStart = Date.now(), dropped = false;
  const allIdle = (t) => { const n = Math.min(Atomics.load(t, NEXT), 60000); for (let i = 0; i < n; i++) { const st = Atomics.load(t, ST + i); if (st !== GONE && st !== READY && st !== FULL) return false; } return true; };
  const shared = createShared(), t = new Int32Array(shared.table), all = new Map(), modules = [], libs = []; let closed = false, later = false;
  // for memory reports: the images memory, MB reserved, MB of non-zero 64 KB pages, MB of programs kept, programs kept, workers alive
  globalThis.__penguinImages = () => { const u = new Int32Array(shared.images.buffer), x = new Int32Array(shared.index); let nz = 0; for (let p = 0; p < u.length; p += 16384) for (let i = p; i < p + 16384; i++) if (u[i]) { nz++; break; }
    return { imagesMB: Math.round(u.length / 262144), imagesNonzeroMB: Math.round(nz / 16), imagesKeptMB: Math.round(x[2] / 1048576), imagesKept: x[1], fleet: all.size, idle: Atomics.load(t, IDLE) }; };
  // How many idle workers may hold a memory. WebKit crashes the page when many memories of 2 GB are reserved at once.
  // In the one shared memory: one for every 64 MB of it.
  t[HOLD] = base.pool ? Math.min(KEEP, new Int32Array(base.pool.ctl)[7] >> 10) : globalThis.SPARE_MEMORIES ?? (/AppleWebKit/.test(globalThis.navigator?.userAgent || '') && !/Chrom/.test(navigator.userAgent) ? 2 : KEEP);
  const add = (id, idle) => { Atomics.store(t, ST + id, BUSY); const w = spawn((m) => on(id, m)); if (!w) return { post() {} }; all.set(id, w); w.post({ type: 'setup', id, idle, shared, modules, libs, ...base }); return w; };   // an idle one says READY itself
  const refill = () => { if (later || closed || resting) return; later = true; setTimeout(() => { later = false; if (closed) return; for (let n = want - Atomics.load(t, IDLE) - pending; n > 0; n--) { pending++; add(Atomics.add(t, NEXT, 1), true); } }, 0); };
  const REST_MS = globalThis.PENGUIN_REST_MS ?? 5000, REST_KEEP = globalThis.PENGUIN_REST_KEEP ?? 2;
  let pending = 0, resting = false, seen = -1, quiet = Date.now();
  // the machine rests: idle workers beyond REST_KEEP end, READY ones before FULL ones (those have a program memory ready)
  const rest = () => { let idle = Atomics.load(t, IDLE);
    for (const want of [READY, FULL]) for (const [id, w] of all) { if (idle <= REST_KEEP) return; if (Atomics.compareExchange(t, ST + id, want, BUSY) === want) { Atomics.sub(t, IDLE, 1); idle--; globalThis.__penguinRested = (globalThis.__penguinRested || 0) + 1; w.post({ type: 'rest' }); } } };
  globalThis.__penguinStarts = () => [Atomics.load(t, STARTS), Atomics.load(t, KSTARTS)];   // programs and kernel threads started, for memory reports
  const wake = () => { if (resting) { resting = false; refill(); } };
  const tick = REST_MS > 0 && setInterval(() => { if (closed) { clearInterval(tick); return; } const s = Atomics.load(t, STARTS);
    if (s !== seen) { seen = s; quiet = Date.now(); wake(); } else if (Date.now() - quiet >= REST_MS) { resting = true; rest(); } }, Math.max(250, Math.min(1000, REST_MS >> 2))); tick?.unref?.();
  function on(id, m) { switch (m.type) {
    case 'fast_link': { let w = all.get(m.to); if (m.add) { w = add(m.to, false); refill(); } w?.post({ type: 'link', port: m.port }, [m.port]); return true; }
    case 'fast_ready': pending--; return true;
    case 'fast_refill': refill(); return true;
    case 'fast_module': modules.push([m.i, m.module]); for (const [k, w] of all) if (k !== id) w.post({ type: 'module', i: m.i, module: m.module }); return true;
    case 'fast_lib': libs.push([m.k, m.v]); for (const [k, w] of all) if (k !== id) w.post({ type: 'lib', k: m.k, v: m.v }); return true;   // a shared library compiled (ld-cache.js)
    case 'hib': hibMsg(m, id); return true;
    case 'fast_gone': all.delete(id); refill(); return true; } return false; }
  if (imgDrop) { const timer = setInterval(() => { if (closed || dropped) return; if (Date.now() - lastStart < imgDrop || !allIdle(t)) return; dropped = true; modules.length = 0; for (const [, w] of all) w.post({ type: 'module_drop' }); }, Math.min(imgDrop, 5000)).unref?.(); }
  let me; const hibMsg = hibPage(base, (init) => me.start(init));
  return me = { open: refill, start(init) { lastStart = Date.now(); dropped = false; Atomics.add(t, init.user ? STARTS : KSTARTS, 1); for (const [id, w] of all) if (Atomics.compareExchange(t, ST + id, READY, BUSY) === READY || Atomics.compareExchange(t, ST + id, FULL, BUSY) === FULL) { Atomics.sub(t, IDLE, 1); w.post(init); refill(); return; } add(Atomics.add(t, NEXT, 1), false).post(init); refill(); },
    close: () => { closed = true; } };
}

// --- a worker
export class Crew {
  constructor(m, post, listen) { this.id = m.id; this.post = post; this.listen = listen; this.t = new Int32Array(m.shared.table); this.links = new Map(); }
  // A program goes to a worker that has a memory ready, a kernel thread to one that has not; any idle worker will do.
  send(init) { Atomics.add(this.t, init.user ? STARTS : KSTARTS, 1); const t = this.t, first = init.user ? FULL : READY, claim = (id, s) => Atomics.compareExchange(t, ST + id, s, BUSY) === s;
    for (const want of [first, READY + FULL - first]) {
      for (const [id, p] of this.links) { const s = Atomics.load(t, ST + id); if (s === GONE) { this.links.delete(id); p.close(); } else if (s === want && claim(id, s)) { this.took(); p.postMessage(init); return; } }
      const n = Math.min(Atomics.load(t, NEXT), MAXID); for (let i = n - 1; i >= 0 && Atomics.load(t, IDLE) > 0; i--) if (Atomics.load(t, ST + i) === want && claim(i, want)) { this.took(); this.join(i, false, init); return; } }
    const to = Atomics.add(t, NEXT, 1); if (to >= MAXID) throw new Error('out of worker numbers'); Atomics.store(t, ST + to, BUSY); this.join(to, true, init); }
  join(to, add, init) { const c = new MessageChannel(); this.post({ type: 'fast_link', to, add, port: c.port1 }, [c.port1]); c.port2.postMessage(init); this.links.set(to, c.port2); }
  took() { if (Atomics.sub(this.t, IDLE, 1) === KEEP >> 1) this.post({ type: 'fast_refill' }); }
  link(port, on) { this.listen(port, { message: on }); port.start?.(); }
  keep() { return Atomics.load(this.t, IDLE) < KEEP; }
  hold() { if (Atomics.add(this.t, HELD, 1) < this.t[HOLD]) return true; this.letGo(); return false; }   // may this worker keep its memory while idle?
  letGo() { Atomics.sub(this.t, HELD, 1); }
  ready(full) { Atomics.add(this.t, IDLE, 1); Atomics.store(this.t, ST + this.id, full ? FULL : READY); }
  gone() { Atomics.store(this.t, ST + this.id, GONE); this.post({ type: 'fast_gone' }); }
}

// Programs already compiled. The bytes are compared as Linux hands them over, so a changed file is never mistaken for an old one.
// A program of BIG bytes or more is not kept: its fingerprint is (hash64, two 32-bit lanes over all its bytes, and its size). Keeping
// the bytes of the desktop's programs cost 114 MB for good; a fingerprint costs about 0.5 ms per MB when it runs again (a compare about 0.2).
// index: [0] lock, [1] count, [2] bytes used, [16..] scratch slots in use, then per program: offset (-1: fingerprint only), size, smallest and
// largest memory, 1 + stack top (0: not known yet), the fingerprint's two words
export const BIG = 4 << 20;
export function hash64(u8) { const w = new Int32Array(u8.buffer, u8.byteOffset, u8.length >> 2); let a = 0x9e3779b9 ^ u8.length, c = 0x85ebca6b, d = 0xc2b2ae35, e = 0x27d4eb2f;
  const m = w.length & ~3; let i = 0; for (; i < m; i += 4) { a = Math.imul(a ^ w[i], 0x9e3779b1); c = Math.imul(c ^ w[i + 1], 0x85ebca77); d = Math.imul(d ^ w[i + 2], 0xc2b2ae3d); e = Math.imul(e ^ w[i + 3], 0x27d4eb2f);
    a = (a << 13) | (a >>> 19); c = (c << 15) | (c >>> 17); d = (d << 11) | (d >>> 21); e = (e << 17) | (e >>> 15); }
  for (; i < w.length; i++) a = Math.imul(a ^ w[i], 0x9e3779b1); for (let k = w.length << 2; k < u8.length; k++) c = Math.imul(c ^ u8[k], 0x85ebca77);
  return [a ^ Math.imul(d, 3) ^ Math.imul(e, 7), c ^ Math.imul(e, 5) ^ Math.imul(d, 11)]; }
export class Images {
  constructor(shared, post) { this.m = shared.images; this.x = new Int32Array(shared.index); this.post = post; this.mods = new Map(); this.ids = new WeakMap(); this.same = new WebAssembly.Instance(new WebAssembly.Module(SAME), { e: { m: shared.images } }).exports.c; }
  add(i, module) { if (!this.mods.has(i)) { this.mods.set(i, module); this.ids.set(module, i); } }
  forget() { this.mods.clear(); this.ids = new WeakMap(); }
  e(i, k) { return this.x[16 + SLOTS + i * 8 + k]; }
  u8() { const end = IMAGES + Atomics.load(this.x, 2); if (this.m.buffer.byteLength < end) this.m.grow(0); return new Uint8Array(this.m.buffer); }
  begin(size) { this.size = size; this.buf = null; this.at = 0; this.fp = null; this.cand = size >= BIG ? -1 : this.next(0); if (this.cand < 0) this.buf = new Uint8Array(size); }
  next(i) { for (const n = Atomics.load(this.x, 1); i < n; i++) if (this.e(i, 1) === this.size && this.e(i, 0) >= 0 && this.mods.has(i)) return i; return -1; }
  write(kernel, from, to, n) {
    if (this.buf) { if (to > this.size - n) return -22; this.buf.set(new Uint8Array(kernel, from, n), to); return 0; }
    if (to !== this.at || to + n > this.size || n > CHUNK) { this.miss(-1); return this.write(kernel, from, to, n); }
    const u = this.u8(); let s = this.id % SLOTS | 0; while (Atomics.compareExchange(this.x, 16 + s, 0, 1) !== 0) s = (s + 1) % SLOTS;
    u.set(new Uint8Array(kernel, from, n), s * CHUNK);
    while (this.cand >= 0 && !this.same(s * CHUNK, this.e(this.cand, 0) + to, n)) { const old = this.e(this.cand, 0); let c = this.next(this.cand + 1); while (c >= 0 && !this.same(old, this.e(c, 0), to)) c = this.next(c + 1); if (c < 0) this.miss(old); else this.cand = c; }
    Atomics.store(this.x, 16 + s, 0); if (this.buf) return this.write(kernel, from, to, n); this.at = to + n; return 0; }
  miss(old) { if (old < 0) old = this.e(this.cand, 0); this.buf = new Uint8Array(this.size); this.buf.set(new Uint8Array(this.u8().buffer, old, this.at)); this.cand = -1; }
  hit() { if (this.size >= BIG && this.buf) { const f = (this.fp = hash64(this.buf)), n = Atomics.load(this.x, 1); this.fpOf = this.buf;
      for (let i = 0; i < n; i++) if (this.e(i, 0) === -1 && this.e(i, 1) === this.size && this.e(i, 5) === f[0] && this.e(i, 6) === f[1] && this.mods.has(i)) { this.buf = this.fpOf = this.fp = null; return { module: this.mods.get(i), min: this.e(i, 2), max: this.e(i, 3) }; }
      return null; }
    if (this.buf || this.cand < 0 || this.at !== this.size) return null; const i = this.cand; return { module: this.mods.get(i), min: this.e(i, 2), max: this.e(i, 3) }; }
  top(i, v) { const o = 16 + SLOTS + i * 8 + 4; if (v !== undefined) Atomics.store(this.x, o, v + 1); return Atomics.load(this.x, o) - 1; }
  take() { const b = this.buf; this.buf = null; return b; }
  store(bytes, module, min, max) { const x = this.x; while (Atomics.compareExchange(x, 0, 0, 1) !== 0) Atomics.wait(x, 0, 1, 5);
    try { const i = x[1]; if (i >= MAXIMG) return;
      if (bytes.length >= BIG) { const f = bytes === this.fpOf && this.fp ? this.fp : hash64(bytes); this.fp = this.fpOf = null;
        for (let k = 0; k < i; k++) if (this.e(k, 0) === -1 && this.e(k, 1) === bytes.length && this.e(k, 5) === f[0] && this.e(k, 6) === f[1]) { this.add(k, module); return; }   // two workers compiled it at the same moment
        const o = 16 + SLOTS + i * 8; x[o] = -1; x[o + 1] = bytes.length; x[o + 2] = min; x[o + 3] = max; x[o + 5] = f[0]; x[o + 6] = f[1]; Atomics.store(x, 1, i + 1);
        this.add(i, module); this.post({ type: 'fast_module', i, module }); return; }
      const at = IMAGES + x[2], size = (bytes.length + 15) & ~15; if (at + size > IMAGES_MAX) return;
      const u0 = this.u8(); for (let k = 0; k < i; k++) if (this.e(k, 1) === bytes.length && this.e(k, 0) >= 0) { let same = true; for (let q = 0; q < bytes.length && same; q++) same = u0[this.e(k, 0) + q] === bytes[q]; if (same) { this.add(k, module); return; } }   // two workers compiled it at the same moment
      const need = Math.ceil((at + size) / PAGE) - this.m.buffer.byteLength / PAGE; if (need > 0) this.m.grow(need);
      new Uint8Array(this.m.buffer).set(bytes, at); const o = 16 + SLOTS + i * 8; x[o] = at; x[o + 1] = bytes.length; x[o + 2] = min; x[o + 3] = max; Atomics.store(x, 2, x[2] + size); Atomics.store(x, 1, i + 1);
      this.add(i, module); this.post({ type: 'fast_module', i, module }); } catch { /* not kept: compiled again next time */ } finally { Atomics.store(x, 0, 0); Atomics.notify(x, 0, 1); } }
}

// The first LOW bytes of a program's memory are not dead stack, even below a stack at the bottom of memory: to-passive.js keeps its
// "data copied" flag at address 16. A cleaned memory has them zeroed (else the next program there takes its data for copied and starts
// with none: clang's "null function"), and a fork's copy that leaves out the dead stack still copies them.
export const LOW = 64;
// Empties a program's memory. `top`: where its stack starts when the stack lies at the bottom of memory (else 0). Below the part
// that was used the stack was never written, so cleaning stops at the first megabyte that is still empty.
export function wipe(u, top) { clear(u, top, u.length); u.fill(0, 0, Math.min(LOW, top)); const M = 1 << 20;
  for (let hi = top; hi > 0; hi -= M) { const lo = Math.max(0, hi - M); if (hi !== top && empty(u, lo, hi)) break; clear(u, lo, hi); } }
// A program's bytes after it was compiled: given back at once. The worker that compiled it goes on to run the program and may not collect
// garbage for a long time, so an unreferenced 20 MB ArrayBuffer stayed (five of them on the XFCE desktop: 100 MB).
export function freeBytes(...a) { for (const b of a) try { const x = b && b.buffer; if (x instanceof ArrayBuffer && x.transfer) x.transfer(0); } catch { /* an older browser: left to the collector */ } }
export function empty(u, lo, hi) { const w = new Int32Array(u.buffer, u.byteOffset + lo, (hi - lo) >> 2), n = w.length & ~7; let i = 0;
  for (; i < n; i += 8) if ((w[i] | w[i + 1] | w[i + 2] | w[i + 3] | w[i + 4] | w[i + 5] | w[i + 6] | w[i + 7]) !== 0) return false;
  for (; i < w.length; i++) if (w[i] !== 0) return false; return true; }
// A 64 KB page that reads as zero costs no real memory until it is written, and nothing gives a written page back: these two never
// write a page that would stay zero (reading one is also cheaper than writing it). Pages are counted from the start of u's buffer.
// clear: zeroes [lo, hi) of u.
export function clear(u, lo, hi) { const o = u.byteOffset; let a = Math.min(hi, ((o + lo + PAGE - 1) & -PAGE) - o);
  if (a > lo) u.fill(0, lo, a);
  for (; a + PAGE <= hi; a += PAGE) if (!empty(u, a, a + PAGE)) u.fill(0, a, a + PAGE);
  if (a < hi) u.fill(0, a, hi); }
// copyInto: src's bytes [lo, hi) into the same place of `to` (to.set(src.subarray(lo, hi), lo)).
export function copyInto(to, src, lo, hi) { if ((to.byteOffset - src.byteOffset) % PAGE) { to.set(src.subarray(lo, hi), lo); return; }
  const o = to.byteOffset; let a = Math.min(hi, ((o + lo + PAGE - 1) & -PAGE) - o);
  if (a > lo) to.set(src.subarray(lo, a), lo);
  for (; a + PAGE <= hi; a += PAGE) if (!empty(src, a, a + PAGE)) to.set(src.subarray(a, a + PAGE), a); else if (!empty(to, a, a + PAGE)) to.fill(0, a, a + PAGE);
  if (a < hi) to.set(src.subarray(a, hi), a); }
