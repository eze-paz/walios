'use strict';
const PlatformURL = globalThis.URL;   // node's URL replaces the global (process-setup)
// ONE walios process whose userspace is JavaScript on the page's own V8.
//
// Same contract as wali-proc-worker.js: the kernel (wali-worker.js) sends {t:'init'}
// with the control-block SAB, the import `names` array and a shared memory; every
// syscall is store-args / flip-state / Atomics.wait. The ONLY difference is that this
// worker never instantiates a wasm module -- it boots node's lib/*.js instead and
// calls the same syscalls from JS.
//
// node-stub.wasm exists purely so the kernel's _workerPlan() can derive names, sigs
// and the shared memory the way it does for any guest. We ignore m.mod entirely.

importScripts('poc-bundle.js?v=nl7');   // vfs / bindings / boot / kernel-vfs. ?v=: bump with EVERY bundle change (unversioned, the server lets browsers cache it a day)
// Everything below in one function scope: a classic worker's top-level functions and vars
// become ENUMERABLE, NON-configurable globals, which node user code then saw as leaked
// globals (hostCall, runNode, trace...).
(function waliosNodeWorker() {
const require = self.__pocRequire;

// ---- the browser this worker runs in -------------------------------------------------------------
// User code runs in this realm, on the page's origin: what the browser offers a worker (requests with
// the page's cookies, its databases and files, more workers) would be the program's too. A Linux program
// has none of it. This file keeps what it needs in variables, and sealHost() (end of this file, before
// any user code) takes the rest off the global.
const post = self.postMessage.bind(self), closeWorker = self.close.bind(self), HERE = self.location.href;
const hostFetch = self.fetch.bind(self), HostXHR = self.XMLHttpRequest;

// What stays: the language, and the web names node has too. Anything else, also what browsers add later, goes.
const KEEP = new Set(('Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise ' +
  'RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError SuppressedError InternalError globalThis JSON Math Intl ' +
  'ArrayBuffer SharedArrayBuffer Atomics Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array Uint8ClampedArray Float16Array Float32Array ' +
  'Float64Array BigUint64Array BigInt64Array DataView Map Set WeakMap WeakSet WeakRef BigInt Proxy Reflect FinalizationRegistry Iterator AsyncIterator ' +
  'Temporal DisposableStack AsyncDisposableStack decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval isFinite isNaN WebAssembly ' +
  'console self constructor WorkerGlobalScope performance crypto atob btoa queueMicrotask structuredClone setTimeout clearTimeout setInterval clearInterval ' +
  'AbortController AbortSignal Blob File FormData Headers Request Response URL URLSearchParams URLPattern TextEncoder TextDecoder TextEncoderStream TextDecoderStream ' +
  'ReadableStream ReadableStreamDefaultReader ReadableStreamBYOBReader ReadableStreamBYOBRequest ReadableByteStreamController ReadableStreamDefaultController ' +
  'WritableStream WritableStreamDefaultWriter WritableStreamDefaultController TransformStream TransformStreamDefaultController ByteLengthQueuingStrategy ' +
  'CountQueuingStrategy CompressionStream DecompressionStream DOMException Event EventTarget CustomEvent MessageEvent CloseEvent MessageChannel MessagePort ' +
  'Crypto CryptoKey SubtleCrypto Performance PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver PerformanceObserverEntryList ' +
  'PerformanceResourceTiming').split(' '));
function sealHost() {
  const { Request, WebSocket, URL } = self;
  const hostOf = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(URL.prototype, 'host').get), ours = self.location.host;
  for (let o = self; o && o !== EventTarget.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) if (!KEEP.has(k) && !/^(__|WALIOS_)/.test(k)) Reflect.deleteProperty(o, k);
  }
  const def = (o, k, value) => Object.defineProperty(o, k, { value, writable: true, configurable: true, enumerable: false });
  // fetch: never with the page's cookies
  def(self, 'fetch', function fetch(input, init) {
    try { return hostFetch(new Request(new Request(input, init), { credentials: 'omit' })); } catch (e) { return Promise.reject(e); }
  });
  Object.defineProperty(self, 'fetch', { enumerable: true });   // as node has it
  // WebSocket: a browser always sends the cookies with one, so not to the page's own host
  function Socket(url, protocols) {
    const u = new URL(url, HERE);
    if (hostOf(u) === ours) throw new DOMException('The page\'s own host is not reachable from a program', 'SecurityError');
    return protocols === undefined ? new WebSocket(u) : new WebSocket(u, protocols);
  }
  def(Socket, 'name', 'WebSocket');
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Socket[k] = WebSocket[k];
  Socket.prototype = WebSocket.prototype;
  def(WebSocket.prototype, 'constructor', Socket);
  def(self, 'WebSocket', Socket);
}

// ---- control block, mirrored from wali-proc-worker.js -----------------------
const ARGS = 64, RET = 192, MAXARGS = 16;
const ST_IDLE = 0, ST_REQ = 1, ST_REPLY = 2, ST_DONE = 3, ST_DIE = 4;
// Atomics.wait in slices in WebKit: see wali-proc-worker.js
const SLICED = /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
function park(v, i, val, ms = Infinity) {   // Atomics.wait
  if (!SLICED) return Atomics.wait(v, i, val, ms);
  for (let t0 = performance.now(), slice = 4; ; slice = Math.min(slice * 2, 500)) {
    const left = ms - (performance.now() - t0), r = Atomics.wait(v, i, val, Math.min(left, slice));
    if (r !== 'timed-out' || left <= slice) return r;
    new ArrayBuffer(8);
  }
}
const SPIN_MS = 0.05;   // hostCall: poll this long for the reply before Atomics.wait

let ctl = null, i32 = null, i64 = null, names = null, sigv = null, memory = null;
let libSources = null, libPromise = null;
// Builtins this boot decoded, in order (reported to the kernel for the next spare), and the ones a
// spare compiled ahead (boot's opts.precompiled: id -> function, '\0primordials' for primordials).
const decodedIds = [];
let precompiled = null, runStarted = false;

// ---- worker_threads: this worker may be a THREAD of a node process ---------------------------
// The kernel starts a thread as another node worker on the same memory with {t:'run',
// mode:'thread', tid, startArg: <creator's tid>}. Threads talk over the thread link: a
// {t:'node-thread', to, data} posted here is handed by the kernel to the worker of thread `to`
// (0 = the main thread), which receives {t:'node-thread', from, data}. Until the realm's
// messaging is up, what arrives waits here; a thread first waits for its setup (env, execArgv,
// cwd: what node's Worker hands its thread) from the Worker handle's startThread().
let threadMode = null;                      // { tid, parentTid, name }
const linkBuf = [];
let linkDeliver = null, setupWaiter = null, setupMsg = null;
const threadLink = { send: (to, data) => post({ t: 'node-thread', to: to | 0, data }) };
function onLinkMessage(m) {
  const d = m.data;
  if (d && d.kind === 'setup' && !setupMsg) { setupMsg = d; if (setupWaiter) setupWaiter(d); return; }
  if (linkDeliver) { linkDeliver(m.from | 0, d); return; }
  linkBuf.push(m);
}

class ProcExit { constructor(code) { this.code = code; this.__waliosProcExit = true; } }   // branded: the error paths let the exit unwind pass

// Diagnostic that cannot fail: postMessage reaches the kernel, which prints it as
// "[host] <msg>". Independent of syscalls, the arena, and node's streams.
function trace(msg) { if (!self.WALIOS_NODE_DEBUG) return; try { post({ t: 'warn', s: 'node-dbg: ' + msg }); } catch (_) {} }

function hostCall(idx, args) {
  const n = Math.min(args.length, MAXARGS);
  for (let k = 0; k < n; k++) {
    const a = args[k];
    // an int32 Number: both words written directly, sign-extended, no BigInt made (as wali-proc-worker.js)
    if (typeof a === 'number' && (a | 0) === a) { const j = (ARGS >> 2) + 2 * k; i32[j] = a; i32[j + 1] = a < 0 ? -1 : 0; }
    else i64[(ARGS >> 3) + k] = (typeof a === 'bigint') ? a : BigInt(Math.trunc(a));
  }
  Atomics.store(i32, 2, n);
  Atomics.store(i32, 1, idx);
  Atomics.store(i32, 0, ST_REQ);
  Atomics.notify(i32, 0);
  // Poll before sleeping, as wali-proc-worker.js does: most calls are answered within a few
  // microseconds, and waking out of Atomics.wait costs ~25 us on its own -- a statSync was
  // 190-520 us on a loaded PC, 80-100 with this (2026-12-14). A call that really blocks (a read
  // on an empty pipe, sleep) burns at most SPIN_MS, then sleeps.
  let st = Atomics.load(i32, 0);
  if (st === ST_REQ) { const t0 = performance.now(); while ((st = Atomics.load(i32, 0)) === ST_REQ && performance.now() - t0 < SPIN_MS) {} }
  for (;; st = Atomics.load(i32, 0)) {
    if (st === ST_REPLY) break;
    if (st === ST_DIE) throw new ProcExit(Atomics.load(i32, 3) & 0xff);
    // SIGNAL (6): a handler we registered (signal_wrap -> rt_sigaction) is due. Node runs
    // signal handlers as ordinary loop events, never inside whatever syscall happened to be
    // in flight -- so queue the number for signal_wrap and tell the kernel it was handled.
    // The request in flight is untouched (only words 4/5 carried the signal) and resumes.
    if (st === 6) {
      const sNo = Atomics.load(i32, 5);
      try { if (typeof globalThis.__waliosSignal === 'function') globalThis.__waliosSignal(sNo); } catch (_) {}
      if (Atomics.load(i32, 0) !== ST_DIE) Atomics.store(i32, 0, 7);   // SIGDONE
      Atomics.notify(i32, 0);
      continue;
    }
    park(i32, 0, st);
  }
  const ret = i64[RET >> 3];
  Atomics.store(i32, 0, ST_IDLE);
  return ret;
}

// (makeArena / makeSyscalls now live in syscall-bridge.js, shared with the
// headless tests so both exercise the same code.)
function __unused_makeArena(mem, base) {
  let top = base;
  const api = {
    u8: () => new Uint8Array(mem.buffer),
    dv: () => new DataView(mem.buffer),
    reset: () => { top = base; },
    alloc(n) { const p = top; top = (top + n + 7) & ~7; return p; },
    bytes(b) { const p = api.alloc(b.length); new Uint8Array(mem.buffer).set(b, p); return p; },
    cstr(s) {
      const b = new TextEncoder().encode(s);
      const p = api.alloc(b.length + 1);
      const u8 = new Uint8Array(mem.buffer);
      u8.set(b, p); u8[p + b.length] = 0;
      return p;
    },
  };
  return api;
}

function __unused_makeSyscalls() {
  const idx = {};
  for (let i = 0; i < names.length; i++) idx[names[i]] = i;
  const call = (name) => {
    const i = idx['wali.SYS_' + name];
    if (i === undefined) return () => { throw new Error('syscall not in stub imports: ' + name); };
    return (...a) => hostCall(i, a);
  };
  return {
    open: call('open'), close: call('close'), read: call('read'), write: call('write'),
    lseek: call('lseek'), fstat: call('fstat'), stat: call('stat'), lstat: call('lstat'),
    mkdir: call('mkdir'), rmdir: call('rmdir'), unlink: call('unlink'),
    getdents64: call('getdents64'), access: call('access'), rename: call('rename'),
    ftruncate: call('ftruncate'), fsync: call('fsync'), chdir: call('chdir'),
    getcwd: call('getcwd'), exit_group: call('exit_group'),
    _argc: () => Number(hostCall(idx['wali.__cl_get_argc'], [])),
    _argvIdx: idx['wali.__cl_copy_argv'],
  };
}

function __unused_makeOut(sys, arena) {
  const enc = new TextEncoder();
  return (s, fd = 1) => {
    const b = enc.encode(s);
    const p = arena.bytes(b);
    sys.write(fd, p, b.length);
    arena.reset();
  };
}

// node's lib/ assumes a current V8. Chromium in CI can be a few versions behind, and
// lib/http.js calls methods.toSorted() at module scope -- so `require("http")` threw
// "methods.toSorted is not a function" and took the whole module with it. Polyfill the
// small, well-defined change-array-by-copy methods rather than pin a browser.
for (const [name, impl] of [
  ['toSorted', function (cmp) { return Array.prototype.slice.call(this).sort(cmp); }],
  ['toReversed', function () { return Array.prototype.slice.call(this).reverse(); }],
  ['toSpliced', function (...a) { const c = Array.prototype.slice.call(this); c.splice(...a); return c; }],
  ['with', function (i, v) { const c = Array.prototype.slice.call(this); c[i < 0 ? c.length + i : i] = v; return c; }],
]) {
  if (typeof Array.prototype[name] !== 'function') {
    Object.defineProperty(Array.prototype, name, { value: impl, writable: true, configurable: true });
  }
}

// lib/ as the kernel keeps it for every node process: one SAB of UTF-8 sources, index [[id, off, len]].
function shareLib(lib) {
  const enc = new TextEncoder(), parts = [], index = []; let off = 0;
  for (const id of Object.keys(lib)) { if (typeof lib[id] !== 'string') continue; const b = enc.encode(lib[id]); parts.push(b); index.push([id, off, b.length]); off += b.length; }
  const sab = new SharedArrayBuffer(off), u8 = new Uint8Array(sab); let o = 0;
  for (const b of parts) { u8.set(b, o); o += b.length; }
  post({ t: 'node-lib', sab, index });
}
// ...and back: an object with one lazy property per module (enumerable, so Object.keys and `in`
// see every id). TextDecoder will not read a shared buffer, hence the slice.
function sharedLib(L) {
  const u8 = new Uint8Array(L.sab), dec = new TextDecoder(), lib = {};
  for (const [id, off, len] of L.index) {
    Object.defineProperty(lib, id, { enumerable: true, configurable: true,
      get() { decodedIds.push(id); const v = dec.decode(u8.slice(off, off + len)); Object.defineProperty(lib, id, { value: v, enumerable: true, writable: true, configurable: true }); return v; },
      set(v) { Object.defineProperty(lib, id, { value: v, enumerable: true, writable: true, configurable: true }); } });
  }
  return lib;
}

self.onmessage = async (ev) => {
  const m = ev.data;
  if (m.t === 'node-thread') { onLinkMessage(m); return; }

  if (m.t === 'init') {
    trace('init received; names=' + (m.names ? m.names.length : 'none') + ' memory=' + (m.memory ? 'yes' : 'NO'));
    ctl = m.ctl; names = m.names; sigv = m.sigs;
    i32 = new Int32Array(ctl);
    i64 = new BigInt64Array(ctl);
    memory = m.memory;
    if (!memory || !(memory.buffer instanceof SharedArrayBuffer)) {
      post({ t: 'ready', ok: false, error: 'node-proc-worker needs an imported shared memory (node-stub.wasm must import env.memory)' });
      return;
    }
    // Post ready IMMEDIATELY, then fetch node's lib/ in the background.
    //
    // Fetching before ready left a long async window in which this process was not
    // yet registered with the kernel. In a pipeline that is fatal: the reader (cat)
    // saw no writers, took EOF and exited, readers dropped to 0, and node's first
    // write to fd 1 came back EPIPE + SIGPIPE (exit 141). A wasm guest instantiates
    // synchronously and never opens that window.
    // The kernel's copy of lib/ (another node process parsed it): no fetch, no parse; each module
    // is decoded when it is first required (see sharedLib).
    if (m.nodeLib && m.nodeLib.sab instanceof SharedArrayBuffer) {
      const lib = sharedLib(m.nodeLib);
      libPromise = Promise.resolve(lib); post({ t: 'ready', ok: true, memory });
      if (m.spare && Array.isArray(m.nodeWarm)) warmBuiltins(lib, m.nodeWarm);
      return;
    }
    libPromise = (async () => {
      // The gzipped bundle is what ships (883KB vs 3967KB). DecompressionStream is
      // already a dependency, so inflating it costs nothing we were not paying.
      const gz = await hostFetch(new PlatformURL('./node-lib.json.gz', HERE));
      let lib;
      if (gz.ok) {
        const stream = gz.body.pipeThrough(new DecompressionStream('gzip'));
        lib = JSON.parse(await new Response(stream).text());
      } else {
        const r = await hostFetch(new PlatformURL('./node-lib.json', HERE));
        if (!r.ok) throw new Error('node-lib.json ' + r.status + ' (and .gz ' + gz.status + ')');
        lib = await r.json();
      }
      try { shareLib(lib); } catch (_) {}   // for the next node processes (an old kernel ignores it)
      return lib;
    })();
    post({ t: 'ready', ok: true, memory });
    return;
  }

  if (m.t === 'run') {
    trace('run received');
    runStarted = true;
    if (m.mode === 'thread') threadMode = { tid: m.tid | 0, parentTid: m.startArg | 0 };
    let code = 0;
    if (!libSources) {
      try { libSources = await libPromise; }
      catch (e) {
        post({ t: 'trap', error: 'lib fetch failed: ' + e.message });
        Atomics.store(i32, 3, 70); Atomics.store(i32, 0, ST_DONE); Atomics.notify(i32, 0);
        post({ t: 'exit', code: 70 });
        return;
      }
    }
    try { code = await runNode(); }
    catch (e) {
      if (e instanceof ProcExit) { code = e.code; if (threadMode) { finishProcess(code); return; } }
      else { trace('RUN THREW: ' + String((e && e.stack) || e).slice(0, 500)); code = 139; post({ t: 'trap', error: String((e && e.stack) || e).slice(0, 800) }); }
    }
    // Drain the event loop before exiting, the way node does. Bounded so a runaway
    // interval cannot wedge the process forever.
    const pending = runNode.pending;
    if (pending) {
      // Exit when the loop has been QUIET for a while, not the instant the counter
      // touches zero. The count legitimately dips between async boundaries -- a pump
      // re-schedules itself, node emits 'close' on a later tick, a handler starts the
      // next child -- and sampling exactly in one of those gaps retired the process
      // with work still to come. That is what made async child_process and ESM output
      // appear in some runs and not others, and why adding a console.log "fixed" it.
      // Requiring sustained quiet turns a knife-edge race into a stable condition.
      // The cap is on being STUCK, not on taking a while. It used to be a flat
      // 10s from the moment main() returned, which silently truncated any job that
      // simply took longer: `npm-lite express` installs ~70 packages over ~30s, so it
      // was cut off mid-package at 9.8s, wrote a partial tree, and exited 0. The
      // failure then surfaced much later as "Cannot find module" from a package that
      // looked installed -- and the count varied run to run with the network, which
      // is what made it look like a race rather than a timeout.
      //
      // Node's own rule is simply "run until the loop is empty", so progress must not
      // be penalised. The deadline now resets whenever the pending count CHANGES,
      // i.e. whenever anything at all completes or is scheduled; only a process that
      // has made no progress whatsoever for STUCK_MS is abandoned. A runaway interval
      // still keeps the process alive, exactly as it would in node -- the walios tool
      // has its own run deadline for that, which suspends rather than truncates.
      // (event-loop.js runToCompletion: the loop above, then node's own end of process --
      // 'beforeExit', which may schedule more work, then 'exit'.) It waits on the
      // PLATFORM's timer: the global setTimeout is node's now, and would hold the loop.
      const { runToCompletion } = require('./event-loop.js');
      const PT = globalThis.__waliosPlatformTimers || globalThis;
      try {
        await runToCompletion(runNode.rt || { pending }, {
          quietMs: 120, stuckMs: Infinity,   // node runs until its loop is empty; a stuck one is ended by a signal (timeout/kill), as on Linux
          onWarn: (s) => post({ t: 'warn', s }),
          sleep: (ms) => new Promise((r) => PT.setTimeout(r, ms)),
          isDead: () => finished || Atomics.load(i32, 0) === ST_DIE,
        });
        if (Atomics.load(i32, 0) === ST_DIE) code = Atomics.load(i32, 3) & 0xff;
      } catch (e) {
        if (e instanceof ProcExit) code = e.code;   // process.exit() from an 'exit' listener
        else throw e;
      }
      const rt = runNode.rt;
      if (rt && typeof rt.process.exitCode === 'number') code = rt.process.exitCode;
    }
    finishProcess(code);
    return;
  }
};

// The end of the process, exactly once -- at the end of 'run' above, or the moment an
// exit_group unwind (ProcExit: process.exit() inside a timer, an IPC message, a stream
// callback) surfaces from a callback outside main(). It used to surface as an uncaught
// worker error with the loop still "busy", so the kernel never heard the process end and
// the parent waited forever on a child that had already called process.exit(0).
// After reporting, the worker stops: no 'beforeExit'/'exit' or timer may run after exit.
// A spare compiles, a few modules at a time, what the last boot used -- the same strings boot.js
// compiles (requireBuiltin, primordials), so boot takes the functions as they are. The run, when
// it comes, stops it: whatever is not compiled by then boot compiles itself, as before.
function warmBuiltins(lib, ids) {
  precompiled = new Map();
  let i = 0;
  const step = () => {
    if (runStarted) return;
    const end = Math.min(ids.length, i + 24);   // ~10 ms a step: the most a run waits for one
    for (; i < end; i++) {
      const k = ids[i];
      if (typeof k !== 'string' || !(k in lib)) continue;
      try {
        if (k === 'internal/per_context/primordials') { precompiled.set('\0primordials', new Function('exports', 'primordials', lib[k])); continue; }
        // boot asks for `x` and reads lib['x/index'] when lib has no `x`: the source URL names x
        const id = k.endsWith('/index') && !(k.slice(0, -6) in lib) ? k.slice(0, -6) : k;
        if (!precompiled.has(id)) precompiled.set(id, new Function('exports', 'require', 'module', 'process', 'internalBinding', 'primordials', lib[k] + '\n//# sourceURL=node:' + id));
      } catch (_) {}
    }
    if (i < ids.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

let finished = false;
function finishProcess(code) {
  if (finished) return;
  finished = true;
  // the builtins this boot used, for the kernel's next node spare to compile ahead
  if (!threadMode && decodedIds.length) { try { post({ t: 'node-warm', ids: decodedIds.slice(0, 400) }); } catch (_) {} }
  // a thread ends itself only: its Worker handle hears the exit code; the process lives on
  if (threadMode) { try { threadLink.send(threadMode.parentTid, { kind: 'exit', code: code | 0 }); } catch (_) {} }
  Atomics.store(i32, 3, code | 0);
  Atomics.store(i32, 0, ST_DONE);
  Atomics.notify(i32, 0);
  post({ t: 'exit', code });
  // Not closeWorker() right here: Chrome drops what this worker posted but had not yet flushed
  // -- the {kind:'exit'} to the parent thread and the {t:'exit'} above went missing, so a
  // Worker's 'exit' never fired (test-worker-console-listeners: one of ten hung). The kernel
  // terminates this worker when {t:'exit'} arrives; the close is only the fallback.
  // A main process closes at once, as before: lingering, its node loop (sockets, timers) kept
  // running after the exit and stalled the next processes' network (desktop e2e).
  if (threadMode) { const PT = globalThis.__waliosPlatformTimers || globalThis; PT.setTimeout(() => { try { closeWorker(); } catch (_) {} }, 2000); }
  else { try { closeWorker(); } catch (_) {} }
}
Object.defineProperty(globalThis, '__waliosOnProcExit', { value: (code) => finishProcess(code), writable: true, configurable: true, enumerable: false });
self.addEventListener('error', (ev) => {
  const e = ev && ev.error;
  if (e && e.__waliosProcExit) { ev.preventDefault(); finishProcess(e.code); return; }
  // Any other exception that reached the top of the worker came out of a callback we ran
  // for node (a socket/pipe pump, a port, a timer): node's TriggerUncaughtException --
  // 'uncaughtException' listeners, else print + exit 1 -- not a dead worker (exit 139).
  const rt = runNode.rt;
  if (rt && rt.pending && typeof rt.pending.onError === 'function' && !finished) {
    ev.preventDefault();
    try { rt.pending.onError(e !== undefined ? e : new Error(String(ev.message))); }
    catch (e2) { if (e2 && e2.__waliosProcExit) finishProcess(e2.code); else throw e2; }
  }
});
self.addEventListener('unhandledrejection', (ev) => {
  const e = ev && ev.reason;
  if (e && e.__waliosProcExit) { ev.preventDefault(); finishProcess(e.code); }
});

async function runNode() {
  const { makeArena, makeSyscalls } = require('./syscall-bridge.js');
  const { KernelVfs } = require('./kernel-vfs.js');
  const { boot } = require('./boot.js');
  const { shimFactories } = require('./shims.js');
  const { main } = require('./node-main.js');

  const sys = makeSyscalls(names, hostCall);
  // a thread's syscall scratch is its own: fresh pages past the end of the shared memory
  const arena = makeArena(memory, threadMode ? memory.grow(64) * 65536 : (1 << 16));
  let setup = null;
  if (threadMode) {
    setup = setupMsg || await new Promise((res) => { setupWaiter = res; });
    threadMode.name = setup.name;
    threadMode.limits = setup.limits;
  }

  // Unbuffered diagnostic straight to fd 2 -- no node streams, no buffering, no
  // event loop. If node's own stdout is broken this still gets through.
  const DEBUG = (typeof self !== 'undefined' && self.WALIOS_NODE_DEBUG) || false;
  const raw = (s2) => {
    if (!DEBUG) return;
    trace(s2);
    try {
      const b = new TextEncoder().encode('[node-dbg] ' + s2 + String.fromCharCode(10));
      const p2 = arena.bytes(b);
      sys.write(2, p2, b.length);
      arena.reset();
    } catch (_) { /* nothing we can do */ }
  };

  // crypto.wasm & co. next to this worker, SYNCHRONOUSLY (realm.loadWasm, boot.js): a sync XHR is
  // allowed in a worker and goes through the HTTP cache. Each module is fetched once per worker.
  const wasmCache = new Map();
  function loadWasm(name) {
    if (wasmCache.has(name)) return wasmCache.get(name);
    if (!/^[a-z0-9]+\.wasm$/.test(name)) throw new Error('no such module: ' + name);   // user code can get here (--expose-internals)
    const x = new HostXHR();
    x.open('GET', new PlatformURL('./' + name, HERE).href, false);
    x.responseType = 'arraybuffer';
    x.send();
    if (x.status !== 200 || !x.response) throw new Error(name + ': HTTP ' + x.status);
    const bytes = new Uint8Array(x.response);
    wasmCache.set(name, bytes);
    return bytes;
  }

  raw('runNode entered; names=' + names.length + ' libSources=' + (libSources ? Object.keys(libSources).length : 'NULL'));

  let vfs, rt;
  try {
    vfs = new KernelVfs(sys, arena);

    const bootOpts = { sources: libSources, vfs, shimFactories, sys, mem: arena, trace, threadLink, thread: threadMode, loadWasm, precompiled };
    // a thread's options are its execArgv (inherited from the parent by default), not argv
    if (threadMode) bootOpts.cli = require('./cli-options.js').parseCli(setup.execArgv || []);
    rt = boot(null, bootOpts);
    // the link is up: what other threads sent so far, then everything as it arrives
    const threadsApi = rt.internalBinding('messaging')[Symbol.for('walios.threads')];
    if (threadsApi) {
      linkDeliver = (from, d) => threadsApi.onLink(from, d);
      for (const lm of linkBuf.splice(0)) linkDeliver(lm.from | 0, lm.data);
    }
    if (threadMode) {
      // process.exit() in a thread: END the thread here (report, DONE, close) and only then
      // unwind -- the unwind alone could be caught on its way out (a listener's try/catch in
      // event_target, a tick runner) and the thread would linger until the stuck-loop cap
      rt.realm.exitThread = (c) => { finishProcess(c | 0); throw new ProcExit(c | 0); };
      rt.realm.onTerminate = () => finishProcess(1);
    }
    raw('boot ok; lib modules=' + rt.trace.loaded.length);
  } catch (e) {
    raw('BOOT FAILED: ' + ((e && e.stack) || e));
    return 70;
  }

  let code;
  try {
    code = threadMode ? require('./thread-main.js').threadMain(rt, setup) : await main(rt, sys, arena, trace);
    raw('main returned ' + code + '; syscalls=' + vfs.calls);
  } catch (e) {
    if (e instanceof ProcExit) throw e;       // process.exit() during main (a thread's: no exit_group)
    raw('MAIN THREW: ' + String((e && e.stack) || e).slice(0, 600));
    return 70;
  }
  // Node exits when the loop is empty, not when the main script ends. Hand the
  // pending count back so the caller can drain before retiring the process --
  // without this, a setTimeout or an unresolved promise is simply dropped.
  runNode.pending = rt.pending;
  runNode.rt = rt;
  // Signals: the kernel delivers one at a syscall boundary, and a node process waiting on
  // its event loop (or on a promise inside main) makes none -- `kill` and `timeout` had no
  // effect until the 120 s no-progress cap. So touch the kernel every 50 ms for the whole
  // life of the process; a fatal signal then ends it right there.
  if (!threadMode) {
    const PT = globalThis.__waliosPlatformTimers || globalThis;
    const poke = () => {
      if (finished) return;
      try { sys.getpid(); } catch (e) { if (e instanceof ProcExit) { finishProcess(e.code); return; } }
      PT.setTimeout(poke, 50);
    };
    PT.setTimeout(poke, 50);
  }

  post({ t: 'result', code, calls: vfs.calls,
                     loaded: rt.trace.loaded.length, bindings: rt.trace.bindings.size });
  return code;
}
sealHost();
})();
