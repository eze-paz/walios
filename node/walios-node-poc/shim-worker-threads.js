'use strict';
// `worker_threads`, minus the threads.
//
// There are two different things here and conflating them is a mistake I made out loud:
//
//   "implement worker_threads"  -- back Worker with a separate walios process. Node's
//                                  semantics include SharedArrayBuffer and Atomics
//                                  coordination BETWEEN threads, and separate processes
//                                  do not share memory, so that would look like it
//                                  worked and silently not share state. Worse than
//                                  absent.
//   "stop crashing on require"  -- this file. A great many packages do no more than
//                                  `const { isMainThread } = require('worker_threads')`
//                                  to decide whether they are on the main thread. Node's
//                                  own lib/worker_threads.js cannot load here (it pulls
//                                  internal/worker/io, which needs the messaging
//                                  binding), so those packages died at IMPORT over a
//                                  boolean they were only going to read.
//
// So: everything that is genuinely single-threaded is REAL -- MessageChannel,
// MessagePort and BroadcastChannel are the platform's own and work in-realm --
// isMainThread and threadId tell the truth, and anything that actually requires a second
// thread throws a specific, named error instead of pretending.

function makeWorkerThreads(deps) {
  const R = deps && deps.require;

  const unsupported = (what) => {
    const e = new Error(what + ' is not supported in walios: a worker thread would be a '
      + 'separate process here, and separate processes do not share memory -- so '
      + 'SharedArrayBuffer and Atomics coordination between "threads" would silently '
      + 'do nothing. Use child_process (spawn/fork) for parallelism, which is honest '
      + 'about being processes.');
    e.code = 'ERR_WORKER_UNSUPPORTED_OPERATION';
    return e;
  };

  class Worker {
    constructor() { throw unsupported('new Worker()'); }
  }

  const envData = new Map();
  // node's own MessagePort family (lib/internal/worker/io.js over messaging.js): EventEmitter
  // style .on('message'), receiveMessageOnPort, transfer lists, ref/unref -- not the
  // platform's DOM MessageChannel, which has none of node's API ("port1.on is not a function").
  // Lazy: this shim is built at boot, before io.js can load.
  let io;
  const IO = () => { if (io === undefined) { try { io = R('internal/worker/io'); } catch (_) { io = null; } } return io; };
  const lazy = (obj, name, get) => Object.defineProperty(obj, name, { get, enumerable: true, configurable: true });

  const api = {
    // True, not a placeholder: this IS the main (and only) thread of this process.
    isMainThread: true,
    isInternalThread: false,
    threadId: 0,
    workerData: null,
    parentPort: null,
    resourceLimits: {},
    SHARE_ENV: Symbol.for('nodejs.worker_threads.SHARE_ENV'),

    Worker,

    getEnvironmentData: (key) => envData.get(key),
    setEnvironmentData: (key, value) => { if (value === undefined) envData.delete(key); else envData.set(key, value); },

    // Only meaningful with more than one thread, so they say so rather than no-op.
    moveMessagePortToContext: () => { throw unsupported('moveMessagePortToContext'); },
    markAsUntransferable: () => {},
    isMarkedAsUntransferable: () => false,
    postMessageToThread: () => { throw unsupported('postMessageToThread'); },
  };
  lazy(api, 'MessageChannel', () => (IO() ? IO().MessageChannel : globalThis.MessageChannel));
  lazy(api, 'MessagePort', () => (IO() ? IO().MessagePort : globalThis.MessagePort));
  lazy(api, 'BroadcastChannel', () => (IO() ? IO().BroadcastChannel : globalThis.BroadcastChannel));
  lazy(api, 'receiveMessageOnPort', () => (IO() ? IO().receiveMessageOnPort : () => { throw unsupported('receiveMessageOnPort'); }));
  lazy(api, 'markAsUncloneable', () => (IO() && IO().markAsUncloneable ? IO().markAsUncloneable : () => {}));
  return api;
}

module.exports = { makeWorkerThreads };
