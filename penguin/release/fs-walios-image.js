// walios's disk image (.walios-image/a.img, b.img in the browser's storage) as a Penguin file device (virtiofs, fs-fuse.js).
// The image is read and written by walios's own code (fs-walios-dsk.js, made from kernel/wali-worker.js by fs-walios-gen.mjs): the same
// records, the same Web Locks and sharing with every other walios or Penguin kernel of the browser, the same migration, export,
// catch-up and host file operations. Linux sees the image's tree, which lives in this worker's memory (contents read from the image on
// demand where the browser allows shared handles), and every change Linux makes goes into that tree at once; passes save it as walios does:
// at the start and end of every run, every 2 s while something changed, on fsync/sync, around host operations (fsop, disk-sync).
//
//   storage({ kind: 'walios-image', tag: 'wimage', writeback: false })     then   image.call('mount', runMsg)   and in Linux   mount -t virtiofs wimage /root
// call(): 'mount' (run message's disk options) -> { mounted, dead, legacy, mount }   'runEnd'   'sync' (disk-sync)   'fsop' (message) -> the fsop-r reply
//         'hostCfg' (host-cfg message)   'stat' -> walios's statistics text
// Events (fs: 'event'): walios's messages to the host as they are (disk-changed, disk-migrate-progress, disk-migrated, disk-gone), and
// { t: 'out', fd: 2, s } for walios's "[host] ..." lines.
import { diskImage } from './fs-walios-dsk.js';
import { fsError } from './fs-fuse.js';

const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;
const t2 = (ms) => { ms = +ms || 0; const s = Math.floor(ms / 1000); return [s, Math.round((ms - s * 1000) * 1e6)]; };
const ms = (t) => (t === 'now' ? Date.now() : t[0] * 1000 + t[1] / 1e6);
const TICK_MS = 2000;

class Dir { constructor(p) { this.p = p; this.cookies = new Map(); this.next = 3; } }

export function waliosImageBackend(o = {}) {
  const emit = o.emit || (() => {});
  const waiting = new Map();   // fsop id -> resolve
  const env = {
    self: { postMessage(m) { if (m && m.t === 'fsop-r' && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; } emit(m); }, __dskVerify: !!o.verify, __dskFailReload: 0, __dskNoShare: !!o.noShare, navigator: globalThis.navigator },
    out: (s, fd) => emit({ t: 'out', fd: fd || 2, s: String(s) }),
  };
  const D = diskImage(env), { files, dirs } = D;
  const stats = { passes: 0 };
  // ---- nodes: a directory is a Dir by path (kept across renames of this device), a file or symlink is walios's own file object ----
  const root = new Dir(null), dirNodes = new Map();
  const mountPath = () => (D.dsk ? D.dsk.mount : '/');
  const pathOf = (d) => (d === root ? mountPath() : d.p);
  const dirNode = (p) => { if (p === mountPath()) return root; let d = dirNodes.get(p); if (!d) dirNodes.set(p, (d = new Dir(p))); return d; };
  const join = (p, n) => (p === '/' ? '/' + n : p + '/' + n);
  const inos = new WeakMap(), dirInos = new Map(); let inoSeq = 2;
  const inoOf = (x) => { let n = inos.get(x); if (!n) inos.set(x, (n = ++inoSeq)); return n; };
  const dirIno = (p) => { if (p === mountPath()) return 1; let n = dirInos.get(p); if (!n) dirInos.set(p, (n = ++inoSeq)); return n; };
  const isDir = (n) => n instanceof Dir;
  const live = (d) => { const p = pathOf(d); if (!dirs.has(p)) throw fsError('ENOENT'); return p; };
  const ro = (p) => { if (D.inOpfs(p)) throw fsError('EBUSY'); };   // the bridge's mount point: its own device
  const changed = () => D.dirty();
  // walios's dskRO: a multi-folder chat (diskWritable) may change only its folders, the image root's dot-folders and the app's folder
  const fence = (p) => {
    const k = D.dsk; if (!k || !k.writable || D.dskSkip(p) || D.dskRelOf(p) === null) return;
    const r = D.dskIRel(D.dskOut(p)); if (r === null || r === '' || r.startsWith('.') || D.inAppDir(r)) return;
    if (!D.dskMayWrite(D.dskOut(p))) throw fsError('EROFS');
  };
  // the bridge device asks whether its delete-override file is here (beside a bridge that is the app's folder)
  if (o.peer) o.peer.onmessage = (ev) => { const q = ev.data || {}; o.peer.postMessage({ id: q.id, exists: files.has(q.path) || dirs.has(q.path) }); };
  const nlink = (f) => (f.gone ? 0 : f.nlinkRef ? f.nlinkRef.n : 1);

  function attr(n) {
    if (isDir(n)) {
      const p = pathOf(n); if (!dirs.has(p)) throw fsError('ENOENT');
      const ow = D.dirOwners.get(p), mt = D.dirMtimes.get(p) || 0;
      return { ino: dirIno(p), mode: S_IFDIR | (D.dirModes.has(p) ? D.dirModes.get(p) : 0o755), size: 4096, nlink: 2, uid: ow ? ow.uid | 0 : 0, gid: ow ? ow.gid | 0 : 0,
        atime: t2(D.dirAtimes.get(p) || mt), mtime: t2(mt), ctime: t2(D.dirCtimes.get(p) || mt), blocks: 8 };
    }
    const f = n, sym = f.sym !== undefined;
    const size = sym ? new TextEncoder().encode(String(f.sym)).length : f.size;
    return { ino: inoOf(f), mode: sym ? S_IFLNK | 0o777 : (f.mode & S_IFMT ? f.mode : S_IFREG | f.mode), size, nlink: nlink(f), uid: f.uid | 0, gid: f.gid | 0, rdev: f.rdev || 0,
      atime: t2(f.atimeMs ?? f.mtimeMs), mtime: t2(f.mtimeMs), ctime: t2(f.ctimeMs ?? f.mtimeMs) };
  }
  // a file's path as Linux last reached it (lookup, create, rename): a multi-folder chat's fence needs it for writes and setattr
  const fileAt = new WeakMap(), at = (f, p) => { if (f) fileAt.set(f, p); return f; }, fenceFile = (f) => { const p = fileAt.get(f); if (p !== undefined) fence(p); };
  function lookup(d, name) {
    const p = live(d), c = join(p, name);
    if (dirs.has(c)) return dirNode(c);
    return at(files.get(c), c) || null;
  }
  function list(d) {
    const p = live(d), names = dirs.get(p), out = [];
    for (const k of [...d.cookies.keys()]) if (!names.has(k)) d.cookies.delete(k);
    for (const name of names) { let c = d.cookies.get(name); if (c === undefined) d.cookies.set(name, (c = d.next++)); const node = lookup(d, name); if (node) out.push({ name, node, cookie: c }); }
    return out.sort((a, b) => a.cookie - b.cookie);
  }
  const place = (p, name) => { dirs.get(p).add(name); D.dirTouch(p); };
  const unplace = (p, name) => { dirs.get(p).delete(name); D.dirTouch(p); };
  const owner = (f, ctx) => { if (ctx && (ctx.uid || ctx.gid)) { f.uid = ctx.uid; f.gid = ctx.gid; } };
  const fresh = (d, name) => { const p = live(d), c = join(p, name); fence(c); if (dirs.has(c) || files.has(c)) throw fsError('EEXIST'); return [p, c]; };
  function newFile(d, name, mode, ctx, extra) {
    const [p, c] = fresh(d, name), t = Date.now();
    const f = Object.assign({ data: new Uint8Array(0), size: 0, mode, mtimeMs: t, ctimeMs: t, atimeMs: t }, extra);
    owner(f, ctx); files.set(c, f); at(f, c); place(p, name); changed(); return f;
  }
  // remove a name; a file's object lives on while Linux holds it (an unlinked open file)
  function dropName(p, name) {
    const c = join(p, name), f = files.get(c);
    if (f) { if (f.nlinkRef && f.nlinkRef.n > 1) f.nlinkRef.n--; else f.gone = true; f.ctimeMs = Date.now(); }
    D.rmEntry(c); changed();
  }
  function moveTree(from, to) {   // every entry under `from` (a directory) to `to`, with its metadata
    const re = (k) => to + k.slice(from.length), under = (k) => k === from || k.startsWith(from + '/');
    for (const M of [files, dirs, D.dirMtimes, D.dirCtimes, D.dirAtimes, D.dirOwners, D.dirModes]) {
      const mv = []; for (const [k, v] of M) if (under(k)) mv.push([k, v]);
      for (const [k] of mv) M.delete(k); for (const [k, v] of mv) M.set(re(k), v);
    }
    const nodes = []; for (const [k, v] of dirNodes) if (under(k)) nodes.push([k, v]);
    for (const [k] of nodes) dirNodes.delete(k); for (const [k, v] of nodes) { v.p = re(k); dirNodes.set(v.p, v); }
    for (const [k, v] of [...dirInos]) if (under(k)) { dirInos.delete(k); dirInos.set(re(k), v); }
  }
  function rename(d1, n1, d2, n2, flags) {
    if (flags & ~3) throw fsError('EINVAL');
    const p1 = live(d1), p2 = live(d2), a = join(p1, n1), b = join(p2, n2);
    if (D.inOpfs(a) || D.inOpfs(b)) throw fsError('EXDEV');
    fence(a); fence(b);
    const aDir = dirs.has(a), bDir = dirs.has(b), bThere = bDir || files.has(b);
    if (!aDir && !files.has(a)) throw fsError('ENOENT');
    if (a === b) return;
    if (aDir && (b + '/').startsWith(a + '/')) throw fsError('EINVAL');
    if (flags & 1 && bThere) throw fsError('EEXIST');
    const now = Date.now();
    if (flags & 2) {   // RENAME_EXCHANGE
      if (!bThere) throw fsError('ENOENT');
      if (aDir && bDir && ((a + '/').startsWith(b + '/'))) throw fsError('EINVAL');
      const tmp = a + '\0x';
      if (aDir) moveTree(a, tmp); else { files.set(tmp, files.get(a)); files.delete(a); }
      if (bDir) moveTree(b, a); else { files.set(a, files.get(b)); files.delete(b); }
      if (aDir) moveTree(tmp, b); else { files.set(b, files.get(tmp)); files.delete(tmp); }
      D.dirTouch(p1); D.dirTouch(p2); changed(); return;
    }
    if (bThere) {
      if (aDir && !bDir) throw fsError('ENOTDIR');
      if (!aDir && bDir) throw fsError('EISDIR');
      if (bDir && dirs.get(b).size) throw fsError('ENOTEMPTY');
      dropName(p2, n2);
    }
    if (aDir) { moveTree(a, b); unplace(p1, n1); place(p2, n2); D.dirCtimes.set(b, now); }
    else { const f = files.get(a); files.delete(a); unplace(p1, n1); files.set(b, f); at(f, b); place(p2, n2); f.ctimeMs = now; f.dv = (f.dv | 0) + 1; }
    changed();
  }
  const sync = (why) => (D.dsk && !D.dsk.dead ? D.dskSync(why, 'always') : Promise.resolve(0));
  const syncErr = async (why) => { const r = await sync(why); if (r || (D.dsk && D.dsk.dead)) throw fsError('EIO'); };
  let tick = 0;

  return {
    root, stats, valid: { entry: 1, attr: 1, missing: 1 },
    attr, lookup, list,
    kind: (n) => attr(n),
    readlink: (n) => { if (isDir(n) || n.sym === undefined) throw fsError('EINVAL'); return String(n.sym); },
    read: (n, off, segs) => {
      if (isDir(n)) throw fsError('EISDIR');
      let want = 0; for (const s of segs) want += s.length;
      const b = D.fileRead(n, off, want), e = D.ioError; if (e) throw fsError('EIO');
      let k = 0; for (const s of segs) { if (k >= b.length) break; const part = b.subarray(k, k + s.length); s.set(part); k += part.length; }
      return k;
    },
    write: (n, off, segs, kill) => {
      if (isDir(n)) throw fsError('EISDIR');
      if (n.gone && !n.data && !n.lzOut) throw fsError('ESTALE');
      fenceFile(n);
      let k = 0; for (const s of segs) { D.fileWrite(n, off + k, s); k += s.length; }
      if (kill && n.mode !== undefined) { let m = n.mode; if (m & 0o4000) m &= ~0o4000; if ((m & 0o2010) === 0o2010) m &= ~0o2000; n.mode = m; }   // a write by someone else drops setuid/setgid (Linux asks)
      return k;
    },
    setattr: (n, c) => {
      const now = Date.now();
      if (isDir(n)) {
        const p = live(n); fence(p);
        if (c.size !== undefined) throw fsError('EISDIR');
        if (c.mode !== undefined) D.dirModes.set(p, c.mode & 0o7777);
        if (c.uid !== undefined || c.gid !== undefined) { const ow = D.dirOwners.get(p) || { uid: 0, gid: 0 }; D.dirOwners.set(p, { uid: c.uid ?? ow.uid, gid: c.gid ?? ow.gid }); }
        if (c.mtime) D.dirMtimes.set(p, ms(c.mtime));
        if (c.atime) D.dirAtimes.set(p, ms(c.atime));
        D.dirCtimes.set(p, c.ctime ? ms(c.ctime) : Math.max(now, D.dirMtimes.get(p) || 0));
        changed(); return;
      }
      const f = n; fenceFile(f);
      if (c.size !== undefined) { if (f.sym !== undefined) throw fsError('EINVAL'); const e = D.truncFile(f, c.size); if (e) throw Object.assign(fsError('EIO'), { errno: e }); }
      if (c.mode !== undefined) f.mode = (f.mode & S_IFMT) | (c.mode & 0o7777);
      if (c.uid !== undefined) f.uid = c.uid;
      if (c.gid !== undefined) f.gid = c.gid;
      if (c.killPriv) { let m = f.mode; if (m & 0o4000) m &= ~0o4000; if ((m & 0o2010) === 0o2010) m &= ~0o2000; f.mode = m; }
      if (c.mtime) f.mtimeMs = ms(c.mtime);
      if (c.atime) f.atimeMs = ms(c.atime);
      f.ctimeMs = c.ctime ? ms(c.ctime) : now; f.dv = (f.dv | 0) + 1;
      changed();
    },
    mknod: (d, name, mode, rdev, ctx) => {
      const type = mode & S_IFMT;
      if (!type || type === S_IFREG) return newFile(d, name, S_IFREG | (mode & 0o7777), ctx);
      return newFile(d, name, mode, ctx, { fnode: true, rdev });   // fifo, socket, device: Linux's own; never saved (as in walios)
    },
    mkdir: (d, name, mode, ctx) => {
      const [p, c] = fresh(d, name); ro(c);
      D.mkdirp(c); D.dirModes.set(c, mode & 0o7777);
      if (ctx && (ctx.uid || ctx.gid)) D.dirOwners.set(c, { uid: ctx.uid, gid: ctx.gid });
      // set-group-ID directories hand their group on, as on Linux
      const pm = D.dirModes.has(p) ? D.dirModes.get(p) : 0o755;
      if (pm & 0o2000) { const po = D.dirOwners.get(p); D.dirOwners.set(c, { uid: ctx ? ctx.uid : 0, gid: po ? po.gid : 0 }); D.dirModes.set(c, (mode & 0o7777) | 0o2000); }
      changed(); return dirNode(c);
    },
    symlink: (d, name, target, ctx) => newFile(d, name, S_IFLNK | 0o777, ctx, { sym: target }),
    link: (n, d, name) => {
      if (isDir(n)) throw fsError('EPERM');
      if (n.gone) throw fsError('ENOENT');
      const [p, c] = fresh(d, name);
      const ref = n.nlinkRef || (n.nlinkRef = { n: 1 }); ref.n++;
      files.set(c, n); place(p, name); n.ctimeMs = Date.now(); changed();
    },
    unlink: (d, name) => {
      const p = live(d), c = join(p, name); fence(c);
      if (dirs.has(c)) throw fsError('EISDIR');
      if (!files.has(c)) throw fsError('ENOENT');
      dropName(p, name);
    },
    rmdir: (d, name) => {
      const p = live(d), c = join(p, name); fence(c);
      if (!dirs.has(c)) throw fsError(files.has(c) ? 'ENOTDIR' : 'ENOENT');
      if (D.inOpfs(c)) throw fsError('EBUSY');
      if (dirs.get(c).size) throw fsError('ENOTEMPTY');
      D.rmEntry(c); dirNodes.delete(c); changed();
    },
    rename,
    fsync: () => syncErr('fsync'), syncfs: () => syncErr('syncfs'),
    statfs: () => ({ bsize: 4096, total: 16 * 2 ** 30, free: 15 * 2 ** 30, files: files.size + dirs.size }),
    hold: (n) => { if (!isDir(n)) D.heldFds.set(n, { file: n }); },
    forget: (n) => { if (!isDir(n)) D.heldFds.delete(n); },
    destroy: () => sync('destroy'),
    about: (n) => (n ? (isDir(n) ? pathOf(n) : 'file ' + inoOf(n)) : ''),
    state: () => ({ mounted: !!(D.dsk && !D.dsk.dead), mount: D.dsk && D.dsk.mount, entries: files.size + dirs.size }),
    // ---- the host's side ----
    call: async (what, m = {}) => {
      if (what === 'hostCfg') { D.hostCfg(m); return true; }
      if (what === 'mount') {
        if (!m.disk) return { mounted: false };
        if (m.opfs !== undefined || m.opfsAlso) D.setOpfs(m.opfs && D.norm(m.opfs, '/') !== D.norm(m.disk, '/') ? m.opfs : null, m.opfsAlso);
        if (!D.dsk) await D.dskMount(D.norm(m.disk, '/'), m.diskStore || '.walios-image', { prefix: m.diskPrefix, writable: m.diskWritable, migrate: m.diskMigrate, as: m.diskAs, cache: m.diskCache, share: m.diskShare, blob: m.diskBlob });
        else await D.dskSync('run-start');
        if (D.dsk && D.dsk.dead && !D.dsk.legacy && await D.dskLegacyNow(D.dsk.store)) D.dsk.legacy = true;
        if (!tick) tick = setInterval(() => { if (D.dsk && !D.dsk.dead) D.dskSync('tick'); }, TICK_MS);
        return { mounted: !!(D.dsk && !D.dsk.dead), dead: !!(D.dsk && D.dsk.dead), legacy: !!(D.dsk && D.dsk.legacy), mount: D.dsk && D.dsk.mount };
      }
      if (what === 'runEnd') return D.dsk ? D.dskSync('run-end') : 0;
      if (what === 'sync') return D.dsk && !D.dsk.dead ? D.dskSync('host', 'always') : 0;
      if (what === 'fsop') return new Promise((res) => { waiting.set(m.id, res); D.dskFsop(m); });
      if (what === 'stat') return D.dskStatText();
      throw new Error('walios-image: no call ' + what);
    },
  };
}
