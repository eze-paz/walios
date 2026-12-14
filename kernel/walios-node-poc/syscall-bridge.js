'use strict';
// The guest half of the walios syscall protocol, factored out of node-proc-worker.js
// so the exact same code can be exercised headlessly against a mock kernel
// (test-kernel-vfs.mjs). Wire format mirrors wali-proc-worker.js.

const ARGS = 64, RET = 192, MAXARGS = 16;
const ST_IDLE = 0, ST_REQ = 1, ST_REPLY = 2, ST_DONE = 3, ST_DIE = 4;

class ProcExit { constructor(code) { this.code = code; this.__waliosProcExit = true; } }   // branded: the error paths let the exit unwind pass

// store args -> flip state -> Atomics.wait for the kernel's reply.
function makeHostCall(ctl) {
  const i32 = new Int32Array(ctl);
  const i64 = new BigInt64Array(ctl);
  return function hostCall(idx, args) {
    // After the end of the process (DONE: it reported its exit) nothing serves this block any
    // more; a syscall from code still unwinding would wait forever -- and a worker blocked in
    // Atomics.wait never flushes what it posted, so its exit report to a parent thread was
    // lost with it. Unwind instead.
    if (Atomics.load(i32, 0) === ST_DONE) throw new ProcExit(Atomics.load(i32, 3) & 0xff);
    const n = Math.min(args.length, MAXARGS);
    for (let k = 0; k < n; k++) {
      const a = args[k];
      i64[(ARGS >> 3) + k] = (typeof a === 'bigint') ? a : BigInt(Math.trunc(a));
    }
    Atomics.store(i32, 2, n);
    Atomics.store(i32, 1, idx);
    Atomics.store(i32, 0, ST_REQ);
    Atomics.notify(i32, 0);
    for (;;) {
      const st = Atomics.load(i32, 0);
      if (st === ST_REPLY) break;
      if (st === ST_DIE || st === ST_DONE) throw new ProcExit(Atomics.load(i32, 3) & 0xff);
      Atomics.wait(i32, 0, st);
    }
    const ret = i64[RET >> 3];
    Atomics.store(i32, 0, ST_IDLE);
    return ret;
  };
}

// Bump allocator inside the shared memory. The kernel reads guest pointers straight
// out of memory.buffer, so anything passed by pointer must live there.
function makeArena(mem, base) {
  let top = base;
  const api = {
    u8: () => new Uint8Array(mem.buffer),
    dv: () => new DataView(mem.buffer),
    reset: () => { top = base; },
    alloc(n) { const p = top; top = (top + n + 7) & ~7; return p; },
    bytes(b) { const p = api.alloc(b.length); new Uint8Array(mem.buffer).set(b, p); return p; },
    // A short ASCII string (nearly every path) goes in byte by byte; anything else through
    // TextEncoder (encodeInto will not write into shared memory). Was 16% of a statSync.
    cstr(s) {
      const L = s.length;
      if (L <= 512) {
        let ascii = true; for (let i = 0; i < L; i++) if (s.charCodeAt(i) > 0x7f) { ascii = false; break; }
        if (ascii) { const p = api.alloc(L + 1), u8 = new Uint8Array(mem.buffer); for (let i = 0; i < L; i++) u8[p + i] = s.charCodeAt(i); u8[p + L] = 0; return p; }
      }
      const b = new TextEncoder().encode(s);
      const p = api.alloc(b.length + 1);
      const u8 = new Uint8Array(mem.buffer);
      u8.set(b, p); u8[p + b.length] = 0;
      return p;
    },
  };
  return api;
}

// THE canonical syscall list. mkstub.mjs builds node-stub.wasm from it and every
// harness derives its `names` from it, so the stub's imports and the tests cannot
// drift apart -- which they did: sockets and getrandom were in the stub but missing
// from the test harnesses, and crypto.randomBytes failed only under test.
const SYSCALL_NAMES = [
  // files
  'open', 'openat', 'close', 'read', 'write', 'lseek', 'fstat', 'stat', 'lstat',
  'newfstatat', 'mkdir', 'rmdir', 'unlink', 'getdents64', 'access', 'rename',
  'ftruncate', 'fsync', 'readlink', 'chdir', 'getcwd',
  // descriptors / terminals
  'ioctl', 'dup', 'fcntl',
  // sockets -- net and http ride on these
  'socket', 'connect', 'bind', 'listen', 'accept4', 'sendto', 'recvfrom',
  'setsockopt', 'getsockopt', 'shutdown',
  // processes -- child_process rides on these. posix_spawn is NOT a Linux syscall:
  // fork()/vfork() in this kernel snapshot a wasm image (asyncify stack + linear
  // memory) that a JS process does not have, so fork+exec is unavailable to us by
  // construction. The kernel serves this instead: make a new pid directly, then reap
  // it with the ordinary wait4.
  // socketpair, not pipe2, for the IPC channel: fork()'s channel is BIDIRECTIONAL
  // (parent send -> child, child send -> parent) and a pipe only goes one way.
  'posix_spawn', 'wait4', 'pipe2', 'dup2', 'dup3', 'poll', 'kill', 'socketpair',
  // identity -- process.pid/ppid/umask/getuid were constants; the kernel has them for every guest
  'getpid', 'getppid', 'umask', 'getuid', 'geteuid', 'getgid', 'getegid',
  'getsockname', 'getpeername',
  // the rest of the file API node's fs binding needs (links, modes, owners, times, vectors)
  'symlink', 'link', 'chmod', 'fchmod', 'chown', 'fchown', 'lchown', 'utimensat', 'truncate',
  'fdatasync', 'pread64', 'pwrite64', 'readv', 'statfs',
  // signal handlers (process.on('SIGTERM')): registered with the kernel like any guest's
  'rt_sigaction',
  // misc
  'getrandom', 'exit_group', 'exit',
];

// The non-SYS_ imports WALI uses for argv and exit.
// __get_init_envfile is how a guest receives its ENVIRONMENT: the kernel writes the
// env to /.wali_env_<pid> as newline-separated K=V and copies that PATH into the
// buffer. Without it our process.env was a hardcoded three-entry object, so anything
// the parent set was invisible -- which is why fork()'s NODE_CHANNEL_FD never arrived.
const WALI_NAMES = ['__cl_get_argc', '__cl_get_argv_len', '__cl_copy_argv', '__proc_exit', '__get_init_envfile', '__wasm_thread_spawn'];

// The full `names` array the kernel would hand a process, in stub-import order.
function importNames() {
  return [...SYSCALL_NAMES.map((n) => 'wali.SYS_' + n), ...WALI_NAMES.map((n) => 'wali.' + n)];
}

// names[] is the kernel-supplied import list; syscalls are addressed by index into it.
function makeSyscalls(names, hostCall) {
  const idx = {};
  for (let i = 0; i < names.length; i++) idx[names[i]] = i;
  const sys = {};
  for (const n of SYSCALL_NAMES) {
    const i = idx['wali.SYS_' + n];
    sys[n] = (i === undefined)
      ? () => { throw new Error('syscall not in stub imports: ' + n); }
      : (...a) => hostCall(i, a);
  }
  // WALI passes argv through three non-SYS imports, not a pointer array.
  const wali = (n) => { const i = idx['wali.' + n]; return i === undefined ? null : i; };
  const iArgc = wali('__cl_get_argc'), iLen = wali('__cl_get_argv_len'), iCopy = wali('__cl_copy_argv');
  if (iArgc !== null) sys.argc = () => Number(hostCall(iArgc, []));
  if (iLen !== null) sys.argvLen = (i) => Number(hostCall(iLen, [i]));
  if (iCopy !== null) sys.copyArgv = (buf, i) => Number(hostCall(iCopy, [buf, i]));
  // Read this process's environment the way any WALI guest does.
  const iEnv = wali('__get_init_envfile');
  if (iEnv !== null) sys.envFile = (buf, sz) => Number(hostCall(iEnv, [buf, sz]));
  // a new thread of this process (worker_threads): its tid, or < 0
  const iThr = wali('__wasm_thread_spawn');
  if (iThr !== null) sys.threadSpawn = (arg) => Number(hostCall(iThr, [0, arg | 0]));
  sys._idx = idx;
  return sys;
}

module.exports = { makeHostCall, makeArena, makeSyscalls, ProcExit, SYSCALL_NAMES, WALI_NAMES, importNames, ARGS, RET, ST_IDLE, ST_REQ, ST_REPLY, ST_DONE, ST_DIE };
