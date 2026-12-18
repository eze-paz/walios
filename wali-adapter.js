// Runs unmodified walios programs (WALI ABI: imports wali.SYS_*, x86-64 style structs) on the
// real Linux kernel of tombl/linux. Loaded by the patched dist/worker.js, in the worker that
// hosts the program. K() is the kernel's own `syscall` export (asm-generic 32-bit numbers).
import { waliFfiImports } from './wali-ffi.js'; import { toBlock } from './to-block.js';
const NR = { io_setup: 0, setxattr: 5, lsetxattr: 6, fsetxattr: 7, getxattr: 8, lgetxattr: 9, fgetxattr: 10, listxattr: 11, llistxattr: 12,
  flistxattr: 13, removexattr: 14, lremovexattr: 15, fremovexattr: 16, getcwd: 17, eventfd2: 19, epoll_create1: 20, epoll_ctl: 21,
  epoll_pwait: 22, dup: 23, dup3: 24, fcntl: 25, inotify_init1: 26, inotify_add_watch: 27, inotify_rm_watch: 28, ioctl: 29, flock: 32,
  mknodat: 33, mkdirat: 34, unlinkat: 35, symlinkat: 36, linkat: 37, umount2: 39, mount: 40, pivot_root: 41, statfs64: 43, fstatfs64: 44,
  truncate: 45, ftruncate: 46, fallocate: 47, faccessat: 48, chdir: 49, fchdir: 50, chroot: 51, fchmod: 52, fchmodat: 53, fchownat: 54,
  fchown: 55, openat: 56, close: 57, pipe2: 59, getdents64: 61, llseek: 62, read: 63, write: 64, readv: 65, writev: 66, pread64: 67,
  pwrite64: 68, preadv: 69, pwritev: 70, sendfile: 71, readlinkat: 78, sync: 81, fsync: 82, fdatasync: 83, timerfd_create: 85,
  capget: 90, capset: 91, personality: 92, exit: 93, exit_group: 94, set_tid_address: 96, unshare: 97, set_robust_list: 99,
  get_robust_list: 100, getitimer: 102, setitimer: 103, syslog: 116, sched_setparam: 118, sched_setscheduler: 119,
  sched_getscheduler: 120, sched_getparam: 121, sched_setaffinity: 122, sched_getaffinity: 123, sched_yield: 124,
  sched_get_priority_max: 125, sched_get_priority_min: 126, kill: 129, tkill: 130, tgkill: 131, sigaltstack: 132, rt_sigsuspend: 133,
  rt_sigaction: 134, rt_sigprocmask: 135, rt_sigpending: 136, setpriority: 140, getpriority: 141, reboot: 142, setregid: 143, setgid: 144,
  setreuid: 145, setuid: 146, setresuid: 147, getresuid: 148, setresgid: 149, getresgid: 150, times: 153, setpgid: 154, getpgid: 155,
  getsid: 156, setsid: 157, getgroups: 158, setgroups: 159, uname: 160, sethostname: 161, getrusage: 165, umask: 166, prctl: 167,
  getcpu: 168, getpid: 172, getppid: 173, getuid: 174, geteuid: 175, getgid: 176, getegid: 177, gettid: 178, sysinfo: 179, socket: 198,
  socketpair: 199, bind: 200, listen: 201, accept: 202, connect: 203, getsockname: 204, getpeername: 205, sendto: 206, recvfrom: 207,
  setsockopt: 208, getsockopt: 209, shutdown: 210, sendmsg: 211, recvmsg: 212, clone: 220, execve: 221, accept4: 242, wasm_get_args: 245,
  wait4: 260, prlimit64: 261, syncfs: 267, setns: 268, renameat2: 276, getrandom: 278, memfd_create: 279, membarrier: 283,
  copy_file_range: 285, statx: 291, clock_gettime64: 403, clock_settime64: 404, clock_getres64: 406, clock_nanosleep64: 407,
  timerfd_gettime64: 410, timerfd_settime64: 411, utimensat64: 412, pselect6_64: 413, ppoll64: 414, rt_sigtimedwait64: 421,
  futex64: 422, close_range: 436, faccessat2: 439 };
const PAGE = 65536, AT_FDCWD = -100, ASYNC_PAGES = 16, ARGS_PAGES = 5;
const EINVAL = -22, ENOMEM = -12, ENOSYS = -38, EBADF = -9, EFAULT = -14;
// clone() entry value that switch_entry recognises: not a function index of any real program.
export const FORK_ENTRY = 0x7fff5701, THREAD_ENTRY = 0x7fff5702, VFORK_ENTRY = 0x7fff5703;
export const isWali = (module) => WebAssembly.Module.imports(module).some((i) => i.module === 'wali');

const stats = globalThis.__waliStats = { missing: new Map() };
const dec = new TextDecoder(), enc = new TextEncoder();

export function makeWali(module, memory, K0, blk, dlFrom) {
  // With a block, the program counts as waiting during every system call, so its block may be moved.
  const K1 = !blk ? K0 : (n, a, b, c, d, e, f) => { blk.release(); let r; try { r = K0(n, a, b, c, d, e, f); } catch (x) { if (x instanceof WebAssembly.Exception) blk.acquire(); throw x; } blk.acquire(); return r; };
  let win = null; // while a vfork child branch runs here, its system calls go to the real child (see vfork below)
  const K = (n, a, b, c, d, e, f) => (win ? win(n, a, b, c, d, e, f) : K1(n, a, b, c, d, e, f));
  const size = () => (blk ? blk.size : memory.buffer.byteLength); let vb = -1;
  let inst = null, buf = null, dv = null, u8 = null, u32 = null;
  let state = 'none', forkRet = 0, abuf = 0, scratch = 0, argv = null, envBytes = null;
  const free = [];                       // [start, length] of ranges the program unmapped
  const view = blk ? () => { const b = blk.base, n = blk.size; if (b !== vb || u8.length !== n || memory.buffer !== buf) { if (memory.buffer.byteLength < b + n) memory.grow(0); vb = b; buf = memory.buffer; dv = new DataView(buf, b, n); u8 = new Uint8Array(buf, b, n); u32 = new Uint32Array(buf, b, n >> 2); } return dv; } : () => { if (memory.buffer !== buf || buf.byteLength !== u8.length) { buf = memory.buffer; dv = new DataView(buf); u8 = new Uint8Array(buf); u32 = new Uint32Array(buf); } return dv; };
  const growBy = (n) => { if (blk) { const r = blk.grow(n); return r < 0 ? ENOMEM : r * PAGE; } try { return memory.grow(n) * PAGE; } catch { return ENOMEM; } };
  // 4 KB of the program's own memory for converting structs; its address survives a fork (see fork header).
  const S = () => scratch || (scratch = growBy(1));
  const cstr = (p) => { view(); let e = p; while (u8[e]) e++; return dec.decode(u8.slice(p, e)); };

  function loadArgs() {
    if (argv) return;
    const p = growBy(ARGS_PAGES), r = K(NR.wasm_get_args, p, ARGS_PAGES * PAGE, 0, 0, 0, 0);
    if (r < 0) throw new Error('wasm_get_args: ' + r);
    view();
    const envc = u32[(p >> 2) + 1], argc = u32[(p >> 2) + 2], av = u32[(p >> 2) + 3], ev = u32[(p >> 2) + 4];
    const str = (q) => { let e = q; while (u8[e]) e++; return u8.slice(q, e); };
    argv = []; for (let i = 0; i < argc; i++) argv.push(str(u32[(av >> 2) + i]));
    const parts = []; let n = 0; for (let i = 0; i < envc; i++) { const s = str(u32[(ev >> 2) + i]); parts.push(s); n += s.length + 1; }
    envBytes = new Uint8Array(n); let o = 0; for (const s of parts) { envBytes.set(s, o); o += s.length + 1; }
    free.push([p, ARGS_PAGES * PAGE]); u8.fill(0, p, p + ARGS_PAGES * PAGE);
  }

  // ---- memory: the kernel has no mmap for wasm programs, so it is done here, per process
  function mapRange(len) {
    const need = (len + PAGE - 1) & ~(PAGE - 1);
    for (let i = 0; i < free.length; i++) if (free[i][1] >= need) { const p = free[i][0];
      if (free[i][1] === need) free.splice(i, 1); else { free[i][0] += need; free[i][1] -= need; }
      view(); u8.fill(0, p, p + need); return p; }
    return growBy(need / PAGE);
  }
  function mmap(addr, len, prot, flags, fd, off) {
    len = len >>> 0; if (!len) return EINVAL;
    let p;
    if (flags & 0x10) { p = addr >>> 0; view(); if (p + len > u8.length) return ENOMEM; u8.fill(0, p, p + len); }
    else { p = mapRange(len); if (p < 0) return p; }
    if (!(flags & 0x20)) { let at = Number(off), got = 0;
      while (got < len) { const r = K(NR.pread64, fd, p + got, len - got, at >>> 0, Math.floor(at / 4294967296), 0);
        if (r < 0) return r; if (!r) break; got += r; at += r; } }
    return p;
  }
  function munmap(p, len) { p >>>= 0; len = (len + PAGE - 1) & ~(PAGE - 1); if (p & (PAGE - 1)) return 0;
    const prev = free.find((f) => f[0] + f[1] === p); if (prev) prev[1] += len; else free.push([p, len]); return 0; }
  function mremap(p, oldLen, newLen, flags) {
    p >>>= 0; const o = (oldLen + PAGE - 1) & ~(PAGE - 1), n = (newLen + PAGE - 1) & ~(PAGE - 1);
    if (n <= o) { if (n < o) munmap(p + n, o - n); return p; }
    if (!(flags & 1)) return ENOMEM;
    const q = mapRange(n); if (q < 0) return q; view(); u8.copyWithin(q, p, p + o); munmap(p, o); return q;
  }

  // ---- struct conversions
  function stat(dirfd, path, flags, out) {          // statx -> the x86-64 struct stat walios's libc uses
    const t = S(), r = K(NR.statx, dirfd, path, flags, 0x7ff, t, 0); if (r < 0) return r;
    view(); const g = (o) => dv.getUint32(t + o, true), p = out >>> 0;
    u8.fill(0, p, p + 144);
    const dev = (maj, min) => BigInt(((min & 0xff) | ((maj & 0xfff) << 8)) >>> 0) | (BigInt(min & ~0xff) << 12n);
    const c64 = (to, from) => { dv.setUint32(p + to, g(from), true); dv.setUint32(p + to + 4, g(from + 4), true); };
    dv.setBigUint64(p, dev(g(136), g(140)), true); c64(8, 32); dv.setUint32(p + 16, g(16), true);
    dv.setUint32(p + 24, u8[t + 28] | (u8[t + 29] << 8), true); dv.setUint32(p + 28, g(20), true); dv.setUint32(p + 32, g(24), true);
    dv.setBigUint64(p + 40, dev(g(128), g(132)), true); c64(48, 40); dv.setUint32(p + 56, g(4), true); c64(64, 48);
    c64(72, 64); dv.setUint32(p + 80, g(72), true);          // atime
    c64(88, 112); dv.setUint32(p + 96, g(120), true);        // mtime
    c64(104, 96); dv.setUint32(p + 112, g(104), true);       // ctime
    return 0;
  }
  const empty = () => { const s = S() + 1024; view(); u8[s] = 0; return s; };
  function statfs(nr, a, out) { const t = S(), r = K(nr, a, 88, t, 0, 0, 0); if (r < 0) return r; view(); const g = (o) => dv.getUint32(t + o, true), p = out >>> 0;
    u8.fill(0, p, p + 88); const L = (i, v) => dv.setUint32(p + 8 * i, v, true); L(0, g(0)); L(1, g(4)); for (let i = 0; i < 5; i++) { dv.setUint32(p + 16 + 8 * i, g(8 + 8 * i), true); dv.setUint32(p + 20 + 8 * i, g(12 + 8 * i), true); }
    return 0; }
  const SIG_IGN = 0xfffffffe;      // "ignore" in walios's libc; Linux's own value is 1
  function sigaction(sig, act, old) {
    const t = S(), o = t + 64; view();
    if (act) { act >>>= 0; const fl = dv.getUint32(act + 4, true);
      const h = dv.getUint32(act, true); dv.setUint32(t, h === SIG_IGN ? 1 : h, true); dv.setUint32(t + 4, fl, true); dv.setUint32(t + 8, 0, true);
      dv.setUint32(t + 12, dv.getUint32(act + 16, true), true); dv.setUint32(t + 16, dv.getUint32(act + 20, true), true); }
    const r = K(NR.rt_sigaction, sig, act ? t : 0, old ? o : 0, 8, 0, 0); if (r < 0) return r;
    if (old) { old >>>= 0; view(); const h = dv.getUint32(o, true); dv.setUint32(old, h === 1 ? SIG_IGN : h, true); dv.setUint32(old + 4, dv.getUint32(o + 4, true), true);
      dv.setBigInt64(old + 8, 0n, true); dv.setUint32(old + 16, dv.getUint32(o + 12, true), true); dv.setUint32(old + 20, dv.getUint32(o + 16, true), true); }
    return r;
  }
  // long[2] {s, us or ns} -> a 64-bit timespec in scratch
  const ts = (p, mul) => { if (!p) return 0; const t = S() + 512; view(); p >>>= 0; dv.setBigInt64(t, BigInt(dv.getInt32(p, true)), true); dv.setBigInt64(t + 8, BigInt(dv.getInt32(p + 4, true) * mul), true); return t; };
  const lo = (v) => Number(BigInt.asUintN(32, BigInt(v))), hi = (v) => Number(BigInt.asIntN(32, BigInt(v) >> 32n));
  function epollWait(ep, ev, max, tmo, mask) {       // x86-64 packs epoll_event (12 bytes), Linux elsewhere uses 16
    const room = Math.min(max, 200), t = S(), r = K(NR.epoll_pwait, ep, t, room, tmo, mask || 0, 8); if (r <= 0) return r; view(); ev >>>= 0;
    for (let i = 0; i < r; i++) { dv.setUint32(ev + 12 * i, dv.getUint32(t + 16 * i, true), true); for (let k = 0; k < 8; k++) u8[ev + 12 * i + 4 + k] = u8[t + 16 * i + 8 + k]; } return r; }

  const D = AT_FDCWD, sys = {
    open: (p, f, m) => K(NR.openat, D, p, f, m, 0, 0), stat: (p, o) => stat(D, p, 0, o), lstat: (p, o) => stat(D, p, 0x100, o),
    fstat: (fd, o) => stat(fd, empty(), 0x1000, o), newfstatat: (d, p, o, f) => stat(d, p, f, o),
    access: (p, m) => K(NR.faccessat, D, p, m, 0, 0, 0), chmod: (p, m) => K(NR.fchmodat, D, p, m, 0, 0, 0),
    chown: (p, u, g) => K(NR.fchownat, D, p, u, g, 0, 0), lchown: (p, u, g) => K(NR.fchownat, D, p, u, g, 0x100, 0),
    link: (a, b) => K(NR.linkat, D, a, D, b, 0, 0), unlink: (p) => K(NR.unlinkat, D, p, 0, 0, 0, 0), rmdir: (p) => K(NR.unlinkat, D, p, 0x200, 0, 0, 0),
    mkdir: (p, m) => K(NR.mkdirat, D, p, m, 0, 0, 0), mknod: (p, m, d) => K(NR.mknodat, D, p, m, d, 0, 0),
    rename: (a, b) => K(NR.renameat2, D, a, D, b, 0, 0), renameat: (d, a, e, b) => K(NR.renameat2, d, a, e, b, 0, 0),
    symlink: (a, b) => K(NR.symlinkat, a, D, b, 0, 0, 0), readlink: (p, b, n) => K(NR.readlinkat, D, p, b, n, 0, 0),
    dup2: (a, b) => (a === b ? (K(NR.fcntl, a, 1, 0, 0, 0, 0) < 0 ? EBADF : b) : K(NR.dup3, a, b, 0, 0, 0, 0)), pipe: (p) => K(NR.pipe2, p, 0, 0, 0, 0, 0),
    lseek: (fd, off, wh) => { const t = S(), r = K(NR.llseek, fd, hi(off), lo(off), t, wh, 0); if (r < 0) return r; view(); return dv.getBigInt64(t, true); },
    pread64: (fd, b, n, o) => K(NR.pread64, fd, b, n, lo(o), hi(o), 0), pwrite64: (fd, b, n, o) => K(NR.pwrite64, fd, b, n, lo(o), hi(o), 0),
    preadv: (fd, v, n, o) => K(NR.preadv, fd, v, n, lo(o), hi(o), 0), pwritev: (fd, v, n, o) => K(NR.pwritev, fd, v, n, lo(o), hi(o), 0),
    truncate: (p, n) => K(NR.truncate, p, lo(n), hi(n), 0, 0, 0), ftruncate: (fd, n) => K(NR.ftruncate, fd, lo(n), hi(n), 0, 0, 0),
    fallocate: (fd, m, o, n) => K(NR.fallocate, fd, m, lo(o), hi(o), lo(n), hi(n)),
    fcntl: (fd, c, a) => K(NR.fcntl, fd, c === 5 ? 12 : c === 6 ? 13 : c === 7 ? 14 : c, Number(BigInt.asIntN(32, BigInt(a))), 0, 0, 0),
    statfs: (p, o) => statfs(NR.statfs64, p, o), fstatfs: (fd, o) => statfs(NR.fstatfs64, fd, o),
    brk: (n) => { if (blk && n === -1) return tick(); if (blk && n < 0) return blk.grow(n & 0x7fffffff); const s = size(); return s > 0x7fffffff ? -1 : s; }, mmap, munmap, mremap, mprotect: () => 0, madvise: () => 0, msync: () => 0,
    fadvise: () => 0, readahead: () => 0, rt_sigaction: sigaction, rt_sigreturn: () => 0,
    nanosleep: (a, b) => K(NR.clock_nanosleep64, 1, 0, a, b, 0, 0), clock_nanosleep: (c, f, a, b) => K(NR.clock_nanosleep64, c, f, a, b, 0, 0),
    clock_gettime: (c, p) => K(NR.clock_gettime64, c, p, 0, 0, 0, 0), clock_getres: (c, p) => K(NR.clock_getres64, c, p, 0, 0, 0, 0), clock_settime: (c, p) => K(NR.clock_settime64, c, p, 0, 0, 0, 0),
    gettimeofday: (p) => { const t = S(), r = K(NR.clock_gettime64, 0, t, 0, 0, 0, 0); if (r < 0 || !p) return r; view(); p >>>= 0; dv.setBigInt64(p, dv.getBigInt64(t, true), true); dv.setBigInt64(p + 8, BigInt(Math.floor(dv.getUint32(t + 8, true) / 1000)), true); return 0; },
    time: (p) => { const t = S(); K(NR.clock_gettime64, 0, t, 0, 0, 0, 0); view(); const s = dv.getBigInt64(t, true); if (p) dv.setBigInt64(p >>> 0, s, true); return s; },
    poll: (p, n, ms) => { let t = 0; if (ms >= 0) { t = S() + 512; view(); dv.setBigInt64(t, BigInt(Math.floor(ms / 1000)), true); dv.setBigInt64(t + 8, BigInt((ms % 1000) * 1000000), true); } return K(NR.ppoll64, p, Number(n), t, 0, 0, 0); },
    ppoll: (p, n, t, m) => K(NR.ppoll64, p, Number(n), ts(t, 1), m, 8, 0),
    select: (n, r, w, e, t) => K(NR.pselect6_64, n, r, w, e, ts(t, 1000), 0), pselect6: (n, r, w, e, t, m) => K(NR.pselect6_64, n, r, w, e, ts(t, 1), m),
    utimensat: (d, p, t, f) => K(NR.utimensat64, d, p, t, f, 0, 0), futex: (a, op, v, t, b, c) => K(NR.futex64, a, op, v, t, b, c),
    epoll_create: () => K(NR.epoll_create1, 0, 0, 0, 0, 0, 0), eventfd: (n) => K(NR.eventfd2, n, 0, 0, 0, 0, 0), inotify_init: () => K(NR.inotify_init1, 0, 0, 0, 0, 0, 0),
    epoll_ctl: (ep, op, fd, ev) => { const t = S(); if (ev) { view(); ev >>>= 0; dv.setUint32(t, dv.getUint32(ev, true), true); for (let k = 0; k < 8; k++) u8[t + 8 + k] = u8[ev + 4 + k]; } return K(NR.epoll_ctl, ep, op, fd, ev ? t : 0, 0, 0); },
    epoll_wait: (ep, ev, n, t) => epollWait(ep, ev, n, t, 0), epoll_pwait: epollWait,
    timerfd_settime: (a, b, c, d) => K(NR.timerfd_settime64, a, b, c, d, 0, 0), timerfd_gettime: (a, b) => K(NR.timerfd_gettime64, a, b, 0, 0, 0, 0),
    getrlimit: (r, p) => K(NR.prlimit64, 0, r, 0, p, 0, 0), setrlimit: (r, p) => K(NR.prlimit64, 0, r, p, 0, 0, 0),
    getpgrp: () => K(NR.getpgid, 0, 0, 0, 0, 0, 0), pause: () => K(NR.ppoll64, 0, 0, 0, 0, 0, 0),
    prctl: (o, a, b, c, d) => K(NR.prctl, o, lo(a), lo(b), lo(c), lo(d), 0),
    fork: () => {
      if (state === 'rewinding') { inst.exports.asyncify_stop_rewind(); state = 'none'; return forkRet; }
      if (!inst.exports.asyncify_start_unwind) return vforkBegin();
      S(); if (!abuf) abuf = growBy(ASYNC_PAGES);
      // header for the child, whose adapter starts empty: stack pointer, tls base, scratch page
      view(); const h = abuf >> 2, e = inst.exports;
      u32[h] = e.__stack_pointer ? e.__stack_pointer.value : 0; u32[h + 1] = e.__tls_base ? e.__tls_base.value : 0; u32[h + 2] = scratch;
      u32[h + 4] = abuf + 64; u32[h + 5] = abuf + ASYNC_PAGES * PAGE;
      e.asyncify_start_unwind(abuf + 16); state = 'unwinding'; return 0;
    },
  };
  sys.vfork = sys.fork;
  // A loop check found its word set: any system call lets Linux deliver signals, run timers and switch to another program.
  let ready = false; const tick = () => { blk.ticked(); if (ready && state === 'none' && !win) K1(NR.getpid, 0, 0, 0, 0, 0, 0); return 0; };

  // ---- fork for programs without Asyncify (Python). Their libc runs the child branch in the parent
  // and expects CHILD_DONE once it execs or exits. Here a real Linux child is made that shares this
  // memory and only waits for work: every system call of the child branch is carried out by it.
  // Page: [0] state: 2 asked, 1 answered, 0 the child has left this memory (Linux clears it at exec or exit); [1] a request is ready; [2..8] call; [9] result
  const CHILD_DONE = 0x7e57, PRIV = 128; let vpage = 0, vpid = 0, stackTop = 0, saved = null;
  const words = () => { view(); return new Int32Array(buf, (blk ? blk.base : 0) + vpage, 16); };
  function childCall(...a) {
    const w = words(); for (let i = 0; i < 7; i++) w[2 + i] = a[i] | 0;
    Atomics.store(w, 0, 2); Atomics.store(w, 1, 1); K1(NR.futex64, vpage + 4, 1 | PRIV, 1, 0, 0, 0);
    while (Atomics.load(words(), 0) === 2) K1(NR.futex64, vpage, 0, 2, 0, 0, 0);   // not private: Linux's own wake at exec is not
    const r = words(); if (Atomics.load(r, 0) === 1) return r[9];
    win = null; if (saved) { view(); u8.set(saved[1], saved[0]); saved = null; } return CHILD_DONE;
  }
  function vforkBegin() {
    if (win) return -11; if (!vpage) { vpage = growBy(2); if (vpage < 0) { vpage = 0; return ENOMEM; } }
    words().fill(0); const sp = inst.exports.__stack_pointer?.value >>> 0;
    if (stackTop && sp < stackTop && stackTop - sp < 1 << 24) { view(); saved = [sp, u8.slice(sp, stackTop)]; }   // the parent gets its own stack back, as after a real fork
    const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0); if (pid < 0) { saved = null; return pid; }
    vpid = pid; win = childCall; return pid;
  }
  function vforkChild(at) { if (blk) blk.acquire(); vpage = at; const e = inst.exports; if (e.__stack_pointer) e.__stack_pointer.value = at + 2 * PAGE - 16;
    K1(NR.set_tid_address, at, 0, 0, 0, 0, 0);
    for (;;) { while (Atomics.load(words(), 1) === 0) K1(NR.futex64, at + 4, 0 | PRIV, 0, 0, 0, 0); let w = words(); Atomics.store(w, 1, 0);
      const r = K1(w[2], w[3], w[4], w[5], w[6], w[7], w[8]); w = words(); w[9] = r; Atomics.store(w, 0, 1); K1(NR.futex64, at, 1, 1, 0, 0, 0); } }
  // posix_spawn(path, argv, envp, pairs of [child fd, parent fd], count | flags << 16)
  function spawn(path, argvP, envP, map, n) {
    if (!envP) { const ev = inst.exports.environ || inst.exports.__environ; view(); envP = ev ? dv.getUint32(ev.value >>> 0, true) : 0; }
    view(); const pairs = []; for (let i = 0; i < (n & 0xffff); i++) pairs.push([dv.getInt32(map + 8 * i, true), dv.getInt32(map + 8 * i + 4, true)]);
    const pid = vforkBegin(); if (pid < 0) return pid; let r = 0;
    for (const p of pairs) if (p[1] >= 0 && r >= 0) { r = K(NR.fcntl, p[1], 1030 /* F_DUPFD_CLOEXEC */, 200, 0, 0, 0); p[2] = r; }
    for (const p of pairs) if (r >= 0) { if (p[1] < 0) K(NR.close, p[0], 0, 0, 0, 0, 0); else r = K(NR.dup3, p[2], p[0], 0, 0, 0, 0); }
    if (n >> 16 & 1) K(NR.setsid, 0, 0, 0, 0, 0, 0);
    if (r >= 0) r = K(NR.execve, path, argvP, envP, 0, 0, 0); if (r === CHILD_DONE && !win) return pid;
    K(NR.exit_group, 127, 0, 0, 0, 0, 0); K(NR.wait4, pid, 0, 0, 0, 0, 0); return r;
  }

  // ---- dlopen: links a wasm side module (.so) into this program, as walios's wali-proc-worker.js does
  const dl = [], LIBC_SELF = 0x7fff0000; let waliBag = null, dlErr = new Set();
  const readFile = (pathPtr) => { const fd = K(NR.openat, AT_FDCWD, pathPtr, 0, 0, 0, 0); if (fd < 0) return null; const parts = []; let n = 0; const t = mapRange(1 << 20); if (t < 0) return null;
    for (;;) { const r = K(NR.read, fd, t, 1 << 20, 0, 0, 0); if (r <= 0) break; view(); parts.push(u8.slice(t, t + r)); n += r; } K(NR.close, fd, 0, 0, 0, 0, 0); munmap(t, 1 << 20);
    const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; } return b; };
  const dylink = (m) => { const r = { mem: 0, align: 0, table: 0 }, s = WebAssembly.Module.customSections(m, 'dylink.0')[0]; if (!s) return r; const b = new Uint8Array(s); let p = 0; const u = () => { let v = 0, h = 0, x; do { x = b[p++]; v |= (x & 127) << h; h += 7; } while (x & 128); return v >>> 0; };
    while (p < b.length) { const id = b[p++], n = u(), e = p + n; if (id === 1) { r.mem = u(); r.align = u(); r.table = u(); } p = e; } return r; };
  const recs = [], slots = new Map();   // what a later thread or fork needs to link the same modules at the same places
  const addFn = (f, h, name) => { if (typeof f !== 'function') return 0; const t = inst.exports.__indirect_function_table, i = t.length; t.grow(1); t.set(i, f); slots.set(i, [h, name]); return i; };
  const room = (n, align) => { const raw = growBy(Math.ceil((n + align) / PAGE) || 1); if (raw < 0) throw new Error('out of memory'); return (raw + align - 1) & ~(align - 1); };
  const tlsSize = (x) => (x.__tls_size ? x.__tls_size.value : 0), tlsRoom = (x) => room(tlsSize(x), Math.max(x.__tls_align ? x.__tls_align.value : 16, 16));
  function relink({ recs: rs, slots: sl, len, fork }) {
    const exp = inst.exports, table = exp.__indirect_function_table; if (table.length < len) table.grow(len - table.length);
    const Gi = (v) => new WebAssembly.Global({ value: 'i32', mutable: false }, v | 0), Gm = (v) => new WebAssembly.Global({ value: 'i32', mutable: true }, v | 0);
    for (const r of rs) { const env = { memory, __indirect_function_table: table, __stack_pointer: exp.__stack_pointer, __memory_base: Gi(r.memBase), __table_base: Gi(r.tableBase) }, gm = {}, gf = {}; let side = null;
      for (const im of WebAssembly.Module.imports(r.mod)) { const n = im.name, sym = exp[n];
        if (im.module === 'env') { if (n in env) continue; env[n] = sym !== undefined ? sym : (...a) => { const f = [side, ...dl].map((x) => x && x.exports[n]).find((x) => typeof x === 'function'); if (!f) throw new Error('unresolved dynamic fn: ' + n); return f(...a); }; }
        else if (im.module === 'GOT.mem') gm[n] = Gm(sym && sym.value !== undefined ? sym.value : 0); else if (im.module === 'GOT.func') gf[n] = Gm(r.got[n] || 0); }
      const wali = new Proxy({}, { get: (_, n) => waliBag[n] || exp[n] || (() => { throw new Error('side module wants wali.' + String(n)); }) });
      side = new WebAssembly.Instance(r.mod, { env, wali, 'GOT.mem': gm, 'GOT.func': gf }); if (blk) blk.adopt(side); const x = side.exports;
      for (const k in gm) if (x[k] && x[k].value !== undefined) gm[k].value = r.memBase + x[k].value;
      let tls = r.tls; if (tls >= 0) { if (fork) { view(); const n = tlsSize(x), keep = u8.slice(tls, tls + n); x.__wasm_init_tls(tls); view(); u8.set(keep, tls); } else { tls = tlsRoom(x); x.__wasm_init_tls(tls); } }
      dl.push(side); recs.push({ ...r, tls }); }
    for (const [i, [h, n]] of sl) { const f = (h < 0 ? inst : dl[h])?.exports[n]; if (typeof f === 'function') { table.set(i, f); slots.set(i, [h, n]); } }
  }
  const dlState = (fork) => (recs.length ? { recs, slots: [...slots], len: inst.exports.__indirect_function_table.length, fork } : null);
  function dlopen(pathPtr) {
    const path = cstr(pathPtr); if (/^lib(c|pthread|rt|m|dl|util|xnet)\.so(\..*)?$/.test(path)) return LIBC_SELF;
    try {
      const bytes = readFile(pathPtr); if (!bytes) return -1;
      let mod = new WebAssembly.Module(bytes); if (blk && !WebAssembly.Module.customSections(mod, 'walios.block').length) mod = new WebAssembly.Module(toBlock(bytes));
      const info = dylink(mod), exp = inst.exports, table = exp.__indirect_function_table;
      const memBase = info.mem ? room(info.mem, 1 << info.align) : 0, tableBase = table.length; if (info.table) table.grow(info.table);
      const Gi = (v) => new WebAssembly.Global({ value: 'i32', mutable: false }, v | 0), Gm = (v) => new WebAssembly.Global({ value: 'i32', mutable: true }, v | 0);
      const env = { memory, __indirect_function_table: table, __stack_pointer: exp.__stack_pointer, __memory_base: Gi(memBase), __table_base: Gi(tableBase) }, gm = {}, gf = {}; let side = null;
      for (const im of WebAssembly.Module.imports(mod)) { const n = im.name, sym = exp[n];
        if (im.module === 'env') { if (n in env) continue; env[n] = sym !== undefined ? sym : (...a) => { const f = [side, ...dl].map((x) => x && x.exports[n]).find((x) => typeof x === 'function'); if (!f) throw new Error('unresolved dynamic fn: ' + n); return f(...a); }; }
        else if (im.module === 'GOT.mem') gm[n] = Gm(sym && sym.value !== undefined ? sym.value : 0);
        else if (im.module === 'GOT.func') gf[n] = Gm(addFn(sym, -1, n)); }
      const wali = new Proxy({}, { get: (_, n) => waliBag[n] || exp[n] || (() => { throw new Error('side module wants wali.' + String(n)); }) });
      side = new WebAssembly.Instance(mod, { env, wali, 'GOT.mem': gm, 'GOT.func': gf }); if (blk) blk.adopt(side); const x = side.exports;
      for (const k in gm) if (x[k] && x[k].value !== undefined) gm[k].value = memBase + x[k].value;
      for (const k in gf) if (gf[k].value === 0 && typeof x[k] === 'function') gf[k].value = addFn(x[k], dl.length, k);
      if (x.__wasm_apply_data_relocs) x.__wasm_apply_data_relocs();
      const tls = x.__wasm_init_tls ? tlsRoom(x) : -1; if (tls >= 0) x.__wasm_init_tls(tls);
      recs.push({ mod, memBase, tableBase, tls, got: Object.fromEntries(Object.entries(gf).map(([k, g]) => [k, g.value])) });
      if (x.__wasm_call_ctors) x.__wasm_call_ctors();
      return dl.push(side) - 1;
    } catch (e) { if (!/^halt/.test(e?.message || '')) console.error('[adapter] dlopen ' + path + ': ' + (e.message || e)); else throw e; return -1; }
  }
  const dlCache = new Map();
  function dlsym(h, p) { const n = cstr(p), key = h + ':' + n; if (dlCache.has(key)) return dlCache.get(key);
    const at = h === -1 || h === LIBC_SELF ? [inst, ...dl].findIndex((x) => typeof x.exports[n] === 'function') - 1 : h, f = (at < 0 ? (h < 0 || h === LIBC_SELF ? inst : null) : dl[at])?.exports[n];
    const i = typeof f === 'function' ? addFn(f, at, n) : -1; dlCache.set(key, i); return i; }

  let ffi = null; const ffiFn = (n) => (...a) => (ffi ||= waliFfiImports(() => new Proxy(inst.exports, { get: (t, k) => (k === 'memory' ? memory : k === '__at' ? (blk ? blk.base : 0) : t[k]) })))[n](...a);
  const local = {
    ...Object.fromEntries(['call', 'table_alloc', 'closure', 'closure_free'].map((n) => ['__wali_ffi_' + n, ffiFn('__wali_ffi_' + n)])),
    __wali_dlopen: (p) => dlopen(p), __wali_dlsym: (h, p) => dlsym(h, p),
    __init: () => 0, __deinit: () => 0,
    __cl_get_argc: () => (loadArgs(), argv.length), __cl_get_argv_len: (i) => (loadArgs(), (argv[i] || []).length),
    __cl_copy_argv: (p, i) => { loadArgs(); view(); const b = argv[i] || new Uint8Array(0); p >>>= 0; u8.set(b, p); u8[p + b.length] = 0; return b.length; },
    __get_init_env0: (p, n) => { loadArgs(); if (p && n >= envBytes.length) { view(); u8.set(envBytes, p >>> 0); } return envBytes.length; },
    __get_init_envfile0: () => 0,
    // Older binaries read their environment from a newline-separated file whose name goes in buf.
    __get_init_envfile: (p, n) => { loadArgs(); if (!envBytes.length) return 0;
      const name = enc.encode('/tmp/.wali-env-' + K(NR.getpid, 0, 0, 0, 0, 0, 0)); if (name.length + 1 > n) return 0;
      const q = growBy(Math.ceil((envBytes.length + 1) / PAGE)); view(); p >>>= 0; u8.set(name, p); u8[p + name.length] = 0;
      for (let i = 0; i < envBytes.length; i++) u8[q + i] = envBytes[i] === 10 ? 32 : envBytes[i] || 10;
      const fd = K(NR.openat, AT_FDCWD, p, 0x241, 0o600, 0, 0); if (fd < 0) return 0;
      K(NR.write, fd, q, envBytes.length, 0, 0, 0); K(NR.close, fd, 0, 0, 0, 0, 0); return 1; },
    // pthread_create: a Linux thread (CLONE_VM | FS | FILES | SIGHAND | THREAD | SYSVSEM) in a new worker.
    __wasm_thread_spawn: (entry, arg) => K(NR.clone, THREAD_ENTRY, arg, 0x50f00, 0, 0, 0), SYS_posix_spawn: (...a) => spawn(...a.map(Number)),
    __proc_exit: (c) => { K(NR.exit_group, c, 0, 0, 0, 0, 0); },
  };
  // SYS_* return i64 and the rest i32; the module's own types decide (sigs from wasm_binary.js)
  function imports(sigs) {
    const out = {};
    for (const i of WebAssembly.Module.imports(module)) {
      if (i.kind !== 'function') continue;
      const bag = out[i.module] || (out[i.module] = {}), big = /->i64$/.test(sigs.get(i.module + '\0' + i.name) || '');
      let f;
      if ((i.module === 'wali' || i.name.startsWith('__wali_')) && local[i.name]) f = local[i.name];
      else if (i.module === 'wali' && i.name.startsWith('SYS_')) { const n = i.name.slice(4), nr = NR[n];
        f = sys[n] || (nr !== undefined ? (a, b, c, d, e, g) => K(nr, Number(a) | 0, Number(b) | 0, Number(c) | 0, Number(d) | 0, Number(e) | 0, Number(g) | 0)
          : () => { const k = 'SYS_' + n; if (!stats.missing.has(k)) console.error('[adapter] not translated: ' + k); stats.missing.set(k, 1); return ENOSYS; }); }
      else f = () => { const k = i.module + '.' + i.name; if (!stats.missing.has(k)) console.error('[adapter] no import: ' + k); stats.missing.set(k, 1); return -1; };
      bag[i.name] = big ? (...a) => BigInt(f(...a)) : f;
    }
    waliBag = out.wali; out.env = { ...(out.env || {}), memory };
    return out;
  }

  // Runs the program; a fork() comes back here with its stack saved in memory, Linux copies the
  // process, and both copies replay their stack from that memory.
  function run() { if (blk) blk.acquire(); ready = true; loop(); }
  function loop() {
    for (;;) {
      inst.exports._start();
      if (state !== 'unwinding') { K(NR.exit_group, 0, 0, 0, 0, 0, 0); return; }
      inst.exports.asyncify_stop_unwind();
      forkRet = K(NR.clone, FORK_ENTRY, abuf, 17 /* SIGCHLD */, 0, 0, 0);
      state = 'rewinding'; inst.exports.asyncify_start_rewind(abuf + 16);
    }
  }
  function forkChild(at) {
    if (blk) blk.acquire(); ready = true;
    abuf = at >>> 0; view(); const h = abuf >> 2, e = inst.exports; scratch = u32[h + 2];
    if (e.__stack_pointer) e.__stack_pointer.value = u32[h]; if (e.__tls_base) e.__tls_base.value = u32[h + 1];
    forkRet = 0; state = 'rewinding'; e.asyncify_start_rewind(abuf + 16); loop();
  }
  function threadChild(arg) { stackTop = 0; if (blk) blk.acquire(); ready = true; inst.exports.__wasm_thread_start_libc(K(NR.gettid, 0, 0, 0, 0, 0, 0), arg); K(NR.exit, 0, 0, 0, 0, 0, 0); }
  // A handler with three arguments (SA_SIGINFO) gets a zeroed siginfo carrying the signal number.
  function callHandler(f, sig, copySiginfo) { if (!blk) return handler(f, sig, copySiginfo); blk.acquire(); try { return handler(f, sig, copySiginfo); } finally { blk.release(); } }
  function handler(f, sig, copySiginfo) {
    if (f.length < 2) return f(sig);
    const p = S() + 2048; view(); u8.fill(0, p, p + 128); dv.setInt32(p, sig, true); if (copySiginfo) copySiginfo(p); f(sig, p, 0);
  }
  return { imports, attach: (i) => { inst = i; stackTop = i.exports.__stack_pointer?.value >>> 0; if (blk) { const t = i.exports.__indirect_function_table; if (t) { const n = t.length; try { t.grow(1); t.set(n, i.exports.__blk_tick); blk.slot = n; } catch { /* a fixed table: this program cannot load modules */ } } blk.inst = i; blk.sync(); } if (dlFrom) relink(dlFrom); }, dlState, run, forkChild, vforkChild, threadChild, callHandler };
}

// A program that defines its memory (python.wasm) -> the same program importing it as env.memory,
// so the kernel can size it, copy it for a fork and share it with threads. Indexes do not move: there is one memory.
export function importMemory(b) {
  let o = 8; const leb = () => { let r = 0, s = 0, x; do { x = b[o++]; r |= (x & 127) << s; s += 7; } while (x & 128); return r >>> 0; };
  const un = (v) => { const r = []; do { let x = v & 127; v >>>= 7; if (v) x |= 128; r.push(x); } while (v); return r; };
  const secs = []; while (o < b.length) { const at = o, id = b[o++], n = leb(); secs.push({ id, at, body: o, end: o + n }); o += n; }
  const mem = secs.find((s) => s.id === 5), imp = secs.find((s) => s.id === 2); if (!mem || !imp) return b;
  o = mem.body; if (leb() !== 1) return b; const type = b.subarray(o, mem.end);
  o = imp.body; const count = leb(), rest = b.subarray(o, imp.end), name = [3, ...enc.encode('env'), 6, ...enc.encode('memory'), 2];
  const body = [...un(count + 1), ...name, ...type], out = [b.subarray(0, 8)];
  for (const s of secs) { if (s === mem) continue; if (s === imp) out.push(Uint8Array.from([2, ...un(body.length + rest.length), ...body]), rest); else out.push(b.subarray(s.at, s.end)); }
  const r = new Uint8Array(out.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of out) { r.set(x, p); p += x.length; } return r;
}
