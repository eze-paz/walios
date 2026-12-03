'use strict';
// KernelVfs -- the same interface as vfs.js, but every operation is a REAL syscall
// into wali-worker.js over the SharedArrayBuffer control block.
//
// This is the whole point of Phase 1: node's lib/fs.js is unchanged, bindings.js is
// unchanged; only what sits under them changes from an in-memory Map to the walios
// kernel. If suite 1 passes against this, node is doing real I/O on the real VFS.
const { VfsError } = require('./vfs.js');

// errno -> name, for turning a negative syscall return into the error node expects.
const ERRNO = {
  1: 'EPERM', 2: 'ENOENT', 3: 'ESRCH', 4: 'EINTR', 5: 'EIO', 9: 'EBADF', 11: 'EAGAIN',
  12: 'ENOMEM', 13: 'EACCES', 16: 'EBUSY', 17: 'EEXIST', 18: 'EXDEV', 20: 'ENOTDIR',
  21: 'EISDIR', 22: 'EINVAL', 23: 'ENFILE', 24: 'EMFILE', 28: 'ENOSPC', 29: 'ESPIPE',
  30: 'EROFS', 31: 'EMLINK', 32: 'EPIPE', 36: 'ENAMETOOLONG', 38: 'ENOSYS', 39: 'ENOTEMPTY', 40: 'ELOOP',
};

// struct stat, x86-64 layout -- matches wali-worker.js putStat() exactly.
const ST = { DEV: 0, INO: 8, NLINK: 16, MODE: 24, UID: 28, GID: 32, RDEV: 40, SIZE: 48, BLKSIZE: 56, BLOCKS: 64, ATIME: 72, MTIME: 88, CTIME: 104, SIZEOF: 144 };

class KernelVfs {
  // `sys` is the syscall bag from node-proc-worker (sys.open, sys.read, ...).
  // `mem` is the marshalling arena inside the shared memory.
  constructor(sys, mem) {
    this.sys = sys;
    this.mem = mem;
    this.calls = 0;
    // Kept for interface parity with the in-memory Vfs (run3 prints them). The kernel
    // owns the real state; these are only ever a local mirror of what we created.
    this.files = new Map();
    this.dirs = new Set(['/']);
  }

  _check(r, syscall, path) {
    this.calls++;
    const n = Number(r);
    if (n < 0) throw new VfsError(ERRNO[-n] || ('ERRNO_' + -n), syscall, path);
    return n;
  }

  // The process's working directory, as the kernel has it (getcwd(2)). A relative path is
  // relative to IT, not to '/': `cd /nt && node test/x.js` and fs.readFileSync('rel') used
  // to resolve from '/' (node's own test suite: "Cannot find module '/test/parallel/...'").
  getcwd() {
    if (this._cwd) return this._cwd;
    let cwd = '/';
    if (this.sys && this.sys.getcwd) {
      const p = this.mem.alloc(4096);
      const n = Number(this.sys.getcwd(p, 4096));
      if (n > 0) {
        const u8 = this.mem.u8 ? this.mem.u8() : null;
        if (u8) { let e = p; while (e < p + 4096 && u8[e] !== 0) e++; const s = new TextDecoder().decode(u8.slice(p, e)); if (s.startsWith('/')) cwd = s; }
      }
      // NO mem.reset() here: _norm() runs in the middle of other calls (_statAt has
      // already allocated its stat buffer), and a reset would hand that space out again.
    }
    return (this._cwd = cwd);
  }

  chdir(path) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    try { this._check(this.sys.chdir(ptr), 'chdir', p); } finally { this.mem.reset(); }
    this._cwd = null;
  }

  _norm(p) {
    if (typeof p !== 'string') p = String(p);
    p = p.split(String.fromCharCode(92)).join('/');
    if (p[0] !== '/') p = this.getcwd() + '/' + p;
    const out = [];
    for (const part of p.split('/')) { if (!part || part === '.') continue; if (part === '..') out.pop(); else out.push(part); }
    return '/' + out.join('/');
  }

  open(path, flags, mode) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    const fd = this._check(this.sys.open(ptr, flags | 0, mode === undefined ? 0o666 : mode), 'open', p);
    this.mem.reset();
    (this._opened || (this._opened = new Set())).add(fd);
    if (flags & 0o100) this.files.set(p, true);
    return fd;
  }

  close(fd) {
    // Closing fd 0/1/2 by accident detaches this process from the shell's pipeline:
    // writers drops to 0, the reader takes EOF and exits, and every later write to
    // fd 1 comes back EPIPE. Loud on purpose.
    // Closing an fd we never opened would drop a handle the shell still owns --
    // e.g. the pipe's write end -- making the reader take EOF and exit.
    if (!this._opened || !this._opened.has(fd)) {
      try {
        const b = new TextEncoder().encode('[vfs] CLOSE OF UNOWNED FD ' + fd + String.fromCharCode(10));
        const p = this.mem.bytes(b); this.sys.write(2, p, b.length); this.mem.reset();
      } catch (_) {}
    } else { this._opened.delete(fd); }
    this._check(this.sys.close(fd), 'close');
  }

  read(fd, buf, off, len, pos) {
    if (len <= 0) return 0;
    const scratch = this.mem.alloc(len);
    let n;
    if (pos === null || pos === undefined || pos < 0) {
      n = this._check(this.sys.read(fd, scratch, len), 'read');
    } else if (this.sys.pread64) {
      // pread(2): at that position, WITHOUT moving the file offset (fs.read(fd, ..., pos)
      // must not disturb a later position-less read -- the lseek emulation did)
      n = this._check(this.sys.pread64(fd, scratch, len, BigInt(pos)), 'read');
    } else {
      this._check(this.sys.lseek(fd, pos, 0), 'lseek');
      n = this._check(this.sys.read(fd, scratch, len), 'read');
    }
    if (n > 0) buf.set(this.mem.u8().subarray(scratch, scratch + n), off);
    this.mem.reset();
    return n;
  }

  write(fd, bytes, pos) {
    // Never issue a 0-length write. POSIX says it transfers nothing; walios used to
    // push an empty chunk into a pipe, which the reader took for EOF.
    if (!bytes || bytes.length === 0) return 0;
    const ptr = this.mem.bytes(bytes);
    let n;
    if (pos !== null && pos !== undefined && pos >= 0 && this.sys.pwrite64) {
      n = this._check(this.sys.pwrite64(fd, ptr, bytes.length, BigInt(pos)), 'write');   // pwrite(2): offset untouched
    } else {
      if (pos !== null && pos !== undefined && pos >= 0) this._check(this.sys.lseek(fd, pos, 0), 'lseek');
      n = this._check(this.sys.write(fd, ptr, bytes.length), 'write');
    }
    this.mem.reset();
    return n;
  }

  _statAt(kind, arg, path) {
    const sbuf = this.mem.alloc(ST.SIZEOF);
    if (kind === 'fstat') this._check(this.sys.fstat(arg, sbuf), 'fstat');
    else {
      const ptr = this.mem.cstr(this._norm(arg));
      this._check(this.sys[kind](ptr, sbuf), kind, this._norm(arg));
    }
    const dv = this.mem.dv();
    const mode = dv.getUint32(sbuf + ST.MODE, true);
    // the whole struct stat (x86_64 layout), times as the kernel's sec + nsec pairs -- dev,
    // nlink, uid/gid, rdev, blocks, atime and ctime were dropped, and node's Stats faked them
    const i64 = (o) => Number(dv.getBigInt64(sbuf + o, true));
    const t = (o) => [i64(o), i64(o + 8)];
    const out = {
      mode,
      dev: Number(dv.getBigUint64(sbuf + ST.DEV, true)),
      nlink: Number(dv.getBigUint64(sbuf + ST.NLINK, true)),
      uid: dv.getUint32(sbuf + ST.UID, true), gid: dv.getUint32(sbuf + ST.GID, true),
      rdev: Number(dv.getBigUint64(sbuf + ST.RDEV, true)),
      size: Number(dv.getBigUint64(sbuf + ST.SIZE, true)),
      blksize: i64(ST.BLKSIZE), blocks: i64(ST.BLOCKS),
      ino: Number(dv.getBigUint64(sbuf + ST.INO, true)),
      atimeTs: t(ST.ATIME), mtimeTs: t(ST.MTIME), ctimeTs: t(ST.CTIME),
      mtime: i64(ST.MTIME) * 1000 + Math.floor(i64(ST.MTIME + 8) / 1e6),
      atime: i64(ST.ATIME) * 1000 + Math.floor(i64(ST.ATIME + 8) / 1e6),
      isDir: (mode & 0o170000) === 0o040000,
    };
    this.mem.reset();
    return out;
  }

  statPath(path) { return this._statAt('stat', path); }
  // lstat(2): the link itself, not what it points to
  lstatPath(path) { return this._statAt(this.sys.lstat ? 'lstat' : 'stat', path); }
  statFd(fd) { return this._statAt('fstat', fd); }

  mkdir(path, mode) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    this._check(this.sys.mkdir(ptr, mode === undefined ? 0o777 : mode), 'mkdir', p);
    this.mem.reset();
    this.dirs.add(p);
  }

  unlink(path) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    this._check(this.sys.unlink(ptr), 'unlink', p);
    this.mem.reset();
    this.files.delete(p);
  }

  rename(from, to) {
    const a = this._norm(from), b = this._norm(to);
    const pa = this.mem.cstr(a), pb = this.mem.cstr(b);
    this._check(this.sys.rename(pa, pb), 'rename', a);
    this.mem.reset();
    this.files.delete(a); this.files.set(b, true);
  }

  // ---- links, modes, owners, times, sizes: one syscall each, errors as VfsError --------
  symlink(target, path) {
    const p = this._norm(path), t = String(target);
    const pt = this.mem.cstr(t), pp = this.mem.cstr(p);
    try { this._check(this.sys.symlink(pt, pp), 'symlink', p); } finally { this.mem.reset(); }
  }
  link(from, to) {
    const a = this._norm(from), b = this._norm(to);
    const pa = this.mem.cstr(a), pb = this.mem.cstr(b);
    try { this._check(this.sys.link(pa, pb), 'link', a); } finally { this.mem.reset(); }
  }
  readlink(path) {
    const p = this._norm(path);
    const pp = this.mem.cstr(p), buf = this.mem.alloc(4096);
    try {
      const n = this._check(this.sys.readlink(pp, buf, 4096), 'readlink', p);
      return new TextDecoder().decode(this.mem.u8().slice(buf, buf + n));
    } finally { this.mem.reset(); }
  }
  chmod(path, mode) {
    const p = this._norm(path), pp = this.mem.cstr(p);
    try { this._check(this.sys.chmod(pp, mode & 0o7777), 'chmod', p); } finally { this.mem.reset(); }
  }
  fchmod(fd, mode) { this._check(this.sys.fchmod(fd, mode & 0o7777), 'fchmod'); }
  chown(path, uid, gid, nofollow) {
    const p = this._norm(path), pp = this.mem.cstr(p);
    try { this._check(this.sys[nofollow ? 'lchown' : 'chown'](pp, uid, gid), nofollow ? 'lchown' : 'chown', p); } finally { this.mem.reset(); }
  }
  fchown(fd, uid, gid) { this._check(this.sys.fchown(fd, uid, gid), 'fchown'); }
  // times in seconds (node's doubles) -> utimensat(2)'s two timespecs
  utimes(pathOrFd, atime, mtime, mode) {
    const ts = this.mem.alloc(32), dv = this.mem.dv();
    const put = (o, t) => {
      const sec = Math.floor(t), ns = Math.round((t - sec) * 1e9);
      dv.setBigInt64(ts + o, BigInt(sec), true); dv.setBigInt64(ts + o + 8, BigInt(Math.min(ns, 999999999)), true);
    };
    put(0, Number(atime)); put(16, Number(mtime));
    try {
      if (mode === 'fd') this._check(this.sys.utimensat(pathOrFd, 0, ts, 0), 'futime');
      else {
        const p = this._norm(pathOrFd), pp = this.mem.cstr(p);
        this._check(this.sys.utimensat(-100, pp, ts, mode === 'nofollow' ? 0x100 : 0), mode === 'nofollow' ? 'lutime' : 'utime', p);
      }
    } finally { this.mem.reset(); }
  }
  ftruncate(fd, len) { this._check(this.sys.ftruncate(fd, Number(len) || 0), 'ftruncate'); }
  fsyncFd(fd, data) { this._check(this.sys[data && this.sys.fdatasync ? 'fdatasync' : 'fsync'](fd), data ? 'fdatasync' : 'fsync'); }
  // statfs(2) -> [type, bsize, blocks, bfree, bavail, files, ffree] (node's order)
  statfs(path) {
    const p = this._norm(path), pp = this.mem.cstr(p), b = this.mem.alloc(128);
    try {
      this._check(this.sys.statfs(pp, b), 'statfs', p);
      const dv = this.mem.dv();
      // struct statfs (64-bit fields after f_type/f_bsize as the kernel writes them)
      const L = (o) => Number(dv.getBigUint64(b + o, true));
      return [L(0), L(8), L(16), L(24), L(32), L(40), L(48)];
    } finally { this.mem.reset(); }
  }

  rmdir(path) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    this._check(this.sys.rmdir(ptr), 'rmdir', p);
    this.mem.reset();
    this.dirs.delete(p);
  }

  // O_RDONLY | O_DIRECTORY, then getdents64 until it returns 0.
  readdir(path) {
    const p = this._norm(path);
    const ptr = this.mem.cstr(p);
    const fd = this._check(this.sys.open(ptr, 0o200000, 0), 'scandir', p);   // O_DIRECTORY
    this.mem.reset();
    (this._opened || (this._opened = new Set())).add(fd);
    const out = [];
    try {
      const BUF = 8192;
      for (;;) {
        const buf = this.mem.alloc(BUF);
        const n = this._check(this.sys.getdents64(fd, buf, BUF), 'scandir', p);
        if (n === 0) { this.mem.reset(); break; }
        const dv = this.mem.dv(), u8 = this.mem.u8();
        let off = 0;
        while (off < n) {
          const reclen = dv.getUint16(buf + off + 16, true);
          if (!reclen) break;
          let e = buf + off + 19;
          while (u8[e]) e++;
          const name = new TextDecoder().decode(u8.slice(buf + off + 19, e));
          if (name !== '.' && name !== '..') out.push(name);
          off += reclen;
        }
        this.mem.reset();
      }
    } finally { this.close(fd); }
    return out;
  }

  // POSIX isatty: TCGETS succeeds only on a terminal. walios serves 0x5401 for pty
  // fds and answers ENOTTY for anything else, so this is the real test -- not a
  // guess from st_mode, which reports a char device for plain std fds too.
  isatty(fd) {
    const buf = this.mem.alloc(64);
    let ok = false;
    try { ok = Number(this.sys.ioctl(fd, 0x5401, buf)) === 0; } catch (_) { ok = false; }
    this.mem.reset();
    return ok;
  }

  // Blocking read of up to `max` bytes. The kernel serves reads asynchronously, so
  // the guest simply parks in Atomics.wait -- no event loop needed.
  readFd(fd, max) {
    const scratch = this.mem.alloc(max);
    const n = this._check(this.sys.read(fd, scratch, max), 'read');
    const out = n > 0 ? this.mem.u8().slice(scratch, scratch + n) : new Uint8Array(0);
    this.mem.reset();
    return out;
  }

  // Everything until EOF -- what `node < file` and `echo x | node` need.
  readAll(fd) {
    const parts = [];
    let total = 0;
    for (;;) {
      const b = this.readFd(fd, 65536);
      if (!b.length) break;
      parts.push(b); total += b.length;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  // access(2): F_OK 0, X_OK 1, W_OK 2, R_OK 4 -- the kernel checks the mode bits
  access(path, mode) {
    const p = this._norm(path), pp = this.mem.cstr(p);
    try { this._check(this.sys.access(pp, mode | 0), 'access', p); } finally { this.mem.reset(); }
  }

  // 1 = file, 0 = dir, -1 = missing. Matches vfs.js so bindings.js is unchanged.
  exists(path) {
    try { const st = this.statPath(path); return st.isDir ? 0 : 1; }
    catch (_) { this.mem.reset(); return -1; }
  }
}

module.exports = { KernelVfs, ERRNO, ST };
