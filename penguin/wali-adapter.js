// Runs unmodified walios programs (WALI ABI: imports wali.SYS_*, x86-64 style structs) on the
// real Linux kernel of tombl/linux. Loaded by the patched dist/worker.js, in the worker that
// hosts the program. K() is the kernel's own `syscall` export (asm-generic 32-bit numbers).
import { waliFfiImports } from './wali-ffi.js'; import { toBlock } from './to-block.js'; import { makeWasi } from './wasi.js'; import { makeLinker, libReader } from './ld-link.js';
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
  futex64: 422, close_range: 436, faccessat2: 439, vhangup: 58, quotactl: 60, signalfd4: 74, vmsplice: 75, splice: 76, tee: 77, sync_file_range: 84,
  acct: 89, waitid: 95, init_module: 105, delete_module: 106, timer_create: 107, timer_getoverrun: 109, timer_delete: 111, ptrace: 117, rt_sigqueueinfo: 138,
  setfsuid: 151, setfsgid: 152, setdomainname: 162, mq_open: 180, mq_unlink: 181, mq_notify: 184, mq_getsetattr: 185, msgget: 186, msgctl: 187, msgrcv: 188, msgsnd: 189,
  semget: 190, semctl: 191, semop: 193, readahead: 213, fadvise64: 223, swapon: 224, swapoff: 225, rt_tgsigqueueinfo: 240, fanotify_init: 262, fanotify_mark: 263,
  name_to_handle_at: 264, open_by_handle_at: 265, sendmmsg: 269, process_vm_readv: 270, process_vm_writev: 271, execveat: 281, preadv2: 286, pwritev2: 287,
  clock_adjtime64: 405, timer_gettime64: 408, timer_settime64: 409, recvmmsg64: 417, mq_timedsend64: 418, mq_timedreceive64: 419, semtimedop64: 420,
  sched_rr_get_interval64: 423 };
// Calls that Linux itself does not have on a machine of this kind (x86 only, or removed): ENOSYS without a note.
const NONE = new Set(['arch_prctl', 'set_thread_area', 'get_thread_area', 'iopl', 'ioperm', 'remap_file_pages', 'modify_ldt']);
const PAGE = 65536, PG = 4096, CTL = 49152, PRIV = 128, AT_FDCWD = -100, ASYNC_PAGES = 16, ARGS_PAGES = 5;
const EINVAL = -22, ENOMEM = -12, ENOSYS = -38, EBADF = -9, EFAULT = -14, EACCES = -13;
// clone() entry value that switch_entry recognises: not a function index of any real program.
export const numbers = NR, absent = NONE;   // for t-sys-imports.mjs
export const FORK_ENTRY = 0x7fff5701, THREAD_ENTRY = 0x7fff5702, VFORK_ENTRY = 0x7fff5703;
const WASI = 'wasi_snapshot_preview1', importsOf = new WeakMap(), listImports = (m) => { let l = importsOf.get(m); if (!l) importsOf.set(m, l = WebAssembly.Module.imports(m)); return l; };
export const isWali = (module) => listImports(module).some((i) => i.module === 'wali' || i.module === WASI);

const abis = new WeakMap(), abiOf = (m) => { let l = abis.get(m); if (l === undefined) { const t = WebAssembly.Module.customSections(m, 'wali.abi').map((x) => dec.decode(x)).join(); abis.set(m, l = t.includes('ilp32') ? 'ilp32' : t.includes('lp64') ? 'lp64' : ''); } return l; };
const stats = globalThis.__waliStats = { missing: new Map(), unknown: new Set() };   // called without an answer; imported without one
const dec = new TextDecoder(), enc = new TextEncoder();

export function makeWali(module, memory, K0, blk, dlFrom) {
  // With a block, the program counts as waiting during every system call, so its block may be moved.
  let sysDbg = 0;   // LD_DEBUG=1: the first system calls after the libraries load go to the host console
  const K1 = !blk ? K0 : (n, a, b, c, d, e, f) => { if (sysDbg && ++sysDbg < 600) console.error('[ld] sys ' + n + ' ' + [a, b, c, d].join(' ')); blk.release(); let r; try { r = K0(n, a, b, c, d, e, f); } catch (x) { if (x instanceof WebAssembly.Exception) blk.acquire(); throw x; } blk.acquire(); return r; };
  let win = null; // while a vfork child branch runs here, its system calls go to the real child (see vfork below)
  const K = (n, a, b, c, d, e, f) => (win ? win(n, a, b, c, d, e, f) : K1(n, a, b, c, d, e, f));
  const size = () => (blk ? blk.size : memory.buffer.byteLength); let vb = -1;
  let inst = null, buf = null, dv = null, u8 = null, u32 = null, i32 = null;
  let state = 'none', forkRet = 0, abuf = 0, scratch = 0, argv = null, envBytes = null;
  // Two layouts exist (walios's wali.abi section): a 32-bit long, which is also this kernel's, and a 64-bit long (sections without the mark).
  // Go programs (lp64) also have pointers of 8 bytes inside structs.
  const abi = abiOf(module), L = abi === 'ilp32' ? 4 : 8, LP = abi === 'lp64';
  // A program built with fork() as walios's macro (the child branch runs inside the parent until it execs) keeps that fork when Asyncify is added
  // to it later for another reason: the tool that adds it says so in a `wali.fork` section (asyncify-xfce.mjs). Asyncify alone means the real fork.
  const forkMacro = WebAssembly.Module.customSections(module, 'wali.fork').some((x) => dec.decode(x).includes('macro'));
  let ctl = 0, top = 0, threadPage = false, alt = [0, 2, 0], mask = null;
  let spare = null;   // [start, length] of zeroed memory behind the program that it did not ask for (patch-fast.mjs reuses memories)   // see "control page"
  const view = blk ? () => { const b = blk.base, n = blk.size; if (b !== vb || u8.length !== n || memory.buffer !== buf) { if (memory.buffer.byteLength < b + n) memory.grow(0); vb = b; buf = memory.buffer; dv = new DataView(buf, b, n); u8 = new Uint8Array(buf, b, n); u32 = new Uint32Array(buf, b, n >> 2); i32 = new Int32Array(buf, b, n >> 2); } return dv; } : () => { if (memory.buffer !== buf || buf.byteLength !== u8.length) { buf = memory.buffer; dv = new DataView(buf); u8 = new Uint8Array(buf); u32 = new Uint32Array(buf); i32 = new Int32Array(buf); } return dv; };
  // Go's memory starts behind its data and goes on to the end of memory, whatever is there, and it takes for granted that nobody else lets memory
  // grow. So before Go starts 17 pages are put between its data and its heap, by moving the end of the data (`end` in runtime.lastmoduledatap).
  function setAside() {
    const N = 17 * PAGE; let room = spare ? spare[1] : 0; if (room < N) { const r = growBy(Math.ceil((N - room) / PAGE)); if (r < 0) throw new Error('out of memory'); if (!spare) spare = [r, N]; }
    view(); const top = size(), w = (i) => (u32[i + 1] ? -1 : u32[i]); let at = -1, end = 0;
    // noptrdata, enoptrdata, data, edata, bss, ebss, noptrbss, enoptrbss, covctrs, ecovctrs, end: eleven addresses in order, and gcdata behind them is lower
    for (let i = 1024; i + 24 < top >> 2; i += 2) { let a = u32[i]; if (a < 4096 || a >= top || u32[i + 1]) continue; const e = w(i + 20); if (e <= end || e > top || e <= a) continue; let k = 1; for (; k < 11; k++) { const b = w(i + 2 * k); if (b < a) break; a = b; } if (k === 11 && w(i + 22) < e) { at = i + 20; end = e; } }
    const p = Math.ceil(end / PAGE) * PAGE; if (at >= 0 && p + N <= top) { spare = [p, N]; u8.fill(0, p, p + N); u32[at] = p + N; }
    S(); full = true;
  }
  let full = false; const growBy = (n) => { if (full) return ENOMEM; if (blk) { const r = blk.grow(n); return r < 0 ? ENOMEM : r * PAGE; } try { return memory.grow(n) * PAGE; } catch { return ENOMEM; } };
  // A page of the program's own memory for converting structs, one per thread: three levels of 16 KB, because a signal handler's
  // system calls may run in the middle of another one (handler() below). Its address survives a fork (see fork header).
  const S = () => { if (!scratch) { if (ctl) { scratch = alloc(PAGE); threadPage = true; } else { const r = spare; spare = null; if (r && r[1] >= PAGE) { scratch = r[0]; ctl = scratch + CTL; if (r[1] > PAGE) release(scratch + PAGE, r[1] - PAGE); } else { scratch = growBy(1); ctl = scratch + CTL; } } if (scratch < 0) throw new Error('out of memory'); } return scratch + top; };
  const cstr = (p) => { view(); let e = p; while (u8[e]) e++; return dec.decode(u8.slice(p, e)); };

  function loadArgs() {
    if (argv) return; S();
    const p = alloc(ARGS_PAGES * PAGE), r = K(NR.wasm_get_args, p, ARGS_PAGES * PAGE, 0, 0, 0, 0);
    if (r < 0) throw new Error('wasm_get_args: ' + r);
    view();
    const envc = u32[(p >> 2) + 1], argc = u32[(p >> 2) + 2], av = u32[(p >> 2) + 3], ev = u32[(p >> 2) + 4];
    let end = p + 20; const str = (q) => { let e = q; while (u8[e]) e++; end = Math.max(end, e + 1); return u8.slice(q, e); };
    argv = []; for (let i = 0; i < argc; i++) argv.push(str(u32[(av >> 2) + i]));
    const parts = []; let n = 0; for (let i = 0; i < envc; i++) { const s = str(u32[(ev >> 2) + i]); parts.push(s); n += s.length + 1; }
    envBytes = new Uint8Array(n); let o = 0; for (const s of parts) { envBytes.set(s, o); o += s.length + 1; }
    // the strings stay where the kernel put them, as on Linux's stack: it reads /proc/<pid>/cmdline and environ from there (mm->arg_start)
    const keep = up(end - p); if (keep < ARGS_PAGES * PAGE) release(p + keep, ARGS_PAGES * PAGE - keep);
  }

  // ---- memory: the kernel has no mmap for wasm programs, so it is done here, per process, in steps of 4 KB.
  // Control page: the last 16 KB of the main thread's scratch page. Threads and forks find it there, so a range unmapped by one thread
  // can be used by another. Words: [0] lock, [1] free ranges, [2] brk, [3] shared maps, [4] lock of the shared maps, [5] their bytes,
  // [16..] shared maps of 16 words, [960..] arguments of starting threads, [1024..] free ranges (start, length), sorted.
  const FREE = 1024, FMAX = 1500, up = (n) => Math.ceil((n >>> 0) / PG) * PG;
  // Nothing between lock() and unlock() makes a system call, so no signal handler can run in between.
  const lock = () => { if (!ctl) S(); view(); const i = ctl >> 2; for (let n = 0; Atomics.compareExchange(i32, i, 0, 1) !== 0; n++) if (n > 100) Atomics.wait(i32, i, 1, 1); return i; };
  const unlock = () => { const i = ctl >> 2; Atomics.store(i32, i, 0); Atomics.notify(i32, i, 1); };
  // Takes [p, e) out of the free ranges; with `whole` only if all of it is free. Lock held.
  function claim(c, p, e, whole) {
    const r = []; let n = u32[c + 1], had = 0; const f = c + FREE;
    for (let i = 0; i < n; i++) { const a = u32[f + 2 * i], b = a + u32[f + 2 * i + 1]; if (b <= p || a >= e) { r.push(a, b - a); continue; } had += Math.min(b, e) - Math.max(a, p); if (a < p) r.push(a, p - a); if (b > e) r.push(e, b - e); }
    if (whole && had !== e - p) return false; if (had) { u32.set(r, f); u32[c + 1] = r.length / 2; } return true;
  }
  function release(p, len) { // gives a range back, joined with its neighbours
    const c = lock(), f = c + FREE; let n = u32[c + 1], a = p >>> 0, e = a + up(len), i = 0; while (i < n && u32[f + 2 * i] + u32[f + 2 * i + 1] < a) i++;
    let j = i; while (j < n && u32[f + 2 * j] <= e) { a = Math.min(a, u32[f + 2 * j]); e = Math.max(e, u32[f + 2 * j] + u32[f + 2 * j + 1]); j++; }
    if (j === i && n >= FMAX) { unlock(); return; }   // table full: the range is lost until the program ends
    if (j - i !== 1) u32.copyWithin(f + 2 * (i + 1), f + 2 * j, f + 2 * n); u32[f + 2 * i] = a; u32[f + 2 * i + 1] = e - a; u32[c + 1] = n - (j - i) + 1; unlock();
  }
  function alloc(len) { // zeroed
    const need = up(len);
    for (;;) {
      const c = lock(), f = c + FREE, n = u32[c + 1]; let p = 0, tail = 0, tp = 0;
      for (let i = 0; i < n && !p; i++) if (u32[f + 2 * i + 1] >= need) { p = u32[f + 2 * i]; if (u32[f + 2 * i + 1] === need) { u32.copyWithin(f + 2 * i, f + 2 * i + 2, f + 2 * n); u32[c + 1] = n - 1; } else { u32[f + 2 * i] += need; u32[f + 2 * i + 1] -= need; } }
      if (!p && n && u32[f + 2 * n - 2] + u32[f + 2 * n - 1] === size()) { tp = u32[f + 2 * n - 2]; tail = u32[f + 2 * n - 1]; u32[c + 1] = n - 1; }   // the end of memory is free: grow only by what is missing
      unlock(); if (p) { u8.fill(0, p, p + need); return p; }
      const pages = Math.ceil((need - tail) / PAGE), r = growBy(pages); if (r < 0) { if (tail) release(tp, tail); return ENOMEM; }
      if (tail && r !== tp + tail) { release(tp, tail); release(r, pages * PAGE); continue; }   // another thread grew it first
      p = tail ? tp : r; view(); if (tail) u8.fill(0, p, p + tail); const end = r + pages * PAGE; if (end > p + need) release(p + need, end - p - need); return p;
    }
  }
  // An address that is only wished for: taken if it is free. With MAP_FIXED_NOREPLACE it is an error if it is not, and memory grows up to it.
  function place(p, n, must) {
    if (!p && !must) return 0; if (p % PG) return must ? EINVAL : 0; const e = p + n, miss = e - size(); if (miss > 0 && (must || miss <= 1 << 25)) { const g = Math.ceil(miss / PAGE), r = growBy(g); if (r < 0) return ENOMEM; release(r, g * PAGE); }
    const c = lock(), ok = p >= PG && e <= size() && claim(c, p, e, true); unlock(); if (ok) u8.fill(0, p, e); return ok ? p : must ? -17 : 0; }
  function mmap(addr, len, prot, flags, fd, off) {
    addr >>>= 0; len >>>= 0; off = Number(off); if (!len || off % PG || len > 0x7ff00000) return len > 0x7ff00000 ? ENOMEM : EINVAL; const anon = flags & 0x20, shared = flags & 1; let p, copy = 0;
    if (!anon) { const fl = K(NR.fcntl, fd, 3, 0, 0, 0, 0); if (fl < 0) return EBADF; if ((fl & 3) === 1 || (shared && prot & 2 && (fl & 3) !== 2)) return EACCES;
      // a shared map of a file opened read-only, without PROT_WRITE, is never written through: a plain copy, not one of the MMAX kept up to date
      // (Blink maps a guest's shared file 4 KB at a time: Chromium's .pak files filled the table). Later writes by others to the file are not seen.
      if (shared && !(prot & 2) && (fl & 3) === 0) copy = 1; }
    if (flags & 0x10) { p = addr; if (p % PG) return EINVAL; const e = p + up(len), miss = e - size(); if (miss > 0 && growBy(Math.ceil(miss / PAGE)) < 0) return ENOMEM; if (nshared()) dropShared(p, up(len)); const c = lock(); claim(c, p, e); unlock(); u8.fill(0, p, e); }
    else if (!(p = place(addr, up(len), flags & 0x100000))) { p = alloc(len); if (p < 0) return p; } else if (p < 0) return p;
    if (!anon) { let at = off, got = 0;
      while (got < len) { const r = K(NR.pread64, fd, p + got, len - got, at >>> 0, Math.floor(at / 4294967296), 0);
        if (r < 0) { release(p, len); return r === -29 ? -19 : r; } if (!r) break; got += r; at += r; } }
    if (shared && !copy) { const r = track(p, len, anon ? -1 : fd, off, prot & 2 ? 1 : 0); if (r < 0) { release(p, len); return r; } }
    if (shared && !anon && blk?.pool) display(fd, p, len);
    return p;
  }
  function munmap(p, len) { p >>>= 0; len >>>= 0; if (p % PG || !len) return EINVAL; S(); if (p < scratch && !threadPage) return 0; const n = Math.min(up(len), size() - p); if (n <= 0) return 0; if (nshared()) dropShared(p, n); release(p, n); return 0; }
  function mremap(p, oldLen, newLen, flags, to) {
    p >>>= 0; const o = up(oldLen), n = up(newLen); if (p % PG || !n || flags & ~3 || (flags & 3) === 2) return EINVAL; if (p + o > size()) return EFAULT;
    const m = nshared() ? mapAt(p) : -1;
    if (m >= 0) { if (n === o) return p; sync(true); view(); const e = ment(m), fd = i32[e + 2], off = u32[e + 3] + u32[e + 4] * 4294967296, w = u32[e + 5] & 1; if (fd < 0) return ENOMEM;
      if (!(flags & 1)) return ENOMEM; const q = mmap(0, newLen, w ? 3 : 1, 1, fd, off + p - u32[e]); if (q >= 0) munmap(p, o); return q; }
    if (!(flags & 2)) { if (n <= o) { if (n < o) release(p + n, o - n); return p; }
      const c = lock(), ok = claim(c, p + o, p + n, true); unlock(); if (ok) { u8.fill(0, p + o, p + n); return p; } if (!(flags & 1)) return ENOMEM; }
    const q = flags & 2 ? mmap(to, n, 3, 0x32, -1, 0) : alloc(n); if (q < 0) return q; view(); u8.copyWithin(q, p, p + Math.min(o, n)); release(p, o); return q;
  }
  function mprotect(p, len, prot) { if (prot & 2 && nshared()) { const m = mapAt(p >>> 0); if (m >= 0) { view(); const e = ment(m); if (i32[e + 2] >= 0 && !(u32[e + 5] & 1)) { const t = alloc(u32[e + 1]); if (t > 0) { view(); u8.copyWithin(t, u32[e], u32[e] + u32[e + 1]); u32[e + 6] = t; u32[e + 5] |= 1; } } } } return 0; }

  // ---- shared mappings. Two processes cannot have the same memory here, so each has a copy, and the copies meet at system calls: before
  // one, what this process changed (compared with a second copy, the twin) is written to the file; after it, what others changed is read.
  // That is enough for programs that guard shared data with locks, pipes or signals, and for one process using its own file. It is not
  // enough for two processes that meet only through atomic instructions (a spinlock or a mutex in shared memory).
  // Map: [0] start, [1] length, [2] file, [3..4] offset, [5] 1 = writable, [6] twin, [7] System V id + 1, [8..9] the file's change time last seen,
  // [10] 1 = Xvfb's screen, synced less often (see display())
  // shared-map table: entries 0-55 in the control area's first 4 KB (thread-spawn slots follow at word 960; the free ranges fill words 1024-4023),
  // 56-247 in a page of their own, taken when the 57th map comes (its address in word 4090; until then they read as the empty entry at word 4064)
  const MMAX = 248, ment = (m) => { if (m < 56) return (ctl >> 2) + 16 + 16 * m; const x = u32[(ctl >> 2) + 4090]; return x ? (x >> 2) + 16 * (m - 56) : (ctl >> 2) + 4064; }, nshared = () => { if (!ctl) return 0; view(); return u32[(ctl >> 2) + 3]; };
  const mapAt = (p) => { view(); for (let m = 0; m < MMAX; m++) { const e = ment(m); if (u32[e + 1] && p >= u32[e] && p < u32[e] + u32[e + 1]) return m; } return -1; };
  const STRONG = new Set(['fcntl', 'flock', 'kill', 'tgkill', 'wait4', 'waitid', 'semop', 'semtimedop', 'msgsnd', 'msgrcv', 'execve', 'execveat', 'fsync', 'fdatasync'].map((n) => 'SYS_' + n));
  const WEAK = new Set(['read', 'write', 'readv', 'writev', 'pread64', 'pwrite64', 'preadv', 'pwritev', 'sendmsg', 'recvmsg', 'sendto', 'recvfrom', 'poll', 'ppoll', 'select', 'pselect6', 'epoll_wait', 'epoll_pwait', 'nanosleep', 'clock_nanosleep',
    'sched_yield', 'sendfile', 'copy_file_range', 'ftruncate', 'rt_sigsuspend', 'rt_sigtimedwait', 'pause', 'accept', 'accept4', 'connect'].map((n) => 'SYS_' + n));
  // the timeout argument of the calls Xvfb waits in (ospoll: epoll, else poll), cut short while a sync of its screen is due (FBMS)
  const WAITARG = { SYS_epoll_wait: 3, SYS_epoll_pwait: 3, SYS_poll: 2 };
  let syncing = false;
  function withMaps(wait, f) { if (syncing) return; view(); const at = () => (ctl >> 2) + 4; while (Atomics.compareExchange(i32, at(), 0, 1) !== 0) { if (!wait) return; K1(NR.sched_yield, 0, 0, 0, 0, 0, 0); view(); } syncing = true; try { return f(); } finally { syncing = false; view(); Atomics.store(i32, at(), 0); } }
  const changed = (fd) => { const t = S() + 4096; view(); u8[t + 512] = 0; if (K1(NR.statx, fd, t + 512, 0x1000, 0x7ff, t, 0) < 0 || K1(NR.clock_gettime64, 0, t + 256, 0, 0, 0, 0) < 0) return null; view();
    const s = u32[(t + 96) >> 2], ns = u32[(t + 104) >> 2], fresh = (u32[(t + 256) >> 2] - s) * 1e9 + u32[(t + 264) >> 2] - ns < 5e7;   // the clock of files has steps of some milliseconds: a second change could have the same time
    return { size: u32[(t + 40) >> 2] + u32[(t + 44) >> 2] * 4294967296, s, ns, fresh }; };
  // Xvfb's screen (display()): synced at most every FBMS ms; fbDue: a sync was skipped since the last one, so a wait is cut short to make it
  const FBMS = 33; let fbAt = 0, fbDue = false, fbLen = 0;
  function syncOne(m, force = true) {
    view(); let e = ment(m); const at = u32[e], len = u32[e + 1], fd = i32[e + 2], off = u32[e + 3] + u32[e + 4] * 4294967296, writable = u32[e + 5] & 1, twin = u32[e + 6]; if (!len || fd < 0) return; if (u32[e + 10]) { const t = performance.now(); if (!force && t - fbAt < FBMS) { fbDue = true; return; } fbAt = t; fbDue = false; } let st = changed(fd); if (!st) return; view();
    const n = Math.min(len, st.size - off), wr = (from, to) => { const o = off + from; K1(NR.pwrite64, fd, twin + from, to - from, o >>> 0, Math.floor(o / 4294967296), 0); view(); }; let wrote = false;
    if (writable && n > 0) for (let q = 0; q < n; q += PG) { const a = (at + q) >> 2, b = (twin + q) >> 2, w = PG >> 2; let i = 0; while (i < w && u32[a + i] === u32[b + i]) i++; if (i === w) continue;
      while (i < w) { if (u32[a + i] === u32[b + i]) { i++; continue; } let j = i; while (j < w && u32[a + j] !== u32[b + j]) j++;   // words [i, j) changed; only the bytes that did are written
        const old = [u32[b + i], u32[b + j - 1]]; for (let k = i; k < j; k++) u32[b + k] = u32[a + k]; let x = 4 * i, y = 4 * j; const diff = (u, v) => u ^ v; let d = diff(old[0], u32[b + i]); if (j - i > 1 || d) { while (!(d & 255)) { d >>>= 8; x++; } d = diff(old[1], u32[b + j - 1]); while (!(d >>> 24)) { d <<= 8; y--; } wr(q + x, Math.min(q + y, n)); wrote = true; } i = j; } }
    if (wrote) { st = changed(fd); if (!st) return; } view(); e = ment(m); if (u32[e + 8] === st.s && u32[e + 9] === st.ns) return;
    if (n > 0) { const rd = (to, from, k) => { const o = off + from, r = K1(NR.pread64, fd, to, k, o >>> 0, Math.floor(o / 4294967296), 0); view(); return r; };
      if (!writable) for (let q = 0, r; q < n && (r = rd(at + q, q, n - q)) > 0; q += r); else { const big = n > 262144 ? alloc(PAGE) : 0, t = big > 0 ? big : S() + 8192, step = big > 0 ? PAGE : PG;
        for (let q = 0; q < n; q += step) { const k = Math.min(step, n - q); if (rd(t, q, k) < k) break; for (let i = 0; i < k >> 2; i++) { const b = (twin + q >> 2) + i, v = u32[(t >> 2) + i]; if (v === u32[b]) continue; const a = (at + q >> 2) + i; if (u32[a] === u32[b]) u32[a] = v; else for (let z = 0; z < 4; z++) if (u8[4 * a + z] === u8[4 * b + z]) u8[4 * a + z] = v >>> 8 * z; u32[b] = v; }
          for (let z = k & ~3; z < k; z++) { if (u8[at + q + z] === u8[twin + q + z]) u8[at + q + z] = u8[t + z]; u8[twin + q + z] = u8[t + z]; } } if (big > 0) release(big, PAGE); } }
    view(); e = ment(m); u32[e + 8] = st.fresh ? 0 : st.s; u32[e + 9] = st.ns;
  }
  // Large maps (over 4 MB in all) meet only at the calls in STRONG, msync and munmap: comparing them takes too long for every read and write.
  // Xvfb's screen does not count (fbLen): it has its own limit (FBMS), and with it any other map (a client's MIT-SHM segment) made all maps large.
  function sync(strong) { if (syncing || win) return; view(); const big = !strong && u32[(ctl >> 2) + 5] - fbLen > 4194304; if (big && !fbLen) return;
    let ran = false; withMaps(strong, () => { ran = true; for (let m = 0; m < MMAX; m++) { if (big) { view(); if (!u32[ment(m) + 10]) continue; } syncOne(m, strong); } });
    if (!ran && fbLen) fbDue = true; }   // another thread had the maps: the screen's sync is still due, so the next wait is cut short
  const high = (fd) => { const r = K1(NR.fcntl, fd, 1030 /* F_DUPFD_CLOEXEC */, 800, 0, 0, 0); return r < 0 ? K1(NR.fcntl, fd, 1030, 100, 0, 0, 0) : r; };
  function track(p, len, fd, off, writable, shmid) { // fd < 0: anonymous, needs no file until this process forks
    let h = -1, t = 0; if (fd >= 0) { h = high(fd); if (h < 0) return h; if (writable) { t = alloc(len); if (t < 0) { K1(NR.close, h, 0, 0, 0, 0, 0); return t; } } } view(); if (t) u8.copyWithin(t, p, p + len);
    if (nshared() >= 48 && !u32[(ctl >> 2) + 4090]) { const x = alloc(PAGE); view(); if (x > 0 && Atomics.compareExchange(u32, (ctl >> 2) + 4090, 0, x) !== 0) release(x, PAGE); view(); }
    const c = lock(); for (let m = 0; m < MMAX; m++) { if (m >= 56 && !u32[c + 4090]) break; const e = ment(m); if (u32[e + 1]) continue; u32.set([p, up(len), h, off >>> 0, Math.floor(off / 4294967296), writable, t, shmid ? shmid + 1 : 0, 0, 0, 0], e); Atomics.add(u32, c + 3, 1); if (writable) u32[c + 5] += len; unlock(); return 0; }
    unlock(); if (h >= 0) K1(NR.close, h, 0, 0, 0, 0, 0); if (t) release(t, len); return ENOMEM;
  }
  function dropShared(p, len) { if (!nshared()) return; sync(true); for (let m = 0; m < MMAX; m++) { view(); const e = ment(m), a = u32[e], n = u32[e + 1], end = a + n; if (!n || a >= p + len || end <= p) continue; const fd = i32[e + 2], t = u32[e + 6], w = u32[e + 5] & 1;
    if (p > a || p + len < end) { // only a part goes: keep the longer rest mapped
      const front = p - a, back = end - (p + len); if (front >= back) { u32[e + 1] = front; if (t) release(t + front, n - front); } else { const k = n - back, o = u32[e + 3] + u32[e + 4] * 4294967296 + k; u32[e] = a + k; u32[e + 1] = back; u32[e + 3] = o >>> 0; u32[e + 4] = Math.floor(o / 4294967296); if (t) { u32[e + 6] = t + k; release(t, k); } } continue; }
    if (u32[e + 10]) fbLen = 0; u32[e + 1] = 0; Atomics.sub(u32, (ctl >> 2) + 3, 1); if (w) u32[(ctl >> 2) + 5] -= n; if (fd >= 0) K1(NR.close, fd, 0, 0, 0, 0, 0); if (t) release(t, n); } }
  function backAnon() { for (let m = 0; m < MMAX; m++) { view(); let e = ment(m); const p = u32[e], n = u32[e + 1]; if (!n || i32[e + 2] >= 0) continue; const fd = unnamed(0x80000); if (fd < 0) continue; K1(NR.ftruncate, fd, n, 0, 0, 0, 0); let o = 0, r; while (o < n && (r = K1(NR.pwrite64, fd, p + o, n - o, o, 0, 0)) > 0) o += r;
    const h = high(fd), t = alloc(n); K1(NR.close, fd, 0, 0, 0, 0, 0); view(); e = ment(m); if (t > 0) u8.copyWithin(t, p, p + n); i32[e + 2] = h; u32[e + 5] = 1; u32[e + 6] = t; u32[e + 8] = 0; } }
  // Linux cannot see that two addresses in two processes mean the same word, so a wait looks at the word again every few milliseconds.
  function sharedFutex(a, op, v, t) { const cmd = op & 127; sync(true); if (cmd !== 0 && cmd !== 9) return cmd === 1 || cmd === 10 || cmd === 3 || cmd === 4 ? 0 : ENOSYS;
    const q = S() + 640, time = (c) => { K(NR.clock_gettime64, c, q, 0, 0, 0, 0); view(); return Number(dv.getBigInt64(q, true)) * 1000 + dv.getUint32(q + 8, true) / 1e6; }, clk = cmd === 9 && op & 256 ? 0 : 1; view(); let end = t ? Number(dv.getBigInt64(t >>> 0, true)) * 1000 + dv.getUint32((t >>> 0) + 8, true) / 1e6 : Infinity; if (t && cmd === 0) end += time(clk);
    for (let i = 0, ms = 0.5; i < 12; i++) { sync(true); view(); if (Atomics.load(i32, a >> 2) !== (v | 0)) return i ? 0 : -11; const left = t ? end - time(clk) : 100; if (left <= 0) return -110; const w = Math.min(left, ms); view(); dv.setBigInt64(q, 0n, true); dv.setBigInt64(q + 8, BigInt(Math.ceil(w * 1e6)), true); const r = K(NR.clock_nanosleep64, 1, 0, q, 0, 0, 0); if (r === -4) return r; ms = Math.min(8, ms * 2); }
    sync(true); return 0; }   // a wake-up without cause is allowed, and covers a wake that changed nothing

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
  // n longs: the kernel's are 4 bytes, the program's may be 8
  const widen = (from, to, n) => { view(); for (let i = n - 1; i >= 0; i--) { const v = dv.getInt32(from + 4 * i, true); if (L === 4) dv.setInt32(to + 4 * i, v, true); else dv.setBigInt64(to + 8 * i, BigInt(v), true); } };
  const narrow = (from, to, n) => { view(); for (let i = 0; i < n; i++) dv.setInt32(to + 4 * i, L === 4 ? dv.getInt32(from + 4 * i, true) : lo(dv.getBigInt64(from + 8 * i, true)), true); };
  function statfs(nr, a, out) { const t = S(), r = K(nr, a, 88, t, 0, 0, 0); if (r < 0) return r; view(); const g = (o) => dv.getUint32(t + o, true), p = out >>> 0;
    u8.fill(0, p, p + 120); dv.setUint32(p, g(0), true); dv.setUint32(p + 8, g(4), true); for (let i = 0; i < 5; i++) { dv.setUint32(p + 16 + 8 * i, g(8 + 8 * i), true); dv.setUint32(p + 20 + 8 * i, g(12 + 8 * i), true); }
    for (const [to, from] of [[56, 48], [60, 52], [64, 56], [72, 60], [80, 64]]) dv.setUint32(p + to, g(from), true); return 0; }
  // the kernel's siginfo -> the program's (and back, for sigqueue): with a 64-bit long everything after the first three words is 4 bytes further
  function putSiginfo(k, p) { view(); if (L === 4) { u8.copyWithin(p, k, k + 128); return; }
    const g = (o) => dv.getInt32(k + o, true), w = (o, v) => dv.setInt32(p + o, v, true), w8 = (o, v) => dv.setBigInt64(p + o, BigInt(v), true), sig = g(0), code = g(8);
    u8.fill(0, p, p + 128); for (const o of [0, 4, 8]) w(o, g(o));
    if (sig === 29 && code > 0) { w8(16, g(12)); w(24, g(16)); } else { for (let o = 12; o < 28; o += 4) w(o + 4, g(o)); if (sig === 17 && code > 0) { w(28, 0); w8(32, g(24)); w8(40, g(28)); } } }
  function getSiginfo(p, k) { view(); if (L === 4) { u8.copyWithin(k, p, p + 128); return; } u8.copyWithin(k, p, p + 12); u8.copyWithin(k + 12, p + 16, p + 128); u8.fill(0, k + 124, k + 128); }
  function sysinfo(p) { if (L === 4) return K(NR.sysinfo, p, 0, 0, 0, 0, 0); const t = S(), r = K(NR.sysinfo, t, 0, 0, 0, 0, 0); if (r < 0) return r; p >>>= 0; view(); const u = (from, to, n) => { for (let i = 0; i < n; i++) dv.setBigUint64(p + to + 8 * i, BigInt(dv.getUint32(t + from + 4 * i, true)), true); };
    u8.fill(0, p, p + 112); u(0, 0, 10); dv.setUint16(p + 80, dv.getUint16(t + 40, true), true); u(44, 88, 2); dv.setUint32(p + 104, dv.getUint32(t + 52, true), true); return 0; }
  // struct timex: this kernel takes the 64-bit form from everybody; a libc with a 32-bit long passes the old one, where every field is an int
  const TX = [[0, 0], [8, 4], [16, 8], [24, 12], [32, 16], [40, 20], [48, 24], [56, 28], [64, 32], [72, 36], [80, 40], [88, 44], [96, 48], [104, 52], [112, 56], [120, 60], [128, 64], [136, 68], [144, 72], [152, 76], [160, 80]];
  function adjtime(clock, p) { p >>>= 0; if (L === 8) return K(NR.clock_adjtime64, clock, p, 0, 0, 0, 0); const t = S(); view(); u8.fill(0, t, t + 208);
    for (const [k, u] of TX) if (k === 0 || k === 40 || k === 112 || k === 160) dv.setInt32(t + k, dv.getInt32(p + u, true), true); else dv.setBigInt64(t + k, BigInt(dv.getInt32(p + u, true)), true);
    const r = K(NR.clock_adjtime64, clock, t, 0, 0, 0, 0); if (r < 0) return r; view(); for (const [k, u] of TX) dv.setInt32(p + u, dv.getInt32(t + k, true), true); return r; }
  // Messages on sockets: with a 64-bit long the msghdr and every control message header have 4 bytes of padding more, and the time options keep their old numbers.
  const TLS_TOS = 0x54;   // net-router.js: a TCP connection whose SYN carries this TOS is TLS done by the relay
  const SOPT = L === 8 ? { 20: 66, 21: 67, 29: 63, 35: 64, 37: 65 } : {}, SBACK = { 63: 29, 64: 35, 65: 37 }, al = (n) => (n + 3) & ~3, CMAX = 1024;
  const MH = LP ? { iov: 16, iovlen: 24, ctl: 32, len: 40, flags: 48, al: (n) => (n + 7) & ~7 } : { iov: 8, iovlen: 12, ctl: 20, len: 24, flags: 32, al };
  const iov = (v, n) => { if (!LP) return v; v >>>= 0; const t = S() + 6144; view(); for (let i = 0; i < n; i++) { dv.setUint32(t + 8 * i, dv.getUint32(v + 16 * i, true), true); dv.setUint32(t + 8 * i + 4, dv.getUint32(v + 16 * i + 8, true), true); } return t; }, few = (n) => (LP ? Math.min(n, 250) : n);
  function message(p, send) { const m = S() + 4800, c = S() + 5120; view(); p >>>= 0; const g = (o) => dv.getUint32(p + o, true), w = (o, v) => dv.setUint32(m + o, v, true), from = g(MH.ctl), len = g(MH.len); let n = 0;
    if (send) { if (len > CMAX + 64) return -105; for (let q = 0; from && q + 16 <= len;) { const l = dv.getUint32(from + q, true); if (l < 16 || q + l > len) return EINVAL; dv.setUint32(c + n, l - 4, true); u8.copyWithin(c + n + 4, from + q + 8, from + q + l); n += al(l - 4); q += MH.al(l); } } else n = from ? Math.max(0, Math.min(len, CMAX) - 4) : 0;
    w(0, g(0)); w(4, g(LP ? 8 : 4)); w(12, few(g(MH.iovlen))); w(8, iov(g(MH.iov), few(g(MH.iovlen)))); w(16, n ? c : 0); w(20, n); w(24, 0); return m; }
  function sendmsg(fd, p, fl) { if (L === 4) return K(NR.sendmsg, fd, p, fl, 0, 0, 0); const m = message(p, true); return m < 0 ? m : K(NR.sendmsg, fd, m, fl, 0, 0, 0); }
  function recvmsg(fd, p, fl) { if (L === 4) return K(NR.recvmsg, fd, p, fl, 0, 0, 0); const m = message(p, false), r = K(NR.recvmsg, fd, m, fl, 0, 0, 0); if (r < 0) return r; view(); p >>>= 0;
    const g = (o) => dv.getUint32(m + o, true), w = (o, v) => dv.setUint32(p + o, v, true), to = dv.getUint32(p + MH.ctl, true), room = to ? dv.getUint32(p + MH.len, true) : 0, c = S() + 5120, len = g(16) ? g(20) : 0; let n = 0, flags = g(24);
    for (let q = 0; q + 12 <= len;) { const l = dv.getUint32(c + q, true); if (l < 12) break; if (n + l + 4 > room) { flags |= 8; break; } const lev = dv.getUint32(c + q + 4, true), ty = dv.getUint32(c + q + 8, true);
      dv.setUint32(to + n, l + 4, true); dv.setUint32(to + n + 4, 0, true); dv.setUint32(to + n + 8, lev, true); dv.setUint32(to + n + 12, lev === 1 && SBACK[ty] || ty, true); u8.copyWithin(to + n + 16, c + q + 12, c + q + l); n += MH.al(l + 4); q += al(l); }
    w(LP ? 8 : 4, g(4)); w(MH.len, Math.min(n, room)); w(MH.flags, flags); return r; }
  function many(f, fd, v, n, fl, t) { v >>>= 0; let i = 0; const now = () => { const q = S() + 640; K(NR.clock_gettime64, 1, q, 0, 0, 0, 0); view(); return Number(dv.getBigInt64(q, true)) * 1000 + dv.getUint32(q + 8, true) / 1e6; };
    let end = Infinity; if (t) { view(); t >>>= 0; const d = Number(dv.getBigInt64(t, true)) * 1000 + dv.getUint32(t + 8, true) / 1e6; end = now() + d; }
    for (; i < n; i++) { const r = f(fd, v + 40 * i, i && fl & 0x10000 ? (fl | 64) & ~0x10000 : fl & ~0x10000); if (r < 0) return i || r; view(); dv.setUint32(v + 40 * i + 36, r, true); if (end !== Infinity && now() >= end) return i + 1; } return i; }
  function ioctl(fd, c, p) { c >>>= 0; if (L === 8) { if (c === 0x8912 && p) { // SIOCGIFCONF: a list of interfaces, 40 bytes each instead of 32
        p >>>= 0; view(); const len = dv.getUint32(p, true), to = dv.getUint32(p + 4, true), t = S(), max = Math.min(Math.floor(len / 40), 90) * 32; dv.setUint32(t, max, true); dv.setUint32(t + 4, to ? t + 8 : 0, true); const r = K(NR.ioctl, fd, c, t, 0, 0, 0); if (r < 0) return r;
        view(); const n = dv.getUint32(t, true) / 32; if (to) for (let i = 0; i < n; i++) { u8.copyWithin(to + 40 * i, t + 8 + 32 * i, t + 40 + 32 * i); u8.fill(0, to + 40 * i + 32, to + 40 * i + 40); } dv.setUint32(p, 40 * n, true); return r; }
      c = { 0x80086601: 0x80046601, 0x40086602: 0x40046602, 0x80087601: 0x80047601, 0x40087602: 0x40047602 }[c] || c; }   // FS_IOC_*: their number contains the size of a long
    return K(NR.ioctl, fd, c | 0, p | 0, 0, 0, 0); }
  // Paths and files of the adapter's own. /dev/shm is made on first use.
  const own = (s) => { const q = S() + 1536, b = enc.encode(s); view(); u8.set(b, q); u8[q + b.length] = 0; return q; };
  const unnamed = (flags) => { for (const d of ['/dev/shm', '/tmp', '/']) { const r = K(NR.openat, AT_FDCWD, own(d), 0x410002 | 0x8000 | flags /* O_TMPFILE | O_RDWR */, 0o600, 0, 0); if (r >= 0) return r; } return ENOSYS; };
  // ---- System V shared memory: a file per segment, one page of notes and then the data. Words: [0] size, [1] key, [2] attached, [3] creator, [4] last user, [5] attached at, [6] detached at, [7] changed at, [8] mode, [9] uid, [10] gid
  const shmName = (id) => `/dev/shm/.shm-${id}`, shmKey = (k) => `/dev/shm/.shmkey-${k >>> 0}`;
  function shmOpen(id, f) { K(NR.mkdirat, AT_FDCWD, own('/dev/shm'), 0o1777, 0, 0, 0); const fd = K(NR.openat, AT_FDCWD, own(shmName(id)), 0x80002, 0, 0, 0); if (fd < 0) return fd === -2 ? EINVAL : fd; K(NR.flock, fd, 2, 0, 0, 0, 0); const n = S() + 2048;
    K(NR.pread64, fd, n, 64, 0, 0, 0); view(); const r = f(fd, n >> 2); if (r && r.save) K(NR.pwrite64, fd, n, 64, 0, 0, 0); K(NR.flock, fd, 8, 0, 0, 0, 0);   // a mapping keeps a copy of this descriptor, and with it the lock
    K(NR.close, fd, 0, 0, 0, 0, 0); return r && r.save ? r.ret : r; }
  const secs = () => { const q = S() + 640; K(NR.clock_gettime64, 0, q, 0, 0, 0, 0); view(); return dv.getUint32(q, true); };
  function shmget(key, size, fl) { size >>>= 0; K(NR.mkdirat, AT_FDCWD, own('/dev/shm'), 0o1777, 0, 0, 0);
    if (key) { const t = S() + 2048, r = K(NR.readlinkat, AT_FDCWD, own(shmKey(key)), t, 32, 0, 0); if (r > 0) { if ((fl & 0o3000) === 0o3000) return -17; view(); const id = +dec.decode(u8.slice(t, t + r)); return shmOpen(id, (fd, n) => (size > u32[n] ? EINVAL : id)); } if (!(fl & 0o1000)) return -2; }
    if (!size) return EINVAL; const t = secs(), me = K(NR.getpid, 0, 0, 0, 0, 0, 0), uid = K(NR.geteuid, 0, 0, 0, 0, 0, 0), gid = K(NR.getegid, 0, 0, 0, 0, 0, 0);
    for (let id = 1; id < 4096; id++) { const fd = K(NR.openat, AT_FDCWD, own(shmName(id)), 0x800c2, fl & 0o777 | 0o600, 0, 0); if (fd === -17) continue; if (fd < 0) return fd; const n = S() + 2048; view(); u8.fill(0, n, n + 64); u32.set([size, key, 0, me, 0, 0, 0, t, fl & 0o777, uid, gid], n >> 2);
      K(NR.pwrite64, fd, n, 64, 0, 0, 0); K(NR.ftruncate, fd, PG + size, 0, 0, 0, 0); K(NR.close, fd, 0, 0, 0, 0, 0); if (key) { const a = own(String(id)), b = S() + 1792, s = enc.encode(shmKey(key)); view(); u8.set(s, b); u8[b + s.length] = 0; K(NR.symlinkat, a, AT_FDCWD, b, 0, 0, 0); } return id; }
    return -28; }
  function shmat(id, addr, fl) { return shmOpen(id, (fd, n) => { const size = u32[n], p = mmap(addr, size, fl & 0o10000 ? 1 : 3, addr ? 0x11 : 1, fd, PG); if (p < 0) return p; const m = mapAt(p), t = secs(), me = K(NR.getpid, 0, 0, 0, 0, 0, 0); view(); if (m >= 0) u32[ment(m) + 7] = id + 1; u32[n + 2]++; u32[n + 4] = me; u32[n + 5] = t; return { save: 1, ret: p }; }); }
  function shmdt(p) { p >>>= 0; const m = nshared() ? mapAt(p) : -1; if (m < 0) return EINVAL; view(); const e = ment(m), id = u32[e + 7] - 1; if (id < 0 || u32[e] !== p) return EINVAL; munmap(p, u32[e + 1]); const t = secs(); shmOpen(id, (fd, n) => { if (u32[n + 2]) u32[n + 2]--; u32[n + 6] = t; return { save: 1, ret: 0 }; }); return 0; }
  function shmctl(id, cmd, p) { cmd &= ~0x100; p >>>= 0;
    if (cmd === 0) { const k = shmOpen(id, (fd, n) => ({ ret: u32[n + 1], save: 1 })); if (k < 0 && k > -4096) return k; K(NR.unlinkat, AT_FDCWD, own(shmName(id)), 0, 0, 0, 0); if (k) K(NR.unlinkat, AT_FDCWD, own(shmKey(k)), 0, 0, 0, 0); return 0; }
    if (cmd === 1) return shmOpen(id, (fd, n) => { u32[n + 9] = dv.getUint32(p + 4, true); u32[n + 10] = dv.getUint32(p + 8, true); u32[n + 8] = dv.getUint32(p + 20, true) & 0o777; return { save: 1, ret: 0 }; });
    if (cmd !== 2) return cmd === 11 || cmd === 12 ? 0 : cmd === 3 || cmd === 14 ? 0 : EINVAL;
    return shmOpen(id, (fd, n) => { const w = (o, v) => dv.setUint32(p + o, v, true), [seg, at, cp, na, full] = L === 4 ? [36, 40, 64, 72, 88] : [48, 56, 80, 88, 112]; u8.fill(0, p, p + full);
      w(0, u32[n + 1]); w(4, u32[n + 9]); w(8, u32[n + 10]); w(12, u32[n + 9]); w(16, u32[n + 10]); w(20, u32[n + 8]); w(seg, u32[n]); w(at, u32[n + 5]); w(at + 8, u32[n + 6]); w(at + 16, u32[n + 7]); w(cp, u32[n + 3]); w(cp + 4, u32[n + 4]); w(na, u32[n + 2]); return 0; }); }
  // msgctl / semctl: Linux (32-bit) fills ipc64 structs with each time in two halves and a short seq; walios's libc has 64-bit times and longs of L bytes.
  function ipcctl(nr, sem, id, num, cmd, p) { const c = cmd & ~0x100, set = c === 1, stat = c === 2 || (sem ? c === 18 || c === 20 : c === 11 || c === 13); p = lo(p);
    if (!p || !(set || stat)) return sem ? K(nr, id, num, cmd, p, 0, 0) : K(nr, id, cmd, p, 0, 0, 0);
    const t = S(), T = L === 4 ? 40 : 48, k = (a) => dv.getUint32(t + a, true), ut = (a, l, h) => dv.setBigInt64(p + a, BigInt(l) + (BigInt(h | 0) << 32n), true), ul = (a, v) => (L === 4 ? dv.setUint32(p + a, v, true) : dv.setBigUint64(p + a, BigInt(v), true));
    view(); u8.fill(0, t, t + 96); if (set) { u8.copyWithin(t, p, p + 24); if (!sem) dv.setUint32(t + 68, L === 4 ? dv.getUint32(p + T + 32, true) : dv.getUint32(p + T + 40, true), true); }
    const r = sem ? K(nr, id, num, cmd, t, 0, 0) : K(nr, id, cmd, t, 0, 0, 0); if (r < 0 || set) return r; view(); u8.copyWithin(p, t, t + 24); dv.setInt32(p + 24, dv.getUint16(t + 24, true), true);
    ut(T, k(36), k(40)); ut(T + 8, k(44), k(48)); if (sem) { dv.setUint16(p + T + 16, k(52), true); return r; }
    ut(T + 16, k(52), k(56)); ul(T + 24, k(60)); ul(T + 24 + L, k(64)); ul(T + 24 + 2 * L, k(68)); dv.setInt32(p + T + 24 + 3 * L, k(72), true); dv.setInt32(p + T + 28 + 3 * L, k(76), true); return r; }
  // walios's libc calls SIG_IGN -2, because a function pointer is a number in a table and 1 is a real one. For Linux SIG_IGN is 1, so function 1 gets
  // another number there; the call of a handler turns it back (handlerOf, used by patch-host.mjs).
  const FIRST = 0x7fffff01, toLinux = (h) => (h === 0xfffffffe ? 1 : h === 1 ? FIRST : h), fromLinux = (h) => (h === 1 ? 0xfffffffe : h === FIRST ? 1 : h), handlerOf = (h) => (h >>> 0 === FIRST ? 1 : h >>> 0);
  function sigaction(sig, act, old) {
    const t = S(), o = t + 64; view();
    if (act) { act >>>= 0; let fl = dv.getUint32(act + SA[0], true); if (sig === 33) fl &= ~0x10000000;   // the cancel signal must end a waiting call, see handler()
     
      dv.setUint32(t, toLinux(dv.getUint32(act, true)), true); dv.setUint32(t + 4, fl, true); dv.setUint32(t + 8, 0, true);
      dv.setUint32(t + 12, dv.getUint32(act + SA[1], true), true); dv.setUint32(t + 16, dv.getUint32(act + SA[1] + 4, true), true); }
    const r = K(NR.rt_sigaction, sig, act ? t : 0, old ? o : 0, 8, 0, 0); if (r < 0) return r;
    if (old) { old >>>= 0; view(); if (LP) u8.fill(0, old, old + 32); dv.setUint32(old, fromLinux(dv.getUint32(o, true)), true); dv.setUint32(old + SA[0], dv.getUint32(o + 4, true), true);
      if (!LP) dv.setBigInt64(old + 8, 0n, true); dv.setUint32(old + SA[1], dv.getUint32(o + 12, true), true); dv.setUint32(old + SA[1] + 4, dv.getUint32(o + 16, true), true); }
    return r;
  }
  // long[2] {s, us or ns} -> a 64-bit timespec in scratch
  const long = (p, i) => (view(), L === 4 ? dv.getInt32(p + 4 * i, true) : Number(dv.getBigInt64(p + 8 * i, true)));
  const ts = (p, mul) => { if (!p) return 0; p >>>= 0; const t = S() + 512; let s = long(p, 0), x = long(p, 1); if (mul > 1 && x >= 1e6) { s += Math.floor(x / 1e6); x %= 1e6; } dv.setBigInt64(t, BigInt(s), true); dv.setBigInt64(t + 8, BigInt(x * mul), true); return t; };
  const lo = (v) => Number(BigInt.asUintN(32, BigInt(v))), hi = (v) => Number(BigInt.asIntN(32, BigInt(v) >> 32n));
  function epollWait(ep, ev, max, tmo, mask) {       // x86-64 packs epoll_event (12 bytes), Linux elsewhere uses 16
    const room = Math.min(max, 200), t = S(), r = K(NR.epoll_pwait, ep, t, room, tmo, mask || 0, 8); if (r <= 0) return r; view(); ev >>>= 0;
    for (let i = 0; i < r; i++) { dv.setUint32(ev + 12 * i, dv.getUint32(t + 16 * i, true), true); for (let k = 0; k < 8; k++) u8[ev + 12 * i + 4 + k] = u8[t + 16 * i + 8 + k]; } return r; }

  const AS = LP ? [0, 8, 16] : [0, 4, 8], SA = LP ? [8, 24] : [4, 16];   // stack_t; sigaction: flags, mask
  // ---- the X display, as walios has it (x11-session.js, x11-fbuf.js)
  // (Bytes are copied with slice() before decoding: TextDecoder takes no view of shared memory.)
  // Xvfb's framebuffer (-fbdir /tmp): its shared mapping of /tmp/Xvfb_screen0 is marked in the pool, so the page reads the pixels where Xvfb draws them.
  function display(fd, p, len) { const t = S() + 1024, q = enc.encode('/proc/self/fd/' + fd + '\0'); view(); u8.set(q, t); const n = K1(NR.readlinkat, AT_FDCWD, t, t + 64, 200, 0, 0); if (n <= 0) return; view();
    if (!/^\/tmp\/Xvfb_screen\d+$/.test(dec.decode(u8.slice(t + 64, t + 64 + n)))) return; const c = blk.pool.c, o = blk.pool.f(blk.id, 11); c[o + 1] = len; Atomics.store(c, o, p);
    // Its 4 MB is under the 4 MB of 'large' maps, so it was synced (4 MB compared, the file statted and read back) at every read, write and poll of
    // Xvfb: 7 s of Xvfb's time while XFCE started (notes/launch.md). The page's picture needs those syncs (it is right only with them), so this map
    // is synced at most every FBMS (33) ms, and a wait of Xvfb's is cut short so that the last change is synced too (WAITARG).
    const m = mapAt(p); if (m >= 0) { view(); u32[ment(m) + 10] = 1; fbLen = len; } }
  // A server started on its first client, as walios's kernel does it ("autostart"). $PENGUIN_AUTOSTART lists the addresses: "need=addr,addr;..." with addr a port
  // on 127.0.0.1 or a Unix socket's path ('@' for an abstract one). A connect() to one of them that finds nobody while `need` is installed asks the starter in
  // Linux (it reads the fifo /run/autostart) and tries again every 100 ms for up to 30 s. Anything else, or no starter: the error at once.
  // $PENGUIN_AUTOSTART: from the environment the program started with, as the adapter holds it; else /proc/self/environ. Not loadArgs(): asking the
  // kernel for the arguments late in a program's life killed xfce4-panel.
  function autostartEnv() { if (envBytes) return dec.decode(envBytes).split('\0').find((e) => e.startsWith('PENGUIN_AUTOSTART=')) || null; const t = S() + 1024; let b = enc.encode('/proc/self/environ\0'); view(); u8.set(b, t); const f = K(NR.openat, AT_FDCWD, t, 0x80000 /* O_RDONLY | O_CLOEXEC */, 0, 0, 0); if (f < 0) return null;
    const parts = []; for (let i = 0; i < 64; i++) { const k = K(NR.read, f, t, 2048, 0, 0, 0); if (k <= 0) break; view(); parts.push(u8.slice(t, t + k)); } K(NR.close, f, 0, 0, 0, 0, 0);
    b = new Uint8Array(parts.reduce((x, p) => x + p.length, 0)); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; }
    return dec.decode(b).split('\0').find((e) => e.startsWith('PENGUIN_AUTOSTART=')) || null; }
  function connect(fd, a, n) {
    const r = K(NR.connect, fd, a, n, 0, 0, 0); if (r !== -111 && r !== -2) return r; a >>>= 0; view();
    const fam = dv.getUint16(a, true); let key = null;
    if (fam === 1 && n > 2) { const b = u8.slice(a + 2, a + n); key = b[0] === 0 ? '@' + dec.decode(b.subarray(1)).replace(/\0+$/, '') : dec.decode(b.subarray(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0))); }
    else if (fam === 2 && u8[a + 4] === 127) key = String((u8[a + 2] << 8) | u8[a + 3]);
    if (!key) return r; const env = autostartEnv(); if (!env) return r;
    const entry = env.slice(18).split(';').map((x) => x.split('=')).find(([, l]) => (l || '').split(',').includes(key)); if (!entry) return r;
    const t = S() + 1024, put = (x) => { const b = enc.encode(x + '\0'); view(); u8.set(b, t); return t; };
    if (entry[0] && !['/usr/bin/', '/bin/', '/usr/local/bin/'].some((d) => K(NR.faccessat, AT_FDCWD, put(d + entry[0]), 1, 0, 0, 0) === 0)) return r;
    const f = K(NR.openat, AT_FDCWD, put('/run/autostart'), 0x80801 /* O_WRONLY | O_NONBLOCK | O_CLOEXEC */, 0, 0, 0); if (f < 0) return r;
    const line = enc.encode(key + ' ' + K(NR.getpid, 0, 0, 0, 0, 0, 0) + '\n'); /* + the pid: the server starts in this process's mount namespace (its packages, its /tmp) */ view(); u8.set(line, t); K(NR.write, f, t, line.length, 0, 0, 0); K(NR.close, f, 0, 0, 0, 0, 0);
    // An abstract socket the server may not offer (this Xvfb listens on the file only): once the entry's file is there, the client goes on to it.
    const file = key[0] === '@' && entry[1].split(',').includes(key.slice(1)) ? key.slice(1) : '';
    for (let i = 0; i < 300; i++) { view(); dv.setBigInt64(t, 0n, true); dv.setBigInt64(t + 8, 100000000n, true); if (K(NR.clock_nanosleep64, 1, 0, t, 0, 0, 0) === -4) return -4;
      const again = K(NR.connect, fd, a, n, 0, 0, 0); if (again !== r) return again; if (file && K(NR.faccessat, AT_FDCWD, put(file), 0, 0, 0, 0) === 0) return r; }
    return r;
  }
  const D = AT_FDCWD, sys = {
    connect,
    open: (p, f, m) => K(NR.openat, D, p, f | 0x8000, m, 0, 0), openat: (d, p, f, m) => K(NR.openat, d, p, f | 0x8000 /* O_LARGEFILE */, m, 0, 0), stat: (p, o) => stat(D, p, 0, o), lstat: (p, o) => stat(D, p, 0x100, o),
    fstat: (fd, o) => stat(fd, empty(), 0x1000, o), newfstatat: (d, p, o, f) => stat(d, p, f, o),
    access: (p, m) => K(NR.faccessat, D, p, m, 0, 0, 0), chmod: (p, m) => K(NR.fchmodat, D, p, m, 0, 0, 0),
    chown: (p, u, g) => K(NR.fchownat, D, p, u, g, 0, 0), lchown: (p, u, g) => K(NR.fchownat, D, p, u, g, 0x100, 0),
    link: (a, b) => K(NR.linkat, D, a, D, b, 0, 0), unlink: (p) => K(NR.unlinkat, D, p, 0, 0, 0, 0), rmdir: (p) => K(NR.unlinkat, D, p, 0x200, 0, 0, 0),
    mkdir: (p, m) => K(NR.mkdirat, D, p, m, 0, 0, 0), mknod: (p, m, d) => K(NR.mknodat, D, p, m, lo(d), 0, 0), mknodat: (f, p, m, d) => K(NR.mknodat, f, p, m, lo(d), 0, 0),
    rename: (a, b) => K(NR.renameat2, D, a, D, b, 0, 0), renameat: (d, a, e, b) => K(NR.renameat2, d, a, e, b, 0, 0),
    symlink: (a, b) => K(NR.symlinkat, a, D, b, 0, 0, 0), readlink: (p, b, n) => K(NR.readlinkat, D, p, b, n, 0, 0),
    dup2: (a, b) => (a === b ? (K(NR.fcntl, a, 1, 0, 0, 0, 0) < 0 ? EBADF : b) : K(NR.dup3, a, b, 0, 0, 0, 0)), pipe: (p) => K(NR.pipe2, p, 0, 0, 0, 0, 0),
    lseek: (fd, off, wh) => { const t = S(), r = K(NR.llseek, fd, hi(off), lo(off), t, wh, 0); if (r < 0) return r; view(); return dv.getBigInt64(t, true); },
    pread64: (fd, b, n, o) => K(NR.pread64, fd, b, n, lo(o), hi(o), 0), pwrite64: (fd, b, n, o) => K(NR.pwrite64, fd, b, n, lo(o), hi(o), 0),
    preadv: (fd, v, n, o, h) => K(NR.preadv, fd, iov(v, few(n)), few(n), lo(o), lo(h), 0), pwritev: (fd, v, n, o, h) => K(NR.pwritev, fd, iov(v, few(n)), few(n), lo(o), lo(h), 0),
    preadv2: (fd, v, n, o, h, f) => K(NR.preadv2, fd, v, n, lo(o), lo(h), f), pwritev2: (fd, v, n, o, h, f) => K(NR.pwritev2, fd, v, n, lo(o), lo(h), f),
    truncate: (p, n) => K(NR.truncate, p, lo(n), hi(n), 0, 0, 0), ftruncate: (fd, n) => K(NR.ftruncate, fd, lo(n), hi(n), 0, 0, 0),
    fallocate: (fd, m, o, n) => K(NR.fallocate, fd, m, lo(o), hi(o), lo(n), hi(n)),
    fcntl: (fd, c, a) => K(NR.fcntl, fd, c === 5 ? 12 : c === 6 ? 13 : c === 7 ? 14 : c, Number(BigInt.asIntN(32, BigInt(a))), 0, 0, 0),
    statfs: (p, o) => statfs(NR.statfs64, p, o), fstatfs: (fd, o) => statfs(NR.fstatfs64, fd, o),
    brk: (n) => { if (blk && n === -1) return tick(); if (blk && n < 0) return blk.grow(n & 0x7fffffff); S(); view(); const c = (ctl >> 2) + 2; return u32[c] || (u32[c] = size() > 0x7fffffff ? 0x7ffff000 : size()); }, mmap, munmap, mremap, mprotect, madvise: () => 0, msync: (p, n) => { if (nshared()) sync(true); return 0; },
    rt_sigaction: sigaction, rt_sigreturn: () => 0,
    nanosleep: (a, b) => K(NR.clock_nanosleep64, 1, 0, a, b, 0, 0), clock_nanosleep: (c, f, a, b) => K(NR.clock_nanosleep64, c, f, a, b, 0, 0),
    clock_gettime: (c, p) => K(NR.clock_gettime64, c, p, 0, 0, 0, 0), clock_getres: (c, p) => K(NR.clock_getres64, c, p, 0, 0, 0, 0), clock_settime: (c, p) => K(NR.clock_settime64, c, p, 0, 0, 0, 0),
    gettimeofday: (p) => { const t = S(), r = K(NR.clock_gettime64, 0, t, 0, 0, 0, 0); if (r < 0 || !p) return r; view(); p >>>= 0; dv.setBigInt64(p, dv.getBigInt64(t, true), true); dv.setBigInt64(p + 8, BigInt(Math.floor(dv.getUint32(t + 8, true) / 1000)), true); return 0; },
    time: (p) => { const t = S(); K(NR.clock_gettime64, 0, t, 0, 0, 0, 0); view(); const s = dv.getBigInt64(t, true); if (p) dv.setBigInt64(p >>> 0, s, true); return s; },
    poll: (p, n, ms) => { let t = 0; if (ms >= 0) { t = S() + 512; view(); dv.setBigInt64(t, BigInt(Math.floor(ms / 1000)), true); dv.setBigInt64(t + 8, BigInt((ms % 1000) * 1000000), true); } return K(NR.ppoll64, p, Number(n), t, 0, 0, 0); },
    ppoll: (p, n, t, m) => K(NR.ppoll64, p, Number(n), ts(t, 1), m, 8, 0),
    select: (n, r, w, e, t) => K(NR.pselect6_64, n, r, w, e, ts(t, 1000), 0),
    pselect6: (n, r, w, e, t, m) => { const q = ts(t, 1); let k = 0; if (m) { k = S() + 544; view(); dv.setUint32(k, dv.getUint32(m >>> 0, true), true); dv.setUint32(k + 4, 8, true); } return K(NR.pselect6_64, n, r, w, e, q, k); },
    utimensat: (d, p, t, f) => K(NR.utimensat64, d, p, t, f, 0, 0), futex: (a, op, v, t, b, c) => (!(op & PRIV) && nshared() && mapAt(a >>> 0) >= 0 ? sharedFutex(a >>> 0, op, v, t) : K(NR.futex64, a, op, v, t, b, c)),
    epoll_create: () => K(NR.epoll_create1, 0, 0, 0, 0, 0, 0), eventfd: (n) => K(NR.eventfd2, n, 0, 0, 0, 0, 0), inotify_init: () => K(NR.inotify_init1, 0, 0, 0, 0, 0, 0),
    epoll_ctl: (ep, op, fd, ev) => { const t = S(); if (ev) { view(); ev >>>= 0; dv.setUint32(t, dv.getUint32(ev, true), true); for (let k = 0; k < 8; k++) u8[t + 8 + k] = u8[ev + 4 + k]; } return K(NR.epoll_ctl, ep, op, fd, ev ? t : 0, 0, 0); },
    epoll_wait: (ep, ev, n, t) => epollWait(ep, ev, n, t, 0), epoll_pwait: epollWait,
    timerfd_settime: (a, b, c, d) => K(NR.timerfd_settime64, a, b, c, d, 0, 0), timerfd_gettime: (a, b) => K(NR.timerfd_gettime64, a, b, 0, 0, 0, 0),
    getrlimit: (r, p) => { if (L === 8) return K(NR.prlimit64, 0, r, 0, p, 0, 0); const t = S(), x = K(NR.prlimit64, 0, r, 0, t, 0, 0); if (x < 0) return x; view(); for (const i of [0, 1]) dv.setUint32((p >>> 0) + 4 * i, dv.getUint32(t + 8 * i + 4, true) ? 0xffffffff : dv.getUint32(t + 8 * i, true), true); return 0; },
    setrlimit: (r, p) => { if (L === 8) return K(NR.prlimit64, 0, r, p, 0, 0, 0); const t = S(); view(); for (const i of [0, 1]) { const v = dv.getUint32((p >>> 0) + 4 * i, true); dv.setUint32(t + 8 * i, v, true); dv.setUint32(t + 8 * i + 4, v === 0xffffffff ? v : 0, true); } return K(NR.prlimit64, 0, r, t, 0, 0, 0); },
    exit_group: (c) => { if (nshared()) { sync(true); if (!win) for (let m = 0; m < MMAX; m++) { const e = ment(m); if (u32[e + 1] && u32[e + 7]) shmdt(u32[e]); } } return K(NR.exit_group, c, 0, 0, 0, 0, 0); },
    exit: (c) => { if (nshared()) sync(true); if (threadPage && !win) { const p = scratch; scratch = 0; threadPage = false; release(p, PAGE); } return K(NR.exit, c, 0, 0, 0, 0, 0); },
    wait4: (p, s, o, u) => { const t = u ? S() : 0, r = K(NR.wait4, p, s, o, t, 0, 0); if (r > 0 && u) widen(t, u >>> 0, 18); return r; },
    getrusage: (w, u) => { const t = S(), r = K(NR.getrusage, w, t, 0, 0, 0, 0); if (r >= 0) widen(t, u >>> 0, 18); return r; },
    waitid: (w, id, i, o, u) => { const t = S(), r = K(NR.waitid, w, id, i ? t + 128 : 0, o, u ? t : 0, 0); if (r < 0) return r; if (i) putSiginfo(t + 128, i >>> 0); if (u) widen(t, u >>> 0, 18); return r; },
    times: (p) => { const t = S(), r = K(NR.times, p ? t : 0, 0, 0, 0, 0, 0); if (p) widen(t, p >>> 0, 4); return r & 0x7fffffff; }, sysinfo,
    getitimer: (w, p) => { const t = S(), r = K(NR.getitimer, w, t, 0, 0, 0, 0); if (r >= 0) widen(t, p >>> 0, 4); return r; },
    setitimer: (w, p, o) => { const t = S(); if (p) narrow(p >>> 0, t, 4); const r = K(NR.setitimer, w, p ? t : 0, o ? t + 32 : 0, 0, 0, 0); if (r >= 0 && o) widen(t + 32, o >>> 0, 4); return r; },
    rt_sigtimedwait: (m, i, t) => { const k = S() + 128, r = K(NR.rt_sigtimedwait64, m, i ? k : 0, t, 8, 0, 0); if (r > 0 && i) putSiginfo(k, i >>> 0); return r; },
    rt_sigqueueinfo: (p, s, i) => { const k = S(); getSiginfo(i >>> 0, k); return K(NR.rt_sigqueueinfo, p, s, k, 0, 0, 0); }, rt_tgsigqueueinfo: (g, p, s, i) => { const k = S(); getSiginfo(i >>> 0, k); return K(NR.rt_tgsigqueueinfo, g, p, s, k, 0, 0); },
    // The mask is remembered, for a handler that leaves with siglongjmp (handler() below).
    rt_sigprocmask: (how, set, old, n) => { let a = null; if (set) { view(); set >>>= 0; a = [dv.getUint32(set, true), dv.getUint32(set + 4, true)]; } const now = (was) => [0, 1].map((i) => (how === 0 ? was[i] | a[i] : how === 1 ? was[i] & ~a[i] : a[i]));
      if (win) return K(NR.rt_sigprocmask, how, set || 0, old || 0, n, 0, 0); const before = mask; if (a && (mask || how === 2)) mask = now(mask || a);   // before the call: a signal that it lets in runs its handler inside it
      const o = old ? old >>> 0 : S() + 600, r = K(NR.rt_sigprocmask, how, set || 0, o, n, 0, 0); if (r < 0) { mask = before; return r; } if (!mask) { view(); const was = [dv.getUint32(o, true), dv.getUint32(o + 4, true)]; mask = a ? now(was) : was; } return r; },
    // Handlers run on the normal stack here: nothing in wasm overflows into a guard page. The answer is remembered, as programs check it.
    sigaltstack: (n, o) => { view(); const was = alt; if (n) { n >>>= 0; const f = dv.getInt32(n + AS[1], true), z = dv.getUint32(n + AS[2], true); if (f & ~0x80000002) return EINVAL; if (!(f & 2) && z < 2048) return ENOMEM; alt = f & 2 ? [0, 2, 0] : [dv.getUint32(n, true), 0, z]; } if (o) for (let i = 0; i < 3; i++) dv.setUint32((o >>> 0) + AS[i], was[i], true); return 0; },
    signalfd: (fd, m, n) => K(NR.signalfd4, fd, m, n, 0, 0, 0), membarrier: (c) => (c ? EINVAL : 0),   // none of its commands; wasm's atomics order everything
    memfd_create: (n, f) => { if (f & ~0x1f) return EINVAL; const r = K(NR.memfd_create, n, f, 0, 0, 0, 0); return r === ENOSYS ? unnamed(f & 1 ? 0x80000 : 0) : r; },
    timer_settime: (t, f, n, o) => K(NR.timer_settime64, t, f, n, o, 0, 0), timer_gettime: (t, o) => K(NR.timer_gettime64, t, o, 0, 0, 0, 0), sched_rr_get_interval: (p, t) => K(NR.sched_rr_get_interval64, p, t, 0, 0, 0, 0),
    sendmsg, recvmsg, sendmmsg: (fd, v, n, fl) => (L === 4 ? K(NR.sendmmsg, fd, v, n, fl, 0, 0) : many(sendmsg, fd, v, n, fl, 0)), recvmmsg: (fd, v, n, fl, t) => (L === 4 ? K(NR.recvmmsg64, fd, v, n, fl, t, 0) : many(recvmsg, fd, v, n, fl, t)),
    // walios's private level 0x5457 ('WT'): its relay does this connection's TLS. Linux carries that as the connection's TOS (TLS_TOS), which the router reads off the SYN.
    setsockopt: (fd, l, o, p, n) => { if (l === 0x5457) { const t = S(); view(); dv.setInt32(t, TLS_TOS, true); return K(NR.setsockopt, fd, 0 /* IPPROTO_IP */, 1 /* IP_TOS */, t, 4, 0); } return K(NR.setsockopt, fd, l, l === 1 && SOPT[o] || o, p, n, 0); }, getsockopt: (fd, l, o, p, n) => K(NR.getsockopt, fd, l, l === 1 && SOPT[o] || o, p, n, 0), ioctl,
    futimesat: (d, p, v) => { let t = 0; if (v) { t = S(); view(); v >>>= 0; for (const i of [0, 16]) { dv.setBigInt64(t + i, dv.getBigInt64(v + i, true), true); dv.setBigInt64(t + i + 8, BigInt(dv.getInt32(v + i + 8, true) * 1000), true); } } return K(NR.utimensat64, d, p, t, 0, 0, 0); }, utimes: (p, v) => sys.futimesat(D, p, v),
    utime: (p, v) => { let t = 0; if (v) { t = S(); view(); v >>>= 0; for (const i of [0, 1]) { dv.setBigInt64(t + 16 * i, dv.getBigInt64(v + 8 * i, true), true); dv.setBigInt64(t + 16 * i + 8, 0n, true); } } return K(NR.utimensat64, D, p, t, 0, 0, 0); },
    readv: (fd, v, n) => K(NR.readv, fd, iov(v, few(n)), few(n), 0, 0, 0), writev: (fd, v, n) => K(NR.writev, fd, iov(v, few(n)), few(n), 0, 0, 0),
    execve: (p, a, e) => { const x = execPrep(p, a, e); if (x) { const r = K(NR.execve, x[0], x[1], x[2], 0, 0, 0); if (x[3]) release(x[3], x[4]); return r; } if (!LP) return K(NR.execve, p, a, e, 0, 0, 0); const list = (q) => { if (!q) return 0; q >>>= 0; view(); let n = 0; while (dv.getUint32(q + 8 * n, true)) n++; const t = alloc(4 * n + 4); if (t < 0) return 0; view(); for (let i = 0; i < n; i++) dv.setUint32(t + 4 * i, dv.getUint32(q + 8 * i, true), true); return t; }; return K(NR.execve, p, list(a), list(e), 0, 0, 0); },
    adjtimex: (p) => adjtime(0, p), clock_adjtime: adjtime,
    mq_open: (n, f, m, a) => { const t = a ? S() : 0; if (a) narrow(a >>> 0, t, 4); return K(NR.mq_open, n, f, m, t, 0, 0); }, mq_getsetattr: (q, n, o) => { const t = S(); if (n) narrow(n >>> 0, t, 4); const r = K(NR.mq_getsetattr, q, n ? t : 0, o ? t + 64 : 0, 0, 0, 0); if (r >= 0 && o) widen(t + 64, o >>> 0, 4); return r; },
    mq_timedsend: (q, p, n, i, t) => K(NR.mq_timedsend64, q, p, n, i, t, 0), mq_timedreceive: (q, p, n, i, t) => K(NR.mq_timedreceive64, q, p, n, i, t, 0),
    msgctl: (id, c, p) => ipcctl(NR.msgctl, 0, id, 0, c, p), semctl: (id, n, c, p) => ipcctl(NR.semctl, 1, id, n, c, p),
    shmget, shmat, shmdt, shmctl, semtimedop: (s, o, n, t) => K(NR.semtimedop64, s, o, n, t, 0, 0),
    sync_file_range: (fd, o, n, f) => K(NR.sync_file_range, fd, lo(o), hi(o), lo(n), hi(n), f), readahead: (fd, o, n) => K(NR.readahead, fd, lo(o), hi(o), n, 0, 0), fadvise: (fd, o, n, a) => { const r = K(NR.fadvise64, fd, lo(o), hi(o), lo(n), hi(n), a); return r === ENOSYS ? 0 : r; },
    vmsplice: (fd, v, n) => { const r = K(NR.writev, fd, v, n, 0, 0, 0); return r === EBADF ? K(NR.readv, fd, v, n, 0, 0, 0) : r; },   // Linux cannot borrow a wasm program's pages: copied
    mlock: () => 0, munlock: () => 0, mlock2: () => 0, mlockall: () => 0, munlockall: () => 0,   // all memory stays in place here
    mincore: (p, n, v) => { view(); if (p % PG) return EINVAL; if ((p >>> 0) + (n >>> 0) > size()) return ENOMEM; u8.fill(1, v >>> 0, (v >>> 0) + up(n) / PG); return 0; },

    getpgrp: () => K(NR.getpgid, 0, 0, 0, 0, 0, 0), pause: () => K(NR.ppoll64, 0, 0, 0, 0, 0, 0),
    prctl: (o, a, b, c, d) => K(NR.prctl, o, lo(a), lo(b), lo(c), lo(d), 0),
    fork: () => {
      if (state === 'rewinding') { inst.exports.asyncify_stop_rewind(); state = 'none'; return forkRet; }
      if (!inst.exports.asyncify_start_unwind || forkMacro) return vforkBegin();
      S(); if (!abuf) abuf = alloc(ASYNC_PAGES * PAGE); if (abuf < 0) { abuf = 0; return ENOMEM; } if (nshared()) { sync(true); backAnon(); }
      // header for the child, whose adapter starts empty: stack pointer, tls base, scratch page
      view(); const h = abuf >> 2, e = inst.exports;
      u32[h] = e.__stack_pointer ? e.__stack_pointer.value : 0; u32[h + 1] = e.__tls_base ? e.__tls_base.value : 0; u32[h + 2] = scratch; u32[h + 3] = ctl;
      u32[h + 6] = thr ? 1 : 0; u32[h + 7] = thr ? thr.tid : 0; u32[h + 8] = thr ? thr.a : 0;   // forked from a thread: the child replays that thread's entry
      u32[h + 4] = abuf + 64; u32[h + 5] = abuf + ASYNC_PAGES * PAGE;
      e.asyncify_start_unwind(abuf + 16); state = 'unwinding'; return 0;
    },
  };
  sys.vfork = sys.fork;
  // A NULL path is EFAULT on Linux (page 0 is never mapped); here address 0 is readable memory of the program, so the kernel read an empty
  // name and said ENOENT (pjdfstest chmod/10, link/17, open/21 ...). Argument positions of the path pointers; *at calls that may take an
  // empty path with AT_EMPTY_PATH (newfstatat, fchownat, linkat, statx, utimensat) are left alone.
  const PATHS = { open: [0], openat: [1], creat: [0], stat: [0], lstat: [0], access: [0], faccessat: [1], faccessat2: [1], chmod: [0], fchmodat: [1],
    chown: [0], lchown: [0], link: [0, 1], unlink: [0], unlinkat: [1], rmdir: [0], mkdir: [0], mkdirat: [1], mknod: [0], mknodat: [1], rename: [0, 1],
    renameat: [1, 3], renameat2: [1, 3], symlink: [0, 1], symlinkat: [0, 2], readlink: [0], readlinkat: [1], truncate: [0], chdir: [0], chroot: [0] };
  // A loop check found its word set: any system call lets Linux deliver signals, run timers and switch to another program.
  let ready = false; const tick = () => { blk.ticked(); if (ready && state === 'none' && !win) K1(NR.getpid, 0, 0, 0, 0, 0, 0); return 0; };

  // ---- fork for programs without Asyncify (Python). Their libc runs the child branch in the parent
  // and expects CHILD_DONE once it execs or exits. Here a real Linux child is made that shares this
  // memory and only waits for work: every system call of the child branch is carried out by it.
  // Page: [0] state: 2 asked, 1 answered, 0 the child has left this memory (Linux clears it at exec or exit); [1] a request is ready; [2..8] call; [9] result
  const CHILD_DONE = 0x7e57; let vpage = 0, vpid = 0, stackTop = 0, saved = null;
  const words = () => { view(); return new Int32Array(buf, (blk ? blk.base : 0) + vpage, 16); };
  function childCall(...a) {
    const w = words(); for (let i = 0; i < 7; i++) w[2 + i] = a[i] | 0;
    Atomics.store(w, 0, 2); Atomics.store(w, 1, 1); K1(NR.futex64, vpage + 4, 1 | PRIV, 1, 0, 0, 0);
    while (Atomics.load(words(), 0) === 2) K1(NR.futex64, vpage, 0, 2, 0, 0, 0);   // not private: Linux's own wake at exec is not
    const r = words(); if (Atomics.load(r, 0) === 1) return r[9];
    win = null; if (saved) { view(); u8.set(saved[1], saved[0]); saved = null; } return CHILD_DONE;
  }
  let outer = 0; function vforkBegin() {
    if (win || outer) return -11; S(); if (nshared()) { sync(true); backAnon(); } if (!vpage) { vpage = alloc(2 * PAGE); if (vpage < 0) { vpage = 0; return ENOMEM; } }
    words().fill(0); words()[10] = ctl; const sp = inst.exports.__stack_pointer?.value >>> 0;
    if (stackTop && sp < stackTop && stackTop - sp < 1 << 24) { view(); saved = [sp, u8.slice(sp, stackTop)]; }   // the parent gets its own stack back, as after a real fork
    const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0); if (pid < 0) { saved = null; return pid; }
    vpid = pid; win = childCall; return pid;
  }
  function vforkChild(at) { if (blk) blk.acquire(); vpage = at; ctl = words()[10]; const e = inst.exports; if (e.__stack_pointer) e.__stack_pointer.value = at + 2 * PAGE - 16;
    K1(NR.set_tid_address, at, 0, 0, 0, 0, 0);
    for (;;) { while (Atomics.load(words(), 1) === 0) K1(NR.futex64, at + 4, 0 | PRIV, 0, 0, 0, 0); let w = words(); Atomics.store(w, 1, 0);
      const r = K1(w[2], w[3], w[4], w[5], w[6], w[7], w[8]); w = words(); w[9] = r; Atomics.store(w, 0, 1); K1(NR.futex64, at, 1, 1, 0, 0, 0); } }
  // ---- exec of walios's packages (notes/pkg-host.md). Linux runs only what is a file, so: a '#!wali-manifest' stub in /bin becomes
  // /.walios/run/<name> (argv unchanged); a '#!' script whose interpreter is a stub the same; /proc/self/exe for a package added under an
  // applet's name (busybox re-execs its applets that way); an x86-64 ELF runs through blink as walios's x86ExecRewrite does.
  // Returns null (exec as asked) or [path, argv, envp, scratch, its size] with 4-byte pointer arrays.
  const RUN = '/.walios/run/', STUB = '#!wali-manifest', X86 = '/opt/x86_64';
  function execPrep(pathP, argvP, envP) {
    const path = cstr(pathP); if (!path) return null;
    const t = alloc(8192); if (t < 0) return null;
    const head = (f) => { view(); const b = enc.encode(f + '\0'); if (b.length > 4096) return [null, '']; u8.set(b, t); const fd = K(NR.openat, -100, t, 0x80000, 0, 0, 0); if (fd < 0) return [null, ''];
      const n = K(NR.read, fd, t + 4096, 256, 0, 0, 0); view(); const h = n > 0 ? u8.slice(t + 4096, t + 4096 + n) : new Uint8Array(0);
      u8.set(enc.encode('/proc/self/fd/' + fd + '\0'), t); const k = K(NR.readlinkat, -100, t, t + 4352, 3000, 0, 0); view(); const real = k > 0 ? dec.decode(u8.slice(t + 4352, t + 4352 + k)) : f;
      K(NR.close, fd, 0, 0, 0, 0, 0); return [h, real]; };
    const isStub = (h) => h && h.length >= STUB.length && dec.decode(h.subarray(0, STUB.length)) === STUB;
    const base = (f) => f.slice(f.lastIndexOf('/') + 1);
    const W = LP ? 8 : 4, list = (q) => { const r = []; if (!q) return r; q >>>= 0; view(); for (let i = 0; ; i++) { const s = dv.getUint32(q + W * i, true); if (!s) return r; r.push(s); } };
    let args = null, env = null, np = null;
    if (path === '/proc/self/exe') { const av = list(argvP); if (!av.length) { release(t, 8192); return null; } const a0 = base(cstr(av[0])); const [h] = a0 ? head('/bin/' + a0) : [null]; if (isStub(h)) np = RUN + a0; }
    else { const [h, real] = head(path);
      if (isStub(h)) np = RUN + base(real);
      else if (h && h.length > 2 && h[0] === 0x23 && h[1] === 0x21) { let nl = h.indexOf(10); if (nl < 0) nl = h.length; const line = dec.decode(h.subarray(2, nl)).trim(), sp = line.search(/\s/);
        const interp = sp < 0 ? line : line.slice(0, sp), arg = sp < 0 ? '' : line.slice(sp + 1).trim(); let [ih, ireal] = interp.startsWith('/') ? head(interp) : [null, ''];
        if (!ih && interp.startsWith('/')) [ih, ireal] = head('/bin/' + base(interp));   // #!/usr/bin/perl with perl only in the manifest: by its name, as walios does
        if (isStub(ih)) { np = RUN + base(ireal); args = [interp.split('/').pop(), ...(arg ? [arg] : []), path, ...list(argvP).slice(1).map(cstr)]; } }
      else if (h && h.length >= 20 && h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46) {
        if (h[4] !== 2 || h[5] !== 1 || (h[18] | (h[19] << 8)) !== 62) { release(t, 8192); return null; }   // not x86-64: Linux says ENOEXEC
        if (!head(RUN + 'blink')[0]) { release(t, 8192); return null; }   // no walios blink package: the kernel decides (binfmt_misc, else ENOEXEC)
        const gp = real.startsWith(X86 + '/') ? real.slice(X86.length) : path, av = list(argvP).map(cstr); let a0 = av.length ? av[0] : gp; if (a0.startsWith(X86 + '/')) a0 = a0.slice(X86.length);
        np = RUN + 'blink'; args = ['blink', '-0', gp, a0, ...av.slice(1)];
        env = list(envP).map(cstr).filter((kv) => !(kv.startsWith('PYTHONHOME=') && kv === 'PYTHONHOME=/py') && !(kv.startsWith('PYTHONPATH=') && kv.slice(11).split(':').some((d) => d === '/py/Lib' || d.startsWith('/site-packages'))));
        if (!env.some((kv) => kv.startsWith('BLINK_OVERLAYS='))) env.push('BLINK_OVERLAYS=' + X86 + ':/'); } }
    release(t, 8192); if (!np) return null;
    // the new path and arrays: strings first, then the pointer arrays
    const strs = [np, ...(args || []), ...(env || [])].map((x) => enc.encode(x + '\0')), keepA = args ? null : list(argvP), keepE = env ? null : list(envP);
    const nA = args ? args.length : keepA.length, nE = env ? env.length : keepE.length, size = strs.reduce((n, b) => n + b.length, 0) + 4 * (nA + nE + 2) + 8;
    const m = alloc(size); if (m < 0) return null; view(); let o = m; const at = strs.map((b) => { const q = o; u8.set(b, o); o += b.length; return q; }); o = (o + 3) & ~3;
    const arr = (vals) => { const q = o; for (const v of vals) { dv.setUint32(o, v, true); o += 4; } dv.setUint32(o, 0, true); o += 4; return q; };
    const A = arr(args ? at.slice(1, 1 + args.length) : keepA), E = arr(env ? at.slice(1 + (args ? args.length : 0)) : keepE);
    return [at[0], A, E, m, size];
  }
  // posix_spawn(path, argv, envp, pairs of [child fd, parent fd], count | flags << 16)
  function spawn(path, argvP, envP, map, n) {
    if (!envP) { const ev = inst.exports.environ || inst.exports.__environ; view(); envP = ev ? dv.getUint32(ev.value >>> 0, true) : 0; }
    view(); const pairs = []; for (let i = 0; i < (n & 0xffff); i++) pairs.push([dv.getInt32(map + 8 * i, true), dv.getInt32(map + 8 * i + 4, true)]);
    const pid = vforkBegin(); if (pid < 0) return pid; let r = 0;
    for (const p of pairs) if (p[1] >= 0 && r >= 0) { r = K(NR.fcntl, p[1], 1030 /* F_DUPFD_CLOEXEC */, 200, 0, 0, 0); p[2] = r; }
    for (const p of pairs) if (r >= 0) { if (p[1] < 0) K(NR.close, p[0], 0, 0, 0, 0, 0); else r = K(NR.dup3, p[2], p[0], 0, 0, 0, 0); }
    if (n >> 16 & 1) K(NR.setsid, 0, 0, 0, 0, 0, 0);
    if (r >= 0) { const x = execPrep(path, argvP, envP); r = x ? K(NR.execve, x[0], x[1], x[2], 0, 0, 0) : K(NR.execve, path, argvP, envP, 0, 0, 0); if (x) release(x[3], x[4]); } if (r === CHILD_DONE && !win) return pid;
    K(NR.exit_group, 127, 0, 0, 0, 0, 0); K(NR.wait4, pid, 0, 0, 0, 0, 0); return r;
  }

  // ---- dlopen: links a wasm side module (.so) into this program, as walios's wali-proc-worker.js does
  const dl = [], LIBC_SELF = 0x7fff0000; let waliBag = null, dlErr = new Set();
  // read straight into one buffer of the file's size: the pieces of a 19 MB library stayed as garbage until the worker next collected
  const readFile = (pathPtr) => { const fd = K(NR.openat, AT_FDCWD, pathPtr, 0, 0, 0, 0); if (fd < 0) return null; const t = alloc(1 << 18); if (t < 0) { K(NR.close, fd, 0, 0, 0, 0, 0); return null; }
    let b = new Uint8Array(Math.max(4096, K(NR.lseek, fd, 0, 2, 0, 0, 0) + 1)), n = 0; K(NR.lseek, fd, 0, 0, 0, 0, 0);
    for (;;) { const r = K(NR.read, fd, t, 1 << 18, 0, 0, 0); if (r <= 0) break; if (n + r > b.length) { const c = new Uint8Array(2 * (n + r)); c.set(b.subarray(0, n)); b = c; } view(); b.set(u8.subarray(t, t + r), n); n += r; } K(NR.close, fd, 0, 0, 0, 0, 0); munmap(t, 1 << 18);
    return b.subarray(0, n); };
  const dylink = (m) => { const r = { mem: 0, align: 0, table: 0 }, s = WebAssembly.Module.customSections(m, 'dylink.0')[0]; if (!s) return r; const b = new Uint8Array(s); let p = 0; const u = () => { let v = 0, h = 0, x; do { x = b[p++]; v |= (x & 127) << h; h += 7; } while (x & 128); return v >>> 0; };
    while (p < b.length) { const id = b[p++], n = u(), e = p + n; if (id === 1) { r.mem = u(); r.align = u(); r.table = u(); } p = e; } return r; };
  const recs = [], slots = new Map();   // what a later thread or fork needs to link the same modules at the same places
  const addFn = (f, h, name) => { if (typeof f !== 'function') return 0; const t = inst.exports.__indirect_function_table, i = t.length; t.grow(1); t.set(i, f); slots.set(i, [h, name]); return i; };
  // zeroed: a reused memory keeps old bytes there, and a library's bss (its __wasm_init_memory flag among them: a stale 1 waits forever) must start at 0
  // Libraries' data and TLS are packed one after the other into pages taken from the block's end (one page per library, and one TLS page
  // per library per thread even for 0 bytes of TLS, was 8 MB and more per GTK process). A 0-byte TLS needs no room at all.
  let roomAt = 0, roomEnd = 0;
  const room = (n, align) => { let a = (roomAt + align - 1) & ~(align - 1);
    if (!roomEnd || a + n > roomEnd) { const k = Math.ceil((n + align) / PAGE) || 1, raw = growBy(k); if (raw < 0) throw new Error('out of memory');
      if (raw !== roomEnd) roomAt = raw; roomEnd = raw + k * PAGE; a = (roomAt + align - 1) & ~(align - 1); }
    view(); for (let q = a; q < a + n;) { const e = Math.min(a + n, (q + PG) & -PG); let i = q; while (i < e && u8[i] === 0) i++; if (i < e) u8.fill(0, i, e); q = e; } roomAt = a + n; return a; };   // a page that is zero already is not written: it costs no memory until then
  const tlsSize = (x) => (x.__tls_size ? x.__tls_size.value : 0), tlsRoom = (x) => (tlsSize(x) ? room(tlsSize(x), Math.max(x.__tls_align ? x.__tls_align.value : 16, 16)) : 0);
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
  // ---- load-time linking (ld-link.js): the shared libraries the program lists, linked before it starts
  let ld = null;
  const withStr = (s, f) => { const b = enc.encode(s + '\0'), p = alloc(b.length); if (p < 0) return null; view(); u8.set(b, p); try { return f(p); } finally { release(p, b.length); } };
  const ldIo = { memory, blk, room, tlsRoom, wali: () => waliBag,
    keepTls: (x, at) => { view(); const n = tlsSize(x), keep = u8.slice(at, at + n); x.__wasm_init_tls(at); view(); u8.set(keep, at); },
    envPaths: () => { loadArgs(); const e = dec.decode(envBytes).split('\0').find((x) => x.startsWith('LD_LIBRARY_PATH=')); return e ? e.slice(16).split(':').filter(Boolean) : []; },
    peek32: (at) => { view(); return u32[at >>> 2]; },
    debug: () => { loadArgs(); return dec.decode(envBytes).split('\0').includes('LD_DEBUG=1'); },
    readLib: null, log: (m) => { console.error('[ld] ' + m); withStr(m + '\n', (p) => K(NR.write, 2, p, enc.encode(m + '\n').length, 0, 0, 0)); } };
  ldIo.readLib = libReader({ blk, readAll: (path) => withStr(path, (p) => readFile(p)),
    stat: (path) => withStr(path, (p) => { const t = alloc(256); if (t < 0) return null; try { if (K(NR.statx, AT_FDCWD, p, 0, 0x7ff, t, 0) < 0) return null; view(); const d = new DataView(u8.buffer, u8.byteOffset + t, 256), q = (o) => d.getUint32(o, true) + d.getUint32(o + 4, true) * 2 ** 32;
      return [d.getUint32(136, true), d.getUint32(140, true), q(32), q(40), q(112), d.getUint32(120, true), d.getUint16(28, true) & 0o170000].join(':'); } finally { release(t, 256); } }) });
  const ldLookup = (n) => (ld ? ld.lookup(n) : undefined);
  // ld-once.js: sleep a little; start this program again (it returns only if that failed: then this one compiles the library as well)
  const nap = () => { const t = alloc(16); if (t < 0) return; view(); dv.setBigInt64(t, 0n, true); dv.setBigInt64(t + 8, 5000000n, true); K(NR.clock_nanosleep64, 1, 0, t, 0, 0, 0); release(t, 16); };
  function again() { loadArgs(); const list = [Uint8Array.from(argv.flatMap((a) => [...a, 0])), envBytes], n = list.map((b) => b.reduce((c, x) => c + (x === 0), 0)), size = 4096 + list[0].length + list[1].length + 4 * (n[0] + n[1] + 2), at = alloc(size); if (at < 0) return;
    view(); u8.set(enc.encode('/proc/self/exe\0'), at); const k = K(NR.readlinkat, AT_FDCWD, at, at + 16, 4000, 0, 0); if (k > 0) { view(); u8[at + 16 + k] = 0;
      let p = at + 4096, q = p + 4 * (n[0] + n[1] + 2); const v = []; for (const b of list) { v.push(p); u8.set(b, q); for (let i = 0, s = 0; i < b.length; i++) if (b[i] === 0) { u32[p >>> 2] = q + s; p += 4; s = i + 1; } u32[p >>> 2] = 0; p += 4; q += b.length; }
      K(NR.execve, at + 16, v[0], v[1], 0, 0, 0); } release(at, size); }
  function ldLoad() {
    try { const once = globalThis.__penguinOnce; if (once && once.claim(module, nap)) again(); ld.load(inst); once?.settle(); if (ldIo.debug()) sysDbg = 1; }
    catch (e) { const m = 'error while loading shared libraries: ' + (e && e.message || e); ldIo.log(m); sys.exit_group(127); throw e; }
  }
  const dlState = (fork) => { const l = ld ? ld.state(fork) : null; return recs.length || l ? { recs, slots: [...slots], len: inst.exports.__indirect_function_table.length, fork, ld: l } : null; };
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
        if (im.module === 'env') { if (n in env) continue; const s2 = sym !== undefined ? sym : ldLookup(n); env[n] = s2 !== undefined ? s2 : (...a) => { const f = [side, ...dl].map((x) => x && x.exports[n]).find((x) => typeof x === 'function'); if (!f) throw new Error('unresolved dynamic fn: ' + n); return f(...a); }; }
        else if (im.module === 'GOT.mem') gm[n] = Gm(sym && sym.value !== undefined ? sym.value : 0);
        else if (im.module === 'GOT.func') gf[n] = Gm(addFn(sym !== undefined ? sym : ldLookup(n), -1, n)); }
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
  // ---- blink.wasm's translator (x86-64 code to wasm modules at run time), as walios's kernel does it (wali-proc-worker.js walijitImports):
  // reserve(n) grows this instance's table, compile(p, len, n, base) puts the module Blink built at p into slots base..base+n-1. In a block
  // the module is converted first, like a .so (an empty global section and the dylink.0 mark make it one for toBlock), and its loop check
  // sets Blink's m->attention instead of calling through a table (Blink's modules have none), so Blink's own converted loop makes the call.
  const JUMP = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 0x0a, 2, 0x60, 1, 0x7f, 0, 0x60, 2, 0x7f, 0x7f, 0, 2, 9, 1, 1, 0x65, 1, 0x74, 1, 0x70, 0, 0,
    3, 2, 1, 1, 7, 5, 1, 1, 0x6a, 0, 0, 10, 11, 1, 9, 0, 0x20, 0, 0x20, 1, 0x13, 0, 0, 0x0b]);   // e.j(m, slot): return_call_indirect through the table
  let jitImp = null;
  const asSide = (b) => { const out = [b.subarray(0, 8), Uint8Array.from([0, 15, 8, ...new TextEncoder().encode('dylink.0'), 1, 4, 0, 0, 0, 0])]; let p = 8, glob = false;
    while (p < b.length) { const a = p, id = b[p++]; let n = 0, s = 0, x; do { x = b[p++]; n += (x & 127) * 2 ** s; s += 7; } while (x & 128); p += n;
      if (id === 6) glob = true; if (!glob && id > 6 && id !== 0) { out.push(Uint8Array.from([6, 1, 0])); glob = true; } out.push(b.subarray(a, p)); }
    const r = new Uint8Array(out.reduce((t, x) => t + x.length, 0)); let q = 0; for (const x of out) { r.set(x, q); q += x.length; } return r; };
  const jit = () => jitImp || (jitImp = (() => { let jj = null, jjT = null, errs = 0, attn = -1, made = 0, ms = 0;
    const fail = (w, e) => { if (++errs <= 3) console.error('[adapter] walijit ' + w + ': ' + (e && e.message || e)); return -1; };
    const jump = (t) => { if (jjT !== t) { jj = new WebAssembly.Instance(new WebAssembly.Module(JUMP), { e: { t } }).exports.j; jjT = t; } return jj; };
    return {
      reserve: (n) => { try { return inst.exports.__indirect_function_table.grow(n >>> 0); } catch (e) { return fail('reserve', e); } },
      compile: (p, len, n, base) => { const t0 = performance.now(); try { const X = inst.exports, t = X.__indirect_function_table; view(); let b = u8.slice(p >>> 0, (p >>> 0) + (len >>> 0));
        if (blk) { if (attn < 0) attn = X.walijit_attn ? X.walijit_attn() : -2; if (attn < 0) return -1; b = toBlock(asSide(b), { attn }); }
        const x = new WebAssembly.Instance(new WebAssembly.Module(b), { env: { memory }, e: { m: memory, o: X.walijit_op, l: X.walijit_load, s: X.walijit_store, c: X.walijit_stash, f: X.walijit_touch, j: jump(t) } });
        if (blk) blk.adopt(x); for (let i = 0; i < n; i++) t.set(base + i, x.exports[i]); made++; ms += performance.now() - t0;
        if (!(made & (made - 1)) && made >= 64) console.log('[adapter] walijit: ' + made + ' modules translated, ' + Math.round(ms) + ' ms making them');   // the tier is on and warming up
        return 0; } catch (e) { return fail('compile', e); } },
      stat: () => {} }; })());
  const dlCache = new Map();
  function dlsym(h, p) { const n = cstr(p), key = h + ':' + n; if (dlCache.has(key)) return dlCache.get(key);
    const at = h === -1 || h === LIBC_SELF ? [inst, ...dl].findIndex((x) => typeof x.exports[n] === 'function') - 1 : h, f = (at < 0 ? (h < 0 || h === LIBC_SELF ? inst : null) : dl[at])?.exports[n] ?? ((h === -1 || h === LIBC_SELF) && at < 0 ? ldLookup(n) : undefined);
    const i = typeof f === 'function' ? addFn(f, at, n) : -1; dlCache.set(key, i); return i; }

  // The file has no name of its own: it goes away with the program's first close, which is that of its own copy.
  let envFd = -1; function envFile(p, n, end) { loadArgs(); if (!envBytes.length) return 0; const len = envBytes.length, q = alloc(len); if (q < 0) return 0; view();
    for (let i = 0; i < len; i++) u8[q + i] = end && envBytes[i] === 10 ? 32 : envBytes[i] || end;
    const fd = unnamed(0x80000 /* O_CLOEXEC */); if (fd < 0) { release(q, len); return 0; } K(NR.write, fd, q, len, 0, 0, 0); release(q, len); const name = enc.encode('/proc/self/fd/' + fd + '\0'); if (name.length > n) { K(NR.close, fd, 0, 0, 0, 0, 0); return 0; } view(); u8.set(name, p >>> 0); envFd = fd; return 1; }
  sys.close = (fd) => { const r = K(NR.close, fd, 0, 0, 0, 0, 0); if (envFd >= 0) { K(NR.close, envFd, 0, 0, 0, 0, 0); envFd = -1; } return r; };

  let ffi = null; const ffiFn = (n) => (...a) => (ffi ||= waliFfiImports(() => new Proxy(inst.exports, { get: (t, k) => (k === 'memory' ? memory : k === '__at' ? (blk ? blk.base : 0) : t[k]) })))[n](...a);
  const local = {
    ...Object.fromEntries(['call', 'table_alloc', 'closure', 'closure_free'].map((n) => ['__wali_ffi_' + n, ffiFn('__wali_ffi_' + n)])),
    __wali_dlopen: (p) => dlopen(p), __wali_dlsym: (h, p) => dlsym(h, p), __wali_ld_ctors: () => { if (ld) ld.ctors(); },
    __init: () => 0, __deinit: () => 0,
    __cl_get_argc: () => (loadArgs(), argv.length), __cl_get_argv_len: (i) => (loadArgs(), (argv[i] || []).length),
    __cl_copy_argv: (p, i) => { loadArgs(); view(); const b = argv[i] || new Uint8Array(0); p >>>= 0; u8.set(b, p); u8[p + b.length] = 0; return b.length; },
    __get_init_env0: (p, n) => { loadArgs(); if (p && n >= envBytes.length) { view(); u8.set(envBytes, p >>> 0); } return envBytes.length; },
    // Most programs read their environment from a file whose name goes in buf: entries end with a 0, or with a newline in older ones.
    __get_init_envfile0: (p, n) => envFile(p, n, 0), __get_init_envfile: (p, n) => envFile(p, n, 10),
    // pthread_create: a Linux thread (CLONE_VM | FS | FILES | SIGHAND | THREAD | SYSVSEM) in a new worker.
    __wasm_thread_spawn: (entry, arg) => { S(); view(); const c = (ctl >> 2) + 960; let i = 0; while (Atomics.compareExchange(i32, c + i, 0, arg) !== 0) i = (i + 1) & 63; const r = K(NR.clone, THREAD_ENTRY, (c + i) * 4, 0x50f00, 0, 0, 0); if (r < 0) { view(); i32[c + i] = 0; } return r; }, SYS_posix_spawn: (...a) => spawn(...a.map(Number)),
    __proc_exit: (c) => { sys.exit_group(c); },
    __stackhop: () => inst.exports.__stackhop_enter(),
    _Unwind_GetIP: () => 0, _Unwind_GetCFA: () => 0, _Unwind_FindEnclosingFunction: () => 0, _Unwind_Backtrace: () => 5 /* end of stack */,
  };
  // A WASI program's libc takes all of its memory up to memory.size as its heap: the room past its smallest size is not this adapter's then (addRoom)
  let wasi = null, wasiProg = false; const wasiFn = (n) => (...a) => (wasi ||= makeWasi({ K, NR, S, view, bytes: () => u8, stat, exit: (c) => sys.exit_group(c), args: () => { loadArgs(); const env = []; let o = 0; for (let i = 0; i < envBytes.length; i++) if (!envBytes[i]) { env.push(envBytes.subarray(o, i)); o = i + 1; } return { argv, env }; } }))[n](...a.map((x) => (typeof x === 'number' ? x >>> 0 : x)));
  const wasiClose = wasiFn('fd_close');   // in the shared memory a WASI program grows its memory and answers loop checks with it, as the others do with SYS_brk (to-block.js)
  // SYS_* return i64 and the rest i32; the module's own types decide (sigs from wasm_binary.js)
  function imports(sigs) {
    ld = makeLinker(module, ldIo);
    const out = {}, threads = listImports(module).some((i) => i.name === '__wasm_thread_spawn');
    for (const i of listImports(module)) {
      if (i.kind !== 'function') continue;
      if (ld && i.module === 'env' && !/^(_Unwind_|__wali_)/.test(i.name)) continue;
      const bag = out[i.module] || (out[i.module] = {}), big = /->i64$/.test(sigs.get(i.module + '\0' + i.name) || '');
      let f;
      if ((i.module === 'wali' || /^(__wali|_Unwind)_/.test(i.name)) && local[i.name]) f = local[i.name];
      else if (i.module === WASI) wasiProg = true, f = i.name === 'fd_close' ? (fd) => (blk && fd < 0 ? sys.brk(fd) : wasiClose(fd)) : wasiFn(i.name);
      else if (i.module === 'wali' && i.name.startsWith('SYS_')) { const n = i.name.slice(4), nr = NR[n];
        f = NONE.has(n) ? () => ENOSYS : sys[n] || (nr !== undefined ? (a, b, c, d, e, g) => K(nr, Number(a) | 0, Number(b) | 0, Number(c) | 0, Number(d) | 0, Number(e) | 0, Number(g) | 0)
          : (stats.unknown.add('wali.SYS_' + n), () => { const k = 'SYS_' + n; if (!stats.missing.has(k)) console.error('[adapter] not translated: ' + k); stats.missing.set(k, 1); return ENOSYS; })); 
        const ps = PATHS[n]; if (ps) { const g = f; f = (...a) => { for (const k of ps) if ((Number(a[k]) | 0) === 0) return EFAULT; return g(...a); }; } }
      else if (i.module === 'walijit') f = jit()[i.name] || (() => -1);
      else stats.unknown.add(i.module + '.' + i.name), f = () => { const k = i.module + '.' + i.name; if (!stats.missing.has(k)) console.error('[adapter] no import: ' + k); stats.missing.set(k, 1); return -1; };
      if (threads && CANCEL.has(i.name)) { const g = f, wait = i.name === 'SYS_futex', stop = (op) => { if (wait && (Number(op) & 127) % 9) return false; if (!wait) cancelled = 2; return true; };
        f = (a, b, c, d, e, h) => { if (cancelled === 1 && stop(b)) return EINTR; const r = g(a, b, c, d, e, h); return cancelled === 1 && stop(b) ? EINTR : r; }; }
      if (i.module === 'wali' && (STRONG.has(i.name) || WEAK.has(i.name))) { const g = f, strong = STRONG.has(i.name), w = WAITARG[i.name]; f = (a, b, c, d, e, h) => { if (!nshared()) return g(a, b, c, d, e, h); sync(strong);
        if (w !== undefined && fbDue) { const x = [a, b, c, d, e, h], left = Math.max(1, Math.ceil(FBMS - (performance.now() - fbAt))); const v = Number(x[w]) | 0; if (v < 0 || v > left) { x[w] = typeof x[w] === 'bigint' ? BigInt(left) : left; [a, b, c, d, e, h] = x; } }
        const r = g(a, b, c, d, e, h); sync(strong); return r; }; }
      bag[i.name] = big ? (...a) => BigInt(f(...a)) : f;
    }
    waliBag = out.wali; if (ld) { const l = ld.imports(); Object.assign(out.env ||= {}, l.env); out['GOT.mem'] = l['GOT.mem']; out['GOT.func'] = l['GOT.func']; } out.env = { ...(out.env || {}), memory };
    return out;
  }

  // Runs the program; a fork() comes back here with its stack saved in memory, Linux copies the
  // process, and both copies replay their stack from that memory.
  // A thread forks too (vte, xfce4-terminal's library, spawns the shell from a GLib worker thread; git starts its helpers from a pthread):
  // its entry runs in the same loop, and the child, like on Linux a copy of just that thread, replays the thread's entry instead of _start.
  let thr = null, nodeSpawn = null;
  function run() { if (blk) blk.acquire(); if (LP && !full) setAside(); if (ld) ldLoad(); ready = true; loop(); }
  function entry() { if (thr) inst.exports.__wasm_thread_start_libc(thr.tid, thr.a); else if (nodeUrl) serveNode(); else inst.exports._start(); }
  function loop() {
    for (;;) {
      entry();
      if (thr && state !== 'unwinding') { sys.exit(0); return; }
      if (state !== 'unwinding') { sys.exit_group(0); return; }
      inst.exports.asyncify_stop_unwind();
      forkRet = K(NR.clone, FORK_ENTRY, abuf, 17 /* SIGCHLD */, 0, 0, 0);
      state = 'rewinding'; inst.exports.asyncify_start_rewind(abuf + 16);
    }
  }
  function forkChild(at) {
    if (blk) blk.acquire(); ready = true;
    abuf = at >>> 0; view(); const h = abuf >> 2, e = inst.exports; scratch = u32[h + 2]; ctl = u32[h + 3]; top = 0; i32[ctl >> 2] = i32[(ctl >> 2) + 4] = 0; if (spare) { const r = spare; spare = null; release(r[0], r[1]); }
    if (e.__stack_pointer) e.__stack_pointer.value = u32[h]; if (e.__tls_base) e.__tls_base.value = u32[h + 1];
    thr = u32[h + 6] ? { tid: u32[h + 7], a: u32[h + 8] } : null;
    forkRet = 0; state = 'rewinding'; e.asyncify_start_rewind(abuf + 16); loop();
  }
  function threadChild(arg) { stackTop = 0; if (blk) blk.acquire(); ready = true; if (ld) ld.threadTls(); view(); ctl = (arg & ~(PAGE - 1)) + CTL; const a = Atomics.exchange(i32, arg >> 2, 0); thr = { tid: K(NR.gettid, 0, 0, 0, 0, 0, 0), a };
    const pn = nodeUrl && globalThis.__penguinNodeThread; if (pn) { globalThis.__penguinNodeThread = null; serveNode(pn); sys.exit(0); return; }   // a node thread (serveNode)
    loop(); }
  // A handler with three arguments (SA_SIGINFO) gets the siginfo in its program's layout, and an empty ucontext.
  function callHandler(f, sig, copySiginfo) { if (!blk) return handler(f, sig, copySiginfo); blk.acquire(); try { return handler(f, sig, copySiginfo); } finally { blk.release(); } }
  let cancelled = 0; const EINTR = -4; const CANCEL = new Set('read write readv writev pread64 pwrite64 preadv pwritev open openat recvfrom sendto recvmsg sendmsg accept accept4 connect poll ppoll select pselect6 epoll_wait epoll_pwait nanosleep clock_nanosleep wait4 waitid fsync fdatasync pause rt_sigsuspend rt_sigtimedwait futex'.split(' ').map((n) => 'SYS_' + n));
  function handler(f, sig, copySiginfo) {
    // The signal is the parent's: while a child branch runs here, its handler must not make its calls through the child.
    const w0 = win; if (win) { win = null; outer++; }
    const s0 = scratch, t0 = top, was = mask; let extra = 0; if (scratch) { if (top < 32768) top += 16384; else { scratch = extra = alloc(PAGE); top = 0; } }
    // binaryen's --fpcast-emu (walios builds every GObject program so) gives every table entry one type, 16 or 32 i64 -> i64: called with Numbers
    // it threw "Cannot convert 17 to a BigInt" and the program died at its first SIGCHLD (xfce4-panel starting an app). Pointers are zero-extended.
    const N = f.length === 16 || f.length === 32 ? f.length : 0; if (N) { const g = f; f = (...a) => { const b = a.map((v) => BigInt(v >>> 0)); while (b.length < N) b.push(0n); g(...b); }; }
    try { if (f.length < 2 && !N) return f(sig); const k = S() + 12288, p = k + 128; view(); u8.fill(0, k, k + 2048); dv.setInt32(k, sig, true); if (copySiginfo) copySiginfo(k); putSiginfo(k, p); 
      // Cancelling a thread: musl's handler finds out from the interrupted address whether the thread may end there, which wasm does not have, and
      // otherwise sends the signal again. Here the next call that may be cancelled answers EINTR, and then the libc ends the thread.
      if (sig === 33) { if (cancelled) return; const m = p + 128 + (L === 4 ? 148 : 280); f(sig, p, p + 128); view(); if (dv.getUint32(m + 4, true) & 1) cancelled = 1; return; }
      f(sig, p, p + 128); }
    catch (x) { // siglongjmp: walios's libc does not put the mask back, its kernel does
      if (x instanceof WebAssembly.Exception && !win) { const q = S() + 600; view(); const m = was || [sig < 33 ? 2 ** (sig - 1) : 0, sig < 33 ? 0 : 2 ** (sig - 33)]; dv.setUint32(q, m[0], true); dv.setUint32(q + 4, m[1], true); K1(NR.rt_sigprocmask, was ? 2 : 1, q, 0, 8, 0, 0); mask = was; } throw x; }
    finally { if (w0) { win = w0; outer--; } if (extra) release(extra, PAGE); scratch = s0 || scratch; top = t0; }
  }
  // ---- node: walios runs node's JavaScript on the page's V8 (kernel/node/node-proc-worker.js) as a process whose program is node-stub.wasm,
  // a WALI module that only declares node's system calls. The packages worker marks the stub with the worker's url (section penguin.node).
  // Here the stub's process starts that worker, unchanged, and serves its calls as walios's kernel does (a control block: state, call
  // number, arguments, result), each through this adapter into Linux. node's buffers live in a memory of its own, so every pointer an
  // argument holds is copied into this program's memory before the call and back after it (NODE_ARGS says which, and how many bytes).
  const nodeUrl = (() => { const s = WebAssembly.Module.customSections(module, 'penguin.node')[0]; return s ? dec.decode(s) : null; })();
  // per call: [argument, kind, size]: c = C string in, i = bytes in, o = bytes out, b = both, v = a null-ended list of C strings (4-byte pointers),
  // V = an iovec list (8 bytes each), size = a number, 'aK' = argument K, 'nK' = argument K pollfds (8 bytes), 'mK' = posix_spawn's fd pairs, '*K' = the length argument K points at
  const NODE_ARGS = { open: [[0, 'c']], openat: [[1, 'c']], read: [[1, 'o', 'a2']], write: [[1, 'i', 'a2']], fstat: [[1, 'o', 144]], stat: [[0, 'c'], [1, 'o', 144]],
    lstat: [[0, 'c'], [1, 'o', 144]], newfstatat: [[1, 'c'], [2, 'o', 144]], mkdir: [[0, 'c']], rmdir: [[0, 'c']], unlink: [[0, 'c']], getdents64: [[1, 'o', 'a2']],
    access: [[0, 'c']], rename: [[0, 'c'], [1, 'c']], readlink: [[0, 'c'], [1, 'o', 'a2']], chdir: [[0, 'c']], getcwd: [[0, 'o', 'a1']],
    connect: [[1, 'i', 'a2']], bind: [[1, 'i', 'a2']], accept4: [[1, 'o', '*2'], [2, 'b', 4]], sendto: [[1, 'i', 'a2'], [4, 'i', 'a5']],
    recvfrom: [[1, 'o', 'a2'], [4, 'o', '*5'], [5, 'b', 4]], setsockopt: [[3, 'i', 'a4']], getsockopt: [[3, 'o', '*4'], [4, 'b', 4]],
    posix_spawn: [[0, 'c'], [1, 'v'], [2, 'v'], [3, 'i', 'm4']], wait4: [[1, 'o', 4], [3, 'o', 144]], pipe2: [[0, 'o', 8]], poll: [[0, 'b', 'n1']],
    socketpair: [[3, 'o', 8]], getsockname: [[1, 'o', '*2'], [2, 'b', 4]], getpeername: [[1, 'o', '*2'], [2, 'b', 4]], symlink: [[0, 'c'], [1, 'c']],
    link: [[0, 'c'], [1, 'c']], chmod: [[0, 'c']], chown: [[0, 'c']], lchown: [[0, 'c']], utimensat: [[1, 'c'], [2, 'i', 32]], truncate: [[0, 'c']],
    pread64: [[1, 'o', 'a2']], pwrite64: [[1, 'i', 'a2']], readv: [[1, 'V']], statfs: [[0, 'c'], [1, 'o', 120]], getrandom: [[0, 'o', 'a1']],
    rt_sigaction: [[1, 'i', 32], [2, 'o', 32]], __cl_copy_argv: [[0, 'o', 'argv']], __get_init_envfile: [[0, 'o', 'a1']] };
  const NODE_IOCTL = { 0x5413: ['o', 8], 0x5401: ['o', 60], 0x5402: ['i', 60], 0x5403: ['i', 60], 0x5404: ['i', 60], 0x541b: ['o', 4], 0x5421: ['i', 4], 0x540f: ['o', 4], 0x5410: ['i', 4] };
  const NODE_LIVE = -0x7ffffff0, NODE_I64 = { lseek: 1, pread64: 3, pwrite64: 3, ftruncate: 1, truncate: 1 }, NODE_BUF = 8 << 20;
  function serveNode(pn) {
    const say = (s) => { const b = enc.encode(s), t = alloc(b.length + 1); if (t < 0) return; view(); u8.set(b, t); K(NR.write, 2, t, b.length, 0, 0, 0); release(t, b.length + 1); };
    const names = listImports(module).filter((i) => i.kind === 'function').map((i) => i.module + '.' + i.name);
    const cs = pn ? pn.ctl : new SharedArrayBuffer(256), c32 = new Int32Array(cs), c64 = new BigInt64Array(cs), bb = alloc(NODE_BUF); let nm = pn ? pn.memory : null;
    if (bb < 0) { say('node: out of memory\n'); if (pn) { Atomics.store(c32, 3, 1); Atomics.store(c32, 0, 3); Atomics.notify(c32, 0); return; } sys.exit_group(127); return; }
    // worker_threads: a node thread is a node worker on node's memory whose calls a Linux thread of this process serves (its own control
    // block). The creating thread hands that block and node's memory to the new thread's worker in its start message (host/dist/worker.js
    // pnode), then asks the machine's thread for the node worker (node-host.js), which also carries messages between node's workers.
    const proc = pn ? pn.proc : Math.random().toString(36).slice(2);
    const spawnThread = (entry, startArg) => {
      const tc = new SharedArrayBuffer(256); new Int32Array(tc)[3] = NODE_LIVE;   // word 3: the exit code, once node's thread is done
      globalThis.__penguinNodeNext = { ctl: tc, memory: nm, proc };
      let r; try { r = Number(local.__wasm_thread_spawn(0, 0)); } finally { globalThis.__penguinNodeNext = null; }
      if (r < 0) return r;
      post({ type: 'penguin_node', url: nodeUrl, ctl: tc, names, memory: nm, proc, thread: { entry: Number(entry), tid: r, startArg: Number(startArg) } });
      return r;
    };
    nodeSpawn = spawnThread;
    // node's worker is made by the machine's thread (machine-worker.js penguinNode): one made here would not start while this one waits.
    // It ends when node is done, or when this program stops beating (word 12) outside a call (word 13).
    const post = globalThis.__penguinPost;
    const pid = pn ? 0 : K(NR.getpid, 0, 0, 0, 0, 0, 0);   // (not inside the try below: a signal that ends the process unwinds through this call)
    if (!pn) try { nm = new WebAssembly.Memory({ initial: 160, maximum: 16384, shared: true }); if (!post) throw new Error('no channel to the machine'); post({ type: 'penguin_node', url: nodeUrl, ctl: cs, names, memory: nm, proc, pid }); }
    catch (e) { say('node: its worker did not start (' + nodeUrl + '): ' + ((e && e.message) || e) + '\n'); sys.exit_group(127); return; }
    for (;;) {
      const st = Atomics.load(c32, 0);
      if (st === 1 && pn && c32[3] !== NODE_LIVE) { Atomics.store(c32, 14, 1); return; }   // a finished node thread calls no more (walios: its worker is ended)
      if (st === 1) {   // a call
        const a = []; for (let k = 0, n = c32[2]; k < n; k++) a.push(c64[8 + k]);
        let r; Atomics.store(c32, 13, 1); try { r = nodeCall(names[c32[1]] || '', a, nm, bb); } catch (e) { if (e instanceof RangeError) r = EINVAL; else throw e; } finally { Atomics.store(c32, 13, 0); }
        c64[24] = BigInt(r); Atomics.store(c32, 0, 2); Atomics.notify(c32, 0); continue; }
      if (st === 3 || st === 4) { const code = Atomics.load(c32, 3) & 0xff; Atomics.store(c32, 14, 1); if (pn) return; sys.exit_group(code); return; }   // a node thread: only this Linux thread ends   // node is done (word 14: the machine ends its worker)
      Atomics.add(c32, 12, 1);
      if (Atomics.wait(c32, 0, st, 100) === 'timed-out') K(NR.getppid, 0, 0, 0, 0, 0, 0);   // a call now and then: Linux delivers a signal (kill, ^C) on its way back
    }
  }
  function nodeCall(full, a, nm, bb) {
    const wali = full.slice(5), name = wali.startsWith('SYS_') ? wali.slice(4) : wali, f = waliBag[wali];
    if (name === '__wasm_thread_spawn') return BigInt(nodeSpawn ? nodeSpawn(a[0], a[1]) : ENOSYS);   // worker_threads (serveNode)
    if (!f) return ENOSYS;
    const nu8 = new Uint8Array(nm.buffer), ndv = new DataView(nm.buffer), args = a.map((v, k) => (NODE_I64[name] === k ? v : Number(BigInt.asIntN(32, v)))), orig = args.slice(), outs = [];
    let top = 0; const room = (n) => { const p = bb + top; top = (top + n + 8) & ~7; if (top > NODE_BUF) throw new RangeError('node: call too big'); return p; };
    const cin = (p) => { let e = p; while (nu8[e]) e++; const q = room(e - p + 1); view(); u8.set(nu8.subarray(p, e + 1), q); return q; };
    let spec = NODE_ARGS[name] || [];
    if (name === 'ioctl') { const io = NODE_IOCTL[args[1] >>> 0]; spec = io ? [[2, io[0], io[1]]] : []; }
    if (name === 'rt_sigaction' && args[1] && ![0, 1, -2].includes(ndv.getInt32(args[1] >>> 0, true))) return 0;   // a handler of node's own: not delivered here (the default action stays)
    for (const [k, kind, sz] of spec) {
      const p = orig[k] >>> 0; if (!p) continue;
      if (kind === 'c') { args[k] = cin(p); continue; }
      if (kind === 'v') { const l = []; for (let i = 0; ; i++) { const s = ndv.getUint32(p + 4 * i, true); if (!s) break; l.push(cin(s)); } const q = room(4 * l.length + 4); view(); l.forEach((s, i) => dv.setUint32(q + 4 * i, s, true)); dv.setUint32(q + 4 * l.length, 0, true); args[k] = q; continue; }
      if (kind === 'V') { const n = orig[2] >>> 0, q = room(8 * n); for (let i = 0; i < n; i++) { const b = ndv.getUint32(p + 8 * i, true), len = Math.min(ndv.getUint32(p + 8 * i + 4, true), NODE_BUF >> 2), d = room(len); view(); dv.setUint32(q + 8 * i, d, true); dv.setUint32(q + 8 * i + 4, len, true); outs.push([b, d, len]); } args[k] = q; continue; }
      let n = typeof sz === 'number' ? sz : sz === 'argv' ? Number(waliBag.__cl_get_argv_len(args[1])) + 1 : sz[0] === 'a' ? orig[+sz[1]] >>> 0 : sz[0] === 'n' ? (orig[+sz[1]] >>> 0) * 8
        : sz[0] === 'm' ? (orig[+sz[1]] & 0xffff) * 8 : sz[0] === '*' ? (orig[+sz[1]] ? Math.min(ndv.getUint32(orig[+sz[1]] >>> 0, true), 4096) : 0) : 0;
      if (sz[0] === 'a' && n > NODE_BUF >> 1) { n = NODE_BUF >> 1; args[+sz[1]] = n; }   // a short read or write, as Linux may make
      const q = room(n); view(); if (kind !== 'o') u8.set(nu8.subarray(p, p + n), q); else u8.fill(0, q, q + n); args[k] = q; if (kind !== 'i') outs.push([p, q, n]);
    }
    const r = f(...args); view();
    for (const [p, q, n] of outs) nu8.set(u8.subarray(q, q + n), p);
    return typeof r === 'bigint' ? r : BigInt(r | 0);
  }

  return { imports, addRoom: (p, n) => { spare = n && !wasiProg ? [p, n] : null; }, attach: (i) => { inst = i; stackTop = i.exports.__stack_pointer?.value >>> 0; if (blk) { const t = i.exports.__indirect_function_table; if (t) { const n = t.length; try { t.grow(1); t.set(n, i.exports.__blk_tick); blk.slot = n; } catch { /* a fixed table: this program cannot load modules */ } } blk.inst = i; blk.g = blk.l = -1; blk.sync();   /* a new instance (an exec into the same block) has not been told its place and limit yet */ } if (dlFrom?.ld && ld) ld.relink(i, { ...dlFrom.ld, fork: dlFrom.fork }); if (dlFrom) relink(dlFrom); }, dlState, run, forkChild, vforkChild, threadChild, callHandler, handlerOf };
}

// A program linked without --export-table -> the same program exporting its table, as walios does at load: a signal handler is a table
// index, and the adapter calls it through the export (sandpie's e2e-signals T7). Only a table the program defines, and only if none is exported.
export function exportTable(b) {
  let o = 8; const leb = () => { let r = 0, s = 0, x; do { x = b[o++]; r |= (x & 127) << s; s += 7; } while (x & 128); return r >>> 0; };
  const un = (v) => { const r = []; do { let x = v & 127; v >>>= 7; if (v) x |= 128; r.push(x); } while (v); return r; };
  const secs = []; while (o < b.length) { const at = o, id = b[o++], n = leb(); secs.push({ id, at, body: o, end: o + n }); o += n; }
  const tab = secs.find((s) => s.id === 4), imp = secs.find((s) => s.id === 2), exp = secs.find((s) => s.id === 7); if (!tab) return b;
  if (imp) { o = imp.body; for (let n = leb(); n > 0; n--) { for (let j = 0; j < 2; j++) { const l = leb(); o += l; } const k = b[o++]; if (k === 1) return b; if (k === 0) leb(); else if (k === 2) { const f = b[o++]; leb(); if (f & 1) leb(); } else if (k === 3) o += 2; else if (k === 4) { o++; leb(); } else return b; } }
  let count = 0, rest = new Uint8Array(0);
  if (exp) { o = exp.body; count = leb(); const from = o; for (let n = 0; n < count; n++) { const l = leb(); if (l === 25 && dec.decode(b.subarray(o, o + l)) === '__indirect_function_table') return b; o += l + 1; leb(); } rest = b.subarray(from, exp.end); }
  const body = [...un(count + 1), ...rest, 25, ...enc.encode('__indirect_function_table'), 1, 0], out = [b.subarray(0, 8)]; let put = false;
  for (const s of secs) { if (!put && (s === exp || (!exp && s.id >= 8 && s.id <= 12))) { out.push(Uint8Array.from([7, ...un(body.length), ...body])); put = true; if (s === exp) continue; } out.push(b.subarray(s.at, s.end)); }
  if (!put) out.push(Uint8Array.from([7, ...un(body.length), ...body]));
  const r = new Uint8Array(out.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of out) { r.set(x, p); p += x.length; } return r;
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
