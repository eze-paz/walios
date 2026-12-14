'use strict';
// Boot Node's real lib/*.js against a synthetic internalBinding.
//
// This is the Phase-0 spike: NOTHING in lib/ is modified or reimplemented. We only
// supply the six wrapper parameters Node's own BuiltinLoader supplies
// (see lib/internal/bootstrap/realm.js:400):
//     fn(exports, require, module, process, internalBinding, primordials)
// If node's lib/ boots on top of that, the whole walios-node design is engineering.

// Host fs/path are used ONLY to read lib/*.js off disk when running under node.
// In a walios worker there is no host fs, so opts.sources (id -> source) is passed
// instead and these stay null. Guest code never sees either.
let hostFs = null, hostPath = null;
try { hostFs = require('fs'); hostPath = require('path'); } catch (_) { /* worker */ }
const { Vfs } = require('./vfs.js');
const { makeBindings } = require('./bindings.js');

function boot(libDir, opts = {}) {
  const trace = { bindings: new Set(), stubbed: new Set(), used: new Set(), missing: new Set(), loaded: [], stderr: [] };
  const vfs = opts.vfs || new Vfs();
  // Filled in below; the bindings close over it so user code sees OUR realm globals.
  // Outstanding async work, so the process can wait for it instead of exiting the
  // instant main() returns. Declared here because tcp_wrap captures it at construction.
  const pending = { n: 0, onError: (e) => { throw e; } };
  const realm = { sys: opts.sys || null, mem: opts.mem || null, pending, trace: opts.trace || null };
  // worker_threads: a thread's identity ({ tid, parentTid, name }) and the link to the other
  // threads of the process ({ send(toTid, data) }) -- messaging.js and the worker binding use both
  realm.thread = opts.thread || null;
  realm.threadLink = opts.threadLink || null;
  // The command line, parsed BEFORE any lib/ code runs: internal/options.js caches the option
  // values on first read, and the bootstrap reads them. (cli-options.js; node-main uses it too.)
  realm.cli = opts.cli || null;
  // loadWasm(name): a module next to this one (crypto.wasm), its bytes SYNCHRONOUSLY -- node's
  // crypto API is synchronous (createHash().digest()), so the binding instantiates on first use.
  // The node worker answers with a sync XHR, nt-host with a file read. Without it: no OpenSSL.
  realm.loadWasm = opts.loadWasm || null;
  const OPENSSL = realm.loadWasm ? '3.0.16' : null;
  if (!realm.cli && opts.sys && opts.sys.argc && opts.mem) {
    try {
      const argv = require('./node-main.js').readArgv(opts.sys, opts.mem);
      realm.cli = require('./cli-options.js').parseCli(argv.slice(1));
    } catch (e) { trace.stderr.push('cli parse: ' + e.message); }
  }
  const internalBinding = makeBindings(vfs, trace, realm);

  // ---- primordials: node's own file, run as node runs it --------------------
  const primSrc = opts.sources
    ? opts.sources['internal/per_context/primordials']
    : hostFs.readFileSync(hostPath.join(libDir, 'internal/per_context/primordials.js'), 'utf8');
  if (!primSrc) throw new Error('primordials source not available');
  const primordials = {};
  // eslint-disable-next-line no-new-func
  // (a node spare compiled it ahead: node-proc-worker.js warmBuiltins)
  const primFn = opts.precompiled && opts.precompiled.get('\0primordials');
  if (primFn) opts.precompiled.delete('\0primordials');
  (primFn || new Function('exports', 'primordials', primSrc))({}, primordials);
  // node's other per-context scripts (internal/per_context/domexception) run later, on first use,
  // over the same primordials (messaging.js: node's own DOMException, not the platform's)
  realm.primordials = primordials;
  realm.libSource = (id) => opts.sources ? opts.sources[id]
    : (() => { try { return hostFs.readFileSync(hostPath.join(libDir, id + '.js'), 'utf8'); } catch (_) { return undefined; } })();

  // ---- a minimal process object (Phase 1 replaces this with the real bootstrap)
  const listeners = new Map();
  const tickQueue = [];

  const process = {
    platform: 'linux', arch: 'wasm32',
    version: 'v22.23.2',
    versions: Object.assign({ node: '22.23.2', v8: '12.4.0', walios: '0.0.1' }, OPENSSL ? { openssl: OPENSSL } : {}),
    // process.config: the build's gyp variables, which node's own test/common reads at load
    // (process.config.variables.*) to decide what to skip. Truthful for THIS node: the page's
    // V8 with full ICU, OpenSSL 3.0 when crypto.wasm can load (crypto-binding.js), no inspector,
    // a static (not shared) build.
    config: Object.freeze({ target_defaults: { default_configuration: 'Release' },
      variables: Object.freeze({ asan: 0, coverage: false, is_debug: 0, node_module_version: 127,
        node_shared: false, node_shared_openssl: false, node_use_openssl: OPENSSL ? 'true' : 'false', openssl_is_fips: false,
        node_use_amaro: false, node_use_node_code_cache: false, node_use_node_snapshot: false,
        node_use_v8_platform: true, v8_enable_i18n_support: 1, v8_enable_inspector: 0,
        icu_small: false, node_builtin_shareable_builtins: [], host_arch: 'wasm32', target_arch: 'wasm32',
        napi_build_version: '9', node_prefix: '/usr' }) }),
    argv: ['/bin/node', '/eval'], argv0: 'node',
    execPath: '/bin/node',
    // Real node always has this as an array. child_process.fork() spreads it into the
    // child's argv and validates every element, so `undefined` is not a harmless gap --
    // fork() died in validateArgumentsNullCheck before it ever spawned anything.
    execArgv: [],
    env: { NODE_ENV: '', PATH: '/bin:/usr/bin', HOME: '/root' },
    pid: 42, ppid: 1,
    // the kernel's working directory (getcwd/chdir) when the vfs is the kernel's
    cwd: () => (vfs.getcwd ? vfs.getcwd() : '/'),
    chdir: (d) => { if (vfs.chdir) vfs.chdir(String(d)); },
    exitCode: undefined,
    // Actually EXIT. This used to only record a code and return, so process.exit()
    // was a no-op with a misleading name: the script carried on, and anything holding
    // the loop open (an IPC pump, a read pump) kept the process alive. A forked child
    // that called process.exit(0) therefore never terminated, was never reaped, and
    // its parent sat out the drain deadline waiting for an 'exit' event that could
    // not come.
    //
    // exit_group retires the process kernel-side; the syscall does not return -- the
    // control block flips to DIE and hostCall throws ProcExit, which unwinds to the
    // worker's run handler. That unwind IS the exit, so nothing after this runs.
    exit(code) {
      this.exitCode = code === undefined ? (this.exitCode === undefined ? 0 : this.exitCode) : code;
      if (opts.sys && opts.sys.exit_group) opts.sys.exit_group(this.exitCode | 0);
    },
    // Onto the REAL microtask queue. The old synthetic queue was drained by nothing,
    // so every process.nextTick callback was silently dropped.
    nextTick(fn, ...a) { pending.n++; queueMicrotask(() => { pending.n--; try { fn(...a); } catch (e) { pending.onError(e); } }); },
    emitWarning(w) { trace.stderr.push('Warning: ' + (w && w.message ? w.message : w)); },
    on(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); return this; },
    once(ev, fn) { return this.on(ev, fn); },
    off() { return this; }, removeListener() { return this; },
    emit(ev, ...a) { const l = listeners.get(ev); if (!l) return false; for (const f of l) f(...a); return true; },
    listenerCount(ev) { return (listeners.get(ev) || []).length; },
    hrtime: Object.assign(() => { const t = performance.now() * 1e6; return [Math.floor(t / 1e9), Math.trunc(t % 1e9)]; },
      { bigint: () => BigInt(Math.trunc(performance.now() * 1e6)) }),
    uptime: () => performance.now() / 1000,
    noDeprecation: false, throwDeprecation: false, traceDeprecation: false,
    features: { cached_builtins: false },
    release: { name: 'node' },
    _rawDebug: (s) => trace.stderr.push(String(s)),
    binding() { throw new Error('process.binding() is not available in walios-node'); },
    _drainTicks() { while (tickQueue.length) { const [fn, a] = tickQueue.shift(); fn(...a); } },
  };

  realm.process = process;
  // Timers go through the realm so outstanding ones can be counted; user code that
  // calls setTimeout must keep the process alive, exactly as in node.
  // A LIVE INTERVAL KEEPS THE PROCESS ALIVE, as it does in node. setInterval used to
  // be a bare passthrough that counted for nothing, so a script whose only remaining
  // work was an interval could be retired at any moment -- and an explicit
  // `setInterval` keepalive, the obvious way to hold a long async job open, did
  // nothing at all. npm-lite installing express stopped partway and exited 0 because
  // of this: the tree was written as far as it got, and the failure only surfaced
  // later as "Cannot find module" from a package that looked installed.
  //
  // The count is released by clearInterval (or when the process ends), so an interval
  // nobody clears holds the process open exactly as node's does.
  const liveIntervals = new Set();
  const timers = {
    // Decrement AFTER the callback, not before: a callback that schedules more work
    // must not have the count drop to zero in the window between the two.
    setTimeout: (fn, ms, ...a) => { pending.n++; return setTimeout(() => { try { fn(...a); } catch (e) { pending.onError(e); } finally { pending.n--; } }, ms); },
    setInterval: (fn, ms, ...a) => {
      pending.n++;
      const id = setInterval(() => { try { fn(...a); } catch (e) { pending.onError(e); } }, ms);
      liveIntervals.add(id);
      return id;
    },
    setImmediate: (fn, ...a) => { pending.n++; return setTimeout(() => { try { fn(...a); } catch (e) { pending.onError(e); } finally { pending.n--; } }, 0); },
    clearTimeout: (t) => { if (t !== undefined) { clearTimeout(t); if (pending.n > 0) pending.n--; } },
    clearInterval: (t) => {
      if (t !== undefined) {
        clearInterval(t);
        if (liveIntervals.delete(t) && pending.n > 0) pending.n--;
      }
    },
  };
  Object.assign(realm, timers);
  realm.global = Object.assign({ process, console: { log: (...a) => trace.stderr.push(a.join(' ')) } }, timers);

  // ---- the builtin loader (mirrors BuiltinModule.compileForInternalLoader) ---
  const cache = new Map();
  const srcCache = new Map();

  // Either a preloaded {id: source} map (worker) or lib/ on disk (node).
  const sources = opts.sources || null;
  function readSource(id) {
    if (srcCache.has(id)) return srcCache.get(id);
    let out = null;
    if (sources) {
      out = sources[id] ?? sources[id + '/index'] ?? null;
    } else {
      for (const p of [hostPath.join(libDir, id + '.js'), hostPath.join(libDir, id, 'index.js')]) {
        try { if (hostFs.statSync(p).isFile()) { out = hostFs.readFileSync(p, 'utf8'); break; } } catch (_) { /* next */ }
      }
    }
    srcCache.set(id, out);
    return out;
  }

  // internal/bootstrap/realm IS this loader -- in real Node it is the bootstrap that
  // installs internalBinding, so it cannot be run through the wrapper that already
  // takes internalBinding as a parameter ("Identifier 'internalBinding' has already
  // been declared"). We serve its exports synthetically instead.
  // BuiltinModule.map.get(id).compileForPublicLoader() is how `require('fs')` from
  // USER code reaches a builtin (cjs/loader.js loadBuiltinModule). Entries are made
  // lazily -- there are 341 lib files and eager facades would defeat lazy loading.
  // A builtin id is a bare specifier that resolves inside lib/ and is not internal/.
  // Anything with a path separator or an extension is user code, never a builtin.
  // --expose-internals (BuiltinModule.exposeInternals): user code may require('internal/...')
  let internalsExposed = false;
  const isBuiltinId = (raw) => {
    const id = String(raw).replace(/^node:/, '');
    if (id.startsWith('internal/') && !internalsExposed) return false;
    if (id.startsWith('.') || id.startsWith('/') || id.includes('\\')) return false;
    if (/\.(js|cjs|mjs|json|node)$/.test(id)) return false;
    return readSource(id) !== null;
  };

  const SCHEME_ONLY = ['sea', 'sqlite', 'test', 'test/reporters'];
  let userIds = null;
  function userBuiltinIds() {
    if (userIds) return userIds.slice();
    let ids = [];
    if (sources) ids = Object.keys(sources);
    else if (libDir) {
      const walk = (dir, pre) => {
        for (const e of hostFs.readdirSync(dir, { withFileTypes: true })) {
          if (e.isDirectory()) walk(hostPath.join(dir, e.name), pre + e.name + '/');
          else if (e.name.endsWith('.js')) ids.push(pre + e.name.slice(0, -3));
        }
      };
      try { walk(libDir, ''); } catch (_) {}
    }
    userIds = ids.filter((id) => !id.startsWith('internal/') && !SCHEME_ONLY.includes(id)).sort();
    return userIds.slice();
  }

  const facades = new Map();
  class BuiltinMap extends Map {
    get(id) {
      if (facades.has(id)) return facades.get(id);
      if (readSource(id) === null) return undefined;
      const facade = {
        id,
        canBeRequiredByUsers: !id.startsWith('internal/') || internalsExposed,
        compileForPublicLoader: () => requireBuiltin(id),
        getESMFacade: () => undefined,
        syncExports: () => {},
        get exports() { return requireBuiltin(id); },
      };
      facades.set(id, facade);
      return facade;
    }
    has(id) { return readSource(id) !== null; }
  }

  const BuiltinModule = {
    map: new BuiltinMap(),
    exists: (id) => readSource(id) !== null,
    isBuiltin: (id) => readSource(String(id).replace(/^node:/, '')) !== null,
    // MUST be true only for real builtin ids. Returning true for any non-internal
    // string makes _load treat '/app/index.js' as a builtin and crash in
    // loadBuiltinModule (helpers.js:118) on an undefined map entry.
    canBeRequiredByUsers: (id) => isBuiltinId(id),
    canBeRequiredWithoutScheme: (id) => isBuiltinId(id),
    normalizeRequirableId: (id) => (isBuiltinId(id) ? String(id).replace(/^node:/, "") : undefined),
    // node's lists (internal/bootstrap/realm.js): every non-internal id, minus the ones only
    // reachable as node:<id>. Empty lists left Module.builtinModules null, and lib/repl.js filters
    // it at load (every repl test died on "Array.prototype.filter called on null").
    getSchemeOnlyModuleNames: () => SCHEME_ONLY.slice(),
    getCanBeRequiredByUsersWithoutSchemeList: () => userBuiltinIds(),
    allowRequireByUsers: () => {},
    setRealmAllowRequireByUsers: () => {},
    exposeInternals: () => { internalsExposed = true; },
    prototype: {},
  };

  // Modules we REPLACE rather than serve from node's lib/. Each one is a front end
  // for something the platform does natively and we cannot port: crypto is OpenSSL,
  // https is OpenSSL over TCP, zlib is a native inflate. Everything else still comes
  // from node's own source -- these three are the whole deviation.
  const shims = opts.shims || {};

  // internalBinding('util').defineLazyProperties needs to load builtins, so the
  // loader has to be reachable from the binding table. requireBuiltin is a
  // hoisted function declaration, so this is set before any module evaluates.
  realm.requireBuiltin = requireBuiltin;
  realm.shims = shims;   // node-main.js / thread-main.js drop the tls/https shims (real TLS) unless WALIOS_NODE_TLS=0

  function requireBuiltin(id) {
    if (typeof id !== 'string') throw new TypeError('require() id must be a string, got ' + typeof id);
    if (id.startsWith('node:')) id = id.slice(5);
    if (shims[id]) return shims[id];
    if (id === 'internal/bootstrap/realm') return { BuiltinModule, require: requireBuiltin };
    if (cache.has(id)) return cache.get(id).exports;

    const src = readSource(id);
    if (src === null) {
      // deps/ bundles (acorn, undici, cjs-module-lexer...) live outside lib/ -- out of
      // scope for Phase 0; record and hand back an empty module rather than dying.
      trace.missing.add('require:' + id);
      const empty = { exports: {} };
      cache.set(id, empty);
      return empty.exports;
    }

    const mod = { exports: {}, id, loaded: false, loading: true };
    cache.set(id, mod);
    let fn;
    try {
      // eslint-disable-next-line no-new-func
      // named node:<id> as in node, so stack traces read "(node:https:..)" -- agent-base (npm's
      // HTTP agent) decides http vs https by looking for exactly that frame in new Error().stack
      fn = opts.precompiled && opts.precompiled.get(id);   // compiled ahead by a node spare, from this same source
      if (fn) opts.precompiled.delete(id);
      else fn = new Function('exports', 'require', 'module', 'process', 'internalBinding', 'primordials', src + '\n//# sourceURL=node:' + id);
    } catch (e) {
      throw new Error('compile failed for ' + id + ': ' + e.message);
    }
    try {
      fn(mod.exports, requireBuiltin, mod, process, internalBinding, primordials);
    } catch (e) {
      e.message = '[' + id + '] ' + e.message;
      throw e;
    }
    mod.loaded = true; mod.loading = false;
    trace.loaded.push(id);
    return mod.exports;
  }

  // ---- minimal bootstrap ----------------------------------------------------
  // Phase 1 replaces this with node's real internal/process/pre_execution.js. For now,
  // only the initialisers whose absence leaves a module half-built (debuglog leaves
  // testEnabled undefined, which crashes the first stream that logs).
  try {
    const dbg = requireBuiltin('internal/util/debuglog');
    if (typeof dbg.initializeDebugEnv === 'function') dbg.initializeDebugEnv(process.env.NODE_DEBUG || '');
  } catch (e) { trace.stderr.push('debuglog init: ' + e.message); }

  try { realm.Buffer = requireBuiltin('buffer').Buffer; realm.global.Buffer = realm.Buffer; } catch (_) {}
  // cares_wrap reads /etc/hosts before going to the wire, like any resolver.
  realm.readFileSync = (p2, e) => requireBuiltin('fs').readFileSync(p2, e);

  // http/https need the guest's own EventEmitter, so they are wired after boot.
  if (opts.shimFactories) {
    try {
      const EE = requireBuiltin('events');
      Object.assign(shims, opts.shimFactories({ EventEmitter: EE, require: requireBuiltin, pending, sys: opts.sys, mem: opts.mem, hasCryptoWasm: !!realm.loadWasm }));
    } catch (e) { trace.stderr.push('shim wiring failed: ' + e.message); }
  }

  // A diagnostic straight to fd 2, no streams (process._rawDebug, abort()).
  realm.rawStderr = (s) => { try { if (vfs.write) vfs.write(2, new TextEncoder().encode(s)); } catch (_) {} };

  const rt = { require: requireBuiltin, process, primordials, internalBinding, vfs, trace, realm, pending, legacyListeners: listeners };
  // The process object, by node's own bootstrap code (process-setup.js). Opt out with
  // opts.legacyProcess for an A/B against the hand-built one.
  if (!opts.legacyProcess) {
    const { setupProcess } = require('./process-setup.js');
    setupProcess(rt);
  }
  return rt;
}

module.exports = { boot };
