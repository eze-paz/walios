'use strict';
// walios x86 user mode, part 2: the process -- i386 Linux syscalls translated to walios
// (WALI) syscalls, green threads, futexes, epoll, signals (minimal).
//
// Backend B (the only thing that differs between the walios worker and the Node dev harness):
//   B.call(name, ...args) -> Number   one WALI syscall, e.g. B.call('SYS_openat', -100, p, 0, 0)
//   B.u8()                -> Uint8Array over the bounce memory (the process memory the kernel sees)
//   B.base, B.size        -> the arena inside it that this layer may use
//   B.has(name)           -> whether the kernel offers that import
// Guest pointers are copied through the arena; the kernel never sees guest memory.
(function (root) {
const X = root.X86 || require('./x86core.js');
const { EAX, ECX, EDX, EBX, ESP, EBP, ESI, EDI, PAGE, PROT_READ, PROT_WRITE, PROT_EXEC } = X;
const te = new TextEncoder(), td = new TextDecoder();
const E = { PERM: 1, NOENT: 2, SRCH: 3, INTR: 4, IO: 5, BADF: 9, CHILD: 10, AGAIN: 11, NOMEM: 12, FAULT: 14, BUSY: 16, EXIST: 17, NOTDIR: 20, INVAL: 22, NOTTY: 25, NOSYS: 38, TIMEDOUT: 110, RANGE: 34, NOEXEC: 8 };
const nowEpochMs = () => (typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now());
const monoMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const BLOCK = Symbol('block');   // a handler parked the current thread

// ---- i386 syscall numbers (arch/x86/entry/syscalls/syscall_32.tbl) ----
const NR = {
  exit: 1, fork: 2, read: 3, write: 4, open: 5, close: 6, waitpid: 7, creat: 8, link: 9, unlink: 10, execve: 11, chdir: 12, time: 13,
  mknod: 14, chmod: 15, lseek: 19, getpid: 20, getuid: 24, alarm: 27, pause: 29, utime: 30, access: 33, nice: 34, sync: 36, kill: 37,
  rename: 38, mkdir: 39, rmdir: 40, dup: 41, pipe: 42, times: 43, brk: 45, getgid: 47, geteuid: 49, getegid: 50, ioctl: 54, fcntl: 55,
  setpgid: 57, umask: 60, chroot: 61, dup2: 63, getppid: 64, getpgrp: 65, setsid: 66, sigaction: 67, setrlimit: 75, getrlimit: 76,
  getrusage: 77, gettimeofday: 78, getgroups: 80, symlink: 83, readlink: 85, mmap: 90, munmap: 91, truncate: 92, ftruncate: 93,
  fchmod: 94, fchown: 95, getpriority: 96, setpriority: 97, statfs: 99, fstatfs: 100, socketcall: 102, setitimer: 104, getitimer: 105,
  stat: 106, lstat: 107, fstat: 108, uname: 122, wait4: 114, sysinfo: 116, ipc: 117, fsync: 118, sigreturn: 119, clone: 120,
  newuname: 122, modify_ldt: 123, mprotect: 125, sigprocmask: 126, getpgid: 132, fchdir: 133, personality: 136, _llseek: 140,
  getdents: 141, _newselect: 142, flock: 143, msync: 144, readv: 145, writev: 146, getsid: 147, fdatasync: 148, mlock: 150, munlock: 151,
  sched_setparam: 154, sched_getparam: 155, sched_setscheduler: 156, sched_getscheduler: 157, sched_yield: 158,
  sched_get_priority_max: 159, sched_get_priority_min: 160, nanosleep: 162, mremap: 163, setresuid: 164, getresuid: 165, poll: 168,
  setresgid: 170, getresgid: 171, prctl: 172, rt_sigreturn: 173, rt_sigaction: 174, rt_sigprocmask: 175, rt_sigpending: 176,
  rt_sigtimedwait: 177, rt_sigqueueinfo: 178, rt_sigsuspend: 179, pread64: 180, pwrite64: 181, chown: 182, getcwd: 183, capget: 184,
  capset: 185, sigaltstack: 186, sendfile: 187, vfork: 190, ugetrlimit: 191, mmap2: 192, truncate64: 193, ftruncate64: 194, stat64: 195,
  lstat64: 196, fstat64: 197, lchown32: 198, getuid32: 199, getgid32: 200, geteuid32: 201, getegid32: 202, setreuid32: 203,
  setregid32: 204, getgroups32: 205, setgroups32: 206, fchown32: 207, setresuid32: 208, getresuid32: 209, setresgid32: 210,
  getresgid32: 211, chown32: 212, setuid32: 213, setgid32: 214, mincore: 218, madvise: 219, getdents64: 220, fcntl64: 221, gettid: 224,
  readahead: 225, getxattr: 229, lgetxattr: 230, fgetxattr: 231, listxattr: 232, flistxattr: 234, tkill: 238, sendfile64: 239, futex: 240,
  sched_setaffinity: 241, sched_getaffinity: 242, set_thread_area: 243, get_thread_area: 244, fadvise64: 250, exit_group: 252,
  epoll_create: 254, epoll_ctl: 255, epoll_wait: 256, set_tid_address: 258, timer_create: 259, timer_settime: 260, timer_gettime: 261,
  timer_delete: 263, clock_settime: 264, clock_gettime: 265, clock_getres: 266, clock_nanosleep: 267, statfs64: 268, fstatfs64: 269,
  tgkill: 270, utimes: 271, fadvise64_64: 272, waitid: 284, inotify_init: 291, inotify_add_watch: 292, inotify_rm_watch: 293,
  openat: 295, mkdirat: 296, mknodat: 297, fchownat: 298, futimesat: 299, fstatat64: 300, unlinkat: 301, renameat: 302, linkat: 303,
  symlinkat: 304, readlinkat: 305, fchmodat: 306, faccessat: 307, pselect6: 308, ppoll: 309, unshare: 310, set_robust_list: 311,
  get_robust_list: 312, splice: 313, getcpu: 318, epoll_pwait: 319, utimensat: 320, signalfd: 321, timerfd_create: 322, eventfd: 323,
  fallocate: 324, timerfd_settime: 325, timerfd_gettime: 326, signalfd4: 327, eventfd2: 328, epoll_create1: 329, dup3: 330, pipe2: 331,
  inotify_init1: 332, preadv: 333, pwritev: 334, prlimit64: 340, sendmmsg: 345, setns: 346, process_vm_readv: 347, sched_setattr: 351,
  sched_getattr: 352, renameat2: 353, seccomp: 354, getrandom: 355, memfd_create: 356, execveat: 358, socket: 359, socketpair: 360,
  bind: 361, connect: 362, listen: 363, accept4: 364, getsockopt: 365, setsockopt: 366, getsockname: 367, getpeername: 368, sendto: 369,
  sendmsg: 370, recvfrom: 371, recvmsg: 372, shutdown: 373, membarrier: 375, copy_file_range: 377, preadv2: 378, pwritev2: 379,
  pkey_mprotect: 380, statx: 383, arch_prctl: 384, rseq: 386, clock_gettime64: 403, clock_settime64: 404, clock_getres_time64: 406,
  clock_nanosleep_time64: 407, timer_gettime64: 408, timer_settime64: 409, timerfd_gettime64: 410, timerfd_settime64: 411,
  utimensat_time64: 412, pselect6_time64: 413, ppoll_time64: 414, recvmmsg_time64: 417, rt_sigtimedwait_time64: 421, futex_time64: 422,
  sched_rr_get_interval_time64: 423, pidfd_open: 434, clone3: 435, close_range: 436, openat2: 437, faccessat2: 439, epoll_pwait2: 441,
};
const NAME = []; for (const [k, v] of Object.entries(NR)) if (!NAME[v]) NAME[v] = k;

// ---- signals (i386) ----
const SIGNUM = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17 };

class Thread {
  constructor(tid) { this.tid = tid; this.ctx = null; this.state = 'run'; this.wait = null; this.tls = new Map(); this.clearTid = 0; this.sigmask = 0n; this.result = 0; this.robust = 0; }
}

class Proc {
  constructor(m, B, opts) {
    this.m = m; this.B = B; this.mem = new X.Mem(m); this.opts = opts || {};
    this.log = opts.log || ((s) => console.error(s));
    this.threads = []; this.cur = null; this.exited = false; this.exitCode = 0;
    this.sigact = new Map();          // sig -> {handler, flags, restorer, mask}
    this.fdNonblock = new Map();      // fd -> bool cache (cleared on close/fcntl)
    this.epolls = new Map();          // fd -> Map(fd -> {events, data_lo, data_hi})
    this.trace = !!opts.trace; this.counts = new Map(); this.unknown = new Map();
    this.timeSys = 0; this.nsys = 0;
    this.slice = opts.slice || 8;     // ms per thread before preemption
  }

  // ======== bounce arena ========
  a0() { this.top = this.B.base; }
  alloc(n) { const p = this.top; this.top = (this.top + n + 15) & ~15; if (this.top > this.B.base + this.B.size) throw new Error('x86: bounce arena exhausted (' + n + ')'); return p; }
  bu8() { return this.B.u8(); }
  bdv() { const u = this.B.u8(); if (this._bdvBuf !== u.buffer || this._bdvLen !== u.byteLength) { this._bdvBuf = u.buffer; this._bdvLen = u.byteLength; this._bdv = new DataView(u.buffer, u.byteOffset, u.byteLength); } return this._bdv; }
  cin(gva, n) { const p = this.alloc(n); if (!n) return p; const b = this.mem.read(gva, n, this.bu8().subarray(p, p + n)); return b ? p : -1; }
  cinStr(gva) { const s = this.mem.cstr(gva); if (!s) return -1; const p = this.alloc(s.length + 1); const u = this.bu8(); u.set(s, p); u[p + s.length] = 0; return p; }
  cout(p, gva, n) { if (n > 0) return this.mem.write(gva, this.bu8().slice(p, p + n)); return true; }
  call(name, ...a) { const t = this.times; if (!t) return this.B.call(name, ...a); const t0 = monoMs(); try { return this.B.call(name, ...a); } finally { const d = monoMs() - t0; t.kcalls++; t.kms += d; const k = this.kslow || (this.kslow = new Map()); k.set(name, (k.get(name) || 0) + d); } }
  str(gva) { const s = this.mem.cstr(gva); return s ? td.decode(s) : null; }

  // ======== process start ========
  // path: the walios path; argv/envp: arrays of strings
  exec(path, argv, envp) {
    const t0 = monoMs();
    this.exePath = path;
    { // POSIX shared memory lives in /dev/shm (chromium creates its shared regions there)
      this.a0(); const p = this.alloc(16), b = te.encode('/dev/shm'); this.bu8().set(b, p); this.bu8()[p + b.length] = 0;
      this.call('SYS_mkdirat', -100, p, 0o1777); }
    const exeF = this.openFile(path); if (typeof exeF === 'number') throw new Error(path + ': cannot open (errno ' + -exeF + ')');
    const exe = X.loadElfImage(this.mem, exeF, 0x56555000);
    let interp = null;
    if (exe.interpPath) {
      const ip = this.opts.interpPrefix ? this.opts.interpPrefix + exe.interpPath : exe.interpPath;
      const iF = this.openFile(ip); if (typeof iF === 'number') throw new Error(exe.interpPath + ': cannot open interpreter (errno ' + -iF + ')');
      interp = X.loadElfImage(this.mem, iF, 0);
    }
    this.mem.brkBase = this.mem.brkEnd = X.roundUp(exe.end);
    // (leave room for brk to grow: mmap allocations come from above, below mmapTop)
    const ids = { uid: this.call('SYS_getuid'), gid: this.call('SYS_getgid') };
    const sp = X.setupStack(this.mem, exe, interp, argv, envp, path, ids);
    const t = new Thread(this.pid = this.call('SYS_getpid'));
    this.threads.push(t); this.cur = t;
    const m = this.m;
    for (let r = 0; r < 8; r++) m.setReg(r, 0);
    m.setReg(ESP, sp);
    m.eip = interp ? interp.elf.entry + interp.bias : exe.elf.entry + exe.bias;
    m.setEflags(0x202);
    this.execMs = monoMs() - t0;
    if (this.trace) this.log(`[x86] exec ${path} entry=${m.eip.toString(16)} interp=${exe.interpPath || '-'} sp=${sp.toString(16)} (${this.execMs.toFixed(1)} ms)`);
  }

  // a file the loader / mmap reads lazily: an fd parked high (>= 900) so the guest's own fd
  // numbering is untouched
  openFile(path) {
    this.a0();
    const p = this.alloc(path.length * 3 + 1); const b = te.encode(path); this.bu8().set(b, p); this.bu8()[p + b.length] = 0;
    let fd = this.call('SYS_openat', -100, p, 0x80000 /*O_CLOEXEC*/, 0);
    if (fd < 0) return fd;
    return this.fileOfFd(fd, true, path);
  }
  fileOfFd(fd, own, path) {
    // one parked fd per file (dev, ino, size, mtime): ld.so maps every library 4-5 times
    this.a0(); const st = this.alloc(144);
    if (this.call('SYS_fstat', fd, st) < 0) return -E.BADF;
    const d = this.bdv();
    const key = d.getBigUint64(st, true) + ':' + d.getBigUint64(st + 8, true) + ':' + d.getBigInt64(st + 48, true) + ':' + d.getBigInt64(st + 88, true) + ':' + d.getBigInt64(st + 96, true);
    const size = Number(d.getBigInt64(st + 48, true));
    if (!this.fileCache) this.fileCache = new Map();
    const hit = this.fileCache.get(key);
    if (hit) { if (own) this.call('SYS_close', fd); return hit; }
    let hi = this.call('SYS_fcntl', fd, 1030 /*F_DUPFD_CLOEXEC*/, 900);
    if (hi < 0) hi = fd; else if (own) this.call('SYS_close', fd);
    if (!path) {
      const lp = this.alloc(32), b = te.encode('/proc/self/fd/' + hi); this.bu8().set(b, lp); this.bu8()[lp + b.length] = 0;
      const out = this.alloc(512); const n = this.call('SYS_readlinkat', -100, lp, out, 511);
      path = n > 0 ? td.decode(this.bu8().slice(out, out + n)) : 'fd' + fd;
    }
    const self = this;
    if (!this.pageCache) this.pageCache = new Map();
    const idKey = d.getBigUint64(st, true) + ':' + d.getBigUint64(st + 8, true);
    if (!this.pageCache.has(idKey)) this.pageCache.set(idKey, new Map());
    const f = {
      fd: hi, size, path, pages: this.pageCache.get(idKey),
      retain() {},
      read(off, len) {
        len = Math.max(0, Math.min(len, size - off));
        const out = new Uint8Array(len); let k = 0;
        while (k < len) {
          const save = self.top; self.a0();
          const n = Math.min(len - k, 4 << 20), p = self.alloc(n);
          const r = self.call('SYS_pread64', hi, p, n, off + k);
          if (r <= 0) { self.top = save; break; }
          out.set(self.bu8().subarray(p, p + r), k); k += r; self.top = save;
        }
        return out.subarray(0, k);
      },
    };
    this.fileCache.set(key, f);
    return f;
  }

  // ======== run loop ========
  async run() {
    const m = this.m;
    let sliceStart = monoMs(), lastYield = sliceStart;
    this.runStart = sliceStart;
    const T = this.times = { cpu: 0, trap: 0, idle: 0, kcalls: 0, kms: 0, yields: 0 };
    const C = this.mem.cover; let lastArm = monoMs(), icPrev = m.u32[X.G.instruction_counter >> 2];
    this.insns = 0;
    while (!this.exited) {
      const a0 = monoMs();
      const r = m.run();
      const a1 = monoMs(); T.cpu += a1 - a0;
      { const ic = m.u32[X.G.instruction_counter >> 2]; this.insns += (ic - icPrev) >>> 0; icPrev = ic; }
      if (C) {   // eip sampling, ~one sample per v86 time slice (weighted by its CPU time)
        const x = this.mem.findVma(m.eip); const k = x ? this.mem.coverKey(x, m.eip >>> 12) : '?';
        C.samples.set(k, (C.samples.get(k) || 0) + (a1 - a0));
        if (a1 - lastArm > 300) { C.rearms += this.mem.rearmCode(); lastArm = monoMs(); }
      }
      if (r === true) { this.trap(); T.trap += monoMs() - a1; }
      else if (r === 'hlt') { this.log('[x86] cpu halted at ' + m.eip.toString(16)); this.fatal(SIGNUM.SIGILL); }
      const now = monoMs();
      // never switch threads while the CPU is inside a trap stub (ring 0, between the
      // interrupt and its `out`): that state is half kernel and the trap frame is shared
      if (this.threads.length > 1 && now - sliceStart >= this.slice && m.u8[X.G.cpl] === 3) { this.preempt(); sliceStart = monoMs(); }
      if (now - lastYield >= 20 || (m.jitPending && now - lastYield >= 4)) { await this.yieldLoop(); lastYield = monoMs(); }
    }
    return this.exitCode;
  }
  yieldLoop() { return new Promise((res) => { if (typeof MessageChannel !== 'undefined') { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); res(); }; c.port2.postMessage(0); } else setImmediate(res); }); }

  // every trap is first turned back into user state (eip = the instruction after int 0x80, or
  // the faulting one), so a thread's saved context is always plain user-mode registers
  trap() {
    const m = this.m, mem = this.mem, f = m.trapFrame();
    if (this.trace && f.vec !== 0x80) this.log(`[x86] trap vec=${f.vec} err=${f.err} eip=${f.eip.toString(16)} esp=${f.esp.toString(16)} cr2=${(m.i32[(X.G.cr >> 2) + 2] >>> 0).toString(16)}`);
    if (f.vec === 0x80) { m.toUser(f.eip, f.esp, f.eflags); this.syscall(); return; }
    m.toUser(f.eip, f.esp, f.eflags);
    if (f.vec === 14) {
      const cr2 = m.i32[(X.G.cr >> 2) + 2] >>> 0;
      if (mem.fault(cr2, !!(f.err & 2), f.eip)) { if (this.trace) { const x = mem.findVma(cr2); this.log(`[x86]   mapped ${x && x.name} foff=${x && x.foff.toString(16)} s=${x && x.s.toString(16)} bytes@eip=${[...(mem.read(f.eip, 8) || [])].map((b) => b.toString(16)).join(' ')}`); } return; }
      this.log(`[x86] SIGSEGV: ${(f.err & 2) ? 'write' : 'read'} at 0x${cr2.toString(16)} eip=0x${f.eip.toString(16)} tid=${this.cur.tid}`);
      this.dumpRegs();
      this.fatal(SIGNUM.SIGSEGV); return;
    }
    if (f.vec === 3 && mem.breaks) {
      const b = mem.breaks.find((x) => x.va === ((f.eip - 1) >>> 0));
      if (b) {
        b.hits = (b.hits || 0) + 1;
        const esp = m.reg(ESP) >>> 0, args = [1, 2, 3, 4].map((k) => (mem.r32(esp + 4 * k) >>> 0));
        if (b.hits <= 40) this.log(`[x86] break ${b.file}+${b.off.toString(16)} #${b.hits} tid=${this.cur.tid} ret=${this.where(mem.r32(esp) >>> 0)} args=${args.map((a) => a.toString(16)).join(',')} a0 in ${this.where(args[0])}`);
        if (b.orig !== 0x55) { this.log('[x86] breakpoint needs a push ebp at the target'); this.fatal(5); return; }
        m.setReg(ESP, esp - 4); mem.w32(esp - 4, m.reg(EBP)); m.eip = (f.eip) >>> 0;   // emulate the replaced push ebp
        return;
      }
    }
    const code = mem.read(f.eip, 16) || new Uint8Array(0);
    const names = { 0: 'SIGFPE (#DE divide error)', 6: 'SIGILL (#UD invalid opcode)', 13: 'SIGSEGV (#GP)', 7: 'SIGFPE (#NM)', 16: 'SIGFPE (#MF)', 19: 'SIGFPE (#XM SIMD)', 3: 'SIGTRAP (int3)' };
    this.log(`[x86] ${names[f.vec] || 'exception ' + f.vec} err=${f.err} at eip=0x${f.eip.toString(16)} bytes=${[...code].map((x) => x.toString(16).padStart(2, '0')).join(' ')}`);
    this.dumpRegs();
    this.fatal(f.vec === 0 || f.vec === 16 || f.vec === 19 ? SIGNUM.SIGFPE : f.vec === 6 ? SIGNUM.SIGILL : f.vec === 3 ? SIGNUM.SIGTRAP : SIGNUM.SIGSEGV);
  }
  where(va) {
    const x = this.mem.findVma(va >>> 0); if (!x) return '?';
    if (x.file) return (x.file.path || 'file') + '+0x' + (x.foff + (va - x.s)).toString(16);
    return x.name + '+0x' + (va - x.s).toString(16);
  }
  dumpRegs() {
    const m = this.m, r = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'].map((n, i) => n + '=' + (m.reg(i) >>> 0).toString(16));
    this.log('[x86]   ' + r.join(' ') + ' gs=' + m.gsSel().toString(16) + ' gsbase=' + (m.i32[(X.G.segment_offsets >> 2) + 5] >>> 0).toString(16));
    // a short backtrace via ebp
    let bp = m.reg(EBP) >>> 0; const bt = [];
    for (let i = 0; i < 12 && bp; i++) { const ret = this.mem.r32(bp + 4), nb = this.mem.r32(bp); if (ret === undefined || nb === undefined) break; bt.push((ret >>> 0).toString(16)); if ((nb >>> 0) <= bp) break; bp = nb >>> 0; }
    if (bt.length) this.log('[x86]   bt: ' + bt.map((h) => this.where(parseInt(h, 16))).join(' '));
    this.log('[x86]   eip in ' + this.where(m.eip) + ' esp in ' + this.where(m.reg(ESP)));
    { const x = this.mem.findVma(m.eip); const g = this.mem.read(m.eip, 16);
      if (x && x.file && g) { const f = x.file.read(x.foff + (m.eip - x.s), 16); const hex = (b) => [...b].map((c) => c.toString(16).padStart(2, '0')).join(' ');
        this.log('[x86]   code guest ' + hex(g) + (hex(g) === hex(f) ? ' (= file)' : ' != file ' + hex(f))); } }
  }
  trapReturn() {}   // (the machine is already in user state: see trap())
  // debug: every present page of a read-only file mapping must equal the file
  verifyFilePages() {
    const mem = this.mem; let bad = 0, checked = 0;
    for (const x of mem.vmas) {
      if (!x.file || (x.prot & PROT_WRITE)) continue;
      for (let va = x.s; va < x.e; va += PAGE) {
        const f = mem.frameOf[va >>> 12]; if (!f) continue;
        const want = x.file.read(x.foff + (va - x.s), PAGE); const got = this.m.phys.subarray(f << 12, (f << 12) + PAGE);
        checked++;
        for (let i = 0; i < PAGE; i++) { const w = i < want.length ? want[i] : 0; if (got[i] !== w) { bad++; if (bad <= 12) this.log(`[x86] verify: ${x.file.path}+0x${(x.foff + (va - x.s) + i).toString(16)} va=0x${(va + i).toString(16)} guest=${got[i].toString(16)} file=${w.toString(16)} prot=${x.prot}`); break; } }
      }
    }
    this.log(`[x86] verify: ${checked} read-only file pages, ${bad} differ`);
    // frame ownership: each frame mapped by at most one page, never while free; PTEs agree
    const owner = new Map(); let alias = 0, freeMapped = 0, pteBad = 0;
    const free = new Set(mem.freeFrames);
    for (let vp = 0; vp < (1 << 20); vp++) {
      const f = mem.frameOf[vp]; if (!f) continue;
      if (owner.has(f)) { alias++; if (alias <= 8) this.log(`[x86] verify: frame ${f.toString(16)} mapped at ${(owner.get(f) << 12 >>> 0).toString(16)} AND ${(vp << 12 >>> 0).toString(16)} (${this.where(vp << 12 >>> 0)})`); }
      else owner.set(f, vp);
      if (free.has(f)) { freeMapped++; if (freeMapped <= 8) this.log(`[x86] verify: frame ${f.toString(16)} at ${(vp << 12 >>> 0).toString(16)} is on the free list`); }
      const pt = this.m.ptOf[vp >>> 10];
      const e = pt ? this.m.phys32[(pt >> 2) + (vp & 1023)] : 0;
      if ((e & 1) && (e >>> 12) !== f) { pteBad++; if (pteBad <= 8) this.log(`[x86] verify: PTE of ${(vp << 12 >>> 0).toString(16)} -> ${(e >>> 12).toString(16)}, frameOf says ${f.toString(16)}`); }
    }
    for (const pt of this.m.ptOf) if (pt && owner.has(pt >>> 12)) this.log(`[x86] verify: page-table frame ${(pt >>> 12).toString(16)} is also mapped as data`);
    // glibc's link maps (ld.so 2.41 i386: _r_debug at +0x367cc; link_map offsets from _dl_addr)
    const ld = mem.vmas.find((x) => x.file && /ld-linux\.so\.2$/.test(x.file.path) && x.foff === 0);
    if (ld) {
      const r32 = (a) => (mem.r32(a) >>> 0);
      let l = r32(ld.s + 0x367cc + 4), n = 0;
      while (l && n++ < 80) {
        const nameP = r32(l + 4); const nm = nameP ? (this.str(nameP) || '?') : '';
        const symDyn = r32(l + 0x38), dptr = symDyn ? r32(symDyn + 4) : 0;
        this.log(`[x86] map ${l.toString(16)} '${nm}' l_addr=${r32(l).toString(16)} symtab_dyn=${symDyn.toString(16)} d_ptr=${dptr.toString(16)} nbuckets=${r32(l + 0x188)} buckets=${r32(l + 0x198).toString(16)} chain0=${r32(l + 0x19c).toString(16)} flags=${(r32(l + 0x1a4) >>> 16 & 0xff).toString(16)}`);
        l = r32(l + 12);
      }
    }
    this.log(`[x86] verify: ${owner.size} mapped frames, ${alias} aliased, ${freeMapped} free-but-mapped, ${pteBad} PTE mismatches`);
  }
  fatal(sig) {
    this.log(`[x86] killed by signal ${sig}`);
    if (this.opts.verify) this.verifyFilePages();
    this.exitSig = sig;
    this.exitAll(128 + sig, sig);
  }
  exitAll(code, sig) {
    this.exited = true; this.exitCode = code;
    if (this.opts.onExit) this.opts.onExit(code, sig);
  }

  // ======== syscalls ========
  syscall() {
    const m = this.m, nr = m.reg(EAX) >>> 0;
    const a = [m.reg(EBX), m.reg(ECX), m.reg(EDX), m.reg(ESI), m.reg(EDI), m.reg(EBP)];
    this.nsys++;
    if (this.opts.stats) this.counts.set(nr, (this.counts.get(nr) || 0) + 1);
    const h = SYS[nr];
    let r;
    this.a0();
    try {
      if (!h) {
        this.unknown.set(nr, (this.unknown.get(nr) || 0) + 1);
        if (this.unknown.get(nr) <= 2) this.log(`[x86] unimplemented syscall ${nr} (${NAME[nr] || '?'}) -> ENOSYS`);
        r = -E.NOSYS;
      } else r = h.call(this, ...a);
    } catch (e) {
      if (e && e.x86exit) return;          // the process (or thread) is gone
      if (e && e.isProcExit) throw e;      // the kernel ended us (exit_group, a fatal signal)
      this.log(`[x86] syscall ${NAME[nr] || nr} threw: ${e && e.stack || e}`); r = -E.FAULT;
    }
    if (this.trace) {
      const PATHARG = { 5: 0, 295: 1, 383: 1, 33: 0, 307: 1, 439: 1, 300: 1, 195: 0, 196: 0, 85: 0, 305: 1, 10: 0, 301: 1, 39: 0, 296: 1 };
      const pa = PATHARG[nr] !== undefined ? ' "' + (this.str(a[PATHARG[nr]] >>> 0) || '?') + '"' : '';
      this.log(`[x86] ${this.cur.tid} ${NAME[nr] || nr}(${a.slice(0, (h && h.length) || 3).map((x) => (x >>> 0).toString(16)).join(', ')})${pa} = ${typeof r === 'symbol' ? 'BLOCK' : r}`);
    }
    if (r === BLOCK) { if (!this.inSched) this.schedule(); return; }
    if (this.exited || r === undefined) return;
    m.setReg(EAX, r | 0);
    this.trapReturn();
    if (this.preemptAfter) { this.preemptAfter = false; if (!this.inSched) this.preempt(); }
  }

  // ======== threads ========
  // The current thread stays parked in its syscall trap (registers saved as they are, eip in
  // the stub); waking re-runs the syscall (wait.retry) or completes it with wait.value.
  park(wait) { const t = this.cur; t.state = 'wait'; t.wait = wait; return BLOCK; }
  wake(t, value) { t.state = 'ready'; t.wait = Object.assign(t.wait || {}, { done: true, value }); }
  switchTo(t) {
    if (t === this.cur) return;
    const m = this.m;
    if (this.cur && this.cur.state !== 'dead') this.cur.ctx = m.saveCtx(this.cur.ctx);
    for (const [ent, d] of t.tls) m.setTls(ent, d.base, d.limit, d.flags);
    m.loadCtx(t.ctx);
    this.cur = t;
  }
  // resume thread t (now current) whose syscall was parked
  resumeParked(t) {
    const w = t.wait; t.wait = null; t.state = 'run';
    if (w && w.done) {
      if (w.value === BLOCK) { this.syscall(); return; }   // re-run
      this.m.setReg(EAX, w.value | 0); this.trapReturn(); return;
    }
    this.syscall();
  }
  runnable() { return this.threads.filter((t) => t.state === 'run' || t.state === 'ready'); }
  // pick the next thread to run; if none can run, block in ONE walios poll for everything
  schedule() {
    const outer = !this.inSched; this.inSched = true;
    try {
      for (;;) {
        if (this.exited) return;
        if (!this.threads.length) { this.exitAll(this.exitCode, 0); return; }
        this.pollTimeouts();
        const i0 = Math.max(0, this.threads.indexOf(this.cur));
        let ran = false;
        for (let k = 1; k <= this.threads.length; k++) {
          const t = this.threads[(i0 + k) % this.threads.length];
          if (t.state === 'ready' || t.state === 'run') {
            this.switchTo(t);
            if (t.state === 'ready') this.resumeParked(t);
            if (this.exited) return;
            if (this.cur && this.cur.state === 'run') return;
            ran = true; break;   // it parked again: rescan
          }
        }
        if (ran) continue;
        this.idleWait();
      }
    } finally { if (outer) this.inSched = false; }
  }
  preempt() {
    this.pollTimeouts(); this.pollFdsNow();
    const nxt = this.threads.find((x) => x !== this.cur && (x.state === 'run' || x.state === 'ready'));
    if (!nxt) return;
    const i = this.threads.indexOf(this.cur); if (i >= 0) { this.threads.splice(i, 1); this.threads.push(this.cur); }
    this.schedule();
  }
  pollTimeouts() {
    const now = monoMs();
    for (const t of this.threads) if (t.state === 'wait' && t.wait.deadline !== undefined && t.wait.deadline <= now) {
      const w = t.wait; this.wake(t, w.onTimeout !== undefined ? w.onTimeout : -E.TIMEDOUT);
    }
  }
  // fd waits of parked threads, polled without blocking (called at preemption points)
  pollFdsNow() { if (this.threads.some((t) => t.state === 'wait' && t.wait.fds)) this.idleWait(0); }
  // block until a parked thread can continue (fd readiness or a deadline)
  idleWait(forceTimeout) {
    const waiters = this.threads.filter((t) => t.state === 'wait');
    let deadline = Infinity; const fds = [];
    for (const t of waiters) {
      if (t.wait.deadline !== undefined) deadline = Math.min(deadline, t.wait.deadline);
      if (t.wait.fds) for (const f of t.wait.fds) fds.push([f[0], f[1], t]);
    }
    let tmo = forceTimeout !== undefined ? forceTimeout : (deadline === Infinity ? -1 : Math.max(0, Math.ceil(deadline - monoMs())));
    if (!fds.length && tmo < 0) {
      // every thread waits on a futex only: a deadlock unless a signal comes. Sleep in slices.
      tmo = 1000;
    }
    const save = this.top; this.a0();
    const p = this.alloc(fds.length * 8 + 8), dv = this.bdv();
    fds.forEach(([fd, ev], i) => { dv.setInt32(p + i * 8, fd, true); dv.setInt16(p + i * 8 + 4, ev, true); dv.setInt16(p + i * 8 + 6, 0, true); });
    const i0 = monoMs();
    const r = this.call('SYS_poll', p, fds.length, tmo);
    if (this.times) this.times.idle += monoMs() - i0;
    if (r > 0) {
      const dv2 = this.bdv();
      fds.forEach(([fd, ev, t], i) => { const re = dv2.getInt16(p + i * 8 + 6, true); if (re && t.state === 'wait') this.wake(t, BLOCK); });
    }
    this.top = save;
    this.pollTimeouts();
  }

  // a blocking-capable operation on fd: if other threads could run, check readiness first and
  // park instead of blocking the whole process
  mayBlock(fd, ev, deadline) {
    if (this.threads.length <= 1) return false;
    if (this.isNonblock(fd)) return false;
    const save = this.top;
    const p = this.alloc(8), dv = this.bdv(); dv.setInt32(p, fd, true); dv.setInt16(p + 4, ev, true); dv.setInt16(p + 6, 0, true);
    const r = this.call('SYS_poll', p, 1, 0); this.top = save;
    if (r !== 0) return false;     // ready (or error: let the real call report it)
    this.park({ fds: [[fd, ev]], deadline, retry: true });
    return true;
  }
  // true = a read/write on fd never waits: O_NONBLOCK, or a regular file / directory
  // a non-blocking receive (MSG_DONTWAIT or an O_NONBLOCK socket) with nothing to read is
  // EAGAIN; walios' recvfrom answered 0 (= EOF) for MSG_PEEK|MSG_DONTWAIT and blocked on an
  // O_NONBLOCK socket. Chromium probes a fresh connection exactly that way.
  recvWouldBlock(fd, flags) {
    if (!(flags & 0x40)) { const fl = this.call('SYS_fcntl', fd, 3, 0); if (fl < 0 || !(fl & 0x800)) return false; }
    const save = this.top;
    const p = this.alloc(8), dv = this.bdv(); dv.setInt32(p, fd, true); dv.setInt16(p + 4, 1, true); dv.setInt16(p + 6, 0, true);
    const r = this.call('SYS_poll', p, 1, 0); const re = this.bdv().getInt16(p + 6, true); this.top = save;
    return r === 0 && !(re & 0x18);
  }
  isNonblock(fd) {
    let v = this.fdNonblock.get(fd);
    if (v === undefined) {
      const fl = this.call('SYS_fcntl', fd, 3, 0); v = fl >= 0 && !!(fl & 0x800);
      let reg = false;
      if (fl >= 0) { const save = this.top; const st = this.alloc(144); if (this.call('SYS_fstat', fd, st) >= 0) { const mode = this.bdv().getUint32(st + 24, true) & 0o170000; if (mode === 0o100000 || mode === 0o040000) reg = true; } this.top = save; }
      if (reg) v = true;
      (this.fdRegular || (this.fdRegular = new Map())).set(fd, reg);
      this.fdNonblock.set(fd, v);
    }
    return v;
  }
  newThread(tid) { const t = new Thread(tid); this.threads.push(t); return t; }
  threadExit(code) {
    const t = this.cur;
    if (t.clearTid) { this.mem.w32(t.clearTid, 0); this.futexWake(t.clearTid, 0x7FFFFFFF); }
    t.state = 'dead';
    this.threads = this.threads.filter((x) => x !== t);
    if (!this.threads.length) { this.exitAll(code & 0xFF, 0); return; }
    this.cur = null;
    this.schedule();
  }
  futexWake(uaddr, n) {
    let k = 0;
    for (const t of this.threads) {
      if (k >= n) break;
      if (t.state === 'wait' && t.wait.futex === uaddr) { this.wake(t, 0); k++; }
    }
    return k;
  }
}

// ======== helpers for handlers ========
function tsToMs(p, at, t64) {
  // timespec (old: 2 x i32; time64: 2 x i64) in guest memory -> ms
  if (!at) return undefined;
  const b = p.mem.read(at, t64 ? 16 : 8); if (!b) return null;
  const dv = new DataView(b.buffer);
  const s = t64 ? Number(dv.getBigInt64(0, true)) : dv.getInt32(0, true), ns = t64 ? Number(dv.getBigInt64(8, true)) : dv.getInt32(4, true);
  return s * 1000 + ns / 1e6;
}
function writeTs(p, at, ms, t64) {
  const s = Math.floor(ms / 1000), ns = Math.floor((ms - s * 1000) * 1e6);
  const b = new Uint8Array(t64 ? 16 : 8), dv = new DataView(b.buffer);
  if (t64) { dv.setBigInt64(0, BigInt(s), true); dv.setBigInt64(8, BigInt(ns), true); } else { dv.setInt32(0, s, true); dv.setInt32(4, ns, true); }
  return p.mem.write(at, b);
}
function clockMs(id) { return (id === 1 || id === 4 || id === 7 || id === 2 || id === 3) ? monoMs() : nowEpochMs(); }
// WALI kstat (x86_64 layout, 144 bytes at bounce p) -> i386 struct stat64 (96 bytes)
function kstatToStat64(dv, p) {
  const o = new Uint8Array(96), w = new DataView(o.buffer);
  const g64 = (off) => dv.getBigUint64(p + off, true);
  w.setBigUint64(0, g64(0), true);
  w.setUint32(12, Number(g64(8) & 0xFFFFFFFFn), true);
  w.setUint32(16, dv.getUint32(p + 24, true), true);
  w.setUint32(20, Number(g64(16) & 0xFFFFFFFFn), true);
  w.setUint32(24, dv.getUint32(p + 28, true), true); w.setUint32(28, dv.getUint32(p + 32, true), true);
  w.setBigUint64(32, g64(40), true);
  w.setBigInt64(44, dv.getBigInt64(p + 48, true), true);
  w.setUint32(52, Number(g64(56) & 0xFFFFFFFFn), true);
  w.setBigUint64(56, g64(64), true);
  w.setUint32(64, Number(g64(72) & 0xFFFFFFFFn), true); w.setUint32(68, Number(g64(80)), true);
  w.setUint32(72, Number(g64(88) & 0xFFFFFFFFn), true); w.setUint32(76, Number(g64(96)), true);
  w.setUint32(80, Number(g64(104) & 0xFFFFFFFFn), true); w.setUint32(84, Number(g64(112)), true);
  w.setBigUint64(88, g64(8), true);
  return o;
}
// old struct stat (i386, 64 bytes)
function kstatToStat32(dv, p) {
  const o = new Uint8Array(64), w = new DataView(o.buffer); const g64 = (off) => dv.getBigUint64(p + off, true);
  w.setUint32(0, Number(g64(0) & 0xFFFFFFFFn), true); w.setUint32(4, Number(g64(8) & 0xFFFFFFFFn), true);
  w.setUint16(8, dv.getUint32(p + 24, true), true); w.setUint16(10, Number(g64(16)), true);
  w.setUint16(12, dv.getUint32(p + 28, true), true); w.setUint16(14, dv.getUint32(p + 32, true), true);
  w.setUint32(16, Number(g64(40) & 0xFFFFFFFFn), true); w.setUint32(20, Number(dv.getBigInt64(p + 48, true)), true);
  w.setUint32(24, 4096, true); w.setUint32(28, Number(g64(64)), true);
  w.setUint32(32, Number(g64(72)), true); w.setUint32(40, Number(g64(88)), true); w.setUint32(48, Number(g64(104)), true);
  return o;
}
// kstat -> struct statx (256 bytes)
function kstatToStatx(dv, p) {
  const o = new Uint8Array(256), w = new DataView(o.buffer); const g64 = (off) => dv.getBigUint64(p + off, true);
  w.setUint32(0, 0x7FF, true);                     // stx_mask: BASIC_STATS
  w.setUint32(4, Number(g64(56)), true);           // blksize
  w.setUint32(16, Number(g64(16)), true);          // nlink
  w.setUint32(20, dv.getUint32(p + 28, true), true); w.setUint32(24, dv.getUint32(p + 32, true), true);
  w.setUint16(28, dv.getUint32(p + 24, true), true);
  w.setBigUint64(32, g64(8), true); w.setBigUint64(40, g64(48), true); w.setBigUint64(48, g64(64), true);
  const ts = (off, src) => { w.setBigInt64(off, dv.getBigInt64(p + src, true), true); w.setUint32(off + 8, Number(g64(src + 8)), true); };
  ts(64, 72); ts(80, 104); ts(96, 104); ts(112, 88);   // atime, btime(=ctime), ctime, mtime
  const dev = g64(0), rdev = g64(40);
  const maj = (d) => Number(((d >> 32n) & 0xfffff000n) | ((d >> 8n) & 0xfffn)), min = (d) => Number(((d >> 12n) & 0xffffff00n) | (d & 0xffn));
  w.setUint32(128, maj(rdev), true); w.setUint32(132, min(rdev), true); w.setUint32(136, maj(dev), true); w.setUint32(140, min(dev), true);
  return o;
}
function statCall(p, kind, dirfd, pathVa, flags, outVa, fd) {
  const st = p.alloc(144);
  let r;
  if (kind === 'fd') r = p.call('SYS_fstat', fd, st);
  else {
    const sp = p.cinStr(pathVa); if (sp < 0) return -E.FAULT;
    if (!(p.bu8()[sp]) && (flags & 0x1000)) r = p.call('SYS_fstat', dirfd, st);   // AT_EMPTY_PATH
    else r = p.call('SYS_newfstatat', dirfd, sp, st, flags & 0x100);
  }
  return r < 0 ? r : st;
}

// ======== the syscall table: SYS[nr] = function(ebx, ecx, edx, esi, edi, ebp) ========
const SYS = [];
const def = (name, fn) => { if (NR[name] === undefined) throw new Error('no NR ' + name); SYS[NR[name]] = fn; };
const pass = (name, wali, ...shape) => def(name, function (...a) { return this.call(wali || ('SYS_' + name), ...a.slice(0, shape.length || a.length)); });
const U = (x) => x >>> 0;

// -- process / identity --
def('exit', function (code) { this.threadExit(code); throw { x86exit: true }; });
def('exit_group', function (code) { this.exitAll(code & 0xFF, 0); throw { x86exit: true }; });   // (the worker tells the kernel)
def('getpid', function () { return this.pid; });
def('gettid', function () { return this.cur.tid; });
def('getppid', function () { return this.call('SYS_getppid'); });
for (const n of ['getuid', 'getgid', 'geteuid', 'getegid']) { def(n, function () { return this.call('SYS_' + n); }); def(n + '32', function () { return this.call('SYS_' + n); }); }
def('getresuid32', function (a, b, c) { const u = this.call('SYS_getuid'); for (const x of [a, b, c]) if (x) this.mem.w32(x, u); return 0; });
def('getresgid32', function (a, b, c) { const u = this.call('SYS_getgid'); for (const x of [a, b, c]) if (x) this.mem.w32(x, u); return 0; });
for (const n of ['setuid32', 'setgid32', 'setresuid32', 'setresgid32', 'setreuid32', 'setregid32', 'setgroups32']) def(n, function () { return 0; });
def('getgroups32', function () { return 0; });
def('getpgrp', function () { return this.call('SYS_getpgid', 0); });
def('getpgid', function (pid) { return this.call('SYS_getpgid', pid); });
def('setpgid', function (a, b) { return this.call('SYS_setpgid', a, b); });
def('getsid', function (a) { return this.call('SYS_getsid', a); });
def('setsid', function () { return this.call('SYS_setsid'); });
def('umask', function (m) { return this.call('SYS_umask', m); });
def('set_tid_address', function (p) { this.cur.clearTid = U(p); return this.cur.tid; });
def('set_robust_list', function (h) { this.cur.robust = U(h); return 0; });
def('get_robust_list', function () { return -E.NOSYS; });
def('rseq', function () { return -E.NOSYS; });
def('personality', function () { return 0; });
def('prctl', function (opt, a2) {
  if (opt === 15 /*PR_SET_NAME*/) { const s = this.cinStr(a2); return s < 0 ? -E.FAULT : this.call('SYS_prctl', 15, s, 0, 0, 0); }
  if (opt === 16) { return this.mem.write(U(a2), te.encode('x86\0')) ? 0 : -E.FAULT; }
  if (opt === 38 || opt === 22 || opt === 4 || opt === 1 || opt === 36 || opt === 59) return 0;   // NO_NEW_PRIVS, SECCOMP?, DUMPABLE, PDEATHSIG, CHILD_SUBREAPER, ...
  return -E.INVAL;
});
def('capget', function () { return 0; });
def('uname', function (buf) {
  const o = new Uint8Array(390);
  ['Linux', 'walios', '6.1.0-walios', '#1 SMP walios x86 user mode', 'i686', '(none)'].forEach((s, i) => o.set(te.encode(s), i * 65));
  return this.mem.write(U(buf), o) ? 0 : -E.FAULT;
});
def('sysinfo', function (buf) {
  const o = new Uint8Array(64), w = new DataView(o.buffer);
  w.setInt32(0, Math.floor(monoMs() / 1000), true); w.setUint32(16, this.m.memBytes, true); w.setUint32(20, Math.max(0, this.m.memBytes - this.mem.nextFrame * 4096), true);
  w.setUint16(40, 1, true); w.setUint32(52, 1, true);
  return this.mem.write(U(buf), o) ? 0 : -E.FAULT;
});
def('getrlimit', function (res, out) { const o = new Uint8Array(8), w = new DataView(o.buffer); const v = res === 7 ? 1024 : res === 3 ? (8 << 20) : 0xFFFFFFFF; w.setUint32(0, v, true); w.setUint32(4, res === 7 ? 4096 : 0xFFFFFFFF, true); return this.mem.write(U(out), o) ? 0 : -E.FAULT; });
SYS[NR.ugetrlimit] = SYS[NR.getrlimit];
def('setrlimit', function () { return 0; });
def('prlimit64', function (pid, res, nw, old) {
  if (old) { const o = new Uint8Array(16), w = new DataView(o.buffer);
    const cur = res === 7 ? 1024n : res === 3 ? 8388608n : 0xFFFFFFFFFFFFFFFFn, max = res === 7 ? 4096n : 0xFFFFFFFFFFFFFFFFn;
    w.setBigUint64(0, cur, true); w.setBigUint64(8, max, true); if (!this.mem.write(U(old), o)) return -E.FAULT; }
  return 0;
});
def('getrusage', function (who, out) { return this.mem.write(U(out), new Uint8Array(72)) ? 0 : -E.FAULT; });
def('times', function (out) { if (out) this.mem.write(U(out), new Uint8Array(16)); return Math.floor(monoMs() / 10); });
def('getpriority', function () { return 20; });
def('setpriority', function () { return 0; });
def('sched_yield', function () { if (this.threads.length > 1) { this.preemptAfter = true; } return 0; });
def('sched_getaffinity', function (pid, len, mask) { const n = Math.min(len, 4); const o = new Uint8Array(n); o[0] = 1; return this.mem.write(U(mask), o) ? n : -E.FAULT; });
def('sched_setaffinity', function () { return 0; });
def('sched_getscheduler', function () { return 0; });
def('sched_setscheduler', function () { return 0; });
def('sched_getparam', function (pid, p) { this.mem.w32(U(p), 0); return 0; });
def('sched_setparam', function () { return 0; });
def('sched_get_priority_max', function () { return 0; });
def('sched_get_priority_min', function () { return 0; });
def('sched_getattr', function () { return -E.NOSYS; });
def('getcpu', function (cpu, node) { if (cpu) this.mem.w32(U(cpu), 0); if (node) this.mem.w32(U(node), 0); return 0; });
def('membarrier', function (cmd) { return cmd === 0 ? 0 : 0; });
def('seccomp', function () { return -E.INVAL; });
def('unshare', function () { return -E.PERM; });

// -- time --
def('time', function (t) { const s = Math.floor(nowEpochMs() / 1000); if (t) this.mem.w32(U(t), s); return s; });
def('gettimeofday', function (tv) { if (tv) { const ms = nowEpochMs(), s = Math.floor(ms / 1000); const o = new Uint8Array(8), w = new DataView(o.buffer); w.setInt32(0, s, true); w.setInt32(4, Math.floor((ms - s * 1000) * 1000), true); if (!this.mem.write(U(tv), o)) return -E.FAULT; } return 0; });
def('clock_gettime', function (id, ts) { return writeTs(this, U(ts), clockMs(id), false) ? 0 : -E.FAULT; });
def('clock_gettime64', function (id, ts) { return writeTs(this, U(ts), clockMs(id), true) ? 0 : -E.FAULT; });
def('clock_getres', function (id, ts) { if (ts) writeTs(this, U(ts), 0.001, false); return 0; });
def('clock_getres_time64', function (id, ts) { if (ts) writeTs(this, U(ts), 0.001, true); return 0; });
function sleepFor(p, ms) {
  if (!(ms > 0)) return 0;
  if (p.threads.length > 1) return p.park({ deadline: monoMs() + ms, onTimeout: 0 });
  const save = p.top; const ts = p.alloc(16), dv = p.bdv();
  dv.setBigInt64(ts, BigInt(Math.floor(ms / 1000)), true); dv.setBigInt64(ts + 8, BigInt(Math.floor((ms % 1000) * 1e6)), true);
  const r = p.call('SYS_nanosleep', ts, 0); p.top = save; return r < 0 ? r : 0;
}
def('nanosleep', function (req) { const ms = tsToMs(this, U(req), false); if (ms === null) return -E.FAULT; return sleepFor(this, ms); });
function clockNanosleep(p, id, flags, req, t64) {
  let ms = tsToMs(p, U(req), t64); if (ms === null) return -E.FAULT;
  if (flags & 1) ms = ms - clockMs(id);
  return sleepFor(p, ms);
}
def('clock_nanosleep', function (id, fl, req) { return clockNanosleep(this, id, fl, req, false); });
def('clock_nanosleep_time64', function (id, fl, req) { return clockNanosleep(this, id, fl, req, true); });

// -- memory --
def('brk', function (addr) {
  const m = this.mem; addr = U(addr);
  if (!addr || addr < m.brkBase) return m.brkEnd;
  const cur = X.roundUp(m.brkEnd), want = X.roundUp(addr);
  if (want > cur) { if (m.overlaps(cur, want)) return m.brkEnd; m.map(cur, want - cur, PROT_READ | PROT_WRITE, 0x22, null, 0, '[heap]'); }
  else if (want < cur) m.unmapRange(want, cur);
  m.brkEnd = addr; return addr;
});
function doMmap(p, addr, len, prot, flags, fd, off) {
  const m = p.mem; addr = U(addr); len = X.roundUp(U(len));
  if (!len) return -E.INVAL;
  const FIXED = 0x10, ANON = 0x20, NOREPLACE = 0x100000;
  let at;
  if (flags & (FIXED | NOREPLACE)) { if (addr & 0xFFF) return -E.INVAL; at = addr; if ((flags & NOREPLACE) && m.overlaps(at, at + len)) return -E.EXIST; }
  else { at = m.findFree(len, addr ? X.trunc(addr) : 0); if (at < 0) return -E.NOMEM; }
  let file = null;
  if (!(flags & ANON)) {
    if (fd < 0) return -E.BADF;
    file = p.fileOfFd(fd, false);
    if (flags & 1 /*MAP_SHARED*/ && prot & PROT_WRITE) {
      // a shared writable file mapping: memfd / shm. Pages are shared with every other mapping of
      // the same file (fileShared, by fd identity).
      file.shared = true;
    }
  }
  m.map(at, len, prot, flags, file, off, file ? 'file' : 'anon');
  return at;
}
def('mmap2', function (addr, len, prot, flags, fd, pgoff) { return doMmap(this, addr, len, prot, flags, fd, U(pgoff) * 4096); });
def('mmap', function (args) { const b = this.mem.read(U(args), 24); if (!b) return -E.FAULT; const w = new DataView(b.buffer); return doMmap(this, w.getUint32(0, true), w.getUint32(4, true), w.getInt32(8, true), w.getInt32(12, true), w.getInt32(16, true), w.getUint32(20, true)); });
def('munmap', function (addr, len) { addr = U(addr); if (addr & 0xFFF) return -E.INVAL; this.mem.unmapRange(addr, addr + X.roundUp(U(len))); return 0; });
def('mprotect', function (addr, len, prot) { addr = U(addr); if (addr & 0xFFF) return -E.INVAL; this.mem.protect(addr, addr + X.roundUp(U(len)), prot); return 0; });
def('pkey_mprotect', function (addr, len, prot) { return SYS[NR.mprotect].call(this, addr, len, prot); });
def('madvise', function (addr, len, adv) {
  addr = U(addr); const e = addr + X.roundUp(U(len));
  if (adv === 4 /*DONTNEED*/ || adv === 8 /*FREE*/) {
    // anonymous private pages read back as zero: drop the frames
    for (let vp = addr >>> 12; vp < e >>> 12; vp++) { const f = this.mem.frameOf[vp]; if (f) { const x = this.mem.findVma((vp << 12) >>> 0); if (x && !x.file) { this.mem.frameOf[vp] = 0; this.mem.dropFrame(f); this.mem.setPte(vp, 0, 0); } } }
    this.mem.flush();
  }
  return 0;
});
def('mremap', function (old, olen, nlen, flags, naddr) {
  const m = this.mem; old = U(old); olen = X.roundUp(U(olen)); nlen = X.roundUp(U(nlen));
  const x = m.findVma(old); if (!x) return -E.FAULT;
  if (nlen <= olen) { if (nlen < olen) m.unmapRange(old + nlen, old + olen); return old; }
  if (!m.overlaps(old + olen, old + nlen) && !(flags & 2)) { m.map(old + olen, nlen - olen, x.prot, x.flags, x.file, x.foff + olen, x.name); return old; }
  if (!(flags & 1)) return -E.NOMEM;
  const at = (flags & 2) ? U(naddr) : m.findFree(nlen); if (at < 0) return -E.NOMEM;
  // move frames
  m.map(at, nlen, x.prot, x.flags, x.file, x.foff, x.name);
  for (let i = 0; i < olen >>> 12; i++) { const f = m.frameOf[(old >>> 12) + i]; if (f) { m.frameOf[(old >>> 12) + i] = 0; m.frameOf[(at >>> 12) + i] = f; m.setPte((at >>> 12) + i, f, x.prot); m.setPte((old >>> 12) + i, 0, 0); } }
  m.vmas = m.vmas.filter((v) => !(v.s >= old && v.e <= old + olen)); m.unmapRange(old, old + olen);
  m.flush();
  return at;
});
def('msync', function () { return 0; });
def('mlock', function () { return 0; });
def('munlock', function () { return 0; });
def('mincore', function (addr, len, vec) { const n = X.roundUp(U(len)) >>> 12; const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = this.mem.frameOf[(U(addr) >>> 12) + i] ? 1 : 0; return this.mem.write(U(vec), o) ? 0 : -E.FAULT; });

// -- TLS / segments --
function readUserDesc(p, ud) { const b = p.mem.read(U(ud), 16); if (!b) return null; const w = new DataView(b.buffer); return { entry: w.getInt32(0, true), base: w.getUint32(4, true), limit: w.getUint32(8, true), flags: w.getUint32(12, true) }; }
function applyUserDesc(p, t, d, ud) {
  let ent = d.entry;
  if (ent === -1) { for (let e = X.GDT_TLS0; e < X.GDT_TLS0 + 3; e++) if (!t.tls.has(e)) { ent = e; break; } if (ent === -1) return -E.BUSY; p.mem.w32(U(ud), ent); }
  if (ent < X.GDT_TLS0 || ent > X.GDT_TLS0 + 2) return -E.INVAL;
  // flags: seg_32bit(1) contents(2) read_exec_only(8) limit_in_pages(16) seg_not_present(32) useable(64)
  const g = (d.flags & 16) ? 1 : 0, db = (d.flags & 1) ? 1 : 0;
  const v = { base: d.base, limit: d.limit, flags: (g << 3) | (db << 2) | ((d.flags & 64) ? 1 : 0) };
  t.tls.set(ent, v);
  if (t === p.cur) p.m.setTls(ent, v.base, v.limit, v.flags);
  return 0;
}
def('set_thread_area', function (ud) {
  const d = readUserDesc(this, ud); if (!d) return -E.FAULT;
  const r = applyUserDesc(this, this.cur, d, ud);
  if (r === 0) { const sel = this.m.gsSel(); if ((sel >> 3) === ((d.entry === -1 ? this.mem.r32(U(ud)) : d.entry))) this.m.loadGs(sel); }
  return r;
});
def('get_thread_area', function () { return -E.NOSYS; });
def('modify_ldt', function () { return -E.NOSYS; });
def('arch_prctl', function () { return -E.INVAL; });

// -- signals (bookkeeping; delivery of async signals is not done yet) --
def('rt_sigaction', function (sig, act, old, sz) {
  if (sig < 1 || sig > 64 || sig === 9 || sig === 19) return -E.INVAL;
  if (old) { const o = new Uint8Array(20), w = new DataView(o.buffer); const c = this.sigact.get(sig); if (c) { w.setUint32(0, c.handler, true); w.setUint32(4, c.flags, true); w.setUint32(8, c.restorer, true); w.setBigUint64(12, c.mask, true); } if (!this.mem.write(U(old), o)) return -E.FAULT; }
  if (act) {
    const b = this.mem.read(U(act), 20); if (!b) return -E.FAULT; const w = new DataView(b.buffer);
    const a = { handler: w.getUint32(0, true), flags: w.getUint32(4, true), restorer: w.getUint32(8, true), mask: w.getBigUint64(12, true) };
    this.sigact.set(sig, a);
    // tell the kernel about SIG_IGN / SIG_DFL so it does not kill us for an ignored SIGPIPE
    if (a.handler <= 1) {
      const kp = this.alloc(32); this.bu8().fill(0, kp, kp + 32); this.bdv().setInt32(kp, a.handler === 1 ? 1 : 0, true);
      this.call('SYS_rt_sigaction', sig, kp, 0, 8);
    } else if (sig === 13 || sig === 17 || sig === 28 || sig === 23) {
      const kp = this.alloc(32); this.bu8().fill(0, kp, kp + 32); this.bdv().setInt32(kp, 1, true);
      this.call('SYS_rt_sigaction', sig, kp, 0, 8);   // a handled SIGPIPE/SIGCHLD/SIGWINCH/SIGURG: ignore at the kernel for now
    }
  }
  return 0;
});
def('sigaction', function () { return -E.NOSYS; });
def('rt_sigprocmask', function (how, set, old, sz) {
  const t = this.cur;
  if (old) { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, t.sigmask, true); if (!this.mem.write(U(old), o)) return -E.FAULT; }
  if (set) { const b = this.mem.read(U(set), 8); if (!b) return -E.FAULT; const v = new DataView(b.buffer).getBigUint64(0, true);
    if (how === 0) t.sigmask |= v; else if (how === 1) t.sigmask &= ~v; else if (how === 2) t.sigmask = v; else return -E.INVAL; }
  return 0;
});
def('sigprocmask', function () { return 0; });
def('rt_sigpending', function (set) { this.mem.write(U(set), new Uint8Array(8)); return 0; });
def('sigaltstack', function (ss, old) { if (old) this.mem.write(U(old), Uint8Array.of(0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0)); return 0; });
def('rt_sigsuspend', function () { return this.park({}); });
def('pause', function () { return this.park({}); });
def('rt_sigtimedwait', function () { return -E.AGAIN; });
def('rt_sigtimedwait_time64', function () { return -E.AGAIN; });
def('rt_sigreturn', function () { this.log('[x86] rt_sigreturn without a delivered signal'); return -E.NOSYS; });
def('sigreturn', function () { return -E.NOSYS; });
def('tgkill', function (tgid, tid, sig) {
  if (sig === 0) return 0;
  const a = this.sigact.get(sig);
  if (sig === 6 || !a || a.handler === 0) { this.log(`[x86] tgkill(${tid}, ${sig}): default action -> exit`); this.fatal(sig); throw { x86exit: true }; }
  if (a.handler === 1) return 0;
  this.log(`[x86] tgkill(${tid}, ${sig}) with a handler: not delivered (signals TODO)`); return 0;
});
def('tkill', function (tid, sig) { return SYS[NR.tgkill].call(this, this.pid, tid, sig); });
def('kill', function (pid, sig) {
  if ((pid === this.pid || pid === 0) && sig) return SYS[NR.tgkill].call(this, this.pid, this.pid, sig);
  return this.call('SYS_kill', pid, sig);
});

// -- threads --
def('clone', function (flags, newsp, ptid, tls, ctid) {
  flags = U(flags);
  const CLONE_VM = 0x100, CLONE_THREAD = 0x10000, SETTLS = 0x80000, PARENT_SETTID = 0x100000, CHILD_CLEARTID = 0x200000, CHILD_SETTID = 0x1000000;
  if (!(flags & CLONE_VM) || !(flags & CLONE_THREAD)) {
    if ((flags & 0xFF) === 17 && !(flags & CLONE_VM)) return -E.NOSYS;   // fork(): not yet
    return -E.NOSYS;
  }
  this.tidSeq = (this.tidSeq || 0) + 1;
  const tid = this.pid * 1000 + this.tidSeq;
  const t = this.newThread(tid);
  const m = this.m, parent = this.cur;
  for (const [k, v] of parent.tls) t.tls.set(k, Object.assign({}, v));
  if (flags & SETTLS) { const d = readUserDesc(this, tls); if (!d) return -E.FAULT; const r = applyUserDesc(this, t, d, tls); if (r) return r; }
  // the child's registers: the parent's at this trap, returned to user mode with eax=0 on newsp
  const saved = m.saveCtx();
  m.setReg(EAX, 0); if (newsp) m.setReg(ESP, U(newsp));
  t.ctx = m.saveCtx();
  m.loadCtx(saved);
  if (flags & PARENT_SETTID) this.mem.w32(U(ptid), tid);
  if (flags & CHILD_SETTID) this.mem.w32(U(ctid), tid);
  if (flags & CHILD_CLEARTID) t.clearTid = U(ctid);
  t.state = 'run'; t.sigmask = parent.sigmask;
  return tid;
});
def('clone3', function () { return -E.NOSYS; });
def('fork', function () { return -E.NOSYS; });
def('vfork', function () { return -E.NOSYS; });
function futex(p, uaddr, op, val, tmo, uaddr2, val3, t64) {
  uaddr = U(uaddr); const cmd = op & 0x7F;
  switch (cmd) {
    case 0: case 9: {   // WAIT, WAIT_BITSET
      const cur = p.mem.r32(uaddr); if (cur === undefined) return -E.FAULT;
      if (cur !== val) return -E.AGAIN;
      let deadline;
      if (tmo) { const ms = tsToMs(p, U(tmo), t64); if (ms === null) return -E.FAULT; deadline = cmd === 9 || (op & 256) ? (ms - clockMs((op & 256) ? 0 : 1) + monoMs()) : monoMs() + ms; }
      if (p.threads.length <= 1 && deadline === undefined) { p.log('[x86] futex wait with one thread and no timeout: deadlock'); return -E.AGAIN; }
      return p.park({ futex: uaddr, deadline });
    }
    case 1: case 10: return p.futexWake(uaddr, val);
    case 3: case 4: {   // REQUEUE / CMP_REQUEUE: wake val, move the rest to uaddr2
      if (cmd === 4 && p.mem.r32(uaddr) !== val3) return -E.AGAIN;
      const n = p.futexWake(uaddr, val); let k = 0;
      const lim = U(tmo);   // val2 travels in the timeout slot
      for (const t of p.threads) if (t.state === 'wait' && t.wait.futex === uaddr && k < lim) { t.wait.futex = U(uaddr2); k++; }
      return n + k;
    }
    case 5: {   // WAKE_OP
      const oparg = (val3 >> 12) & 0xFFF, cmparg = val3 & 0xFFF, opc = (val3 >>> 28) & 7, cmpc = (val3 >>> 24) & 15;
      const arg = (val3 >>> 31) ? (1 << oparg) : oparg;
      const old = p.mem.r32(U(uaddr2)); if (old === undefined) return -E.FAULT;
      const nv = [arg, old + arg, old | arg, old & ~arg, old ^ arg][opc]; p.mem.w32(U(uaddr2), nv);
      let n = p.futexWake(uaddr, val);
      const c = [old === cmparg, old !== cmparg, old < cmparg, old <= cmparg, old > cmparg, old >= cmparg][cmpc];
      if (c) n += p.futexWake(U(uaddr2), U(tmo));
      return n;
    }
    case 6: case 8: {   // LOCK_PI, TRYLOCK_PI: the word holds the owner's tid (| FUTEX_WAITERS)
      const cur = p.mem.r32(uaddr); if (cur === undefined) return -E.FAULT;
      const tid = p.cur.tid;
      if ((cur & 0x3FFFFFFF) === 0) { p.mem.w32(uaddr, tid | (cur & 0x80000000)); return 0; }
      if ((cur & 0x3FFFFFFF) === tid) return -35;   // EDEADLK
      if (cmd === 8) return -E.AGAIN;
      p.mem.w32(uaddr, cur | 0x80000000);
      let deadline; if (tmo) { const ms = tsToMs(p, U(tmo), t64); if (ms === null) return -E.FAULT; deadline = ms - nowEpochMs() + monoMs(); }
      return p.park({ futex: uaddr, pi: true, deadline });
    }
    case 7: {   // UNLOCK_PI: hand the lock to the first waiter
      const cur = p.mem.r32(uaddr); if (cur === undefined) return -E.FAULT;
      if ((cur & 0x3FFFFFFF) !== p.cur.tid) return -E.PERM;
      const ws = p.threads.filter((t) => t.state === 'wait' && t.wait.futex === uaddr && t.wait.pi);
      if (!ws.length) { p.mem.w32(uaddr, 0); return 0; }
      p.mem.w32(uaddr, ws[0].tid | (ws.length > 1 ? 0x80000000 : 0));
      p.wake(ws[0], 0);
      return 0;
    }
    default: p.log('[x86] futex op ' + op + ' unsupported'); return -E.NOSYS;
  }
}
def('futex', function (u, op, val, tmo, u2, v3) { return futex(this, u, op, val, tmo, u2, v3, false); });
def('futex_time64', function (u, op, val, tmo, u2, v3) { return futex(this, u, op, val, tmo, u2, v3, true); });

// -- files --
const pathCall = (wali) => function (path, ...rest) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call(wali, p, ...rest); };
const atCall = (wali) => function (dirfd, path, ...rest) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call(wali, dirfd, p, ...rest); };
def('open', function (path, flags, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.fixOpen(this.call('SYS_openat', -100, p, flags, mode)); });
def('openat', function (dirfd, path, flags, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.fixOpen(this.call('SYS_openat', dirfd, p, flags, mode)); });
def('creat', function (path, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_openat', -100, p, 0x241, mode); });
Proc.prototype.fixOpen = function (fd) { if (fd >= 0) this.fdNonblock.delete(fd); return fd; };
def('openat2', function () { return -E.NOSYS; });
def('close', function (fd) { this.fdNonblock.delete(fd); this.epolls.delete(fd); if (this.seals) this.seals.delete(fd); return this.call('SYS_close', fd); });
def('close_range', function (a, b, fl) { return -E.NOSYS; });
def('read', function (fd, buf, n) {
  n = U(n);
  if (this.isNonblock(fd) && !this.fdRegular.get(fd) && this.recvWouldBlock(fd, 0x40)) return -E.AGAIN;   // (walios blocked here)
  if (this.mayBlock(fd, 1)) return BLOCK;
  const p = this.alloc(Math.min(n, 16 << 20)); const r = this.call('SYS_read', fd, p, Math.min(n, 16 << 20));
  if (r > 0 && !this.cout(p, U(buf), r)) return -E.FAULT; return r;
});
def('write', function (fd, buf, n) {
  n = U(n); const p = this.cin(U(buf), Math.min(n, 16 << 20)); if (p < 0) return -E.FAULT;
  return this.call('SYS_write', fd, p, Math.min(n, 16 << 20));
});
def('pread64', function (fd, buf, n, lo, hi) { n = Math.min(U(n), 16 << 20); const p = this.alloc(n); const r = this.call('SYS_pread64', fd, p, n, U(lo) + U(hi) * 4294967296); if (r > 0 && !this.cout(p, U(buf), r)) return -E.FAULT; return r; });
def('pwrite64', function (fd, buf, n, lo, hi) { n = Math.min(U(n), 16 << 20); const p = this.cin(U(buf), n); if (p < 0) return -E.FAULT; return this.call('SYS_pwrite64', fd, p, n, U(lo) + U(hi) * 4294967296); });
function iovIn(p, iov, cnt) { const b = p.mem.read(U(iov), cnt * 8); if (!b) return null; const w = new DataView(b.buffer); const out = []; for (let i = 0; i < cnt; i++) out.push([w.getUint32(i * 8, true), w.getUint32(i * 8 + 4, true)]); return out; }
def('readv', function (fd, iov, cnt) {
  const v = iovIn(this, iov, cnt); if (!v) return -E.FAULT;
  if (this.mayBlock(fd, 1)) return BLOCK;
  const tot = Math.min(v.reduce((s, x) => s + x[1], 0), 16 << 20); const p = this.alloc(tot);
  const r = this.call('SYS_read', fd, p, tot); if (r <= 0) return r;
  let k = 0; for (const [b, l] of v) { const n = Math.min(l, r - k); if (n <= 0) break; if (!this.cout(p + k, b, n)) return -E.FAULT; k += n; }
  return r;
});
def('writev', function (fd, iov, cnt) {
  const v = iovIn(this, iov, cnt); if (!v) return -E.FAULT;
  const tot = v.reduce((s, x) => s + x[1], 0); const p = this.alloc(tot); let k = 0;
  for (const [b, l] of v) { if (l && !this.mem.read(b, l, this.bu8().subarray(p + k, p + k + l))) return -E.FAULT; k += l; }
  return this.call('SYS_write', fd, p, tot);
});
def('preadv', function (fd, iov, cnt, lo, hi) {
  const v = iovIn(this, iov, cnt); if (!v) return -E.FAULT;
  const tot = Math.min(v.reduce((s, x) => s + x[1], 0), 16 << 20); const p = this.alloc(tot);
  const r = this.call('SYS_pread64', fd, p, tot, U(lo) + U(hi) * 4294967296); if (r <= 0) return r;
  let k = 0; for (const [b, l] of v) { const n = Math.min(l, r - k); if (n <= 0) break; if (!this.cout(p + k, b, n)) return -E.FAULT; k += n; } return r;
});
def('pwritev', function (fd, iov, cnt, lo, hi) {
  const v = iovIn(this, iov, cnt); if (!v) return -E.FAULT;
  const tot = v.reduce((s, x) => s + x[1], 0); const p = this.alloc(tot); let k = 0;
  for (const [b, l] of v) { if (l && !this.mem.read(b, l, this.bu8().subarray(p + k, p + k + l))) return -E.FAULT; k += l; }
  return this.call('SYS_pwrite64', fd, p, tot, U(lo) + U(hi) * 4294967296);
});
def('lseek', function (fd, off, wh) { return this.call('SYS_lseek', fd, off, wh); });
def('_llseek', function (fd, hi, lo, res, wh) {
  const r = this.call('SYS_lseek', fd, U(hi) * 4294967296 + U(lo), wh); if (r < 0) return r;
  const o = new Uint8Array(8); new DataView(o.buffer).setBigInt64(0, BigInt(r), true); return this.mem.write(U(res), o) ? 0 : -E.FAULT;
});
def('dup', function (fd) { const r = this.call('SYS_dup', fd); if (r >= 0 && this.seals && this.seals.has(fd)) this.seals.set(r, this.seals.get(fd)); return r; });
def('dup2', function (a, b) { this.fdNonblock.delete(b); return this.call('SYS_dup2', a, b); });
def('dup3', function (a, b, f) { this.fdNonblock.delete(b); return this.call('SYS_dup3', a, b, f); });
def('pipe', function (fds) { const p = this.alloc(8); const r = this.call('SYS_pipe2', p, 0); if (r < 0) return r; return this.cout(p, U(fds), 8) ? 0 : -E.FAULT; });
def('pipe2', function (fds, fl) { const p = this.alloc(8); const r = this.call('SYS_pipe2', p, fl); if (r < 0) return r; return this.cout(p, U(fds), 8) ? 0 : -E.FAULT; });
function fcntl(p, fd, cmd, arg) {
  if (cmd === 4 /*F_SETFL*/) p.fdNonblock.delete(fd);
  if (cmd === 1033 || cmd === 1034) {   // F_ADD_SEALS / F_GET_SEALS: memfds only (kept here; walios has no seals)
    const cur = p.seals && p.seals.get(fd);
    if (cur === undefined) return -E.INVAL;
    if (cmd === 1034) return cur;
    if (cur & 1) return -E.PERM;
    p.seals.set(fd, cur | (U(arg) & 0x1F)); return 0;
  }
  if (cmd === 5 || cmd === 6 || cmd === 7 || cmd === 12 || cmd === 13 || cmd === 14 || cmd === 36 || cmd === 37 || cmd === 38) {
    // locks: struct flock (i386 32-bit offsets for 5/6/7, flock64 for 12-14 / OFD 36-38) -> ILP32 flock (64-bit off_t)
    const is64 = cmd >= 12; const b = p.mem.read(U(arg), is64 ? 24 : 16); if (!b) return -E.FAULT; const w = new DataView(b.buffer);
    const k = p.alloc(32), kd = p.bdv();
    kd.setInt16(k, w.getInt16(0, true), true); kd.setInt16(k + 2, w.getInt16(2, true), true);
    kd.setBigInt64(k + 8, is64 ? w.getBigInt64(4, true) : BigInt(w.getInt32(4, true)), true);
    kd.setBigInt64(k + 16, is64 ? w.getBigInt64(12, true) : BigInt(w.getInt32(8, true)), true);
    kd.setInt32(k + 24, is64 ? w.getInt32(20, true) : w.getInt32(12, true), true);
    const kc = cmd === 12 ? 5 : cmd === 13 ? 6 : cmd === 14 ? 7 : cmd;
    const r = p.call('SYS_fcntl', fd, kc, k); if (r < 0) return r;
    if (kc === 5 || kc === 36) { w.setInt16(0, kd.getInt16(k, true), true); if (is64) { w.setBigInt64(4, kd.getBigInt64(k + 8, true), true); w.setBigInt64(12, kd.getBigInt64(k + 16, true), true); w.setInt32(20, kd.getInt32(k + 24, true), true); } else { w.setInt32(4, Number(kd.getBigInt64(k + 8, true)), true); w.setInt32(8, Number(kd.getBigInt64(k + 16, true)), true); w.setInt32(12, kd.getInt32(k + 24, true), true); } p.mem.write(U(arg), b); }
    return r;
  }
  return p.call('SYS_fcntl', fd, cmd, arg);
}
def('fcntl', function (fd, cmd, arg) { return fcntl(this, fd, cmd, arg); });
def('fcntl64', function (fd, cmd, arg) { return fcntl(this, fd, cmd, arg); });
def('flock', function (fd, op) { return this.call('SYS_flock', fd, op); });
def('fsync', function (fd) { return this.call('SYS_fsync', fd); });
def('fdatasync', function (fd) { return this.call('SYS_fdatasync', fd); });
def('ftruncate', function (fd, len) { return this.call('SYS_ftruncate', fd, U(len)); });
def('ftruncate64', function (fd, lo, hi) { return this.call('SYS_ftruncate', fd, U(lo) + U(hi) * 4294967296); });
def('truncate', pathCall('SYS_truncate'));
def('truncate64', function (path, lo, hi) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_truncate', p, U(lo) + U(hi) * 4294967296); });
def('fallocate', function () { return 0; });
def('fadvise64', function () { return 0; });
def('fadvise64_64', function () { return 0; });
def('readahead', function () { return 0; });
def('ioctl', function (fd, req, arg) {
  req = U(req);
  if (req === 0x5413 /*TIOCGWINSZ*/) { const p = this.alloc(8); const r = this.call('SYS_ioctl', fd, req, p); if (r < 0) return r; return this.cout(p, U(arg), 8) ? 0 : -E.FAULT; }
  if (req === 0x5401 /*TCGETS*/) { const p = this.alloc(64); const r = this.call('SYS_ioctl', fd, req, p); if (r < 0) return r; return this.cout(p, U(arg), 36) ? 0 : -E.FAULT; }
  if (req === 0x5402 || req === 0x5403 || req === 0x5404) { const p = this.cin(U(arg), 36); if (p < 0) return -E.FAULT; return this.call('SYS_ioctl', fd, req, p); }
  if (req === 0x541B /*FIONREAD*/ || req === 0x540F /*TIOCGPGRP*/) { const p = this.alloc(8); const r = this.call('SYS_ioctl', fd, req, p); if (r < 0) return r; return this.cout(p, U(arg), 4) ? 0 : -E.FAULT; }
  if (req === 0x5421 /*FIONBIO*/ || req === 0x5410 /*TIOCSPGRP*/ || req === 0x5414) { const p = this.cin(U(arg), 8); if (p < 0) return -E.FAULT; this.fdNonblock.delete(fd); return this.call('SYS_ioctl', fd, req, p); }
  if (req === 0x5451 || req === 0x5450) return this.call('SYS_fcntl', fd, 2, req === 0x5451 ? 1 : 0);   // FIOCLEX / FIONCLEX
  return this.call('SYS_ioctl', fd, req, U(arg));
});
def('stat64', function (path, out) { const st = statCall(this, 'path', -100, path, 0, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStat64(this.bdv(), st)) ? 0 : -E.FAULT; });
def('lstat64', function (path, out) { const st = statCall(this, 'path', -100, path, 0x100, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStat64(this.bdv(), st)) ? 0 : -E.FAULT; });
def('fstat64', function (fd, out) { const st = statCall(this, 'fd', 0, 0, 0, out, fd); if (st < 0) return st; return this.mem.write(U(out), kstatToStat64(this.bdv(), st)) ? 0 : -E.FAULT; });
def('fstatat64', function (dirfd, path, out, fl) { const st = statCall(this, 'path', dirfd, path, fl, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStat64(this.bdv(), st)) ? 0 : -E.FAULT; });
def('stat', function (path, out) { const st = statCall(this, 'path', -100, path, 0, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStat32(this.bdv(), st)) ? 0 : -E.FAULT; });
def('lstat', function (path, out) { const st = statCall(this, 'path', -100, path, 0x100, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStat32(this.bdv(), st)) ? 0 : -E.FAULT; });
def('fstat', function (fd, out) { const st = statCall(this, 'fd', 0, 0, 0, out, fd); if (st < 0) return st; return this.mem.write(U(out), kstatToStat32(this.bdv(), st)) ? 0 : -E.FAULT; });
def('statx', function (dirfd, path, fl, mask, out) { const st = statCall(this, 'path', dirfd, path, fl, out); if (st < 0) return st; return this.mem.write(U(out), kstatToStatx(this.bdv(), st)) ? 0 : -E.FAULT; });
function statfs64(p, st, out) {
  // WALI statfs (x86_64 layout: 8-byte fields) -> i386 statfs64 (84 bytes)
  const d = p.bdv(), o = new Uint8Array(84), w = new DataView(o.buffer);
  w.setUint32(0, Number(d.getBigInt64(st, true)), true); w.setUint32(4, Number(d.getBigInt64(st + 8, true)), true);
  for (let i = 0; i < 5; i++) w.setBigUint64(8 + i * 8, d.getBigUint64(st + 16 + i * 8, true), true);
  w.setBigUint64(48, d.getBigUint64(st + 56, true), true); w.setUint32(56, Number(d.getBigInt64(st + 64, true)), true);
  w.setUint32(60, Number(d.getBigInt64(st + 72, true)), true);
  return p.mem.write(U(out), o) ? 0 : -E.FAULT;
}
def('statfs64', function (path, sz, out) { const pp = this.cinStr(path); if (pp < 0) return -E.FAULT; const st = this.alloc(128); const r = this.call('SYS_statfs', pp, st); return r < 0 ? r : statfs64(this, st, out); });
def('fstatfs64', function (fd, sz, out) { const st = this.alloc(128); const r = this.call('SYS_fstatfs', fd, st); return r < 0 ? r : statfs64(this, st, out); });
def('getdents64', function (fd, buf, n) { n = Math.min(U(n), 1 << 20); const p = this.alloc(n); const r = this.call('SYS_getdents64', fd, p, n); if (r > 0 && !this.cout(p, U(buf), r)) return -E.FAULT; return r; });
def('access', function (path, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_faccessat', -100, p, mode, 0); });
def('faccessat', atCall('SYS_faccessat'));
def('faccessat2', atCall('SYS_faccessat2'));
// /proc/self/exe is the ELF, not walios' x86-stub (chromium finds icudtl.dat & co next to it)
function procExe(p, pathVa, buf, n) {
  const s = p.str(pathVa); if (s === null) return null;
  if (s !== '/proc/self/exe' && s !== '/proc/' + p.pid + '/exe' && s !== '/proc/thread-self/exe') return null;
  const b = te.encode(p.exePath || ''); const k = Math.min(b.length, U(n));
  return p.mem.write(U(buf), b.subarray(0, k)) ? k : -E.FAULT;
}
def('readlink', function (path, buf, n) {
  { const r = procExe(this, U(path), buf, n); if (r !== null) return r; } const p = this.cinStr(path); if (p < 0) return -E.FAULT; const o = this.alloc(U(n)); const r = this.call('SYS_readlinkat', -100, p, o, U(n)); if (r > 0 && !this.cout(o, U(buf), r)) return -E.FAULT; return r; });
def('readlinkat', function (dfd, path, buf, n) {
  { const r = procExe(this, U(path), buf, n); if (r !== null) return r; } const p = this.cinStr(path); if (p < 0) return -E.FAULT; const o = this.alloc(U(n)); const r = this.call('SYS_readlinkat', dfd, p, o, U(n)); if (r > 0 && !this.cout(o, U(buf), r)) return -E.FAULT; return r; });
def('getcwd', function (buf, n) { const o = this.alloc(U(n)); const r = this.call('SYS_getcwd', o, U(n)); if (r < 0) return r; const s = this.bu8().indexOf(0, o) - o + 1; return this.cout(o, U(buf), s) ? s : -E.FAULT; });
def('chdir', pathCall('SYS_chdir'));
def('fchdir', function (fd) { return this.call('SYS_fchdir', fd); });
def('mkdir', function (path, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_mkdirat', -100, p, mode); });
def('mkdirat', atCall('SYS_mkdirat'));
def('rmdir', pathCall('SYS_rmdir'));
def('unlink', function (path) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_unlinkat', -100, p, 0); });
def('unlinkat', atCall('SYS_unlinkat'));
def('rename', function (a, b) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_renameat', -100, p, -100, q); });
def('renameat', function (d1, a, d2, b) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_renameat', d1, p, d2, q); });
def('renameat2', function (d1, a, d2, b, fl) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_renameat2', d1, p, d2, q, fl); });
def('link', function (a, b) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_linkat', -100, p, -100, q, 0); });
def('symlink', function (a, b) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_symlinkat', p, -100, q); });
def('symlinkat', function (a, d, b) { const p = this.cinStr(a), q = this.cinStr(b); if (p < 0 || q < 0) return -E.FAULT; return this.call('SYS_symlinkat', p, d, q); });
def('chmod', function (path, mode) { const p = this.cinStr(path); if (p < 0) return -E.FAULT; return this.call('SYS_fchmodat', -100, p, mode, 0); });
def('fchmod', function (fd, mode) { return this.call('SYS_fchmod', fd, mode); });
def('fchmodat', atCall('SYS_fchmodat'));
def('chown32', function () { return 0; }); def('lchown32', function () { return 0; }); def('fchown32', function () { return 0; }); def('fchownat', function () { return 0; });
def('utimensat', function (dfd, path, times, fl) { const p = path ? this.cinStr(path) : 0; const t = times ? this.cin(U(times), 16) : 0; if (p < 0 || t < 0) return -E.FAULT;
  if (t) { const d = this.bdv(); const k = this.alloc(32); for (let i = 0; i < 2; i++) { d.setBigInt64(k + i * 16, BigInt(d.getInt32(t + i * 8, true)), true); d.setBigInt64(k + i * 16 + 8, BigInt(d.getInt32(t + i * 8 + 4, true)), true); } return this.call('SYS_utimensat', dfd, p, k, fl); }
  return this.call('SYS_utimensat', dfd, p, 0, fl); });
def('utimensat_time64', function (dfd, path, times, fl) { const p = path ? this.cinStr(path) : 0; const t = times ? this.cin(U(times), 32) : 0; if (p < 0 || t < 0) return -E.FAULT; return this.call('SYS_utimensat', dfd, p, t, fl); });
def('sync', function () { return 0; });
def('getxattr', function () { return -95; }); def('lgetxattr', function () { return -95; }); def('fgetxattr', function () { return -95; });
def('listxattr', function () { return 0; }); SYS[233] = function () { return -95; }; def('flistxattr', function () { return 0; });
def('inotify_init', function () { return -E.NOSYS; }); def('inotify_init1', function () { return -E.NOSYS; });
def('memfd_create', function (name, fl) {
  fl = U(fl);
  if (fl & ~(1 | 2 | 4 | 8 | 0x10 | (0x3F << 26))) return -E.INVAL;   // MFD_CLOEXEC ALLOW_SEALING HUGETLB NOEXEC_SEAL EXEC + huge sizes
  if (fl & 4) return -E.INVAL;                                         // no hugetlbfs
  // an anonymous file in /tmp (walios has no memfd); unlinked right away
  this.memfdSeq = (this.memfdSeq || 0) + 1;
  const path = `/tmp/.x86memfd-${this.pid}-${this.memfdSeq}`;
  const p = this.alloc(64); const b = te.encode(path); this.bu8().set(b, p); this.bu8()[p + b.length] = 0;
  const fd = this.call('SYS_openat', -100, p, 0x42 | 0x80000 * ((fl & 1) ? 1 : 0) | 0x80 /*O_EXCL*/, 0o600);
  if (fd >= 0) { this.call('SYS_unlinkat', -100, p, 0); if (!this.seals) this.seals = new Map(); this.seals.set(fd, (fl & 2) ? 0 : 1 /*F_SEAL_SEAL*/); }
  return fd;
});
def('eventfd', function (v) { return this.call('SYS_eventfd2', v, 0); });
def('eventfd2', function (v, fl) { if (U(fl) & ~(1 | 0x800 | 0x80000)) return -E.INVAL; return this.call('SYS_eventfd2', v, fl); });
def('timerfd_create', function (c, fl) { return this.call('SYS_timerfd_create', c, fl); });
def('timerfd_settime64', function (fd, fl, nv, old) { const p = this.cin(U(nv), 32); if (p < 0) return -E.FAULT; const o = old ? this.alloc(32) : 0; const r = this.call('SYS_timerfd_settime', fd, fl, p, o); if (r >= 0 && old) this.cout(o, U(old), 32); return r; });
def('timerfd_settime', function (fd, fl, nv, old) { const b = this.mem.read(U(nv), 16); if (!b) return -E.FAULT; const w = new DataView(b.buffer); const p = this.alloc(32), d = this.bdv(); for (let i = 0; i < 4; i++) d.setBigInt64(p + i * 8, BigInt(w.getInt32(i * 4, true)), true); return this.call('SYS_timerfd_settime', fd, fl, p, 0); });
def('timerfd_gettime64', function (fd, cur) { const o = this.alloc(32); const r = this.call('SYS_timerfd_gettime', fd, o); if (r >= 0) this.cout(o, U(cur), 32); return r; });
def('sendfile64', function (out, inp, offp, n) { return -E.NOSYS; });
def('copy_file_range', function () { return -E.NOSYS; });
def('splice', function () { return -E.NOSYS; });
def('getrandom', function (buf, n, fl) { n = Math.min(U(n), 1 << 20); const p = this.alloc(n); const r = this.call('SYS_getrandom', p, n, fl); if (r > 0 && !this.cout(p, U(buf), r)) return -E.FAULT; return r; });

// -- poll / select / epoll --
function pollCommon(p, fdsVa, nfds, ms) {
  nfds = U(nfds); const n = nfds * 8;
  const fp = p.cin(U(fdsVa), n); if (fp < 0) return -E.FAULT;
  const first = p.call('SYS_poll', fp, nfds, (p.threads.length > 1 || ms === 0) ? 0 : (ms === undefined ? -1 : Math.ceil(ms)));
  if (first !== 0 || ms === 0 || p.threads.length <= 1) { if (first >= 0) p.cout(fp, U(fdsVa), n); return first; }
  // other threads can run: park on these fds
  const d = p.bdv(), fds = [];
  for (let i = 0; i < nfds; i++) { const fd = d.getInt32(fp + i * 8, true); if (fd >= 0) fds.push([fd, d.getInt16(fp + i * 8 + 4, true) | 0x18]); }
  return p.park({ fds, deadline: ms === undefined ? undefined : monoMs() + ms, onTimeout: BLOCK_RETRY_ZERO, retry: true });
}
const BLOCK_RETRY_ZERO = 0;   // a timed-out poll completes with 0
def('poll', function (fds, n, tmo) { return pollCommon(this, fds, n, tmo < 0 ? undefined : tmo); });
def('ppoll', function (fds, n, ts) { const ms = ts ? tsToMs(this, U(ts), false) : undefined; if (ms === null) return -E.FAULT; return pollCommon(this, fds, n, ms); });
def('ppoll_time64', function (fds, n, ts) { const ms = ts ? tsToMs(this, U(ts), true) : undefined; if (ms === null) return -E.FAULT; return pollCommon(this, fds, n, ms); });
function selectCommon(p, nfds, r, w, x, ms) {
  // fd_sets -> pollfds
  const sets = [r, w, x].map((a) => (a ? p.mem.read(U(a), Math.ceil(nfds / 32) * 4) : null));
  const list = [];
  for (let fd = 0; fd < nfds; fd++) { let ev = 0; if (sets[0] && (sets[0][fd >> 3] >> (fd & 7)) & 1) ev |= 1; if (sets[1] && (sets[1][fd >> 3] >> (fd & 7)) & 1) ev |= 4; if (sets[2] && (sets[2][fd >> 3] >> (fd & 7)) & 1) ev |= 2; if (ev) list.push([fd, ev]); }
  const fp = p.alloc(list.length * 8 + 8), d = p.bdv();
  list.forEach(([fd, ev], i) => { d.setInt32(fp + i * 8, fd, true); d.setInt16(fp + i * 8 + 4, ev, true); d.setInt16(fp + i * 8 + 6, 0, true); });
  const res = p.call('SYS_poll', fp, list.length, (p.threads.length > 1 || ms === 0) ? 0 : (ms === undefined ? -1 : Math.ceil(ms)));
  if (res === 0 && ms !== 0 && p.threads.length > 1) return p.park({ fds: list.map(([fd, ev]) => [fd, ev | 0x18]), deadline: ms === undefined ? undefined : monoMs() + ms, onTimeout: 0, retry: true });
  if (res < 0) return res;
  const outs = sets.map((s) => (s ? new Uint8Array(s.length) : null)); let cnt = 0;
  list.forEach(([fd], i) => { const re = d.getInt16(fp + i * 8 + 6, true); if (!re) return;
    if (outs[0] && (re & 0x19)) { outs[0][fd >> 3] |= 1 << (fd & 7); cnt++; } if (outs[1] && (re & 0x0C)) { outs[1][fd >> 3] |= 1 << (fd & 7); cnt++; } if (outs[2] && (re & 2)) { outs[2][fd >> 3] |= 1 << (fd & 7); cnt++; } });
  [r, w, x].forEach((a, i) => { if (a) p.mem.write(U(a), outs[i]); });
  return cnt;
}
def('_newselect', function (n, r, w, x, tv) { let ms; if (tv) { const b = this.mem.read(U(tv), 8); const dv = new DataView(b.buffer); ms = dv.getInt32(0, true) * 1000 + dv.getInt32(4, true) / 1000; } return selectCommon(this, n, r, w, x, ms); });
def('pselect6', function (n, r, w, x, ts) { const ms = ts ? tsToMs(this, U(ts), false) : undefined; return selectCommon(this, n, r, w, x, ms); });
def('pselect6_time64', function (n, r, w, x, ts) { const ms = ts ? tsToMs(this, U(ts), true) : undefined; return selectCommon(this, n, r, w, x, ms); });
// epoll: emulated here on top of poll (the interest list lives in this process), so a thread
// waiting in epoll_wait parks like any other fd waiter. The epoll fd itself is a real fd
// (an eventfd) so the guest's fd numbering and close() work.
def('epoll_create', function () { return SYS[NR.epoll_create1].call(this, 0); });
def('epoll_create1', function (fl) { const fd = this.call('SYS_eventfd2', 0, (fl & 0x80000) ? 0x80000 : 0); if (fd >= 0) this.epolls.set(fd, new Map()); return fd; });
def('epoll_ctl', function (epfd, op, fd, ev) {
  const set = this.epolls.get(epfd); if (!set) return -E.INVAL;
  if (op === 2) { if (!set.delete(fd)) return -E.NOENT; return 0; }
  const b = this.mem.read(U(ev), 12); if (!b) return -E.FAULT; const w = new DataView(b.buffer);
  const e = { events: w.getUint32(0, true), d0: w.getUint32(4, true), d1: w.getUint32(8, true), armed: true };
  if (op === 1) { if (set.has(fd)) return -E.EXIST; set.set(fd, e); return 0; }
  if (op === 3) { if (!set.has(fd)) return -E.NOENT; set.set(fd, e); return 0; }
  return -E.INVAL;
});
function epollWait(p, epfd, evVa, max, ms) {
  const set = p.epolls.get(epfd); if (!set) return -E.INVAL;
  const ents = [...set].filter(([, e]) => e.armed);
  const fp = p.alloc(ents.length * 8 + 8), d = p.bdv();
  ents.forEach(([fd, e], i) => { d.setInt32(fp + i * 8, fd, true); d.setInt16(fp + i * 8 + 4, e.events & 0xFFFF & ~0x10 & ~0x8, true); d.setInt16(fp + i * 8 + 6, 0, true); });
  const block = !(p.threads.length > 1 || ms === 0);
  const r = ents.length || block ? p.call('SYS_poll', fp, ents.length, block ? (ms === undefined ? -1 : Math.ceil(ms)) : 0) : 0;
  if (r < 0) return r;
  if (r === 0) {
    if (ms === 0 || block) return 0;
    return p.park({ fds: ents.map(([fd, e]) => [fd, (e.events & 0xFFFF) | 0x18]), deadline: ms === undefined ? undefined : monoMs() + ms, onTimeout: 0, retry: true });
  }
  const out = new Uint8Array(Math.min(r, max) * 12), w = new DataView(out.buffer); let k = 0;
  ents.forEach(([fd, e], i) => {
    const re = d.getInt16(fp + i * 8 + 6, true) & 0xFFFF; if (!re || k >= max) return;
    w.setUint32(k * 12, re & (e.events | 0x18), true); w.setUint32(k * 12 + 4, e.d0, true); w.setUint32(k * 12 + 8, e.d1, true); k++;
    if (e.events & 0x40000000 /*EPOLLONESHOT*/) e.armed = false;
  });
  if (!p.mem.write(U(evVa), out.subarray(0, k * 12))) return -E.FAULT;
  return k;
}
def('epoll_wait', function (epfd, ev, max, tmo) { return epollWait(this, epfd, ev, max, tmo < 0 ? undefined : tmo); });
def('epoll_pwait', function (epfd, ev, max, tmo) { return epollWait(this, epfd, ev, max, tmo < 0 ? undefined : tmo); });
def('epoll_pwait2', function (epfd, ev, max, ts) { const ms = ts ? tsToMs(this, U(ts), true) : undefined; return epollWait(this, epfd, ev, max, ms); });

// -- sockets (i386: direct syscalls 359.. and the old socketcall multiplexer) --
function sockArgs(p, nr, a) {
  switch (nr) {
    case 'socket': return p.call('SYS_socket', a[0], a[1], a[2]);
    case 'socketpair': { const o = p.alloc(8); const r = p.call('SYS_socketpair', a[0], a[1], a[2], o); if (r < 0) return r; return p.cout(o, U(a[3]), 8) ? 0 : -E.FAULT; }
    case 'bind': case 'connect': {
      const sa = p.cin(U(a[1]), U(a[2])); if (sa < 0) return -E.FAULT;
      if (p.trace) { const d = p.bdv(), fam = d.getUint16(sa, true); p.log(`[x86]   ${nr} fd=${a[0]} fam=${fam} ` + (fam === 2 ? `${p.bu8().slice(sa + 4, sa + 8).join('.')}:${(p.bu8()[sa + 2] << 8) | p.bu8()[sa + 3]}` : fam === 1 ? td.decode(p.bu8().slice(sa + 2, sa + U(a[2]))).replace(/ .*$/s, '') : '')); }
      if (nr === 'connect' && p.mayBlock(a[0], 4)) return BLOCK;
      return p.call('SYS_' + nr, a[0], sa, a[2]);
    }
    case 'listen': return p.call('SYS_listen', a[0], a[1]);
    case 'accept': case 'accept4': {
      if (p.mayBlock(a[0], 1)) return BLOCK;
      const lp = a[2] ? p.cin(U(a[2]), 4) : 0; const len = a[2] ? p.bdv().getUint32(lp, true) : 0; const sa = a[1] ? p.alloc(Math.max(len, 128)) : 0;
      const r = p.call('SYS_accept4', a[0], sa, lp, nr === 'accept4' ? a[3] : 0); if (r < 0) return r;
      if (a[1]) { p.cout(sa, U(a[1]), Math.min(len, p.bdv().getUint32(lp, true))); p.cout(lp, U(a[2]), 4); }
      return r;
    }
    case 'getsockname': case 'getpeername': {
      const lp = p.cin(U(a[2]), 4); if (lp < 0) return -E.FAULT; const len = p.bdv().getUint32(lp, true); const sa = p.alloc(Math.max(len, 128));
      const r = p.call('SYS_' + nr, a[0], sa, lp); if (r < 0) return r; p.cout(sa, U(a[1]), Math.min(len, p.bdv().getUint32(lp, true))); p.cout(lp, U(a[2]), 4); return r;
    }
    case 'setsockopt': { const v = p.cin(U(a[3]), U(a[4])); if (v < 0) return -E.FAULT; return p.call('SYS_setsockopt', a[0], a[1], a[2], v, a[4]); }
    case 'getsockopt': {
      const lp = p.cin(U(a[4]), 4); if (lp < 0) return -E.FAULT; const len = p.bdv().getUint32(lp, true); const v = p.alloc(Math.max(len, 8));
      const r = p.call('SYS_getsockopt', a[0], a[1], a[2], v, lp); if (r < 0) return r; p.cout(v, U(a[3]), Math.min(len, p.bdv().getUint32(lp, true))); p.cout(lp, U(a[4]), 4); return r;
    }
    case 'sendto': {
      const n = Math.min(U(a[2]), 16 << 20); const b = p.cin(U(a[1]), n); const sa = a[4] ? p.cin(U(a[4]), U(a[5])) : 0; if (b < 0 || sa < 0) return -E.FAULT;
      return p.call('SYS_sendto', a[0], b, n, a[3], sa, a[5]);
    }
    case 'recvfrom': {
      if (p.recvWouldBlock(a[0], a[3])) return -E.AGAIN;
      if (!(a[3] & 0x40) && p.mayBlock(a[0], 1)) return BLOCK;
      const n = Math.min(U(a[2]), 16 << 20); const b = p.alloc(n); const lp = a[5] ? p.cin(U(a[5]), 4) : 0; const len = lp ? p.bdv().getUint32(lp, true) : 0; const sa = a[4] ? p.alloc(Math.max(len, 128)) : 0;
      const r = p.call('SYS_recvfrom', a[0], b, n, a[3], sa, lp); if (r < 0) return r;
      if (r > 0 && !p.cout(b, U(a[1]), r)) return -E.FAULT; if (a[4] && lp) { p.cout(sa, U(a[4]), Math.min(len, p.bdv().getUint32(lp, true))); p.cout(lp, U(a[5]), 4); } return r;
    }
    case 'shutdown': return p.call('SYS_shutdown', a[0], a[1]);
    case 'sendmsg': case 'recvmsg': {
      // i386 msghdr == walios ILP32 msghdr: copy the header, its iovecs, name and control
      const mh = p.mem.read(U(a[1]), 28); if (!mh) return -E.FAULT; const w = new DataView(mh.buffer);
      const name = w.getUint32(0, true), namelen = w.getUint32(4, true), iov = w.getUint32(8, true), iovlen = w.getUint32(12, true), ctl = w.getUint32(16, true), ctllen = w.getUint32(20, true);
      const v = iovIn(p, iov, iovlen); if (!v) return -E.FAULT;
      if (nr === 'recvmsg' && p.recvWouldBlock(a[0], a[2])) return -E.AGAIN;
      if (nr === 'recvmsg' && !(a[2] & 0x40) && p.mayBlock(a[0], 1)) return BLOCK;
      const tot = Math.min(v.reduce((s, x) => s + x[1], 0), 16 << 20);
      const kh = p.alloc(28), kiov = p.alloc(8), kb = p.alloc(tot), kn = name ? p.alloc(Math.max(namelen, 128)) : 0, kc = ctl ? p.alloc(ctllen) : 0, d = p.bdv();
      if (nr === 'sendmsg') {
        let k = 0; for (const [b, l] of v) { if (l && !p.mem.read(b, l, p.bu8().subarray(kb + k, kb + k + l))) return -E.FAULT; k += l; }
        if (name && !p.mem.read(name, namelen, p.bu8().subarray(kn, kn + namelen))) return -E.FAULT;
        if (ctl && !p.mem.read(ctl, ctllen, p.bu8().subarray(kc, kc + ctllen))) return -E.FAULT;
      }
      d.setUint32(kh, kn, true); d.setUint32(kh + 4, namelen, true); d.setUint32(kh + 8, kiov, true); d.setUint32(kh + 12, 1, true);
      d.setUint32(kh + 16, kc, true); d.setUint32(kh + 20, ctllen, true); d.setUint32(kh + 24, 0, true);
      d.setUint32(kiov, kb, true); d.setUint32(kiov + 4, tot, true);
      const r = p.call('SYS_' + nr, a[0], kh, a[2]); if (r < 0) return r;
      if (nr === 'recvmsg') {
        let k = 0; for (const [b, l] of v) { const n = Math.min(l, r - k); if (n <= 0) break; if (!p.cout(kb + k, b, n)) return -E.FAULT; k += n; }
        const nl = d.getUint32(kh + 4, true), cl = d.getUint32(kh + 20, true), fl = d.getUint32(kh + 24, true);
        if (name) p.cout(kn, name, Math.min(nl, namelen)); if (ctl && cl) p.cout(kc, ctl, Math.min(cl, ctllen));
        w.setUint32(4, nl, true); w.setUint32(20, cl, true); w.setUint32(24, fl, true); p.mem.write(U(a[1]), mh);
      }
      return r;
    }
  }
  return -E.NOSYS;
}
// sendmmsg / recvmmsg: one sendmsg / recvmsg per entry (i386 mmsghdr = msghdr + u32 len)
function mmsg(p, send, fd, vec, n, fl) {
  let k = 0;
  for (; k < U(n); k++) {
    p.a0();
    const r = sockArgs(p, send ? 'sendmsg' : 'recvmsg', [fd, U(vec) + k * 32, (k && !send) ? (fl | 0x40) : fl]);
    if (r === BLOCK) return k ? k : BLOCK;
    if (r < 0) return k ? k : r;
    p.mem.w32(U(vec) + k * 32 + 28, r);
  }
  return k;
}
def('sendmmsg', function (fd, vec, n, fl) { return mmsg(this, true, fd, vec, n, fl); });
def('recvmmsg_time64', function (fd, vec, n, fl) { return mmsg(this, false, fd, vec, n, fl); });
SYS[337] = function (fd, vec, n, fl) { return mmsg(this, false, fd, vec, n, fl); };   // recvmmsg
for (const n of ['socket', 'socketpair', 'bind', 'connect', 'listen', 'accept4', 'getsockopt', 'setsockopt', 'getsockname', 'getpeername', 'sendto', 'sendmsg', 'recvfrom', 'recvmsg', 'shutdown'])
  def(n, function (...a) { return sockArgs(this, n, a); });
const SOCKCALL = [null, 'socket', 'bind', 'connect', 'listen', 'accept', 'getsockname', 'getpeername', 'socketpair', 'send', 'recv', 'sendto', 'recvfrom', 'shutdown', 'setsockopt', 'getsockopt', 'sendmsg', 'recvmsg', 'accept4', 'recvmmsg', 'sendmmsg'];
def('socketcall', function (call, args) {
  const nm = SOCKCALL[call]; if (!nm) return -E.INVAL;
  const b = this.mem.read(U(args), 24); if (!b) return -E.FAULT; const w = new DataView(b.buffer); const a = [0, 1, 2, 3, 4, 5].map((i) => w.getInt32(i * 4, true));
  if (nm === 'sendmmsg' || nm === 'recvmmsg') return mmsg(this, nm === 'sendmmsg', a[0], a[1], a[2], a[3]);
  if (nm === 'send') return sockArgs(this, 'sendto', [a[0], a[1], a[2], a[3], 0, 0]);
  if (nm === 'recv') return sockArgs(this, 'recvfrom', [a[0], a[1], a[2], a[3], 0, 0]);
  return sockArgs(this, nm, a);
});

// -- processes --
def('wait4', function (pid, st, opt, ru) { const p = this.alloc(8); const r = this.call('SYS_wait4', pid, p, opt, 0); if (r > 0 && st) this.cout(p, U(st), 4); return r; });
def('waitpid', function (pid, st, opt) { return SYS[NR.wait4].call(this, pid, st, opt, 0); });
def('execve', function (path, argv, envp) {
  // hand the new image to the walios kernel (it may be wasm, a script, or another x86 ELF)
  const p = this.cinStr(path); if (p < 0) return -E.FAULT;
  const vec = (va) => { const out = []; for (let i = 0; va; i++) { const q = this.mem.r32(U(va) + i * 4); if (!q) break; out.push(this.cinStr(q >>> 0)); } return out; };
  const av = vec(argv), ev = vec(envp);
  const ap = this.alloc((av.length + 1) * 4), ep = this.alloc((ev.length + 1) * 4), d = this.bdv();
  av.forEach((x, i) => d.setUint32(ap + i * 4, x, true)); d.setUint32(ap + av.length * 4, 0, true);
  ev.forEach((x, i) => d.setUint32(ep + i * 4, x, true)); d.setUint32(ep + ev.length * 4, 0, true);
  return this.call('SYS_execve', p, ap, ep);
});

const exportsX = { Proc, SYS, NR, NAME, BLOCK, E };
root.X86SYS = exportsX;
if (typeof module !== 'undefined' && module.exports) module.exports = exportsX;
})(typeof self !== 'undefined' ? self : globalThis);
