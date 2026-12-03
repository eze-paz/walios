'use strict';
// internalBinding('http_parser') -- node's src/node_http_parser.cc, ported to JS, over the llhttp
// node v22.23.2 vendors (llhttp.wasm: deps/llhttp + llhttpwasm/llglue.c). The parsing itself --
// what is a valid request line, header, chunk; Content-Length vs Transfer-Encoding; bare CR/LF;
// smuggling defences; upgrade/CONNECT -- is llhttp's own code, as in node. This file is the
// C++ Parser class around it: the callbacks' bookkeeping (header pairs flushed every 32, the
// max-header-size and maxHeaderPairs limits, chunk-extension limit), Execute's error object
// (bytesParsed, code, reason) and the ConnectionsList the HTTP server times connections with.
//
// A JS exception in a callback does not unwind through wasm: it is held, the callback answers
// what a failed V8 call makes node's C++ answer, and execute() rethrows it once llhttp returns
// (V8's pending exception, surfacing at the binding call).

const HPE_OK = 0, HPE_PAUSED = 21, HPE_PAUSED_UPGRADE = 22, HPE_USER = 24;
const REQUEST = 1, RESPONSE = 2;
const kOnMessageBegin = 0, kOnHeaders = 1, kOnHeadersComplete = 2, kOnBody = 3, kOnMessageComplete = 4,
  kOnExecute = 5, kOnTimeout = 6;
const kMaxHeaderFieldsCount = 32, kMaxChunkExtensionsSize = 16384;
const R_HEADER_OVERFLOW = 0, R_JS_EXCEPTION = 1, R_CHUNK_EXT_OVERFLOW = 2;
const K = { MESSAGE_BEGIN: 0, URL: 1, STATUS: 2, HEADER_FIELD: 3, HEADER_VALUE: 4, CHUNK_EXTENSION: 5,
  HEADERS_COMPLETE: 6, BODY: 7, MESSAGE_COMPLETE: 8, CHUNK_HEADER: 9, CHUNK_COMPLETE: 10 };
const LENIENT = { kLenientNone: 0, kLenientHeaders: 1 << 0, kLenientChunkedLength: 1 << 1, kLenientKeepAlive: 1 << 2,
  kLenientTransferEncoding: 1 << 3, kLenientVersion: 1 << 4, kLenientDataAfterClose: 1 << 5,
  kLenientOptionalLFAfterCR: 1 << 6, kLenientOptionalCRLFAfterChunk: 1 << 7, kLenientOptionalCRBeforeLF: 1 << 8,
  kLenientSpacesAfterChunkSize: 1 << 9, kLenientAll: 1023 };
// HTTP_METHOD_MAP and HTTP_ALL_METHOD_MAP (llhttp.h), in map order; ALL_METHODS[i] is llhttp's
// method number i (0..46), which _http_common looks the parsed method up in
const METHODS = ['DELETE', 'GET', 'HEAD', 'POST', 'PUT', 'CONNECT', 'OPTIONS', 'TRACE', 'COPY', 'LOCK', 'MKCOL', 'MOVE',
  'PROPFIND', 'PROPPATCH', 'SEARCH', 'UNLOCK', 'BIND', 'REBIND', 'UNBIND', 'ACL', 'REPORT', 'MKACTIVITY', 'CHECKOUT',
  'MERGE', 'M-SEARCH', 'NOTIFY', 'SUBSCRIBE', 'UNSUBSCRIBE', 'PATCH', 'PURGE', 'MKCALENDAR', 'LINK', 'UNLINK', 'SOURCE', 'QUERY'];
const ALL_METHODS = METHODS.slice(0, 34).concat(['PRI', 'DESCRIBE', 'ANNOUNCE', 'SETUP', 'PLAY', 'PAUSE', 'TEARDOWN',
  'GET_PARAMETER', 'SET_PARAMETER', 'REDIRECT', 'RECORD', 'FLUSH', 'QUERY']);

const isOWS = (c) => c === 0x20 || c === 0x09;

function makeLlhttpBinding(realm, deps) {
  const getBuffer = () => (deps && deps.getBuffer ? deps.getBuffer() : realm.Buffer);
  const hrtime = () => (typeof process !== 'undefined' && process.hrtime && process.hrtime.bigint)
    ? process.hrtime.bigint() : BigInt(Math.round(performance.now() * 1e6));

  // ---- llhttp.wasm, on first use ----
  let X = null;
  const u8 = () => new Uint8Array(X.memory.buffer);
  const byPtr = new Map();             // llhttp_t* -> Parser
  const cstr = (p) => { const m = u8(); let e = p; while (m[e]) e++; let s = ''; for (let i = p; i < e; i++) s += String.fromCharCode(m[i]); return s; };
  function wasm() {
    if (X) return X;
    const bytes = deps && deps.wasmBytes ? deps.wasmBytes : (typeof realm.loadWasm === 'function' ? realm.loadWasm('llhttp.wasm') : null);
    if (!bytes) throw new Error('http_parser needs llhttp.wasm, which this realm cannot load');
    const mod = new WebAssembly.Module(bytes);
    const dv = () => new DataView(X.memory.buffer);
    const wasi = {
      fd_write(fd, iovs, n, nw) { let t = 0; const d = dv(); for (let i = 0; i < n; i++) t += d.getUint32(iovs + i * 8 + 4, true); d.setUint32(nw, t, true); return 0; },
      environ_get() { return 0; },
      environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      proc_exit(c) { throw new Error('llhttp.wasm called proc_exit(' + c + ')'); },
    };
    const imports = {};
    for (const i of WebAssembly.Module.imports(mod)) {
      const fn = i.module === 'walios' ? (i.name === 'cb' ? onCallback : null) : (wasi[i.name] || (() => 52));
      if (typeof fn !== 'function') throw new Error('llhttp.wasm: no import ' + i.module + '.' + i.name);
      (imports[i.module] = imports[i.module] || {})[i.name] = fn;
    }
    X = new WebAssembly.Instance(mod, imports).exports;
    if (typeof X._initialize === 'function') X._initialize();
    return X;
  }
  // a header/url/status piece: bytes as Latin-1 (OneByteString)
  const piece = (at, n) => { const m = u8(); let s = ''; for (let i = at; i < at + n; i += 8192) s += String.fromCharCode.apply(null, m.subarray(i, Math.min(at + n, i + 8192))); return s; };

  function onCallback(p, kind, at, len) {
    const P = byPtr.get(p);
    if (!P) return 0;
    let rv;
    switch (kind) {
      case K.MESSAGE_BEGIN: rv = P.$onMessageBegin(); break;
      case K.URL: rv = P.$track(len) || (P.$url += piece(at, len), 0); break;
      case K.STATUS: rv = P.$track(len) || (P.$status += piece(at, len), 0); break;
      case K.HEADER_FIELD: rv = P.$onHeaderField(at, len); break;
      case K.HEADER_VALUE: rv = P.$onHeaderValue(at, len); break;
      case K.CHUNK_EXTENSION: rv = P.$onChunkExtension(len); break;
      case K.HEADERS_COMPLETE: rv = P.$onHeadersComplete(); break;
      case K.BODY: rv = P.$onBody(at, len); break;
      case K.MESSAGE_COMPLETE: rv = P.$onMessageComplete(); break;
      case K.CHUNK_HEADER: P.$headerNread = 0; P.$chunkExtNread = 0; rv = 0; break;
      case K.CHUNK_COMPLETE: P.$headerNread = 0; rv = 0; break;
      default: rv = 0;
    }
    return rv | 0;
  }

  // ConnectionsList: std::set ordered by last_message_start_ (idle ones, 0, first)
  const order = (a, b) => {
    if (!a.$lastStart && !b.$lastStart) return a.$seq - b.$seq;
    if (!a.$lastStart) return -1;
    if (!b.$lastStart) return 1;
    return a.$lastStart < b.$lastStart ? -1 : a.$lastStart > b.$lastStart ? 1 : 0;
  };
  class ConnectionsList {
    constructor() { this.$all = new Set(); this.$active = new Set(); }
    all() { return [...this.$all].sort(order); }
    idle() { return [...this.$all].sort(order).filter((p) => !p.$lastStart); }
    active() { return [...this.$active].sort(order); }
    expired(headersTimeout, requestTimeout) {
      let h = BigInt(headersTimeout >>> 0) * 1000000n, r = BigInt(requestTimeout >>> 0) * 1000000n;
      if (h === 0n && r === 0n) return [];
      if (r > 0n && h > r) { const t = h; h = r; r = t; }
      const now = hrtime();
      const hd = h > 0n && now > h ? now - h : 0n, rd = r > 0n && now > r ? now - r : 0n;
      if (hd === 0n && rd === 0n) return [];
      const out = [];
      for (const p of [...this.$active].sort(order)) {
        if ((!p.$headersCompleted && hd > 0n && p.$lastStart < hd) || (rd > 0n && p.$lastStart < rd)) {
          out.push(p); this.$active.delete(p);
        }
      }
      return out;
    }
  }

  let seq = 0;
  class HTTPParser {
    constructor() { this.$p = 0; this.$seq = ++seq; this.$lastStart = 0n; this.$list = null; this.$resetState(); }
    $resetState() {
      this.$fields = []; this.$values = []; this.$nf = 0; this.$nv = 0;
      this.$url = ''; this.$status = ''; this.$haveFlushed = false; this.$err = null; this.$headersCompleted = false;
      this.$headerPairs = 0; this.$headerNread = 0; this.$chunkExtNread = 0; this.$curBuf = null;
    }
    // -- the callbacks (Parser::on_*) --
    $call(slot, args) {                   // a failed V8 call: the exception is held, the call "fails"
      if (this.$err) return { failed: true };
      const cb = this[slot];
      if (typeof cb !== 'function') return { none: true };
      try { return { value: cb.apply(this, args) }; } catch (e) { this.$err = { e }; return { failed: true }; }
    }
    $track(len) {
      this.$headerNread += len;
      if (this.$headerNread >= this.$maxHeaderSize) { X.ll_set_reason(this.$p, R_HEADER_OVERFLOW); return HPE_USER; }
      return 0;
    }
    $onMessageBegin() {
      if (this.$list) { this.$list.$all.delete(this); this.$list.$active.delete(this); }
      this.$nf = this.$nv = 0; this.$headersCompleted = false; this.$chunkExtNread = 0;
      this.$lastStart = hrtime(); this.$url = ''; this.$status = '';
      if (this.$list) { this.$list.$all.add(this); this.$list.$active.add(this); }
      this.$call(kOnMessageBegin, []);
      return 0;
    }
    $onHeaderField(at, len) {
      let rv = this.$track(len); if (rv) return rv;
      if (this.$nf === this.$nv) {
        // TrackHeaderPair: requests only, against the parser object's maxHeaderPairs
        if (X.ll_type(this.$p) === REQUEST) {
          this.$headerPairs += 2;
          const max = this.maxHeaderPairs;
          if (typeof max === 'number' && max > 0 && this.$headerPairs > max) { X.ll_set_reason(this.$p, R_HEADER_OVERFLOW); return HPE_USER; }
        }
        this.$nf++;
        if (this.$nf === kMaxHeaderFieldsCount) { this.$flush(); this.$nf = 1; this.$nv = 0; }
        this.$fields[this.$nf - 1] = '';
      }
      this.$fields[this.$nf - 1] += piece(at, len);
      return 0;
    }
    $onHeaderValue(at, len) {
      const rv = this.$track(len); if (rv) return rv;
      if (this.$nv !== this.$nf) { this.$nv++; this.$values[this.$nv - 1] = ''; }
      this.$values[this.$nv - 1] += piece(at, len);
      return 0;
    }
    $headers() {
      const out = new Array(this.$nv * 2);
      for (let i = 0; i < this.$nv; i++) {
        let v = this.$values[i], e = v.length;
        while (e > 0 && isOWS(v.charCodeAt(e - 1))) e--;
        out[i * 2] = this.$fields[i]; out[i * 2 + 1] = e === v.length ? v : v.slice(0, e);
      }
      return out;
    }
    $flush() {
      if (typeof this[kOnHeaders] !== 'function') return;
      this.$call(kOnHeaders, [this.$headers(), this.$url]);
      this.$url = ''; this.$haveFlushed = true;
    }
    $onHeadersComplete() {
      this.$headersCompleted = true; this.$headerNread = 0;
      if (typeof this[kOnHeadersComplete] !== 'function') return 0;
      const p = this.$p, type = X.ll_type(p);
      const argv = new Array(9).fill(undefined);
      if (this.$haveFlushed) this.$flush();
      else { argv[2] = this.$headers(); if (type === REQUEST) argv[4] = this.$url; }
      this.$nf = 0; this.$nv = 0; this.$headerPairs = 0;
      if (type === REQUEST) argv[3] = X.ll_method(p) >>> 0;
      if (type === RESPONSE) { argv[5] = X.ll_status_code(p); argv[6] = this.$status; }
      argv[0] = X.ll_http_major(p); argv[1] = X.ll_http_minor(p);
      argv[8] = !!X.ll_should_keep_alive(p);
      argv[7] = !!X.ll_upgrade(p);
      const r = this.$call(kOnHeadersComplete, argv);
      if (r.failed) return -1;
      const n = Number(r.value);
      if (!Number.isFinite(n)) { if (r.value === undefined) return 0; return 0; }
      return Math.trunc(n) | 0;
    }
    $onBody(at, len) {
      if (len === 0) return 0;
      if (typeof this[kOnBody] !== 'function') return 0;
      const B = getBuffer();
      const buf = B.from(u8().slice(at, at + len));
      const r = this.$call(kOnBody, [buf]);
      if (r.failed) { X.ll_set_reason(this.$p, R_JS_EXCEPTION); return HPE_USER; }
      return 0;
    }
    $onMessageComplete() {
      if (this.$list) { this.$list.$all.delete(this); this.$list.$active.delete(this); }
      this.$lastStart = 0n;
      if (this.$list) this.$list.$all.add(this);
      if (this.$nf) this.$flush();
      this.$headerPairs = 0;
      if (typeof this[kOnMessageComplete] !== 'function') return 0;
      const r = this.$call(kOnMessageComplete, []);
      return r.failed ? -1 : 0;
    }
    $onChunkExtension(len) {
      this.$chunkExtNread += len;
      if (this.$chunkExtNread > kMaxChunkExtensionsSize) { X.ll_set_reason(this.$p, R_CHUNK_EXT_OVERFLOW); return HPE_USER; }
      return 0;
    }

    // -- the binding's methods --
    initialize(type, resource, maxHeaderSize, lenient, connections) {
      wasm();
      type |= 0;
      if (type !== REQUEST && type !== RESPONSE) throw new Error('HTTPParser.initialize: bad type ' + type);
      let max = maxHeaderSize === undefined ? 0 : Number(maxHeaderSize);
      if (!max) max = defaultMaxHeaderSize();
      if (!this.$p) { this.$p = X.ll_new(); byPtr.set(this.$p, this); }
      if (this.$list) { this.$list.$all.delete(this); this.$list.$active.delete(this); }
      X.ll_init(this.$p, type, (lenient | 0) >>> 0);
      this.$resetState();
      this.$maxHeaderSize = max;
      this.$resource = resource;
      if (connections) {
        this.$list = connections;
        this.$lastStart = hrtime();
        connections.$all.add(this); connections.$active.add(this);
      } else { this.$list = null; }
    }
    $run(data) {
      const B = getBuffer();
      this.$err = null;
      let err, nread = 0, ptr = 0, len = 0;
      if (data === null) {
        this.$curBuf = null;
        err = X.ll_finish(this.$p);
      } else {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
        len = bytes.length; nread = len;
        this.$curBuf = bytes;
        ptr = X.ll_buf(Math.max(1, len));
        u8().set(bytes, ptr);
        try { err = X.ll_execute(this.$p, ptr, len); } finally { /* freed below */ }
      }
      if (err !== HPE_OK) {
        if (data !== null) nread = X.ll_error_pos(this.$p) - ptr;
        if (err === HPE_PAUSED_UPGRADE) { err = HPE_OK; X.ll_resume_after_upgrade(this.$p); }
      }
      let e = null;
      if (!this.$err && !X.ll_upgrade(this.$p) && err !== HPE_OK) {
        e = new Error('Parse Error');
        e.bytesParsed = nread;
        const reason = cstr(X.ll_error_reason(this.$p));
        if (err === HPE_USER) { const c = reason.indexOf(':'); e.code = reason.slice(0, c); e.reason = reason.slice(c + 1); }
        else { e.code = cstr(X.ll_errno_name(err)); e.reason = reason; }
      }
      if (ptr) X.ll_buf_free(ptr);
      this.$curBuf = null;
      if (this.$err) { const x = this.$err.e; this.$err = null; throw x; }
      if (e) return e;
      return data === null ? undefined : nread;
    }
    execute(buffer) { if (!this.$p) return 0; return this.$run(buffer); }
    finish() { if (!this.$p) return undefined; return this.$run(null); }
    pause() { if (this.$p) X.ll_pause(this.$p); }
    resume() { if (this.$p) X.ll_resume(this.$p); }
    close() {
      if (this.$list) { this.$list.$all.delete(this); this.$list.$active.delete(this); this.$list = null; }
      if (this.$p) { byPtr.delete(this.$p); X.ll_free(this.$p); this.$p = 0; }
    }
    free() {}
    remove() { if (this.$list) { this.$list.$all.delete(this); this.$list.$active.delete(this); } }
    // consume(handle): the parser becomes the stream's read listener (StreamBase::PushStreamListener),
    // as _http_server does for every connection. A read goes straight to Execute, then kOnExecute
    // gets its result with the read's bytes as getCurrentBuffer(); a read error or EOF goes on to
    // the listener before it -- the handle's JS onread (PassReadErrorToPreviousListener).
    consume(handle) {
      if (handle === null || typeof handle !== 'object' || !handle.isStreamBase) throw new TypeError('HTTPParser.consume: not a stream');
      if (this.$stream) this.unconsume();
      const parser = this, prev = handle.onread, SBS = deps && deps.streamBaseState;
      const listener = function(buf) {
        const n = SBS ? SBS[0] : (buf ? buf.byteLength : 0);
        if (n < 0 || !parser.$p) return typeof prev === 'function' ? prev.call(this, buf) : undefined;
        if (n === 0 || !buf) return;
        const off = SBS ? SBS[1] : 0;
        const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf, off, n) : new Uint8Array(buf.buffer, buf.byteOffset + off, n);
        const ret = parser.$run(bytes);        // an exception in a callback propagates: uncaught, as node
        const cb = parser[kOnExecute];
        if (typeof cb !== 'function') return;
        parser.$curBuf = bytes;
        try { cb.call(parser, ret); } finally { parser.$curBuf = null; }
      };
      this.$stream = { handle, prev, listener };
      handle.onread = listener;
    }
    unconsume() {
      const st = this.$stream;
      if (!st) return;
      this.$stream = null;
      if (st.handle.onread === st.listener) st.handle.onread = st.prev;
    }
    getCurrentBuffer() { const B = getBuffer(); return this.$curBuf ? B.from(this.$curBuf) : B.alloc(0); }
    getAsyncId() { return this.$asyncId || (this.$asyncId = 9000 + this.$seq); }
  }
  // a C++ method called on anything but a Parser: V8's "Illegal invocation" TypeError
  // (test-http-parser's 'this' safety check)
  for (const name of ['initialize', 'execute', 'finish', 'pause', 'resume', 'close', 'free', 'remove', 'consume',
    'unconsume', 'getCurrentBuffer', 'getAsyncId']) {
    const f = HTTPParser.prototype[name];
    Object.defineProperty(HTTPParser.prototype, name, { configurable: true, writable: true, enumerable: false,
      value: { [name](...a) { if (!(this instanceof HTTPParser)) throw new TypeError('Illegal invocation'); return f.apply(this, a); } }[name] });
  }
  Object.assign(HTTPParser, { REQUEST, RESPONSE, kOnMessageBegin, kOnHeaders, kOnHeadersComplete, kOnBody,
    kOnMessageComplete, kOnExecute, kOnTimeout }, LENIENT);

  function defaultMaxHeaderSize() {
    try {
      const v = realm.requireBuiltin && realm.requireBuiltin('internal/options').getOptionValue('--max-http-header-size');
      if (v) return Number(v);
    } catch (_) {}
    return 16384;
  }

  return { HTTPParser, ConnectionsList, methods: METHODS.slice(), allMethods: ALL_METHODS.slice() };
}

module.exports = { makeLlhttpBinding, METHODS, ALL_METHODS };
