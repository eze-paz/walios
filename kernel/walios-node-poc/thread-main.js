'use strict';
// A worker_threads thread's main: node's lib/internal/main/worker_thread.js, step for step,
// over this realm's loader (node-main.js runs the main thread the same way: CJS through
// Module._load, ESM through the esm host). The realm was booted in thread mode
// (realm.thread), so the worker binding says isMainThread=false and getEnvMessagePort() is the
// thread's end of the channel to its Worker handle.
//
// What differs from the main thread, as in node:
//   - process.stdout/stderr/stdin are worker stdio over the env port (is_not_main_thread.js):
//     the parent's Worker pipes them into its own process.stdout/stderr
//   - no process-wide state: chdir/abort/umask(set)/setuid... throw (does_not_own_process_state)
//   - signals are the main thread's
//   - process.exit() ends the THREAD (realm.exitThread), never the process (no exit_group)
//   - an uncaught exception is serialized to the parent ('error' on the Worker), exit code 1

function threadMain(rt, setup) {
  const R = rt.require, process = rt.process, realm = rt.realm, internalBinding = rt.internalBinding;
  const NL = String.fromCharCode(10);

  process.argv = [setup.argv0 || '/bin/node'];
  process.argv0 = 'node';
  process.execPath = setup.argv0 || '/bin/node';
  process.execArgv = setup.execArgv || [];
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, setup.env || {});
  // as node-main.js: node's own tls/https over libssl unless WALIOS_NODE_TLS=0
  if (process.env.WALIOS_NODE_TLS !== '0' && realm.loadWasm && realm.shims) { delete realm.shims.tls; delete realm.shims.https; }

  // the thread switches (bootstrap/node.js runs them instead of the main-thread ones)
  R('internal/bootstrap/switches/is_not_main_thread');
  R('internal/bootstrap/switches/does_not_own_process_state');
  process.reallyExit = (code) => realm.exitThread(code);

  // console over the worker stdio, and the globals node defines
  const { makeConsole } = require('./node-main.js');
  let con = null;
  const getConsole = () => con || (con = makeConsole(R, process.stdout, process.stderr));
  if (typeof self !== 'undefined' && typeof importScripts === 'function') {
    Object.defineProperty(self, 'console', { get: getConsole, set: (v) => { con = v; }, configurable: true, enumerable: false });
    Object.defineProperty(self, 'process', { value: process, writable: true, configurable: true, enumerable: false });
    if (realm.Buffer) Object.defineProperty(self, 'Buffer', { value: realm.Buffer, writable: true, configurable: true, enumerable: false });
  }
  Object.defineProperty(realm, 'console', { get: getConsole, set: (v) => { con = v; }, configurable: true });
  try { require('./process-setup.js').hideNonNodeGlobals(); } catch (_) {}

  const { threadId, getEnvMessagePort } = internalBinding('worker');
  const workerIo = R('internal/worker/io');
  const { messageTypes: { LOAD_SCRIPT, UP_AND_RUNNING, ERROR_MESSAGE, COULD_NOT_SERIALIZE_ERROR, STDIO_PAYLOAD, STDIO_WANTS_MORE_DATA }, kStdioWantsMoreDataCallback } = workerIo;
  const { setupMainThreadPort } = R('internal/worker/messaging');
  const { onGlobalUncaughtException } = R('internal/process/execution');

  const port = getEnvMessagePort();

  if (process.env.NODE_CHANNEL_FD) {
    const { unavailable } = R('internal/process/worker_thread_only');
    Object.defineProperty(process, 'channel', { enumerable: false, get: unavailable('process.channel') });
    Object.defineProperty(process, 'connected', { enumerable: false, get: unavailable('process.connected') });
    process.send = unavailable('process.send()');
    process.disconnect = unavailable('process.disconnect()');
  }

  function workerOnGlobalUncaughtException(error, fromPromise) {
    if (error && error.__waliosProcExit) throw error;      // process.exit() unwinding
    let handled = false, handlerThrew = false;
    try { handled = onGlobalUncaughtException(error, fromPromise); } catch (e) { if (e && e.__waliosProcExit) throw e; error = e; handlerThrew = true; }
    if (handled) return true;
    if (!process._exiting) {
      try { process._exiting = true; process.exitCode = 1; if (!handlerThrew) process.emit('exit', process.exitCode); }
      catch (e) { if (e && e.__waliosProcExit) throw e; }
    }
    let serialized;
    try { serialized = R('internal/error_serdes').serializeError(error); } catch (_) {}
    if (serialized) port.postMessage({ type: ERROR_MESSAGE, error: serialized });
    else port.postMessage({ type: COULD_NOT_SERIALIZE_ERROR });
    try { R('internal/async_hooks').clearAsyncIdStack(); } catch (_) {}
    process.exit();
  }
  process._fatalException = workerOnGlobalUncaughtException;

  let esmHost;
  const getEsm = () => (esmHost !== undefined ? esmHost : (esmHost = require('./node-main.js').makeEsmHostOnce(rt)));
  if (rt.realm) rt.realm.dynImport = (filename, spec) => {
    const h = getEsm();
    if (!h) return Promise.reject(new Error('import() is not available: the ESM loader failed to start'));
    // Held on the loop's pending count: the import finishes on browser tasks (blob module
    // loads) that node's loop does not see, and a process whose only work was an import in
    // flight was retired as idle -- npm then exited 1, silently, about one start in four.
    const pend = rt.pending || (rt.realm && rt.realm.pending);
    if (pend) pend.n++;
    let done = false;
    const release = () => { if (!done && pend) { done = true; pend.n--; } };
    try { return h.dynamicImport(String(spec), filename).finally(release); }
    catch (e) { release(); return Promise.reject(e); }
  };
  const fsR = () => R('fs');

  function run(message) {
    const { argv, cwdCounter, doEval, environmentData, filename, hasStdin, publicPort, workerData, mainThreadPort } = message;
    if (doEval !== 'internal') {
      if (argv !== undefined) process.argv.push(...argv);
      const publicWorker = R('worker_threads');
      publicWorker.parentPort = publicPort;
      publicWorker.workerData = workerData;
    }
    R('internal/worker').assignEnvironmentData(environmentData);
    setupMainThreadPort(mainThreadPort);
    if (typeof SharedArrayBuffer === 'function' && cwdCounter) {
      let cachedCwd = '', lastCounter = -1;
      const originalCwd = process.cwd;
      process.cwd = function() {
        const c = Atomics.load(cwdCounter, 0);
        if (c === lastCounter) return cachedCwd;
        lastCounter = c; cachedCwd = originalCwd(); return cachedCwd;
      };
      workerIo.sharedCwdCounter = cwdCounter;
    }
    if (!hasStdin) process.stdin.push(null);
    port.postMessage({ type: UP_AND_RUNNING });

    const Module = R('module'); const M = Module.Module || Module;
    const cwd = (() => { try { return process.cwd(); } catch (_) { return '/'; } })();
    switch (doEval) {
      case 'internal': {
        M._load(filename, null, false)(workerData, publicPort);
        break;
      }
      case 'classic': {
        const name = '[worker eval]';
        Object.defineProperty(process, '_eval', { configurable: true, enumerable: true, value: filename });
        process.argv.splice(1, 0, name);
        const m = new M(name, null);
        m.filename = (cwd === '/' ? '' : cwd) + '/' + name;
        m.paths = M._nodeModulePaths(cwd);
        const compiled = internalBinding('contextify').compileFunctionForCJSLoader(filename, name);
        compiled.function.call(m.exports, m.exports, m.require.bind(m), m, m.filename, cwd);
        break;
      }
      case 'module': {
        // an ES module from source: through a file, which is what the esm host imports
        const p = '/tmp/.walios-worker-' + threadId + '-' + Date.now() + '.mjs';
        fsR().mkdirSync('/tmp', { recursive: true });
        fsR().writeFileSync(p, filename);
        const host = getEsm();
        if (!host) throw new Error('ES modules are unavailable in this realm');
        realm.loop ? realm.pending.n++ : 0;
        host.importModule(p).then(() => { try { fsR().unlinkSync(p); } catch (_) {} },
          (e) => { try { fsR().unlinkSync(p); } catch (_) {} workerOnGlobalUncaughtException(e, true); })
          .finally(() => { if (realm.loop) realm.pending.n--; });
        break;
      }
      default: {
        process.argv.splice(1, 0, filename);
        const host = getEsm();
        if (host && host.isEsmPath(filename)) {
          if (realm.loop) realm.pending.n++;
          host.importModule(filename).then(() => {}, (e) => workerOnGlobalUncaughtException(e, true))
            .finally(() => { if (realm.loop) realm.pending.n--; });
          break;
        }
        M._load(filename, null, true);
        break;
      }
    }
  }

  port.on('message', (message) => {
    if (message.type === LOAD_SCRIPT) {
      port.unref();
      try { run(message); }
      catch (e) { workerOnGlobalUncaughtException(e, false); }
    } else if (message.type === STDIO_PAYLOAD) {
      const { stream, chunks } = message;
      for (const { chunk, encoding } of chunks) process[stream].push(chunk, encoding);
    } else if (message.type === STDIO_WANTS_MORE_DATA) {
      process[message.stream][kStdioWantsMoreDataCallback]();
    } else {
      realm.rawStderr('walios-node: unknown worker message type ' + message.type + NL);
    }
  });
  port.start();
  return 0;
}

module.exports = { threadMain };
