'use strict';
// `http2`, minus HTTP/2.
//
// Node's own lib/http2.js cannot load here: internal/http2/core pulls lib/tls.js and calls
// assertCrypto() at IMPORT ("Node.js is not compiled with OpenSSL crypto support"), and its
// protocol engine is nghttp2, a native binding. Packages that merely mention http2 then
// died at require() -- playwright-core requires it at the top of its network utilities,
// whether or not anything ever speaks HTTP/2.
//
// As with worker_threads: what can be true is true (constants, the settings helpers,
// sensitiveHeaders), and anything that would actually open an HTTP/2 session throws a
// specific, named error instead of pretending. HTTP/1.1 (http, https) is the way out.

function makeHttp2() {
  const unsupported = (what) => {
    const e = new Error(what + ' is not supported in walios: node\'s http2 runs on nghttp2 and '
      + 'OpenSSL, which a node process here does not have. Use http/https (HTTP/1.1).');
    e.code = 'ERR_HTTP2_UNSUPPORTED';
    return e;
  };
  // HTTP2_HEADER_CONTENT_TYPE -> 'content-type', HTTP2_HEADER_STATUS -> ':status',
  // HTTP2_METHOD_GET -> 'GET': node's own values, derived from the names (as nghttp2's are).
  const PSEUDO = new Set(['METHOD', 'PATH', 'STATUS', 'AUTHORITY', 'SCHEME', 'PROTOCOL']);
  const base = {
    NGHTTP2_SESSION_SERVER: 0, NGHTTP2_SESSION_CLIENT: 1,
    NGHTTP2_NO_ERROR: 0, NGHTTP2_PROTOCOL_ERROR: 1, NGHTTP2_INTERNAL_ERROR: 2, NGHTTP2_CANCEL: 8,
    NGHTTP2_DEFAULT_WEIGHT: 16, DEFAULT_SETTINGS_HEADER_TABLE_SIZE: 4096,
    DEFAULT_SETTINGS_ENABLE_PUSH: 1, DEFAULT_SETTINGS_INITIAL_WINDOW_SIZE: 65535,
    DEFAULT_SETTINGS_MAX_FRAME_SIZE: 16384, MAX_MAX_FRAME_SIZE: 16777215,
    MIN_MAX_FRAME_SIZE: 16384, MAX_INITIAL_WINDOW_SIZE: 2147483647,
  };
  const constants = new Proxy(base, {
    get(t, k) {
      if (k in t || typeof k !== 'string') return t[k];
      if (k.startsWith('HTTP2_HEADER_')) {
        const n = k.slice(13);
        return PSEUDO.has(n) ? ':' + n.toLowerCase() : n.toLowerCase().replace(/_/g, '-');
      }
      if (k.startsWith('HTTP2_METHOD_')) return k.slice(13).replace(/_/g, '-');
      return undefined;
    },
  });
  const fail = (what) => function () { throw unsupported(what); };
  class Http2ServerRequest { constructor() { throw unsupported('http2.Http2ServerRequest'); } }
  class Http2ServerResponse { constructor() { throw unsupported('http2.Http2ServerResponse'); } }
  return {
    constants,
    connect: fail('http2.connect()'),
    createServer: fail('http2.createServer()'),
    createSecureServer: fail('http2.createSecureServer()'),
    performServerHandshake: fail('http2.performServerHandshake()'),
    getDefaultSettings: () => ({ headerTableSize: 4096, enablePush: true, initialWindowSize: 65535,
      maxFrameSize: 16384, maxConcurrentStreams: 4294967295, maxHeaderListSize: 65535,
      maxHeaderSize: 65535, enableConnectProtocol: false }),
    getPackedSettings: () => new Uint8Array(0),
    getUnpackedSettings: () => ({}),
    sensitiveHeaders: Symbol.for('nodejs.http2.sensitiveHeaders'),
    Http2ServerRequest,
    Http2ServerResponse,
  };
}

module.exports = { makeHttp2 };
