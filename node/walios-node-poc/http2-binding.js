'use strict';
// internalBinding('http2') -- node's src/node_http2.cc, ported to JS, over nghttp2 in http2.wasm.
//
// node's own lib/http2.js and lib/internal/http2/{core,util,compat}.js run on top of this
// unmodified. As in C++, an Http2Session is a StreamListener on its socket's stream handle (a TCP
// handle, tls-wrap.js's TLSWrap, or a JSStream): it takes the handle's reads for itself, feeds them
// to nghttp2_session_mem_recv, and writes what nghttp2_session_mem_send produces back through the
// handle's writeBuffer. Each Http2Stream is a StreamBase to node's JS (onread + streamBaseState,
// writev/writeBuffer with kLastWriteWasAsync, shutdown). The nghttp2 half -- the session, its
// callbacks, node's option and allocator setup -- is http2wasm/h2glue.c; nghttp2's callbacks come
// back here as imports (module "walios") and are the C++ callbacks below, line for line: data goes
// out NO_COPY (h2_send_data hands the stream's own queued buffers to the socket write, completed
// when that write completes), and comes in as views of the received chunk's ArrayBuffer.
//
//   makeHttp2Binding(realm, { streamBaseState, kReadBytesOrError, kArrayBufferOffset,
//                             kBytesWritten, kLastWriteWasAsync, performance })

const UV_EOF = -4095, UV_ECANCELED = -125, UV_EPIPE = -32;

// ---- constants (node_http2.h / nghttp2.h / node_http_common.h, generated from the v22 source) ----
const HIDDEN = {
  NGHTTP2_HCAT_REQUEST: 0, NGHTTP2_HCAT_RESPONSE: 1, NGHTTP2_HCAT_PUSH_RESPONSE: 2, NGHTTP2_HCAT_HEADERS: 3,
  NGHTTP2_NV_FLAG_NONE: 0, NGHTTP2_NV_FLAG_NO_INDEX: 1, NGHTTP2_ERR_DEFERRED: -508,
  NGHTTP2_ERR_STREAM_ID_NOT_AVAILABLE: -509, NGHTTP2_ERR_INVALID_ARGUMENT: -501, NGHTTP2_ERR_STREAM_CLOSED: -510,
  NGHTTP2_ERR_NOMEM: -901, STREAM_OPTION_EMPTY_PAYLOAD: 1, STREAM_OPTION_GET_TRAILERS: 2,
};
const ERROR_NAMES = ['NGHTTP2_NO_ERROR', 'NGHTTP2_PROTOCOL_ERROR', 'NGHTTP2_INTERNAL_ERROR', 'NGHTTP2_FLOW_CONTROL_ERROR',
  'NGHTTP2_SETTINGS_TIMEOUT', 'NGHTTP2_STREAM_CLOSED', 'NGHTTP2_FRAME_SIZE_ERROR', 'NGHTTP2_REFUSED_STREAM', 'NGHTTP2_CANCEL',
  'NGHTTP2_COMPRESSION_ERROR', 'NGHTTP2_CONNECT_ERROR', 'NGHTTP2_ENHANCE_YOUR_CALM', 'NGHTTP2_INADEQUATE_SECURITY',
  'NGHTTP2_HTTP_1_1_REQUIRED'];
const BASE_CONSTANTS = {
  NGHTTP2_ERR_FRAME_SIZE_ERROR: -522, NGHTTP2_SESSION_SERVER: 0, NGHTTP2_SESSION_CLIENT: 1,
  NGHTTP2_STREAM_STATE_IDLE: 1, NGHTTP2_STREAM_STATE_OPEN: 2, NGHTTP2_STREAM_STATE_RESERVED_LOCAL: 3,
  NGHTTP2_STREAM_STATE_RESERVED_REMOTE: 4, NGHTTP2_STREAM_STATE_HALF_CLOSED_LOCAL: 5,
  NGHTTP2_STREAM_STATE_HALF_CLOSED_REMOTE: 6, NGHTTP2_STREAM_STATE_CLOSED: 7, NGHTTP2_FLAG_NONE: 0,
  NGHTTP2_FLAG_END_STREAM: 1, NGHTTP2_FLAG_END_HEADERS: 4, NGHTTP2_FLAG_ACK: 1, NGHTTP2_FLAG_PADDED: 8,
  NGHTTP2_FLAG_PRIORITY: 32, DEFAULT_SETTINGS_HEADER_TABLE_SIZE: 4096, DEFAULT_SETTINGS_ENABLE_PUSH: 1,
  DEFAULT_SETTINGS_MAX_CONCURRENT_STREAMS: 4294967295, DEFAULT_SETTINGS_INITIAL_WINDOW_SIZE: 65535,
  DEFAULT_SETTINGS_MAX_FRAME_SIZE: 16384, DEFAULT_SETTINGS_MAX_HEADER_LIST_SIZE: 65535,
  DEFAULT_SETTINGS_ENABLE_CONNECT_PROTOCOL: 0, MAX_MAX_FRAME_SIZE: 16777215, MIN_MAX_FRAME_SIZE: 16384,
  MAX_INITIAL_WINDOW_SIZE: 2147483647, NGHTTP2_SETTINGS_HEADER_TABLE_SIZE: 1, NGHTTP2_SETTINGS_ENABLE_PUSH: 2,
  NGHTTP2_SETTINGS_MAX_CONCURRENT_STREAMS: 3, NGHTTP2_SETTINGS_INITIAL_WINDOW_SIZE: 4,
  NGHTTP2_SETTINGS_MAX_FRAME_SIZE: 5, NGHTTP2_SETTINGS_MAX_HEADER_LIST_SIZE: 6,
  NGHTTP2_SETTINGS_ENABLE_CONNECT_PROTOCOL: 8, PADDING_STRATEGY_NONE: 0, PADDING_STRATEGY_ALIGNED: 1,
  PADDING_STRATEGY_MAX: 2, PADDING_STRATEGY_CALLBACK: 1,
};
ERROR_NAMES.forEach((n, i) => { BASE_CONSTANTS[n] = i; });
BASE_CONSTANTS.NGHTTP2_DEFAULT_WEIGHT = 16;
const KNOWN_HEADERS = ('STATUS METHOD AUTHORITY SCHEME PATH PROTOCOL ACCEPT_ENCODING ACCEPT_LANGUAGE ACCEPT_RANGES ACCEPT ' +
  'ACCESS_CONTROL_ALLOW_CREDENTIALS ACCESS_CONTROL_ALLOW_HEADERS ACCESS_CONTROL_ALLOW_METHODS ACCESS_CONTROL_ALLOW_ORIGIN ' +
  'ACCESS_CONTROL_EXPOSE_HEADERS ACCESS_CONTROL_REQUEST_HEADERS ACCESS_CONTROL_REQUEST_METHOD AGE AUTHORIZATION ' +
  'CACHE_CONTROL CONNECTION CONTENT_DISPOSITION CONTENT_ENCODING CONTENT_LENGTH CONTENT_TYPE COOKIE DATE ETAG FORWARDED ' +
  'HOST IF_MODIFIED_SINCE IF_NONE_MATCH IF_RANGE LAST_MODIFIED LINK LOCATION RANGE REFERER SERVER SET_COOKIE ' +
  'STRICT_TRANSPORT_SECURITY TRANSFER_ENCODING TE UPGRADE_INSECURE_REQUESTS UPGRADE USER_AGENT VARY ' +
  'X_CONTENT_TYPE_OPTIONS X_FRAME_OPTIONS KEEP_ALIVE PROXY_CONNECTION X_XSS_PROTECTION ALT_SVC CONTENT_SECURITY_POLICY ' +
  'EARLY_DATA EXPECT_CT ORIGIN PURPOSE TIMING_ALLOW_ORIGIN X_FORWARDED_FOR PRIORITY ACCEPT_CHARSET ' +
  'ACCESS_CONTROL_MAX_AGE ALLOW CONTENT_LANGUAGE CONTENT_LOCATION CONTENT_MD5 CONTENT_RANGE DNT EXPECT EXPIRES FROM ' +
  'IF_MATCH IF_UNMODIFIED_SINCE MAX_FORWARDS PREFER PROXY_AUTHENTICATE PROXY_AUTHORIZATION REFRESH RETRY_AFTER TRAILER ' +
  'TK VIA WARNING WWW_AUTHENTICATE HTTP2_SETTINGS').split(' ');
const PSEUDO = 6;   // the first six are HTTP_SPECIAL_HEADERS (':status' ...)
const KNOWN_METHODS = ('ACL BASELINE_CONTROL BIND CHECKIN CHECKOUT CONNECT COPY DELETE GET HEAD LABEL LINK LOCK MERGE ' +
  'MKACTIVITY MKCALENDAR MKCOL MKREDIRECTREF MKWORKSPACE MOVE OPTIONS ORDERPATCH PATCH POST PRI PROPFIND PROPPATCH PUT ' +
  'REBIND REPORT SEARCH TRACE UNBIND UNCHECKOUT UNLINK UNLOCK UPDATE UPDATEREDIRECTREF VERSION_CONTROL').split(' ');
const STATUS_CODES = ('CONTINUE:100 SWITCHING_PROTOCOLS:101 PROCESSING:102 EARLY_HINTS:103 OK:200 CREATED:201 ACCEPTED:202 ' +
  'NON_AUTHORITATIVE_INFORMATION:203 NO_CONTENT:204 RESET_CONTENT:205 PARTIAL_CONTENT:206 MULTI_STATUS:207 ' +
  'ALREADY_REPORTED:208 IM_USED:226 MULTIPLE_CHOICES:300 MOVED_PERMANENTLY:301 FOUND:302 SEE_OTHER:303 NOT_MODIFIED:304 ' +
  'USE_PROXY:305 TEMPORARY_REDIRECT:307 PERMANENT_REDIRECT:308 BAD_REQUEST:400 UNAUTHORIZED:401 PAYMENT_REQUIRED:402 ' +
  'FORBIDDEN:403 NOT_FOUND:404 METHOD_NOT_ALLOWED:405 NOT_ACCEPTABLE:406 PROXY_AUTHENTICATION_REQUIRED:407 ' +
  'REQUEST_TIMEOUT:408 CONFLICT:409 GONE:410 LENGTH_REQUIRED:411 PRECONDITION_FAILED:412 PAYLOAD_TOO_LARGE:413 ' +
  'URI_TOO_LONG:414 UNSUPPORTED_MEDIA_TYPE:415 RANGE_NOT_SATISFIABLE:416 EXPECTATION_FAILED:417 TEAPOT:418 ' +
  'MISDIRECTED_REQUEST:421 UNPROCESSABLE_ENTITY:422 LOCKED:423 FAILED_DEPENDENCY:424 TOO_EARLY:425 UPGRADE_REQUIRED:426 ' +
  'PRECONDITION_REQUIRED:428 TOO_MANY_REQUESTS:429 REQUEST_HEADER_FIELDS_TOO_LARGE:431 UNAVAILABLE_FOR_LEGAL_REASONS:451 ' +
  'INTERNAL_SERVER_ERROR:500 NOT_IMPLEMENTED:501 BAD_GATEWAY:502 SERVICE_UNAVAILABLE:503 GATEWAY_TIMEOUT:504 ' +
  'HTTP_VERSION_NOT_SUPPORTED:505 VARIANT_ALSO_NEGOTIATES:506 INSUFFICIENT_STORAGE:507 LOOP_DETECTED:508 ' +
  'BANDWIDTH_LIMIT_EXCEEDED:509 NOT_EXTENDED:510 NETWORK_AUTHENTICATION_REQUIRED:511').split(' ');

function makeConstants() {
  const c = {};
  for (const k of Object.keys(HIDDEN)) Object.defineProperty(c, k, { value: HIDDEN[k], enumerable: false, writable: false, configurable: false });
  for (const k of Object.keys(BASE_CONSTANTS)) c[k] = BASE_CONSTANTS[k];
  KNOWN_HEADERS.forEach((n, i) => { c['HTTP2_HEADER_' + n] = i < PSEUDO ? ':' + n.toLowerCase() : n.toLowerCase().replace(/_/g, '-'); });
  for (const n of KNOWN_METHODS) c['HTTP2_METHOD_' + n] = n.replace(/_/g, '-');
  for (const s of STATUS_CODES) { const [n, v] = s.split(':'); c['HTTP_STATUS_' + n] = +v; }
  return c;
}

// nghttp2 values the port uses
const NGHTTP2_ERR_SESSION_CLOSING = -530, NGHTTP2_ERR_STREAM_CLOSING = -511, NGHTTP2_ERR_STREAM_CLOSED = -510;
const NGHTTP2_ERR_HEADER_COMP = -523, NGHTTP2_ERR_FRAME_SIZE_ERROR = -522, NGHTTP2_ERR_FLOW_CONTROL = -524;
const NGHTTP2_ERR_REFUSED_STREAM = -533, NGHTTP2_ERR_PROTO = -505, NGHTTP2_ERR_HTTP_HEADER = -531;
const NGHTTP2_ERR_HTTP_MESSAGING = -532, NGHTTP2_ERR_CALLBACK_FAILURE = -902, NGHTTP2_ERR_TEMPORAL_CALLBACK_FAILURE = -521;
const NGHTTP2_ERR_PAUSE = -526, NGHTTP2_ERR_DEFERRED = -508, NGHTTP2_ERR_FATAL = -900;
const NGHTTP2_DATA_FLAG_EOF = 1, NGHTTP2_DATA_FLAG_NO_END_STREAM = 2, NGHTTP2_DATA_FLAG_NO_COPY = 4;
const NGHTTP2_FLAG_END_STREAM = 1, NGHTTP2_FLAG_ACK = 1;
const NGHTTP2_DATA = 0, NGHTTP2_HEADERS = 1, NGHTTP2_PRIORITY = 2, NGHTTP2_SETTINGS = 4, NGHTTP2_PUSH_PROMISE = 5;
const NGHTTP2_PING = 6, NGHTTP2_GOAWAY = 7, NGHTTP2_ALTSVC = 10, NGHTTP2_ORIGIN = 12;
const NGHTTP2_NV_FLAG_NO_INDEX = 1;
const NGHTTP2_HCAT_HEADERS = 3;
const NGHTTP2_NO_ERROR = 0, NGHTTP2_PROTOCOL_ERROR = 1, NGHTTP2_INTERNAL_ERROR = 2, NGHTTP2_FLOW_CONTROL_ERROR = 3;
const NGHTTP2_STREAM_CLOSED = 5, NGHTTP2_FRAME_SIZE_ERROR = 6, NGHTTP2_REFUSED_STREAM = 7, NGHTTP2_CANCEL = 8;
const NGHTTP2_COMPRESSION_ERROR = 9, NGHTTP2_ENHANCE_YOUR_CALM = 11;
const NGHTTP2_STREAM_STATE_IDLE = 1;
const NGHTTP2_SETTINGS_MAX_CONCURRENT_STREAMS = 3, NGHTTP2_SETTINGS_MAX_HEADER_LIST_SIZE = 6;
const STREAM_OPTION_EMPTY_PAYLOAD = 1, STREAM_OPTION_GET_TRAILERS = 2;
const MAX_MAX_HEADER_LIST_SIZE = 16777215, DEFAULT_MAX_HEADER_LIST_PAIRS = 128;
const kDefaultMaxPings = 10, kDefaultMaxSettings = 10, kDefaultMaxSessionMemory = 10000000;

// settings: IDX_SETTINGS_* (buffer index) -> NGHTTP2_SETTINGS_* id, in HTTP2_SETTINGS(V) order
const IDX_SETTINGS_COUNT = 7, MAX_ADDITIONAL_SETTINGS = 10;
const SETTINGS = [[0, 1, 4096], [1, 2, 1], [4, 3, 0xffffffff], [2, 4, 65535], [3, 5, 16384], [5, 6, 65535], [6, 8, 0]];
// Http2OptionsIndex
const IDX_OPTIONS_PADDING_STRATEGY = 4, IDX_OPTIONS_MAX_HEADER_LIST_PAIRS = 5, IDX_OPTIONS_MAX_OUTSTANDING_PINGS = 6;
const IDX_OPTIONS_MAX_OUTSTANDING_SETTINGS = 7, IDX_OPTIONS_MAX_SESSION_MEMORY = 8, IDX_OPTIONS_FLAGS = 13;

// session flags (kSessionState*) and stream flags (kStreamState*)
const S_IN_SCOPE = 0x1, S_WRITE_SCHEDULED = 0x2, S_CLOSED = 0x4, S_CLOSING = 0x8, S_SENDING = 0x10;
const S_WRITE_IN_PROGRESS = 0x20, S_READING_STOPPED = 0x40, S_RECEIVE_PAUSED = 0x80;
const T_SHUT = 0x1, T_READ_START = 0x2, T_READ_PAUSED = 0x4, T_CLOSED = 0x8, T_DESTROYED = 0x10, T_TRAILERS = 0x20;
// SessionJSFields
const kBitfield = 0, kSessionPriorityListenerCount = 1, kSessionFrameErrorListenerCount = 2;
const kSessionMaxInvalidFrames = 4, kSessionMaxRejectedStreams = 8, kSessionUint8FieldCount = 12;
const kSessionHasRemoteSettingsListeners = 0, kSessionRemoteSettingsIsUpToDate = 1, kSessionHasPingListeners = 2;
const kSessionHasAltsvcListeners = 3;
// sizeof() the C++ objects, for maxSessionMemory accounting (x64 node)
const SIZEOF_SESSION = 1000, SIZEOF_STREAM = 400, SIZEOF_PING = 80, SIZEOF_SETTINGS = 200;
const PROVIDER_HTTP2SESSION = 23, PROVIDER_HTTP2STREAM = 24, PROVIDER_HTTP2PING = 25, PROVIDER_HTTP2SETTINGS = 26;

function makeHttp2Binding(realm, deps) {
  const D = (typeof process !== 'undefined' && process.env && process.env.H2DBG && process.stderr) ? (...a) => process.stderr.write('[h2] ' + a.join(' ') + String.fromCharCode(10)) : () => {};
  const SBS = deps.streamBaseState;
  const kReadBytesOrError = deps.kReadBytesOrError, kArrayBufferOffset = deps.kArrayBufferOffset;
  const kBytesWritten = deps.kBytesWritten, kLastWriteWasAsync = deps.kLastWriteWasAsync;
  const B = () => realm.Buffer || globalThis.Buffer;
  const hrtime = () => Math.round(performance.now() * 1e6);   // uv_hrtime, ns (origin: time origin)
  const setImmediateFn = (fn) => {
    const si = realm.setImmediate || globalThis.setImmediate;   // node's own (the realm's), not the host's
    if (typeof si === 'function') si(fn); else setTimeout(fn, 0);
  };
  let asyncIds = 1 << 20;
  // env->SetImmediate: node's NATIVE immediates, which its check phase runs before the JS ones
  // (CheckImmediate: RunAndClearNativeImmediates, then processImmediate). The session's writes go
  // here, so a request made in this tick is on the wire before a setImmediate() queued after it
  // runs. Hooked into node's own processImmediate (timers binding) when the wiring passes it; a
  // platform task runs them when no JS immediate is due.
  const nativeQ = [];
  let nativeArmed = false;
  function runNatives() {
    if (!nativeQ.length) return;
    const q = nativeQ.splice(0);
    for (const fn of q) {
      try { fn(); } catch (e) { reportUncaught(e); }
      drainTicks();
    }
  }
  const timersB = deps.timers;
  if (timersB && typeof timersB.setupTimers === 'function') {
    const origSetup = timersB.setupTimers;
    timersB.setupTimers = function setupTimers(processImmediate, processTimers) {
      return origSetup.call(this, function processImmediateWithNative() {
        asNative(runNatives);
        return processImmediate.apply(this, arguments);
      }, processTimers);
    };
  }
  // the fallback is a platform task (a MessageChannel message: after the current callback, its
  // ticks and microtasks -- node's check phase -- and ahead of the timers that poll sockets)
  let nativeChannel = null;
  function nativeTask() {
    nativeArmed = false;
    const pending = realm.pending;
    try {
      drainTicks();
      asNative(runNatives);
    } finally { if (pending) pending.n--; }
  }
  function setImmediateNative(fn) {
    nativeQ.push(fn);
    if (nativeArmed) return;
    nativeArmed = true;
    const pending = realm.pending;
    if (pending) pending.n++;
    if (nativeChannel === null && typeof MessageChannel === 'function') {
      nativeChannel = new MessageChannel();
      nativeChannel.port1.onmessage = nativeTask;
      if (nativeChannel.port1.unref) nativeChannel.port1.unref();
    }
    if (nativeChannel) nativeChannel.port2.postMessage(0);
    else (globalThis.__waliosPlatformTimers || globalThis).setTimeout(nativeTask, 0);
  }



  // ---- http2.wasm, on first use ----
  let X = null;
  const u8 = () => new Uint8Array(X.memory.buffer);
  const dv = () => new DataView(X.memory.buffer);
  const sessions = new Map();     // sid -> WeakRef(Http2Session)
  let nextSid = 1;
  const freer = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry(({ s, sid }) => {
    sessions.delete(sid);
    if (X && s) { try { X.h2_session_del(s); } catch (_) {} }
  }) : null;
  function wasm() {
    if (X) return X;
    if (typeof realm.loadWasm !== 'function') {
      const e = new Error('http2 needs http2.wasm (nghttp2), which this realm cannot load');
      e.code = 'ERR_HTTP2_UNSUPPORTED';
      throw e;
    }
    const mod = new WebAssembly.Module(realm.loadWasm('http2.wasm'));
    const wasi = {
      clock_time_get(id, prec, out) {
        const ns = id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6));
        dv().setBigUint64(out, ns, true); return 0;
      },
      clock_res_get(id, out) { dv().setBigUint64(out, 1000n, true); return 0; },
      fd_write(fd, iovs, n, nw) {
        let t = 0; const d = dv();
        for (let i = 0; i < n; i++) t += d.getUint32(iovs + i * 8 + 4, true);
        d.setUint32(nw, t, true); return 0;
      },
      environ_get() { return 0; },
      environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      fd_prestat_get() { return 8; },
      proc_exit(c) { throw new Error('http2.wasm called proc_exit(' + c + ')'); },
    };
    const imports = {};
    for (const i of WebAssembly.Module.imports(mod)) {
      const fn = i.module === 'walios' ? callbacks[i.name] : (wasi[i.name] || (() => 8));
      if (typeof fn !== 'function') throw new Error('http2.wasm: no import ' + i.module + '.' + i.name);
      (imports[i.module] = imports[i.module] || {})[i.name] = fn;
    }
    X = new WebAssembly.Instance(mod, imports).exports;
    if (typeof X._initialize === 'function') X._initialize();
    return X;
  }

  // ---- calls into nghttp2 that call back (mem_recv/mem_send): a JS exception must not unwind wasm ----
  let depth = 0;
  const deferredErrors = [];
  function inWasm(fn) {
    depth++;
    try { return fn(); } finally {
      if (--depth === 0 && deferredErrors.length) {
        const e = deferredErrors.shift();
        deferredErrors.length = 0;
        throw e;   // a process exit (or an uncaught-path failure) surfacing outside wasm
      }
    }
  }
  // node's MakeCallback: an exception is reported as uncaught (process 'uncaughtException') and the
  // C++ caller goes on; `failed` tells it the callback produced no value
  const FAILED = Symbol('failed');
  function reportUncaught(e) {
    D('uncaught', e && e.stack);
    const p = realm.pending;
    if (p && typeof p.onError === 'function') p.onError(e);
    else throw e;
  }
  // InternalCallbackScope: a callback reached from the event loop (a socket read, a write completing,
  // a native immediate) is the outermost scope, and node runs the nextTick queue when it returns --
  // so a 'stream' event queued by one frame's callback fires before the next frame is processed.
  // One reached from JS (a JSStream read, a binding call) is nested and leaves the ticks alone.
  let outerScope = false, cbDepth = 0;
  function asNative(fn) {
    const prev = outerScope;
    outerScope = true;
    try { return fn(); } finally { outerScope = prev; }
  }
  // node's processTicksAndRejections, captured from the task_queue binding (setTickCallback)
  let tickCallback = null, tickInfo = null;
  const tq = deps.taskQueue;
  if (tq && typeof tq.setTickCallback === 'function') {
    tickInfo = tq.tickInfo;
    const origSet = tq.setTickCallback;
    tq.setTickCallback = function setTickCallback(fn) { tickCallback = fn; return origSet.apply(this, arguments); };
  }
  function drainTicks() {
    if (!tickCallback || !tickInfo || !(tickInfo[0] || tickInfo[1])) return;
    try { tickCallback(); } catch (e) {
      if (depth === 0) throw e;
      try { reportUncaught(e); } catch (e2) { deferredErrors.push(e2); }
    }
  }

  function makeCallback(obj, fn, args) {
    if (typeof fn !== 'function') return undefined;
    let r;
    cbDepth++;
    try { r = fn.apply(obj, args); } catch (e) {
      cbDepth--;
      if (depth === 0) throw e;
      try { reportUncaught(e); } catch (e2) { deferredErrors.push(e2); }
      if (outerScope && cbDepth === 0) drainTicks();
      return FAILED;
    }
    cbDepth--;
    if (outerScope && cbDepth === 0) drainTicks();
    return r;
  }


  // ---- strings and buffers ----
  function latin1(p, n) {
    const a = u8();
    if (n < 1024) return String.fromCharCode.apply(null, a.subarray(p, p + n));
    let s = '';
    for (let o = 0; o < n; o += 4096) s += String.fromCharCode.apply(null, a.subarray(p + o, p + Math.min(n, o + 4096)));
    return s;
  }
  function bufCopy(p, n) {
    const ab = new ArrayBuffer(n);
    new Uint8Array(ab).set(u8().subarray(p, p + n));
    return B().from(ab);
  }
  function viewBytes(x) {
    if (x instanceof Uint8Array) return x;
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    if (x instanceof ArrayBuffer) return new Uint8Array(x);
    return new Uint8Array(B().from(String(x)));
  }
  // Allocations for one call: freed when fn returns
  function scope(fn) {
    const ptrs = [];
    const s = {
      alloc(n) { const p = X.h2_alloc(n > 0 ? n : 1); ptrs.push(p); return p; },
      put(bytes) { const p = s.alloc(bytes.length); if (bytes.length) u8().set(bytes, p); return p; },
    };
    try { return fn(s); } finally { for (const p of ptrs) X.h2_free(p); }
  }
  // NgHeaders(env, [string, count]): "name\0value\0<flag>" * count, one byte per char
  function headersNv(s, headers) {
    const str = String(headers[0]);
    let count = headers[1] >>> 0;
    const len = str.length;
    if (count === 0) return { p: 0, n: 0 };
    const nva = s.alloc(count * 20 + len + 1);
    const base = nva + count * 20;
    const a = u8();
    for (let i = 0; i < len; i++) a[base + i] = str.charCodeAt(i) & 0xff;
    a[base + len] = 0;
    const d = dv();
    let n = 0, p = 0;
    const strlen = (q) => { let e = q; while (e < len && a[base + e] !== 0) e++; return e - q; };
    for (; p < len; n++) {
      if (n >= count) {
        // node: a malformed list sends one empty header (nghttp2 rejects it)
        a[base] = 0;
        d.setUint32(nva, base, true); d.setUint32(nva + 4, base, true);
        d.setUint32(nva + 8, 1, true); d.setUint32(nva + 12, 1, true); d.setUint8(nva + 16, 0);
        return { p: nva, n: 1 };
      }
      const o = nva + n * 20;
      const nl = strlen(p);
      d.setUint32(o, base + p, true); d.setUint32(o + 8, nl, true);
      p += nl + 1;
      const vl = strlen(p);
      d.setUint32(o + 4, base + p, true); d.setUint32(o + 12, vl, true);
      p += vl + 1;
      d.setUint8(o + 16, a[base + p]);
      p++;
    }
    return { p: nva, n: Math.min(n, count) };
  }
  function prioritySpec(s, parent, weight, exclusive) {
    const p = s.alloc(12);
    const d = dv();
    d.setInt32(p, Number(parent) | 0, true); d.setInt32(p + 4, Number(weight) | 0, true);
    d.setUint8(p + 8, exclusive === true ? 1 : 0); d.setUint8(p + 9, 0); d.setUint16(p + 10, 0, true);
    return p;
  }

  // ---- the binding's state buffers (Http2State) ----
  const sessionState = new Float64Array(9);
  const streamState = new Float64Array(6);
  const streamStats = new Float64Array(6);
  const sessionStats = new Float64Array(9);
  const optionsBuffer = new Uint32Array(IDX_OPTIONS_FLAGS + 1);
  const settingsBuffer = new Uint32Array(IDX_SETTINGS_COUNT + 1 + 1 + 2 * MAX_ADDITIONAL_SETTINGS);

  // the JS callbacks (SetCallbackFunctions)
  const js = {};

  // perf_hooks: node's HasHttp2Observer + PerformanceEntry::Notify
  const perf = deps.performance || null;
  let observerCallback = null;
  if (perf && typeof perf.setupObservers === 'function') {
    const orig = perf.setupObservers;
    perf.setupObservers = function setupObservers(cb) { observerCallback = cb; return orig.apply(this, arguments); };
  }
  const HTTP2_OBSERVER = perf && perf.constants ? perf.constants.NODE_PERFORMANCE_ENTRY_TYPE_HTTP2 : 1;
  const hasHttp2Observer = () => !!(perf && perf.observerCounts && perf.observerCounts[HTTP2_OBSERVER] && observerCallback);
  function notify(name, start, details) {
    const startMs = start / 1e6, duration = performance.now() - startMs;
    setImmediateFn(() => { if (hasHttp2Observer()) observerCallback(name, 'http2', startMs, duration, details); });
  }

  // ---- Http2Settings ----
  function settingsInit() {
    const buf = settingsBuffer, flags = buf[IDX_SETTINGS_COUNT], entries = [];
    for (const [idx, id] of SETTINGS) if (flags & (1 << idx)) entries.push([id, buf[idx]]);
    const numAdd = buf[IDX_SETTINGS_COUNT + 1];
    for (let i = 0; i < numAdd; i++) entries.push([buf[IDX_SETTINGS_COUNT + 2 + i * 2] | 0, buf[IDX_SETTINGS_COUNT + 3 + i * 2]]);
    return entries;
  }
  function settingsCheck(id, v) {     // nghttp2_iv_check
    switch (id) {
      case 2: case 8: case 9: return v <= 1;
      case 4: return v <= 2147483647;
      case 5: return v >= 16384 && v <= 16777215;
      default: return true;
    }
  }
  function packSettings(entries) {
    for (const [id, v] of entries) if (!settingsCheck(id, v)) return undefined;
    const out = B().alloc(entries.length * 6);
    entries.forEach(([id, v], i) => { out.writeUInt16BE(id & 0xffff, i * 6); out.writeUInt32BE(v >>> 0, i * 6 + 2); });
    return out;
  }
  function writeEntries(s, entries) {
    const p = s.alloc(entries.length * 8), d = dv();
    entries.forEach(([id, v], i) => { d.setInt32(p + i * 8, id, true); d.setUint32(p + i * 8 + 4, v >>> 0, true); });
    return p;
  }
  class Http2Settings {
    constructor(session, callback, startTime) {
      this._session = session; this._callback = callback; this._start = startTime;
      this._entries = settingsInit();
      this._asyncId = ++asyncIds;
    }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return PROVIDER_HTTP2SETTINGS; }
    send() {
      const session = this._session;
      withScope(session, () => {
        session.updateLocalCustomSettings(this._entries);
        scope((s) => X.nghttp2_submit_settings(session._ng, 0, writeEntries(s, this._entries), this._entries.length));
      });
    }
    done(ack) {
      const duration = (hrtime() - this._start) / 1e6;
      makeCallback(this, this._callback, [ack, duration]);
    }
  }
  function settingsUpdate(session, local) {
    const buf = settingsBuffer, ng = session._ng;
    const get = local ? X.nghttp2_session_get_local_settings : X.nghttp2_session_get_remote_settings;
    for (const [idx, id] of SETTINGS) buf[idx] = get(ng, id) >>> 0;
    const custom = local ? session._localCustom : session._remoteCustom;
    let count = 0;
    const imax = Math.min(custom.length, MAX_ADDITIONAL_SETTINGS);
    for (let i = 0; i < imax; i++) {
      if (!(custom[i][0] & ~0xffff)) {
        const settingsId = custom[i][0] & 0xffff;
        let j = 0;
        while (j < count) {
          if ((buf[IDX_SETTINGS_COUNT + 1 + j * 2 + 1] & 0xffff) === settingsId) {
            buf[IDX_SETTINGS_COUNT + 1 + j * 2 + 1] = settingsId;
            buf[IDX_SETTINGS_COUNT + 1 + j * 2 + 2] = custom[i][1];
            break;
          }
          j++;
        }
        if (j === count && count < MAX_ADDITIONAL_SETTINGS) {
          buf[IDX_SETTINGS_COUNT + 1 + count * 2 + 1] = settingsId;
          buf[IDX_SETTINGS_COUNT + 1 + count * 2 + 2] = custom[i][1];
          count++;
        }
      }
    }
    buf[IDX_SETTINGS_COUNT + 1] = count;
  }

  // ---- Http2Ping ----
  class Http2Ping {
    constructor(session, callback) {
      this._session = session; this._callback = callback; this._start = hrtime(); this._asyncId = ++asyncIds;
    }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return PROVIDER_HTTP2PING; }
    send(payload) {
      const session = this._session;
      let data = payload;
      if (!data) { data = new Uint8Array(8); new DataView(data.buffer).setBigUint64(0, BigInt(this._start), true); }
      withScope(session, () => scope((s) => X.nghttp2_submit_ping(session._ng, 0, s.put(data))));
    }
    done(ack, payload) {
      const ns = hrtime() - this._start;
      if (this._session) this._session._stats.ping_rtt = ns;
      makeCallback(this, this._callback, [ack, ns / 1e6, payload === undefined ? undefined : payload]);
    }
    detach() { this._session = null; }
  }

  // ---- Http2Scope: batch the writes of everything done inside, then schedule one send ----
  function withScope(session, fn) {
    if (!session || (session._flags & (S_IN_SCOPE | S_WRITE_SCHEDULED))) return fn();
    session._flags |= S_IN_SCOPE;
    try { return fn(); } finally {
      session._flags &= ~S_IN_SCOPE;
      if (!(session._flags & S_WRITE_SCHEDULED)) session.maybeScheduleWrite();
    }
  }

  // a WriteWrap / ShutdownWrap finishing (ReportWritesToJSStreamListener)
  function reqDone(req, status, handle) {
    if (!req || req._h2done) return;
    req._h2done = true;
    makeCallback(req, req.oncomplete, [status, handle, undefined]);
  }

  // ======================================================================================
  class Http2Session {
    constructor(type) {
      wasm();
      if (!new.target) throw new TypeError("Class constructor Http2Session cannot be invoked without 'new'");
      type = Number(type) | 0;
      this._type = type;
      this._sid = nextSid++;
      this._asyncId = ++asyncIds;
      this._flags = 0;
      this._stats = { start_time: hrtime(), end_time: 0, ping_rtt: 0, data_sent: 0, data_received: 0, frame_count: 0,
        frame_sent: 0, stream_count: 0, max_concurrent_streams: 0, stream_average_duration: 0, session_type: type };
      // Http2Options: the JS-side half (the nghttp2 half is h2_session_new)
      const ob = optionsBuffer, of = ob[IDX_OPTIONS_FLAGS];
      this._maxSessionMemory = of & (1 << IDX_OPTIONS_MAX_SESSION_MEMORY) ? ob[IDX_OPTIONS_MAX_SESSION_MEMORY] * 1000000 : kDefaultMaxSessionMemory;
      const maxHeaderPairs = of & (1 << IDX_OPTIONS_MAX_HEADER_LIST_PAIRS) ? ob[IDX_OPTIONS_MAX_HEADER_LIST_PAIRS] : DEFAULT_MAX_HEADER_LIST_PAIRS;
      this._maxHeaderPairs = type === 0 ? Math.max(maxHeaderPairs, 4) : Math.max(maxHeaderPairs, 1);
      this._maxOutstandingPings = of & (1 << IDX_OPTIONS_MAX_OUTSTANDING_PINGS) ? ob[IDX_OPTIONS_MAX_OUTSTANDING_PINGS] : kDefaultMaxPings;
      this._maxOutstandingSettings = of & (1 << IDX_OPTIONS_MAX_OUTSTANDING_SETTINGS) ? ob[IDX_OPTIONS_MAX_OUTSTANDING_SETTINGS] : kDefaultMaxSettings;
      this._padding = of & (1 << IDX_OPTIONS_PADDING_STRATEGY) ? ob[IDX_OPTIONS_PADDING_STRATEGY] : 0;
      this._localCustom = [];
      this._remoteCustom = [];
      this._fetchAllowedRemoteCustomSettings();
      const s = scope((sc) => {
        const p = sc.alloc(ob.length * 4);
        new Uint32Array(X.memory.buffer, p, ob.length).set(ob);
        return X.h2_session_new(this._sid, type, p, this._padding);
      });
      if (!s) throw new Error('nghttp2 session creation failed');
      this._s = s;
      this._ng = X.h2_ng(s);
      sessions.set(this._sid, typeof WeakRef === 'function' ? new WeakRef(this) : { deref: () => this });
      if (freer) freer.register(this, { s, sid: this._sid }, this);
      this._streams = new Map();
      this._memory = 0;          // current_session_memory_
      this._outgoing = [];       // outgoing_buffers_: { buf, req, stream }
      this._outgoingLength = 0;
      this._outgoingStorage = 0; // bytes of frames copied out of nghttp2 (outgoing_storage_)
      this._pendingRst = [];
      this._pings = [];
      this._settings = [];
      this._chunksSent = 0;
      this._rejectedStreams = 0;
      this._invalidFrames = 0;
      this._customRecvError = null;
      this._buf = null;          // stream_buf_ (the received bytes not yet consumed)
      this._bufOff = 0;
      this._stream = null;       // the underlying StreamBase handle
      this._gracefulClose = false;
      this._goawayInitiated = false;
      this._internalGoawaySent = false;
      const fields = new Uint8Array(new ArrayBuffer(kSessionUint8FieldCount));
      const fdv = new DataView(fields.buffer);
      fdv.setUint32(kSessionMaxInvalidFrames, 1000, true);
      fdv.setUint32(kSessionMaxRejectedStreams, 100, true);
      this._fieldsView = fdv;
      this.fields = fields;
    }
    _fetchAllowedRemoteCustomSettings() {
      const buf = settingsBuffer, n = buf[IDX_SETTINGS_COUNT + 1];
      for (let i = 0; i < n; i++) this._remoteCustom.push([(buf[IDX_SETTINGS_COUNT + 2 + i * 2] & 0xffff) | (1 << 16), 0]);
    }
    get _maxInvalidFrames() { return this._fieldsView.getUint32(kSessionMaxInvalidFrames, true); }
    get _maxRejectedStreams() { return this._fieldsView.getUint32(kSessionMaxRejectedStreams, true); }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return PROVIDER_HTTP2SESSION; }
    asyncReset() {}

    // ---- memory (NgLibMemoryManager + node's own accounting) ----
    _currentMemory() { return this._memory + SIZEOF_SESSION + (this._s && this._ng ? X.h2_mem(this._s) : 0) + this._outgoingStorage; }
    _hasMemory(n) { return this._currentMemory() + n <= this._maxSessionMemory; }
    _incMem(n) { this._memory += n; }
    _decMem(n) { this._memory -= n; if (this._memory < 0) this._memory = 0; }

    get _destroyed() { return !!(this._flags & S_CLOSED) || !this._s; }

    // ---- streams ----
    findStream(id) { return this._streams.get(id) || null; }
    canAddStream() {
      const max = X.nghttp2_session_get_local_settings(this._ng, NGHTTP2_SETTINGS_MAX_CONCURRENT_STREAMS) >>> 0;
      return this._streams.size < max && this._hasMemory(SIZEOF_STREAM);
    }
    addStream(stream) {
      this._stats.stream_count++;
      this._streams.set(stream._id, stream);
      if (this._streams.size > this._stats.max_concurrent_streams) this._stats.max_concurrent_streams = this._streams.size;
      this._incMem(SIZEOF_STREAM);
    }
    removeStream(id) {
      const stream = this.findStream(id);
      if (stream) {
        this._streams.delete(id);
        if (stream._curHeadersLength > 0) { this._decMem(stream._curHeadersLength); stream._curHeadersLength = 0; }
        if (stream._retainedHeadersLength > 0) { this._decMem(stream._retainedHeadersLength); stream._retainedHeadersLength = 0; }
        this._decMem(SIZEOF_STREAM);
      }
      return stream;
    }
    hasWritesOnSocketForStream(stream) {
      for (const w of this._outgoing) if (w.req && w.stream === stream) return true;
      return false;
    }

    // ---- the socket: PushStreamListener / RemoveStreamListener ----
    consume(handle) {
      if (!handle || typeof handle !== 'object') throw new TypeError('consume: not a stream handle');
      this._attach(handle);
    }
    _attach(stream) {
      this._stream = stream;
      const desc = Object.getOwnPropertyDescriptor(stream, 'onread');
      let shadow = desc && 'value' in desc ? desc.value : (desc && desc.get ? desc.get.call(stream) : undefined);
      const self = this;
      // reads from a JSStream come from JS (nested); from tls-wrap.js they arrive inside its
      // ClearOut cycle, where draining ticks would re-enter it -- both stay nested here
      const pt = typeof stream.getProviderType === 'function' ? stream.getProviderType() : 0;
      const fromJS = pt === 27 || pt === 39;   // JSSTREAM, TLSWRAP
      const h2Onread = function onHttp2UnderlyingRead(buf) {
        if (!fromJS && !outerScope) return asNative(() => h2Onread.call(this, buf));
        const n = SBS[kReadBytesOrError];
        if (n > 0) {
          const off = SBS[kArrayBufferOffset] || 0;
          const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf, off, n) : viewBytes(buf).subarray(off, off + n);
          self.onStreamRead(n, bytes);
        } else self.onStreamRead(n, null);
      };
      Object.defineProperty(stream, 'onread', {
        configurable: true, enumerable: true,
        get() { return h2Onread; },
        set(v) { shadow = v; },
      });
      this._shadowOnread = () => shadow;
    }
    _detach() {
      const stream = this._stream;
      if (!stream || !this._shadowOnread) return;
      const v = this._shadowOnread();
      this._shadowOnread = null;
      delete stream.onread;
      stream.onread = v;
      this._stream = null;
    }
    // PassReadErrorToPreviousListener
    _passReadError(nread) {
      const prev = this._shadowOnread ? this._shadowOnread() : null;
      SBS[kReadBytesOrError] = nread;
      SBS[kArrayBufferOffset] = 0;
      if (typeof prev === 'function') prev.call(this._stream, undefined);
    }

    onStreamRead(nread, bytes) {
      D('read', this._type, nread);
      withScope(this, () => {
        if (nread <= 0) {
          if (nread < 0) this._passReadError(nread);
          return;
        }
        this._stats.data_received += nread;
        if (this._bufOff === 0 || !this._buf) {
          this._buf = new Uint8Array(bytes);   // its own ArrayBuffer: stream reads are views of it
        } else {
          const pending = this._buf.length - this._bufOff;
          const nb = new Uint8Array(pending + nread);
          nb.set(this._buf.subarray(this._bufOff));
          nb.set(bytes, pending);
          this._decMem(this._buf.length);
          this._buf = nb;
          this._bufOff = 0;
          nread = nb.length;
        }
        this._incMem(nread);
        this.consumeHTTP2Data();
        this.maybeStopReading();
      });
    }
    // node's Receive(): data the socket had read before the session took it
    receive(buf) {
      const bytes = viewBytes(buf);
      if (!bytes.length) return;
      this.onStreamRead(bytes.length, bytes);
    }
    consumeHTTP2Data() {
      if (!this._buf) return;
      const readLen = this._buf.length - this._bufOff;
      this._flags &= ~S_RECEIVE_PAUSED;
      this._customRecvError = null;
      const inBase = this._bufOff;
      let ret;
      const p = X.h2_alloc(readLen || 1);
      try {
        u8().set(this._buf.subarray(inBase), p);
        this._inPtr = p; this._inBase = inBase; this._inLen = readLen;
        ret = inWasm(() => X.nghttp2_session_mem_recv(this._ng, p, readLen));
      } finally { this._inPtr = 0; X.h2_free(p); }
      let paused = false;
      if (this._flags & S_RECEIVE_PAUSED) {
        this._bufOff += ret;
        paused = true;
      }
      if (!paused) {
        if (this._buf) this._decMem(this._buf.length);
        this._bufOff = 0;
        this._buf = null;
        if (ret >= 0 && !this._destroyed) this.sendPendingData();
      }
      if (ret < 0) {
        makeCallback(this, js.error, [ret, this._customRecvError !== null ? this._customRecvError : null]);
      }
    }

    // ---- writing ----
    maybeScheduleWrite() {
      D('sched', this._type);
      if (!this._s || this._destroyed) return;   // SendPendingData would do nothing
      if (X.nghttp2_session_want_write(this._ng)) {
        this._flags |= S_WRITE_SCHEDULED;
        setImmediateNative(() => {
          if (!this._s || !(this._flags & S_WRITE_SCHEDULED)) return;
          this.sendPendingData();
        });
      }
    }
    maybeStopReading() {
      if (this._flags & (S_READING_STOPPED | S_CLOSING)) return;
      const wantRead = X.nghttp2_session_want_read(this._ng);
      if (wantRead === 0 || (this._flags & S_WRITE_IN_PROGRESS)) {
        this._flags |= S_READING_STOPPED;
        if (this._stream && typeof this._stream.readStop === 'function') this._stream.readStop();
      }
    }
    _pushOutgoing(w) { this._outgoingLength += w.buf.length; this._outgoing.push(w); }
    _copyIntoOutgoing(p, n) {
      const b = u8().slice(p, p + n);
      this._outgoingStorage += n;
      this._pushOutgoing({ buf: b, req: null, stream: null });
    }
    clearOutgoing(status) {
      this._flags &= ~S_SENDING;
      if (this._outgoing.length) {
        this._outgoingStorage = 0;
        this._outgoingLength = 0;
        const cur = this._outgoing;
        this._outgoing = [];
        for (const w of cur) if (w.req) reqDone(w.req, 0, w.stream);
      }
      if (this._pendingRst.length) {
        const cur = this._pendingRst;
        this._pendingRst = [];
        this.sendPendingData();
        for (const id of cur) {
          const stream = this.findStream(id);
          if (stream) stream.flushRstStream();
        }
      }
    }
    sendPendingData() {
      D('send', this._type, this._flags);
      if (this._destroyed) return 0;
      this._flags &= ~S_WRITE_SCHEDULED;
      if (this._flags & S_SENDING) return 1;
      this._flags |= S_SENDING;
      inWasm(() => scope((s) => {
        const pp = s.alloc(4);
        for (;;) {
          const n = X.nghttp2_session_mem_send(this._ng, pp);
          if (n <= 0) break;
          this._copyIntoOutgoing(dv().getUint32(pp, true), n);
        }
      }));
      if (!this._stream) { this.clearOutgoing(UV_ECANCELED); return 0; }
      const count = this._outgoing.length;
      if (count === 0) { this.clearOutgoing(0); return 0; }
      let total = 0;
      for (const w of this._outgoing) total += w.buf.length;
      this._stats.data_sent += total;
      this._chunksSent++;
      this._flags |= S_WRITE_IN_PROGRESS;
      const res = this._writeUnderlying(this._outgoing.map((w) => w.buf), total);
      if (!res.async) {
        this._flags &= ~S_WRITE_IN_PROGRESS;
        this.clearOutgoing(res.err);
        this.maybeNotifyGracefulCloseComplete();
      }
      this.maybeStopReading();
      if (this._internalGoawaySent) {
        this._internalGoawaySent = false;
        if (!(this._flags & S_CLOSING) && !this._destroyed) makeCallback(this, js.error, [NGHTTP2_ERR_PROTO]);
      }
      return 0;
    }
    // StreamBase::Write on the socket's handle
    // (one uv_buf_t per frame piece, as node writes them: a JSStream peer sees each as a chunk;
    // tcp_wrap/pipe_wrap here take one buffer)
    _writeUnderlying(bufs, total) {
      const stream = this._stream;
      const self = this;
      const ptw = typeof stream.getProviderType === 'function' ? stream.getProviderType() : 0;
      const native = ptw !== 27 && ptw !== 39;   // not JSSTREAM / TLSWRAP (see _attach)
      const req = { handle: stream, oncomplete(status) { if (native) asNative(() => self.onStreamAfterWrite(status)); else self.onStreamAfterWrite(status); } };
      let err;
      try {
        const pt = typeof stream.getProviderType === 'function' ? stream.getProviderType() : 0;
        if (bufs.length > 1 && typeof stream.writev === 'function' && pt !== 34 && pt !== 25) {
          err = stream.writev(req, bufs.map((b) => B().from(b.buffer, b.byteOffset, b.length)), true);
        } else {
          let all = bufs[0];
          if (bufs.length > 1) {
            all = new Uint8Array(total);
            let off = 0;
            for (const b of bufs) { all.set(b, off); off += b.length; }
          }
          err = stream.writeBuffer(req, B().from(all.buffer, all.byteOffset, all.length));
        }
      } catch (e) { err = UV_EPIPE; }
      err = err | 0;
      const async = err === 0 && SBS[kLastWriteWasAsync] === 1;
      return { async, err };
    }
    onStreamAfterWrite(status) {
      this.maybeNotifyGracefulCloseComplete();
      this._flags &= ~S_WRITE_IN_PROGRESS;
      this.clearOutgoing(status);
      if ((this._flags & S_READING_STOPPED) && !(this._flags & S_WRITE_IN_PROGRESS) && this._s && X.nghttp2_session_want_read(this._ng)) {
        this._flags &= ~S_READING_STOPPED;
        if (this._stream) this._stream.readStart();
      }
      if (this._destroyed) {
        makeCallback(this, this.ondone, []);
        if (this._stream) { this._flags &= ~S_READING_STOPPED; this._stream.readStart(); }
        return;
      }
      if (this._bufOff > 0) this.consumeHTTP2Data();
      if (!(this._flags & S_WRITE_SCHEDULED) && !this._destroyed) this.maybeScheduleWrite();
    }
    maybeNotifyGracefulCloseComplete() {
      if (!this._gracefulClose || !this._s) return;
      D('graceful?', this._type, X.nghttp2_session_want_write(this._ng), X.nghttp2_session_want_read(this._ng));
      if (X.nghttp2_session_want_write(this._ng) === 0 && X.nghttp2_session_want_read(this._ng) === 0) {
        makeCallback(this, this.ongracefulclosecomplete, []);
      }
    }

    // ---- close ----
    close(code, socketClosed) {
      D('close', this._type, code, socketClosed);
      if (this._flags & S_CLOSING) return;
      this._flags |= S_CLOSING;
      if (this._stream) {
        this._flags |= S_READING_STOPPED;
        if (typeof this._stream.readStop === 'function') this._stream.readStop();
      }
      if (!socketClosed) {
        X.nghttp2_session_terminate_session(this._ng, code >>> 0);
        this.sendPendingData();
      } else if (this._stream) {
        this._detach();
      }
      this._flags |= S_CLOSED;
      if (!(this._flags & S_WRITE_IN_PROGRESS) || !this._stream) {
        makeCallback(this, this.ondone, []);
        if (this._stream) { this._flags &= ~S_READING_STOPPED; this._stream.readStart(); }
      }
      let ping;
      while ((ping = this.popPing())) {
        const p = ping;
        p.detach();
        setImmediateNative(() => p.done(false));
      }
      this._stats.end_time = hrtime();
      this.emitStatistics();
    }
    emitStatistics() {
      if (!hasHttp2Observer()) return;
      const st = this._stats;
      notify('Http2Session', st.start_time, {
        bytesWritten: st.data_sent, bytesRead: st.data_received, framesReceived: st.frame_count,
        framesSent: st.frame_sent, maxConcurrentStreams: st.max_concurrent_streams, pingRTT: st.ping_rtt,
        streamAverageDuration: st.stream_average_duration, streamCount: st.stream_count,
        type: st.session_type === 0 ? 'server' : 'client',
      });
    }

    // ---- pings and settings ----
    popPing() {
      const p = this._pings.shift();
      if (p) this._decMem(SIZEOF_PING);
      return p || null;
    }
    addPing(payload, callback) {
      const ping = new Http2Ping(this, callback);
      if (this._pings.length === this._maxOutstandingPings) { ping.done(false); return false; }
      this._incMem(SIZEOF_PING);
      ping.send(payload);
      this._pings.push(ping);
      return true;
    }
    popSettings() {
      const s = this._settings.shift();
      if (s) this._decMem(SIZEOF_SETTINGS);
      return s || null;
    }
    addSettings(callback) {
      const settings = new Http2Settings(this, callback, 0);
      if (this._settings.length === this._maxOutstandingSettings) { settings.done(false); return false; }
      this._incMem(SIZEOF_SETTINGS);
      settings.send();
      this._settings.push(settings);
      return true;
    }
    updateLocalCustomSettings(entries) {
      const local = this._localCustom;
      for (const [id, v] of entries) {
        if (id >= IDX_SETTINGS_COUNT) {
          let j = 0;
          while (j < local.length) { if (local[j][0] === id) { local[j][1] = v; break; } j++; }
          if (j === local.length && local.length < MAX_ADDITIONAL_SETTINGS) local.push([id, v]);
        }
      }
    }

    // ---- nghttp2 callbacks ----
    onBeginHeaders(id, cat) {
      D('begin', this._type, id, this._currentMemory(), this._maxSessionMemory);
      const stream = this.findStream(id);
      if (!stream) {
        if (!this.canAddStream() || Http2Stream_New(this, id, cat) === null) {
          if (this._rejectedStreams++ > this._maxRejectedStreams) return NGHTTP2_ERR_CALLBACK_FAILURE;
          X.nghttp2_submit_rst_stream(this._ng, 0, id, NGHTTP2_ENHANCE_YOUR_CALM);
          return NGHTTP2_ERR_TEMPORAL_CALLBACK_FAILURE;
        }
        this._rejectedStreams = 0;
      } else if (!stream._isDestroyed) {
        stream.startHeaders(cat);
      }
      return 0;
    }
    onHeader(id, np, nl, vp, vl, flags) {
      const stream = this.findStream(id);
      if (!stream) return NGHTTP2_ERR_TEMPORAL_CALLBACK_FAILURE;
      if (!stream._isDestroyed && !stream.addHeader(np, nl, vp, vl, flags)) {
        stream.submitRstStream(NGHTTP2_ENHANCE_YOUR_CALM);
        return NGHTTP2_ERR_TEMPORAL_CALLBACK_FAILURE;
      }
      return 0;
    }
    onFrameReceive(frame, type, id, flags, length) {
      this._stats.frame_count++;
      switch (type) {
        case NGHTTP2_DATA: return this.handleDataFrame(id, flags, length);
        case NGHTTP2_PUSH_PROMISE:
        case NGHTTP2_HEADERS: this.handleHeadersFrame(id, flags); break;
        case NGHTTP2_SETTINGS: this.handleSettingsFrame(frame, flags); break;
        case NGHTTP2_PRIORITY: this.handlePriorityFrame(frame, id); break;
        case NGHTTP2_GOAWAY: this.handleGoawayFrame(frame); break;
        case NGHTTP2_PING: this.handlePingFrame(frame, flags); break;
        case NGHTTP2_ALTSVC: this.handleAltSvcFrame(frame, id); break;
        case NGHTTP2_ORIGIN: this.handleOriginFrame(frame); break;
        default: break;
      }
      return 0;
    }
    _frameInfo(frame) {
      return scope((s) => {
        const p = s.alloc(16);
        X.h2_frame_info(frame, p);
        const d = dv();
        return [d.getUint32(p, true), d.getUint32(p + 4, true), d.getUint32(p + 8, true), d.getUint32(p + 12, true)];
      });
    }
    onInvalidFrame(code) {
      if (this._invalidFrames++ > this._maxInvalidFrames) {
        this._customRecvError = 'ERR_HTTP2_TOO_MANY_INVALID_FRAMES';
        return 1;
      }
      if (code < NGHTTP2_ERR_FATAL || code === NGHTTP2_ERR_STREAM_CLOSED || code === NGHTTP2_ERR_FLOW_CONTROL || code === NGHTTP2_ERR_PROTO) {
        makeCallback(this, js.error, [code]);
      }
      return 0;
    }
    decrefHeaders(id) {
      const stream = this.findStream(id);
      if (stream && !stream._isDestroyed && stream._headers.length > 0) {
        stream._headers = [];
        this._decMem(stream._curHeadersLength);
        stream._curHeadersLength = 0;
      }
    }
    onFrameNotSent(frame, type, id, err) {
      if (err === NGHTTP2_ERR_SESSION_CLOSING || err === NGHTTP2_ERR_STREAM_CLOSED || err === NGHTTP2_ERR_STREAM_CLOSING) {
        this.decrefHeaders(id);
        if (type !== NGHTTP2_GOAWAY) return 0;
      }
      makeCallback(this, js.frame_error, [id, type, translateError(err)]);
      return 0;
    }
    onFrameSent(type) {
      this._stats.frame_sent++;
      if (type === NGHTTP2_GOAWAY && !(this._flags & S_CLOSING) && !this._destroyed && !this._gracefulClose && !this._goawayInitiated) {
        this._internalGoawaySent = true;
      }
      return 0;
    }
    onStreamClose(id, code) {
      D('streamclose', this._type, id, code);
      const stream = this.findStream(id);
      if (!stream || stream._isDestroyed) return 0;
      stream.close(code);
      const answer = makeCallback(stream, js.stream_close, [code >>> 0]);
      if (answer === FAILED || answer === false) stream.destroy();
      return 0;
    }
    onDataChunkReceived(flags, id, data, len) {
      if (len === 0) return 0;
      X.nghttp2_session_consume_connection(this._ng, len);
      const stream = this.findStream(id);
      if (!stream || stream._isDestroyed) return 0;
      stream._stats.received_bytes += len;
      // the data is a view of the chunk this session received (stream_buf_ab_), as in C++
      let ab, offset;
      if (this._inPtr && data >= this._inPtr && data + len <= this._inPtr + this._inLen) {
        ab = this._buf.buffer;
        offset = this._buf.byteOffset + this._inBase + (data - this._inPtr);
      } else {
        const c = new Uint8Array(len);
        c.set(u8().subarray(data, data + len));
        ab = c.buffer; offset = 0;
      }
      stream.emitRead(len, ab, offset);
      if (stream._isReading) X.nghttp2_session_consume_stream(this._ng, id, len);
      else stream._inboundConsumedWhilePaused += len;
      if (this._outgoingLength > 4096 || stream._availOut > 4096) this.sendPendingData();
      if (this._flags & S_WRITE_IN_PROGRESS) {
        this._flags |= S_RECEIVE_PAUSED;
        return NGHTTP2_ERR_PAUSE;
      }
      return 0;
    }
    onNghttpError(code) {
      makeCallback(this, js.error, [NGHTTP2_ERR_PROTO]);
      return 0;
    }
    onSendData(id, hd, length, padlen) {
      const stream = this.findStream(id);
      if (!stream) return 0;
      this._copyIntoOutgoing(hd, 9);
      if (padlen > 0) {
        this._outgoingStorage += 1;
        this._pushOutgoing({ buf: Uint8Array.of(padlen - 1), req: null, stream: null });
      }
      const q = stream._queue;
      while (length > 0) {
        const w = q[0];
        if (w.buf.length <= length) {
          length -= w.buf.length;
          this._pushOutgoing(w);
          q.shift();
          continue;
        }
        this._pushOutgoing({ buf: w.buf.subarray(0, length), req: null, stream: null });
        w.buf = w.buf.subarray(length);
        break;
      }
      if (padlen > 0) this._pushOutgoing({ buf: new Uint8Array(padlen - 1), req: null, stream: null });
      return 0;
    }
    // Http2Stream::Provider::Stream::OnRead
    onRead(id, length, flagsPtr) {
      const stream = this.findStream(id);
      if (!stream) return 0;
      if (stream._stats.first_byte_sent === 0) stream._stats.first_byte_sent = hrtime();
      let amount = 0;
      const q = stream._queue;
      while (q.length && q[0].buf.length === 0) {
        const finished = q.shift();
        if (finished.req) reqDone(finished.req, 0, stream);
      }
      if (q.length) {
        amount = Math.min(stream._availOut, length);
        if (amount > 0) {
          dv().setUint32(flagsPtr, dv().getUint32(flagsPtr, true) | NGHTTP2_DATA_FLAG_NO_COPY, true);
          stream.decrementAvailableOutboundLength(amount);
        }
      }
      if (amount === 0 && stream._isWritable) {
        // EmitWantsWrite: nothing listens for it here
        if (stream._availOut > 0 || !stream._isWritable) return this.onRead(id, length, flagsPtr);
        return NGHTTP2_ERR_DEFERRED;
      }
      if (stream._availOut === 0 && !stream._isWritable) {
        let f = dv().getUint32(flagsPtr, true) | NGHTTP2_DATA_FLAG_EOF;
        if (stream._flags & T_TRAILERS) {
          f |= NGHTTP2_DATA_FLAG_NO_END_STREAM;
          dv().setUint32(flagsPtr, f, true);
          stream.onTrailers();
        } else dv().setUint32(flagsPtr, f, true);
      }
      stream._stats.sent_bytes += amount;
      return amount;
    }

    // ---- frame handlers ----
    handleHeadersFrame(id, flags) {
      const stream = this.findStream(id);
      if (!stream || stream._isDestroyed) return;
      const headers = [], sensitive = [];
      for (const h of stream._headers) {
        headers.push(h[0], h[1]);
        if (h[2] & NGHTTP2_NV_FLAG_NO_INDEX) sensitive.push(h[0]);
      }
      stream._headers = [];
      stream._retainedHeadersLength += stream._curHeadersLength;
      stream._curHeadersLength = 0;
      makeCallback(this, js.headers, [stream, id, stream._cat, flags, headers, sensitive]);
    }
    handlePriorityFrame(frame, id) {
      if (this.fields[kSessionPriorityListenerCount] === 0) return;
      const [parent, weight, exclusive] = this._frameInfo(frame);
      makeCallback(this, js.priority, [id, parent | 0, weight | 0, !!exclusive]);
    }
    handleDataFrame(id, flags, length) {
      const stream = this.findStream(id);
      if (stream && !stream._isDestroyed && (flags & NGHTTP2_FLAG_END_STREAM)) {
        stream.emitRead(UV_EOF);
      } else if (length === 0) {
        if (this._invalidFrames++ > this._maxInvalidFrames) {
          this._customRecvError = 'ERR_HTTP2_TOO_MANY_INVALID_FRAMES';
          return 1;
        }
      }
      return 0;
    }
    handleGoawayFrame(frame) {
      const [code, last, p, n] = this._frameInfo(frame);
      makeCallback(this, js.goaway_data, [code >>> 0, last | 0, n > 0 ? bufCopy(p, n) : undefined]);
    }
    handleAltSvcFrame(frame, id) {
      if (!(this.fields[kBitfield] & (1 << kSessionHasAltsvcListeners))) return;
      const [op, ol, vp, vl] = this._frameInfo(frame);
      makeCallback(this, js.altsvc, [id, latin1(op, ol), latin1(vp, vl)]);
    }
    handleOriginFrame(frame) {
      const [nov, ov] = this._frameInfo(frame);
      const origins = [];
      for (let i = 0; i < nov; i++) {
        const d = dv();
        origins.push(latin1(d.getUint32(ov + i * 8, true), d.getUint32(ov + i * 8 + 4, true)));
      }
      makeCallback(this, js.origin, [origins]);
    }
    handlePingFrame(frame, flags) {
      const [p] = this._frameInfo(frame);
      if (flags & NGHTTP2_FLAG_ACK) {
        const ping = this.popPing();
        if (!ping) { makeCallback(this, js.error, [NGHTTP2_ERR_PROTO]); return; }
        ping.done(true, bufCopy(p, 8));
        return;
      }
      if (!(this.fields[kBitfield] & (1 << kSessionHasPingListeners))) return;
      makeCallback(this, js.ping, [bufCopy(p, 8)]);
    }
    handleSettingsFrame(frame, flags) {
      if (!(flags & NGHTTP2_FLAG_ACK)) {
        this.fields[kBitfield] &= ~(1 << kSessionRemoteSettingsIsUpToDate);
        if (this._remoteCustom.length > 0) {
          const [niv, iv] = this._frameInfo(frame);
          const d = dv();
          for (let i = 0; i < niv; i++) {
            const id = d.getInt32(iv + i * 8, true), v = d.getUint32(iv + i * 8 + 4, true);
            if (id >= IDX_SETTINGS_COUNT) {
              for (const e of this._remoteCustom) {
                if ((e[0] & 0xffff) === id) { e[0] = id; e[1] = v; break; }
              }
            }
          }
        }
        if (!(this.fields[kBitfield] & (1 << kSessionHasRemoteSettingsListeners))) return;
        makeCallback(this, js.settings, []);
        return;
      }
      const settings = this.popSettings();
      if (settings) { settings.done(true); return; }
      makeCallback(this, js.error, [NGHTTP2_ERR_PROTO]);
    }

    // ---- the JS API (SetProtoMethod) ----
    origin(originString, count) {
      count = Number(count) | 0;
      const str = String(originString);
      const entries = [];
      if (count === 0) { /* CHECK_EQ(len, 0) */ } else {
        let p = 0, n = 0;
        while (p < str.length) {
          if (n >= count) { entries.length = 0; entries.push('\0'); break; }
          let e = str.indexOf('\0', p);
          if (e < 0) e = str.length;
          entries.push(str.slice(p, e));
          p = e + 1; n++;
        }
      }
      withScope(this, () => scope((s) => {
        const ov = s.alloc(entries.length * 8);
        entries.forEach((o, i) => {
          const b = new Uint8Array(o.length);
          for (let k = 0; k < o.length; k++) b[k] = o.charCodeAt(k) & 0xff;
          const op = s.put(b);
          const d = dv();
          d.setUint32(ov + i * 8, op, true); d.setUint32(ov + i * 8 + 4, b.length, true);
        });
        X.nghttp2_submit_origin(this._ng, 0, ov, entries.length);
      }));
    }
    altsvc(id, origin, value) {
      id = Number(id) | 0;
      const o = String(origin), v = String(value);
      const ob = new Uint8Array(o.length), vb = new Uint8Array(v.length);
      for (let i = 0; i < o.length; i++) ob[i] = o.charCodeAt(i) & 0xff;
      for (let i = 0; i < v.length; i++) vb[i] = v.charCodeAt(i) & 0xff;
      withScope(this, () => scope((s) => X.nghttp2_submit_altsvc(this._ng, 0, id, s.put(ob), ob.length, s.put(vb), vb.length)));
    }
    ping(payload, callback) {
      let data = null;
      if (ArrayBuffer.isView(payload)) {
        data = viewBytes(payload);
        if (data.length !== 8) throw new RangeError('ping payload must be 8 bytes');
      }
      if (typeof callback !== 'function') throw new TypeError('ping: callback must be a function');
      return this.addPing(data, callback);
    }
    destroy(code, socketClosed) {
      this.close(Number(code) >>> 0, socketClosed === true);
    }
    goaway(code, lastStreamID, opaqueData) {
      if (this._destroyed) return;
      this._goawayInitiated = true;
      code = Number(code) >>> 0;
      lastStreamID = Number(lastStreamID) | 0;
      const data = ArrayBuffer.isView(opaqueData) ? viewBytes(opaqueData) : null;
      withScope(this, () => {
        if (lastStreamID <= 0) lastStreamID = X.nghttp2_session_get_last_proc_stream_id(this._ng);
        scope((s) => X.nghttp2_submit_goaway(this._ng, 0, lastStreamID, code, data ? s.put(data) : 0, data ? data.length : 0));
      });
    }
    hasPendingData() {
      if (!this._s) return false;
      return !(X.nghttp2_session_want_write(this._ng) === 0 && X.nghttp2_session_want_read(this._ng) === 0);
    }
    settings(callback) {
      if (typeof callback !== 'function') throw new TypeError('settings: callback must be a function');
      return this.addSettings(callback);
    }
    request(headers, options, parent, weight, exclusive) {
      options = Number(options) | 0;
      let ret = 0, stream = null;
      withScope(this, () => scope((s) => {
        const pri = prioritySpec(s, parent, weight, exclusive);
        const nv = headersNv(s, headers);
        ret = X.h2_submit_request(this._s, pri, nv.p, nv.n, options & STREAM_OPTION_EMPTY_PAYLOAD ? 0 : 1);
        if (ret > 0) stream = Http2Stream_New(this, ret, NGHTTP2_HCAT_HEADERS, options);
      }));
      if (ret <= 0 || stream === null) return ret;
      return stream;
    }
    setNextStreamID(id) {
      id = Number(id) | 0;
      return X.nghttp2_session_set_next_stream_id(this._ng, id) >= 0;
    }
    setLocalWindowSize(size) {
      return X.nghttp2_session_set_local_window_size(this._ng, 0, 0, Number(size) | 0);
    }
    updateChunksSent() {
      const n = this._chunksSent;
      this.chunksSentSinceLastWrite = n;
      return n;
    }
    refreshState() {
      const b = sessionState, ng = this._ng;
      b[0] = X.nghttp2_session_get_effective_local_window_size(ng);
      b[1] = X.nghttp2_session_get_effective_recv_data_length(ng);
      b[2] = X.nghttp2_session_get_next_stream_id(ng) >>> 0;
      b[3] = X.nghttp2_session_get_local_window_size(ng);
      b[4] = X.nghttp2_session_get_last_proc_stream_id(ng);
      b[5] = X.nghttp2_session_get_remote_window_size(ng);
      b[6] = X.nghttp2_session_get_outbound_queue_size(ng) >>> 0;
      b[7] = X.nghttp2_session_get_hd_deflate_dynamic_table_size(ng) >>> 0;
      b[8] = X.nghttp2_session_get_hd_inflate_dynamic_table_size(ng) >>> 0;
    }
    localSettings() { settingsUpdate(this, true); }
    remoteSettings() { settingsUpdate(this, false); }
    setGracefulClose() { this._gracefulClose = true; }
  }

  // ======================================================================================
  // Http2Stream: an AsyncWrap + StreamBase. Made only by the session (node's template is not
  // constructible from JS in any useful way).
  let allowNew = false;
  class Http2Stream {
    constructor() {
      if (!allowNew) throw new TypeError('Illegal constructor');
    }
    get isStreamBase() { return true; }
    get fd() { return -1; }
    get _externalStream() { return this; }
    get bytesRead() { return this._bytesRead || 0; }
    get bytesWritten() { return this._bytesWritten || 0; }
    get writeQueueSize() { return 0; }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return PROVIDER_HTTP2STREAM; }
    asyncReset() {}
    useUserBuffer() {}

    get _isDestroyed() { return !!(this._flags & T_DESTROYED); }
    get _isWritable() { return !(this._flags & T_SHUT); }
    get _isReading() { return !!(this._flags & T_READ_START) && !(this._flags & T_READ_PAUSED); }

    startHeaders(cat) {
      this._session._decMem(this._curHeadersLength);
      this._curHeadersLength = 0;
      this._headers = [];
      this._cat = cat;
    }
    addHeader(np, nl, vp, vl, flags) {
      if (nl === 0) return true;
      const length = nl + vl + 32;
      if (!this._session._hasMemory(length) || this._headers.length === this._maxHeaderPairs ||
          this._curHeadersLength + length > this._maxHeaderLength) {
        return false;
      }
      if (this._stats.first_header === 0) this._stats.first_header = hrtime();
      this._headers.push([latin1(np, nl), latin1(vp, vl), flags]);
      this._curHeadersLength += length;
      this._session._incMem(length);
      return true;
    }
    close(code) { this._flags |= T_CLOSED; this._code = code; }
    // StreamBase::EmitRead -> Http2StreamListener -> CallJSOnreadMethod
    emitRead(nread, ab, offset) {
      if (nread > 0) this._bytesRead = (this._bytesRead || 0) + nread;
      if (this._detached) return;
      SBS[kReadBytesOrError] = nread;
      SBS[kArrayBufferOffset] = nread > 0 ? offset : 0;
      makeCallback(this, this.onread, [nread > 0 ? ab : undefined]);
    }
    incrementAvailableOutboundLength(n) { this._availOut += n; this._session._incMem(n); }
    decrementAvailableOutboundLength(n) { this._availOut -= n; this._session._decMem(n); }
    onTrailers() {
      this._flags &= ~T_TRAILERS;
      makeCallback(this, js.stream_trailers, []);
    }
    flushRstStream() {
      if (this._isDestroyed) return;
      withScope(this._session, () => X.nghttp2_submit_rst_stream(this._session._ng, 0, this._id, this._code >>> 0));
    }
    submitRstStream(code) {
      const session = this._session;
      this._code = code;
      if ((session._flags & S_IN_SCOPE) && code === NGHTTP2_CANCEL) { session._pendingRst.push(this._id); return; }
      if ((session._flags & S_IN_SCOPE) && code === NGHTTP2_REFUSED_STREAM) { this.flushRstStream(); return; }
      if (session.sendPendingData() !== 0) { session._pendingRst.push(this._id); return; }
      this.flushRstStream();
    }
    emitStatistics() {
      if (!hasHttp2Observer()) return;
      const st = this._stats;
      notify('Http2Stream', st.start_time, {
        bytesRead: st.received_bytes, bytesWritten: st.sent_bytes, id: st.id,
        timeToFirstByte: (st.first_byte - st.start_time) / 1e6,
        timeToFirstByteSent: (st.first_byte_sent - st.start_time) / 1e6,
        timeToFirstHeader: (st.first_header - st.start_time) / 1e6,
      });
    }
    _doShutdown() {
      if (this._isDestroyed) return UV_EPIPE;
      withScope(this._session, () => {
        this._flags |= T_SHUT;
        X.nghttp2_session_resume_data(this._session._ng, this._id);
      });
      return 1;
    }
    // ---- the JS API ----
    id() { return this._id; }
    destroy() {
      if (this._isDestroyed || this._detached) return;
      const session = this._session;
      if (session._pendingRst.includes(this._id)) this.flushRstStream();
      this._flags |= T_DESTROYED;
      const strong = session.removeStream(this._id);
      if (strong) {
        setImmediateNative(() => {
          while (this._queue.length) {
            const head = this._queue.shift();
            if (head.req) reqDone(head.req, UV_ECANCELED, this);
          }
          if (!session.hasWritesOnSocketForStream(this)) this._detached = true;
        });
      }
      this._stats.end_time = hrtime();
      session._stats.stream_average_duration = ((this._stats.end_time - this._stats.start_time) / session._stats.stream_count) / 1e6;
      this.emitStatistics();
    }
    priority(parent, weight, exclusive, silent) {
      if (this._detached || this._isDestroyed) return;
      const session = this._session;
      withScope(session, () => scope((s) => {
        const pri = prioritySpec(s, parent, weight, exclusive);
        return silent === true ? X.nghttp2_session_change_stream_priority(session._ng, this._id, pri)
          : X.nghttp2_submit_priority(session._ng, 0, this._id, pri);
      }));
    }
    pushPromise(headers, options) {
      if (this._detached) return undefined;
      options = Number(options) | 0;
      const session = this._session;
      let ret = 0, stream = null;
      withScope(session, () => scope((s) => {
        const nv = headersNv(s, headers);
        ret = X.nghttp2_submit_push_promise(session._ng, 0, this._id, nv.p, nv.n, 0);
        if (ret > 0) stream = Http2Stream_New(session, ret, NGHTTP2_HCAT_HEADERS, options);
      }));
      if (ret <= 0 || stream === null) return ret;
      return stream;
    }
    info(headers) {
      if (this._detached) return undefined;
      const session = this._session;
      return withScope(session, () => scope((s) => {
        const nv = headersNv(s, headers);
        return X.nghttp2_submit_headers(session._ng, 0, this._id, 0, nv.p, nv.n, 0);
      }));
    }
    trailers(headers) {
      if (this._detached) return undefined;
      const session = this._session;
      return withScope(session, () => scope((s) => {
        const nv = headersNv(s, headers);
        if (nv.n === 0) return X.h2_submit_data(session._s, NGHTTP2_FLAG_END_STREAM, this._id);
        return X.nghttp2_submit_trailer(session._ng, this._id, nv.p, nv.n);
      }));
    }
    respond(headers, options) {
      if (this._detached) return undefined;
      options = Number(options) | 0;
      const session = this._session;
      return withScope(session, () => {
        if (options & STREAM_OPTION_GET_TRAILERS) this._flags |= T_TRAILERS;
        if (!this._isWritable) options |= STREAM_OPTION_EMPTY_PAYLOAD;
        return scope((s) => {
          const nv = headersNv(s, headers);
          return X.h2_submit_response(session._s, this._id, nv.p, nv.n, options & STREAM_OPTION_EMPTY_PAYLOAD ? 0 : 1);
        });
      });
    }
    rstStream(code) {
      if (this._detached) return;
      this.submitRstStream(Number(code) >>> 0);
    }
    refreshState() {
      if (this._detached) return;
      const b = streamState, session = this._session, ng = session._ng;
      const str = X.nghttp2_session_find_stream(ng, this._id);
      if (!str) {
        b[0] = NGHTTP2_STREAM_STATE_IDLE;
        b[1] = b[2] = b[3] = b[4] = b[5] = 0;
      } else {
        b[0] = X.nghttp2_stream_get_state(str);
        b[1] = X.nghttp2_stream_get_weight(str);
        b[2] = X.nghttp2_stream_get_sum_dependency_weight(str);
        b[3] = X.nghttp2_session_get_stream_local_close(ng, this._id);
        b[4] = X.nghttp2_session_get_stream_remote_close(ng, this._id);
        b[5] = X.nghttp2_session_get_stream_local_window_size(ng, this._id);
      }
    }
    // ---- StreamBase ----
    readStart() {
      if (this._detached || this._isDestroyed) return 0;
      withScope(this._session, () => {
        this._flags |= T_READ_START;
        this._flags &= ~T_READ_PAUSED;
        X.nghttp2_session_consume_stream(this._session._ng, this._id, this._inboundConsumedWhilePaused);
        this._inboundConsumedWhilePaused = 0;
      });
      return 0;
    }
    readStop() {
      if (this._detached || this._isDestroyed) return 0;
      if (!this._isReading) return 0;
      this._flags |= T_READ_PAUSED;
      return 0;
    }
    shutdown(req) {
      if (this._detached) return UV_EPIPE;
      return this._doShutdown();
    }
    _write(req, bufs) {
      let total = 0;
      for (const b of bufs) total += b.length;
      if (this._detached) { SBS[kBytesWritten] = total; SBS[kLastWriteWasAsync] = 0; return UV_EPIPE; }
      let err = 0;
      withScope(this._session, () => {
        if (!this._isWritable || this._isDestroyed) { err = UV_EOF; return; }
        for (let i = 0; i < bufs.length; i++) {
          this._queue.push({ buf: bufs[i], req: i === bufs.length - 1 ? req : null, stream: this });
          this.incrementAvailableOutboundLength(bufs[i].length);
        }
        if (bufs.length === 0) this._queue.push({ buf: new Uint8Array(0), req, stream: this });
        X.nghttp2_session_resume_data(this._session._ng, this._id);
      });
      if (err === 0) this._bytesWritten = (this._bytesWritten || 0) + total;
      SBS[kBytesWritten] = total;
      SBS[kLastWriteWasAsync] = err === 0 ? 1 : 0;
      return err;
    }
    writeBuffer(req, buf) { return this._write(req, [copyBytes(buf)]); }
    writev(req, chunks, allBuffers) {
      const bufs = [];
      if (allBuffers) for (const c of chunks) bufs.push(copyBytes(c));
      else for (let i = 0; i < chunks.length; i += 2) bufs.push(strBytes(chunks[i], chunks[i + 1]));
      return this._write(req, bufs);
    }
    writeUtf8String(req, s) { return this._write(req, [strBytes(s, 'utf8')]); }
    writeLatin1String(req, s) { return this._write(req, [strBytes(s, 'latin1')]); }
    writeAsciiString(req, s) { return this._write(req, [strBytes(s, 'ascii')]); }
    writeUcs2String(req, s) { return this._write(req, [strBytes(s, 'ucs2')]); }
  }
  // node keeps a reference to the caller's memory (uv_buf_t); a JS caller may reuse a Buffer
  // after the write completes, which is also when node lets go of it -- a view is node's semantics
  function copyBytes(b) { return typeof b === 'string' ? strBytes(b, 'utf8') : viewBytes(b); }
  function strBytes(s, enc) {
    if (typeof s !== 'string') return viewBytes(s);
    return viewBytes(B().from(s, enc || 'utf8'));
  }

  function Http2Stream_New(session, id, cat, options) {
    allowNew = true;
    let st;
    try { st = new Http2Stream(); } finally { allowNew = false; }
    st._session = session;
    st._id = id;
    st._code = NGHTTP2_NO_ERROR;
    st._flags = 0;
    st._cat = cat;
    st._headers = [];
    st._curHeadersLength = 0;
    st._retainedHeadersLength = 0;
    st._inboundConsumedWhilePaused = 0;
    st._queue = [];
    st._availOut = 0;
    st._asyncId = ++asyncIds;
    st._stats = { start_time: hrtime(), end_time: 0, first_header: 0, first_byte: 0, first_byte_sent: 0, sent_bytes: 0, received_bytes: 0, id };
    st._maxHeaderPairs = session._maxHeaderPairs || DEFAULT_MAX_HEADER_LIST_PAIRS;
    st._maxHeaderLength = Math.min(X.nghttp2_session_get_local_settings(session._ng, NGHTTP2_SETTINGS_MAX_HEADER_LIST_SIZE) >>> 0, MAX_MAX_HEADER_LIST_SIZE);
    st.onread = null;
    if (options & STREAM_OPTION_GET_TRAILERS) st._flags |= T_TRAILERS;
    if (options & STREAM_OPTION_EMPTY_PAYLOAD) st._doShutdown();
    session.addStream(st);
    return st;
  }

  function translateError(code) {
    switch (code) {
      case NGHTTP2_ERR_STREAM_CLOSED: return NGHTTP2_STREAM_CLOSED;
      case NGHTTP2_ERR_HEADER_COMP: return NGHTTP2_COMPRESSION_ERROR;
      case NGHTTP2_ERR_FRAME_SIZE_ERROR: return NGHTTP2_FRAME_SIZE_ERROR;
      case NGHTTP2_ERR_FLOW_CONTROL: return NGHTTP2_FLOW_CONTROL_ERROR;
      case NGHTTP2_ERR_REFUSED_STREAM: return NGHTTP2_REFUSED_STREAM;
      case NGHTTP2_ERR_PROTO: case NGHTTP2_ERR_HTTP_HEADER: case NGHTTP2_ERR_HTTP_MESSAGING: return NGHTTP2_PROTOCOL_ERROR;
      default: return NGHTTP2_INTERNAL_ERROR;
    }
  }

  // ---- the imports nghttp2 calls (h2glue.c) ----
  const live = (sid) => { const r = sessions.get(sid); return r ? r.deref() : undefined; };
  const callbacks = {
    h2_begin_headers(sid, id, cat) { const s = live(sid); return s ? s.onBeginHeaders(id, cat) : 0; },
    h2_header(sid, id, np, nl, vp, vl, flags) { const s = live(sid); return s ? s.onHeader(id, np, nl, vp, vl, flags) : 0; },
    h2_frame_recv(sid, frame, type, id, flags, len) { const s = live(sid); return s ? s.onFrameReceive(frame, type, id, flags, len) : 0; },
    h2_frame_not_send(sid, frame, type, id, err) { const s = live(sid); return s ? s.onFrameNotSent(frame, type, id, err) : 0; },
    h2_frame_send(sid, type) { const s = live(sid); return s ? s.onFrameSent(type) : 0; },
    h2_stream_close(sid, id, code) { const s = live(sid); return s ? s.onStreamClose(id, code >>> 0) : 0; },
    h2_data_chunk(sid, flags, id, data, len) { const s = live(sid); return s ? s.onDataChunkReceived(flags, id, data, len) : 0; },
    h2_error(sid, code) { const s = live(sid); return s ? s.onNghttpError(code) : 0; },
    h2_invalid_frame(sid, code) { const s = live(sid); return s ? s.onInvalidFrame(code) : 0; },
    h2_send_data(sid, id, hd, length, padlen) { const s = live(sid); return s ? s.onSendData(id, hd, length, padlen) : 0; },
    h2_read(sid, id, length, flags) { const s = live(sid); return s ? s.onRead(id, length, flags) : 0; },
  };
  // a JS exception inside an import would unwind nghttp2's frames: report it, return failure
  for (const k of Object.keys(callbacks)) {
    const f = callbacks[k];
    callbacks[k] = function (...a) {
      try { return f(...a); } catch (e) {
        try { reportUncaught(e); } catch (e2) { deferredErrors.push(e2); }
        return NGHTTP2_ERR_CALLBACK_FAILURE;
      }
    };
  }

  // ---- the binding object ----
  const constants = makeConstants();
  const binding = {
    sessionState, streamState, settingsBuffer, optionsBuffer, streamStats, sessionStats,
    kBitfield, kSessionPriorityListenerCount, kSessionFrameErrorListenerCount, kSessionMaxInvalidFrames,
    kSessionMaxRejectedStreams, kSessionUint8FieldCount, kSessionHasRemoteSettingsListeners,
    kSessionRemoteSettingsIsUpToDate, kSessionHasPingListeners, kSessionHasAltsvcListeners,
    nghttp2ErrorString(code) {
      const W = wasm();
      const p = W.nghttp2_strerror(Number(code) | 0);
      const a = u8(); let e = p; while (a[e]) e++;
      return latin1(p, e - p);
    },
    refreshDefaultSettings() {
      let flags = 0;
      for (const [idx, , def] of SETTINGS) { settingsBuffer[idx] = def; flags |= 1 << idx; }
      settingsBuffer[IDX_SETTINGS_COUNT] = flags;
      settingsBuffer[IDX_SETTINGS_COUNT + 1] = 0;
    },
    packSettings() { return packSettings(settingsInit()); },
    setCallbackFunctions(error, priority, settings, ping, headers, frameError, goawayData, altsvc, origin, streamTrailers, streamClose) {
      if (arguments.length !== 11) throw new Error('setCallbackFunctions: 11 functions expected');
      Object.assign(js, { error, priority, settings, ping, headers, frame_error: frameError, goaway_data: goawayData,
        altsvc, origin, stream_trailers: streamTrailers, stream_close: streamClose });
    },
    Http2Stream,
    Http2Session,
    nameForErrorCode: ERROR_NAMES.slice(),
    constants,
  };
  return binding;
}

// ---- internalBinding('stream_pipe').StreamPipe + internalBinding('fs').FileHandle ----------------
// What http2's respondWithFD/respondWithFile pipe a file through (core.js startFilePipe): node's
// src/stream_pipe.cc and the StreamBase half of src/node_file.cc's FileHandle. The file is read
// with the realm's own fs (deps.fsRead(fd, buf, position) -> bytes read), one chunk per platform
// task, as uv_fs_read completes on a later loop turn.
//   makeStreamPipeBinding(realm, { streamBaseState, kReadBytesOrError, kArrayBufferOffset, kLastWriteWasAsync })
//   makeFileHandle(realm, { streamBaseState, kReadBytesOrError, kArrayBufferOffset, fsRead, fsClose })
const kChunk = 64 * 1024;
function makeFileHandle(realm, deps) {
  const SBS = deps.streamBaseState;
  const PT = () => globalThis.__waliosPlatformTimers || globalThis;
  let asyncIds = 1 << 22;
  class FileHandle {
    constructor(fd, offset, length) {
      this._fd = fd | 0;
      this._pos = offset === undefined || offset < 0 ? -1 : Number(offset);
      this._left = length === undefined || length < 0 ? -1 : Number(length);
      this._reading = false;
      this._closed = false;
      this._asyncId = ++asyncIds;
      this.onread = null;
    }
    get fd() { return this._fd; }
    get isStreamBase() { return true; }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return 9; }   // FILEHANDLE
    useUserBuffer() {}
    readStart() {
      if (this._closed) return -9;
      if (this._reading) return 0;
      this._reading = true;
      this._schedule();
      return 0;
    }
    readStop() { this._reading = false; return 0; }
    _schedule() {
      if (this._timer) return;
      const pending = realm.pending;
      if (pending) pending.n++;
      this._timer = PT().setTimeout(() => {
        this._timer = null;
        try { this._readOne(); } finally { if (pending) pending.n--; }
      }, 0);
    }
    _emit(n, ab) {
      SBS[deps.kReadBytesOrError] = n;
      SBS[deps.kArrayBufferOffset] = 0;
      if (typeof this.onread === 'function') this.onread(ab);
    }
    _readOne() {
      if (!this._reading || this._closed) return;
      const want = this._left < 0 ? kChunk : Math.min(kChunk, this._left);
      if (want === 0) { this._reading = false; this._emit(-4095); return; }
      const buf = new Uint8Array(want);
      let n;
      try { n = deps.fsRead(this._fd, buf, this._pos); } catch (e) { n = typeof e.errno === 'number' ? (e.errno < 0 ? e.errno : -e.errno) : -5; }
      if (n < 0) { this._reading = false; this._emit(n); return; }
      if (n === 0) { this._reading = false; this._emit(-4095); return; }
      if (this._pos >= 0) this._pos += n;
      if (this._left > 0) this._left -= n;
      const ab = n === want ? buf.buffer : buf.slice(0, n).buffer;
      this._emit(n, ab);
      if (this._reading) this._schedule();
    }
    releaseFD() { this._closed = true; this._reading = false; return this._fd; }
    close() {
      if (this._closed) return Promise.resolve();
      this._closed = true; this._reading = false;
      try { if (deps.fsClose) deps.fsClose(this._fd); } catch (e) { return Promise.reject(e); }
      return Promise.resolve();
    }
  }
  return FileHandle;
}

function makeStreamPipeBinding(realm, deps) {
  const SBS = deps.streamBaseState;
  const setImm = (fn) => { const si = realm.setImmediate || globalThis.setImmediate; si(fn); };
  class StreamPipe {
    constructor(source, sink) {
      this.source = source;
      this.sink = sink;
      this._pending = 0;
      this._eof = false;
      this._closed = false;
      this._reading = false;
      this.onunpipe = null;
      // ReadableListener: take the source's reads
      const self = this;
      this._prevOnread = source.onread;
      source.onread = function onPipeSourceRead(ab) {
        const n = SBS[deps.kReadBytesOrError];
        if (n < 0) return self._onEnd(n, ab);
        if (n === 0) return undefined;
        const off = SBS[deps.kArrayBufferOffset] || 0;
        return self._write(new Uint8Array(ab, off, n));
      };
    }
    start() {
      this._reading = true;
      return this.source.readStart();
    }
    unpipe() { this._unpipe(); }
    isClosed() { return this._closed; }
    pendingWrites() { return this._pending; }
    _write(bytes) {
      if (this._closed) return;
      const self = this;
      const req = { handle: this.sink, oncomplete(status) { self._afterWrite(status); } };
      this._pending++;
      const err = this.sink.writeBuffer(req, bytes) | 0;
      const async = err === 0 && SBS[deps.kLastWriteWasAsync] === 1;
      if (!async) { this._afterWrite(err); return; }
      // backpressure: one write in flight
      if (this._reading) { this._reading = false; this.source.readStop(); }
    }
    _afterWrite(status) {
      this._pending--;
      if (this._closed) return;
      if (status < 0) { this._unpipe(); return; }
      if (this._eof) {
        if (this._pending === 0) { this._shutdown(); this._unpipe(); }
        return;
      }
      if (!this._reading) { this._reading = true; this.source.readStart(); }
    }
    _onEnd(nread, ab) {
      this._eof = true;
      this._reading = false;
      try { this.source.readStop(); } catch (_) {}
      const prev = this._prevOnread;
      if (typeof prev === 'function') { SBS[deps.kReadBytesOrError] = nread; prev.call(this.source, ab); }
      if (this._pending === 0) { this._shutdown(); this._unpipe(); }
    }
    _shutdown() {
      const sink = this.sink;
      const req = { handle: sink, oncomplete() {} };
      try { sink.shutdown(req); } catch (_) {}
    }
    _unpipe() {
      if (this._closed) return;
      this._closed = true;
      try { this.source.readStop(); } catch (_) {}
      this.source.onread = this._prevOnread;
      setImm(() => { if (typeof this.onunpipe === 'function') this.onunpipe(); });
    }
  }
  return { StreamPipe };
}

module.exports = { makeHttp2Binding, makeStreamPipeBinding, makeFileHandle };
