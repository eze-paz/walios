// A folder served by walios's unchanged kernel/opfs-worker.js (or anything else that speaks its protocol, like sandpie's PC-folder bridge)
// as a Penguin file device (virtiofs, fs-fuse.js): Linux's /root, or the app's folder beside a disk image.
//
// The protocol (walios kernel/wali-worker.js initOpfs, kernel/opfs-worker.js handle): a SharedArrayBuffer, Int32 ctl[8] at 0, data from byte 32.
// ctl[0] request seq, ctl[1] answer seq, ctl[2] op (and the high word of a 64-bit answer), ctl[3..5] arguments, ctl[6] result, ctl[7] aux
// (and the high word of a 64-bit offset going in). One request at a time; this worker waits for each answer (Atomics.wait) as walios's
// kernel does: 20 s without the request being picked up (ctl[5] = 0x7ea7) and the bridge is dead (EIO from then on, 'bridge-dead' to the
// host); a picked-up request may take 10 minutes (a cloud-only file being downloaded).
//
// What walios's kernel adds on its side is done here too: modes it guesses (.ssh and host-cfg privateDirs 0600, *.sh 0755), the app's
// folder (host-cfg appDir) that cannot be deleted without <mount>/.allow-<appDir>-delete, opfsHidden (not listed at the top, still there),
// opfsWritable (EROFS elsewhere), EDQUOT with walios's note, inode numbers hashed from the path as walios's (git's index keeps st_ino).
//
//   storage({ kind: 'walios-bridge', tag: 'wbridge', writeback: false })   then   bridge.call('sab', { sab, scope })   and in Linux   mount -t virtiofs wbridge /root/app
// call(): 'sab' (opfs-sab message)  'hostCfg'  'run' ({ opfs, opfsHidden, opfsWritable }: the run message)  'runEnd' (closes this kernel's files: RELEASE)
// Events (fs: 'event'): { t: 'bridge-dead', bridge: 'opfs', ms }, { t: 'out', fd: 2, s } for walios's notes.
import { fsError, ERR } from './fs-fuse.js';

const OFS = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11, SETMODE: 12, FSYNC: 13, SYMLINK: 14, RENAMEDIR: 15, STAT: 16, LOCK: 17, UNLOCK: 18, SETMTIME: 19, LINK: 20, SETOWNER: 21, APPEND: 22 };
const BRIDGE_BUSY = 0x7ea7, DEAD_MS = 20000, SLOW_MS = 600000, LIST_TTL = 1500;
const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;
const te = new TextEncoder(), td = new TextDecoder();
const hi32 = (v) => (typeof v === 'number' && v >= 2147483648 ? Math.floor(v / 4294967296) : 0);
const t2 = (ms) => { ms = +ms || 0; const s = Math.floor(ms / 1000); return [s, Math.round((ms - s * 1000) * 1e6)]; };
const NAME = Object.fromEntries(Object.entries(ERR).map(([k, v]) => [v, k]));
const fail = (res) => { const e = fsError(NAME[-res] || 'EIO'); e.errno = -res; return e; };
export function pathIno(s) {   // walios's (wali-worker.js and opfs-worker.js)
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h2 >>> 13); }
  return 2 ** 40 + (h1 >>> 0) * 2 ** 12 + ((h2 >>> 0) & 0xfff);
}

class Node { constructor(rel, dir) { this.rel = rel; this.dir = dir; this.e = dir ? { n: '', d: 1 } : { n: '', s: 0, m: 0 }; this.id = 0; this.list = null; this.cookies = new Map(); this.next = 3; this.gone = false; this.virt = null; } }

export function waliosBridgeBackend(o = {}) {
  const emit = o.emit || (() => {});
  let ctl = null, data = null, dead = false, scope = '', APP_DIR = '', PRIVATE_DIRS = [], mount = '/root', hidden = new Set(), writable = null;
  const stats = { calls: 0, waitMs: 0, slow: 0 };
  const out = (s) => emit({ t: 'out', fd: 2, s });
  // ---- one request ----
  function call(op, a0, a1, a2, bytes) {
    if (!ctl) return { res: -ERR.EIO, aux: 0, auxh: 0 };
    if (bytes) data.set(bytes, 0);
    ctl[2] = op; ctl[3] = a0 | 0; ctl[4] = a1 | 0; ctl[5] = a2 | 0; ctl[7] = hi32(a1);
    if (dead) return { res: -ERR.EIO, aux: 0, auxh: 0 };
    const prev = Atomics.load(ctl, 1), start = Date.now(); let warned = false;
    Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0); stats.calls++;
    while (Atomics.load(ctl, 1) === prev) {
      const waited = Date.now() - start, picked = Atomics.load(ctl, 5) === BRIDGE_BUSY;
      if (!picked && waited >= DEAD_MS) {
        dead = true; out('[host] the OPFS bridge did not answer in 20s; ' + mount + ' is unavailable (EIO) from now on\n');
        emit({ t: 'bridge-dead', bridge: 'opfs', ms: waited });
        return { res: -ERR.EIO, aux: 0, auxh: 0 };
      }
      if (picked && waited >= SLOW_MS) { out('[host] an OPFS operation did not finish in 10 minutes (a cloud-only file that would not download?); EIO for this file only\n'); return { res: -ERR.EIO, aux: 0, auxh: 0 }; }
      if (picked && !warned && waited >= DEAD_MS) { warned = true; stats.slow++; out('[host] still waiting on the OPFS bridge (downloading a cloud-only file from Dropbox?)\n'); }
      Atomics.wait(ctl, 1, prev, 1000);
    }
    stats.waitMs += Date.now() - start;
    return { res: ctl[6], aux: ctl[7], auxh: ctl[2] };
  }
  const big = (r) => (r.auxh ? (r.aux >>> 0) + r.auxh * 4294967296 : r.aux >>> 0);
  const pathCall = (op, s, a1 = 0, a2 = 0) => { const b = te.encode(s); if (b.length > data.length) throw fsError('ENAMETOOLONG'); const r = call(op, b.length, a1, a2, b); if (r.res < 0) throw fail(r.res); return r; };

  // ---- walios's rules ----
  const guest = (rel) => (rel ? (mount === '/' ? '/' : mount + '/') + rel : mount);
  function guessMode(rel) {
    if (/(^|\/)\.ssh\//.test(rel)) return 0o100600;
    const g = guest(rel); if (PRIVATE_DIRS.some((d) => g.startsWith(d + '/'))) return 0o100600;
    if (/\.sh$/.test(rel)) return 0o100755;
    return 0o100644;
  }
  const inAppDir = (r) => !!APP_DIR && (r === APP_DIR || r.startsWith(APP_DIR + '/'));
  const isAppPath = (rel) => inAppDir(rel) || (!!scope && inAppDir(rel ? scope + '/' + rel : scope));
  let warnedProtect = false, peerSeq = 0; const peerWait = new Map();
  if (o.peer) o.peer.onmessage = (ev) => { const w = peerWait.get(ev.data.id); if (w) { peerWait.delete(ev.data.id); w(!!ev.data.exists); } };
  const outside = (path) => (o.peer ? new Promise((res) => { const id = ++peerSeq; peerWait.set(id, res); o.peer.postMessage({ id, path }); setTimeout(() => { if (peerWait.delete(id)) res(false); }, 5000); }) : false);
  const allowName = () => '.allow-' + APP_DIR + '-delete';
  async function protectedDelete(rel) {   // -> throws EPERM when walios would refuse
    if (!isAppPath(rel)) return;
    if (find(root, allowName())) return;   // <mount>/.allow-<appDir>-delete
    const parent = mount.slice(0, mount.lastIndexOf('/'));
    if (scope && inAppDir(scope) && parent && await outside(parent + '/' + allowName())) return;   // beside a mount that is the app's folder
    const where = scope && inAppDir(scope) && parent ? parent + '/' + allowName() : guest(allowName());
    if (!warnedProtect) { warnedProtect = true; out('walios: refusing to delete ' + guest(rel) + " - that is the app's own data, not scratch space. If you really mean it: touch " + where + ' first.\n'); }
    throw fsError('EPERM');
  }
  function fence(rel) {   // opfsWritable (walios opfsRO)
    if (!writable || rel.startsWith('.') || inAppDir(rel)) return;
    if (!writable.some((w) => rel === w || rel.startsWith(w + '/'))) throw fsError('EROFS');
  }

  // ---- nodes and listings ----
  const root = new Node('', true), nodes = new Map([['', root]]), virt = new Map();   // virt: fifos, sockets, devices (this kernel's only)
  const join = (rel, n) => (rel ? rel + '/' + n : n);
  // A file unlinked while Linux still has it open stays readable and writable through that open file (Linux; walios's kernel: the same):
  // the bridge's file moves to a hidden name beside it and is deleted when Linux closes it.
  const UNLINKED = '.penguin-unlinked-'; let unlinkedSeq = 0;
  const nodeFor = (rel, e) => { const dir = !!e.d; let n = nodes.get(rel); if (!n || n.dir !== dir || n.gone) { n = new Node(rel, dir); nodes.set(rel, n); } n.e = e; return n; };
  function listing(d, fresh) {
    if (!fresh && d.list && performance.now() - d.list.at < LIST_TTL) return d.list.ents;
    let r;
    // A scoped bridge whose folder does not exist yet (a fresh browser): the mount is empty, not gone; the first write makes it (walios: the same)
    try { r = pathCall(OFS.READDIR, d.rel); } catch (e) { if (!(e.code === 'ENOENT' && d === root)) throw e; r = null; }
    const arr = r ? JSON.parse(td.decode(data.slice(0, r.res))) : [], ents = new Map();
    for (const e of arr) if (!e.n.startsWith(UNLINKED)) ents.set(e.n, e);   // (open files that were unlinked, below)
    for (const [rel, n] of virt) { const nm = rel.slice(rel.lastIndexOf('/') + 1);   // by the path's own name: a linked special file has several
      if (rel.slice(0, rel.lastIndexOf('/') + 1 || 0) === (d.rel ? d.rel + '/' : '') && !ents.has(nm)) ents.set(nm, n.e.n === nm ? n.e : { ...n.e, n: nm }); }
    if (r && r.aux > 0 && !d.cloudWarned) { d.cloudWarned = true; out('walios: ' + r.aux + ' files in ' + guest(d.rel) + ' are only in the cloud and cannot be downloaded in this tab\n'); }
    d.list = { at: performance.now(), ents };
    return ents;
  }
  const stale = (d) => { if (d) d.list = null; };
  const keep = (n) => { if (n.names && n.names.size > 1) { for (const r of n.names) stale(parentOf(r)); return; } const p = parentOf(n.rel); if (p && p.list) p.list.ents.set(n.rel.slice(n.rel.lastIndexOf('/') + 1), n.e); else stale(p); };   // an entry this kernel changed goes into the kept listing: not a new listing per chmod/chown/utime (tar did 3 per file)
  const changed = (d) => { if (d) d.mt = d.ct = Date.now(); };   // a name made or gone: the folder's mtime and ctime (the bridge keeps no folder times, walios neither)
  function find(d, name, fresh) { const e = listing(d, fresh).get(name); if (!e) return null; const rel = join(d.rel, name); return virt.get(rel) || nodeFor(rel, e); }
  const parentOf = (rel) => nodes.get(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  function refresh(n) {   // the node's entry as the bridge has it now (its parent's listing, at most LIST_TTL old)
    if (n === root || n.virt) return;
    const p = parentOf(n.rel); if (!p) return;
    const e = listing(p).get(n.rel.slice(n.rel.lastIndexOf('/') + 1));
    // an open file another program (another conversation, the host) changed: a listing newer than the open has its size, unless this kernel wrote to it
    if (e && n.id && !n.wrote && !e.d && p.list && p.list.at > n.openAt) n.size = +e.s || 0;
    if (e) { if (!!e.d === n.dir) { const s = n.id && n.size !== undefined ? n.size : null; n.e = e; if (s !== null && !e.d) n.e = { ...e, s: Math.max(s, +e.s || 0) }; } }
    else if (!n.id) n.gone = true;
  }
  function attr(n) {
    refresh(n);
    const e = n.e, rel = n.rel, p = e.p;
    const ino = e.i !== undefined ? e.i : n.ino || (n.ino = pathIno((n.dir ? 'd:' : 'f:') + rel));   // kept by the node: a rename keeps st_ino in this kernel (walios: the same, in RAM)
    const ow = e.o || [0, 0];
    if (n.dir) { const mt = n.mt || Date.now();
      let nlink = 2; try { for (const x of listing(n).values()) if (x.d) nlink++; } catch { /* gone */ }   // 2 + its subfolders (their '..'), as Linux counts
      return { ino, mode: S_IFDIR | (p !== undefined ? p & 0o7777 : 0o755), size: 4096, nlink, uid: ow[0], gid: ow[1], atime: t2(n.at || mt), mtime: t2(mt), ctime: t2(n.ct || mt) }; }   // (a folder's atime as set: utimensat)
    if (n.virt) return { ...n.virt, ino };
    const link = p !== undefined && (p & S_IFMT) === S_IFLNK;
    const mode = link ? S_IFLNK | 0o777 : S_IFREG | (p !== undefined ? p & 0o7777 : guessMode(rel) & 0o7777);
    const size = link ? te.encode(e.l || '').length : n.id && n.size !== undefined ? n.size : +e.s || 0;   // not e.s | 0: a file over 2 GB
    const mt = n.mt !== undefined ? n.mt : e.m || 0;
    return { ino, mode, size, nlink: n.gone ? 0 : n.names ? n.names.size : e.hn || 1, uid: ow[0], gid: ow[1], atime: t2(n.at || mt), mtime: t2(mt), ctime: t2(n.ct || mt) };
  }
  // ---- open files: one bridge id per file while Linux uses it; closed on close() (FLUSH), when Linux forgets the file, and at the end of a run
  function open(n, flags = 0) {
    if (n.id) return n.id;
    if (n.gone) throw fsError('ESTALE');
    const b = te.encode(n.rel), r = call(OFS.OPEN, b.length, flags, 0, b);
    if (r.res <= 0) {
      if (r.res === -ERR.EDQUOT) { if (Date.now() - quotaWarned > 10000) out('walios: stopped downloading Dropbox files for this command (it opened too many cloud-only files: grep -r / find over Dropbox downloads every file it reads). Use dbxsearch WORDS [FOLDER] to search names and contents without downloading, then open just the files you need.\n'); quotaWarned = Date.now(); }
      throw fail(r.res || -ERR.EIO);
    }
    n.id = r.res; n.size = big(r); n.openAt = performance.now(); opened.add(n); return n.id;
  }
  let quotaWarned = 0; const opened = new Set();
  function close(n) {
    if (!n.id) return; const id = n.id, size = n.size, wrote = n.wrote; n.id = 0; n.size = n.wrote = undefined; opened.delete(n); call(OFS.CLOSE, id, 0, 0, null);
    if (n.unlinked) { const u = n.unlinked; n.unlinked = null; try { pathCall(OFS.UNLINK, u); } catch { /* gone already */ } return; }
    // the kept listing learns the size and time (a new listing per file closed made 200 small files cost 2 s); not written: nothing changed
    const p = parentOf(n.rel), name = n.rel.slice(n.rel.lastIndexOf('/') + 1), e = p && p.list && p.list.ents.get(name);
    if (wrote) mirror(n);
    if (!wrote) return; if (!e || e.d) return stale(p);
    n.e = { ...e, ...(n.e.p !== undefined ? { p: n.e.p } : {}), s: size !== undefined ? size : e.s, m: Date.now() }; p.list.ents.set(name, n.e);
  }
  // ---- hard links: the names of one inode are one node here (Linux then shares the inode: mode, owner, times, nlink), n.names its paths.
  // The bridge keeps one file per name (walios: the same, opfs-worker.js OP.LINK records the group); a write through one name reaches the
  // others' files when it is closed (walios's kernel: linkMirror), by linking them again from the written one.
  const names = (n) => (n.names ? [...n.names] : [n.rel]);
  function mirror(n) {
    if (!n.names || n.names.size < 2 || n.virt) return;
    for (const r of n.names) if (r !== n.rel) { try { pathCall(OFS.UNLINK, r); pathCall(OFS.LINK, n.rel + '\0' + r); } catch { /* that name stays as it was */ } stale(parentOf(r)); }
  }
  function dropName(n, rel) {   // one name of a linked node goes: the node lives on under another
    n.names.delete(rel); if (n.virt) virt.delete(rel); else if (nodes.get(rel) === n) nodes.delete(rel);
    if (n.rel === rel) { if (n.id) close(n); n.rel = n.names.values().next().value; }
    if (n.names.size < 2) n.names = null;
    if (n.virt) { n.virt.nlink = n.names ? n.names.size : 1; n.virt.ctime = t2(Date.now()); } else n.ct = Date.now();
  }
  const max = () => data.length;
  function read(n, off, segs) {
    if (n.dir) throw fsError('EISDIR');
    const id = open(n); let got = 0;
    for (const s of segs) {
      for (let k = 0; k < s.length;) {
        const ask = Math.min(s.length - k, max()), r = call(OFS.READ, id, off + got, ask, null);
        if (r.res < 0) { if (got) return got; throw fail(r.res === -ERR.EBADF ? -ERR.EIO : r.res); }
        const size = big(r); if (size > 0) n.size = size - 1;
        if (!r.res) return got;
        s.set(data.subarray(0, r.res), k); k += r.res; got += r.res;
      }
    }
    return got;
  }
  function dropPriv(n) {   // a write by someone else drops setuid/setgid (Linux asks with the write)
    const p = n.e.p; if (p === undefined || (p & S_IFMT) === S_IFLNK) return; let m = p & 0o7777; const o = m;
    if (m & 0o4000) m &= ~0o4000; if ((m & 0o2010) === 0o2010) m &= ~0o2000; if (m === o) return;
    pathCall(OFS.SETMODE, n.rel, m); n.e = { ...n.e, p: m }; keep(n);
  }
  function write(n, off, segs, kill) {
    if (kill) dropPriv(n);
    if (n.dir) throw fsError('EISDIR');
    const id = open(n); let done = 0;
    for (const s of segs) for (let k = 0; k < s.length;) {
      const c = Math.min(s.length - k, max()), r = call(OFS.WRITE, id, off + done, c, s.subarray(k, k + c));
      if (r.res < 0) { if (done) return done; throw fail(r.res === -ERR.EBADF ? -ERR.EIO : r.res); }
      if (!r.res) { if (done) return done; throw fsError('EIO'); }
      k += r.res; done += r.res;
    }
    n.size = Math.max(n.size || 0, off + done); n.mt = undefined; n.wrote = true;
    return done;
  }
  function makeFile(d, name, mode, ctx) {
    const rel = join(d.rel, name); fence(rel);
    if (virt.has(rel)) throw fsError('EEXIST');
    const b = te.encode(rel), r = call(OFS.OPEN, b.length, 3, 0, b);   // create, exclusive: the bridge answers EEXIST (atomic there, as walios relies on)
    if (r.res <= 0) throw fail(r.res || -ERR.EIO);
    const n = nodeFor(rel, { n: name, s: 0, m: Date.now() }); n.id = r.res; n.size = 0; opened.add(n);
    if ((mode & 0o7777) !== (guessMode(rel) === 0o100755 ? 0o755 : 0o644)) { pathCall(OFS.SETMODE, rel, mode & 0o7777); n.e = { ...n.e, p: mode & 0o7777 }; }   // kept: a mode other than 0644 (walios), and a 0644 *.sh (git checkout), which would read back as the guessed 0755; privateDirs and .ssh stay 0600
    if (ctx && (ctx.uid || ctx.gid)) { pathCall(OFS.SETOWNER, rel, ctx.uid, ctx.gid); n.e = { ...n.e, o: [ctx.uid, ctx.gid] }; }
    changed(d); if (d.list) d.list.ents.set(name, n.e); else stale(d);   // the new name goes into the kept listing: no new listing per file made
    return n;
  }
  function rename(d1, n1, d2, n2, flags) {
    if (flags & ~1) throw fsError('EINVAL');   // RENAME_EXCHANGE: the bridge has nothing for it
    const a = join(d1.rel, n1), b = join(d2.rel, n2);
    fence(a); fence(b);
    const src = find(d1, n1, true); if (!src) throw fsError('ENOENT');
    if (a === b) return;
    if (src.dir && (b + '/').startsWith(a + '/')) throw fsError('EINVAL');
    const dst = find(d2, n2, true);
    if (dst && dst === src) return;   // two names of one inode: rename(2) does nothing
    if (dst && flags & 1) throw fsError('EEXIST');
    if (dst && src.dir && !dst.dir) throw fsError('ENOTDIR');
    if (dst && !src.dir && dst.dir) throw fsError('EISDIR');
    if (dst && dst.dir && listing(dst, true).size) throw fsError('ENOTEMPTY');
    return (async () => {
      if (isAppPath(a) && !isAppPath(b)) await protectedDelete(a);   // moving the app's data out of its folder is deleting it
      const keep = dst && dst.names && dst.names.size > 1;   // the name in the way is one of a link's names: the inode lives on
      if (dst && dst.virt) { virt.delete(b); if (keep) dropName(dst, b); else dst.gone = true; }   // a special file of this kernel's in the way
      else if (dst && src.virt) { pathCall(dst.dir ? OFS.RMDIR : OFS.UNLINK, b); if (keep) dropName(dst, b); else dst.gone = true; nodes.delete(b); }
      if (src.virt) { virt.delete(a); if (src.names) { src.names.delete(a); src.names.add(b); } if (src.rel === a) src.rel = b; src.e = { ...src.e, n: n2 }; virt.set(b, src); }
      else if (src.names && src.names.size > 1) {
        if (src.id) close(src);
        if (dst && dst.id && !keep) close(dst);
        pathCall(OFS.RENAME, a + '\0' + b);
        if (dst && !keep) { dst.gone = true; nodes.delete(b); } else if (keep) dropName(dst, b);
        src.names.delete(a); src.names.add(b); if (nodes.get(a) === src) nodes.delete(a); nodes.set(b, src); if (src.rel === a) src.rel = b; src.ct = Date.now();
      }
      else {
        if (src.id) close(src);
        if (dst && dst.id) close(dst);
        pathCall(src.dir ? OFS.RENAMEDIR : OFS.RENAME, a + '\0' + b);
        if (src.e.p === undefined) {   // the mode goes with the file: not the new name's guess (x.tmp -> x.sh stays 0644), and not the mode record of what
          // was at the new name (walios's opfs-worker.js keeps the replaced entry's record when the moved one has none: a file read back as a symlink)
          const m = src.dir ? 0o755 : guessMode(a) & 0o7777;
          if ((dst && dst.e.p !== undefined) || (!src.dir && guessMode(a) !== guessMode(b) && guessMode(b) !== 0o100600)) { pathCall(OFS.SETMODE, b, m); src.e = { ...src.e, p: m }; }
        }
        const moved = []; for (const [k, v] of nodes) if (k === a || k.startsWith(a + '/')) moved.push([k, v]);
        if (keep) dropName(dst, b); else if (dst) { dst.gone = true; nodes.delete(b); }
        for (const [k] of moved) nodes.delete(k);
        for (const [k, v] of moved) { v.rel = b + k.slice(a.length); nodes.set(v.rel, v); }
        src.e = { ...src.e, n: n2 };
      }
      stale(d1); stale(d2); changed(d1); changed(d2);
    })();
  }

  return {
    root, stats, valid: { entry: 1, attr: 1, missing: 1 }, freshDirs: true,   // the host changes the folder too
    attr, kind: attr,
    lookup: (d, name) => find(d, name),
    list: (d) => {
      const ents = listing(d), out = [];
      for (const k of [...d.cookies.keys()]) if (!ents.has(k)) d.cookies.delete(k);
      for (const [name, e] of ents) {
        if (d === root && hidden.has(name)) continue;
        let c = d.cookies.get(name); if (c === undefined) d.cookies.set(name, (c = d.next++));
        out.push({ name, node: virt.get(join(d.rel, name)) || nodeFor(join(d.rel, name), e), cookie: c });
      }
      return out.sort((x, y) => x.cookie - y.cookie);
    },
    readlink: (n) => { refresh(n); if (n.e.p === undefined || (n.e.p & S_IFMT) !== S_IFLNK) throw fsError('EINVAL'); return n.e.l || ''; },
    read, write,
    setattr: (n, c) => {
      fence(n.rel);
      if (n.virt) { const v = n.virt, ms = (t) => (t === 'now' ? Date.now() : t[0] * 1000 + t[1] / 1e6); if (c.mode !== undefined) v.mode = (v.mode & S_IFMT) | (c.mode & 0o7777); if (c.killPriv) { if (v.mode & 0o4000) v.mode &= ~0o4000; if ((v.mode & 0o2010) === 0o2010) v.mode &= ~0o2000; } if (c.uid !== undefined) v.uid = c.uid; if (c.gid !== undefined) v.gid = c.gid;
        if (c.mtime) v.mtime = t2(ms(c.mtime)); if (c.atime) v.atime = t2(ms(c.atime)); v.ctime = t2(Date.now()); return; }
      if (c.size !== undefined) { if (n.dir) throw fsError('EISDIR'); const id = open(n), r = call(OFS.TRUNC, id, c.size, 0, null); if (r.res < 0) throw fail(r.res); n.size = c.size; n.e = { ...n.e, s: c.size, m: Date.now() }; n.mt = undefined; n.wrote = true; }
      if (c.mode !== undefined || c.killPriv) {
        const a = attr(n); let m = c.mode !== undefined ? c.mode & 0o7777 : a.mode & 0o7777;
        if (c.killPriv) { if (m & 0o4000) m &= ~0o4000; if ((m & 0o2010) === 0o2010) m &= ~0o2000; }
        if ((a.mode & S_IFMT) === S_IFLNK) m = 0o120777;
        if (m !== (a.mode & 0o7777)) { for (const r of names(n)) pathCall(OFS.SETMODE, r, m); n.e = { ...n.e, p: m }; }   // the same mode again (tar's chmod after each file): nothing to tell the bridge
      }
      if (c.uid !== undefined || c.gid !== undefined) { const ow = n.e.o || [0, 0], u = c.uid ?? ow[0], g = c.gid ?? ow[1]; if (u !== ow[0] || g !== ow[1]) { for (const r of names(n)) pathCall(OFS.SETOWNER, r, u, g); n.e = { ...n.e, o: [u, g] }; } }
      const ms = (t) => (t === 'now' ? Date.now() : t[0] * 1000 + t[1] / 1e6);
      if (c.mtime) {
        const t = ms(c.mtime);
        if (n.dir) n.mt = t;   // (the bridge keeps no directory times: walios's kernel neither)
        else { if (n.id) close(n); const r = pathCall(OFS.SETMTIME, n.rel, Math.floor(t / 1000) >>> 0, Math.round(t % 1000)); n.mt = t; n.e = { ...n.e, m: t }; void r; }
      }
      if (c.atime) n.at = ms(c.atime);
      n.ct = Date.now(); keep(n);
    },
    mknod: (d, name, mode, rdev, ctx) => {
      const type = mode & S_IFMT;
      if (!type || type === S_IFREG) return makeFile(d, name, S_IFREG | (mode & 0o7777), ctx);
      const rel = join(d.rel, name); fence(rel);
      if (find(d, name, true)) throw fsError('EEXIST');
      const n = new Node(rel, false), now = t2(Date.now());   // the bridge has no special files: this kernel keeps them
      n.e = { n: name, s: 0, m: Date.now() }; n.virt = { mode, size: 0, nlink: 1, uid: ctx?.uid | 0, gid: ctx?.gid | 0, rdev, atime: now, mtime: now, ctime: now };
      virt.set(rel, n); stale(d); changed(d); return n;
    },
    mkdir: (d, name, mode, ctx) => {
      const rel = join(d.rel, name); fence(rel);
      if (find(d, name, true)) throw fsError('EEXIST');
      pathCall(OFS.MKDIR, rel);
      const e = { n: name, d: 1 };
      if ((mode & 0o7777) !== 0o755) { pathCall(OFS.SETMODE, rel, mode & 0o7777); e.p = mode & 0o7777; }
      if (ctx && (ctx.uid || ctx.gid)) { pathCall(OFS.SETOWNER, rel, ctx.uid, ctx.gid); e.o = [ctx.uid, ctx.gid]; }
      if (d.list) d.list.ents.set(name, e); else stale(d); changed(d); const n = nodeFor(rel, e); n.mt = Date.now(); n.list = { at: performance.now(), ents: new Map() }; return n;   // both listings kept: no new listing per folder made
    },
    symlink: (d, name, target, ctx) => {
      const rel = join(d.rel, name); fence(rel);
      pathCall(OFS.SYMLINK, rel + '\0' + target);
      const e = { n: name, s: target.length, m: Date.now(), p: S_IFLNK | 0o777, l: target };
      if (ctx && (ctx.uid || ctx.gid)) { pathCall(OFS.SETOWNER, rel, ctx.uid, ctx.gid); e.o = [ctx.uid, ctx.gid]; }
      stale(d); changed(d); return nodeFor(rel, e);
    },
    link: (n, d, name) => {
      if (n.dir) throw fsError('EPERM');
      const rel = join(d.rel, name); fence(rel);
      if (find(d, name, true)) throw fsError('EEXIST');
      if (!n.names) n.names = new Set([n.rel]);
      if (n.virt) { n.names.add(rel); virt.set(rel, n); n.virt.nlink = n.names.size; n.virt.ctime = t2(Date.now()); stale(d); changed(d); return n; }   // this kernel's special files
      if (n.id) close(n);   // pending writes land first
      pathCall(OFS.LINK, n.rel + '\0' + rel);   // OPFS keeps a copy there, and the bridge records the group (walios)
      n.names.add(rel); nodes.set(rel, n);
      stale(d); changed(d); stale(parentOf(n.rel)); refresh(n); n.ct = Date.now();
      return n;   // the same node: one inode for both names
    },
    unlink: async (d, name) => {
      const rel = join(d.rel, name); fence(rel);
      if (virt.has(rel)) { const v = virt.get(rel); if (v.names && v.names.size > 1) dropName(v, rel); else { v.gone = true; virt.delete(rel); } stale(d); changed(d); return; }
      await protectedDelete(rel);
      const n = nodes.get(rel);
      if (n && n.id && n.rel === rel && !(n.names && n.names.size > 1)) {   // open: kept under a hidden name until it is closed
        const u = join(d.rel, UNLINKED + Date.now().toString(36) + '-' + ++unlinkedSeq);
        pathCall(OFS.RENAME, rel + '\0' + u); n.unlinked = u; n.rel = u; n.gone = true; nodes.delete(rel); stale(d); changed(d); return;
      }
      if (n && n.id && n.rel === rel) close(n);
      pathCall(OFS.UNLINK, rel);
      if (n && n.names && n.names.size > 1) { dropName(n, rel); stale(parentOf(n.rel)); stale(d); changed(d); return; }
      if (n) { n.gone = true; nodes.delete(rel); }
      if (d.list && !(d.list.ents.get(name) || {}).hn) d.list.ents.delete(name); else stale(d); changed(d);   // the name leaves the kept listing: no new listing per file deleted (a hard link's peers re-listed)
    },
    rmdir: async (d, name) => {
      const rel = join(d.rel, name); fence(rel);
      const n = find(d, name, true); if (!n) throw fsError('ENOENT'); if (!n.dir) throw fsError('ENOTDIR');
      if (listing(n, true).size) throw fsError('ENOTEMPTY');
      await protectedDelete(rel);
      pathCall(OFS.RMDIR, rel);
      n.gone = true; nodes.delete(rel); if (d.list) d.list.ents.delete(name); else stale(d); changed(d);
    },
    rename,
    flush: (n) => { if (n.id) close(n); },
    fsync: (n) => { if (!n.id) return; const r = call(OFS.FSYNC, n.id, 0, 0, null); if (r.res < 0) throw fail(r.res); },
    syncfs: () => { for (const n of [...opened]) { const r = call(OFS.FSYNC, n.id, 0, 0, null); if (r.res < 0) throw fail(r.res); } },
    statfs: () => ({ bsize: 4096, total: 16 * 2 ** 30, free: 15 * 2 ** 30, files: nodes.size }),
    forget: (n) => { if (n.id) close(n); if (!n.virt && n !== root) for (const r of names(n)) if (nodes.get(r) === n) nodes.delete(r); },
    destroy: () => { for (const n of [...opened]) close(n); },
    about: (n) => (n ? guest(n.rel) : ''),
    // this Linux's lock on a file as a whole, for other tabs: a Web Lock in the bridge, as walios's kernel does (whole-file across tabs)
    lock: (n, level) => { if (n.dir || n.virt || dead || !ctl) return true; const b = te.encode(n.rel); return call(level ? OFS.LOCK : OFS.UNLOCK, b.length, level, 0, b).res >= 0; },
    state: () => ({ dead, ready: !!ctl, open: opened.size, scope, mount }),
    call: (what, m = {}) => {
      if (what === 'sab') { ctl = new Int32Array(m.sab, 0, 8); data = new Uint8Array(m.sab, 32); scope = String(m.scope || '').replace(/^\/+|\/+$/g, ''); dead = false; return true; }
      if (what === 'hostCfg') { if (typeof m.appDir === 'string') APP_DIR = m.appDir.replace(/^\/+|\/+$/g, ''); if (Array.isArray(m.privateDirs)) PRIVATE_DIRS = m.privateDirs.map((x) => '/' + String(x).split('/').filter(Boolean).join('/')).filter((x) => x !== '/'); return true; }
      if (what === 'run') {
        if (m.opfs) mount = '/' + String(m.opfs).split('/').filter(Boolean).join('/');
        hidden = new Set((Array.isArray(m.opfsHidden) ? m.opfsHidden : []).map((h) => String(h).replace(/^\/+|\/+$/g, '')).filter(Boolean));
        writable = Array.isArray(m.opfsWritable) && m.opfsWritable.length ? m.opfsWritable.map((w) => String(w).replace(/^\/+|\/+$/g, '')).filter(Boolean) : null;
        for (const n of nodes.values()) n.list = null;   // listings of earlier runs are looked at again
        return { ready: !!ctl, dead };
      }
      if (what === 'runEnd') { const un = []; for (const n of [...opened]) { n.id = 0, n.size = undefined; if (n.unlinked) un.push(n.unlinked), n.unlinked = null; } opened.clear(); if (ctl && !dead) { call(OFS.RELEASE, 0, 0, 0, null); for (const u of un) try { pathCall(OFS.UNLINK, u); } catch { /* gone */ } } return true; }
      throw new Error('walios-bridge: no call ' + what);
    },
  };
}
