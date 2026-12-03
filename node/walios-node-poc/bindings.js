'use strict';
// Synthetic internalBinding(). Every binding Node's lib/ asks for is served here or
// recorded as a miss. Nothing below calls into the host Node's own bindings -- the
// point of the spike is that node's lib/*.js runs on OUR kernel seam.
const { VfsError } = require('./vfs.js');
// the PAGE's URL, captured before node's own replaces globalThis.URL (process-setup): the url
// binding below parses with it, and node's URL calling back into itself would never return
const NativeURL = globalThis.URL;
// and for the rest of the glue: esm.js makes blob: module URLs with the page's createObjectURL
if (!globalThis.__waliosPlatformURL) Object.defineProperty(globalThis, '__waliosPlatformURL', { value: NativeURL });
const CONST = require('./constants.json');
const UVMSG = require('./uv-errmsg.json');
const { makeBufferBinding } = require('./buffer-binding.js');
const { makeTcpWrap } = require('./tcp-wrap.js');
const { makeDnsWrap } = require('./dns-wrap.js');
const { makeHttpParser } = require('./http-parser.js');
const { makeChildProcess } = require('./child-process.js');
const { makePipeWrap } = require('./pipe-wrap.js');
const { makeProcessWrap } = require('./process-wrap.js');
const { makeContextify } = require('./contextify.js');

// privateSymbols is read off internalBinding('util') (lib/internal/errors.js:939),
// and must be STABLE across reads -- a fresh Symbol per access silently breaks
// every err[arrow_message_private_symbol] round trip.
const PRIVATE_SYMBOLS = new Proxy({}, (() => {
  const made = new Map();
  return { get: (t, k) => { const s = String(k); if (!made.has(s)) made.set(s, Symbol(s)); return made.get(s); } };
})());

// One array, shared by internalBinding('stream_wrap') and tcp_wrap.
const STREAM_BASE_STATE = new Int32Array(8);

const HRTIME_AB = new ArrayBuffer(16);
const HRTIME_BUF = new Uint32Array(HRTIME_AB);
const HRTIME_BIG = new BigUint64Array(HRTIME_AB, 0, 1);

function makeBindings(vfs, trace, realm) {
  realm = realm || {};
  const hit = (n, k) => { trace.used.add(n + '.' + k); };
  const miss = (n, k) => { trace.missing.add(n + '.' + k); };

  // ONE pipe_wrap for both bindings. child_process constructs its stdio handles from
  // internalBinding('pipe_wrap').Pipe and passes them into process_wrap's spawn(), so
  // a second instance would hand it a different class than the one it built.
  const PIPE_WRAP = (realm.sys && realm.mem) ? makePipeWrap(realm.sys, realm.mem, {
    streamBaseState: STREAM_BASE_STATE,
    kReadBytesOrError: 0, kArrayBufferOffset: 1, kBytesWritten: 2, kLastWriteWasAsync: 3,
    getBuffer: () => realm.Buffer,
    pending: realm.pending,
    trace: (m) => realm.trace && realm.trace('[pipe] ' + m),
    uvErrno: { UV_EOF: -4095 },
  }) : null;

  // ---- fs: the binding that actually proves the thesis -------------------
  function statArray(st, bigint) {
    const A = bigint ? BigInt64Array : Float64Array;
    const a = new A(18);
    const v = (x) => (bigint ? BigInt(Math.trunc(x)) : x);
    // a time in ms as (sec, nsec) with nsec in [0, 1e9): before 1970 the second is the floor
    const ts = (ms) => { const s = Math.floor(ms / 1000); return [s, Math.round((ms - s * 1000) * 1e6)]; };
    const m = st.mtimeTs || ts(st.mtime), at = st.atimeTs || m, c = st.ctimeTs || m;
    const has = st.nlink !== undefined;
    a[0] = v(has ? st.dev : 2049); a[1] = v(st.mode); a[2] = v(has ? st.nlink : 1); a[3] = v(has ? st.uid : 0); a[4] = v(has ? st.gid : 0);
    a[5] = v(has ? st.rdev : 0); a[6] = v(has ? st.blksize : 4096); a[7] = v(st.ino); a[8] = v(st.size);
    a[9] = v(has ? st.blocks : Math.ceil(st.size / 512));
    // libuv without statx: birthtime is the ctime (uv__to_stat)
    [at, m, c, c].forEach((p, k) => { a[10 + 2 * k] = v(p[0]); a[11 + 2 * k] = v(p[1]); });
    return a;
  }
  // node's UVException (src/api/exceptions.cc): "<code>: <uv_strerror>, <syscall> '<path>' -> '<dest>'"
  // -- the description is libuv's (uv.h UV_ERRNO_MAP, uv-errmsg.json); it was left out, so every
  // fs error read "ENOENT: stat '/x'" and tests matching node's text failed.
  const uvErr = (e, sys, path, dest) => {
    const desc = UVMSG[e.code] || e.code;
    let msg = e.code + ': ' + desc + ', ' + sys;
    if (path !== undefined && path !== null && path !== '') msg += " '" + path + "'";
    if (dest !== undefined && dest !== null && dest !== '') msg += " -> '" + dest + "'";
    const err = new Error(msg);
    const en = typeof e.errno === 'number' ? e.errno : CONST.os.errno[e.code]; err.errno = typeof en === 'number' ? -Math.abs(en) : en; err.code = e.code; err.syscall = sys;
    if (path) err.path = String(path);
    if (dest) err.dest = String(dest);
    return err;
  };
  const wrap = (sys) => (fn) => (...a) => {
    try { return fn(...a); }
    catch (e) { if (e instanceof VfsError) throw uvErr(e, e.syscall || sys, e.path); throw e; }
  };
  // an operation that reports itself and its argument whatever step inside failed (uv_fs_realpath)
  const wrapSelf = (sys) => (fn) => (...a) => {
    try { return fn(...a); }
    catch (e) { if (e instanceof VfsError) throw uvErr(e, sys, a[0]); throw e; }
  };
  // two-path operations report THEMSELVES with both paths, whatever step inside failed
  const wrap2 = (sys) => (fn) => (...a) => {
    try { return fn(...a); }
    catch (e) { if (e instanceof VfsError) throw uvErr(e, sys, a[0], a[1]); throw e; }
  };
  const td = new TextDecoder(), te = new TextEncoder();
  const asU8 = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
  // uv_guess_handle(fd): a terminal is TTY; a FIFO or socket (the kernel reports both as
  // S_IFIFO) is PIPE; anything else a FILE. It said FILE for pipes, so a piped stdin was
  // read like a file and `echo hi | node -e "process.stdin.pipe(process.stdout)"` got nothing.
  const HANDLE_TYPES = ['TCP', 'TTY', 'UDP', 'FILE', 'PIPE', 'UNKNOWN'];   // internal/util's table
  const guessHandle = (fd) => {
    try { if (vfs.isatty && vfs.isatty(fd)) return 'TTY'; } catch (_) {}
    try {
      const t = vfs.statFd(fd).mode & 0o170000;
      return (t === 0o010000 || t === 0o140000) ? 'PIPE' : 'FILE';
    } catch (_) { return 'UNKNOWN'; }
  };

  const fsBinding = {
    open: wrap('open')((path, flags, mode) => vfs.open(path, flags, mode)),
    close: wrap('close')((fd) => { vfs.close(fd); }),
    read: wrap('read')((fd, buf, off, len, pos) => vfs.read(fd, asU8(buf), off, len, pos)),
    // any ArrayBufferView (a DataView too) is its bytes
    writeBuffer: wrap('write')((fd, buf, off, len, pos) => { const u = asU8(buf); return vfs.write(fd, u.subarray(off, off + (len == null ? u.length - off : len)), pos); }),
    // writeString(fd, string, pos, encoding): the string in ITS encoding (latin1, hex, ...)
    writeString: wrap('write')((fd, str, pos, enc) => vfs.write(fd, enc && !/^utf-?8$/i.test(enc) && realm.Buffer ? realm.Buffer.from(String(str), enc) : te.encode(str), pos)),
    writeBuffers: wrap('write')((fd, bufs, pos) => { let n = 0; for (const b of bufs) n += vfs.write(fd, asU8(b), pos == null ? null : pos + n); return n; }),
    fstat: wrap('fstat')((fd, bigint) => statArray(vfs.statFd(fd), bigint)),
    // stat/lstat(path, bigint, req, throwIfNoEntry): with throwIfNoEntry === false a
    // missing path is `undefined`, not an exception (statSync(p, {throwIfNoEntry:false}))
    stat: wrap('stat')((path, bigint, req, throwIfNoEntry) => {
      try { return statArray(vfs.statPath(path), bigint); }
      catch (e) { if (throwIfNoEntry === false && e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return undefined; throw e; }
    }),
    lstat: wrap('lstat')((path, bigint, req, throwIfNoEntry) => {
      try { return statArray(vfs.lstatPath ? vfs.lstatPath(path) : vfs.statPath(path), bigint); }
      catch (e) { if (throwIfNoEntry === false && e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return undefined; throw e; }
    }),
    // node_file.cc ReadFileUtf8(pathOrFd, flags): an int is an fd used as is (read from its
    // CURRENT position, not closed); a path is opened with the caller's flags. Reads until EOF
    // rather than trusting a stat size (pipes, /proc, a file growing while read).
    readFileUtf8: wrap('open')((path, flags) => {
      const isFd = typeof path === 'number' && (path | 0) === path;
      const fd = isFd ? path : vfs.open(path, flags === undefined ? 0 : flags, 0o666);
      try {
        const parts = []; let total = 0;
        for (;;) {
          const b = new Uint8Array(65536);
          let n;
          try { n = vfs.read(fd, b, 0, b.length, null); }
          catch (e) { if (e instanceof VfsError) { e.syscall = 'read'; e.path = undefined; } throw e; }
          if (!(n > 0)) break;
          parts.push(n === b.length ? b : b.subarray(0, n)); total += n;
        }
        const all = new Uint8Array(total); let o = 0;
        for (const p of parts) { all.set(p, o); o += p.length; }
        return td.decode(all);
      } finally { if (!isFd) vfs.close(fd); }
    }),
    // mkdir(path, mode, recursive): recursive creates each missing component, tolerates
    // existing DIRECTORIES (not files), and returns the first one it created -- as node's
    // C++ MKDirpSync does. The non-recursive form is plain mkdir(2), mode included.
    mkdir: wrap('mkdir')((path, mode, recursive) => {
      if (!recursive) { vfs.mkdir(path, mode); return undefined; }
      // a relative path inside a cwd that was removed: ENOENT (mkdir(2) of it fails there), the
      // absolute walk below would have re-created the removed directory
      if (!String(path).startsWith('/')) { try { vfs.statPath('.'); } catch (e) { if (e instanceof VfsError) throw new VfsError('ENOENT', 'mkdir', path); throw e; } }
      const p = vfs._norm(path);
      let cur = '', first;
      for (const part of p.split('/').filter(Boolean)) {
        cur += '/' + part;
        try { vfs.mkdir(cur, mode); if (first === undefined) first = cur; }
        catch (e) {
          if (!(e instanceof VfsError) || e.code !== 'EEXIST') throw e;
          // the LAST component existing as a non-directory is EEXIST; one on the way is ENOTDIR
          if (!vfs.statPath(cur).isDir) throw new VfsError(cur === p.replace(/\/+$/, '') ? 'EEXIST' : 'ENOTDIR', 'mkdir', path);
        }
      }
      return first;
    }),
    // rmdir(2) itself (this only dropped a cache entry: the directory stayed on disk)
    rmdir: wrap('rmdir')((path) => { if (vfs.rmdir) vfs.rmdir(path); else vfs.dirs.delete(vfs._norm(path)); }),
    unlink: wrap('unlink')((path) => vfs.unlink(path)),
    // withFileTypes: each entry's real type (lstat), as uv_dirent_t gives it -- every entry
    // used to be reported as a FILE, so Dirent.isDirectory() was always false.
    readdir: wrap('scandir')((path, enc, withTypes) => {
      let names = vfs.readdir(path);
      // encoding 'buffer': the names as Buffers (fs.rmSync's recursive walk asks for them)
      const asBuf = enc === 'buffer' && realm.Buffer;
      // any other encoding (hex, latin1, base64...): the name bytes in it (StringBytes::Encode)
      const other = !asBuf && enc && !/^utf-?8$/i.test(enc) && realm.Buffer;
      const out = (ns) => asBuf ? ns.map((n) => realm.Buffer.from(n)) : other ? ns.map((n) => realm.Buffer.from(n).toString(enc)) : ns;
      if (!withTypes) return out(names);
      if (asBuf) names = names.slice();
      const base = vfs._norm(path).replace(/\/$/, '');
      const types = names.map((n) => {
        try {
          const m = (vfs.lstatPath ? vfs.lstatPath(base + '/' + n) : vfs.statPath(base + '/' + n)).mode & 0o170000;
          return m === 0o040000 ? 2 : m === 0o120000 ? 3 : m === 0o010000 ? 4 : m === 0o140000 ? 5 : m === 0o020000 ? 6 : m === 0o060000 ? 7 : 1;
        } catch (_) { return -1; }
      });
      // an entry removed between the listing and its lstat is left out: getdents gives every
      // entry its type, and node lstat()s an UNKNOWN one -- which then threw ENOENT
      const keep = types.map((t) => t !== -1);
      if (keep.includes(false)) { names = names.filter((_, i) => keep[i]); return [out(names), types.filter((t) => t !== -1)]; }
      return [out(names), types];
    }),
    // access(2) with its mode (F_OK/R_OK/W_OK/X_OK) -- it was existence only
    access: wrap('access')((path, mode) => {
      if (vfs.access) vfs.access(path, mode | 0); else vfs.statPath(path);
    }),
    // realpath(3): symlinks resolved component by component (it only normalized)
    realpath: wrapSelf('realpath')((path) => {
      let parts = vfs._norm(path).split('/').filter(Boolean), out = '', hops = 0;
      while (parts.length) {
        const comp = parts.shift();
        // a link target brings its own '.' and '..' (../r/cycles/root.js): resolve them here,
        // against what is resolved so far -- they were appended as names
        if (comp === '.') continue;
        if (comp === '..') { out = out.slice(0, out.lastIndexOf('/')); continue; }
        const cur = out + '/' + comp;
        let st;
        try { st = vfs.lstatPath ? vfs.lstatPath(cur) : vfs.statPath(cur); } catch (e) { throw e; }
        if ((st.mode & 0o170000) === 0o120000 && vfs.readlink) {
          if (++hops > 40) throw new VfsError('ELOOP', 'realpath', path);
          const t = vfs.readlink(cur);
          parts = t.split('/').filter(Boolean).concat(parts);
          if (t.startsWith('/')) out = '';
          continue;
        }
        out = cur;
      }
      return out || '/';
    }),
    // fs.cpSync's native half: node_file.cc CpSyncCheckPaths / CpSyncOverrideFile / CpSyncCopyDir,
    // step for step (std::filesystem's status/symlink_status/equivalent included, and C++'s
    // own quirks: CheckPaths stats the SOURCE without following when dereference is set). The
    // C++ ERR_FS_CP_* errors are plain Errors with a code; the rest are UV exceptions.
    ...(() => {
      const cErr = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
      const uvx = (code, sys, path, dest) => uvErr({ code, errno: CONST.os.errno[code] }, sys, path, dest);
      const KIND = { 0o040000: 'dir', 0o120000: 'link', 0o140000: 'sock', 0o010000: 'fifo', 0o100000: 'file', 0o020000: 'chr', 0o060000: 'blk' };
      // { type } | { type: 'none' } (not found) | { err }
      const status = (q, follow) => {
        let st;
        try { st = follow ? vfs.statPath(q) : (vfs.lstatPath || vfs.statPath).call(vfs, q); }
        catch (e) { if (!(e instanceof VfsError)) throw e; return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? { type: 'none', err: e } : { err: e }; }
        return { type: KIND[st.mode & 0o170000] || 'unknown', st };
      };
      const parentPath = (q) => { const i = q.lastIndexOf('/'); return i < 0 ? '' : i === 0 ? '/' : q.slice(0, i); };
      const equivalent = (a, b) => {
        const x = status(a, true), y = status(b, true);
        if (!x.st || !y.st) return null;                         // error_code set
        return x.st.ino === y.st.ino && (x.st.dev === undefined || x.st.dev === y.st.dev);
      };
      const exists = (q) => !!status(q, true).st;
      const isLink = (q) => status(q, false).type === 'link';
      const isDir = (q) => status(q, true).type === 'dir';
      const mkdirs = (q) => { const a = vfs._norm(q); let cur = ''; for (const part of a.split('/').filter(Boolean)) { cur += '/' + part; try { vfs.mkdir(cur, 0o777); } catch (e) { if (!(e instanceof VfsError) || e.code !== 'EEXIST') throw e; } } };
      const absParts = (q) => vfs._norm(q).split('/').filter(Boolean);
      const insideDir = (a, b) => { const x = absParts(a), y = absParts(b); return x.length <= y.length && x.every((c, i) => c === y[i]); };
      const copyUtimes = (from, to) => {
        const st = vfs.statPath(from); const t = st.mtime / 1000;
        vfs.utimes(to, (st.atime !== undefined ? st.atime : st.mtime) / 1000, t, 'path');
      };
      return {
        cpSyncCheckPaths: (src, dest, dereference, recursive) => {
          src = String(src); dest = String(dest);
          const ss = status(src, !dereference);
          if (ss.err && ss.type !== 'none' || ss.type === 'none') throw uvErr(ss.err, dereference ? 'stat' : 'lstat', src);
          const ds = status(dest, !!dereference);
          const destErr = !!ds.err;
          const srcIsDir = ss.type === 'dir' || (dereference && ss.type === 'link');
          let srcStr = src;
          if (!destErr) {
            if (equivalent(src, dest)) throw cErr('ERR_FS_CP_EINVAL', `src and dest cannot be the same ${dest}`);
            const destIsDir = ds.type === 'dir';
            if (srcIsDir && !destIsDir) throw cErr('ERR_FS_CP_DIR_TO_NON_DIR', `Cannot overwrite non-directory ${dest} with directory ${src}`);
            if (!srcIsDir && destIsDir) throw cErr('ERR_FS_CP_NON_DIR_TO_DIR', `Cannot overwrite directory ${dest} with non-directory ${src}`);
          }
          if (!srcStr.endsWith('/')) srcStr += '/';
          if (srcIsDir && dest.startsWith(srcStr)) throw cErr('ERR_FS_CP_EINVAL', `Cannot copy ${srcStr} to a subdirectory of self ${dest}`);
          let dp = parentPath(dest);
          while (parentPath(src) !== dp && dp !== '' && parentPath(dp) !== dp) {
            const eq = equivalent(src, parentPath(dest));
            if (eq) throw cErr('ERR_FS_CP_EINVAL', `Cannot copy ${srcStr} to a subdirectory of self ${dest}`);
            if (eq === null) break;
            dp = parentPath(dp);
          }
          if (srcIsDir && !recursive) throw cErr('ERR_FS_EISDIR', `Recursive option not enabled, cannot copy a directory: ${srcStr}`);
          if (ss.type === 'sock') throw cErr('ERR_FS_CP_SOCKET', `Cannot copy a socket file: ${dest}`);
          if (ss.type === 'fifo') throw cErr('ERR_FS_CP_FIFO_PIPE', `Cannot copy a FIFO pipe: ${dest}`);
          if (ss.type === 'unknown') throw cErr('ERR_FS_CP_UNKNOWN', `Cannot copy an unknown file type: ${dest}`);
          if (destErr || ds.type === 'none' || !exists(parentPath(dest))) { try { mkdirs(parentPath(dest)); } catch (_) {} }
        },
        cpSyncOverrideFile: (src, dest, mode, preserveTimestamps) => {
          src = String(src); dest = String(dest);
          try { vfs.unlink(dest); } catch (e) { if (e instanceof VfsError) throw uvErr(e, 'unlink', dest); throw e; }
          try { fsBinding.copyFile(src, dest, mode | 0); }
          catch (e) { if (e && e.code && e.syscall) throw uvx(e.code, 'cp', (mode | 0) ? src : dest, (mode | 0) ? dest : undefined); throw e; }
          if (preserveTimestamps) copyUtimes(src, dest);
        },
        cpSyncCopyDir: (src, dest, force, dereference, errorOnExist, verbatimSymlinks, preserveTimestamps) => {
          src = String(src); dest = String(dest);
          try { mkdirs(dest); } catch (e) { if (e instanceof VfsError) throw uvErr(e, 'cp', dest); throw e; }
          const walk = (s, d) => {
            for (const name of vfs.readdir(s)) {
              const sp = s.replace(/\/$/, '') + '/' + name, dp = d.replace(/\/$/, '') + '/' + name;
              const ent = status(sp, false);
              if (ent.type === 'link') {
                if (verbatimSymlinks) {
                  try { vfs.symlink(vfs.readlink(sp), dp); } catch (e) { if (e instanceof VfsError) throw uvErr(e, 'cp', d); throw e; }
                  continue;
                }
                const target = vfs.readlink(sp);
                if (exists(dp)) {
                  if (isLink(dp)) {
                    const cur = vfs.readlink(dp);
                    if (!dereference && isDir(target) && insideDir(target, cur)) throw cErr('ERR_FS_CP_EINVAL', `Cannot copy ${target} to a subdirectory of self ${cur}`);
                    if (isDir(dp) && insideDir(cur, target)) throw cErr('ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY', `cannot overwrite ${cur} with ${target}`);
                    vfs.unlink(dp);
                  } else if (status(dp, true).type === 'file') {
                    if (!dereference || (!force && errorOnExist)) throw uvx('EEXIST', 'cp', dp);
                  }
                }
                const abs = vfs._norm(target.startsWith('/') ? target : s.replace(/\/$/, '') + '/' + target);
                try { vfs.symlink(abs, dp); } catch (e) { if (e instanceof VfsError) throw uvErr(e, 'cp', d); throw e; }
              } else if (ent.type === 'dir') {
                try { vfs.mkdir(dp, 0o777); } catch (e) { if (!(e instanceof VfsError) || e.code !== 'EEXIST') throw e; }
                walk(sp, dp);
              } else if (ent.type === 'file') {
                if (exists(dp)) {
                  if (force) { try { vfs.unlink(dp); } catch (_) {} }
                  else if (errorOnExist) throw cErr('ERR_FS_CP_EEXIST', `[ERR_FS_CP_EEXIST]: Target already exists: cp returned EEXIST (${dp} already exists)`);
                  else continue;
                }
                try { fsBinding.copyFile(sp, dp, 0); } catch (e) { if (e && e.code && e.syscall) throw uvx(e.code, 'cp', d); throw e; }
                if (preserveTimestamps) copyUtimes(sp, dp);
              }
            }
          };
          walk(src, dest);
        },
      };
    })(),
    symlink: wrap2('symlink')((target, path) => { vfs.symlink(target, path); }),
    link: wrap2('link')((from, to) => { vfs.link(from, to); }),
    readlink: wrap('readlink')((path, encoding) => {
      const s = vfs.readlink(path);
      return encoding === 'buffer' && realm.Buffer ? realm.Buffer.from(s) : s;
    }),
    ftruncate: wrap('ftruncate')((fd, len) => { vfs.ftruncate(fd, len); }),
    // readv: the buffers in order from one position (or the file offset)
    readBuffers: wrap('read')((fd, buffers, position) => {
      let n = 0;
      for (const b of buffers) {
        const pos = (position == null || position < 0) ? null : Number(position) + n;
        const r = vfs.read(fd, b, 0, b.byteLength, pos);
        n += r;
        if (r < b.byteLength) break;
      }
      return n;
    }),
    existsSync: (path) => vfs.exists(path) >= 0,

    // ---- fs.promises -------------------------------------------------------
    // node's promises layer passes kUsePromises as the request argument and awaits
    // the result. Our bindings return synchronously, and `await` on a plain value
    // is fine -- so the whole promises surface works without an async kernel path.
    // What it is NOT is concurrent: two awaited reads still run one after the other.
    openFileHandle: wrap('open')((path, flags, mode) => {
      const fd = vfs.open(path, flags, mode === undefined ? 0o666 : mode);
      return {
        fd,
        // Awaited inside a promise chain, so it must return a real Promise.
        close: () => { try { vfs.close(fd); } catch (_) {} return Promise.resolve(); },
        release: () => {},
        getAsyncId: () => 0,
      };
    }),
    // Modes, owners, times, syncs: the kernel's own (they were silent no-ops, so
    // fs.chmodSync(f, 0o400) "worked" and the file stayed writable).
    chmod: wrap('chmod')((p, mode) => { vfs.chmod(p, mode); }),
    fchmod: wrap('fchmod')((fd, mode) => { vfs.fchmod(fd, mode); }),
    lchmod: wrap('lchmod')(() => { throw new VfsError('ENOSYS', 'lchmod'); }),
    chown: wrap('chown')((p, uid, gid) => { vfs.chown(p, uid, gid, false); }),
    lchown: wrap('lchown')((p, uid, gid) => { vfs.chown(p, uid, gid, true); }),
    fchown: wrap('fchown')((fd, uid, gid) => { vfs.fchown(fd, uid, gid); }),
    utimes: wrap('utime')((p, at, mt) => { vfs.utimes(p, at, mt, 'path'); }),
    futimes: wrap('futime')((fd, at, mt) => { vfs.utimes(fd, at, mt, 'fd'); }),
    lutimes: wrap('lutime')((p, at, mt) => { vfs.utimes(p, at, mt, 'nofollow'); }),
    fdatasync: wrap('fdatasync')((fd) => { vfs.fsyncFd(fd, true); }),
    fsync: wrap('fsync')((fd) => { vfs.fsyncFd(fd, false); }),
    // copyfile: COPYFILE_EXCL (1) honoured, the source's mode kept, as uv_fs_copyfile does
    copyFile: wrap2('copyfile')((src, dest, mode) => {
      const st = vfs.statPath(src);
      if (st.isDir) throw new VfsError('EISDIR', 'copyfile', src);
      const rfd = vfs.open(src, 0, 0);
      const buf = new Uint8Array(st.size);
      try { vfs.read(rfd, buf, 0, st.size, 0); } finally { vfs.close(rfd); }
      const wfd = vfs.open(dest, 1 | 0o100 | 0o1000 | ((mode & 1) ? 0o200 : 0), st.mode & 0o777);
      try { vfs.write(wfd, buf, null); } finally { vfs.close(wfd); }
      return 0;
    }),
    // mkdtemp(prefix, encoding): prefix + 6 random characters (uv_fs_mkdtemp's XXXXXX); a Buffer
    // or Uint8Array prefix is bytes (String() of one read "47,110,..."), and 'buffer' answers bytes
    mkdtemp: wrap('mkdtemp')((prefix, encoding) => {
      const pre = (prefix instanceof Uint8Array) ? td.decode(prefix) : String(prefix);
      const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      for (let tries = 0; ; tries++) {
        let p = pre; for (let i = 0; i < 6; i++) p += ALNUM[Math.floor(Math.random() * ALNUM.length)];
        try { vfs.mkdir(p, 0o700); }
        catch (e) { if (e instanceof VfsError && e.code === 'EEXIST' && tries < 100) continue;
          // uv_fs_mkdtemp reports itself and its TEMPLATE, prefix + 'XXXXXX'
          if (e instanceof VfsError) throw uvErr(e, 'mkdtemp', pre + 'XXXXXX'); throw e; }
        return encoding === 'buffer' && realm.Buffer ? realm.Buffer.from(p) : p;
      }
    }),
    statfs: wrap('statfs')((p, bigint) => {
      const v = vfs.statfs ? vfs.statfs(p) : [0x858458f6, 4096, 1 << 20, 1 << 19, 1 << 19, 1 << 16, 1 << 15];
      return bigint ? BigInt64Array.from(v.map((x) => BigInt(x))) : Float64Array.from(v);
    }),
    // Pass the caller's flags THROUGH. Force-ORing O_TRUNC here truncated on every
    // append: fs.appendFileSync('/x','!') returned '!' instead of '<old>!'.
    // stringToFlags() already sets O_CREAT|O_TRUNC for 'w', O_CREAT|O_APPEND for 'a'.
    // node_file.cc WriteFileUtf8(pathOrFd, data, flags, mode): an int is an fd written at its
    // current position and left open (fs.writeFileSync(fd, ...) / appendFileSync(fd, ...)).
    writeFileUtf8: wrap('open')((path, data, flags, mode) => {
      const isFd = typeof path === 'number' && (path | 0) === path;
      const fd = isFd ? path : vfs.open(path, flags, mode);
      try {
        const bytes = te.encode(String(data));
        let off = 0;
        while (off < bytes.length) {
          let n;
          try { n = vfs.write(fd, off ? bytes.subarray(off) : bytes, null); }
          catch (e) { if (e instanceof VfsError) { e.syscall = 'write'; e.path = undefined; } throw e; }
          if (!(n > 0)) break;
          off += n;
        }
        return undefined;
      } finally { if (!isFd) vfs.close(fd); }
    }),
    rename: wrap2('rename')((from, to) => vfs.rename(from, to)),
    // Scratch array the sync stat family fills when it does not return one.
    statValues: new Float64Array(36),
    bigintStatValues: new BigInt64Array(36), statFsValues: new Float64Array(7), bigintStatFsValues: new BigInt64Array(7),
    // a stat array's field count: the PREVIOUS stats of a StatWatcher change start at it
    kFsStatsFieldsNumber: 18,
    // Async request handle. Phase 1 replaces this with a real kernel completion;
    // here it just defers so the callback shape is exercised.
    FSReqCallback: class FSReqCallback {
      constructor(bigint) { this.bigint = bigint; this.oncomplete = null; }
    },
    // CJS resolver probe -- ONE argument (loader.js:273). 0 = file, 1 = dir, <0 = miss.
    internalModuleStat: (path) => { const r = vfs.exists(path); return r === 1 ? 0 : r === 0 ? 1 : -2; },
    getFormatOfExtensionlessFile: () => 1,
    getValidatedPath: (p) => p,
  };

  // node's promises layer passes kUsePromises as the request argument and then calls
  // PromisePrototypeThen on the RESULT -- which must therefore be a genuine Promise,
  // not a plain value ("Promise.prototype.then called on incompatible receiver").
  // Wrap every fs entry: called with the sentinel, return a real Promise; otherwise
  // behave exactly as before, so the sync paths are untouched.
  // The callback API (fs.stat(p, cb) and every other async fs call): lib/ passes an
  // FSReqCallback as the last argument and expects req.oncomplete(err) or
  // req.oncomplete(null, result) LATER, from the loop -- libuv's threadpool completion.
  // This used to run the call and drop the request: a failing call THREW synchronously
  // (fs.stat('/missing', cb) crashed the process) and a succeeding one never called back.
  const K_USE_PROMISES = Symbol('kUsePromises');
  const FSReq = fsBinding.FSReqCallback;
  for (const [name, fn] of Object.entries(fsBinding)) {
    if (typeof fn !== 'function' || name === 'FSReqCallback') continue;
    fsBinding[name] = function (...a) {
      const last = a.length ? a[a.length - 1] : undefined;
      if (last === K_USE_PROMISES) {
        a = a.slice(0, -1);
        try { return Promise.resolve(fn.apply(this, a)); }
        catch (e) { return Promise.reject(e); }
      }
      if (last instanceof FSReq) {
        const req = a.pop();
        let err = null, res;
        try { res = fn.apply(this, a); } catch (e) { err = e; }
        const deliver = () => { if (typeof req.oncomplete === 'function') { if (err) req.oncomplete(err); else if (res === undefined) req.oncomplete(null); else req.oncomplete(null, res); } };
        if (realm.loop) realm.loop.complete(deliver);
        else queueMicrotask(deliver);
        return undefined;
      }
      return fn.apply(this, a);
    };
  }
  fsBinding.kUsePromises = K_USE_PROMISES;

  // StatWatcher (node_stat_watcher.cc over libuv's uv_fs_poll): fs.watchFile/unwatchFile. libuv
  // itself POLLS here -- stat every `interval` ms -- so this is the same mechanism, not a stand-in:
  //   - the first successful stat is only remembered (no callback);
  //   - a failing stat is reported once per change of error (status <0, zeroed current stats);
  //   - afterwards a callback whenever ctime/mtime/birthtime/size/mode/uid/gid/ino/dev differ;
  //   onchange(status, [current 18 fields, previous 18 fields]) -- lib/internal/fs/watchers.js
  // splits them with getStatsFromBinding(stats) / (stats, 18).
  {
    const PT = () => globalThis.__waliosPlatformTimers || globalThis;
    const SAME = [0, 1, 4, 5, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17];   // dev mode uid gid ino size, a/m/c/birth times
    fsBinding.StatWatcher = class StatWatcher {
      constructor(bigint) { this._bigint = !!bigint; this.onchange = null; this._ref = true; this._held = false;
        this._timer = null; this._busy = 0; this._prev = null; this._path = null; this._closed = false; }
      _hold() {
        const want = this._ref && this._timer !== null && !this._closed;
        if (want && !this._held) { this._held = true; if (realm.pending) realm.pending.n++; }
        else if (!want && this._held) { this._held = false; if (realm.pending) realm.pending.n--; }
      }
      _poll() {
        let cur = null, status = 0;
        try { cur = statArray(vfs.statPath(this._path), this._bigint); }
        catch (e) { status = (e instanceof VfsError) ? -Math.abs(e.errno || 2) : -2; }
        const A = this._bigint ? BigInt64Array : Float64Array;
        const zero = new A(18);
        let fire = null;
        if (status) {
          if (this._busy !== status) fire = [status, zero, this._prev || zero];
          this._busy = status;
        } else {
          if (this._busy !== 0 && (this._busy < 0 || SAME.some((i) => cur[i] !== this._prev[i]))) fire = [0, cur, this._prev || zero];
          this._prev = cur; this._busy = 1;
        }
        if (fire && typeof this.onchange === 'function') {
          const both = new A(36); both.set(fire[1], 0); both.set(fire[2], 18);
          const f = () => { if (!this._closed && typeof this.onchange === 'function') this.onchange(fire[0], both); };
          if (realm.loop) realm.loop.complete(f); else queueMicrotask(f);
        }
      }
      start(path, interval) {
        if (this._timer !== null || this._closed) return 0;
        this._path = String(path);
        const ms = Math.max(1, Number(interval) || 1);
        const tick = () => { if (this._closed || this._timer === null) return; this._poll(); this._timer = PT().setTimeout(tick, ms); };
        this._timer = PT().setTimeout(tick, 0);
        this._hold();
        return 0;
      }
      close(cb) {
        if (this._timer !== null) { PT().clearTimeout(this._timer); this._timer = null; }
        this._closed = true; this._hold();
        if (typeof cb === 'function') { if (realm.loop) realm.loop.complete(cb); else queueMicrotask(cb); }
      }
      ref() { this._ref = true; this._hold(); }
      unref() { this._ref = false; this._hold(); }
      hasRef() { return this._ref && !this._closed; }
      getAsyncId() { return this._asyncId || (this._asyncId = 5000 + Math.floor(Math.random() * 1e6)); }
    };
  }

  // node 22 validates the fd of these in C++ (util.cc GetValidatedFd), before any request is
  // queued -- lib/fs.js no longer does, so a bad fd went straight through ("Missing expected
  // exception (TypeError)" across fs tests). Same checks, same messages, thrown synchronously.
  const cxxErr = (Ctor, code, msg) => { const e = new Ctor(msg); e.code = code; return e; };
  const specificType = (v) => {
    if (typeof v === 'function') return 'function';
    if (typeof v === 'string') { let x = v.length > 28 ? v.slice(0, 25) + '...' : v; return x.indexOf("'") < 0 ? "type string ('" + x + "')" : 'type string (' + JSON.stringify(x) + ')'; }
    if (v !== null && typeof v === 'object') { let n = ''; try { n = v.constructor && v.constructor.name || 'Object'; } catch (_) { n = 'Object'; } return 'an instance of ' + n; }
    if (typeof v === 'symbol') return String(v);
    if (typeof v === 'number') return Number.isNaN(v) ? 'type number (NaN)' : !Number.isFinite(v) ? 'type number (Infinity)' : 'type number (' + String(v) + ')';
    if (typeof v === 'bigint' || typeof v === 'boolean') return 'type ' + typeof v + ' (' + String(v) + ')';
    return String(v);
  };
  const getValidatedFd = (fd) => {
    if (typeof fd !== 'number') throw cxxErr(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "fd" argument must be of type number. Received ' + specificType(fd));
    const out = fd < 0 || fd > 2147483647;
    if (out || !Number.isSafeInteger(fd)) {
      if (out && Number.isFinite(fd)) throw cxxErr(RangeError, 'ERR_OUT_OF_RANGE', 'The value of "fd" is out of range. It must be >= 0 && <= 2147483647. Received ' + String(fd));
      throw cxxErr(RangeError, 'ERR_OUT_OF_RANGE', 'The value of "fd" is out of range. It must be an integer. Received ' + String(fd));
    }
  };
  // util.cc GetValidFileMode: access(path, mode) and copyFile(src, dest, mode) check mode in C++
  const getValidFileMode = (v, isCopy) => {
    if (typeof v === 'number') { if (!Number.isFinite(v)) throw cxxErr(RangeError, 'ERR_OUT_OF_RANGE', 'mode is out of range'); }
    else if (v !== null && v !== undefined) throw cxxErr(TypeError, 'ERR_INVALID_ARG_TYPE', 'mode must be int32 or null/undefined');
    if (v === null || v === undefined) return 0;
    const m = v | 0;
    if (m < 0 || m > 7) throw cxxErr(RangeError, 'ERR_OUT_OF_RANGE', 'mode is out of range: >= 0 && <= 7');
    return m;
  };
  { const acc = fsBinding.access; if (typeof acc === 'function') fsBinding.access = function (path, mode, ...rest) { return acc.call(this, path, getValidFileMode(mode, false), ...rest); }; }
  { const cf = fsBinding.copyFile; if (typeof cf === 'function') fsBinding.copyFile = function (src, dest, mode, ...rest) { return cf.call(this, src, dest, getValidFileMode(mode, true), ...rest); }; }
  for (const name of ['close', 'fstat', 'ftruncate', 'fdatasync', 'fsync', 'writeBuffer', 'writeBuffers', 'writeString',
                      'read', 'readBuffers', 'fchmod', 'fchown', 'futimes']) {
    const fn = fsBinding[name]; if (typeof fn !== 'function') continue;
    fsBinding[name] = function (fd, ...rest) { getValidatedFd(fd); return fn.call(this, fd, ...rest); };
  }

  // fs_dir (node's src/node_dir.cc): fs.opendir / Dir and everything built on it (fs.cp, recursive
  // readdir through Dir). A handle reads the directory once (entries with their types, as readdir
  // withFileTypes does) and hands them out bufferSize at a time as [name, type, name, type, ...],
  // null when done. With an FSReqCallback the answer comes from the loop, like every async fs call.
  const fsDirBinding = (() => {
    const later = (req, fn) => {
      if (!(req instanceof FSReq)) return fn();
      let err = null, res;
      try { res = fn(); } catch (e) { err = e; }
      const deliver = () => { if (typeof req.oncomplete === 'function') { if (err) req.oncomplete(err); else if (res === undefined) req.oncomplete(null); else req.oncomplete(null, res); } };
      if (realm.loop) realm.loop.complete(deliver); else queueMicrotask(deliver);
      return undefined;
    };
    const open = wrap('opendir')((path) => { vfs.readdir(path); return String(path); });
    class DirHandle {
      constructor(path) { this._path = path; this._entries = null; this._pos = 0; }
      read(encoding, bufferSize, req) {
        return later(req, () => {
          if (!this._entries) {
            const [names, types] = fsBinding.readdir(this._path, 'utf8', true);
            this._entries = names.map((n, i) => [n, types[i]]);
          }
          if (this._pos >= this._entries.length) return null;
          const out = [], n = Math.max(1, bufferSize | 0);
          for (let k = 0; k < n && this._pos < this._entries.length; k++) {
            const [name, type] = this._entries[this._pos++];
            out.push(encoding === 'buffer' && realm.Buffer ? realm.Buffer.from(name) : name, type);
          }
          return out;
        });
      }
      close(req) { return later(req, () => { this._entries = []; this._pos = 0; }); }
    }
    return {
      opendir: (path, encoding, req) => later(req, () => new DirHandle(open(path))),
      opendirSync: (path) => new DirHandle(open(path)),
      DirHandle,
    };
  })();

  const errnoEntries = Object.entries(CONST.os.errno);

  // the native half of node's event loop (event-loop.js); only for a real process (pending)
  const LOOP = realm.pending ? (realm.loop || (realm.loop = require('./event-loop.js').makeLoop(realm))) : null;

  // util.types as node's C++ has them: by the engine's internal brand, not the prototype chain
  // (an object made with Object.create(Date.prototype) is not a Date; a Date from another realm
  // is). A built-in method or getter that only works on the real thing is the brand check.
  const brand = (fn, v) => { if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return false; try { fn.call(v); return true; } catch (_) { return false; } };
  const getter = (proto, k) => Object.getOwnPropertyDescriptor(proto, k).get;
  const reSource = getter(RegExp.prototype, 'source'), abLen = getter(ArrayBuffer.prototype, 'byteLength');
  const sabLen = typeof SharedArrayBuffer === 'function' ? getter(SharedArrayBuffer.prototype, 'byteLength') : null;
  const dvLen = getter(DataView.prototype, 'byteLength');
  const taTag = getter(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
  const taName = (v) => (v !== null && typeof v === 'object' ? taTag.call(v) : undefined);
  let httpParserBinding = null;
  const table = {
    fs: fsBinding,
    fs_dir: fsDirBinding,
    // node_constants.cc gives every constants object a null prototype (test-fs-constants checks)
    // and defines each constant ReadOnly|DontDelete (NODE_DEFINE_CONSTANT; test-zlib-const checks)
    constants: (() => {
      const nullProto = (o) => { if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
        const r = Object.create(null);
        for (const k of Object.keys(o)) {
          const v = o[k];
          if (v !== null && typeof v === 'object') r[k] = nullProto(v);
          else Object.defineProperty(r, k, { value: v, enumerable: true, writable: false, configurable: false });
        }
        return r; };
      // crypto.defaultCipherList is lib/crypto.js's own accessor (the C++ has defaultCoreCipherList only)
      const { defaultCipherList, ...crypto } = CONST.crypto;
      return nullProto(Object.assign({}, CONST, { crypto, zlib: require('./zlib-binding.js').constants }));
    })(),
    types: {
      isDate: (v) => brand(Date.prototype.getTime, v), isRegExp: (v) => v !== RegExp.prototype && brand(reSource, v),
      isMap: (v) => brand(Map.prototype.has, v), isSet: (v) => brand(Set.prototype.has, v),
      isNativeError: (v) => v instanceof Error, isPromise: (v) => v instanceof Promise,
      isArrayBuffer: (v) => brand(abLen, v),
      isTypedArray: (v) => taName(v) !== undefined,
      isUint8Array: (v) => taName(v) === 'Uint8Array', isDataView: (v) => brand(dvLen, v),
      isExternal: () => false,
      isAnyArrayBuffer: (v) => brand(abLen, v) || (sabLen !== null && brand(sabLen, v)),
      isSharedArrayBuffer: (v) => sabLen !== null && brand(sabLen, v),
      isBigInt64Array: (v) => taName(v) === 'BigInt64Array', isFloat64Array: (v) => taName(v) === 'Float64Array',
      isProxy: () => false, isModuleNamespaceObject: () => false, isBoxedPrimitive: (v) => v !== null && typeof v === 'object' && /^\[object (Number|String|Boolean|BigInt|Symbol)\]$/.test(Object.prototype.toString.call(v)) && (() => { try { v.valueOf(); return Object(v.valueOf()) !== v; } catch (_) { return false; } })(),
      isArgumentsObject: (v) => Object.prototype.toString.call(v) === '[object Arguments]',
      // by the engine's own brand (Object.prototype.toString / the constructor's name), not
      // constant false: util.inspect printed `async function f` and generators as plain functions
      isGeneratorFunction: (v) => typeof v === 'function' && /^\[object (Async)?GeneratorFunction\]$/.test(Object.prototype.toString.call(v)),
      isAsyncFunction: (v) => typeof v === 'function' && /^\[object Async(Generator)?Function\]$/.test(Object.prototype.toString.call(v)),
      isGeneratorObject: (v) => v !== null && typeof v === 'object' && /^\[object (Async)?Generator\]$/.test(Object.prototype.toString.call(v)),
      isMapIterator: (v) => v !== null && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Map Iterator]',
      isSetIterator: (v) => v !== null && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Set Iterator]',
      isWeakRef: (v) => typeof WeakRef === 'function' && v instanceof WeakRef,
      isNumberObject: (v) => typeof v === 'object' && v !== null && Object.prototype.toString.call(v) === '[object Number]',
      isStringObject: (v) => typeof v === 'object' && v !== null && Object.prototype.toString.call(v) === '[object String]',
      isBooleanObject: (v) => typeof v === 'object' && v !== null && Object.prototype.toString.call(v) === '[object Boolean]',
      isSymbolObject: (v) => typeof v === 'object' && v !== null && Object.prototype.toString.call(v) === '[object Symbol]',
      isBigIntObject: (v) => typeof v === 'object' && v !== null && Object.prototype.toString.call(v) === '[object BigInt]',
      isWeakMap: (v) => brand(WeakMap.prototype.has, v), isWeakSet: (v) => brand(WeakSet.prototype.has, v),
      isCryptoKey: () => false, isKeyObject: () => false,
    },
    uv: Object.assign(
      {
        errname: (n) => { for (const [k, v] of errnoEntries) if (Math.abs(v) === Math.abs(n)) return k; return 'UNKNOWN'; },
        getErrorMap: () => new Map(errnoEntries.map(([k, v]) => [-Math.abs(v), [k, UVMSG[k] || k]])),
        UV_EOF: -4095,
      },
      Object.fromEntries(errnoEntries.map(([k, v]) => ['UV_' + k, -Math.abs(v)])),
    ),
    config: { hasOpenSSL: !!(realm && realm.loadWasm), fipsMode: false, hasIntl: true, hasSmallICU: false, hasNodeOptions: false, hasInspector: false, noBrowserGlobals: false, bits: 64, hasDtrace: false, isDebugBuild: false, hasCachedBuiltins: false },
    options: {
      // node v22's full option table with its real defaults, plus this process's command line
      // (cli-options.js; parsed in boot.js before any lib/ code reads an option).
      getOptions: () => require('./cli-options.js').optionsInfo(),
      getCLIOptionsInfo: () => require('./cli-options.js').optionsInfo(),
      getEnvOptionsInputType: () => { const m = new Map(); const T = require('./cli-options.js').optionsInfo().options; for (const [k, o] of T) if (o.envVarSettings === 0) m.set(k, o.type); return m; },
      getCLIOptionsValues: () => {
        const v = realm.cli ? realm.cli.values : require('./cli-options.js').defaults();
        return Object.assign({}, v);
      },
      getEmbedderOptions: () => ({ shouldNotRegisterESMLoader: true, noGlobalSearchPaths: true, noBrowserGlobals: false, hasStartedUserCJSExecution: true }),
      envSettings: { kAllowedInEnvvar: 0 },
    },
    errors: {
      setPrepareStackTraceCallback: () => {}, setSourceMapsEnabled: () => {},
      setGetSourceMapErrorSource: () => {}, setEnhanceStackForFatalException: () => {},
      setMaybeCacheGeneratedSourceMap: () => {}, getContinuationPreservedEmbedderData: () => undefined,
      noSideEffectsToString: (v) => { try { return String(v); } catch { return '<toString threw>'; } },
      // getErrorSourcePositions(err): where `err` was captured, as node's C++ reads it from V8's
      // message -- here from V8's structured call sites (Error.prepareStackTrace) plus the line
      // of the script through the vfs. assert.ok() uses it for "The expression evaluated to a
      // falsy value: ..."; the object it passes is a throwaway {} nothing else reads the stack of.
      getErrorSourcePositions: (err) => {
        const prev = Error.prepareStackTrace;
        let frames;
        try { Error.prepareStackTrace = (_e, f) => f; frames = err && err.stack; } catch (_) {} finally { Error.prepareStackTrace = prev; }
        const f = Array.isArray(frames) ? frames[0] : null;
        if (!f) return { sourceLine: '', scriptResourceName: '', lineNumber: 0, startColumn: 0 };
        const file = (f.getScriptNameOrSourceURL && f.getScriptNameOrSourceURL()) || f.getFileName() || '';
        const lineNumber = f.getLineNumber() || 0, startColumn = Math.max(0, (f.getColumnNumber() || 1) - 1);
        let sourceLine = '';
        try {
          const fd = vfs.open(file.replace(/^file:\/\//, ''), 0, 0);
          try { sourceLine = new TextDecoder().decode(vfs.readAll(fd)).split(/\r?\n/)[lineNumber - 1] || ''; } finally { vfs.close(fd); }
        } catch (_) {}
        return { sourceLine, scriptResourceName: file, lineNumber, startColumn };
      },
      triggerUncaughtException: (e) => { throw e; },
      exitCodes: {
        kNoFailure: 0, kGenericUserError: 1, kInvalidCommandLineArgument: 9,
        kInternalJSParseError: 3, kInternalJSEvaluationFailure: 4, kV8FatalError: 5,
        kUnsettledTopLevelAwait: 13, kUnfinishedSnapshot: 14, kStartupSnapshotFailure: 15,
        kUncaughtExceptionMonitor: 7, kInvalidFatalExceptionMonitor: 6,
      },
    },
    buffer: makeBufferBinding(),
    util: {
      // execution.js flips [0] when a capture callback is set (--abort-on-uncaught-exception)
      shouldAbortOnUncaughtToggle: new Int32Array(1),
      // util.getCallSites(): V8's own structured call sites (Error.prepareStackTrace), the
      // same objects node's C++ reads; frame 0 is getCallSites' caller, as in node.
      getCallSites: (frameCount) => {
        const prev = Error.prepareStackTrace, prevLimit = Error.stackTraceLimit;
        let sites = [];
        try {
          Error.stackTraceLimit = (frameCount | 0) + 2;
          Error.prepareStackTrace = (_, cs) => cs;
          const holder = {};
          Error.captureStackTrace(holder);
          sites = holder.stack || [];
        } finally { Error.prepareStackTrace = prev; Error.stackTraceLimit = prevLimit; }
        return sites.slice(2, 2 + (frameCount | 0)).map((s) => ({
          functionName: s.getFunctionName() || '',
          scriptId: String(s.getScriptId ? s.getScriptId() : 0),
          scriptName: s.getScriptNameOrSourceURL ? (s.getScriptNameOrSourceURL() || '') : (s.getFileName() || ''),
          lineNumber: s.getLineNumber() || 0,
          column: s.getColumnNumber() || 0,
          columnNumber: s.getColumnNumber() || 0,
        }));
      },
      // util.parseEnv(): dotenv text -> object, node's rules (quotes, export, # comments)
      parseEnv: (content) => {
        const out = {};
        for (const line of String(content).split(/\r?\n/)) {
          const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)?\s*$/.exec(line);
          if (!m) continue;
          let v = (m[2] || '').trim();
          if (/^(['"`]).*\1$/.test(v)) { const q = v[0]; v = v.slice(1, -1); if (q === '"') v = v.replace(/\\n/g, '\n'); }
          else v = v.replace(/\s+#.*$/, '');
          out[m[1]] = v;
        }
        return out;
      },
      privateSymbols: PRIVATE_SYMBOLS,
      constants: { ALL_PROPERTIES: 0, ONLY_ENUMERABLE: 2, SKIP_STRINGS: 8, SKIP_SYMBOLS: 16 },
      isArrayBufferView: (v) => ArrayBuffer.isView(v),
      isError: (v) => v instanceof Error,
      isFloat32Array: (v) => v instanceof Float32Array,
      isFloat16Array: (v) => typeof Float16Array !== 'undefined' && v instanceof Float16Array,
      // filter: 0 = ALL_PROPERTIES, 2 = ONLY_ENUMERABLE. Ignoring it leaks [length]
      // and other non-enumerables into util.inspect output.
      getOwnNonIndexProperties: (o, filter) => {
        const names = Object.getOwnPropertyNames(o).filter((k) => !/^(0|[1-9]\d*)$/.test(k));
        if (filter !== 2) return names;
        return names.filter((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d && d.enumerable; });
      },
      getPromiseDetails: () => [0, undefined], getProxyDetails: () => undefined,
      previewEntries: () => [[], false],
      getConstructorName: (o) => (o && o.constructor && o.constructor.name) || '',
      getExternalValue: () => 0n,
      propertyFilter: { ALL_PROPERTIES: 0, ONLY_ENUMERABLE: 2, SKIP_STRINGS: 8, SKIP_SYMBOLS: 16 },
      shouldRetainSymbols: () => false, isInsideNodeModules: () => false,
      // node:test's test()/it(): where the CALLER of the harness function is -- [line,
      // column, file], as C++ GetCallerLocation reads frame 1 (frame 0 here is this function)
      getCallerLocation: () => {
        const prev = Error.prepareStackTrace, prevLimit = Error.stackTraceLimit;
        let sites = [];
        try {
          Error.stackTraceLimit = 4; Error.prepareStackTrace = (_, cs) => cs;
          const holder = {}; Error.captureStackTrace(holder); sites = holder.stack || [];
        } finally { Error.prepareStackTrace = prev; Error.stackTraceLimit = prevLimit; }
        const s = sites[2];
        if (!s) return undefined;
        const file = (s.getScriptNameOrSourceURL && s.getScriptNameOrSourceURL()) || s.getFileName();
        if (!file) return undefined;
        return [s.getLineNumber(), s.getColumnNumber(), file];
      },
      // NOT a no-op. lib/util.js publishes TextEncoder/TextDecoder, parseArgs,
      // MIMEType and diff through this; stubbing it left util.TextEncoder
      // undefined, and axios failed with "is not a constructor" rather than with
      // anything of its own. Define real lazy getters that load the builtin on
      // first touch and then replace themselves with the plain value.
      defineLazyProperties: (target, id, keys, enumerable = true) => {
        for (const key of keys) {
          Object.defineProperty(target, key, {
            configurable: true,
            enumerable,
            get() {
              const v = realm.requireBuiltin(id)[key];
              Object.defineProperty(target, key, { configurable: true, enumerable, writable: true, value: v });
              return v;
            },
            set(v) { Object.defineProperty(target, key, { configurable: true, enumerable, writable: true, value: v }); },
          });
        }
      },
      // 'FILE' makes node build stdout/stderr as internal/fs/sync_write_stream,
      // which writes through fs.writeSync -> our fs binding -> SYS_write. 'TTY'
      // would pull in tty_wrap, which we do not serve yet.
      guessHandleType: (fd) => HANDLE_TYPES.indexOf(guessHandle(fd)),   // an index: internal/util maps it
      WeakReference: class { constructor(v) { this._r = new WeakRef(v); } get() { return this._r.deref(); } incRef() {} decRef() {} },
      setHiddenValue: () => true, getHiddenValue: () => undefined, arrayBufferViewHasBuffer: () => true,
      kPending: 0, kFulfilled: 1, kRejected: 2,
    },
    symbols: {
      async_id_symbol: Symbol('async_id_symbol'), trigger_async_id_symbol: Symbol('trigger_async_id_symbol'),
      owner_symbol: Symbol('owner_symbol'), oninit_symbol: Symbol('oninit'), onbefore_symbol: Symbol('onbefore'),
      onafter_symbol: Symbol('onafter'), ondestroy_symbol: Symbol('ondestroy'), onpromiseresolve_symbol: Symbol('onpromiseresolve'),
      no_message_symbol: Symbol('no_message'), messaging_deserialize_symbol: Symbol('messaging_deserialize'),
      messaging_transfer_symbol: Symbol('messaging_transfer'), messaging_clone_symbol: Symbol('messaging_clone'),
      messaging_transfer_list_symbol: Symbol('messaging_transfer_list'), transfer_mode_private_symbol: Symbol('transfer_mode'),
      // the names lib/internal/worker/io.js destructures
      oninit: Symbol('oninit'), handle_onclose: Symbol('handle_onclose'),
    },
    // AsyncHooks state, as Environment::AsyncHooks keeps it: lib/internal/async_hooks.js
    // pushes/pops the execution context in async_ids_stack itself and calls the native
    // push/pop only to grow the stack or on a mismatch. Ids start where node's do (the
    // main script runs as execution id 1, trigger 0; the counter continues from there).
    async_wrap: (() => {
      const K = { kInit: 0, kBefore: 1, kAfter: 2, kDestroy: 3, kPromiseResolve: 4, kTotals: 5, kCheck: 6, kStackLength: 7, kUsesExecutionAsyncResource: 8,
        kExecutionAsyncId: 0, kTriggerAsyncId: 1, kAsyncIdCounter: 2, kDefaultTriggerAsyncId: 3 };
      const fields = new Uint32Array(9);
      fields[K.kCheck] = 1;
      const ids = new Float64Array(4);
      ids[K.kExecutionAsyncId] = 1; ids[K.kTriggerAsyncId] = 0; ids[K.kAsyncIdCounter] = 1; ids[K.kDefaultTriggerAsyncId] = -1;
      const resources = [];
      let hooks = null;
      const P = () => (globalThis.__waliosPlatformTimers || globalThis);
      const destroyQueue = [];
      const flushDestroy = () => { const q = destroyQueue.splice(0); if (hooks && hooks.destroy) for (const id of q) { try { hooks.destroy(id); } catch (_) {} } };
      const B = {
        async_hook_fields: fields, async_id_fields: ids, execution_async_resources: resources,
        async_ids_stack: new Float64Array(16 * 2),
        constants: K,
        setupHooks: (h) => { hooks = h; },
        // the native slow paths: grow the stack (the JS fast path stops at its length)
        pushAsyncContext: (asyncId, triggerAsyncId) => {
          const off = fields[K.kStackLength];
          if (off * 2 >= B.async_ids_stack.length) { const n = new Float64Array(B.async_ids_stack.length * 2); n.set(B.async_ids_stack); B.async_ids_stack = n; }
          B.async_ids_stack[off * 2] = ids[K.kExecutionAsyncId];
          B.async_ids_stack[off * 2 + 1] = ids[K.kTriggerAsyncId];
          fields[K.kStackLength]++;
          ids[K.kExecutionAsyncId] = asyncId; ids[K.kTriggerAsyncId] = triggerAsyncId;
        },
        popAsyncContext: () => {
          const len = fields[K.kStackLength];
          if (len === 0) return false;
          const off = len - 1;
          ids[K.kExecutionAsyncId] = B.async_ids_stack[2 * off];
          ids[K.kTriggerAsyncId] = B.async_ids_stack[2 * off + 1];
          resources.pop();
          fields[K.kStackLength] = off;
          return off > 0;
        },
        clearAsyncIdStack: () => { fields[K.kStackLength] = 0; resources.length = 0; ids[K.kExecutionAsyncId] = 0; ids[K.kTriggerAsyncId] = 0; },
        queueDestroyAsyncId: (id) => { if (destroyQueue.push(id) === 1) P().setTimeout(flushDestroy, 0); },
        // destroy when the resource is garbage-collected, as node's weak callback does
        registerDestroyHook: (() => {
          const reg = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((id) => B.queueDestroyAsyncId(id)) : null;
          return (resource, asyncId) => { if (reg) reg.register(resource, asyncId); };
        })(),
        setCallbackTrampoline: () => {},
        // V8 PromiseHooks have no JS equivalent: promise async resources are not tracked
        setPromiseHooks: () => {}, enablePromiseHook: () => {}, disablePromiseHook: () => {},
        getPromiseHooks: () => [undefined, undefined, undefined, undefined],
        Providers: new Proxy({}, { get: () => 0 }),
      };
      return B;
    })(),
    // node's own timers and task queue run on these: event-loop.js is their native half
    // (the uv timer, the check phase, the tick callback, unhandled rejections, liveness).
    task_queue: LOOP ? LOOP.taskQueueBinding : {
      setTickCallback: () => {}, enqueueMicrotask: (f) => queueMicrotask(f),
      setPromiseRejectCallback: () => {}, runMicrotasks: () => {}, tickInfo: new Uint8Array(2),
      promiseRejectEvents: { kPromiseRejectWithNoHandler: 0, kPromiseHandlerAddedAfterReject: 1, kPromiseResolveAfterResolved: 2, kPromiseRejectAfterResolved: 3 },
    },
    timers: LOOP ? LOOP.timersBinding : {
      getLibuvNow: () => Math.trunc(performance.now()),
      setupTimers: () => {}, scheduleTimer: () => {}, toggleTimerRef: () => {},
      immediateInfo: new Uint32Array(3), toggleImmediateRef: () => {},
      timeoutInfo: new Uint32Array(1),
    },
    credentials: {
      getTempDir: () => { const e = (typeof process !== 'undefined' && process.env) || {}; const t = e.TMPDIR || e.TMP || e.TEMP || '/tmp'; return t.length > 1 ? t.replace(/\/+$/, '') : t; },
      // node's own env lookup for its internals (NODE_DEBUG, TMPDIR...): the process's env.
      safeGetenv: (k) => { const env = realm.process && realm.process.env; return env && Object.prototype.hasOwnProperty.call(env, k) ? String(env[k]) : undefined; },
      // the kernel's credentials (getuid(2)...), so process.getuid() is what `id` says
      implementsPosixCredentials: true,
      getuid: () => (realm.sys && realm.sys.getuid ? Number(realm.sys.getuid()) : 0),
      geteuid: () => (realm.sys && realm.sys.geteuid ? Number(realm.sys.geteuid()) : 0),
      getgid: () => (realm.sys && realm.sys.getgid ? Number(realm.sys.getgid()) : 0),
      getegid: () => (realm.sys && realm.sys.getegid ? Number(realm.sys.getegid()) : 0),
      getgroups: () => [realm.sys && realm.sys.getgid ? Number(realm.sys.getgid()) : 0],
      setuid: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
      setgid: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
      seteuid: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
      setegid: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
      setgroups: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
      initgroups: () => { const e = new Error('EPERM, Operation not permitted'); e.code = 'EPERM'; throw e; },
    },
    process_methods: {
      // node's own process.cwd()/chdir() (does_own_process_state.js) call these: the kernel's
      // getcwd/chdir through the vfs, so the two agree with the boot stub and with the shell.
      cwd: () => (vfs.getcwd ? vfs.getcwd() : '/'),
      chdir: (d) => { if (vfs.chdir) vfs.chdir(String(d)); },
      // hrtimeBuffer is written IN PLACE by hrtime()/hrtimeBigInt(); lib/ reads it back
      // through two views (Uint32Array x3, BigUint64Array x1). See per_thread.js:76.
      hrtimeBuffer: HRTIME_BUF,
      hrtime: () => {
        const ns = Math.trunc(performance.now() * 1e6);
        const sec = Math.floor(ns / 1e9);
        HRTIME_BUF[0] = Math.floor(sec / 0x100000000);
        HRTIME_BUF[1] = sec >>> 0;
        HRTIME_BUF[2] = ns % 1e9;
      },
      hrtimeBigInt: () => { HRTIME_BIG[0] = BigInt(Math.trunc(performance.now() * 1e6)); },
      // The rest of the native process_methods, filled the way node's C++ fills them: the
      // array forms (per_thread.js passes a Float64Array and reads it back), and the
      // process-state calls on the kernel's own syscalls. CPU time is wall time: a walios
      // process has no separate CPU accounting, so user = elapsed and system = 0.
      cpuUsage: (a) => { if (a) { a[0] = performance.now() * 1000; a[1] = 0; } },
      threadCpuUsage: (a) => { if (a) { a[0] = performance.now() * 1000; a[1] = 0; } },
      memoryUsage: (a) => {
        const m = (typeof performance !== 'undefined' && performance.memory) || null;
        const used = m ? m.usedJSHeapSize : 0, total = m ? m.totalJSHeapSize : 0;
        if (a) { a[0] = total; a[1] = total; a[2] = used; a[3] = 0; a[4] = 0; }
      },
      rss: () => { const m = (typeof performance !== 'undefined' && performance.memory) || null; return m ? m.totalJSHeapSize : 0; },
      resourceUsage: (a) => { if (a) { a.fill(0); a[0] = performance.now() * 1000; } },
      constrainedMemory: () => 0,
      availableMemory: () => { const m = (typeof performance !== 'undefined' && performance.memory) || null; return m ? Math.max(0, m.jsHeapSizeLimit - m.usedJSHeapSize) : 2 ** 31; },
      uptime: () => performance.now() / 1000,
      _getActiveRequests: () => [], _getActiveHandles: () => [], getActiveResourcesInfo: () => [],
      _rawDebug: (s) => { trace.stderr.push(String(s)); if (realm.rawStderr) realm.rawStderr(String(s) + '\n'); },
      reallyExit: (code) => { if (realm.sys && realm.sys.exit_group) realm.sys.exit_group(code | 0); },
      abort: () => { if (realm.rawStderr) realm.rawStderr('node: abort()\n'); if (realm.sys && realm.sys.exit_group) realm.sys.exit_group(134); },
      // kill(2): node wants 0 or a negative uv error, which on Linux is -errno -- what the
      // kernel already returns.
      _kill: (pid, sig) => (realm.sys && realm.sys.kill ? Number(realm.sys.kill(pid | 0, sig | 0)) : -38),
      umask: (mask) => {
        const sys = realm.sys;
        if (!sys || !sys.umask) return 0o022;
        if (mask === undefined) { const old = Number(sys.umask(0)); sys.umask(old); return old; }
        return Number(sys.umask(mask & 0o777));
      },
      dlopen: (module, filename) => {
        const e = new Error('Cannot load native addon ' + filename + ': walios-node runs on the page\'s V8 and has no dlopen for .node files');
        e.code = 'ERR_DLOPEN_FAILED'; throw e;
      },
      execve: () => { const e = new Error('process.execve() is not supported in walios-node'); e.code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'; throw e; },
      // .env files: node's C++ parses and assigns only keys not already set.
      loadEnvFile: (path) => {
        const fs = realm.requireBuiltin && realm.requireBuiltin('fs');
        const text = fs.readFileSync(path || '.env', 'utf8');
        const env = realm.process && realm.process.env;
        for (const line of text.split(/\r?\n/)) {
          const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)?\s*$/.exec(line);
          if (!m || !env || Object.prototype.hasOwnProperty.call(env, m[1])) continue;
          let v = (m[2] || '').trim();
          if (/^(['"`]).*\1$/.test(v)) { const q = v[0]; v = v.slice(1, -1); if (q === '"') v = v.replace(/\\n/g, '\n'); }
          else v = v.replace(/\s+#.*$/, '');
          env[m[1]] = v;
        }
      },
      _debugProcess: () => {}, _debugEnd: () => {},
      _startProfilerIdleNotifier: () => {}, _stopProfilerIdleNotifier: () => {},
      setEmitWarningSync: () => {},
      patchProcessObject: () => {},
    },
    // A real decoder, not a stub: fs.promises.readFile decodes its chunks through
    // StringDecoder, and a stub failed with ERR_INVALID_ARG_TYPE. The encoding index
    // lives in the handle buffer at kEncodingField; state is kept per handle.
    string_decoder: (() => {
      // node's own names, in node's enum order (string_decoder.cc: ASCII, UTF8, BASE64, UCS2,
      // LATIN1, HEX, BUFFER, BASE64URL): lib/ builds encodingsMap from this array, so 'latin1' was
      // missing (it decoded as ascii, 0xbf -> '?') and 'utf16le' sat where 'buffer' belongs
      const ENC = ['ascii', 'utf8', 'base64', 'utf16le', 'latin1', 'hex', 'buffer', 'base64url'];
      const state = new WeakMap();
      const mk = (enc) => {
        if (enc === 'utf8') { const d = new TextDecoder('utf-8'); return { write: (b) => d.decode(b, { stream: true }), end: () => d.decode(new Uint8Array(0)) }; }
        if (enc === 'ucs2' || enc === 'utf16le') { const d = new TextDecoder('utf-16le'); return { write: (b) => d.decode(b, { stream: true }), end: () => '' }; }
        const conv = (b) => {
          if (enc === 'hex') { let o = ''; for (const x of b) o += x.toString(16).padStart(2, '0'); return o; }
          if (enc === 'base64' || enc === 'base64url') return makeBufferBinding().base64Slice.call(b, 0, b.length);
          let o = ''; for (const x of b) o += String.fromCharCode(enc === 'ascii' ? x & 0x7f : x); return o;
        };
        return { write: conv, end: () => '' };
      };
      const get = (h) => {
        const enc = ENC[h[6]] || 'utf8';
        let st = state.get(h);
        if (!st || st.enc !== enc) { st = { enc, dec: mk(enc) }; state.set(h, st); }
        return st;
      };
      return {
        encodings: ENC,
        decode: (h, buf) => get(h).dec.write(buf),
        flush: (h) => { const st = state.get(h); const s2 = st ? st.dec.end() : ''; state.delete(h); return s2; },
        kIncompleteCharactersStart: 0, kIncompleteCharactersEnd: 4,
        kMissingBytes: 4, kBufferedBytes: 5, kEncodingField: 6, kNumFields: 7, kSize: 7,
      };
    })(),
    // process.report (internal/process/report.js over this): the settings are real state, and
    // getReport() is node's report shape, filled with what a walios process can know.
    report: (() => {
      const st = { directory: '', filename: '', compact: false, excludeNetwork: false, excludeEnv: false,
        signal: 'SIGUSR2', onFatalError: false, onSignal: false, onUncaught: false };
      const build = (err) => {
        const p = realm.process || {};
        const now = new Date();
        return {
          header: { reportVersion: 4, event: 'JavaScript API', trigger: 'GetReport', filename: null,
            dumpEventTime: now.toISOString(), dumpEventTimeStamp: String(now.getTime()), processId: p.pid, threadId: 0,
            cwd: p.cwd ? p.cwd() : '/', commandLine: p.argv || [], nodejsVersion: p.version, wordSize: 32,
            arch: p.arch, platform: p.platform, componentVersions: p.versions, release: p.release,
            osName: 'Linux', osRelease: 'walios', osVersion: 'walios', osMachine: 'wasm32', cpus: [],
            networkInterfaces: [], host: 'walios', glibcVersionRuntime: undefined },
          javascriptStack: { message: err ? String(err.message || err) : 'No stack.', stack: err && err.stack ? String(err.stack).split('\n').slice(1).map((s) => s.trim()) : ['Unavailable.'] },
          javascriptHeap: {}, nativeStack: [], resourceUsage: {}, libuv: [], workers: [],
          environmentVariables: st.excludeEnv ? undefined : Object.assign({}, p.env || {}),
          userLimits: {}, sharedObjects: [],
        };
      };
      return {
        getReport: (err) => JSON.stringify(build(err)),
        writeReport: (event, trigger, file, err) => {
          const fs = realm.requireBuiltin('fs');
          const name = file || st.filename || ('report.' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '.' + ((realm.process && realm.process.pid) || 0) + '.0.001.json');
          const path = name.startsWith('/') ? name : ((st.directory || (realm.process ? realm.process.cwd() : '/')) + '/' + name);
          fs.writeFileSync(path, JSON.stringify(build(err), null, st.compact ? 0 : 2) + '\n');
          return name;
        },
        getDirectory: () => st.directory, setDirectory: (v) => { st.directory = String(v); },
        getFilename: () => st.filename, setFilename: (v) => { st.filename = String(v); },
        getCompact: () => st.compact, setCompact: (v) => { st.compact = !!v; },
        getExcludeNetwork: () => st.excludeNetwork, setExcludeNetwork: (v) => { st.excludeNetwork = !!v; },
        getExcludeEnv: () => st.excludeEnv, setExcludeEnv: (v) => { st.excludeEnv = !!v; },
        getSignal: () => st.signal, setSignal: (v) => { st.signal = String(v); },
        shouldReportOnFatalError: () => st.onFatalError, setReportOnFatalError: (v) => { st.onFatalError = !!v; },
        shouldReportOnSignal: () => st.onSignal, setReportOnSignal: (v) => { st.onSignal = !!v; },
        shouldReportOnUncaughtException: () => st.onUncaught, setReportOnUncaughtException: (v) => { st.onUncaught = !!v; },
      };
    })(),
    // process.on('SIGTERM') & co. (lib/internal/process/signal.js): a Signal handle registers
    // with the kernel through rt_sigaction like any guest's handler; the kernel hands the
    // signal number to node-proc-worker (control state SIGNAL), which queues it here, and it
    // reaches onsignal as an ordinary loop event -- uv_signal's semantics. No handler left
    // for a signal: back to SIG_DFL, so the default action (termination) applies again.
    signal_wrap: (() => {
      const wraps = new Map();                  // signum -> Set<Signal>
      const register = (n, on) => {
        const sys = realm.sys, mem = realm.mem;
        if (!sys || !sys.rt_sigaction || !mem) return 0;
        const act = mem.alloc(32), dv = mem.dv();
        for (let i = 0; i < 32; i += 4) dv.setInt32(act + i, 0, true);
        // handler: any non-DFL/IGN value; none left: SIG_DFL -- except SIGPIPE, which node keeps
        // ignored (SIG_IGN is -2 in WALI: walios wali-worker.js isSigIgn)
        dv.setInt32(act, on ? 0x1000 + n : (n === 13 ? -2 : 0), true);
        dv.setInt32(act + 4, 0x10000000, true);                // SA_RESTART
        const r = Number(sys.rt_sigaction(n, act, 0, 8));
        mem.reset();
        return r < 0 ? r : 0;
      };
      // node ignores SIGPIPE at startup (PlatformInit): a write to a closed socket or pipe is an
      // EPIPE error the stream reports, not death by signal (exit 141 -- an https client killed
      // mid-request). posix_spawn children start with a fresh signal table, so they are unaffected.
      try { register(13, false); } catch (_) {}
      const fire = (n) => {
        const set = wraps.get(n);
        if (!set) return;
        for (const w of [...set]) if (typeof w.onsignal === 'function') w.onsignal(n);
      };
      Object.defineProperty(globalThis, '__waliosSignal', {
        value: (n) => { if (realm.loop) realm.loop.complete(() => fire(n)); else queueMicrotask(() => fire(n)); },
        writable: true, configurable: true, enumerable: false,
      });
      class Signal {
        constructor() { this.signum = 0; this.onsignal = null; this._ref = true; this._held = false; this._closed = false; }
        _hold() {
          const want = this._ref && this.signum > 0 && !this._closed;
          if (want && !this._held) { this._held = true; if (realm.pending) realm.pending.n++; }
          else if (!want && this._held) { this._held = false; if (realm.pending) realm.pending.n--; }
        }
        start(n) {
          n |= 0;
          if (n === 9 || n === 19 || n <= 0 || n > 64) return -22;      // SIGKILL/SIGSTOP cannot be caught
          if (this.signum) this.stop();
          let set = wraps.get(n);
          if (!set) { const r = register(n, true); if (r < 0) return r; wraps.set(n, set = new Set()); }
          set.add(this); this.signum = n; this._hold();
          return 0;
        }
        stop() {
          const n = this.signum;
          if (!n) return 0;
          const set = wraps.get(n);
          if (set) { set.delete(this); if (!set.size) { wraps.delete(n); register(n, false); } }
          this.signum = 0; this._hold();
          return 0;
        }
        close(cb) { this.stop(); this._closed = true; this._hold(); if (typeof cb === 'function') queueMicrotask(cb); }
        ref() { this._ref = true; this._hold(); }
        unref() { this._ref = false; this._hold(); }
        hasRef() { return this._ref && this.signum > 0 && !this._closed; }
        getAsyncId() { return -1; }
      }
      return { Signal };
    })(),
    // the permission model (--permission) is off in walios-node: everything is allowed
    permission: { has: () => true },
    // v8.Serializer / v8.Deserializer: V8's wire format, in JS (serdes.js)
    serdes: require('./serdes.js').makeSerdes(() => realm.Buffer),
    blob: { createBlob: () => ({}), getDataObject: () => undefined, storeDataObject: () => {}, revokeDataObject: () => {}, concat: () => new Uint8Array(0), FixedSizeBlobCopyJob: class {} },
    // messaging: set below, once `symbols` and `serdes` exist (messaging.js)
    // Package resolution. Stubbing these out is why any package with an "exports"
    // map (debug, minimatch -- most modern ones) failed to resolve while lodash,
    // which has only "main", worked: without a package config node cannot apply
    // exports and gives up. The binding returns a SIX-ELEMENT ARRAY, not an object:
    //   [name, main, type, imports, exports, path]   (see deserializePackageJSON)
    // where imports/exports are JSON strings when they are not plain strings.
    modules: (() => {
      const readPkg = (jsonPath) => {
        let txt;
        try { txt = new TextDecoder().decode(readFileBytes(jsonPath)); } catch (_) { return undefined; }
        let j;
        try { j = JSON.parse(txt); } catch (_) { return undefined; }
        const ser = (v) => (v === undefined ? undefined : (typeof v === 'string' ? v : JSON.stringify(v)));
        return [
          typeof j.name === 'string' ? j.name : undefined,
          typeof j.main === 'string' ? j.main : undefined,
          j.type === 'module' || j.type === 'commonjs' ? j.type : 'none',
          ser(j.imports),
          ser(j.exports),
          undefined,
        ];
      };
      const readFileBytes = (p2) => {
        const st = vfs.statPath(p2);
        const fd = vfs.open(p2, 0, 0);
        const b = new Uint8Array(st.size);
        vfs.read(fd, b, 0, st.size, 0);
        vfs.close(fd);
        return b;
      };
      // Walk up for the nearest package.json, as node's resolver does.
      const nearest = (start) => {
        let dir = String(start).replace(/\/[^/]*$/, '');
        for (;;) {
          const cand = (dir || '') + '/package.json';
          const r = readPkg(cand);
          if (r) return { cfg: r, path: cand };
          if (!dir || dir === '/') return null;
          dir = dir.replace(/\/[^/]*$/, '');
        }
      };
      return {
        readPackageJSON: (jsonPath) => readPkg(jsonPath),
        getNearestParentPackageJSON: (p2) => { const n = nearest(p2); return n ? n.cfg : undefined; },
        getNearestParentPackageJSONType: (p2) => { const n = nearest(p2); return n ? [n.cfg[2], n.path] : undefined; },
        getPackageScopeConfig: (p2) => { const n = nearest(p2); return n ? n.cfg : undefined; },
        getPackageJSONScripts: () => undefined,
        getRepresentativeMainPath: () => undefined,
        flushCompileCache: () => {}, setCompileCacheDir: () => {},
        getCompileCacheDir: () => undefined, enableCompileCache: () => ({ status: 0 }),
        compileCacheStatus: ['FAILED', 'ENABLED', 'ALREADY_ENABLED', 'DISABLED'],
      };
    })(),
    builtins: { builtinIds: [], setInternalLoaders: () => {}, canBeRequiredByUsers: () => true, getCanBeRequiredByUsersWithoutSchemeList: () => [], getCanBeRequiredByUsersList: () => [], hasCachedBuiltins: () => false },
    // TextEncoder/TextDecoder are bindings over the page's own, not reimplementations.
    // encodeIntoResults is the shared Uint32Array node reads [read, written] out of,
    // so it must be one stable array rather than a fresh one per call.
    encoding_binding: (() => {
      const RESULTS = new Uint32Array(2);
      const dec = (label, ignoreBOM, fatal, input) =>
        new TextDecoder(label, { ignoreBOM: !!ignoreBOM, fatal: !!fatal })
          .decode(input === undefined ? new Uint8Array(0) : input);
      return {
        encodeIntoResults: RESULTS,
        encodeInto: (s, u8) => { const r = new TextEncoder().encodeInto(s, u8); RESULTS[0] = r.read; RESULTS[1] = r.written; return RESULTS; },
        encodeUtf8String: (s) => new TextEncoder().encode(s),
        decodeUTF8: (u8, ignoreBOM, fatal) => dec('utf-8', ignoreBOM, fatal, u8),
        decodeWindows1252: (u8, ignoreBOM, fatal) => dec('windows-1252', ignoreBOM, fatal, u8),
        decodeLatin1: (u8, ignoreBOM, fatal) => dec('windows-1252', ignoreBOM, fatal, u8),
        toASCII: (s) => { try { return new NativeURL('http://' + s).hostname; } catch (_) { return s; } },
        toUnicode: (s) => s,
      };
    })(),
    // config.hasIntl is true because the page HAS full ICU -- but that makes
    // internal/encoding take the ICU branch, which needs this binding. Without it
    // util.TextDecoder resolved to undefined and axios died on
    // "util.TextEncoder is not a constructor". A converter handle is just a
    // platform TextDecoder; the FLUSH flag is the inverse of {stream:true}.
    icu: (() => {
      const FLUSH = 0x1, FATAL = 0x2, IGNORE_BOM = 0x4;
      return {
        getConverter: (encoding, flags) => {
          try {
            return new TextDecoder(encoding, {
              fatal: !!(flags & FATAL), ignoreBOM: !!(flags & IGNORE_BOM),
            });
          } catch (_) { return undefined; }
        },
        decode: (handle, input, flags) =>
          handle.decode(input === undefined ? new Uint8Array(0) : input, { stream: !(flags & FLUSH) }),
        hasConverter: (encoding) => { try { void new TextDecoder(encoding); return true; } catch (_) { return false; } },
        toASCII: (s) => { try { return new NativeURL('http://' + s).hostname; } catch (_) { return s; } },
        toUnicode: (s) => s,
        // Real ICU measures East Asian width; node only uses this for console
        // alignment, so codepoint count is close enough to be honest about.
        getStringWidth: (s) => [...String(s)].length,
        icuErrName: (n) => 'U_ERROR_' + n,
      };
    })(),
    // A binding over the page's own WHATWG URL parser -- not a reimplementation.
    // lib/internal/url.js does not read parse()'s return value for the pieces: it
    // destructures the 9-slot `urlComponents` array the binding writes as a side
    // effect, then slices href by those offsets. Omitting it made `new NativeURL(...)`
    // throw "Cannot destructure property '0' of 'bindingUrl.urlComponents'", which
    // is what took qs down; getting the offsets subtly wrong is worse, because
    // fileURLToPath then returns '' and the CJS resolver reports "Cannot find
    // module ''". So the offsets are derived from the END of href backwards --
    // the only way that holds for file:/// (empty host) and node: (no authority).
    url: (() => {
      const OMITTED = 4294967295;                   // ada's uint32_t(-1)
      // ada::scheme::type, in ada's order -- NOT alphabetical.
      const SCHEME = { 'http:': 0, 'https:': 2, 'ws:': 3, 'ftp:': 4, 'wss:': 5, 'file:': 6 };
      const mk = (input, base) => (base === undefined || base === null ? new NativeURL(input) : new NativeURL(input, base));
      const b = {
        urlComponents: new Uint32Array(9),
        domainToASCII: (v) => { try { return new NativeURL('http://' + v).hostname; } catch (_) { return ''; } },
        domainToUnicode: (v) => v,
        canParse: (input, base) => { try { mk(input, base); return true; } catch (_) { return false; } },
        getOrigin: (input) => { try { return mk(input).origin; } catch (_) { return undefined; } },
        format: (href) => href,
        pathToFileURL: (p2) => {
          // Windows drive letters never occur here: the guest's paths are the
          // kernel's, which are POSIX.
          // ada percent-encodes '%' and the C0 whitespace the WHATWG pathname setter would
          // strip; and url.js reads the components back, so they are filled like parse's
          const u = new NativeURL('file:///');
          u.pathname = String(p2).replace(/%/g, '%25').replace(/\t/g, '%09').replace(/\n/g, '%0A').replace(/\r/g, '%0D');
          return b.fill(u);
        },
        parse: (input, base, raiseException) => {
          let u;
          try { u = mk(input, base); }
          catch (e) { if (raiseException) throw e; return undefined; }
          return b.fill(u);
        },
        // The setter path: url.js hands back href plus what changed and re-reads
        // the components, so one shared filler serves both.
        update: (href, action, value) => {
          let u;
          try { u = new NativeURL(href); } catch (_) { return undefined; }
          const field = ['protocol', 'host', 'hostname', 'port', 'username',
                         'password', 'pathname', 'search', 'hash', 'href'][action];
          try { u[field] = String(value); } catch (_) { return undefined; }
          return b.fill(u);
        },
        fill: (u) => {
          const href = u.href;
          const c = b.urlComponents;
          const protoEnd = u.protocol.length;                 // includes the ':'
          const hashStart = u.hash ? href.length - u.hash.length : OMITTED;
          const searchStart = u.search
            ? (u.hash ? hashStart : href.length) - u.search.length : OMITTED;
          const pathEnd = u.search ? searchStart : (u.hash ? hashStart : href.length);
          const pathStart = pathEnd - u.pathname.length;
          const hostEnd = pathStart - (u.port ? 1 + u.port.length : 0);
          // With credentials host_start points AT the '@': url.js skips it
          // explicitly and slices the password out of the gap before it.
          const hasCred = !!(u.username || u.password);
          const hostStart = hasCred ? href.indexOf('@', protoEnd + 2) : hostEnd - u.hostname.length;
          c[0] = protoEnd;
          c[1] = hasCred ? protoEnd + 2 + u.username.length : hostStart;
          c[2] = hostStart;
          c[3] = hostEnd;
          c[4] = u.port ? Number(u.port) : OMITTED;
          c[5] = pathStart;
          c[6] = searchStart;
          c[7] = hashStart;
          c[8] = SCHEME[u.protocol] === undefined ? 1 : SCHEME[u.protocol];   // 1 = NOT_SPECIAL
          return href;
        },
      };
      return b;
    })(),
    // observerCounts is read as observerCounts[getObserverType(type)] by
    // internal/perf/observe.js hasObserver(); absent, dns.lookup died on
    // "Cannot read properties of undefined (reading 'undefined')".
    performance: { now: () => performance.now(),
      observerCounts: new Uint32Array(16),
      constants: {
        NODE_PERFORMANCE_ENTRY_TYPE_GC: 0, NODE_PERFORMANCE_ENTRY_TYPE_HTTP2: 1,
        NODE_PERFORMANCE_ENTRY_TYPE_HTTP: 2, NODE_PERFORMANCE_ENTRY_TYPE_NET: 3,
        NODE_PERFORMANCE_ENTRY_TYPE_DNS: 4,
        NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 0,
      }, milestones: new Float64Array(8), installGarbageCollectionTracking: () => {}, removeGarbageCollectionTracking: () => {}, markMilestone: () => {}, setupObservers: () => {}, timeOrigin: Date.now(), timeOriginTimestamp: Date.now(), loopIdleTime: () => 0, createELDHistogram: () => ({}), nodeTiming: {} },
    trace_events: { trace: () => {}, isTraceCategoryEnabled: () => false, getCategoryEnabledBuffer: () => new Uint8Array(1), setTraceCategoryState: () => {}, trace_category_state: new Uint8Array(1) },
    contextify: {
      // vm. runInThisContext is exact (it is new Function, this realm); runInContext
      // is an approximation over `with (sandbox)` -- see contextify.js for what that
      // does and does not give you. It is NOT isolation, and it does not claim to be.
      ...makeContextify(realm, PRIVATE_SYMBOLS),
      // THE seam where user source becomes a callable. In Node this is V8's
      // CompileFunction; in a browser it is just new Function -- same V8 underneath,
      // same JIT. This is why "native speed" is not an aspiration here.
      // User code must NOT be able to reach the host realm. Real Node relies on the
      // realm's own globals (globalThis.process, globalThis.Buffer); in the walios
      // worker those ARE ours, but in this harness the host's `process` is in scope,
      // so user code saw platform=win32. We shadow the realm globals as parameters,
      // which is what the worker gets for free.
      compileFunctionForCJSLoader: (content, filename) => {
        // --allow-natives-syntax: %Name( -> the stand-ins node-main defines (no V8 intrinsics here)
        if (realm.nativesSyntax) content = String(content).replace(/%([A-Z][A-Za-z0-9]*)\(/g, '__waliosNatives.$1(');
        // EVERY realm global must be shadowed BY NAME. Missing one does not fail --
        // it silently resolves to the HOST's. That is how console.log ended up on the
        // host terminal instead of going through SYS_write, and how process.platform
        // reported win32 before `process` joined this list.
        // Strip a shebang the way node does -- `#!` is not valid JS and new Function
        // rejects the whole file. Replaced with a blank line, not removed, so stack
        // traces keep their line numbers.
        if (content.charCodeAt(0) === 35 && content.charCodeAt(1) === 33) {
          const nl = content.indexOf(String.fromCharCode(10));
          content = nl < 0 ? '' : content.slice(nl);
        }
        // Shadowing as PARAMETERS is not quite what node does: node has these as
        // real globals, which a module-level `const process = ...` may legally
        // shadow. As parameters that same declaration is a redeclaration, and
        // commander died on "Identifier 'process' has already been declared".
        // So: compile, and if V8 names a colliding identifier, drop that one
        // global and retry -- the module then sees its own binding, as under node.
        const GLOBALS = ['process', 'Buffer', 'console', 'setTimeout', 'setInterval', 'setImmediate',
                         'clearTimeout', 'clearInterval', 'globalThis', 'global'];
        const CJS = ['require', 'module', 'exports', '__filename', '__dirname'];
        const valueOf = (n) => (n === 'globalThis' || n === 'global' ? realm.global : realm[n]);
        const gnames = GLOBALS.slice();
        let inner;
        for (;;) {
          try {
            inner = new Function(...gnames, ...CJS, content + String.fromCharCode(10) + '//# sourceURL=' + filename);
            break;
          } catch (e) {
            const m = (e instanceof SyntaxError)
              ? /Identifier '([^']+)' has already been declared/.exec(e.message || '') : null;
            const i = m ? gnames.indexOf(m[1]) : -1;
            if (i < 0) throw e;                     // a real syntax error in the module
            gnames.splice(i, 1);
          }
        }
        const gvals = gnames.map(valueOf);
        function wrapper(exports, require, module, __filename, __dirname) {
          return inner.call(this, ...gvals, require, module, exports, __filename, __dirname);
        }
        return { __proto__: null, function: wrapper, sourceMapURL: undefined, sourceURL: filename, canParseAsESM: false };
      },
        // cjs/loader.js calls this to decide whether a file that failed to parse as
        // CJS is actually ESM, so it must exist before the loader can report any
        // syntax error at all -- axios died on "containsModuleSyntax is not a
        // function" rather than on anything of its own. V8 is the parser: try the
        // source as a CJS function body; if only the ESM-only keywords explain the
        // failure, call it module syntax.
        containsModuleSyntax: (content) => {
          try { new Function(content); return false; }
          catch (_) { return /(^|[;}\n])\s*(import|export)[\s{*]/.test(content) || /\bimport\s*\.\s*meta\b/.test(content); }
        },
      compileFunction: (content, filename, ...rest) => new Function(content),
    },
    // stream_base's shared scratch: node reads read/write results out of this array
    // rather than returning them, so tcp_wrap and the binding must share one copy.
    // Real sockets. node's own lib/net.js and lib/_http_*.js run on top of this, so
    // `net` and `http` stop being modules we own and become modules walios serves.
    // dgram on walios datagram sockets (udp-wrap.js)
    udp_wrap: (() => {
      if (!realm.sys || !realm.mem) return null;
      return require('./udp-wrap.js').makeUdpWrap(realm.sys, realm.mem, { pending: realm.pending, getBuffer: () => realm.Buffer });
    })(),
    tcp_wrap: (() => {
      if (!realm.sys || !realm.mem) return null;       // headless callers without a kernel
      return makeTcpWrap(realm.sys, realm.mem, {
        streamBaseState: STREAM_BASE_STATE,
        kReadBytesOrError: 0, kArrayBufferOffset: 1, kBytesWritten: 2, kLastWriteWasAsync: 3,
        getBuffer: () => realm.Buffer,
        pending: realm.pending,
        trace: (m) => realm.trace && realm.trace('[tcp] ' + m),
        uvErrno: { UV_EOF: -4095 },
      });
    })(),
    // DNS over REAL UDP sockets: the kernel's sockaddr carries only an address, so a
    // guest must resolve names itself. walios serves UDP through wisp, so this speaks
    // actual DNS rather than reaching for fetch.
    cares_wrap: (() => {
      if (!realm.sys || !realm.mem) return null;
      return makeDnsWrap(realm.sys, realm.mem, {
        readFileSync: (p2, e) => realm.readFileSync(p2, e),
        pending: realm.pending,
        // a lookup completes as a libuv callback: on a later loop turn, after the ticks and
        // microtasks of the code that started it (net/http attach their listeners in those)
        defer: (f) => (realm.loop ? realm.loop.complete(f) : queueMicrotask(f)),
        servers: ['1.1.1.1', '8.8.8.8'],
      });
    })(),

    // node_http_parser.cc over llhttp.wasm (llhttp-binding.js), made on first use (it fetches the
    // wasm); the JS parser where llhttp.wasm cannot load
    get http_parser() {
      if (httpParserBinding) return httpParserBinding;
      const deps = { getBuffer: () => realm.Buffer, streamBaseState: STREAM_BASE_STATE };
      if (realm && typeof realm.loadWasm === 'function') {
        try { realm.loadWasm('llhttp.wasm'); httpParserBinding = require('./llhttp-binding.js').makeLlhttpBinding(realm, deps); } catch (_) {}
      }
      return httpParserBinding || (httpParserBinding = makeHttpParser(deps));
    },
    // child_process. Only the SYNC half: spawnSync/execSync/execFileSync. The async
    // path needs process_wrap on the event loop and is not built yet, so
    // child_process.spawn() still fails -- deliberately, rather than half-working.
    // The ASYNC half: pipe_wrap gives child_process real streams and process_wrap
    // polls the exit. Both share tcp_wrap's STREAM_BASE_STATE, because
    // stream_base_commons drives every stream handle through the same array.
    pipe_wrap: PIPE_WRAP,
    process_wrap: (() => {
      if (!PIPE_WRAP) return null;
      return makeProcessWrap(realm.sys, realm.mem, {
        pending: realm.pending,
        Pipe: PIPE_WRAP.Pipe,
        trace: (m) => realm.trace && realm.trace('[proc] ' + m),
      });
    })(),
    spawn_sync: (() => {
      if (!realm.sys || !realm.mem) return null;          // headless callers with no kernel
      return makeChildProcess(realm.sys, realm.mem, {
        getBuffer: () => realm.Buffer,
        trace: (m) => realm.trace && realm.trace('[cp] ' + m),
      });
    })(),

    // isatty(2), via the same ioctl(TCGETS) probe the REPL uses. Packages branch on
    // this constantly (debug colourises only on a terminal).
    tty_wrap: {
      isTTY: (fd) => { try { return !!vfs.isatty(fd); } catch (_) { return false; } },
      guessHandleType: (fd) => guessHandle(fd),
      TTY: class TTY {
        constructor(fd) { this.fd = fd; }
        setRawMode() { return 0; }
        getWindowSize(out) { if (out) { out[0] = 100; out[1] = 30; } return 0; }
        ref() {} unref() {} close(cb) { if (cb) queueMicrotask(cb); return 0; }
      },
    },
    stream_wrap: {
      streamBaseState: STREAM_BASE_STATE,
      kReadBytesOrError: 0, kArrayBufferOffset: 1, kBytesWritten: 2,
      kLastWriteWasAsync: 3, kNumStreamBaseStateFields: 4,
      WriteWrap: function WriteWrap() {}, ShutdownWrap: function ShutdownWrap() {},
    },
    // js_stream (node's src/js_stream.cc): a StreamBase whose other end is JS -- lib/internal/
    // js_stream_socket.js wraps any Duplex in one, so TLS (and http2) can run over a stream that is
    // not a socket (tls.connect({ socket: duplex }), proxies). Writes go out through onwrite and are
    // always async (finishWrite completes them); data comes in through readBuffer/emitEOF and is
    // handed to onread with the stream state, as every handle's reads are.
    js_stream: (() => {
      const UV_EOF = -4095;
      const B = () => (realm && realm.Buffer) || globalThis.Buffer;
      const toBuf = (c) => (typeof c === 'string' ? B().from(c) : c instanceof ArrayBuffer ? B().from(c) : B().from(c.buffer, c.byteOffset, c.byteLength));
      class JSStream {
        constructor() { this.reading = false; this.bytesRead = 0; this.bytesWritten = 0; this._closed = false; this.onread = null; }
        get isStreamBase() { return true; }
        get fd() { return -1; }
        get _externalStream() { return null; }
        getAsyncId() { return -1; }
        getProviderType() { return 27; }   // JSSTREAM
        useUserBuffer() {}
        readStart() { this.reading = true; return typeof this.onreadstart === 'function' ? (this.onreadstart() | 0) : 0; }
        readStop() { this.reading = false; return typeof this.onreadstop === 'function' ? (this.onreadstop() | 0) : 0; }
        shutdown(req) { return typeof this.onshutdown === 'function' ? (this.onshutdown(req) | 0) : 0; }
        _write(req, bufs) {
          let n = 0; for (const b of bufs) n += b.length;
          STREAM_BASE_STATE[2] = n; STREAM_BASE_STATE[3] = 1;   // kBytesWritten, kLastWriteWasAsync
          this.bytesWritten += n;
          return typeof this.onwrite === 'function' ? (this.onwrite(req, bufs) | 0) : 0;
        }
        writeBuffer(req, buf) { return this._write(req, [toBuf(buf)]); }
        writev(req, chunks, allBuffers) {
          const bufs = [];
          if (allBuffers) for (const c of chunks) bufs.push(toBuf(c));
          else for (let i = 0; i < chunks.length; i += 2) bufs.push(typeof chunks[i] === 'string' ? B().from(chunks[i], chunks[i + 1]) : toBuf(chunks[i]));
          return this._write(req, bufs);
        }
        writeUtf8String(req, s) { return this._write(req, [B().from(s, 'utf8')]); }
        writeAsciiString(req, s) { return this._write(req, [B().from(s, 'latin1')]); }
        writeLatin1String(req, s) { return this._write(req, [B().from(s, 'latin1')]); }
        writeUcs2String(req, s) { return this._write(req, [B().from(s, 'ucs2')]); }
        // the JS side delivers data and EOF here
        readBuffer(chunk) {
          const b = toBuf(chunk), copy = new Uint8Array(b.length); copy.set(b);
          this.bytesRead += b.length;
          STREAM_BASE_STATE[0] = b.length; STREAM_BASE_STATE[1] = 0;   // kReadBytesOrError, kArrayBufferOffset
          if (typeof this.onread === 'function') this.onread(copy.buffer);
        }
        emitEOF() {
          STREAM_BASE_STATE[0] = UV_EOF; STREAM_BASE_STATE[1] = 0;
          if (typeof this.onread === 'function') this.onread(undefined);
        }
        finishWrite(req, status) { if (req && typeof req.oncomplete === 'function') req.oncomplete(status | 0); }
        finishShutdown(req, status) { if (req && typeof req.oncomplete === 'function') req.oncomplete(status | 0); }
      }
      return { JSStream };
    })(),
    os: { getHostname: () => 'walios', getOSInformation: () => ['Linux', 'walios', '6.0.0-wasm'], getCPUs: () => [], getFreeMem: () => 2 ** 30, getTotalMem: () => 2 ** 31, getUptime: () => performance.now() / 1000, getLoadAvg: (a) => { a[0] = a[1] = a[2] = 0; }, getInterfaceAddresses: () => [], getHomeDirectory: () => '/root', getUserInfo: () => ({ uid: 0, gid: 0, username: 'root', homedir: '/root', shell: '/bin/sh' }), setPriority: () => 0, getPriority: () => 0, getAvailableParallelism: () => 4, isBigEndian: false },
  };

  const stub = (name) => new Proxy({}, {
    get(_t, k) {
      if (typeof k === 'symbol') return undefined;
      miss(name, k);
      return function notImplemented() {
        const e = new Error("[PoC] internalBinding('" + name + "')." + String(k) + '() not implemented');
        e.__poc = true;
        throw e;
      };
    },
    has() { return true; },
  });

  // MessagePort & co. over the V8-format serializer (messaging.js)
  table.messaging = require('./messaging.js').makeMessaging(realm, { symbols: table.symbols, Serializer: table.serdes.Serializer, Deserializer: table.serdes.Deserializer });
  // worker_threads (worker-binding.js): threads of this process over the messaging link
  table.worker = require('./worker-binding.js').makeWorkerBinding(realm, table.messaging);
  // fs.watch (fs-event-wrap.js): FSEvent handles over the kernel's inotify
  table.fs_event_wrap = require('./fs-event-wrap.js').makeFsEventWrap(realm, vfs);
  // crypto (crypto-binding.js): node's internalBinding('crypto') over OpenSSL 3 in crypto.wasm,
  // loaded on first use through realm.loadWasm. Without that hook there is no OpenSSL here
  // (process.versions.openssl is unset, so node's lib/ treats crypto as absent).
  if (realm && realm.loadWasm) table.crypto = require('./crypto-binding.js').makeCryptoBinding(realm);
  // zlib (zlib-binding.js): node's internalBinding('zlib') over zlib + brotli + zstd in zlib.wasm
  if (realm && realm.loadWasm) table.zlib = require('./zlib-binding.js').makeZlibBinding(realm);
  // tls_wrap (tls-wrap.js): node's TLSWrap over libssl in the same crypto.wasm, so node's own
  // lib/_tls_wrap.js, tls.js and https.js run on walios' real TCP sockets
  if (table.crypto) {
    const tw = require('./tls-wrap.js').makeTlsWrap(realm, table.crypto, { streamBaseState: STREAM_BASE_STATE,
      kReadBytesOrError: 0, kArrayBufferOffset: 1, kBytesWritten: 2, kLastWriteWasAsync: 3, symbols: table.symbols });
    if (tw) table.tls_wrap = tw;
  }
  // http2 (http2-binding.js): node_http2.cc ported to JS over nghttp2 in http2.wasm, so node's own
  // lib/http2.js runs; plus stream_pipe and fs FileHandle streams, which respondWithFD/-File need
  if (table.crypto) {
    const H = require('./http2-binding.js');
    const SB = { streamBaseState: STREAM_BASE_STATE, kReadBytesOrError: 0, kArrayBufferOffset: 1, kLastWriteWasAsync: 3 };
    table.http2 = H.makeHttp2Binding(realm, Object.assign({ kBytesWritten: 2,
      performance: table.performance, timers: table.timers, taskQueue: table.task_queue }, SB));
    if (!table.stream_pipe) table.stream_pipe = H.makeStreamPipeBinding(realm, SB);
    if (table.fs && !table.fs.FileHandle) {
      table.fs.FileHandle = H.makeFileHandle(realm, Object.assign({
        fsRead: (fd, b, pos) => vfs.read(fd, b, 0, b.byteLength, pos < 0 ? null : pos),
        fsClose: (fd) => vfs.close(fd),
      }, SB));
    }
  }

  const seen = new Map();
  return function internalBinding(name) {
    trace.bindings.add(name);
    if (seen.has(name)) return seen.get(name);
    let b = table[name];
    if (!b) { trace.stubbed.add(name); b = stub(name); }   // includes tcp_wrap when no kernel
    else {
      b = new Proxy(b, {
        get(t, k) {
          if (typeof k !== 'symbol') { if (k in t) hit(name, k); else miss(name, k); }
          return t[k];
        },
      });
    }
    seen.set(name, b);
    return b;
  };
}
module.exports = { makeBindings };
