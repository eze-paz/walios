'use strict';
// internalBinding('process_wrap'): async child_process.spawn() over posix_spawn.
//
// The sync half (child-process.js) can block in wait4 because nobody else is running.
// Here we must NOT: this JS process IS the event loop, so blocking in wait4 would stop
// the child's own pipes being drained and deadlock the moment it filled one. So the
// exit is POLLED with WNOHANG on the same `pending`-registered timer the stream pumps
// use, exactly as tcp-wrap polls reads.

const { spawnWith, signame, blockingForChild } = require('./spawn-common.js');
const O_CLOEXEC = 0o2000000;
const WNOHANG = 1;
const UV_EINVAL = -22;
const SCRATCH_BYTES = 64 * 1024;

function makeProcessWrap(sys, mem, deps) {
  const { pending, Pipe } = deps;
  const T = deps.trace || (() => {});

  const call = (n, ...a) => {
    try { return Number(sys[n](...a)); }
    catch (e) { T('sys.' + n + ' THREW ' + ((e && e.message) || e)); return UV_EINVAL; }
  };
  // The decrement must happen AFTER fn(), not before. A pump re-schedules itself from
  // inside fn(), so dropping the count first leaves a window where pending.n is 0 while
  // work is still outstanding -- and the worker's drain loop, which exits the process
  // the moment the count reaches zero, could sample exactly there. That is why async
  // child_process output vanished in some runs and came back when two console.log calls
  // shifted the timing: the process was being retired mid-pump.
  // h: the child's handle -- once unref'd (child.unref()) its exit poll no longer holds the
  // parent open, as uv_unref on the process handle. Platform timers throughout.
  const PT = () => (globalThis.__waliosPlatformTimers || globalThis);
  const counted = new Map();
  const later = (fn, ms, h) => {
    const c = !!pending && !(h && h._refed === false);
    if (c) pending.n++;
    const id = PT().setTimeout(() => {
      counted.delete(id);
      if (pending && pending.holders) pending.holders.delete(id);
      try { fn(); } finally { if (c) pending.n--; }
    }, ms);
    counted.set(id, c);
    if (c && pending) (pending.holders || (pending.holders = new Map())).set(id, 'proc fd=' + (h ? (h.fd !== undefined ? h.fd : h.pid) : '?'));
    return id;
  };
  const cancel = (t) => {
    if (!t) return;
    PT().clearTimeout(t);
    if (counted.get(t) && pending && pending.n > 0) pending.n--;
    counted.delete(t);
    if (pending && pending.holders) pending.holders.delete(t);
  };

  // A scratch region of our own: spawn holds pointers across several syscalls and an
  // arena.reset() elsewhere would pull them out from under us.
  const SCRATCH = mem.alloc(SCRATCH_BYTES);
  let top = 0;
  const reset = () => { top = 0; };
  const alloc = (n) => { const p = SCRATCH + top; top = (top + n + 7) & ~7; return p; };
  const cstr = (s) => {
    const b = new TextEncoder().encode(String(s));
    const p = alloc(b.length + 1);
    mem.u8().set(b, p);
    mem.u8()[p + b.length] = 0;
    return p;
  };
  const ptrArray = (list) => {
    const ptrs = list.map(cstr);
    const p = alloc((ptrs.length + 1) * 4);
    const d = mem.dv();
    for (let i = 0; i < ptrs.length; i++) d.setInt32(p + i * 4, ptrs[i], true);
    d.setInt32(p + ptrs.length * 4, 0, true);
    return p;
  };
  const pipe2 = (flags) => {
    const p = alloc(8);
    if (call('pipe2', p, flags) < 0) return null;
    const d = mem.dv();
    return [d.getInt32(p, true), d.getInt32(p + 4, true)];
  };
  // AF_UNIX/SOCK_STREAM pair for the IPC channel. A pipe is one-way; fork()'s channel
  // has to carry process.send() in BOTH directions over the same fd.
  const AF_UNIX = 1, SOCK_STREAM = 1, SOCK_CLOEXEC = 0o2000000;
  const socketpair = () => {
    const p = alloc(8);
    if (call('socketpair', AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, p) < 0) return null;
    const d = mem.dv();
    return [d.getInt32(p, true), d.getInt32(p + 4, true)];
  };

  class Process {
    // no pid until a spawn succeeds: node's ChildProcess reads handle.pid and a failed spawn
    // must leave it undefined (test-child-process-exec-error, -cwd)
    constructor() {
      this.onexit = null;
      this._closed = false;
      this._poll = null;
      this._exited = false;
    }

    spawn(options) {
      reset();
      const file = options.file;
      const args = options.args || [file];
      const envPairs = options.envPairs || null;
      const stdio = options.stdio || [];

      const fdmap = [];
      const ours = [];          // the child's ends, which we drop once it is running
      const attach = [];        // [handle, parentFd] to hand to the caller's Pipes

      for (let i = 0; i < stdio.length; i++) {
        const s = stdio[i] || { type: 'ignore' };
        if (s.ipc && s.handle) {
          // The IPC slot. Both ends are sockets; the child gets its end at the fd
          // number node put in NODE_CHANNEL_FD, which is this slot's index.
          const sp = socketpair();
          if (!sp) return UV_EINVAL;
          const [mine, theirs] = sp;
          fdmap.push([i, theirs]); ours.push(theirs);
          attach.push([s.handle, mine]);
        } else if (s.type === 'pipe' && s.handle) {
          // O_CLOEXEC so the child inherits neither end by accident; it gets exactly
          // the one named in fdmap, and an explicit mapping clears cloexec like dup2.
          const p = pipe2(O_CLOEXEC);
          if (!p) return UV_EINVAL;
          const [rd, wr] = p;
          // readable/writable describe the CHILD's end: stdin is readable (the child
          // reads it), stdout and stderr are writable.
          if (s.readable) { fdmap.push([i, rd]); ours.push(rd); attach.push([s.handle, wr]); }
          else { fdmap.push([i, wr]); ours.push(wr); attach.push([s.handle, rd]); }
        } else if (s.type === 'fd' && typeof s.fd === 'number') {
          fdmap.push([i, s.fd]);
        } else if (s.type === 'inherit') {
          fdmap.push([i, typeof s.fd === 'number' ? s.fd : i]);   // stdio 'inherit': the parent's own fd
        } else if (s.type === 'wrap' && s.handle && s.handle.fd >= 0) {
          // another stream's handle (stdio: [child1.stdout, ...], a socket): its fd, as uv's
          // UV_INHERIT_STREAM
          fdmap.push([i, s.handle.fd]);
        } else {
          fdmap.push([i, -1]);
        }
      }

      const fdmapPtr = alloc(Math.max(1, fdmap.length) * 8);
      const d = mem.dv();
      for (let i = 0; i < fdmap.length; i++) {
        d.setInt32(fdmapPtr + i * 8, fdmap[i][0], true);
        d.setInt32(fdmapPtr + i * 8 + 4, fdmap[i][1], true);
      }

      const unblock = blockingForChild(sys, fdmap);
      const pid = spawnWith(sys, mem, alloc, cstr, options, (f, flags) => call('posix_spawn',
        cstr(f), ptrArray(args), envPairs ? ptrArray(envPairs) : 0,
        fdmapPtr, fdmap.length | flags));
      unblock();
      T('spawn ' + file + ' -> ' + pid);

      // Drop our copies of the child's ends NOW: while we hold a write end open the
      // reader never sees EOF and the stream never ends.
      for (const fd of ours) call('close', fd);
      reset();

      if (pid < 0) {
        for (const [, parentFd] of attach) call('close', parentFd);
        // node still builds the stdio sockets over these handles and waits for them to close;
        // a read on a pipe that never opened ends at once (see Pipe.readStart)
        for (const [handle] of attach) handle._spawnFailed = true;
        return pid;
      }

      this.pid = pid;
      // Hold the process open for the CHILD'S WHOLE LIFETIME, not just while a poll
      // timer happens to be scheduled. node emits 'exit'/'close' asynchronously, so a
      // handler that starts more work (the common `spawn another one when this closes`
      // shape) runs after the last timer has already dropped its count -- and the
      // worker's drain loop exits the moment the count reaches zero.
      if (pending) { pending.n++; this._alive = true; }
      for (const [handle, parentFd] of attach) handle.open(parentFd);
      this._attached = attach.map((a) => a[0]);
      this._watch();
      return 0;
    }

    // Poll wait4(WNOHANG) rather than blocking in it: blocking would stop this process
    // servicing the child's pipes, and a child that fills one would then never exit.
    _watch() {
      const st = alloc(8);
      const tick = () => {
        if (this._exited) return;
        mem.dv().setInt32(st, 0, true);
        const r = call('wait4', this.pid, st, WNOHANG, 0);
        if (r === this.pid) {
          const w = mem.dv().getInt32(st, true);
          const termSig = w & 0x7f;
          this._exited = true;
          const code = termSig ? 0 : ((w >> 8) & 0xff);
          T('exit pid=' + this.pid + ' code=' + code + ' sig=' + termSig);
          // The child's pipes first (what it wrote before exiting -- an IPC message sent
          // right before process.exit(0)), then 'exit' as a LATER task: node's IPC reader
          // emits 'message' on nextTick, and those ticks must run before onexit, as they
          // do under libuv. Otherwise the parent saw 'exit' before the child's last message.
          for (const h of this._attached || []) { try { if (h && h.drainNow) h.drainNow(); } catch (_) {} }
          (globalThis.__waliosPlatformTimers || globalThis).setTimeout(() => {
            if (this.onexit) this.onexit(code, signame(termSig));
            this._release();
          }, 0);
          return;
        }
        if (r < 0) {                       // ECHILD: already reaped, or never ours
          this._exited = true;
          if (this.onexit) this.onexit(0, '');
          this._release();
          return;
        }
        this._poll = later(tick, 4, this);
      };
      this._poll = later(tick, 1, this);
    }

    // Released a MACROTASK after onexit, so anything the 'exit'/'close' handlers queue
    // on nextTick or as a microtask has registered its own work before we let go.
    _release() {
      if (!this._alive) return;
      (globalThis.__waliosPlatformTimers || globalThis).setTimeout(() => {
        if (!this._alive) return;
        this._alive = false;
        if (this._refed !== false && pending && pending.n > 0) pending.n--;
      }, 0);
    }

    kill(signal) {
      if (this.pid === undefined || this.pid < 0 || this._exited) return UV_EINVAL;
      return call('kill', this.pid, signal === undefined ? 15 : signal | 0);   // 0 probes, as kill(2)
    }

    close(cb) {
      if (this._closed) { if (cb) queueMicrotask(cb); return; }
      this._closed = true;
      // Do NOT stop watching if the child has not been reaped yet. node closes the
      // handle as soon as the IPC channel EOFs, which is BEFORE the child's exit has
      // been observed -- cancelling here meant wait4 was never polled again, onexit
      // never fired, and the 'exit'/'close' events never arrived even though every
      // message had been delivered.
      if (this._exited) { cancel(this._poll); this._poll = null; this._release(); }
      if (cb) {
        if (pending) pending.n++;
        queueMicrotask(() => { if (pending) pending.n--; cb(); });
      }
    }

    // the child's lifetime hold (_alive) follows the ref, so child.unref() lets the parent go
    ref() {
      if (this._refed !== false) return;
      this._refed = true;
      if (this._alive && pending) pending.n++;
    }
    unref() {
      if (this._refed === false) return;
      this._refed = false;
      if (this._alive && pending && pending.n > 0) pending.n--;
    }
    hasRef() { return this._refed !== false && !!this._alive; }
    getAsyncId() { return this._asyncId || (this._asyncId = 2000 + (this.pid | 0)); }
    getProviderType() { return 28; }        // PROCESSWRAP
  }

  return { Process };
}

module.exports = { makeProcessWrap };
