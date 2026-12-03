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
// HTTP_METHOD_MAP and HTTP_ALL_METHOD_MAP (llhttp.h), in map order
const METHODS = ['DELETE', 'GET', 'HEAD', 'POST', 'PUT', 'CONNECT', 'OPTIONS', 'TRACE', 'COPY', 'LOCK', 'MKCOL', 'MOVE',
  'PROPFIND', 'PROPPATCH', 'SEARCH', 'UNLOCK', 'BIND', 'REBIND', 'UNBIND', 'ACL', 'REPORT', 'MKACTIVITY', 'CHECKOUT',
  'MERGE', 'M-SEARCH', 'NOTIFY', 'SUBSCRIBE', 'UNSUBSCRIBE', 'PATCH', 'PURGE', 'MKCALENDAR', 'LINK', 'UNLINK', 'SOURCE', 'QUERY'];
const ALL_METHODS = METHODS.slice(0, 34).concat(['PRI', 'DESCRIBE', 'ANNOUNCE', 'SETUP', 'PLAY', 'PAUSE', 'TEARDOWN',
  'REDIRECT', 'RECORD', 'FLUSH', 'QUERY']);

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
      case K.MESSAGE_BEGIN: rv = P._onMessageBegin(); break;
      case K.URL: rv = P._track(len) || (P._url += piece(at, len), 0); break;
      case K.STATUS: rv = P._track(len) || (P._status += piece(at, len), 0); break;
      case K.HEADER_FIELD: rv = P._onHeaderField(at, len); break;
      case K.HEADER_VALUE: rv = P._onHeaderValue(at, len); break;
      case K.CHUNK_EXTENSION: rv = P._onChunkExtension(len); break;
      case K.HEADERS_COMPLETE: rv = P._onHeadersComplete(); break;
      case K.BODY: rv = P._onBody(at, len); break;
      case K.MESSAGE_COMPLETE: rv = P._onMessageComplete(); break;
      case K.CHUNK_HEADER: P._headerNread = 0; P._chunkExtNread = 0; rv = 0; break;
      case K.CHUNK_COMPLETE: P._headerNread = 0; rv = 0; break;
      default: rv = 0;
    }
    return rv | 0;
  }

  // ConnectionsList: std::set ordered by last_message_start_ (idle ones, 0, first)
  const order = (a, b) => {
    if (!a._lastStart && !b._lastStart) return a._seq - b._seq;
    if (!a._lastStart) return -1;
    if (!b._lastStart) return 1;
    return a._lastStart < b._lastStart ? -1 : a._lastStart > b._lastStart ? 1 : 0;
  };
  class ConnectionsList {
    constructor() { this._all = new Set(); this._active = new Set(); }
    all() { return [...this._all].sort(order); }
    idle() { return [...this._all].sort(order).filter((p) => !p._lastStart); }
    active() { return [...this._active].sort(order); }
    expired(headersTimeout, requestTimeout) {
      let h = BigInt(headersTimeout >>> 0) * 1000000n, r = BigInt(requestTimeout >>> 0) * 1000000n;
      if (h === 0n && r === 0n) return [];
      if (r > 0n && h > r) { const t = h; h = r; r = t; }
      const now = hrtime();
      const hd = h > 0n && now > h ? now - h : 0n, rd = r > 0n && now > r ? now - r : 0n;
      if (hd === 0n && rd === 0n) return [];
      const out = [];
      for (const p of [...this._active].sort(order)) {
        if ((!p._headersCompleted && hd > 0n && p._lastStart < hd) || (rd > 0n && p._lastStart < rd)) {
          out.push(p); this._active.delete(p);
        }
      }
      return out;
    }
  }

  let seq = 0;
  class HTTPParser {
    constructor() { this._p = 0; this._seq = ++seq; this._lastStart = 0n; this._list = null; this._resetState(); }
    _resetState() {
      this._fields = []; this._values = []; this._nf = 0; this._nv = 0;
      this._url = ''; this._status = ''; this._haveFlushed = false; this._err = null; this._headersCompleted = false;
      this._headerPairs = 0; this._headerNread = 0; this._chunkExtNread = 0; this._curBuf = null;
    }
    // -- the callbacks (Parser::on_*) --
    _call(slot, args) {                   // a failed V8 call: the exception is held, the call "fails"
      if (this._err) return { failed: true };
      const cb = this[slot];
      if (typeof cb !== 'function') return { none: true };
      try { return { value: cb.apply(this, args) }; } catch (e) { this._err = { e }; return { failed: true }; }
    }
    _track(len) {
      this._headerNread += len;
      if (this._headerNread >= this._maxHeaderSize) { X.ll_set_reason(this._p, R_HEADER_OVERFLOW); return HPE_USER; }
      return 0;
    }
    _onMessageBegin() {
      if (this._list) { this._list._all.delete(this); this._list._active.delete(this); }
      this._nf = this._nv = 0; this._headersCompleted = false; this._chunkExtNread = 0;
      this._lastStart = hrtime(); this._url = ''; this._status = '';
      if (this._list) { this._list._all.add(this); this._list._active.add(this); }
      this._call(kOnMessageBegin, []);
      return 0;
    }
    _onHeaderField(at, len) {
      let rv = this._track(len); if (rv) return rv;
      if (this._nf === this._nv) {
        // TrackHeaderPair: requests only, against the parser object's maxHeaderPairs
        if (X.ll_type(this._p) === REQUEST) {
          this._headerPairs += 2;
          const max = this.maxHeaderPairs;
          if (typeof max === 'number' && max > 0 && this._headerPairs > max) { X.ll_set_reason(this._p, R_HEADER_OVERFLOW); return HPE_USER; }
        }
        this._nf++;
        if (this._nf === kMaxHeaderFieldsCount) { this._flush(); this._nf = 1; this._nv = 0; }
        this._fields[this._nf - 1] = '';
      }
      this._fields[this._nf - 1] += piece(at, len);
      return 0;
    }
    _onHeaderValue(at, len) {
      const rv = this._track(len); if (rv) return rv;
      if (this._nv !== this._nf) { this._nv++; this._values[this._nv - 1] = ''; }
      this._values[this._nv - 1] += piece(at, len);
      return 0;
    }
    _headers() {
      const out = new Array(this._nv * 2);
      for (let i = 0; i < this._nv; i++) {
        let v = this._values[i], e = v.length;
        while (e > 0 && isOWS(v.charCodeAt(e - 1))) e--;
        out[i * 2] = this._fields[i]; out[i * 2 + 1] = e === v.length ? v : v.slice(0, e);
      }
      return out;
    }
    _flush() {
      if (typeof this[kOnHeaders] !== 'function') return;
      this._call(kOnHeaders, [this._headers(), this._url]);
      this._url = ''; this._haveFlushed = true;
    }
    _onHeadersComplete() {
      this._headersCompleted = true; this._headerNread = 0;
      if (typeof this[kOnHeadersComplete] !== 'function') return 0;
      const p = this._p, type = X.ll_type(p);
      const argv = new Array(9).fill(undefined);
      if (this._haveFlushed) this._flush();
      else { argv[2] = this._headers(); if (type === REQUEST) argv[4] = this._url; }
      this._nf = 0; this._nv = 0; this._headerPairs = 0;
      if (type === REQUEST) argv[3] = X.ll_method(p) >>> 0;
      if (type === RESPONSE) { argv[5] = X.ll_status_code(p); argv[6] = this._status; }
      argv[0] = X.ll_http_major(p); argv[1] = X.ll_http_minor(p);
      argv[8] = !!X.ll_should_keep_alive(p);
      argv[7] = !!X.ll_upgrade(p);
      const r = this._call(kOnHeadersComplete, argv);
      if (r.failed) return -1;
      const n = Number(r.value);
      if (!Number.isFinite(n)) { if (r.value === undefined) return 0; return 0; }
      return Math.trunc(n) | 0;
    }
    _onBody(at, len) {
      if (len === 0) return 0;
      if (typeof this[kOnBody] !== 'function') return 0;
      const B = getBuffer();
      const buf = B.from(u8().slice(at, at + len));
      const r = this._call(kOnBody, [buf]);
      if (r.failed) { X.ll_set_reason(this._p, R_JS_EXCEPTION); return HPE_USER; }
      return 0;
    }
    _onMessageComplete() {
      if (this._list) { this._list._all.delete(this); this._list._active.delete(this); }
      this._lastStart = 0n;
      if (this._list) this._list._all.add(this);
      if (this._nf) this._flush();
      this._headerPairs = 0;
      if (typeof this[kOnMessageComplete] !== 'function') return 0;
      const r = this._call(kOnMessageComplete, []);
      return r.failed ? -1 : 0;
    }
    _onChunkExtension(len) {
      this._chunkExtNread += len;
      if (this._chunkExtNread > kMaxChunkExtensionsSize) { X.ll_set_reason(this._p, R_CHUNK_EXT_OVERFLOW); return HPE_USER; }
      return 0;
    }

    // -- the binding's methods --
    initialize(type, resource, maxHeaderSize, lenient, connections) {
      wasm();
      type |= 0;
      if (type !== REQUEST && type !== RESPONSE) throw new Error('HTTPParser.initialize: bad type ' + type);
      let max = maxHeaderSize === undefined ? 0 : Number(maxHeaderSize);
      if (!max) max = defaultMaxHeaderSize();
      if (!this._p) { this._p = X.ll_new(); byPtr.set(this._p, this); }
      if (this._list) { this._list._all.delete(this); this._list._active.delete(this); }
      X.ll_init(this._p, type, (lenient | 0) >>> 0);
      this._resetState();
      this._maxHeaderSize = max;
      this._resource = resource;
      if (connections) {
        this._list = connections;
        this._lastStart = hrtime();
        connections._all.add(this); connections._active.add(this);
      } else { this._list = null; }
    }
    _run(data) {
      const B = getBuffer();
      this._err = null;
      let err, nread = 0, ptr = 0, len = 0;
      if (data === null) {
        this._curBuf = null;
        err = X.ll_finish(this._p);
      } else {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
        len = bytes.length; nread = len;
        this._curBuf = bytes;
        ptr = X.ll_buf(Math.max(1, len));
        u8().set(bytes, ptr);
        try { err = X.ll_execute(this._p, ptr, len); } finally { /* freed below */ }
      }
      if (err !== HPE_OK) {
        if (data !== null) nread = X.ll_error_pos(this._p) - ptr;
        if (err === HPE_PAUSED_UPGRADE) { err = HPE_OK; X.ll_resume_after_upgrade(this._p); }
      }
      let e = null;
      if (!this._err && !X.ll_upgrade(this._p) && err !== HPE_OK) {
        e = new Error('Parse Error');
        e.bytesParsed = nread;
        const reason = cstr(X.ll_error_reason(this._p));
        if (err === HPE_USER) { const c = reason.indexOf(':'); e.code = reason.slice(0, c); e.reason = reason.slice(c + 1); }
        else { e.code = cstr(X.ll_errno_name(err)); e.reason = reason; }
      }
      if (ptr) X.ll_buf_free(ptr);
      this._curBuf = null;
      if (this._err) { const x = this._err.e; this._err = null; throw x; }
      if (e) return e;
      return data === null ? undefined : nread;
    }
    execute(buffer) { if (!this._p) return 0; return this._run(buffer); }
    finish() { if (!this._p) return undefined; return this._run(null); }
    pause() { if (this._p) X.ll_pause(this._p); }
    resume() { if (this._p) X.ll_resume(this._p); }
    close() {
      if (this._list) { this._list._all.delete(this); this._list._active.delete(this); this._list = null; }
      if (this._p) { byPtr.delete(this._p); X.ll_free(this._p); this._p = 0; }
    }
    free() {}
    remove() { if (this._list) { this._list._all.delete(this); this._list._active.delete(this); } }
    consume() {}
    unconsume() {}
    getCurrentBuffer() { const B = getBuffer(); return this._curBuf ? B.from(this._curBuf) : B.alloc(0); }
    getAsyncId() { return this._asyncId || (this._asyncId = 9000 + this._seq); }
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
