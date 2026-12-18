// Other storage (a cloud folder, a folder of this PC over a bridge, ...) as a mounted folder. Such a store only has to offer this; paths are 'a/b', the top is '':
//
//   list(path)                      [{ name, dir, size, mtime, rev }]      mtime in ms; rev: anything that changes when the contents change (optional)
//   stat(path)                      { dir, size, mtime, rev } or null when it is not there
//   read(path, offset, length, { rev, signal })   Uint8Array, shorter only at the end of the file
//   write(path, blob, { rev, signal })            stores the whole file, answers { size, mtime, rev }; rev: what it was when we read it, null for a new file
//   mkdir(path)   remove(path, { dir })   rename(from, to)     rename replaces a file that is there
//   watch(changed)                  optional: call changed(path) when something at or under path changed elsewhere
//   space()                         optional: { total, free } in bytes
// Errors: throw Object.assign(new Error('...'), { code: 'EACCES' }) with a Linux name (ENOENT, EACCES, EEXIST, ENOTEMPTY, ENOSPC, EDQUOT, EIO, EROFS...); retry: true
// in it means that it may work in a moment. Anything else is EIO. Leave out write, mkdir, remove and rename for a read-only store. Methods may take as long as they like.
//
//   storage({ kind: 'remote', tag: 'cloud', module: '/my-store.js', options: {...} })      the module's default export makes the store from options, in the worker
//
// What happens here: names and attributes are kept `fresh` seconds; contents are Linux's page cache, filled in pieces of at least 256 KB. A file that is written is
// collected here and stored as a whole when a program closes it or calls fsync, and close and fsync return the store's error. Answers are waited for one by one:
// a slow one holds up only the program that asked. Mode and owner are kept until the end of the session only; links and special files are refused (EPERM).
import { fsError, ERR } from './fs-fuse.js';
const DIR = 0o040000, REG = 0o100000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ms2t = (ms) => [Math.floor((ms || 0) / 1000), Math.floor(((ms || 0) % 1000) * 1e6)];
const EMPTY = new Uint8Array(0), PIECE = 256 << 10;

export function remoteBackend(store, { fresh = 10, timeout = 60000, retries = 3, retryMs = 500, uid = 0, gid = 0 } = {}) {
  const stats = { calls: 0, failed: 0, retried: 0, timeouts: 0, changes: 0 }; let ino = 2;
  const node = (up, name, i, dir) => { const f = { up, name, dir, ino: ino++, mode: dir ? DIR | 0o755 : REG | 0o644, uid, gid, at: null, ct: null, kids: dir ? new Map() : null, listed: -1e9, arr: null, cookie: 3, piece: null, work: null, gone: false, saving: null, id: null }; f.id = { f }; set(f, i); return f; };
  const set = (f, i) => { f.size = i.size || 0; f.mtime = i.mtime ?? Date.now(); f.rev = i.rev; f.seen = performance.now(); };
  const root = node(null, '', {}, true); root.ino = 1; root.up = root;
  const path = (f, n) => { const p = n === undefined ? [] : [n]; for (; f !== root; f = f.up) p.unshift(f.name); return p.join('/'); };
  // one call to the store: with a time limit, and again when the store says that may help
  async function call(what, ...a) { const opt = a.length && typeof a[a.length - 1] === 'object' && a[a.length - 1] && 'signal' in a[a.length - 1] ? a[a.length - 1] : null;
    for (let i = 0; ; i++) { stats.calls++; const c = new AbortController(); if (opt) opt.signal = c.signal; let t; try { return await Promise.race([store[what](...a), new Promise((_, no) => { t = setTimeout(() => { stats.timeouts++; c.abort(); no(fsError('ETIMEDOUT')); }, timeout); })]); }
      catch (e) { if (e?.retry && i < retries) { stats.retried++; await sleep(retryMs * 2 ** i); continue; } stats.failed++; if (!e?.errno && !ERR[e?.code]) { console.warn('[remote] ' + what + ' ' + (typeof a[0] === 'string' ? a[0] : '') + ': ' + (e?.message || e)); throw fsError('EIO'); } throw e; } finally { clearTimeout(t); } } }
  const old = (f) => performance.now() - f.seen > fresh * 1000, then = (p, g) => (p ? p.then(g) : g());
  const put = (d, f) => { d.kids.set(f.name, f); f.cookie = d.cookie++; d.arr = null; }, cut = (d, n) => { const f = d.kids.get(n); if (f) { d.kids.delete(n); d.arr = null; } return f; };
  // what the store says now about a name; a file that changed there becomes a new file for Linux, so that no old page is shown
  function learn(d, n, i) { const f = d.kids.get(n); if (f?.work) return f; if (!i) { if (f) { cut(d, n).gone = true; } return null; } if (f && f.dir === !!i.dir) { const other = !f.dir && (f.size !== i.size || (i.rev !== undefined ? f.rev !== i.rev : f.mtime !== i.mtime)); if (f.dir) f.seen = performance.now(); else set(f, i); if (other) { stats.changes++; f.piece = null; f.ct = null; f.id = { f }; } return f; } if (f) cut(d, n).gone = true; const g = node(d, n, i, !!i.dir); put(d, g); return g; }
  const list = (d) => (performance.now() - d.listed <= fresh * 1000 ? null : d.listing ||= (async () => { try { const l = await call('list', path(d)), here = new Set(); for (const i of l) if (i.name && !i.name.includes('/')) { here.add(i.name); learn(d, i.name, i); } for (const [n, f] of [...d.kids]) if (!here.has(n) && !f.work && !f.born) learn(d, n, null); d.listed = performance.now(); } finally { d.listing = null; } })());
  const lookup = (d, n) => { const f = d.kids.get(n); if (performance.now() - d.listed <= fresh * 1000) return f || null; if (f && (f.work || !old(f))) return f; const k = (d.asking ??= new Map()); let p = k.get(n); if (!p) { p = call('stat', path(d, n)).catch((e) => { if (e.code === 'ENOENT') return null; throw e; }).then((i) => learn(d, n, i)).finally(() => k.delete(n)); k.set(n, p); } return p; };
  const attr = (f) => ({ ino: f.ino, mode: f.mode, size: f.dir ? 4096 : f.size, nlink: f.gone ? 0 : f.dir ? 2 : 1, uid: f.uid, gid: f.gid, atime: f.at || ms2t(f.mtime), mtime: f.mt || ms2t(f.mtime), ctime: f.ct || f.mt || ms2t(f.mtime) });

  // ---- reading: pieces of at least 256 KB, the last one kept ----
  async function piece(f, off, len) { for (;;) { const p = f.piece; if (p && off >= p.at && (off + len <= p.at + p.want || p.end)) { await p.ready; return p; } const q = f.piece = { at: off, want: Math.max(len, PIECE), b: EMPTY, end: off + Math.max(len, PIECE) >= f.size }; q.ready = call('read', path(f), off, Math.min(q.want, f.size - off), { rev: f.rev, signal: null }).then((b) => { q.b = b; }); q.ready.catch(() => { if (f.piece === q) f.piece = null; }); await q.ready; return q; } }
  const read = (f, off, segs) => { let len = 0; for (const s of segs) len += s.length; len = Math.min(len, f.size - off); if (len <= 0) return 0; if (f.work) return fill(f.work.b.subarray(off, f.size), segs); if (f.gone) throw fsError('ESTALE'); return piece(f, off, len).then((p) => fill(p.b.subarray(off - p.at, off - p.at + len), segs)); };
  const fill = (b, segs) => { let n = 0; for (const s of segs) { const p = b.subarray(n, n + s.length); s.set(p); n += p.length; if (p.length < s.length) break; } return n; };

  // ---- writing: the whole file is collected, then stored ----
  async function work(f, size) { if (f.work) return f.work; if (f.loading) return f.loading; const take = Math.min(f.size, size ?? f.size); if (!take) return (f.work = { b: EMPTY, v: 0 });
    f.loading = (async () => { const b = new Uint8Array(take); for (let o = 0; o < take;) { const p = await call('read', path(f), o, Math.min(4 << 20, take - o), { rev: f.rev, signal: null }); if (!p.length) break; b.set(p, o); o += p.length; } return (f.work = { b, v: 0 }); })().finally(() => { f.loading = null; }); return f.loading; }
  const grow = (f, n) => { const w = f.work; if (n > w.b.length) { let b; try { b = new Uint8Array(Math.max(n, Math.min(w.b.length * 2, w.b.length + (64 << 20)))); } catch { throw fsError('EFBIG'); } b.set(w.b.subarray(0, f.size)); w.b = b; } else if (n < f.size) w.b.fill(0, n, f.size); };
  const changed = (f) => { f.work.v++; f.mtime = Date.now(); f.mt = f.ct = null; f.piece = null; };
  async function save(f) { while (f.saving) await f.saving.catch(() => {}); if (!f.work || f.gone || (f.work.v === f.work.saved)) return; const w = f.work, v = w.v;
    f.saving = (async () => { const i = await call('write', path(f), new Blob([w.b.subarray(0, f.size)]), { rev: f.born ? null : f.rev, signal: null }); f.born = false; w.saved = v; if (w.v === v) { f.rev = i?.rev; f.mtime = i?.mtime ?? f.mtime; f.seen = performance.now(); f.work = null; } })().finally(() => { f.saving = null; }); return f.saving; }
  const ro = (m) => { if (!store[m]) throw fsError('EROFS'); }, gone = (d) => { if (d.gone) throw fsError('ENOENT'); };
  store.watch?.((p) => { stats.changes++; let d = root; const a = String(p || '').split('/').filter(Boolean); d.listed = -1e9; for (const n of a) { const f = d.kids?.get(n); if (!f) break; f.seen = -1e9; if (f.dir) f.listed = -1e9; d = f; } });

  return { root: root.id, stats, store, valid: { entry: Math.min(fresh, 1), attr: Math.min(fresh, 1), missing: Math.min(fresh, 1) }, kind: ({ f }) => f, idle: async () => {},
    attr: ({ f }) => (f === root || f.work || f.gone || !old(f) || performance.now() - f.up.listed <= fresh * 1000 ? attr(f) : Promise.resolve(lookup(f.up, f.name)).then(() => attr(f))),
    lookup: ({ f: d }, n) => { const r = lookup(d, n); return r?.then ? r.then((f) => f?.id || null) : r?.id || null; }, list: ({ f: d }) => then(list(d), () => (d.arr ||= [...d.kids.values()].map((f) => ({ name: f.name, node: f.id, cookie: f.cookie })))),
    read: ({ f }, off, segs) => read(f, off, segs),
    ...(store.write ? {
      mknod: ({ f: d }, n, mode, _r, ctx) => { if ((mode & 0o170000) !== REG && mode & 0o170000) throw fsError('EPERM'); gone(d); if (d.kids.has(n)) throw fsError('EEXIST'); const f = node(d, n, { size: 0 }, false); f.mode = REG | (mode & 0o7777); f.uid = ctx.uid; f.gid = ctx.gid; f.born = true; f.work = { b: EMPTY, v: 1 }; put(d, f); return f.id; },
      write: ({ f }, off, segs) => { const go = () => { let n = 0; for (const s of segs) n += s.length; grow(f, off + n); let o = off; for (const s of segs) { f.work.b.set(s, o); o += s.length; } f.size = Math.max(f.size, off + n); changed(f); return n; }; return f.work ? go() : work(f).then(go); },
      setattr: ({ f }, c) => { const go = () => { if (c.size !== undefined) { if (f.dir) throw fsError('EISDIR'); if (c.size > f.size) { grow(f, c.size); f.work.b.fill(0, f.size, c.size); } f.size = c.size; changed(f); } if (c.mode !== undefined) f.mode = (f.mode & 0o170000) | (c.mode & 0o7777); if (c.uid !== undefined) f.uid = c.uid; if (c.gid !== undefined) f.gid = c.gid; const t = (x) => (x === 'now' ? ms2t(Date.now()) : x); if (c.atime) f.at = t(c.atime); if (c.mtime) f.mt = t(c.mtime); f.ct = c.ctime || ms2t(Date.now()); }; return c.size !== undefined && !f.work && !f.dir ? work(f, c.size).then(go) : go(); },
      flush: ({ f }) => save(f), fsync: ({ f }) => save(f), syncfs: async () => { const l = []; const walk = (d) => { for (const f of d.kids.values()) if (f.dir) walk(f); else if (f.work) l.push(save(f)); }; walk(root); await Promise.all(l); },
      mkdir: async ({ f: d }, n, mode, ctx) => { ro('mkdir'); gone(d); await call('mkdir', path(d, n)); const f = node(d, n, {}, true); f.mode = DIR | mode; f.uid = ctx.uid; f.gid = ctx.gid; put(d, f); return f.id; },
      unlink: async ({ f: d }, n) => { ro('remove'); const f = d.kids.get(n); while (f?.saving) await f.saving.catch(() => {}); if (!f?.born) await call('remove', path(d, n), { dir: false }); if (f) { f.gone = true; cut(d, n); } },
      rmdir: async ({ f: d }, n) => { ro('remove'); const f = d.kids.get(n); if (f) { await list(f); if (f.kids.size) throw fsError('ENOTEMPTY'); } await call('remove', path(d, n), { dir: true }); if (f) { f.gone = true; cut(d, n); } },
      rename: async ({ f: a }, n, { f: b }, m, flags) => { ro('rename'); if (flags & ~1) throw fsError('EINVAL'); const f = a.kids.get(n), t = b.kids.get(m); if (!f) throw fsError('ENOENT'); if (t && flags & 1) throw fsError('EEXIST'); if (t?.dir) { await list(t); if (t.kids.size) throw fsError('ENOTEMPTY'); await call('remove', path(b, m), { dir: true }); }
        await save(f); await call('rename', path(a, n), path(b, m)); if (t) { t.gone = true; cut(b, m); } cut(a, n); f.up = b; f.name = m; put(b, f); },
    } : {}),
    statfs: async () => { try { return await store.space?.() || {}; } catch { return {}; } }, destroy: async () => {} };
}
