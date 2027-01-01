'use strict';
// The `process` object, built the way node's bootstrap builds it -- by node's own code.
//
// boot.js used to hand-build a process object and stop there, so ~45 members real node has
// were simply absent (umask, kill, memoryUsage, cpuUsage, resourceUsage, title, ref/unref,
// getBuiltinModule, setUncaughtExceptionCaptureCallback, allowedNodeEnvironmentFlags...) and
// it was not even an EventEmitter. Node's own test/common dies at load on the first of them.
//
// This is the process-object half of lib/internal/bootstrap/node.js, in its order, calling
// the same lib/ code (internal/process/per_thread, the bootstrap/switches/* scripts,
// internal/process/execution) over our bindings. What it deliberately does NOT take over yet
// is the event loop -- process.nextTick, timers and setImmediate stay on boot.js's pending
// counter, which is what decides when a walios process exits. That is stage B.

function setupProcess(rt) {
  const { process, require: R, internalBinding, realm, legacyListeners } = rt;
  const sys = realm.sys;
  const num = (f, d) => { try { const r = Number(f()); return r >= 0 ? r : d; } catch (_) { return d; } };

  // ---- error.stack, formatted as node formats it (bootstrap/realm.js setupPrepareStackTrace) --
  // node hands V8 a PrepareStackTraceCallback, so a stack's header is written when .stack is
  // first READ, from the message as it is then -- and a NodeError's says "Name [CODE]: msg".
  // Without it the page's V8 froze the header at construction: every NodeError whose message
  // is set after super() (all the function-message ones) printed a bare "TypeError".
  // Error.prepareStackTrace is the one hook the page offers; node's callback, which calls a
  // user-installed Error.prepareStackTrace, finds this one there and is told the default.
  try {
    const { prepareStackTraceCallback, ErrorPrepareStackTrace } = R('internal/errors');
    let inside = false;
    const prepareStackTrace = function prepareStackTrace(error, trace) {
      if (inside) return ErrorPrepareStackTrace(error, trace);
      inside = true;
      try { return prepareStackTraceCallback(globalThis, error, trace); } finally { inside = false; }
    };
    Object.defineProperty(Error, 'prepareStackTrace', { value: prepareStackTrace, writable: true, configurable: true, enumerable: false });
  } catch (_) {}

  // ---- node's own web globals (bootstrap/web/exposed-wildcard.js) --------------------------
  // The page's URL, AbortController and EventTarget are not node's: `u instanceof URL` was false
  // for url.pathToFileURL()'s result, and node's events code refused the page's AbortSignal
  // ("The "emitter" argument must be an instance of EventEmitter or EventTarget"). The kernel
  // glue that needs the page's URL captured it first (bindings.js, node-proc-worker.js).
  try {
    const { exposeInterface, exposeLazyInterfaces } = R('internal/util');
    const { URL, URLSearchParams } = R('internal/url');
    exposeInterface(globalThis, 'URL', URL);
    exposeInterface(globalThis, 'URLSearchParams', URLSearchParams);
    exposeLazyInterfaces(globalThis, 'internal/abort_controller', ['AbortController', 'AbortSignal']);
    const { EventTarget, Event } = R('internal/event_target');
    exposeInterface(globalThis, 'Event', Event);
    exposeInterface(globalThis, 'EventTarget', EventTarget);
    exposeLazyInterfaces(globalThis, 'internal/worker/io', ['BroadcastChannel']);
  } catch (_) {}

  // ---- an EventEmitter, as bootstrap/node.js's setupProcessObject makes it ---------------
  const EventEmitter = R('events');
  for (const k of ['on', 'once', 'off', 'removeListener', 'emit', 'listenerCount']) delete process[k];
  function processCtor() {}
  const proto = Object.create(EventEmitter.prototype, {
    constructor: { value: processCtor, writable: true, configurable: true },
  });
  Object.defineProperty(processCtor, 'name', { value: 'process' });
  Object.setPrototypeOf(process, proto);
  EventEmitter.call(process);
  Object.defineProperty(process, Symbol.toStringTag, { enumerable: false, writable: true, configurable: false, value: 'process' });
  // anything that registered on the old stand-in before this point
  if (legacyListeners) for (const [ev, fns] of legacyListeners) for (const f of fns) process.on(ev, f);

  // ---- identity, from the kernel (patchProcessObject's job in C++) ------------------------
  if (sys && sys.getpid) process.pid = num(sys.getpid, process.pid);
  if (sys && sys.getppid) process.ppid = num(sys.getppid, process.ppid);
  let title = 'node';
  Object.defineProperty(process, 'title', { get: () => title, set: (v) => { title = String(v); }, enumerable: true, configurable: true });
  process.debugPort = 9229;
  process._exiting = false;
  process.moduleLoadList = [];
  process._eval = undefined;
  process._preload_modules = [];
  process.domain = null;
  process._linkedBinding = function _linkedBinding(name) {
    const e = new Error('No such binding: ' + name); e.code = 'ERR_INVALID_MODULE'; throw e;
  };

  // ---- methods: node's own per_thread over our process_methods binding -------------------
  const perThreadSetup = R('internal/process/per_thread');
  const rawMethods = internalBinding('process_methods');
  process.dlopen = rawMethods.dlopen;
  process.uptime = rawMethods.uptime;
  process._getActiveRequests = rawMethods._getActiveRequests;
  process._getActiveHandles = rawMethods._getActiveHandles;
  process.getActiveResourcesInfo = rawMethods.getActiveResourcesInfo;
  process.reallyExit = rawMethods.reallyExit;
  process._kill = rawMethods._kill;
  const wrapped = perThreadSetup.wrapProcessMethods(rawMethods);
  process.loadEnvFile = wrapped.loadEnvFile;
  process._rawDebug = wrapped._rawDebug;
  process.cpuUsage = wrapped.cpuUsage;
  process.threadCpuUsage = wrapped.threadCpuUsage;
  process.resourceUsage = wrapped.resourceUsage;
  process.memoryUsage = wrapped.memoryUsage;
  process.constrainedMemory = rawMethods.constrainedMemory;
  process.availableMemory = rawMethods.availableMemory;
  process.kill = wrapped.kill;
  process.exit = wrapped.exit;           // emits 'exit', then reallyExit -> exit_group
  process.execve = wrapped.execve;
  process.ref = perThreadSetup.ref;
  process.unref = perThreadSetup.unref;
  let finalizationMod;
  Object.defineProperty(process, 'finalization', {
    get() { return finalizationMod !== undefined ? finalizationMod : (finalizationMod = R('internal/process/finalization').createFinalization()); },
    set(v) { finalizationMod = v; }, enumerable: true, configurable: true,
  });
  process.hrtime = perThreadSetup.hrtime;
  process.hrtime.bigint = perThreadSetup.hrtimeBigInt;
  process.openStdin = function() { process.stdin.resume(); return process.stdin; };

  const credentials = internalBinding('credentials');
  if (credentials.implementsPosixCredentials) {
    process.getuid = credentials.getuid;
    process.geteuid = credentials.geteuid;
    process.getgid = credentials.getgid;
    process.getegid = credentials.getegid;
    process.getgroups = credentials.getgroups;
  }

  // ---- uncaught exceptions, as node routes them -------------------------------------------
  const {
    onGlobalUncaughtException, setUncaughtExceptionCaptureCallback, hasUncaughtExceptionCaptureCallback,
  } = R('internal/process/execution');
  process._fatalException = onGlobalUncaughtException;
  process.setUncaughtExceptionCaptureCallback = setUncaughtExceptionCaptureCallback;
  process.hasUncaughtExceptionCaptureCallback = hasUncaughtExceptionCaptureCallback;

  // ---- stage B: node's own task queue and timers (bootstrap/node.js, in its order) --------
  // process.nextTick is node's queue drained by processTicksAndRejections; setTimeout & co.
  // are lib/timers.js (Timeout objects: unref/ref/refresh/hasRef/[Symbol.toPrimitive]) over
  // event-loop.js. Unhandled rejections go through node's promises.js ('unhandledRejection',
  // then the default throw). Only when the bindings have a loop (a real walios process).
  if (realm.loop) {
    const { setupTaskQueue, queueMicrotask } = R('internal/process/task_queues');
    const { nextTick, runNextTicks } = setupTaskQueue();
    process.nextTick = nextTick;
    process._tickCallback = runNextTicks;
    const internalTimers = R('internal/timers');
    const { processImmediate, processTimers } = internalTimers.getTimerCallbacks(runNextTicks);
    internalBinding('timers').setupTimers(processImmediate, processTimers);
    const timers = R('timers');
    // exposed-window-or-worker.js + bootstrap/node.js's defineOperation(globalThis, ...)
    const T = {
      setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
      setInterval: timers.setInterval, clearInterval: timers.clearInterval,
      setImmediate: timers.setImmediate, clearImmediate: timers.clearImmediate,
      queueMicrotask,
    };
    Object.assign(realm, T);                  // what CJS user code is handed (bindings.js)
    if (realm.global) Object.assign(realm.global, T);
    // In the walios worker globalThis IS node's realm: lib/ code calling these as globals
    // gets node's. (Not in a host harness, where globalThis is the host's own node.)
    if (typeof WorkerGlobalScope !== 'undefined') {
      for (const [k, v] of Object.entries(T)) Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true });
      // ...and CJS code's `globalThis`/`global` is this very object (it was a separate plain
      // object, so `global.x = 1` in one module was not `x` in another, and every property
      // on it was enumerable). `global` itself, as node defines it.
      realm.global = globalThis;
      // atob/btoa are node's own (exposed-window-or-worker.js: from lib/buffer), as globals
      // navigator: node's (the worker's is the browser's)
      try { const { navigator, Navigator } = R('internal/navigator'); for (const [k, v] of [['navigator', navigator], ['Navigator', Navigator]]) Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: k === 'navigator' }); } catch (_) {}
      try { const { atob, btoa } = R('buffer'); for (const [k, v] of [['atob', atob], ['btoa', btoa]]) if (v) Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true }); } catch (_) {}
      Object.defineProperty(globalThis, 'global', { value: globalThis, writable: true, configurable: true, enumerable: false });
      // The worker's own members (onmessage, postMessage, close, name, requestAnimationFrame
      // ...) stay usable but stop enumerating, so `for (k in globalThis)` sees what it sees
      // in node: only node's enumerable globals.
      hideNonNodeGlobals();
    }
  } else if (typeof globalThis.setImmediate !== 'function' && realm.setImmediate) {
    const def = (k, v) => Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true });
    def('setImmediate', realm.setImmediate);
    def('clearImmediate', realm.clearTimeout);
  }

  // An exception out of a callback the loop ran (a timer, an immediate, a tick, a rejection
  // turned error): node hands it to process._fatalException ('uncaughtException' listeners,
  // the capture callback); unhandled, it prints the error and exits 1 -- C++'s
  // TriggerUncaughtException, which this is.
  rt.pending.onError = (e) => {
    // exit_group's unwind (process.exit() inside a callback) is not an exception: let it go
    if (e && e.__waliosProcExit) throw e;
    let handled = false;
    try { handled = process._fatalException(e); } catch (e2) { e = e2; handled = false; }
    if (handled) return;
    realm.rawStderr(formatFatal(e) + '\n\nNode.js ' + process.version + '\n');
    process.reallyExit(typeof process.exitCode === 'number' && process.exitCode !== 0 ? process.exitCode : 1);
  };

  // What node prints for an uncaught exception (PrintUncaughtException): for an Error, the
  // throwing line of the user's file with a caret under the column, a blank line, then the
  // stack; for anything else, util.inspect of the value.
  function formatFatal(e) {
    const isErr = e !== null && typeof e === 'object' && typeof e.stack === 'string';
    if (!isErr) { try { return R('internal/util/inspect').inspect(e); } catch (_) { return String(e); } }
    let header = '';
    try {
      const m = /\(?((?:\/|file:\/\/)[^\s():]+):(\d+):(\d+)\)?/.exec(e.stack.split('\n').slice(1).join('\n'));
      if (m) {
        const file = m[1].replace(/^file:\/\//, ''), line = +m[2], col = +m[3];
        const src = R('fs').readFileSync(file, 'utf8').split('\n')[line - 1];
        if (src !== undefined) header = `${file}:${line}\n${src}\n${' '.repeat(Math.max(0, col - 1))}^\n\n`;
      }
    } catch (_) {}
    return header + e.stack;
  }

  const { emitWarning, emitWarningSync } = R('internal/process/warning');
  process.emitWarning = emitWarning;
  internalBinding('process_methods').setEmitWarningSync(emitWarningSync);

  // ---- the rest of bootstrap/node.js's process surface -----------------------------------
  try {
    const { getBuiltinModule } = R('internal/modules/helpers');
    if (getBuiltinModule) process.getBuiltinModule = getBuiltinModule;
  } catch (_) {}
  try {
    const { setSourceMapsSupport, getSourceMapsSupport } = R('internal/source_map/source_map_cache');
    if (setSourceMapsSupport) {
      process.setSourceMapsEnabled = (v) => setSourceMapsSupport(v, { nodeModules: true, generatedCode: true });
      Object.defineProperty(process, 'sourceMapsEnabled', { get: () => getSourceMapsSupport().enabled, enumerable: true, configurable: true });
    }
  } catch (_) {}
  let allowed;
  Object.defineProperty(process, 'allowedNodeEnvironmentFlags', {
    get() { if (!allowed) { try { allowed = perThreadSetup.buildAllowedFlags(); } catch (_) { allowed = new Set(); } } return allowed; },
    set(v) { Object.defineProperty(this, 'allowedNodeEnvironmentFlags', { value: v, configurable: true, enumerable: true, writable: true }); },
    enumerable: true, configurable: true,
  });
  process._tickCallback = function _tickCallback() {};

  // ---- from internal/process/pre_execution.js (the steps that stand alone) -------------
  // initializeReport: process.report is node's internal/process/report over the report binding
  delete process.report;
  Object.defineProperty(process, 'report', {
    enumerable: true, configurable: true,
    get() { return R('internal/process/report').report; },
  });
  // setupDebugEnv: --expose-internals lets user code require('internal/...')
  const { getOptionValue } = R('internal/options');
  if (getOptionValue('--expose-internals')) {
    const BM = R('internal/bootstrap/realm').BuiltinModule;
    if (BM && BM.exposeInternals) BM.exposeInternals();
  }
  // setupWebCrypto: with OpenSSL (crypto-binding.js), globalThis.crypto is node's webcrypto --
  // Crypto/CryptoKey/SubtleCrypto over the same binding -- not the page's Web Crypto (which is
  // async-only and is not what require('crypto').webcrypto returns)
  if (internalBinding('config').hasOpenSSL && !getOptionValue('--no-experimental-global-webcrypto')) {
    try {
      const { defineReplaceableLazyAttribute, exposeLazyInterfaces } = R('internal/util');
      defineReplaceableLazyAttribute(globalThis, 'internal/crypto/webcrypto', ['crypto'], false, function cryptoThisCheck() {
        if (this !== globalThis && this != null) throw new (R('internal/errors').codes.ERR_INVALID_THIS)('nullish or must be the global object');
      });
      exposeLazyInterfaces(globalThis, 'internal/crypto/webcrypto', ['Crypto', 'CryptoKey', 'SubtleCrypto']);
    } catch (_) {}
  }
  // initializeCJS's first step: Module.builtinModules (require('module').builtinModules, repl's
  // completion list) from the realm's list of user-requirable builtins
  try {
    const M = R('internal/modules/cjs/loader').Module;
    if (!M.builtinModules) M.builtinModules = Object.freeze(R('internal/bootstrap/realm').BuiltinModule.getCanBeRequiredByUsersWithoutSchemeList());
  } catch (_) {}
  // process.binding(): node's own (internal/bootstrap/realm.js) -- the allowlisted bindings,
  // the runtime-deprecated ones with DEP0111, the legacy wrappers; anything else 'No such module'
  {
    const allow = new Set(['buffer', 'cares_wrap', 'config', 'constants', 'contextify', 'fs', 'fs_event_wrap', 'icu', 'inspector',
      'js_stream', 'os', 'pipe_wrap', 'process_wrap', 'spawn_sync', 'stream_wrap', 'tcp_wrap', 'tls_wrap', 'tty_wrap', 'udp_wrap', 'uv', 'zlib']);
    const deprecated = new Set(['async_wrap', 'crypto', 'http_parser', 'signal_wrap', 'url', 'v8']);
    const legacy = new Set(['natives', 'util']);
    process.binding = function binding(module) {
      module = String(module);
      if (deprecated.has(module)) {
        process.emitWarning(`Access to process.binding('${module}') is deprecated.`, 'DeprecationWarning', 'DEP0111');
        return internalBinding(module);
      }
      if (legacy.has(module)) return R('internal/legacy/processbinding')[module]();
      if (allow.has(module)) return internalBinding(module);
      throw new Error(`No such module: ${module}`);
    };
  }
  // --stack-trace-limit (a V8 flag node maps onto Error.stackTraceLimit)
  const stl = getOptionValue('--stack-trace-limit');
  if (typeof stl === 'number' && stl !== 10) Error.stackTraceLimit = stl;

  // ---- signals: the main-thread switch's hooks (is_main_thread.js) -- adding a listener for
  // a signal name starts a signal_wrap handle, removing the last stops it
  try {
    const { startListeningIfSignal, stopListeningIfSignal } = R('internal/process/signal');
    process.on('newListener', startListeningIfSignal);
    process.on('removeListener', stopListeningIfSignal);
  } catch (_) {}

  // ---- node's own switches, run as scripts like the bootstrap runs them -----------------
  // does_own_process_state: umask, chdir, cwd (cached), abort, setuid & co.
  R('internal/bootstrap/switches/does_own_process_state');
}


// `for (k in globalThis)` in node lists only node's enumerable globals. In the walios worker
// the global is a DedicatedWorkerGlobalScope: its own members (onmessage, postMessage, close,
// name, requestAnimationFrame...) stay usable but stop enumerating. Run at setup and again
// right before user code (node-main), after the last internal global is installed.
function hideNonNodeGlobals() {
  if (typeof WorkerGlobalScope === 'undefined') return;
  const keepEnumerable = new Set(['clearImmediate', 'setImmediate', 'clearInterval', 'clearTimeout',
    'setInterval', 'setTimeout', 'queueMicrotask', 'structuredClone', 'atob', 'btoa', 'fetch',
    'crypto', 'navigator', 'performance', 'AbortController']);
  for (let o = globalThis; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (keepEnumerable.has(k)) continue;
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (!d || !d.enumerable) continue;
      if (d.configurable) { try { Object.defineProperty(o, k, { ...d, enumerable: false }); } catch (_) {} }
      // non-configurable (TEMPORARY, PERSISTENT): an own non-enumerable property of the same
      // name on the global shadows it, and for...in skips shadowed keys
      else if (o !== globalThis && !Object.prototype.hasOwnProperty.call(globalThis, k)) {
        try { Object.defineProperty(globalThis, k, { value: globalThis[k], writable: false, configurable: true, enumerable: false }); } catch (_) {}
      }
    }
  }
}

module.exports = { setupProcess, hideNonNodeGlobals };
