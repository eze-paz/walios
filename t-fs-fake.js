// A stand-in for OPFS in memory, with answers that take their time, like a browser's: for t-fs-model.mjs (tabs that die), and for a browser without OPFS
// (storage({ ..., before: '/t-fs-fake.js' }) puts it in place of navigator.storage in the worker; nothing survives a reload then).
const tick = typeof setImmediate === 'function' ? setImmediate : (f) => setTimeout(f, 0);
const session = { on: true, moves: false };   // session.on = false: the tab is dead, nothing it asked for happens any more
export let alive = session; export const nextTab = () => { alive = { on: true, moves: alive.moves }; return alive; };
// FOLD=1: like Safari, one file for 'a' and 'A', and accented letters listed in two parts
const FOLD = globalThis.process?.env.FOLD, key = (n) => (FOLD ? n.normalize('NFD').toUpperCase().toLowerCase().normalize('NFD') : n);
class Names { x = new Map(); get size() { return this.x.size; } get(n) { return this.x.get(key(n))?.[1]; } has(n) { return this.x.has(key(n)); } delete(n) { return this.x.delete(key(n)); }
  set(n, v) { const o = this.x.get(key(n)); this.x.set(key(n), [o ? o[0] : FOLD ? n.normalize('NFD') : n, v]); } values() { return [...this.x.values()].map((e) => e[1]); } forEach(f) { this.values().forEach(f); } [Symbol.iterator]() { return this.x.values(); } }
const E = (n) => Object.assign(new Error(n), { name: n });
const lag = async (me) => {   // what belongs to a dead tab never answers
  for (let i = Math.random() * 12; i > 0; i--) await new Promise(tick); if (!me.on) await new Promise(() => {}); };
class FileH { kind = 'file'; constructor(i, up, name, a) { this.a = a; this.i = i; this.up = up; this.name = name; }
  async getFile() { await lag(this.a); this.check(); const i = this.i, v = i.v; return { size: i.b.length, lastModified: i.t, arrayBuffer: async () => { await lag(this.a); if (i.v !== v) throw E('NotReadableError'); return new Uint8Array(i.b).buffer; } }; }
  check() { if (this.up.m.get(this.name) !== this.i) throw E('NotFoundError'); }
  async createSyncAccessHandle() { await lag(this.a); this.check(); const i = this.i; if (i.lock === this.a) throw E('NoModificationAllowedError'); i.lock = this.a; let open = true; const use = () => { if (!open) throw E('InvalidStateError'); i.v++; i.t = Date.now(); };
    const me = this.a; return { read: (p, { at }) => { if (!me.on) return p.length; if (!open) throw E('InvalidStateError'); const s = i.b.subarray(at, at + p.length); p.set(s); return s.length; }, write: (p, { at }) => { if (!me.on) return p.length; use(); if (at + p.length > i.b.length) { const n = at + p.length; if (n > i.b.buffer.byteLength) { const b = new Uint8Array(Math.max(n, i.b.length * 2)); b.set(i.b); i.b = b; } i.b = new Uint8Array(i.b.buffer, 0, n); } i.b.set(p, at); return p.length; }, truncate: (n) => { if (!me.on) return; use(); const b = new Uint8Array(n); b.set(i.b.subarray(0, n)); i.b = b; }, getSize: () => i.b.length, flush() {}, close() { open = false; if (!me.on) return; i.lock = null; } }; }
  async move(d, n) { await lag(this.a); this.check(); if (this.i.lock === this.a) throw E('NoModificationAllowedError'); if (d.i.m.get(n)?.lock === this.a) throw E('NoModificationAllowedError'); this.up.m.delete(this.name); d.i.m.set(n, this.i); this.up = d.i; this.name = n; } }
class DirH { kind = 'directory'; constructor(i, a) { this.i = i; this.a = a; } async isSameEntry(o) { await lag(this.a); return this.i === o.i; }
  // MOVES=1: a browser that moves folders itself (Firefox, WebKit)
  move = alive.moves ? async (d, n) => { await lag(this.a); const e = [...all(top)].find(([, x]) => x === this.i); if (!e) throw E('NotFoundError'); if ([...all(this.i)].some(([, x]) => x.lock === this.a)) throw E('NoModificationAllowedError'); e[0].m.delete(e[2]); d.i.m.set(n, this.i); } : undefined;
  async get(n, o, dir) { await lag(this.a); if (!this.i.live) throw E('NotFoundError'); let x = this.i.m.get(n); if (!x) { if (!o?.create) throw E('NotFoundError'); x = dir ? { m: new Names(), live: true } : { b: new Uint8Array(0), t: Date.now(), v: 0, lock: null }; this.i.m.set(n, x); } if (!!x.m !== dir) throw E('TypeMismatchError'); return dir ? new DirH(x, this.a) : new FileH(x, this.i, n, this.a); }
  getFileHandle(n, o) { return this.get(n, o, false); } getDirectoryHandle(n, o) { return this.get(n, o, true); }
  async removeEntry(n, o) { await lag(this.a); const x = this.i.m.get(n); if (!x) throw E('NotFoundError'); if (x.m?.size && !o?.recursive) throw E('InvalidModificationError'); const locked = (y) => (y.m ? [...y.m.values()].some(locked) : y.lock === this.a); if (locked(x)) throw E('NoModificationAllowedError'); const kill = (y) => { if (y.m) { y.live = false; y.m.forEach(kill); } }; kill(x); this.i.m.delete(n); }
  async *entries() { await lag(this.a); if (!this.i.live) throw E('NotFoundError'); for (const [n, x] of [...this.i.m]) yield [n, x.m ? new DirH(x, this.a) : new FileH(x, this.i, n, this.a)]; } }
function* all(d) { for (const [k, x] of d.m) { yield [d, x, k]; if (x.m) yield* all(x); } }
const top = { m: new Names(), live: true };
export const getDirectory = async () => new DirH(top, alive);
export const install = () => Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory, estimate: async () => ({ quota: 1e9, usage: 1 }) } });
if (typeof WorkerGlobalScope === 'function') install();
