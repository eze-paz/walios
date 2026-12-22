// A virtio-fs device (FUSE 7.x server) for storage written in JavaScript: fuseDevice(backend, { tag }).
// The host package's own fileSystemDevice answers one request at a time and has no links, special files, extended attributes,
// rename flags, write-back or names-with-attributes listing; this one has them, and a slow answer holds up nobody else.
//
// A backend works with its own node objects (any object; one object = one inode). Every method may return a promise or not:
//   root                                  the mounted folder's node
//   attr(n)                               { ino, mode, size, nlink, uid, gid, rdev, atime, mtime, ctime, blocks } times are [s, ns]
//   lookup(dir, name)                     node, or null
//   list(dir)                             [{ name, node, cookie }], cookies >= 3 growing and never reused: reading goes on from a cookie
//   read(n, off, segs) / write(n, off, segs)   bytes moved; segs are views of Linux's own memory, valid until the promise settles
//   setattr(n, c)  mknod(dir, name, mode, rdev, ctx)  mkdir  symlink(dir, name, target, ctx)  link(n, dir, name) (may return a node of its own for the new name)
//   unlink(dir, name)  rmdir  rename(d1, n1, d2, n2, flags)  readlink  fsync(n)  fallocate(n, mode, off, len)  statfs()
//   getxattr(n, name)  setxattr(n, name, bytes, flags)  listxattr(n)  removexattr(n, name)
//   hold(n)  forget(n)                    Linux starts to know the node / holds the node no longer (not open, not cached): a deleted file can go now
//   flush(n)                              close() of a file: what it throws is what close() returns. Without it close() sends nothing
//   syncfs()  destroy()
//   missingFor(dir)                       overrides valid.missing for one folder
//   valid = { entry, attr, missing }      seconds Linux may keep a name, attributes, and the absence of a name
//   lock(n, level)                        locks are kept here then, not by Linux: level is this Linux's lock on the file as a whole (0 none, 1 shared,
//                                         2 exclusive) whenever it changes, for others who use the same storage; false: one of them holds it
//   freshDirs                             true: folders change behind Linux's back (another program writes the storage), so Linux keeps no listing of
//                                         its own: OPENDIR is answered. Otherwise it is not, and Linux keeps a folder's listing until its mtime changes
// A missing method is ENOSYS to Linux. Errors: throw fsError('ENOENT'); a browser's DOMException is translated.
import { VirtioDevice, public_handle } from './host/dist/virtio/device.js';

export const ERR = { EPERM: 1, ENOENT: 2, EINTR: 4, EIO: 5, ENXIO: 6, EBADF: 9, EAGAIN: 11, ENOMEM: 12, EACCES: 13, EBUSY: 16, EEXIST: 17, EXDEV: 18, ENODEV: 19, ENOTDIR: 20, EISDIR: 21, EINVAL: 22,
  EFBIG: 27, ENOSPC: 28, EROFS: 30, EMLINK: 31, ERANGE: 34, ENAMETOOLONG: 36, ENOSYS: 38, ENOTEMPTY: 39, ENODATA: 61, EOPNOTSUPP: 95, ETIMEDOUT: 110, ESTALE: 116, EDQUOT: 122 };
const DOM = { NotFoundError: 'ENOENT', QuotaExceededError: 'ENOSPC', NoModificationAllowedError: 'EBUSY', InvalidStateError: 'EBUSY', NotAllowedError: 'EACCES', TypeMismatchError: 'ENOTDIR', InvalidModificationError: 'ENOTEMPTY', TimeoutError: 'ETIMEDOUT' };
export function fsError(code, msg) { const e = new Error(msg || code); e.errno = ERR[code] || ERR.EIO; e.code = code; return e; }
const errnoOf = (e) => e?.errno || ERR[e?.code] || ERR[DOM[e?.name]] || (console.error('[fs]', e), ERR.EIO);

const td = new TextDecoder(), te = new TextEncoder();
const FLAGS = { ASYNC_READ: 0, POSIX_LOCKS: 1, FLOCK_LOCKS: 10, BIG_WRITES: 5, AUTO_INVAL_DATA: 12, DO_READDIRPLUS: 13, READDIRPLUS_AUTO: 14, WRITEBACK_CACHE: 16, NO_OPEN_SUPPORT: 17, PARALLEL_DIROPS: 18, MAX_PAGES: 22, CACHE_SYMLINKS: 23, NO_OPENDIR_SUPPORT: 24, HANDLE_KILLPRIV_V2: 28, INIT_EXT: 30 };
const S_IFMT = 0o170000, S_IFDIR = 0o040000;

/** Joins views that lie next to each other in memory, so that storage gets few large pieces. */
function runs(segs) { const r = []; for (const s of segs) { if (!s.byteLength) continue; const l = r[r.length - 1]; if (l && l.byteOffset + l.byteLength === s.byteOffset && l.buffer === s.buffer) r[r.length - 1] = new Uint8Array(l.buffer, l.byteOffset, l.byteLength + s.byteLength); else r.push(s); } return r; }
/** The views without their first `skip` bytes. */
function after(segs, skip) { const r = []; for (const s of segs) { if (skip >= s.byteLength) { skip -= s.byteLength; continue; } r.push(skip ? s.subarray(skip) : s); skip = 0; } return r; }
function clip(segs, n) { const r = []; for (const s of segs) { if (n <= 0) break; r.push(s.byteLength > n ? s.subarray(0, n) : s); n -= s.byteLength; } return r; }
/** Cuts pieces so that they can be filled from, or written to, one array: f(piece, offset in it). */
export function eachSeg(segs, f) { let o = 0; for (const s of segs) { f(s, o); o += s.byteLength; } return o; }

class Out { constructor() { this.b = new Uint8Array(1024); this.v = new DataView(this.b.buffer); this.n = 16; }
  need(k) { if (this.n + k > this.b.length) { const b = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); b.set(this.b); this.b = b; this.v = new DataView(b.buffer); } const o = this.n; this.n += k; return o; }
  u32(v) { const o = this.need(4); this.v.setUint32(o, v, true); return this; }   // need() may replace b and v: always first
  u64(v) { const o = this.need(8); this.v.setUint32(o, v >>> 0, true); this.v.setUint32(o + 4, Math.floor(v / 4294967296), true); return this; }
  bytes(a) { const o = this.need(a.length); this.b.set(a, o); return this; } pad() { const k = -this.n & 7; if (k) this.b.fill(0, this.n, this.need(k) + k); return this; } }

export function fuseDevice(fs, { tag, writeback = !!fs.write, trace = null } = {}) {
  const ids = new Map([[1, { n: fs.root, refs: 1 }]]), byNode = new WeakMap([[fs.root, 1]]); let next = 2;
  const stats = { ops: new Map(), maxAtOnce: 0, now: 0 }, now = new Set(), off = new Set();   // now: requests without an answer yet; off: off: what the backend does not have; Linux asks once
  const valid = { entry: 1, attr: 1, missing: 1, ...fs.valid };
  const node = (id) => { const r = ids.get(id); if (!r) throw fsError('ESTALE'); return r.n; };
  const hold = (n) => { let id = byNode.get(n); if (!id || !ids.has(id)) { id = next++; byNode.set(n, id); ids.set(id, { n, refs: 0 }); } const r = ids.get(id); if (!r.refs++ && id !== 1) fs.hold?.(n); return id; };
  const drop = (id, k) => { const r = ids.get(id); if (!r || id === 1) return; r.refs -= k; if (r.refs <= 0) { ids.delete(id); byNode.delete(r.n); fs.forget?.(r.n); } };
  // ---- locks, for a backend with lock(n, level). Linux's rules: flock per open file, POSIX record locks per owner and byte range (ends
  // inclusive), the two kinds independent of each other. Linux sends the unlocks: FLUSH for an owner's record locks, RELEASE for flock.
  const locks = new Map(), lkWaiters = new Set(), lkWaiting = new Map(); let lkQ = Promise.resolve();
  const lkWake = () => { const w = [...lkWaiters]; lkWaiters.clear(); for (const f of w) f(); };
  const lkLevel = (L) => (!L || !L.length ? 0 : L.some((l) => l.w) ? 2 : 1);
  const lkConflict = (L, fl, owner, w, s, e) => (L || []).find((l) => l.flock === fl && l.owner !== owner && (w || l.w) && (fl || (l.s <= e && s <= l.e))) || null;
  function lkChange(n, f) {   // f(locks) -> the new list, or null: refused
    const p = lkQ.then(async () => { const L = locks.get(n) || [], N = f(L); if (N === null) return false;
      const a = lkLevel(L), b = lkLevel(N); if (b !== a && !(await fs.lock(n, b))) return false;
      if (N.length) locks.set(n, N); else locks.delete(n); lkWake(); return true; });
    lkQ = p.catch(() => {}); return p;
  }
  const lkSet = (n, fl, owner, type, s, e, pid) => lkChange(n, (L) => { const w = type === 1, un = type === 2;
    if (!un && lkConflict(L, fl, owner, w, s, e)) return null;
    const N = []; for (const l of L) { if (l.flock !== fl || l.owner !== owner || (!fl && (l.e < s || l.s > e))) { N.push(l); continue; } if (!fl && l.s < s) N.push({ ...l, e: s - 1 }); if (!fl && l.e > e) N.push({ ...l, s: e + 1 }); }
    if (!un) N.push({ flock: fl, owner, w, s, e, pid }); return N; });
  const lkDrop = (n, fl, owner) => (locks.get(n)?.some((l) => l.flock === fl && l.owner === owner) ? lkChange(n, (L) => L.filter((l) => l.flock !== fl || l.owner !== owner)) : undefined);
  const lkEnd = (o, v) => (v >= 9.2e18 ? o.u32(0xffffffff).u32(0x7fffffff) : o.u64(v));
  const secs = (o, v, nsec) => { const w = Math.floor(v); o.u64(w); return Math.round((v - w) * 1e9); };

  function attr(o, a) { o.u64(a.ino).u64(a.size).u64(a.blocks ?? Math.ceil(a.size / 512)).u64s(a.atime[0]).u64s(a.mtime[0]).u64s(a.ctime[0]).u32(a.atime[1]).u32(a.mtime[1]).u32(a.ctime[1])
    .u32(a.mode).u32(a.nlink).u32(a.uid).u32(a.gid).u32(a.rdev || 0).u32(4096).u32(0); }
  function entry(o, n, a, miss = valid.missing) { const id = n ? hold(n) : 0; o.u64(id).u64(id ? 1 : 0); const e = secs(o, n ? valid.entry : miss), t = secs(o, valid.attr); o.u32(e).u32(t); if (a) attr(o, a); else o.b.fill(0, o.n, o.need(88) + 88); }
  function attrOut(o, a) { const t = secs(o, valid.attr); o.u32(t).u32(0); attr(o, a); }
  const then = (r, f) => (r && typeof r.then === 'function' ? r.then(f) : f(r));
  const made = (o, n) => then(n, (m) => then(fs.attr(m), (a) => entry(o, m, a)));

  // One request. The answer goes into `o`; READ writes into `out` (Linux's pages) itself and returns the byte count.
  function run(op, q, o, inSegs, out, cap) {
    const v = q.v, u32 = (a) => v.getUint32(40 + a, true), u64 = (a) => v.getUint32(40 + a, true) + v.getUint32(44 + a, true) * 4294967296, i64 = (a) => v.getUint32(40 + a, true) + v.getInt32(44 + a, true) * 4294967296;
    const str = (a) => { let e = 40 + a; while (e < q.b.length && q.b[e]) e++; q.end = e + 1 - 40; if (e - 40 - a > 255 && op !== 6) throw fsError('ENAMETOOLONG'); return q.text(40 + a, e); };
    const id = v.getUint32(16, true) + v.getUint32(20, true) * 4294967296, ctx = { uid: v.getUint32(24, true), gid: v.getUint32(28, true), pid: v.getUint32(32, true) };
    const n = id && op !== 2 && op !== 42 ? node(id) : null;
    switch (op) {
      case 26: {   // INIT
        const want = u32(12), has = (f) => (want & (1 << FLAGS[f])) !== 0; let f = 0; for (const k in FLAGS) if (has(k) && (k !== 'WRITEBACK_CACHE' || writeback) && (!k.endsWith('_LOCKS') || fs.lock)) f |= 1 << FLAGS[k];
        o.u32(7).u32(Math.min(u32(4), 45)).u32(1 << 20).u32(f >>> 0).u32(64 | (48 << 16)).u32(1 << 20).u32(1).u32(256).u32(0).u32(0).u32(0); o.b.fill(0, o.n, o.need(20) + 20); return; }
      case 1: { const name = str(0); return then(fs.lookup(n, name), (c) => (c ? then(fs.attr(c), (a) => entry(o, c, a)) : (fs.missingFor ? fs.missingFor(n) : valid.missing) ? entry(o, null, null, fs.missingFor?.(n)) : (() => { throw fsError('ENOENT'); })())); }
      case 2: drop(id, u64(0)); return -1;
      case 42: for (let i = 0, c = u32(0); i < c; i++) drop(u64(8 + i * 16), u64(16 + i * 16)); return -1;
      case 3: return then(fs.attr(n), (a) => attrOut(o, a));
      case 4: { const m = u32(0), c = {}; if (m & 1) c.mode = u32(68); if (m & 2) c.uid = u32(76); if (m & 4) c.gid = u32(80); if (m & 8) c.size = u64(16);
        if (m & 16) c.atime = m & 128 ? 'now' : [i64(32), u32(56)]; if (m & 32) c.mtime = m & 256 ? 'now' : [i64(40), u32(60)]; if (m & 1024) c.ctime = [i64(48), u32(64)]; if (m & 2048) c.killPriv = true;
        return then(fs.setattr(n, c), () => then(fs.attr(n), (a) => attrOut(o, a))); }
      case 5: return then(fs.readlink(n), (t) => void o.bytes(te.encode(t)));
      case 6: { const name = str(0), target = str(q.end); if (!name) throw fsError('ENOENT'); return made(o, fs.symlink(n, name, target, ctx)); }
      case 8: return made(o, fs.mknod(n, str(16), u32(0), u32(4), ctx));
      case 9: return made(o, fs.mkdir(n, str(8), u32(0) & 0o7777, ctx));
      case 10: return fs.unlink(n, str(0)); case 11: return fs.rmdir(n, str(0));
      case 12: { const a = str(8), b = str(q.end); return fs.rename(n, a, node(u64(0)), b, 0); }
      case 45: { const f = u32(8), a = str(16), b = str(q.end); return fs.rename(n, a, node(u64(0)), b, f); }
      case 13: { const t = node(u64(0)); return made(o, then(fs.link(t, n, str(8)), (r) => r || t)); }   // a backend may give the new name its own node
      case 15: return then(fs.read(n, u64(8), runs(clip(after(out, 16), Math.min(u32(16), cap - 16)))), (k) => { q.direct = k; });
      case 16: { const size = u32(16); return then(fs.write(n, u64(8), runs(clip(after(inSegs, 80), size)), (u32(20) & 4) !== 0), (k) => void o.u32(k).u32(0)); }
      case 17: return then(fs.statfs ? fs.statfs() : {}, (s) => { const bs = s.bsize || 4096; o.u64(Math.floor((s.total || 0) / bs)).u64(Math.floor((s.free || 0) / bs)).u64(Math.floor((s.free || 0) / bs)).u64(s.files || 0).u64(s.filesFree ?? 1e9).u32(bs).u32(255).u32(bs).u32(0); o.b.fill(0, o.n, o.need(24) + 24); });
      case 20: case 30: return fs.fsync?.(n); case 50: return fs.syncfs?.();
      case 21: { const size = u32(0), name = str(8), val = q.b.slice(40 + q.end, 40 + q.end + size); return fs.setxattr(n, name, val, u32(4)); }
      case 22: { const size = u32(0); return then(fs.getxattr(n, str(8)), (x) => { if (!x) throw fsError('ENODATA'); if (!size) o.u32(x.length).u32(0); else if (x.length > size) throw fsError('ERANGE'); else o.bytes(x); }); }
      case 23: { const size = u32(0); return then(fs.listxattr(n), (l) => { const x = te.encode(l.map((s) => s + '\0').join('')); if (!size) o.u32(x.length).u32(0); else if (x.length > size) throw fsError('ERANGE'); else o.bytes(x); }); }
      case 24: return fs.removexattr(n, str(0));
      case 28: case 44: {   // READDIR, and with attributes: no state between requests, so deleting while reading skips nothing
        const plus = op === 44, from = u64(8), max = 16 + Math.min(u32(16), cap - 16);
        return then(fs.list(n), (l) => { let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].cookie > from) hi = m; else lo = m + 1; }
          const one = (name, c, node, a) => { const nb = te.encode(name), len = (plus ? 128 : 0) + ((24 + nb.length + 7) & ~7); if (o.n + len > max) return false;
            if (plus) { if (node) entry(o, node, a); else o.b.fill(0, o.n, o.need(128) + 128); } o.u64(a.ino).u64(c).u32(nb.length).u32((a.mode & S_IFMT) >> 12).bytes(nb).pad(); return true; };
          const self = { ino: 1, mode: S_IFDIR }; if (from < 1 && !one('.', 1, null, self)) return; if (from < 2 && !one('..', 2, null, self)) return;
          // attributes may need the storage: ask for a batch at a time
          const step = (i) => { for (; i < l.length; i++) { if (o.n + (plus ? 160 : 32) > max) return; const e = l[i], a = plus ? fs.attr(e.node) : fs.kind ? fs.kind(e.node) : fs.attr(e.node);
            if (a && typeof a.then === 'function') { a.catch?.(() => {}); const batch = l.slice(i, i + Math.ceil((max - o.n) / (plus ? 160 : 32))); return Promise.all(batch.map((x) => Promise.resolve(x === e ? a : plus || !fs.kind ? fs.attr(x.node) : fs.kind(x.node)).catch(() => null))).then((as) => { for (let j = 0; j < batch.length; j++) if (as[j] && !one(batch[j].name, batch[j].cookie, plus ? batch[j].node : null, as[j])) return; return i + batch.length < l.length ? step(i + batch.length) : undefined; }); }
            if (!one(e.name, e.cookie, plus ? e.node : null, a)) return; } };
          return step(lo); }); }
      case 38: return fs.destroy?.();
      case 36: lkWaiting.get(u32(0) + ':' + u32(4))?.(); return -1;   // INTERRUPT: the answer comes when the storage gives it
      case 43: return fs.fallocate(n, u32(24), u64(8), u64(16));
      case 25: if (fs.lock) { const ow = u32(16) + ':' + u32(20); return then(lkDrop(n, false, ow), () => fs.flush?.(n)); }   // FLUSH: close() drops the owner's record locks
        if (fs.flush) return fs.flush(n); throw fsError('ENOSYS');
      case 14: if (!fs.lock) throw fsError('ENOSYS'); o.u64(0).u32(2).u32(0); return;   // OPEN (with locks: RELEASE then says when flock goes), FOPEN_KEEP_CACHE as without
      case 18: if (u32(12) & 2) return lkDrop(n, true, u32(16) + ':' + u32(20)); return;   // RELEASE, FUSE_RELEASE_FLOCK_UNLOCK
      case 31: case 32: case 33: {   // GETLK SETLK SETLKW
        if (!fs.lock) throw fsError('ENOSYS');
        const owner = u32(8) + ':' + u32(12), s = u64(16), e = u64(24), type = u32(32), pid = u32(36), fl = (u32(40) & 1) === 1;
        if (op === 31) { const l = lkConflict(locks.get(n), fl, owner, type === 1, s, e); if (l) lkEnd(o.u64(l.s), l.e).u32(l.w ? 1 : 0).u32(l.pid); else lkEnd(o.u64(s), e).u32(2).u32(0); return; }
        const unique = q.v.getUint32(8, true) + ':' + q.v.getUint32(12, true);
        const once = () => lkSet(n, fl, owner, type, s, e, pid).then((ok) => { if (ok) return; if (op === 32) throw fsError('EAGAIN');
          return new Promise((res, rej) => { const end = () => { clearTimeout(t); lkWaiters.delete(go); lkWaiting.delete(unique); }, go = () => { end(); res(); }, t = setTimeout(go, 100);   // others' locks: asked again
            lkWaiters.add(go); lkWaiting.set(unique, () => { end(); rej(fsError('EINTR')); }); }).then(once); });
        return once(); }   // close(): only backends that store whole files at that moment want it
      case 27: if (!fs.freshDirs) throw fsError('ENOSYS'); o.u64(0).u32(0).u32(0); return;   // OPENDIR: no FOPEN_CACHE_DIR
      case 29: return;   // RELEASEDIR
      default: throw fsError('ENOSYS');   // OPEN, OPENDIR, FLUSH, CREATE...: Linux stops asking and does without, which saves the round trip
    }
  }
  const METHOD = { 4: 'setattr', 5: 'readlink', 6: 'symlink', 8: 'mknod', 9: 'mkdir', 10: 'unlink', 11: 'rmdir', 12: 'rename', 13: 'link', 16: 'write', 21: 'setxattr', 22: 'getxattr', 23: 'listxattr', 24: 'removexattr', 43: 'fallocate', 45: 'rename' };

  function handle(chain) {
    const inS = [], out = []; let cap = 0; for (const b of chain) if (b.writable) { out.push(b.array); cap += b.array.byteLength; } else inS.push(b.array);
    // Everything but a write's data is small: copy it out of Linux's memory.
    const first = new Uint8Array(40); { let o = 0; for (const s of inS) { if (o >= 40) break; const p = s.subarray(0, 40 - o); first.set(p, o); o += p.length; } }
    const hv = new DataView(first.buffer), op = hv.getUint32(4, true), len = op === 16 ? 80 : hv.getUint32(0, true), b = new Uint8Array(len); { let o = 0; for (const s of inS) { if (o >= len) break; const p = s.subarray(0, len - o); b.set(p, o); o += p.length; } }
    const q = { b, v: new DataView(b.buffer), end: 0, direct: -1, text: (a, e) => td.decode(b.subarray(a, e)) }, o = new Out(), t0 = trace ? performance.now() : 0; let over = false, me = { op, node: hv.getUint32(16, true), since: performance.now() }; now.add(me);
    stats.ops.set(op, (stats.ops.get(op) || 0) + 1); stats.now++; stats.maxAtOnce = Math.max(stats.maxAtOnce, stats.now);
    const done = (r, e) => { if (over) return; over = true; stats.now--; now.delete(me); if (trace) trace(op, performance.now() - t0, e);
      if (r === -1 && !e) return chain.release(0);
      const direct = !e && q.direct >= 0, total = e ? 16 : direct ? 16 + q.direct : o.n; if (cap < 16) return chain.release(0);
      o.v.setUint32(0, total, true); o.v.setInt32(4, e ? -errnoOf(e) : 0, true); o.b.set(b.subarray(8, 16), 8); const src = direct || e ? o.b.subarray(0, 16) : o.b.subarray(0, o.n);
      let k = 0; for (const s of out) { if (k >= src.length) break; const p = src.subarray(k, k + s.byteLength); s.set(p); k += p.length; } chain.release(total); };
    try { if (METHOD[op] && !fs[METHOD[op]]) { if (op === 16 || op === 4 || op < 14 || op === 45) throw fsError(fs.write ? 'EPERM' : 'EROFS'); throw fsError('ENOSYS'); }
      const r = run(op, q, o, inS, out, cap); if (r && typeof r.then === 'function') return r.then((x) => done(x), (e) => done(0, e)); done(r); } catch (e) { done(0, e); }
  }
  const config = new Uint8Array(40), tb = te.encode(tag); if (!tb.length || tb.length > 36) throw new RangeError('tag: 1 to 36 bytes'); config.set(tb); new DataView(config.buffer).setUint32(36, 1, true);
  class Dev extends VirtioDevice { constructor() { super({ id: 26, queues: 2, config, views: true }); }
    kick(_q, queue) { for (const chain of queue) { const p = handle(chain); if (p) this.spawn(p); } }
    reset() { for (const [id, r] of ids) if (id !== 1) { ids.delete(id); byNode.delete(r.n); fs.forget?.(r.n); } }
    close() { return fs.destroy?.(); } }
  return Object.assign(Object.create(null), { device: public_handle(new Dev(), {}), stats, waiting: () => [...now].map((w) => [w.op, w.node, Math.round(performance.now() - w.since), fs.about?.(ids.get(w.node)?.n)]) });
}
Out.prototype.u64s = function (v) { const o = this.need(8); this.v.setUint32(o, v >>> 0, true); this.v.setInt32(o + 4, Math.floor(v / 4294967296), true); return this; };
