'use strict';
// internalBinding('worker'): the native half of node's lib/internal/worker.js.
//
// A Worker is a THREAD of this walios process: the kernel starts another node worker on the
// same memory, fds and pid (sys.threadSpawn -> wali-worker.js threadSpawn), which boots its
// own node realm in thread mode and runs node's worker main. The two talk over the thread
// link (messaging.js): the Worker handle's messagePort ('wkr:<tid>') is entangled with the
// thread's getEnvMessagePort() ('env:<tid>'); SharedArrayBuffers in messages are the same
// memory on both sides, so Atomics between threads work as in node.
//
// Life cycle, as node's C++ Worker:
//   new WorkerImpl(...)  spawns the thread (it waits for its setup), the port exists at once
//   startThread()        sends the setup (env, execArgv, name, cwd); the loop is held while
//                        the thread runs and the handle is ref'd
//   stopThread()         asks the thread to stop (worker.terminate())
//   onexit(code)         when the thread reports its end

const kMaxYoungGenerationSizeMb = 0, kMaxOldGenerationSizeMb = 1, kCodeRangeSizeMb = 2, kStackSizeMb = 3, kTotalResourceLimitCount = 4;

function makeWorkerBinding(realm, messaging) {
  const threads = messaging[Symbol.for('walios.threads')];
  const handles = new Map();          // tid -> WorkerImpl
  const th = realm.thread;
  const limits = new Float64Array(kTotalResourceLimitCount);
  limits[kStackSizeMb] = 4;

  // what the threads of this process tell this one: a child's end; the parent's stop request
  // (that one is handled by node-proc-worker, which owns the thread's life)
  realm.onThreadControl = (from, d) => {
    if (d.kind === 'exit') {
      const h = handles.get(from);
      if (!h) return;
      handles.delete(from);
      h._alive = false; h._hold(false);
      const f = h.onexit;
      if (typeof f === 'function') realm.loop ? realm.loop.complete(() => f.call(h, d.code | 0, d.customErr, d.customErrReason)) : f.call(h, d.code | 0);
      return;
    }
    if (d.kind === 'terminate' && typeof realm.onTerminate === 'function') realm.onTerminate(d);
  };

  class Worker {
    constructor(url, env, execArgv, resourceLimits, trackUnmanagedFds, isInternal, name) {
      const sys = realm.sys;
      if (!sys || !sys.threadSpawn || !realm.threadLink) {
        const e = new Error('Worker threads need a walios node process (no thread spawn here)'); e.code = 'ERR_WORKER_INIT_FAILED'; throw e;
      }
      const proc = realm.process || globalThis.process;
      const tid = sys.threadSpawn(th ? th.tid : 0);
      if (!(tid > 0)) { const e = new Error('Worker thread could not be started (' + tid + ')'); e.code = 'ERR_WORKER_INIT_FAILED'; throw e; }
      this.threadId = tid;
      this.threadName = name || 'WorkerThread';
      this._setup = {
        kind: 'setup',
        env: env ? { ...env } : { ...proc.env },
        execArgv: Array.isArray(execArgv) ? execArgv.slice() : (proc.execArgv || []).slice(),
        name: this.threadName,
        cwd: (() => { try { return proc.cwd(); } catch (_) { return '/'; } })(),
        argv0: proc.execPath,
        limits: resourceLimits ? Array.from(resourceLimits) : null,
      };
      this._alive = true; this._refed = true; this._held = false; this._started = false;
      this.messagePort = threads.workerPort(tid);
      handles.set(tid, this);
      this.onexit = null;
    }
    _hold(want) {
      want = !!want;
      if (want === this._held || !realm.pending) return;
      this._held = want; realm.pending.n += want ? 1 : -1;
    }
    startThread() {
      if (this._started) return;
      this._started = true;
      realm.threadLink.send(this.threadId, this._setup);
      this._hold(this._refed && this._alive);
    }
    stopThread() {
      if (!this._alive) return;
      realm.threadLink.send(this.threadId, { kind: 'terminate' });
    }
    ref() { this._refed = true; this._hold(this._alive && this._started); }
    unref() { this._refed = false; this._hold(false); }
    hasRef() { return this._refed && this._alive; }
    getResourceLimits() { const r = new Float64Array(kTotalResourceLimitCount); if (this._setup.limits) r.set(this._setup.limits.slice(0, kTotalResourceLimitCount)); return r; }
    loopIdleTime() { return 0; }
    loopStartTime() { return 0; }
    getAsyncId() { return this._asyncId || (this._asyncId = 4000 + this.threadId); }
    getProviderType() { return 47; }     // WORKER
  }

  return {
    isMainThread: !th,
    ownsProcessState: !th,
    isInternalThread: false,
    threadId: th ? th.tid : 0,
    threadName: th ? (th.name || 'WorkerThread') : 'main',
    resourceLimits: th && th.limits ? Float64Array.from(th.limits) : limits,
    getEnvMessagePort: () => threads.envPort(),
    Worker,
    kMaxYoungGenerationSizeMb, kMaxOldGenerationSizeMb, kCodeRangeSizeMb, kStackSizeMb, kTotalResourceLimitCount,
  };
}

module.exports = { makeWorkerBinding };
