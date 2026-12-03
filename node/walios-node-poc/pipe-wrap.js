'use strict';
// internalBinding('pipe_wrap'): a stream handle over an ordinary fd.
//
// Same shape as tcp-wrap's TCP -- node's stream_base_commons drives both through
// readStart/readStop/writeBuffer and the shared STREAM_BASE_STATE -- but over read(2)
// and write(2) instead of the socket calls, because a pipe from posix_spawn is a plain
// fd. Reads are POLLED for the same reason they are there: the kernel serves blocking
// reads, and blocking here would stop the whole JS process, which IS the event loop.

const EAGAIN = 11, EINTR = 4;
const F_GETFL = 3, F_SETFL = 4, O_NONBLOCK = 0o4000;
const BUF = 64 * 1024;

function makePipeWrap(sys, mem, deps) {
  const { streamBaseState, kReadBytesOrError, kArrayBufferOffset, kBytesWritten,
    kLastWriteWasAsync, pending, uvErrno } = deps;
  // a JS callback that throws goes to the uncaught path and the pump carries on, as MakeCallback
  // (see tcp-wrap's callJs)
  const callJs = (fn, self, arg1, arg2) => {
    try { return fn.call(self, arg1, arg2); }
    catch (e) {
      if ((e && e.__waliosProcExit) || !pending || typeof pending.onError !== 'function') throw e;
      pending.onError(e);
    }
  };
  // Buffer comes from the guest's own lib/, which is not loaded when this is built.
  const Buffer = new Proxy({}, { get: (_t, k) => deps.getBuffer()[k] });
  const T = deps.trace || (() => {});

  const call = (n, ...a) => {
    try { return Number(sys[n](...a)); }
    catch (e) { T('sys.' + n + ' THREW ' + ((e && e.message) || e)); return -EAGAIN; }
  };
  // A pump must keep the process ALIVE: the worker's raw setTimeout does not register
  // with `pending`, so the process would exit the moment main() returned.
  // The decrement must happen AFTER fn(), not before. A pump re-schedules itself from
  // inside fn(), so dropping the count first leaves a window where pending.n is 0 while
  // work is still outstanding -- and the worker's drain loop, which exits the process
  // the moment the count reaches zero, could sample exactly there. That is why async
  // child_process output vanished in some runs and came back when two console.log calls
  // shifted the timing: the process was being retired mid-pump.
  // `h`: the handle the pump belongs to. An unref'd handle (socket.unref(), server.unref(),
  // process.stdin.unref()) keeps pumping but no longer holds the process open -- uv_unref.
  // The platform's timers throughout: the global clearTimeout is node's now, and it ignored a
  // platform timer id, so readStop()/close() never actually stopped a pump.
  const PT = () => (globalThis.__waliosPlatformTimers || globalThis);
  const counted = new Map();
  // ms 0: a MessageChannel turn, not a clamped timer (see tcp-wrap: a stream under backpressure
  // stops and restarts its pump constantly)
  const fastQ = new Map();
  let fastPort = null, fastNext = 1;
  const fastRun = () => { const q = [...fastQ.values()]; fastQ.clear(); for (const f of q) f(); };
  const setZero = (f) => {
    if (!fastPort && typeof MessageChannel === 'function') {
      const mc = new MessageChannel(); mc.port1.onmessage = fastRun; fastPort = mc.port2;
    }
    if (!fastPort) return PT().setTimeout(f, 0);
    const id = 'z' + fastNext++;
    if (!fastQ.size) fastPort.postMessage(0);
    fastQ.set(id, f);
    return id;
  };
  const later = (fn, ms, h) => {
    const c = !!pending && !(h && h._refed === false);
    if (c) pending.n++;
    const run = () => {
      counted.delete(id);
      if (pending && pending.holders) pending.holders.delete(id);
      try { fn(); } finally { if (c) pending.n--; }
    };
    const id = ms === 0 ? setZero(run) : PT().setTimeout(run, ms);
    counted.set(id, c);
    if (c && pending) (pending.holders || (pending.holders = new Map())).set(id, 'pipe fd=' + (h ? (h.fd !== undefined ? h.fd : h.pid) : '?'));
    return id;
  };
  const cancel = (t) => {
    if (!t) return;
    if (typeof t === 'string') fastQ.delete(t); else PT().clearTimeout(t);
    if (counted.get(t) && pending && pending.n > 0) pending.n--;
    counted.delete(t);
    if (pending && pending.holders) pending.holders.delete(t);
  };
  // AsyncWrap/HandleWrap surface node's net/child_process code calls on every handle
  const asyncIds = { n: 1000 };

  class Pipe {
    // a StreamBase, as node's C++ handles say on their prototype: TLSWrap (tls-wrap.js) and
    // lib/internal/tls/wrap.js accept only such a handle to sit on
    get isStreamBase() { return true; }
    constructor(type) {
      this.type = type;
      this.fd = -1;
      this.reading = false;
      this._pumping = false;
      this._closed = false;
      this._pump = null;
      this.onread = null;
    }

    open(fd) {
      this.fd = fd;
      this._setNonBlock(true);
      return 0;
    }

    _setNonBlock(on) {
      const fl = call('fcntl', this.fd, F_GETFL, 0);
      if (fl < 0) return;
      call('fcntl', this.fd, F_SETFL, on ? (fl | O_NONBLOCK) : (fl & ~O_NONBLOCK));
    }

    // ---- write ---------------------------------------------------------------
    _write(req, bytes) {
      let sent = 0;
      while (sent < bytes.length) {
        const chunk = bytes.subarray(sent);
        const p = mem.bytes(chunk);
        const n = call('write', this.fd, p, chunk.length);
        mem.reset();
        if (n < 0) {
          if (-n === EAGAIN || -n === EINTR) continue;   // the kernel serves the block
          return n;
        }
        if (n === 0) break;
        sent += n;
      }
      streamBaseState[kBytesWritten] = sent;
      // 0 means the write finished synchronously and node completes the request itself.
      // Calling req.oncomplete as well is a SECOND callback -- ERR_MULTIPLE_CALLBACK.
      streamBaseState[kLastWriteWasAsync] = 0;
      if (req) req.bytes = sent;
      return 0;
    }
    writeBuffer(req, buf) { return this._write(req, buf); }
    writeLatin1String(req, s) { return this._write(req, Buffer.from(String(s), 'latin1')); }
    writeUtf8String(req, s) { return this._write(req, Buffer.from(String(s), 'utf8')); }
    writeAsciiString(req, s) { return this._write(req, Buffer.from(String(s), 'ascii')); }
    writeUcs2String(req, s) { return this._write(req, Buffer.from(String(s), 'ucs2')); }
    // allBuffers: node passes a plain list of buffers (no encodings between them), as
    // stream_base_commons' writevGeneric does when every chunk is a Buffer
    writev(req, chunks, allBuffers) {
      if (allBuffers) chunks = chunks.flatMap((c) => [c, 'buffer']);
      const parts = [];
      for (let i = 0; i < chunks.length; i += 2) {
        const d = chunks[i];
        parts.push(typeof d === 'string' ? Buffer.from(d, chunks[i + 1] || 'utf8') : d);
      }
      let total = 0; for (const p of parts) total += p.length;
      const all = Buffer.alloc(total);
      let off = 0; for (const p of parts) { all.set(p, off); off += p.length; }
      return this._write(req, all);
    }

    // ---- read ----------------------------------------------------------------
    readStart() {
      // `reading` is NODE's flag and is already true by the time this is called, so
      // guarding on it would mean the pump never starts (see tcp-wrap).
      if (this.fd < 0 && this._spawnFailed && !this._closed && !this._eofSent) {
        // a child's stdio pipe whose spawn failed: the stream ends, so node can emit 'close'
        this._eofSent = true;
        later(() => { streamBaseState[kReadBytesOrError] = uvErrno.UV_EOF; if (this.onread) this.onread(Buffer.alloc(0)); }, 0, this);
        return 0;
      }
      if (this._pumping || this._closed || this.fd < 0) return 0;
      this._pumping = true;
      this._setNonBlock(true);
      const tick = () => {
        if (!this._pumping || this._closed) return;
        for (;;) {
          const p = mem.alloc(BUF);
          const n = call('read', this.fd, p, BUF);
          if (n > 0) {
            const bytes = mem.u8().slice(p, p + n);
            mem.reset();
            streamBaseState[kReadBytesOrError] = n;
            streamBaseState[kArrayBufferOffset] = 0;
            if (this.onread) callJs(this.onread, this, Buffer.from(bytes));
            if (!this._pumping || this._closed) return;  // that read stopped reading (see tcp-wrap)
            continue;                                   // drain what is queued
          }
          mem.reset();
          if (n === 0) {                                // EOF: the child closed its end
            streamBaseState[kReadBytesOrError] = uvErrno.UV_EOF;
            this._pumping = false;
            if (this.onread) callJs(this.onread, this, Buffer.alloc(0));
            return;
          }
          if (-n === EAGAIN || -n === EINTR) break;      // nothing right now
          streamBaseState[kReadBytesOrError] = n;
          this._pumping = false;
          if (this.onread) callJs(this.onread, this, Buffer.alloc(0));
          return;
        }
        this._pump = later(tick, 1, this);
      };
      this._tick = tick;
      this._pump = later(tick, 0, this);
      return 0;
    }

    // Read whatever is already in the pipe, now. process-wrap calls this when the child
    // has exited, so data it wrote before exiting is delivered before 'exit' -- as it is
    // under libuv, whose poll phase reads the pipe before the SIGCHLD is handled.
    drainNow() {
      if (!this._pumping || this._closed || !this._tick) return;
      if (this._pump) { cancel(this._pump); this._pump = null; }   // releases its hold too
      this._tick();
    }
    readStop() {
      this._pumping = false;
      cancel(this._pump); this._pump = null;
      return 0;
    }

    // A pipe has no half-close: shutting down the writable side IS closing the fd,
    // and it must actually happen or the child's read end never sees EOF -- which is
    // exactly what `child.stdin.end()` is asking for.
    shutdown(req) {
      this.readStop();
      if (this.fd >= 0) { call('close', this.fd); this.fd = -1; }
      this._closed = true;
      if (req) {
        if (pending) pending.n++;
        queueMicrotask(() => {
          if (pending) pending.n--;
          if (req.oncomplete) req.oncomplete(0, this, req);
        });
      }
      return 0;
    }

    close(cb) {
      if (this._closed) { if (cb) later(() => callJs(cb, this), 0, null); return; }
      this._closed = true;
      this.readStop();
      if (this.fd >= 0) { call('close', this.fd); this.fd = -1; }
      // a bound (listening) pipe's socket file goes with it, as libuv's uv__pipe_close unlinks it
      if (this._path) { try { call('unlink', mem.cstr(this._path)); } catch (_) {} mem.reset(); this._path = null; }
      if (cb) later(() => callJs(cb, this), 0, null);   // a later loop turn, as uv_close (see tcp-wrap)
    }

    // ---- Unix domain sockets (net.createServer().listen(path), net.connect(path)): uv_pipe_bind /
    // uv_pipe_connect over the walios kernel's AF_UNIX stream sockets. A pipe made for a child's
    // stdio (open(fd)) never calls these.
    _unix() {
      if (this.fd >= 0) return 0;
      const fd = call('socket', 1 /* AF_UNIX */, 1 /* SOCK_STREAM */, 0);
      if (fd < 0) return fd;
      this.fd = fd;
      return 0;
    }
    // struct sockaddr_un { u16 family; char path[108] }
    _sun(path) {
      const bytes = new TextEncoder().encode(String(path));
      if (bytes.length > 107) return { err: -36 };                      // ENAMETOOLONG
      const sa = mem.alloc(110);
      const u8 = mem.u8(); u8.fill(0, sa, sa + 110);
      mem.dv().setUint16(sa, 1, true);
      u8.set(bytes, sa + 2);
      return { sa, len: 2 + bytes.length + 1 };
    }
    bind(path) {
      const e = this._unix(); if (e < 0) return e;
      const s = this._sun(path); if (s.err) return s.err;
      const r = call('bind', this.fd, s.sa, s.len);
      mem.reset();
      if (r < 0) return r;
      this._path = String(path);
      return 0;
    }
    listen(backlog) {
      if (this.fd < 0) return -22;                                         // EINVAL: not bound
      const r = call('listen', this.fd, (backlog | 0) || 511);
      if (r < 0) return r;
      this._setNonBlock(true);
      const tick = () => {
        if (this._closed) return;
        const cfd = call('accept4', this.fd, 0, 0, 0);
        if (cfd >= 0) {
          const client = new Pipe(0);
          client.open(cfd);
          if (this.onconnection) this.onconnection(0, client);
        }
        this._pump = later(tick, 5, this);
      };
      this._pump = later(tick, 0, this);
      return 0;
    }
    connect(req, path) {
      const e = this._unix(); if (e < 0) return e;
      const s = this._sun(path); if (s.err) return s.err;
      const r = call('connect', this.fd, s.sa, s.len);
      mem.reset();
      if (r < 0 && -r !== 115 /* EINPROGRESS */) return r;
      this._setNonBlock(true);
      if (pending) pending.n++;
      queueMicrotask(() => {
        if (pending) pending.n--;
        if (req && req.oncomplete) req.oncomplete(0, this, req, true, true);
      });
      return 0;
    }
    ref() { this._refed = true; }
    unref() { this._refed = false; }
    getAsyncId() { return this._asyncId || (this._asyncId = ++asyncIds.n); }
    getProviderType() { return 25; }        // PIPEWRAP
    asyncReset() {}
    setBlocking() { return 0; }
    fchmod() { return 0; }
    getsockname() { return 0; }
    getpeername() { return 0; }
    hasRef() { return this._refed !== false && !this._closed; }
  }

  function PipeConnectWrap() {}
  return {
    Pipe,
    PipeConnectWrap,
    // libuv's uv_pipe_type values, which child_process passes back to us verbatim.
    constants: { SOCKET: 0, SERVER: 1, IPC: 2, UV_READABLE: 1, UV_WRITABLE: 2 },
  };
}

module.exports = { makePipeWrap };
