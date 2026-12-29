// One walios process, running on its own thread.
Error.stackTraceLimit = 40;   // traps: enough frames to see past libc (free -> get_meta -> a_crash)

const kWPost = self.postMessage.bind(self);
const kPost = (m) => kWPost(m);
//
// This is the guest half of the worker-per-process model. The kernel (wali-worker.js)
// keeps every syscall implementation, the VFS, the process table and the ptys; this file
// only instantiates the module and turns each host import into a synchronous request on
// a SharedArrayBuffer: store the args, flip the state word, Atomics.wait for the reply.
//
// Why this exists: the kernel used to run a forked child INLINE, depth-first, so two
// processes could never interleave. `busybox yes hello | busybox head -c 1000000` hung
// forever because the producer had to finish before the consumer started, and pipes are
// unbounded so it never did. Parking the guest on its OWN thread means a blocked process
// blocks nothing else, and processes run in parallel instead of interleaving on a single
// thread.
//
// The kernel can read and write this process's linear memory directly because every
// guest is built with a SHARED memory: WALI binaries export one (busybox initial=129,
// python initial=311, max 32768 pages), wasm32-wasi-threads binaries (qjs, rustc) import
// one the kernel creates. Either way `memory.buffer` is a SharedArrayBuffer that travels
// to the kernel by postMessage. A module with a private memory is refused: the kernel
// could not see a single pointer argument. This is the ONLY process model; the older
// in-kernel engines and the separate wasi-threads proxy are gone.
//
// Control block layout (ctl), matching KCTL in wali-worker.js:
//   i32[0]  state: 0 idle, 1 request pending, 2 reply ready, 3 guest finished
//   i32[1]  import index into `names`
//   i32[2]  argc
//   i32[3]  exit code, when state is 3
//   i64[ARGS/8 + k]  argument k  (byte offset 64, 16 slots -- WASI path_open takes 9)
//   i64[RET/8]       return value (byte offset 192)
'use strict';

const ARGS = 64, RET = 192, MAXARGS = 16;
const ST_IDLE = 0, ST_REQ = 1, ST_REPLY = 2, ST_DONE = 3, ST_DIE = 4, ST_FORKED = 5;
const ST_SIGNAL = 6, ST_SIGDONE = 7;
// A pooled worker reset ahead of use ('reincarnate' with park) waits HERE, on its control block,
// for the kernel to start it: GO_RUN (ARGS[0] = asyncTail), GO_REWIND (ARGS = asyncifyBuf, sp, tls,
// thread entry 0/1/2, tid, startArg) or BYE (back to the event loop for an ordinary message).
// Waiting in the event loop instead, a 'run' postMessage took ~0.3 ms to wake this thread.
const ST_PARK_GO_RUN = 9, ST_PARK_GO_REWIND = 10, ST_PARK_BYE = 11;
// CPU accounting (the kernel's walios monitor reads it live): f64 slot CPU_ACC = ms this
// worker spent running guest code, CPU_SINCE = epoch ms it last started running (0 while it
// waits on the kernel). Epoch, not performance.now(): each worker has its own time origin.
const CPU_ACC = 32, CPU_SINCE = 33;   // bytes 256 / 264 of the control block
let f64 = null;
const T_ORIGIN = performance.timeOrigin;
const nowE = () => T_ORIGIN + performance.now();
function cpuGo() { if (f64) f64[CPU_SINCE] = nowE(); }
function cpuPark() { if (f64) { const s0 = f64[CPU_SINCE]; if (s0 > 0) { f64[CPU_ACC] += nowE() - s0; f64[CPU_SINCE] = 0; } } }
const ASYNC_PAGES = 16, PAGE = 65536;   // 1MB Asyncify unwind buffer, as in the kernel

let inst = null, ctl = null, i32 = null, i64 = null, names = null, sigs = null;
let forkIdx = -1;                  // index of wali.SYS_fork, handled entirely in here
let bulk = null, bulkOp = -1;      // staging buffer + kernel op for reading a .so
let waliBag = null;                // the proxy imports, re-offered to side modules
let shmImp = null;                 // live shared memory
let ffiImp = null;                 // libffi calls/closures, run here where the instance is

// libffi for walios guests (walios/build/libffi/ffi.c): calls by a signature only known at
// run time, and closures, through the guest's own function table. exp() = the instance's
// exports (memory, __indirect_function_table).
// Signatures: sig[0] = result ('v' none, 'i' i32, 'j' i64, 'f' f32, 'd' f64), then the
// parameters; values travel in 8-byte slots.
// blink.wasm's x86-64 translator (-DBLINK_WASMJIT, Blink fork eze-paz/blink@walios blink/wasmjit.c;
// tests/host/host.js has the same three). getInst: the calling instance (each thread is its own instance
// with its own table, and Blink's block cache is per guest thread, so each one fills its own slots;
// a fork child's table has none, and Blink drops the parent's in the child). getMem: its memory.
//  reserve(count): grow the table by count slots, return the first (-1: Blink stops translating);
//  compile(ptr, len, n, base): the guest-built module at ptr (imports e.m = the memory, e.o/l/s/c/f =
//    blink.wasm's walijit_* exports and e.j below -- never the table: V8 keeps every table-importing
//    instance alive) goes into slots base..base+n-1. 0, or -1 (Blink keeps interpreting them).
//    n | 0x10000: base points to a list of the n slots.
// e.j(m, slot) = return_call_indirect through the table: ONE small module per table imports it.
const WALIJIT_JUMP = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  1, 0x0a, 2, 0x60, 1, 0x7f, 0, 0x60, 2, 0x7f, 0x7f, 0,
  2, 9, 1, 1, 0x65, 1, 0x74, 1, 0x70, 0, 0,
  3, 2, 1, 1,
  7, 5, 1, 1, 0x6a, 0, 0,
  10, 11, 1, 9, 0, 0x20, 0, 0x20, 1, 0x13, 0, 0, 0x0b]);
function walijitImports(getInst, getMem, warn) {
  let jj = null, jjT = null, errs = 0;
  const jump = (t) => { if (jjT !== t) { jj = new WebAssembly.Instance(new WebAssembly.Module(WALIJIT_JUMP), { e: { t } }).exports.j; jjT = t; } return jj; };
  const fail = (what, e) => { if (++errs <= 3 && warn) warn(`[walijit] ${what}: ${e && e.message || e}\n`); return -1; };
  return {
    reserve(count) { try { return getInst().exports.__indirect_function_table.grow(count >>> 0); } catch (e) { return fail('reserve', e); } },
    compile(p, len, n, base) {
      try {
        const X = getInst().exports, t = X.__indirect_function_table, mem = getMem();
        const bytes = new Uint8Array(mem.buffer, p >>> 0, len >>> 0).slice();
        const at = n & 0x10000 ? new Int32Array(mem.buffer, base >>> 0, n &= 0xffff) : null;
        const x = new WebAssembly.Instance(new WebAssembly.Module(bytes),
          { e: { m: mem, o: X.walijit_op, l: X.walijit_load, s: X.walijit_store, c: X.walijit_stash, f: X.walijit_touch, j: jump(t) } }).exports;
        for (let i = 0; i < n; i++) t.set(at ? at[i] : base + i, x[i]);
        return 0;
      } catch (e) { return fail('compile', e); }
    },
    stat() {},
  };
}

// blink.wasm's live shared memory (blink/live.c; the kernel's side is shmLive in wali-worker.js): mem is
// one memory for all processes. Its loads, stores, compare-and-swaps, wait and wake are a module of
// their own, which blink.wasm's calls reach without going through JS. get and put copy (own: the memory of
// the process).
function walishmImports(mem, own) {
  const L = [0x7f], Q = [0x7e], T = [], F = [], C = [], X = [];
  const f = (name, p, r, op, lg) => {
    F.push(T.length); T.push([0x60, p.length, ...p, r.length, ...r]);
    const b = [0]; for (let i = 0; i < p.length; i++) b.push(0x20, i);
    b.push(0xfe, op, lg, 0, 0x0b); C.push([b.length, ...b]);
    X.push([name.length, ...[...name].map((c) => c.charCodeAt(0)), 0, F.length - 1]);
  };
  for (const [n, lg, ld, st, cx] of [[1, 0, 0x12, 0x19, 0x4a], [2, 1, 0x13, 0x1a, 0x4b], [4, 2, 0x10, 0x17, 0x48], [8, 3, 0x11, 0x18, 0x49]]) {
    const v = n === 8 ? Q : L;
    f('l' + n, L, v, ld, lg); f('s' + n, [0x7f, ...v], [], st, lg); f('c' + n, [0x7f, ...v, ...v], v, cx, lg);
  }
  f('wait', [0x7f, 0x7f, 0x7e], L, 1, 2); f('wake', [0x7f, 0x7f], L, 0, 2);
  const leb = (n) => { const b = []; do { const x = n & 0x7f; n >>>= 7; b.push(n ? x | 0x80 : x); } while (n); return b; };
  const sec = (id, n, a) => { const b = [n, ...a.flat()]; return [id, ...leb(b.length), ...b]; };
  const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, T.length, T), ...sec(2, 1, [1, 0x65, 1, 0x6d, 2, 3, 1, ...leb(65536)]),
    ...sec(3, F.length, F), ...sec(7, X.length, X), ...sec(10, C.length, C)]);
  // memory.copy from one memory to the other (a page: 0.1 us in Chrome, 1.2 in Safari). A browser without
  // several memories in a module goes through bytes of its own: set() from shared to shared memory is 20 us.
  const lim = [3, 0, ...leb(65536)], imp = (n) => [1, 0x65, 1, n, 2, ...lim], cp = (to, from) => [12, 0, 0x20, 0, 0x20, 1, 0x20, 2, 0xfc, 10, to, from, 0x0b];
  const two = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, 1, [0x60, 3, 0x7f, 0x7f, 0x7f, 0]), ...sec(2, 2, [imp(0x61), imp(0x62)]),
    ...sec(3, 2, [0, 0]), ...sec(7, 2, [[1, 0x67, 0, 0], [1, 0x70, 0, 1]]), ...sec(10, 2, [cp(0, 1), cp(1, 0)])]);
  let ofMem = null, copy = null, tmp = null;
  const direct = () => { const m = own(); if (m !== ofMem) { ofMem = m; o = null; copy = null;
    try { copy = new WebAssembly.Instance(new WebAssembly.Module(two), { e: { a: m, b: mem } }).exports; } catch { tmp = tmp || new Uint8Array(65536); } } return copy; };
  const via = (to, from) => { for (let i = 0; i < from.length; i += 65536) { const x = from.subarray(i, i + 65536); tmp.set(x); to.set(tmp.subarray(0, x.length), i); } };
  let a = new Uint8Array(mem.buffer), o = null;
  const at = (p, n) => { if (p + n > a.length) { mem.grow(0); a = new Uint8Array(mem.buffer); } return a.subarray(p, p + n); };   // (it grew)
  const mine = (p, n) => { if (!o || p + n > o.length) { const m = own(); m.grow(0); o = new Uint8Array(m.buffer); } return o.subarray(p, p + n); };
  return { ...new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { m: mem } }).exports,
    get(d, s, n) { const c = direct(); if (c) c.g(d, s, n); else via(mine(d >>> 0, n >>> 0), at(s >>> 0, n >>> 0)); },
    put(d, s, n) { const c = direct(); if (c) c.p(d, s, n); else via(at(d >>> 0, n >>> 0), mine(s >>> 0, n >>> 0)); } };
}

function waliFfiImports(exp) {
  const VT = { i: 0x7f, j: 0x7e, f: 0x7d, d: 0x7c };
  const freeIdx = [];
  const dv = () => new DataView(exp().memory.buffer);
  const tbl = () => exp().__indirect_function_table;
  const sigOf = (p) => { const u = new Uint8Array(exp().memory.buffer); let s = ''; while (u[p]) s += String.fromCharCode(u[p++]); return s; };
  const rd = (d, c, o) => (c === 'i' ? d.getInt32(o, true) : c === 'j' ? d.getBigInt64(o, true) : c === 'f' ? d.getFloat32(o, true) : d.getFloat64(o, true));
  const wr = (d, c, o, v) => { if (c === 'i') d.setInt32(o, v, true); else if (c === 'j') d.setBigInt64(o, BigInt(v), true); else if (c === 'f') d.setFloat32(o, v, true); else if (c === 'd') d.setFloat64(o, v, true); };
  const args = (sig, slots) => { const d = dv(), a = []; for (let i = 1; i < sig.length; i++) a.push(rd(d, sig[i], slots + 8 * (i - 1))); return a; };
  // A wasm function of signature sig that calls f: the only way to put a JS function in a
  // wasm table is to import it into a module of its own and take the export.
  const leb = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return b; };
  const sec = (id, body) => [id, ...leb(body.length), ...body];
  const wasmFn = (sig, f) => {
    const ps = [...sig.slice(1)].map((c) => VT[c]), rs = sig[0] === 'v' ? [] : [VT[sig[0]]];
    const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      ...sec(1, [1, 0x60, ...leb(ps.length), ...ps, ...leb(rs.length), ...rs]),
      ...sec(2, [1, 1, 0x65, 1, 0x66, 0, 0]),            // import e.f : type 0
      ...sec(7, [1, 1, 0x66, 0, 0])]);                    // export f = function 0
    return new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { f } }).exports.f;
  };
  // binaryen --fpcast-emu (build/workarounds/fpcast-all.txt: every GObject program) gives every table
  // entry ONE type: N i64 params -> i64 (N = max-func-params, 16 or 32), values converted as
  // binaryen's toABI/fromABI do (i32 zero-extended, floats reinterpreted). Calls into such a
  // table, and closures put in it, use that type: else GTK's generic marshaller hands
  // BigInts back where C expects an int ("Cannot convert a BigInt value to a number").
  const cv = new DataView(new ArrayBuffer(8));
  const fpN = (f, expect) => (f.length !== expect && (f.length === 16 || f.length === 32) ? f.length : 0);
  const toAbi = (c, v) => (c === 'i' ? BigInt(v >>> 0) : c === 'j' ? BigInt.asIntN(64, BigInt(v))
    : c === 'f' ? (cv.setFloat32(0, v, true), BigInt(cv.getUint32(0, true))) : (cv.setFloat64(0, v, true), cv.getBigInt64(0, true)));
  const fromAbi = (c, v) => (c === 'i' ? Number(BigInt.asIntN(32, v)) : c === 'j' ? BigInt.asIntN(64, v)
    : c === 'f' ? (cv.setUint32(0, Number(BigInt.asUintN(32, v)), true), cv.getFloat32(0, true)) : (cv.setBigInt64(0, v, true), cv.getFloat64(0, true)));
  const abiArgs = (sig, vals, N) => { const a = vals.map((v, i) => toAbi(sig[i + 1], v)); while (a.length < N) a.push(0n); return a; };
  // f(vals) where f is a table entry of C signature sig (fpcast-aware); r = raw result
  const invoke = (f, sig, vals) => { const N = fpN(f, sig.length - 1);
    if (!N) return f(...vals);
    const r = f(...abiArgs(sig, vals, N)); return sig[0] === 'v' ? undefined : fromAbi(sig[0], r); };
  // A variadic C function called without its variadic part declared: ctypes passes every
  // argument as a fixed one unless argtypes names the fixed ones (libc.printf(b"%d", 7): the
  // usual way on Linux, where x86-64 and arm64 pass variadic and fixed arguments alike). In wasm a
  // variadic function takes its fixed parameters plus ONE i32, the address of a buffer holding
  // the rest (clang's wasm32 ABI) -- so the extra values became that address ('%d' printed 0,
  // '%s' "(null)"). When the table entry takes fewer parameters than the call carries, the
  // values past its last-but-one go in such a buffer, laid out as walios' libffi lays out a
  // declared variadic call (build/compiler/libffi/ffi.c va_layout: each aligned to max(4, its size)),
  // on the caller's stack below __stack_pointer, as alloca would.
  // Only for libc's variadic functions, known by their exported function object: a table
  // entry's parameter count alone does not tell (CPython's ctypes cast() takes fewer wasm
  // parameters than ctypes passes it, and is not variadic).
  const VA_NAMES = 'printf fprintf sprintf snprintf dprintf asprintf scanf fscanf sscanf syslog open open64 openat openat64 fcntl fcntl64 ioctl execl execlp execle prctl mremap semctl ulimit err errx warn warnx error error_at_line strfmon swprintf wprintf fwprintf wscanf fwscanf swscanf'.split(' ');
  let vaFns = null;
  const isVa = (f) => { if (!vaFns) { vaFns = new Set(); const X = exp(); for (const nm of VA_NAMES) if (typeof X[nm] === 'function') vaFns.add(X[nm]); } return vaFns.has(f); };
  const vaPack = (f, sig, vals) => {
    const n = sig.length - 1, k = f.length - 1;
    if (k < 0 || f.length >= n || fpN(f, n) || !isVa(f)) return null;   // (a call that matches the arity was declared variadic: argtypes)
    const sp = exp().__stack_pointer;
    if (!(sp instanceof WebAssembly.Global)) return null;
    let off = 0; const offs = [];
    for (let i = k; i < n; i++) { const c = sig[i + 1], sz = c === 'j' || c === 'd' ? 8 : 4; off = (off + sz - 1) & ~(sz - 1); offs.push(off); off += sz; }
    const old = sp.value, buf = (old - off - 16) & ~15, d = dv();
    for (let i = k; i < n; i++) wr(d, sig[i + 1], buf + offs[i - k], vals[i]);
    sp.value = buf;
    return { sig: sig.slice(0, k + 1) + 'i', vals: [...vals.slice(0, k), buf], done: () => { sp.value = old; } };
  };
  const call = (fn, sigP, slots, ret) => {
    let sig = sigOf(sigP), f = tbl().get(fn), vals = args(sig, slots);
    const va = vaPack(f, sig, vals); if (va) { sig = va.sig; vals = va.vals; }
    let r; try { r = invoke(f, sig, vals); } finally { if (va) va.done(); }
    if (sig[0] !== 'v') wr(dv(), sig[0], ret, r);
  };
  const closure = (idx, sigP, clo, bufFn, enterFn) => {
    const sig = sigOf(sigP), n = sig.length - 1, T = tbl();
    const N = fpN(T.get(bufFn), 2);   // the guest is fpcast-emu'd: the closure takes the uniform type too
    // slots come from the guest's malloc (bufFn), so a closure may re-enter itself
    const fill = (a) => { if (N) a = a.map((v, i) => fromAbi(sig[i + 1], v));
      const b = invoke(T.get(bufFn), 'iii', [0, 8 * (n + 1)]), d = dv(); a.forEach((v, i) => wr(d, sig[i + 1], b + 8 * (i + 1), v)); return b; };
    const done = (b) => { const r = sig[0] === 'v' ? undefined : rd(dv(), sig[0], b); invoke(T.get(bufFn), 'iii', [b, 0]);
      return N ? (sig[0] === 'v' ? 0n : toAbi(sig[0], r)) : r; };
    const h = (...a) => { const b = fill(a); invoke(T.get(enterFn), 'vii', [clo, b]); return done(b); };
    T.set(idx, wasmFn(N ? 'j' + 'j'.repeat(N) : sig, h));
    return 0;
  };
  return {
    __wali_ffi_call: call,
    __wali_ffi_table_alloc: () => { return freeIdx.length ? freeIdx.pop() : tbl().grow(1); },
    __wali_ffi_closure: closure,
    __wali_ffi_closure_free: (idx) => { tbl().set(idx, null); freeIdx.push(idx); },
  };
}

const dlHandles = [];
let forkState = 'none', forkRet = 0n, asyncifyBuf = 0, asyncTail = 0;
// The vfork protocol (a binary without Asyncify: fork() is wali-musl's macro, the child branch
// runs in place and execve/_exit answer CHILD_DONE, which longjmps back to the fork site) shares
// the parent's memory with the child branch, so a child that wrote to its stack frame -- glib's
// gspawn closes its ends of the report pipes with close_and_invalidate(&fd), which sets the
// PARENT's variable to -1 -- left the parent reading fd -1 (EBADF: "Failed to read from child
// pipe", every GIO app launch: xfdesktop, exo-open, Open With). Linux's fork gives the parent its
// own copy, so here the calling thread's stack (stack pointer at fork .. stack top) is saved at
// fork and put back when the child branch ends. Main thread only (a thread's stack top is not
// known here); jmp_bufs are static in libc and wasm SJLJ uses only a frame slot's ADDRESS.
let mainStackTop = 0;
const vforkStacks = [];
const CHILD_DONE_SYS = new Set(['SYS_execve', 'SYS_execveat', 'SYS_exit', 'SYS_exit_group']);
function vforkSave() {
  const spg = inst && inst.exports.__stack_pointer; if (!spg || !mainStackTop) return null;
  const lo = spg.value >>> 0, mem = inst.exports.memory || gMemory;
  if (!(lo < mainStackTop) || mainStackTop - lo > (16 << 20) || mainStackTop > mem.buffer.byteLength) return null;
  return { lo, bytes: new Uint8Array(mem.buffer, lo, mainStackTop - lo).slice() };
}
function vforkRestore() {
  const sv = vforkStacks.pop(); if (!sv) return;
  new Uint8Array((inst.exports.memory || gMemory).buffer, sv.lo, sv.bytes.length).set(sv.bytes);
}

// wali.__stackhop: a deep recursion continues on a FRESH stack. A browser gives a thread about
// 1 MB of native stack (a worker less than a page), Linux gives a process 8 MB; git fast-import
// writing a 4100-deep tree overflowed it (t6700). Binaries run through build/compiler/stackhop.mjs
// count the stack their recursive functions use and, past a budget, call this import with the
// target and its arguments parked in globals. WebAssembly.promising runs __stackhop_enter on a
// new stack; nothing in this engine suspends (syscalls block on Atomics), so the call finishes
// synchronously and __stackhop_done says how: 1 = returned (reset for the next hop), 0 = it
// left early -- an Asyncify unwind for fork() (Asyncify then unwinds the outer frames too,
// because the binary lists this import in asyncify-imports), an exit, or a trap. Without JSPI
// the target runs on the same stack: the program behaves as if never wrapped.
// (hopThrown: the exit a guest raised on a hopped stack -- the promise carries it, but only
// asynchronously, so each level of hops rethrows it from here instead.)
let hopP = null, hopThrown = null;
class HopTrap extends WebAssembly.RuntimeError {}
function stackHop() {
  const ex = inst.exports;
  if (typeof WebAssembly.promising !== 'function') { ex.__stackhop_enter(); return; }
  const p = (hopP = hopP || WebAssembly.promising(ex.__stackhop_enter))();
  if (ex.__stackhop_done.value) { ex.__stackhop_done.value = 0; return; }
  // the real error, for the log (an inner hop's own HopTrap only repeats it)
  p.catch((e) => { if (!(e instanceof ProcExit) && !(e instanceof HopTrap)) kPost({ t: 'trap', error: 'on a hopped stack: ' + errText(e).slice(0, 400) }); });
  if (forkState === 'unwinding') return;
  if (hopThrown) throw hopThrown;
  throw new HopTrap('trap on a hopped stack segment (deep recursion)');
}

// What the loader did, so a thread worker can re-link the same side modules at the SAME
// addresses (postDlState): each side module with its memory/table/TLS bases and GOT.func
// slots, and every table slot funcIdx() handed out (GOT.func, dlsym) with the export it holds.
const dlRecs = [];                 // [{ mod, memBase, tableBase, tlsBase, gotFunc: {name: idx} }]
const tableLog = new Map();        // idx -> { h: side handle (-1 = main), name }
let jitImp = null;   // walijit imports (blink.wasm translator), built on first use
// wallaby: the hybrid renderer. submit posts the page to the tab (via the kernel), whose
// real engine renders it in a sandboxed iframe; the page paints the pixels into a SAB and
// the guest polls + copies them. Guest networking (wisp) + host rendering: one browser, two engines.
const wallabyJobs = new Map();     // id -> { sab }
let wallabyN = 0;
function wallabySubmit(hp, hlen, bp, blen) {
  const id = ++wallabyN;
  const sab = new SharedArrayBuffer(64 + 1280 * 2400 * 4);
  const mem = inst.exports.memory;
  const html = new TextDecoder().decode(new Uint8Array(mem.buffer, hp, hlen).slice());   // .slice: TextDecoder rejects shared views
  const base = new TextDecoder().decode(new Uint8Array(mem.buffer, bp, blen).slice());
  wallabyJobs.set(id, { sab });
  kPost({ t: 'wallaby-render', id, html, base, sab });
  return id;
}
function wallabyPoll(id, metaP) {
  const j = wallabyJobs.get(id);
  if (!j) return -1;
  const i32 = new Int32Array(j.sab);
  const st = Atomics.load(i32, 0);
  if (st === 1 && metaP) {
    const m32 = new Int32Array(inst.exports.memory.buffer, metaP, 2);
    m32[0] = i32[1]; m32[1] = i32[2];              // w, h
  }
  return st;
}
function wallabyCopy(id, dst, cap) {
  const j = wallabyJobs.get(id);
  if (!j || Atomics.load(new Int32Array(j.sab), 0) !== 1) return -1;
  const n = Atomics.load(new Int32Array(j.sab), 3);
  const take = Math.min(n, cap);
  new Uint8Array(inst.exports.memory.buffer).set(new Uint8Array(j.sab, 64, take), dst);
  return take;
}

let gMemory = null;                // the imported shared memory (init's m.memory)

// Thrown when the kernel says this process is finished; unwinds the guest out of _start.
class ProcExit { constructor(code) { this.code = code; } }

// A host call. The kernel is on another thread with its own event loop, so it can serve
// this while other processes run; we just block until the reply lands.
// PARKING IN WEBKIT (2026-12-28). A thread in Atomics.wait never gets to a point where its garbage collector can go on, and
// cannot be ended. So one that paused in the middle of a collection held the collector threads the whole page shares (the
// kernel's next `new WebAssembly.Memory` waited for them for good: the desktop froze), and one ended while it waited (a
// reload, a kill) was never freed, nor its memory. There the wait is cut in slices, short ones first; the ArrayBuffer
// between two of them is a point where the collection goes on.
const SLICED = /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
function park(v, i, val, ms = Infinity, kick = 0) {   // Atomics.wait; kick: a word of i32 that ends it too (a signal between two slices)
  if (!SLICED) return Atomics.wait(v, i, val, ms);
  for (let t0 = performance.now(), slice = 4; ; slice = Math.min(slice * 2, 500)) {
    const left = ms - (performance.now() - t0), r = Atomics.wait(v, i, val, Math.min(left, slice));
    if (r !== 'timed-out' || left <= slice || (kick && Atomics.load(i32, kick))) return r;
    new ArrayBuffer(8);
  }
}
const SPIN_MS = 0.05;   // hostCall: poll this long for the reply before Atomics.wait (see below)
// Anonymous mappings, reused here. git's index-pack maps and unmaps a buffer per object (about
// 25,000 mmap+munmap pairs for a large repo's pack): each was two round trips to the kernel thread,
// which also zeroed the range. An unmapped private anonymous range now stays mapped in the
// kernel's books and waits here; the next anonymous mmap of the same size (up to twice its
// size) takes it back, zeroed, without a trip. Anything that could disagree with the kernel's
// view first gives every waiting range back: fork (the child would inherit them), mremap, an
// mmap at a fixed or hinted address, an munmap that overlaps one.
const ANON_MAX_N = 64, ANON_MAX_B = 64 << 20;
const anonCache = [];          // [{ base, len }] mapped in the kernel, unused by the program
const anonLive = new Map();    // base -> { len, req }: anonymous mmaps this worker made (len = the range, req = what was asked)
let anonCacheB = 0, anonMunmapIdx = -1, anonZeroFn;
const ANON_FLUSH = new Set(['SYS_fork', 'SYS_vfork', 'SYS_clone', 'SYS_clone3', 'SYS_mremap']);
let anonFlushIdx = null;
const anonNeed = (len) => Math.max(PAGE, Math.ceil(len / PAGE) * PAGE);
function anonZero(base, len) {
  if (anonZeroFn === undefined) {
    anonZeroFn = null;
    const mem = gMemory || (inst && inst.exports.memory);
    try { anonZeroFn = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0,0x61,0x73,0x6d,1,0,0,0, 1,7,1,0x60,3,0x7f,0x7f,0x7f,0,
      2,11,1,1,0x65,1,0x6d,2,3,0,0x80,0x80,4, 3,2,1,0, 7,5,1,1,0x66,0,0, 10,13,1,11,0,0x20,0,0x20,1,0x20,2,0xfc,0x0b,0,0x0b])), { e: { m: mem } }).exports.f; } catch (_) {}
  }
  if (anonZeroFn) anonZeroFn(base, 0, len);
  else new Uint8Array((gMemory || inst.exports.memory).buffer).fill(0, base, base + len);
}
function anonFlush() {
  while (anonCache.length) { const c = anonCache.pop(); anonCacheB -= c.len; hostCallRaw(anonMunmapIdx, [c.base, c.len]); }
}
function anonForget(addr, len) {   // the kernel is about to change [addr, addr+len): no entry may describe it any more
  for (const [b, e] of anonLive) if (addr < b + e.len && b < addr + len) anonLive.delete(b);
  for (const c of anonCache) if (addr < c.base + c.len && c.base < addr + len) { anonFlush(); break; }
}
function anonMmap(idx, a) {
  const addr = Number(a[0]) >>> 0, len = Number(a[1]) >>> 0, fl = Number(a[3]) | 0;
  if (len && !addr && (fl & 0x23) === 0x22 && !(fl & 0x100010) && (gMemory || inst)) {   // MAP_PRIVATE|MAP_ANONYMOUS, no FIXED / FIXED_NOREPLACE
    const need = anonNeed(len);
    let bi = -1;
    for (let i = 0; i < anonCache.length; i++) { const l = anonCache[i].len;
      if (l === need) { bi = i; break; }
      if (l > need && l <= 2 * need && (bi < 0 || l < anonCache[bi].len)) bi = i; }
    if (bi >= 0) {
      const c = anonCache.splice(bi, 1)[0]; anonCacheB -= c.len;
      anonZero(c.base, need);   // the rest of a larger range is zeroed when it is handed out again
      anonLive.set(c.base, { len: c.len, req: need });
      return BigInt(c.base);
    }
    const r = hostCallRaw(idx, a);
    if (r > 0n) anonLive.set(Number(r), { len: need, req: need });
    return r;
  }
  if (addr || (fl & 0x100010)) { anonFlush(); if (addr && len) anonForget(addr, anonNeed(len)); }
  return hostCallRaw(idx, a);
}
function anonMunmap(idx, a) {
  const addr = Number(a[0]) >>> 0, len = Number(a[1]) >>> 0, e = anonLive.get(addr);
  if (e && anonNeed(len) === e.req) {
    anonLive.delete(addr);
    if (anonCache.length < ANON_MAX_N && anonCacheB + e.len <= ANON_MAX_B) { anonCache.push({ base: addr, len: e.len }); anonCacheB += e.len; return 0n; }
    return hostCallRaw(idx, [addr, e.len]);
  }
  if (len) anonForget(addr, anonNeed(len));
  return hostCallRaw(idx, a);
}
// FUTEX in the process's own worker. A thread's futex wait and wake are Atomics.wait / notify on
// the process's shared memory, as on Linux where the kernel only parks the thread: through the
// kernel thread every one was a round trip queued behind every other thread's syscalls, ~24 us
// for a wake that found nobody (a native one: ~1 us), and a 3-thread git index-pack made 705,000
// (2026-12-14, mostly musl's malloc lock). Control-block slots: FX_ADDR = the address this thread
// waits on (0: none), FX_KICK = the kernel posted a signal (it notifies FX_ADDR then), FX_SHM = the
// process has SysV shm attached: every futex goes to the kernel (cross-process futexes live there).
// A signal ends a wait with EINTR after one kernel call that delivers it. Timeouts: FUTEX_WAIT's is
// relative, WAIT_BITSET's absolute on CLOCK_MONOTONIC (the kernel's performance.now(): kTO is the
// kernel's time origin) or, with FUTEX_CLOCK_REALTIME, the epoch.
const FX_ADDR = 12, FX_KICK = 13, FX_SHM = 14;
let kTO = T_ORIGIN, fxMem = null, fxBuf = null;
function fxView() {
  const m = gMemory || (inst && inst.exports.memory); if (!m) return null;
  const b = m.buffer; if (!(b instanceof SharedArrayBuffer)) return null;
  if (b !== fxBuf) { fxBuf = b; fxMem = new Int32Array(b); }
  return fxMem;
}
function fxTimeoutMs(op, flags, tp) {
  if (!tp) return Infinity;
  const v = fxMem, sec = Number(new BigInt64Array(fxBuf, tp, 1)[0]), ns = v[(tp + 8) >> 2];
  let ms = sec * 1000 + ns / 1e6;
  if (op === 9) ms -= (flags & 0x100) ? nowE() : (T_ORIGIN + performance.now() - kTO);
  return Math.max(0, ms);
}
function futexCall(idx, a) {
  const op = Number(a[1]) & 0x7f, flags = Number(a[1]) | 0, addr = Number(a[0]) >>> 0;
  const v = (op === 0 || op === 9 || op === 1 || op === 10 || op === 3 || op === 4) && !(addr & 3) && !Atomics.load(i32, FX_SHM) ? fxView() : null;
  if (!v || addr + 4 > fxBuf.byteLength) return hostCall(idx, a);
  if (op === 1 || op === 10) return BigInt(Atomics.notify(v, addr >> 2, Math.max(0, Number(a[2]) | 0)));
  if (op === 3 || op === 4) {   // REQUEUE: woken instead of moved (a spurious wake, which every futex user expects)
    if (op === 4 && Atomics.load(v, addr >> 2) !== (Number(a[5]) | 0)) return -11n;
    const n = Atomics.notify(v, addr >> 2, Math.max(0, Number(a[2]) | 0) + Math.max(0, Number(a[3]) | 0));
    return BigInt(n);
  }
  // WAIT / WAIT_BITSET
  const val = Number(a[2]) | 0;
  if (Atomics.load(v, addr >> 2) !== val) return -11n;
  const ms = fxTimeoutMs(op, flags, Number(a[3]) >>> 0);
  Atomics.store(i32, FX_ADDR, addr);
  let r = 'kick';
  // Poll first, as hostCallRaw does: most lock hand-offs come within microseconds, and waking a
  // thread parked in Atomics.wait costs tens of microseconds. A changed word is a (spurious) wake.
  if (!Atomics.load(i32, FX_KICK) && ms > 0) { const t0 = performance.now();
    while (Atomics.load(v, addr >> 2) === val && !Atomics.load(i32, FX_KICK) && performance.now() - t0 < SPIN_MS) {}
    if (Atomics.load(v, addr >> 2) !== val) { Atomics.store(i32, FX_ADDR, 0); return 0n; } }
  if (!Atomics.load(i32, FX_KICK)) {
    if (f64) { const s0 = f64[CPU_SINCE]; if (s0 > 0) { f64[CPU_ACC] += nowE() - s0; f64[CPU_SINCE] = 0; } }   // cpuPark
    r = park(v, addr >> 2, val, ms, FX_KICK);
    if (f64) f64[CPU_SINCE] = nowE();   // cpuGo
    if (Atomics.load(i32, FX_KICK)) r = 'kick';
  }
  Atomics.store(i32, FX_ADDR, 0);
  if (r === 'kick') {   // a signal for this process: the kernel delivers it at a syscall, then EINTR
    Atomics.store(i32, FX_KICK, 0);
    const k = hostCall(idx, [a[0], 1, 0, 0, 0, 0]);   // FUTEX_WAKE of nobody: just the delivery
    return k < 0n && k !== -11n ? k : -4n;
  }
  return r === 'ok' ? 0n : r === 'not-equal' ? -11n : -110n;
}
// Reading the clock (real time or monotonic) needs nothing from the kernel but its time origin: a
// threaded program reads it thousands of times a second, and each read queued behind every other
// process's calls. With a signal waiting the call goes to the kernel, which delivers it.
let ckBuf = null, ck64 = null;
function clockCall(idx, a, div) {   // div: ns per unit of the second word (1: timespec, 1000: timeval)
  const id = div === 1 ? Number(a[0]) : 0, p = Number(a[div === 1 ? 1 : 0]) >>> 0;
  const m = gMemory || (inst && inst.exports.memory);
  if (!m || !p || (p & 7) || id < 0 || id === 2 || id === 3 || id > 7) return hostCall(idx, a);   // (2, 3: CPU time)
  if (Atomics.load(i32, FX_KICK)) { Atomics.store(i32, FX_KICK, 0); return hostCall(idx, a); }
  const b = m.buffer;
  if (b !== ckBuf) { ckBuf = b; ck64 = new BigInt64Array(b, 0, b.byteLength >>> 3); }
  if (p + 16 > b.byteLength) return hostCall(idx, a);
  const ms = id === 0 || id === 5 ? nowE() : T_ORIGIN - kTO + performance.now(), s = Math.floor(ms / 1000);
  ck64[p >> 3] = BigInt(s); ck64[(p >> 3) + 1] = BigInt(Math.floor((ms - s * 1000) * 1e6 / div));
  return 0n;
}
function hostCall(idx, args) {
  if (anonCache.length && anonFlushIdx.has(idx)) anonFlush();
  if (anonFlushIdx && anonFlushIdx.has(idx) && names[idx] === 'wali.SYS_mremap') anonForget(Number(args[0]) >>> 0, anonNeed(Number(args[1]) >>> 0));
  return hostCallRaw(idx, args);
}
function hostCallRaw(idx, args) {
  const n = Math.min(args.length, MAXARGS);
  // Loud, not silent: a dropped argument is a pointer the kernel never sees.
  if (args.length > MAXARGS && !warned.has('argc:' + idx)) { warned.add('argc:' + idx); warn('import ' + names[idx] + ' passes ' + args.length + ' args; only ' + MAXARGS + ' fit the control block'); }
  for (let k = 0; k < n; k++) {
    const a = args[k];
    // an int32 Number (every i32 parameter): both words written directly, sign-extended, no BigInt made
    if (typeof a === 'number' && (a | 0) === a) { const j = (ARGS >> 2) + 2 * k; i32[j] = a; i32[j + 1] = a < 0 ? -1 : 0; }
    else i64[(ARGS >> 3) + k] = (typeof a === 'bigint') ? a : BigInt(Math.trunc(a));
  }
  // (one clock read for the CPU accounting and the spin's start, and the spin's last one for the
  //  accounting's restart: three or four reads per call were ~10% of a dd bs=1 syscall)
  let tc = performance.now();
  if (f64) { const s0 = f64[CPU_SINCE]; if (s0 > 0) { f64[CPU_ACC] += T_ORIGIN + tc - s0; f64[CPU_SINCE] = 0; } }   // cpuPark
  Atomics.store(i32, 2, n);
  Atomics.store(i32, 1, idx);
  Atomics.store(i32, 0, ST_REQ);
  Atomics.notify(i32, 0);
  let first = true;
  for (;;) {
    let st = Atomics.load(i32, 0);
    // Poll before sleeping. Most host calls are answered within a few microseconds, but
    // waking a thread parked in Atomics.wait costs ~25us on its own (measured: 28.6us per
    // round trip sleeping at once, 3.1us polling first), and a program that flushes every
    // line -- busybox awk calls fflush after each print -- pays it per line. A call that
    // really blocks (read on an empty pipe, sleep) burns at most SPIN_MS, then sleeps.
    if (st === ST_REQ) { const t0 = first ? tc : performance.now(); while ((st = Atomics.load(i32, 0)) === ST_REQ && (tc = performance.now()) - t0 < SPIN_MS) {} }
    if (st === ST_REPLY) break;
    first = false;
    // The kernel answers DIE for exit/exit_group/__proc_exit: those calls must never
    // return to the guest, and the kernel can no longer unwind our stack for us.
    if (st === ST_DIE) throw (hopThrown = new ProcExit(Atomics.load(i32, 3) & 0xff));
    // SIGNAL: run a signal handler here, because the indirect function table is ours.
    // The handler makes its OWN host calls, which reuse this control block -- so the
    // in-flight request has to be saved and put back before we resume waiting for it.
    if (st === ST_SIGNAL) {
      const sPtr = Atomics.load(i32, 4), sNo = Atomics.load(i32, 5);
      const sIdx = Atomics.load(i32, 1), sArgc = Atomics.load(i32, 2);
      const saved = []; for (let k = 0; k < MAXARGS; k++) saved.push(i64[(ARGS >> 3) + k]);
      try {
        const table = inst.exports.__indirect_function_table;
        // (a binary run through binaryen's fpcast-emu -- GObject programs -- has every table
        //  entry take i64s: called with a Number it threw "Cannot convert ... to a BigInt" and
        //  the handler never ran; xfconfd ignored SIGTERM)
        if (table) { const h = table.get(sPtr);
          try { h(sNo); } catch (e) { if (!(e instanceof TypeError) || !/BigInt/.test(e.message)) throw e;
            h(BigInt(sNo), ...new Array(Math.max(0, h.length - 1)).fill(0n)); } }
        else if (!warned.has('notable')) { warned.add('notable'); warn('signal ' + sNo + ' handler requested but this binary has no __indirect_function_table export (link with -Wl,--export-table)'); }
      } finally {
        for (let k = 0; k < MAXARGS; k++) i64[(ARGS >> 3) + k] = saved[k];
        Atomics.store(i32, 2, sArgc);
        Atomics.store(i32, 1, sIdx);
        // The handler may not RETURN at all: busybox ping's SIGINT handler prints its
        // statistics and calls exit(), and the kernel answers that exit with DIE, which
        // unwinds us through here. Storing SIGDONE over it told the kernel the handler
        // had simply come back, so the process's death was lost -- the kernel went on
        // serving a guest that was already unwinding, the parent's wait4 was never
        // satisfied, and an interactive shell never printed another prompt after ^C.
        // `sleep` hid it: with no handler the signal takes the default action and never
        // comes through this path at all.
        if (Atomics.load(i32, 0) !== ST_DIE) Atomics.store(i32, 0, ST_SIGDONE);
        Atomics.notify(i32, 0);
      }
      continue;
    }
    park(i32, 0, st);
  }
  const ret = i64[RET >> 3];
  Atomics.store(i32, 0, ST_IDLE);
  if (f64) f64[CPU_SINCE] = T_ORIGIN + (first ? tc : performance.now());   // cpuGo (the spin's last clock read, if it did not sleep)
  return ret;
}

// dlopen has to run HERE. It reaches into the instance for the memory, the indirect
// function table, __stack_pointer and every symbol the main module exports, and links a
// side module against them -- none of which the kernel can see any more. Only the two
// things it does NOT have travel over the wire: the .so bytes (staged into a shared
// buffer by the kernel, because a parked thread cannot receive a postMessage) and the
// path resolution, which is the kernel's VFS.

function parseDylink(mod) {                       // dylink.0 MEM_INFO: memsize/align/tablesize
  const info = { memsize: 0, memalign: 0, tablesize: 0, tablealign: 0 };
  const secs = WebAssembly.Module.customSections(mod, 'dylink.0');
  if (!secs.length) return info;
  const b = new Uint8Array(secs[0]); let p = 0;
  const uleb = () => { let r = 0, s = 0, x; do { x = b[p++]; r |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return r >>> 0; };
  while (p < b.length) {
    const id = b[p++], len = uleb(), end = p + len;
    if (id === 1) { info.memsize = uleb(); info.memalign = uleb(); info.tablesize = uleb(); info.tablealign = uleb(); }
    p = end;
  }
  return info;
}

function cstr(ptr) {
  const u8 = new Uint8Array(inst.exports.memory.buffer);
  let e = ptr; while (u8[e]) e++;
  return new TextDecoder().decode(u8.slice(ptr, e));
}

function funcIdx(fn, desc) {
  if (typeof fn !== 'function') return 0;
  const table = inst.exports.__indirect_function_table;
  const idx = table.length; table.grow(1); table.set(idx, fn);
  if (desc) tableLog.set(idx, desc);
  if (!dlDepth) postDlState();   // a dlsym()'d function: a later thread needs that slot too
  return idx;
}

// The process's side modules and the table slots handed out for them, for the kernel: a thread
// started later re-links them (relinkForThread). Sent after every dlopen and every slot added
// outside one. (No timer: this worker runs the guest synchronously, so its event loop never
// turns while the process lives -- a postMessage is the only way out.)
let dlDepth = 0;
function postDlState() {
  try {
    const table = inst.exports.__indirect_function_table;
    kPost({ t: 'dl-state', tableLen: table ? table.length : 0,
      dl: dlRecs.map((r) => ({ mod: r.mod, memBase: r.memBase, memSize: r.memSize, tableBase: r.tableBase, tlsBase: r.tlsBase, tlsSize: r.tlsSize, gotFunc: r.gotFunc })),
      table: [...tableLog] });
  } catch (_) {}
}

// A new thread of a process that has side modules: link each at the base the process gave it,
// against THIS instance (its own __stack_pointer), with the same GOT values, then refill the
// table slots funcIdx handed out. Nothing in memory is rewritten: the modules' data segments are
// passive and initialised once (their start function checks a flag in memory), and relocations
// and constructors are not run again -- the shared memory already holds their effects. Each
// module's thread-locals get a FRESH block for this thread, initialised from its TLS image.
function relinkForThread(snap) {
  const exp = inst.exports, table = exp.__indirect_function_table, mem = gMemory || exp.memory;
  if (table.length < snap.tableLen) table.grow(snap.tableLen - table.length);
  const Gi = (v) => new WebAssembly.Global({ value: 'i32', mutable: false }, v >>> 0);
  const BASE = new Set(['memory', '__indirect_function_table', '__stack_pointer', '__memory_base', '__table_base']);
  for (const r of snap.dl) {
    const env = { memory: mem, __indirect_function_table: table, __stack_pointer: exp.__stack_pointer,
                  __memory_base: Gi(r.memBase), __table_base: Gi(r.tableBase) };
    const gotMem = {}, gotFunc = {};
    let sideInst = null;
    for (const im of WebAssembly.Module.imports(r.mod)) {
      if (im.module === 'env') {
        if (BASE.has(im.name)) continue;
        const sym = exp[im.name];
        env[im.name] = (sym !== undefined) ? sym : ((...a) => {
          const own = sideInst && sideInst.exports[im.name];
          if (typeof own === 'function') return own(...a);
          const alt = dlHandles.map((h) => h.inst.exports[im.name]).find((f) => typeof f === 'function');
          if (alt) return alt(...a);
          throw new Error('unresolved dynamic fn: ' + im.name);
        });
      } else if (im.module === 'GOT.mem') {
        const sym = exp[im.name];
        gotMem[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, (sym && sym.value !== undefined) ? sym.value : Number(sym || 0));
      } else if (im.module === 'GOT.func') {
        gotFunc[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, (r.gotFunc[im.name] || 0) >>> 0);
      }
    }
    const waliProxy = new Proxy(waliBag || {}, { get: (t, n) => t[n] || (typeof n !== 'string' ? undefined
                                : (typeof exp[n] === 'function' ? exp[n]   // a libc function the sysroot declares in "wali" (fenv): the main's own
                                : (() => { throw new Error('unresolved wali import from side module: ' + n); }))) });
    sideInst = new WebAssembly.Instance(r.mod, { env, wali: waliProxy, 'GOT.mem': gotMem, 'GOT.func': gotFunc });
    for (const k in gotMem) { const e = sideInst.exports[k]; if (e && e.value !== undefined) gotMem[k].value = r.memBase + e.value; }
    let tlsBase = -1;
    if (r.tlsBase >= 0 && typeof sideInst.exports.__wasm_init_tls === 'function') {
      const ts = sideInst.exports.__tls_size ? sideInst.exports.__tls_size.value : 0;
      const ta = Math.max(sideInst.exports.__tls_align ? sideInst.exports.__tls_align.value : 16, 16);
      // the old size grow() returns, not a byteLength read before it: the kernel and this
      // process's other threads grow the same shared memory at the same time
      const raw = mem.grow(Math.ceil((ts + ta) / PAGE) || 1) * PAGE;
      tlsBase = (raw + ta - 1) & ~(ta - 1);
      new Uint8Array(mem.buffer).fill(0, tlsBase, tlsBase + ts);
      sideInst.exports.__wasm_init_tls(tlsBase);
    }
    dlHandles.push({ inst: sideInst, symCache: new Map() });
    dlRecs.push({ ...r, tlsBase });
  }
  for (const [idx, d] of snap.table) {
    const fn = d.h < 0 ? exp[d.name] : (dlHandles[d.h] && dlHandles[d.h].inst.exports[d.name]);
    if (typeof fn === 'function') { table.set(idx, fn); tableLog.set(idx, d); }
  }
}

function warn(msg) { try { kPost({ t: 'warn', s: msg }); } catch (_) {} }
const warned = new Set();

// musl's reserved library names: libc.so, libm.so, libpthread.so, librt.so, libdl.so,
// libutil.so, libxnet.so (each optionally .so.N...). On musl Linux they are all the one libc.so,
// and its dynamic linker answers a dlopen of any of them with libc itself, before any path search
// (ldso/dynlink.c load_library). walios links libc into the program, so they are the program:
// LIBC_SELF, a handle whose dlsym searches the program as dlopen(NULL) does.
// ctypes.CDLL('libm.so.6') and CDLL(find_library('c')): scipy's ctypes quad tests, and the
// usual way Python code reaches libc on Linux.
const LIBC_SELF = 0x7fff0000;
const isLibcName = (p) => /^lib(c|pthread|rt|m|dl|util|xnet)\.so(\..*)?$/.test(p);
function dlopen(pathPtr) {
  if (isLibcName(cstr(pathPtr))) return LIBC_SELF;
  dlDepth++;
  try { const h = dlopen1(pathPtr); if (h >= 0) postDlState(); return h; }
  finally { dlDepth--; }
}
function dlopen1(pathPtr) {
  let ph = 'read';
  const guestPath = cstr(pathPtr);
  try {
    // The kernel resolves the path, faults it in from OPFS if needed, and stages the
    // bytes in the shared staging buffer. It grows that buffer to fit, so read its
    // length back rather than assuming.
    const size = Number(hostCall(bulkOp, [pathPtr]));
    if (size === -2) { warn('dlopen(' + guestPath + '): built for the other walios ABI'); return -2; }   // -2: wrong ABI (wali_dlfcn.c)
    if (size < 0) throw new Error('not found: ' + guestPath);
    ph = 'compile';
    // WebAssembly.Module refuses a SharedArrayBuffer-backed view (same refusal as
    // TextDecoder), so copy into a plain one first.
    const bytes = new Uint8Array(size);
    bytes.set(new Uint8Array(bulk, 0, size));
    const mod = new WebAssembly.Module(bytes);
    const info = parseDylink(mod);
    const exp = inst.exports, table = exp.__indirect_function_table;
    let memBase = 0;
    if (info.memsize > 0) {
      // Take the region by growing linear memory, exactly as the host's mmap does, and
      // honour the module's data alignment (malloc only guarantees 16B, SIMD statics want more).
      ph = 'grow';
      const align = 1 << (info.memalign || 0);
      const raw = exp.memory.grow(Math.ceil((info.memsize + align) / PAGE)) * PAGE;   // the old size, atomically
      memBase = align > 1 ? ((raw + align - 1) & ~(align - 1)) : raw;
      new Uint8Array(exp.memory.buffer).fill(0, memBase, memBase + info.memsize);
    }
    const tableBase = table.length;
    if (info.tablesize > 0) table.grow(info.tablesize);
    const Gi = (v) => new WebAssembly.Global({ value: 'i32', mutable: false }, v >>> 0);
    const BASE = new Set(['memory', '__indirect_function_table', '__stack_pointer', '__memory_base', '__table_base']);
    const env = { memory: exp.memory, __indirect_function_table: table, __stack_pointer: exp.__stack_pointer,
                  __memory_base: Gi(memBase), __table_base: Gi(tableBase) };
    const gotMem = {}, gotFunc = {};
    let sideInst = null;
    for (const im of WebAssembly.Module.imports(mod)) {
      if (im.module === 'env') {
        if (BASE.has(im.name)) continue;
        const sym = exp[im.name];
        if (sym === undefined && !warned.has(im.name)) { warned.add(im.name); warn('dlopen: unresolved env.' + im.name); }
        // Self-resolving trampoline: a symbol the main does not export may still be
        // DEFINED BY THIS .so (libc++ weak template instantiations are imported AND
        // exported by the same module). Resolve at call time to this module's export,
        // then any other loaded one, else throw loudly -- binding ()=>0 corrupts silently.
        env[im.name] = (sym !== undefined) ? sym : ((...a) => {
          const own = sideInst && sideInst.exports[im.name];
          if (typeof own === 'function') return own(...a);
          const alt = dlHandles.map((h) => h.inst.exports[im.name]).find((f) => typeof f === 'function');
          if (alt) return alt(...a);
          throw new Error('unresolved dynamic fn: ' + im.name);
        });
      } else if (im.module === 'GOT.mem') {
        const sym = exp[im.name];
        gotMem[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true },
                                                 (sym && sym.value !== undefined) ? sym.value : Number(sym || 0));
      } else if (im.module === 'GOT.func') {
        gotFunc[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, funcIdx(exp[im.name], { h: -1, name: im.name }));
      }
    }
    const waliProxy = new Proxy(waliBag || {}, { get: (t, n) => t[n] || (typeof n !== 'string' ? undefined
                                : (typeof exp[n] === 'function' ? exp[n]   // a libc function the sysroot declares in "wali" (fenv): the main's own
                                : (() => { throw new Error('unresolved wali import from side module: ' + n); }))) });
    ph = 'instantiate';
    sideInst = new WebAssembly.Instance(mod, { env, wali: waliProxy, 'GOT.mem': gotMem, 'GOT.func': gotFunc });
    // GOT back-fill BEFORE the relocs: __wasm_apply_data_relocs bakes GOT values into
    // memory (PyMethodDef ml_meth pointers, type slots), so a 0 left here becomes a
    // permanent null function pointer and the first call_indirect traps.
    for (const k in gotMem) { const e = sideInst.exports[k]; if (e && e.value !== undefined) gotMem[k].value = memBase + e.value; }
    for (const k in gotFunc) { if (gotFunc[k].value === 0) { const e = sideInst.exports[k]; if (typeof e === 'function') gotFunc[k].value = funcIdx(e, { h: dlHandles.length, name: k }); } }
    ph = 'apply_data_relocs';
    if (sideInst.exports.__wasm_apply_data_relocs) sideInst.exports.__wasm_apply_data_relocs();
    // Thread-locals (C++ EH's __wasm_lpad_context, ...): the .so has its own __tls_base, 0 until
    // __wasm_init_tls points it at a block, and a TLS access at 0 silently corrupts low memory.
    let tlsBase = -1, tlsSize = 0;
    if (typeof sideInst.exports.__wasm_init_tls === 'function') {
      ph = 'init_tls';
      const ts = sideInst.exports.__tls_size ? sideInst.exports.__tls_size.value : 0;
      const ta = Math.max(sideInst.exports.__tls_align ? sideInst.exports.__tls_align.value : 16, 16);
      const raw = exp.memory.grow(Math.ceil((ts + ta) / PAGE) || 1) * PAGE;   // the old size, atomically
      const tb = (raw + ta - 1) & ~(ta - 1);
      new Uint8Array(exp.memory.buffer).fill(0, tb, tb + ts);
      sideInst.exports.__wasm_init_tls(tb);
      tlsBase = tb; tlsSize = ts;
    }
    ph = 'call_ctors';
    if (sideInst.exports.__wasm_call_ctors) sideInst.exports.__wasm_call_ctors();
    { const gf = {}; for (const k in gotFunc) gf[k] = gotFunc[k].value;
      dlRecs.push({ mod, memBase, memSize: info.memsize || 0, tableBase, tlsBase, tlsSize, gotFunc: gf }); }
    dlHandles.push({ inst: sideInst, symCache: new Map() });
    return dlHandles.length - 1;
  } catch (e) {
    warn('dlopen(' + guestPath + ') failed at [' + ph + ']: ' + ((e && e.message) || e));
    return -1;
  }
}

let dlGlobal = null;
function dlsym(handle, symPtr) {
  // -1: the whole program (dlopen(NULL), RTLD_DEFAULT; wali_dlfcn.c) -- the main's exports,
  // then each loaded module's, as Linux's global symbol search goes
  if (handle === -1) {
    const sym = cstr(symPtr), c = dlGlobal || (dlGlobal = new Map());
    if (c.has(sym)) return c.get(sym);
    let at = -1, fn = inst.exports[sym];
    if (typeof fn !== 'function') { at = dlHandles.findIndex((x) => typeof x.inst.exports[sym] === 'function'); if (at < 0) return -1; fn = dlHandles[at].inst.exports[sym]; }
    const idx = funcIdx(fn, { h: at, name: sym }); c.set(sym, idx); return idx;
  }
  if (handle === LIBC_SELF) return dlsym(-1, symPtr);
  const h = dlHandles[handle]; if (!h) return -1;
  const sym = cstr(symPtr);
  if (h.symCache.has(sym)) return h.symCache.get(sym);
  const fn = h.inst.exports[sym]; if (typeof fn !== 'function') return -1;
  const idx = funcIdx(fn, { h: handle, name: sym }); h.symCache.set(sym, idx); return idx;
}

self.onmessage = async (ev) => {
  const m = ev.data;

  if (m.t === 'init') {
    ctl = m.ctl; names = m.names; sigs = m.sigs; bulk = m.bulk; if (m.kto) kTO = m.kto;
    bulkOp = names.indexOf('@.dlbytes');
    i32 = new Int32Array(ctl);
    i64 = new BigInt64Array(ctl);
    f64 = new Float64Array(ctl);
    anonMunmapIdx = names.indexOf('wali.SYS_munmap');
    anonFlushIdx = new Set(); names.forEach((n, i) => { if (n.startsWith('wali.') && ANON_FLUSH.has(n.slice(5))) anonFlushIdx.add(i); });
    if (anonMunmapIdx < 0) anonFlushIdx = new Set();
    const imports = {};
    for (let i = 0; i < names.length; i++) {
      const full = names[i], dot = full.indexOf('.');
      const mod = full.slice(0, dot), nm = full.slice(dot + 1), idx = i;
      const sig = sigs[i];                       // 0 = returns i32/void, 1 = returns i64
      imports[mod] = imports[mod] || {};
      // The result type MUST match what the module declared: an i64 result needs a
      // BigInt back and an i32 result needs a Number, or the call traps at the
      // boundary. WALI is not uniform about this (SYS_* return i64, __cl_get_argc and
      // friends return i32), which is why the kernel ships a per-import signature.
      if (full === 'env.__wali_dlopen') { imports[mod][nm] = (p) => dlopen(Number(p)); continue; }
      if (full === 'env.__wali_dlsym') { imports[mod][nm] = (h, sp) => dlsym(Number(h), Number(sp)); continue; }
      if (full.startsWith('env.__wali_ffi_')) { ffiImp = ffiImp || waliFfiImports(() => inst.exports); imports[mod][nm] = ffiImp[nm]; continue; }   // libffi (walios/build/libffi)
      if (full === 'wali.__stackhop') { imports[mod][nm] = stackHop; continue; }
      if (mod === 'walishm') {
        shmImp = shmImp || walishmImports(m.shm || new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }), () => inst.exports.memory || gMemory);
        imports[mod][nm] = shmImp[nm]; continue;
      }
      if (mod === 'walijit') {   // blink.wasm's translator: works on this instance's own table, never the kernel
        jitImp = jitImp || walijitImports(() => inst, () => inst.exports.memory || gMemory, (t) => console.warn(t.trim()));
        imports[mod][nm] = jitImp[nm] || (() => -1);
        continue;
      }   // a fresh stack for a deep recursion (build/compiler/stackhop.mjs)
      if (full.startsWith('@.')) continue;             // kernel-only op, not a wasm import
      if (mod === 'wali' && sig === 1 && nm === 'SYS_mmap') { imports[mod][nm] = (...a) => anonMmap(idx, a); continue; }
      if (mod === 'wali' && sig === 1 && nm === 'SYS_munmap') { imports[mod][nm] = (...a) => anonMunmap(idx, a); continue; }
      if (mod === 'wali' && sig === 1 && nm === 'SYS_futex') { imports[mod][nm] = (...a) => futexCall(idx, a); continue; }
      if (mod === 'wali' && sig === 1 && nm === 'SYS_clock_gettime') { imports[mod][nm] = (...a) => clockCall(idx, a, 1); continue; }
      if (mod === 'wali' && sig === 1 && nm === 'SYS_gettimeofday') { imports[mod][nm] = (...a) => clockCall(idx, a, 1000); continue; }
      if (nm === 'SYS_fork' && WebAssembly.Module.exports(m.mod).some((e) => e.name === 'asyncify_start_unwind')) {
        // fork() has to unwind the calling stack, and the stack lives here now -- so the
        // Asyncify half runs locally and the kernel is only asked for a pid once the
        // unwind is complete (see the ST_FORKED handshake in run()). A binary WITHOUT
        // Asyncify falls through to the ordinary host call: its libc fork() is the
        // vfork protocol (child branch runs here, execve answers CHILD_DONE and longjmps
        // back), which the kernel serves like any other syscall. Before this check every
        // such binary trapped on asyncify_start_unwind -- python's subprocess exited 139
        // and git could not start its remote helper.
        forkIdx = idx;
        imports[mod][nm] = () => {
          if (forkState === 'rewinding') { inst.exports.asyncify_stop_rewind(); forkState = 'none'; return forkRet; }
          if (!asyncifyBuf && asyncTail) { asyncifyBuf = asyncTail; asyncTail = 0; }   // a reused memory: the kernel set 1 MB of its grown tail aside
          if (!asyncifyBuf) { asyncifyBuf = inst.exports.memory.grow(ASYNC_PAGES) * PAGE; }   // the old size, atomically
          const d = new DataView(inst.exports.memory.buffer);
          d.setUint32(asyncifyBuf, asyncifyBuf + 8, true);
          d.setUint32(asyncifyBuf + 4, asyncifyBuf + ASYNC_PAGES * PAGE, true);
          inst.exports.asyncify_start_unwind(asyncifyBuf);
          forkState = 'unwinding';
          return 0n;
        };
        continue;
      }
      if (mod === 'wallaby') {   // hybrid renderer: guest networking, tab-side rendering
        imports[mod][nm] = nm === 'submit' ? wallabySubmit
          : nm === 'poll' ? wallabyPoll
          : nm === 'copy' ? wallabyCopy
          : () => -1;
        continue;
      }
      if (nm === '__proc_exit') {
        imports[mod][nm] = (code) => { hostCall(idx, [code]); throw (hopThrown = new ProcExit(Number(code) & 0xff)); };
      } else if (sig === 1 && (nm === 'SYS_fork' || nm === 'SYS_vfork')) {
        imports[mod][nm] = (...a) => { const sv = vforkSave(); const r = hostCall(idx, a); if (r > 0n) vforkStacks.push(sv); return r; };
      } else if (sig === 1 && CHILD_DONE_SYS.has(nm)) {
        imports[mod][nm] = (...a) => { const r = hostCall(idx, a); if (r === 0x7e57n && vforkStacks.length) vforkRestore(); return r; };
      } else if (mod === 'wali' && LOCAL_CALLS[nm]) {
        const loc = LOCAL_CALLS[nm], big = sig === 1;
        imports[mod][nm] = (...a) => { const r = localArgv ? loc(nm === '__cl_get_argv_len' ? a[0] : a) : undefined;
          if (r !== undefined) return big ? BigInt(r) : r;
          const v = hostCall(idx, a); return big ? v : Number(v); };
      } else if (sig === 1) {
        imports[mod][nm] = (...a) => hostCall(idx, a);
      } else {
        imports[mod][nm] = (...a) => Number(hostCall(idx, a));
      }
    }
    waliBag = imports.wali || (imports.wali = {});
    // C99 floating-point environment. numpy's _multiarray_umath/_simd/_umath_linalg
    // import these but the MAIN does not, so they arrive ONLY through the side-module
    // proxy and are absent from the import list this stub was given. wasm exposes no FP
    // status register, so 0 is the correct answer, not a stub: fetestexcept -> no flags
    // raised, feraiseexcept -> nothing to raise. (Same reasoning as the kernel's copy.)
    if (!waliBag.fetestexcept) waliBag.fetestexcept = () => 0;
    if (!waliBag.feraiseexcept) waliBag.feraiseexcept = () => 0;
    // A wasm32-wasi-threads build (qjs, rustc) IMPORTS its memory; the kernel created the
    // shared memory and sent it along. (Its `wasi.thread-spawn` import needs nothing
    // special here: it is proxied like every other import, and the kernel answers it by
    // starting another worker of this same script in thread mode -- see 'run' below.)
    if (m.memory) { (imports.env = imports.env || {}).memory = m.memory; gMemory = m.memory; }
    try {
      inst = await WebAssembly.instantiate(m.mod, imports);
    } catch (e) {
      kPost({ t: 'ready', ok: false, error: errText(e) });
      return;
    }
    const memory = inst.exports.memory || m.memory;
    if (!memory || !(memory.buffer instanceof SharedArrayBuffer)) {
      // Without a shared memory the kernel cannot see this process at all, and every
      // pointer argument would be meaningless. Fail loudly rather than corrupt.
      kPost({ t: 'ready', ok: false,
                         error: 'module memory is not shared; the kernel cannot map it' });
      return;
    }
    // A thread of a process with side modules: link them before it runs (see relinkForThread).
    if (m.dl && m.dl.dl && m.dl.dl.length) {
      try { relinkForThread(m.dl); }
      catch (e) { kPost({ t: 'ready', ok: false, error: 'side modules for this thread: ' + errText(e) }); return; }
    }
    let globals = null;
    try { globals = {};
      // Only the MUTABLE ones: the reset assigns each of them at every reuse, and an immutable one throws
      // there. python exports 1,050 globals (the addresses a PIC build exports), nearly all immutable:
      // a TypeError with a stack trace each was ~25 ms of every warm python start (2026-12-14). The test
      // write here throws too, once per worker, with stack traces off so a throw costs ~1 us.
      const lim = Error.stackTraceLimit; Error.stackTraceLimit = 0;
      try { for (const g of WebAssembly.Module.exports(m.mod)) if (g.kind === 'global') { try { const x = inst.exports[g.name], v = x.value; x.value = v; globals[g.name] = v; } catch (_) {} } }
      finally { Error.stackTraceLimit = lim; }
    } catch (_) {}
    kPost({ t: 'ready', ok: true, memory, globals });
    return;
  }

  if (m.t === 'reincarnate') {
    // Second (or later) life of this worker: same module, same instance. The kernel
    // restores linear memory from the pristine snapshot; here we rebind the control
    // block and reset globals, the dlopen table and fork/asyncify state. Equivalent to a
    // fresh init without the WebAssembly.instantiate -- the largest single cost of a
    // worker-engine process spawn.
    ctl = m.ctl; if (m.names) { names = m.names; sigs = m.sigs; } bulk = m.bulk;   // null: same as the last life
    bulkOp = names.indexOf('@.dlbytes');
    i32 = new Int32Array(ctl); i64 = new BigInt64Array(ctl); f64 = new Float64Array(ctl);
    dlHandles.length = 0; asyncifyBuf = 0; asyncTail = 0; forkState = 'none'; forkRet = 0n; localArgv = null; localPid = 0; localEnv = null;
    anonCache.length = 0; anonCacheB = 0; anonLive.clear();   // the previous process's ranges: its memory is restored from the snapshot
    anonMunmapIdx = names.indexOf('wali.SYS_munmap');
    anonFlushIdx = new Set(); names.forEach((n, i) => { if (n.startsWith('wali.') && ANON_FLUSH.has(n.slice(5))) anonFlushIdx.add(i); });
    { const lim = Error.stackTraceLimit; Error.stackTraceLimit = 0;   // (mutable ones only, see init; cheap throws if not)
      try { for (const n in m.globals) { try { inst.exports[n].value = m.globals[n]; } catch (_) {} } } finally { Error.stackTraceLimit = lim; } }
    // The previous life's stack below the initial stack pointer: zero its dirty pages so the next
    // process never sees another one's data. Here, on this worker's own thread, not the kernel's.
    if (m.clearBelow > 0) clearBelow(inst.exports.memory || gMemory, m.clearBelow);
    let restored = false;
    if (m.restore) { try { restoreFromImage(inst.exports.memory || gMemory, m.restore); restored = true; } catch (_) {} }
    kPost({ t: 'ready', ok: true, memory: inst.exports.memory, restored });
    if (m.park) parkForGo();
    return;
  }

  if (m.t === 'rewind') {
    // We are a forked child: our memory is a byte copy of the parent's, taken while it
    // was unwound, so replaying from its Asyncify buffer lands us right after its fork().
    asyncifyBuf = m.asyncifyBuf; forkRet = 0n; forkState = 'rewinding';
    if (m.sp >= 0 && inst.exports.__stack_pointer) inst.exports.__stack_pointer.value = m.sp;   // see the ST_FORKED handshake in drive()
    if (m.tls >= 0 && inst.exports.__tls_base) inst.exports.__tls_base.value = m.tls;
    else if (m.sp >= 0 && !inst.exports.__stack_pointer && !warned.has('nosp')) { warned.add('nosp'); warn('fork: this binary does not export __stack_pointer; the child runs with the initial stack pointer (relink with -Wl,--export=__stack_pointer)'); }
    inst.exports.asyncify_start_rewind(asyncifyBuf);
    drive(m.thread || undefined);   // forked from a thread: rewind through that thread's entry
    return;
  }

  if (m.t === 'run') { if (m.mode !== 'thread' && m.asyncTail) asyncTail = m.asyncTail;
    if (m.mode !== 'thread') takeArgv(m.argvN, m.pid);
    if (m.mode === 'thread') driveThread(m.entry || 'wasi_thread_start', m.tid, m.startArg); else drive(); }

};

// The kernel's restorePages, here: copy the pristine image's non-zero runs, clear the pages the
// previous life left non-zero elsewhere, nothing below the initial stack pointer (clearBelow).
let fcpI = null;   // fcp.wat on this worker's memory (its page test)
function restoreFromImage(memory, R) {
  const PAGE = 65536, u8 = new Uint8Array(memory.buffer), snap = new Uint8Array(R.snap, 0, R.len);
  const d32 = new Int32Array(memory.buffer, 0, u8.length >>> 2), W = PAGE >>> 2;
  if (R.fcp && !fcpI) { try { fcpI = new WebAssembly.Instance(R.fcp, { m: { d: memory, s: memory } }).exports; } catch (_) { fcpI = null; } }
  const pageNZ = fcpI && (u8.length & (PAGE - 1)) === 0 ? (w0) => fcpI.nz(w0 << 2) !== 0 : (w0) => { const e = Math.min(w0 + W, d32.length); let i = w0;
    for (const e8 = e - 7; i < e8; i += 8) if (d32[i] | d32[i + 1] | d32[i + 2] | d32[i + 3] | d32[i + 4] | d32[i + 5] | d32[i + 6] | d32[i + 7]) return true;
    for (; i < e; i++) if (d32[i]) return true; return false; };
  const lo = R.lo, runs = R.runs;
  // R.hi: nothing at or above it is cleared here (the kernel zeroes mmapped blocks as it hands them out)
  const top = R.hi > 0 ? Math.min(u8.length, R.hi) : u8.length;
  let dhw = top;
  for (let a = Math.floor((top - 1) / PAGE) * PAGE; a >= lo; a -= PAGE) { if (pageNZ(a >>> 2)) break; dhw = a; }
  let r = 0;
  for (let a = lo, e = Math.min(Math.max(dhw, R.hw), top); a < e; a += PAGE) {
    while (r < runs.length && runs[r][1] <= a) r++;
    if (r < runs.length && runs[r][0] <= a) continue;
    if (a < dhw && pageNZ(a >>> 2)) u8.fill(0, a, Math.min(a + PAGE, u8.length));
  }
  for (const [x, y] of runs) if (y > lo) { const f = Math.max(x, lo); u8.set(snap.subarray(f, y), f); }
}

// libc's start-up calls answered here (see putArgv in the kernel): argv as byte arrays, and the pid
// for set_tid_address on the main thread. null: ask the kernel (a forked child, an old kernel).
let localArgv = null, localPid = 0, localEnv = null;
function takeArgv(n, pid) {
  localArgv = null; localPid = 0; localEnv = null;
  if (!(n > 0) || !bulk || bulk.byteLength < n) return;
  const dv = new DataView(bulk), u8 = new Uint8Array(bulk), argc = dv.getUint32(0, true), out = []; let o = 4;
  for (let k = 0; k < argc; k++) { const l = dv.getUint32(o, true); out.push(u8.slice(o + 4, o + 4 + l)); o += 4 + l; }
  localEnv = null; if (o + 4 <= n) { const l = dv.getUint32(o, true); if (o + 4 + l <= n) localEnv = u8.slice(o + 4, o + 4 + l); }
  localArgv = out; localPid = pid | 0;
}
const LOCAL_CALLS = {
  __init: () => 0,
  __cl_get_argc: () => localArgv.length,
  __cl_get_argv_len: (a) => (localArgv[Number(a)] || EMPTY_U8).length,
  __cl_copy_argv: (a) => { const b = localArgv[Number(a[1])] || EMPTY_U8, p = Number(a[0]) >>> 0;
    const m = new Uint8Array((inst.exports.memory || gMemory).buffer); m.set(b, p); m[p + b.length] = 0; return b.length; },
  SYS_set_tid_address: () => (localPid > 0 ? localPid : undefined),
  __get_init_env0: (a) => { if (!localEnv) return undefined; const p = Number(a[0]) >>> 0;
    if (p && (Number(a[1]) | 0) >= localEnv.length) new Uint8Array((inst.exports.memory || gMemory).buffer).set(localEnv, p);
    return localEnv.length; },
};
const EMPTY_U8 = new Uint8Array(0);

function parkForGo() {
  for (;;) {
    const st = Atomics.load(i32, 0), b = ARGS >> 3;
    if (st === ST_PARK_GO_RUN) { const at = Number(i64[b]), an = Number(i64[b + 1]), pid = Number(i64[b + 2]); Atomics.store(i32, 0, ST_IDLE); self.onmessage({ data: { t: 'run', asyncTail: at, argvN: an, pid } }); return; }
    if (st === ST_PARK_GO_REWIND) {
      const te = Number(i64[b + 3]);
      const m = { t: 'rewind', asyncifyBuf: Number(i64[b]), sp: Number(i64[b + 1]), tls: Number(i64[b + 2]),
                  thread: te > 0 ? { entry: te === 1 ? 'wasi_thread_start' : '__wasm_thread_start_libc', tid: Number(i64[b + 4]), startArg: Number(i64[b + 5]) } : null };
      Atomics.store(i32, 0, ST_IDLE); self.onmessage({ data: m }); return;
    }
    if (st === ST_PARK_BYE) { Atomics.store(i32, 0, ST_IDLE); return; }
    park(i32, 0, st);
  }
}

// This worker is ONE THREAD of a process whose main thread runs on another worker over
// the same shared memory. `entry` is the module's thread trampoline -- wasi-threads
// exports wasi_thread_start, wali-musl exports __wasm_thread_start_libc; both take
// (tid, start_arg), set up __stack_pointer/__tls_base from start_arg and run the user
// function. A thread CAN fork: git runs its filters and async helpers on a pthread that
// forks and execs (start_async -> start_command). The fork unwinds to the thread entry,
// exactly as a main-thread fork unwinds to _start, so the same handshake serves it; the
// child -- a copy of just this thread, as on Linux -- rewinds through the same entry.
// Before, that unwind simply returned from the entry: the thread ended without a word and
// its process waited forever on the pipe the helper was to feed (every filter hung).
function driveThread(entry, tid, startArg) { drive({ entry, tid, startArg }); }

// Run the guest until it exits, servicing every fork() unwind on the way. `thread`: this
// worker runs a thread (or a child forked from one): enter through its entry, not _start.
function drive(thread) {
  let code = 0;
  mainStackTop = !thread && forkState !== 'rewinding' && inst.exports.__stack_pointer ? inst.exports.__stack_pointer.value >>> 0 : 0;
  cpuGo();
  try {
    for (;;) {
      if (thread) inst.exports[thread.entry](thread.tid, thread.startArg);
      else inst.exports._start();
      if (forkState !== 'unwinding') break;
      inst.exports.asyncify_stop_unwind();
      // Ask the kernel to build the child. It replies with the pid once the child worker
      // is up and our memory has been copied into it -- so the snapshot is taken while
      // we are still unwound, which is what makes it a fork rather than a race.
      i64[RET >> 3] = BigInt(asyncifyBuf);
      // The child rewinds on a FRESH instance whose __stack_pointer / __tls_base globals
      // hold their initial values (empty stack), while the memory copy it replays over has
      // our frames at OUR stack pointer. Rewinding skips prologues, so nothing in the child
      // would ever set them: its next call would allocate a frame at the top of the stack,
      // on top of the frames it inherited (busybox `timeout`: kill(parent) saw parent=0).
      // Hand the values over; the kernel forwards them in the 'rewind' message.
      const spg = inst.exports.__stack_pointer, tlsg = inst.exports.__tls_base;
      i64[(ARGS >> 3) + 0] = spg ? BigInt(spg.value) : -1n;
      i64[(ARGS >> 3) + 1] = tlsg ? BigInt(tlsg.value) : -1n;
      // which entry the child rewinds through: 0 _start, 1 wasi_thread_start, 2 __wasm_thread_start_libc
      i64[(ARGS >> 3) + 2] = !thread ? 0n : thread.entry === 'wasi_thread_start' ? 1n : 2n;
      i64[(ARGS >> 3) + 3] = BigInt(thread ? thread.tid | 0 : 0);
      i64[(ARGS >> 3) + 4] = BigInt(thread ? thread.startArg >>> 0 : 0);
      cpuPark();
      Atomics.store(i32, 0, ST_FORKED);
      Atomics.notify(i32, 0);
      for (;;) { const st = Atomics.load(i32, 0);
        if (st === ST_REPLY) break;
        if (st === ST_DIE) { code = Atomics.load(i32, 3) & 0xff; Atomics.store(i32, 0, ST_IDLE); return finish(code); }
        park(i32, 0, st); }
      forkRet = i64[RET >> 3];
      Atomics.store(i32, 0, ST_IDLE);
      cpuGo();
      forkState = 'rewinding';
      inst.exports.asyncify_start_rewind(asyncifyBuf);
    }
  } catch (e) {
    if (e instanceof ProcExit) code = e.code;
    else { code = 139; kPost({ t: 'trap', error: errText(e).slice(0, 4000) }); }
  }
  finish(code);
}

// clr.wat (kernel/wasm/clr.wat): zero the dirty 64 KiB pages of a dead stack that grows
// down from `top`, scanning from the top down, 4x v128 per step, and stopping after 16 clean pages
// (1 MB) in a row. Scanning all ~8 MB faulted in ~2,000 never-touched pages (~2 ms); a JS loop also
// runs cold in every new worker (~9 ms). busybox sh children dirty one page here (2026-12-06).
const CLR_WASM = 'AGFzbQEAAAABBwFgAn9/AX8CCwEBbQFtAgMBgIAEAwIBAAcJAQVjbGVhcgAACpMBAZABAQV/IAAhAgJAA0AgAkGAgARJDQEgBiABTw0BIAJBgIAEayECIAIhAyACQYCABGohBCAGQQFqIQYCQANAIAP9AAQAIAP9AAQQ/VAgA/0ABCAgA/0ABDD9UP1Q/VMEQCACQQBBgIAE/AsAIAVBAWohBUEAIQYMAgsgA0HAAGohAyADIARJDQALCwwACwALIAUL';
const CLR_GAP = 16;
let clrMod;
function clearBelow(memory, top) {
  if (!memory) return;
  top = Math.min(top, memory.buffer.byteLength) & ~0xffff;
  if (clrMod === undefined) { try { clrMod = new WebAssembly.Module(Uint8Array.from(atob(CLR_WASM), (c) => c.charCodeAt(0))); } catch (_) { clrMod = null; } }
  if (clrMod && memory.buffer instanceof SharedArrayBuffer) {
    try { new WebAssembly.Instance(clrMod, { m: { m: memory } }).exports.clear(top, CLR_GAP); return; } catch (_) {}
  }
  // fallback (no SIMD / no shared memory): the same scan in JS
  const u8 = new Uint8Array(memory.buffer, 0, top), d32 = new Int32Array(memory.buffer, 0, top >>> 2), W = 16384;
  for (let a = top - 65536, clean = 0; a >= 0 && clean < CLR_GAP; a -= 65536) {
    let i = a >>> 2, nz = false; const e = i + W;
    for (; i < e; i += 8) if (d32[i] | d32[i + 1] | d32[i + 2] | d32[i + 3] | d32[i + 4] | d32[i + 5] | d32[i + 6] | d32[i + 7]) { nz = true; break; }
    if (nz) { u8.fill(0, a, a + 65536); clean = 0; } else clean++;
  }
}

function finish(code) {
  cpuPark();
  Atomics.store(i32, 3, code | 0);
  Atomics.store(i32, 0, ST_DONE);
  Atomics.notify(i32, 0);
  kPost({ t: 'exit', code, dl: dlHandles.length > 0 });
}

// WebKit's e.stack is only the frames ("instantiate@[native code]") -- the message is not in
// it, so a Safari failure arrived with no reason at all. Always lead with String(e).
function errText(e) {
  const head = String(e), st = e && e.stack ? String(e.stack) : '';
  return st && !st.includes(head) ? head + '\n' + st : (st || head);
}
