'use strict';
// The native half of node's event loop, for node's OWN timers and task queue.
//
// In node, lib/internal/timers.js and lib/internal/process/task_queues.js do all the
// bookkeeping (Timeout objects, lists, unref, refresh, the nextTick queue, unhandled
// rejections) and C++ only (1) runs a uv timer that calls processTimers(now) when the
// earliest list is due, (2) runs processImmediate() in the check phase while there are
// immediates, (3) runs processTicksAndRejections() after every callback that came from
// native, and (4) keeps the loop alive while a ref'd timer, a ref'd immediate or any other
// ref'd handle exists. This file is that C++ half, on the platform's scheduling:
//   (1) one platform setTimeout, re-armed to node's next expiry
//   (2) a MessageChannel task whenever immediateInfo[kCount] becomes non-zero
//   (3) a microtask whenever tickInfo says ticks or rejections are pending
//   (4) realm.pending -- the counter the walios worker already exits on
// lib/ writes tickInfo / immediateInfo by index only, so they are proxies that notice.

function makeLoop(realm) {
  const pending = realm.pending;
  // the platform's own, captured before anything replaces the globals with node's
  const P = globalThis.__waliosPlatformTimers || {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
  };
  // The shim's own I/O pumps (tcp/pipe/process wraps) poll on THESE, keeping their own
  // pending counts: node's timers would also hold the loop and re-enter the tick callback.
  Object.defineProperty(globalThis, '__waliosPlatformTimers', { value: P, writable: true, configurable: true, enumerable: false });
  const t0 = performance.now();
  const now = () => Math.trunc(performance.now() - t0) + 1;   // uv_now: ms since loop start
  // A callback's exception goes to node's uncaught path (pending.onError). The process
  // having exited inside it (ProcExit) ends here: the kernel has already retired it.
  const exited = (e) => { if (globalThis.__waliosOnProcExit) globalThis.__waliosOnProcExit(e.code); };
  const onError = (e) => {
    if (e && e.__waliosProcExit) { exited(e); return; }
    try { pending.onError(e); }
    catch (e2) { if (e2 && e2.__waliosProcExit) exited(e2); else P.setTimeout(() => { throw e2; }, 0); }
  };

  // ---- (3) the tick callback after every native callback -------------------------------
  let tickCallback = null, ticksQueued = false;
  function runTicks() {
    ticksQueued = false;
    try { if (tickCallback && (tick[0] || tick[1])) tickCallback(); } catch (e) { onError(e); }
    finally { pending.n--; }
  }
  function queueTicks() {
    if (ticksQueued || !tickCallback) return;
    ticksQueued = true; pending.n++;
    P.queueMicrotask(runTicks);
  }
  const tick = [0, 0];                                  // kHasTickScheduled, kHasRejectionToWarn
  const tickInfo = new Proxy(tick, {
    set(t, k, v) { t[k] = v; if (v && (k === '0' || k === '1')) queueTicks(); return true; },
  });
  // after a callback we ran on node's behalf, as InternalCallbackScope::Close does
  const afterCallback = () => { if (tick[0] || tick[1]) queueTicks(); };

  // ---- (1) the timer ---------------------------------------------------------------
  let processTimers = null, processImmediate = null;
  // unref'd until lib/internal/timers says otherwise, as node's timer handle (uv_unref at
  // Environment::InitializeLibuv; toggleTimerRef(true) when the first ref'd timer exists). Starting
  // ref'd held a process open forever when its only timers were unref'd ones -- every TLS socket's
  // 120 s handshake timeout (setUnrefTimeout): test-tls-addca & co. never exited.
  let timer = null, timerRef = false, timerHeld = false;
  const hold = (want) => {
    if (want && !timerHeld) { pending.n++; timerHeld = true; }
    else if (!want && timerHeld) { pending.n--; timerHeld = false; }
  };
  function arm(ms) {
    if (timer !== null) P.clearTimeout(timer);
    timer = P.setTimeout(fire, Math.max(1, ms | 0));
    hold(timerRef);
  }
  function fire() {
    timer = null;
    let next = 0;
    // A timer callback that throws: node's RunTimers reports it (uncaught path) and calls
    // processTimers AGAIN until it returns, so the remaining due timers still run and the
    // next expiry is known. Stopping at the throw left every later timer dead.
    for (let guard = 0; guard < 10000; guard++) {
      try { next = processTimers(now()); break; }
      catch (e) { onError(e); if (e && e.__waliosProcExit) return; }
    }
    afterCallback();
    if (!next) { hold(false); return; }
    timerRef = next > 0;                       // negative: only unref'd timers remain
    arm(Math.abs(next) - now());
  }

  // ---- (2) the check phase ---------------------------------------------------------
  const imm = [0, 0, 0];                       // kCount, kRefCount, kHasOutstanding
  let checkQueued = false;
  const mc = typeof MessageChannel === 'function' ? new MessageChannel() : null;
  function runCheck() {
    checkQueued = false;
    if (imm[0] > 0 || imm[2]) {
      try { processImmediate(); } catch (e) { onError(e); }
      afterCallback();
    }
    // node's CheckImmediate: no ref'd immediates left -> stop holding the loop (lib/ only
    // toggles the ref off itself on clearImmediate, not when the queue simply ran dry)
    if (imm[1] === 0 && immHeld) { pending.n--; immHeld = false; }
    if (imm[0] > 0) queueCheck();
  }
  if (mc) { mc.port1.onmessage = runCheck; if (mc.port1.unref) mc.port1.unref(); }
  function queueCheck() {
    if (checkQueued || !processImmediate) return;
    checkQueued = true;
    if (mc) mc.port2.postMessage(0); else P.setTimeout(runCheck, 0);
  }
  const immediateInfo = new Proxy(imm, {
    set(t, k, v) { const was = t[k]; t[k] = v; if (k === '0' && v > 0 && !(was > 0)) queueCheck(); return true; },
  });
  let immHeld = false;

  const timersBinding = {
    setupTimers(pi, pt) { processImmediate = pi; processTimers = pt; },
    scheduleTimer(ms) { arm(ms); },
    toggleTimerRef(ref) { timerRef = !!ref; if (timer !== null) hold(timerRef); },
    toggleImmediateRef(ref) {
      if (ref && !immHeld) { pending.n++; immHeld = true; queueCheck(); }
      else if (!ref && immHeld) { pending.n--; immHeld = false; }
    },
    getLibuvNow: now,
    immediateInfo,
    timeoutInfo: new Int32Array(1),
  };

  // ---- unhandled rejections (V8's PromiseRejectCallback, from the platform's events) -----
  let rejectCb = null;
  const taskQueueBinding = {
    tickInfo,
    setTickCallback(fn) { tickCallback = fn; },
    // node drains V8's microtask queue here; a JS process cannot do that synchronously, so
    // pending promise jobs run at the next checkpoint (right after the current task) instead.
    runMicrotasks() {},
    enqueueMicrotask(fn) { P.queueMicrotask(fn); },
    setPromiseRejectCallback(fn) {
      rejectCb = fn;
      if (typeof self !== 'undefined' && typeof self.addEventListener === 'function' && typeof WorkerGlobalScope !== 'undefined') {
        self.addEventListener('unhandledrejection', (ev) => {
          ev.preventDefault();
          try { rejectCb(0 /* kPromiseRejectWithNoHandler */, ev.promise, ev.reason); } catch (e) { onError(e); }
          queueTicks();
        });
        self.addEventListener('rejectionhandled', (ev) => {
          try { rejectCb(1 /* kPromiseHandlerAddedAfterReject */, ev.promise); } catch (e) { onError(e); }
          queueTicks();
        });
      }
    },
    promiseRejectEvents: { kPromiseRejectWithNoHandler: 0, kPromiseHandlerAddedAfterReject: 1, kPromiseResolveAfterResolved: 2, kPromiseRejectAfterResolved: 3 },
  };

  // ---- (5) completions: work done "on the threadpool" (an fs call made with a request
  // object) whose callback runs later, as libuv's uv_work_t completion does -- one at a
  // time, each followed by the tick callback, holding the loop open until it has run.
  // A MessageChannel, not setTimeout: thousands of fs callbacks must not each pay a
  // clamped 4 ms timer.
  const completions = [];
  const cc = typeof MessageChannel === 'function' ? new MessageChannel() : null;
  let completionsQueued = false;
  function runCompletions() {
    completionsQueued = false;
    const batch = completions.splice(0);
    for (const fn of batch) {
      try { fn(); } catch (e) { onError(e); }
      pending.n--;
      afterCallback();
    }
  }
  if (cc) { cc.port1.onmessage = runCompletions; if (cc.port1.unref) cc.port1.unref(); }
  function complete(fn) {
    completions.push(fn); pending.n++;
    if (!completionsQueued) { completionsQueued = true; if (cc) cc.port2.postMessage(0); else P.setTimeout(runCompletions, 0); }
  }

  // what is holding the loop open, for diagnosing a process that never exits
  const debug = () => ({ pendingN: pending.n, timerArmed: timer !== null, timerRef, timerHeld, immHeld, imm: imm.slice(), tick: tick.slice(), ticksQueued, checkQueued });
  return { timersBinding, taskQueueBinding, afterCallback, complete, platform: P, now, debug };
}

// Run until node's loop is empty, then 'beforeExit' (which may schedule more) and 'exit' --
// node's own end-of-process sequence. QUIET_MS of sustained emptiness, not the first instant
// the count touches zero (async boundaries legitimately dip it); STUCK_MS without ANY change
// is abandoned with a warning.
// isDead(): the kernel has already ended this process (a signal: `timeout`'s SIGTERM, kill
// -9). A JS process notices only on its next syscall, and one idling in its loop makes
// none -- so the loop asks, and returns at once.
async function runToCompletion(rt, { quietMs = 120, idleMs = 10, stuckMs = 120000, onWarn = () => {}, sleep, isDead = () => false } = {}) {
  const pending = rt.pending, process = rt.process;
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  // idleMs: a loop that has had NOTHING pending since main returned (node -e 1, a script that
  // only computes and prints) ends after idleMs of quiet, not quietMs. The long rule is for the
  // dips of a busy loop (a count that touches zero between two async steps); waiting it out cost
  // every short node command 120 ms (2026-12-14). Once anything was pending, quietMs as before.
  let everBusy = pending.n > 0;
  for (;;) {
    let quietSince = null, lastN = pending.n, lastChange = Date.now(), dumped = false;
    for (;;) {
      if (isDead()) return;
      if (pending.n !== lastN) { lastN = pending.n; lastChange = Date.now(); }
      if (pending.n > 0) { quietSince = null; everBusy = true; }
      else if (quietSince === null) quietSince = Date.now();
      else if (Date.now() - quietSince >= (everBusy ? quietMs : idleMs)) break;
      if (Date.now() - lastChange >= stuckMs) { onWarn('node: no progress for ' + (stuckMs / 1000) + 's, giving up on the event loop'); return; }
      // WALIOS_DEBUG_LOOP=1: after 3 s without progress, say what is holding the loop open
      if (!dumped && pending.n > 0 && Date.now() - lastChange >= 3000 && process && process.env && process.env.WALIOS_DEBUG_LOOP) {
        dumped = true;
        const loop = rt.realm && rt.realm.loop;
        const s = 'walios loop held: n=' + pending.n + ' loop=' + JSON.stringify(loop ? loop.debug() : null)
          + ' holders=' + JSON.stringify(pending.holders ? [...pending.holders.values()] : []) + '\n';
        try { rt.realm.rawStderr(s); } catch (_) {}
      }
      // Busy and unchanged (a server listening, a long timer): look less often, up to every 20 ms
      // -- polling every 1 ms kept an idle node process busy (~3% of a core, 2026-12-14). The real
      // work runs on node's own loop; this only decides when the process is over (quietMs: 120).
      await wait(pending.n > 0 ? Math.min(20, 1 + ((Date.now() - lastChange) >> 5)) : 1);
    }
    if (!process || process._exiting || typeof process.emit !== 'function') return;
    // 'beforeExit' with the exit code; if a listener scheduled work, the loop goes on
    const before = pending.n;
    try { process.emit('beforeExit', typeof process.exitCode === 'number' ? process.exitCode : 0); } catch (e) { pending.onError(e); }
    await wait(1);
    if (pending.n > 0 || pending.n !== before) { everBusy = true; continue; }
    process._exiting = true;
    try { process.emit('exit', typeof process.exitCode === 'number' ? process.exitCode : 0); } catch (e) { pending.onError(e); }
    return;
  }
}

module.exports = { makeLoop, runToCompletion };
