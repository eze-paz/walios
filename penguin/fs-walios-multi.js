// One file device for every conversation of a tab: its root has a folder per conversation (/<sid>), each served by a backend of its own
// (a walios bridge with that conversation's SharedArrayBuffer and scope, or its view of the disk image). Linux mounts the device once;
// a conversation gets its folder bound into its namespace (fs-walios.js waliosPlug). Conversations come and go after boot: a device cannot.
//   multiBackend(make, o): make(options) -> the backend of one conversation (o plus peer and emit of its own)
// call(): 'add' ({ sid, ...options }) -> true   'end' ({ sid })   anything else ({ sid, m }) -> that conversation's backend's call(what, m)
// Events: { sid, m } for what a conversation's backend has to say. The peer port carries { sid, m } both ways.
import { fsError } from './fs-fuse.js';

const SID = /^[\w.-]{1,64}$/;
const S_IFDIR = 0o040000;

export function multiBackend(make, o) {
  const emit = o.emit || (() => {});
  const subs = new Map(), owner = new WeakMap();   // sid -> { b, cookie, peer, ended }; node -> its conversation
  let nextCookie = 3;
  const top = { top: true }, t0 = Date.now(), now = () => [Math.floor(t0 / 1000), (t0 % 1000) * 1e6];
  const own = (s, n) => { if (n && typeof n === 'object') owner.set(n, s); return n; };
  const of = (n) => { const s = owner.get(n); if (!s || s.ended) throw fsError('ESTALE'); return s; };
  const on = (n, f, ...a) => { const s = of(n); if (typeof s.b[f] !== 'function') throw fsError('ENOSYS'); return s.b[f](n, ...a); };
  const made = (s, r) => (r && typeof r.then === 'function' ? r.then((x) => own(s, x)) : own(s, r));
  // the peer port: the bridge of a conversation asks the image of the same conversation (fs-walios-bridge.js outside())
  if (o.peer) o.peer.onmessage = (ev) => { const { sid, m } = ev.data || {}; const s = subs.get(sid);
    if (s && s.peer.onmessage) s.peer.onmessage({ data: m }); else if (m && m.path !== undefined && m.exists === undefined) o.peer.postMessage({ sid, m: { id: m.id, exists: false } }); };
  const noTop = () => { throw fsError('EPERM'); };
  const be = {
    root: top,
    valid: o.valid || { entry: 1, attr: 1, missing: 1 }, freshDirs: !!o.freshDirs,
    lock: o.locks ? (n, level) => { if (n === top) return true; const s = of(n); return s.b.lock ? s.b.lock(n, level) : true; } : undefined,
    missingFor: (d) => (d === top ? 0 : subs.get(owner.get(d)?.sid)?.b.missingFor?.(d)),   // a conversation's folder may appear at any moment
    attr: (n) => (n === top ? { ino: 1, mode: S_IFDIR | 0o755, size: 4096, nlink: 2 + subs.size, uid: 0, gid: 0, atime: now(), mtime: now(), ctime: now() } : on(n, 'attr')),
    lookup: (d, name) => { if (d !== top) return made(of(d), on(d, 'lookup', name)); const s = subs.get(name); return s && !s.ended ? s.b.root : null; },
    list: (d) => {
      if (d !== top) { const sub = of(d), ownAll = (l) => { for (const e of l || []) own(sub, e.node); return l; }, r = on(d, 'list'); return r && typeof r.then === 'function' ? r.then(ownAll) : ownAll(r); }
      return [...subs.values()].filter((s) => !s.ended).map((s) => ({ name: s.sid, node: s.b.root, cookie: s.cookie })).sort((x, y) => x.cookie - y.cookie);
    },
    readlink: (n) => on(n, 'readlink'),
    read: (n, off, segs) => on(n, 'read', off, segs),
    write: (n, off, segs, kill) => on(n, 'write', off, segs, kill),
    setattr: (n, c) => (n === top ? noTop() : on(n, 'setattr', c)),
    mknod: (d, name, mode, rdev, ctx) => (d === top ? noTop() : made(of(d), on(d, 'mknod', name, mode, rdev, ctx))),
    mkdir: (d, name, mode, ctx) => (d === top ? noTop() : made(of(d), on(d, 'mkdir', name, mode, ctx))),
    symlink: (d, name, target, ctx) => (d === top ? noTop() : made(of(d), on(d, 'symlink', name, target, ctx))),
    link: (n, d, name) => { if (d === top || n === top) noTop(); const s = of(n); if (of(d) !== s) throw fsError('EXDEV'); return made(s, s.b.link(n, d, name)); },
    unlink: (d, name) => (d === top ? noTop() : on(d, 'unlink', name)),
    rmdir: (d, name) => (d === top ? noTop() : on(d, 'rmdir', name)),
    rename: (d1, n1, d2, n2, flags) => { if (d1 === top || d2 === top) noTop(); const s = of(d1); if (of(d2) !== s) throw fsError('EXDEV'); return s.b.rename(d1, n1, d2, n2, flags); },
    fsync: (n) => (n === top ? undefined : on(n, 'fsync')),
    fallocate: (n, ...a) => on(n, 'fallocate', ...a),
    flush: (n) => { if (n === top) return; const s = of(n); return s.b.flush?.(n); },
    hold: (n) => { if (n === top) return; const s = owner.get(n); return s && !s.ended ? s.b.hold?.(n) : undefined; },
    forget: (n) => { if (n === top) return; const s = owner.get(n); return s && !s.ended ? s.b.forget?.(n) : undefined; },
    statfs: () => { for (const s of subs.values()) if (!s.ended && s.b.statfs) return s.b.statfs(); return { blocks: 1 << 20, bfree: 1 << 19, bavail: 1 << 19, files: 1 << 20, ffree: 1 << 19, bsize: 4096, namelen: 255, frsize: 4096 }; },
    syncfs: async () => { for (const s of subs.values()) if (!s.ended) await s.b.syncfs?.(); },
    destroy: async () => { for (const s of subs.values()) if (!s.ended) await s.b.destroy?.(); },
    changed: (p) => { for (const s of subs.values()) s.b.changed?.(p); },
    idle: async () => { for (const s of subs.values()) await s.b.idle?.(); },
    get stats() { return Object.fromEntries([...subs].map(([k, s]) => [k, s.b.stats])); },
    state: () => Object.fromEntries([...subs].filter(([, s]) => !s.ended).map(([k, s]) => [k, s.b.state?.()])),
    async call(what, m = {}) {
      if (what === 'add') {
        const sid = String(m.sid || ''); if (!SID.test(sid)) throw new Error('walios files: a conversation name must match ' + SID);
        if (subs.has(sid) && !subs.get(sid).ended) return true;
        const s = { sid, cookie: nextCookie++, ended: false, peer: { onmessage: null, postMessage: (x) => o.peer && o.peer.postMessage({ sid, m: x }) } };
        const { sid: _, ...opts } = m;
        s.b = await make({ ...o, ...opts, peer: o.peer ? s.peer : null, emit: (x) => emit({ sid, m: x }) });
        own(s, s.b.root); subs.set(sid, s); return true;
      }
      const s = subs.get(String(m.sid || '')); if (!s || s.ended) return what === 'end' ? false : { error: 'no conversation ' + m.sid + ' on this device' };
      if (what === 'end') { s.ended = true; try { await s.b.call?.('runEnd'); } catch (_) {} try { await s.b.destroy?.(); } catch (_) {} subs.delete(s.sid); return true; }
      return s.b.call(what, m.m);
    },
  };
  return be;
}
