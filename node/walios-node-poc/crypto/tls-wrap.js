'use strict';
// internalBinding('tls_wrap') -- node's TLSWrap (src/crypto/crypto_tls.cc) over libssl in crypto.wasm.
//
// node's own lib/_tls_wrap.js (internal/tls/wrap.js), tls.js and https.js run on top of this. A
// TLSWrap is a StreamBase that sits on another stream handle (a TCP or Pipe handle, or anything
// with the same readStart/writeBuffer/onread contract): it takes the handle's reads for itself, as
// C++'s PushStreamListener does, feeds them to OpenSSL through a memory BIO, and writes what OpenSSL
// produces back to the handle. Cleartext goes up to net.Socket through the same streamBaseState
// protocol every stream handle uses. The engine (ClearOut/ClearIn/EncOut/Cycle/DoWrite, the
// ClientHello parser, every callback) is crypto_tls.cc ported line for line; the OpenSSL half is
// crypto/nctls.c, reached through crypto-binding.js's wasm instance.
//
//   makeTlsWrap(realm, cryptoBinding, { streamBaseState, kReadBytesOrError, kArrayBufferOffset,
//                                       kBytesWritten, kLastWriteWasAsync, symbols })

const UV_EOF = -4095, UV_ECANCELED = -125, UV_EPROTO = -71;
const SSL_ERROR_SSL = 1, SSL_ERROR_SYSCALL = 5, SSL_ERROR_ZERO_RETURN = 6;
const SSL_VERIFY_NONE = 0, SSL_VERIFY_PEER = 1, SSL_VERIFY_FAIL_IF_NO_PEER_CERT = 2;
const SSL_TLSEXT_ERR_OK = 0, SSL_TLSEXT_ERR_NOACK = 3;
const kClearOutChunkSize = 16384;
const kMaxSessionSize = 10 * 1024;
const PROVIDER_TLSWRAP = 39;

// X509Pointer::ErrorCode
const X509_ERROR_CODES = {
  2: 'UNABLE_TO_GET_ISSUER_CERT', 3: 'UNABLE_TO_GET_CRL', 4: 'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  5: 'UNABLE_TO_DECRYPT_CRL_SIGNATURE', 6: 'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY', 7: 'CERT_SIGNATURE_FAILURE',
  8: 'CRL_SIGNATURE_FAILURE', 9: 'CERT_NOT_YET_VALID', 10: 'CERT_HAS_EXPIRED', 11: 'CRL_NOT_YET_VALID',
  12: 'CRL_HAS_EXPIRED', 13: 'ERROR_IN_CERT_NOT_BEFORE_FIELD', 14: 'ERROR_IN_CERT_NOT_AFTER_FIELD',
  15: 'ERROR_IN_CRL_LAST_UPDATE_FIELD', 16: 'ERROR_IN_CRL_NEXT_UPDATE_FIELD', 17: 'OUT_OF_MEM',
  18: 'DEPTH_ZERO_SELF_SIGNED_CERT', 19: 'SELF_SIGNED_CERT_IN_CHAIN', 20: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  21: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 22: 'CERT_CHAIN_TOO_LONG', 23: 'CERT_REVOKED', 24: 'INVALID_CA',
  25: 'PATH_LENGTH_EXCEEDED', 26: 'INVALID_PURPOSE', 27: 'CERT_UNTRUSTED', 28: 'CERT_REJECTED',
  62: 'HOSTNAME_MISMATCH',
};

function makeTlsWrap(realm, cryptoBinding, deps) {
  const T = cryptoBinding && cryptoBinding[Symbol.for('walios.crypto.tls')];
  if (!T) return null;
  const SBS = deps.streamBaseState;
  const kReadBytesOrError = deps.kReadBytesOrError, kArrayBufferOffset = deps.kArrayBufferOffset;
  const kBytesWritten = deps.kBytesWritten, kLastWriteWasAsync = deps.kLastWriteWasAsync;
  const symbols = deps.symbols || {};
  const owner_symbol = symbols.owner_symbol, kOnPskExchange = symbols.onpskexchange;
  const B = () => realm.Buffer || globalThis.Buffer;
  const { u8, dv, scope, takeOut, cstrAt, td, utf8, viewBytes, ownBuf, concat, SecureContext } = T;
  const X = () => T.wasm();

  // env->SetImmediate: node's own setImmediate once lib/ is up (it holds the loop open)
  const setImmediateFn = (fn) => {
    const si = globalThis.setImmediate;
    if (typeof si === 'function') si(fn); else setTimeout(fn, 0);
  };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // An SSL must not be freed while OpenSSL is on the stack (a callback can destroy the socket):
  // the free waits until the outermost wasm call returns.
  let depth = 0;
  const deferredFrees = [];
  function inWasm(fn) {
    depth++;
    try { return fn(); } finally {
      if (--depth === 0) while (deferredFrees.length) X().nc_tls_free(deferredFrees.pop());
    }
  }
  // A JS callback OpenSSL called: node's MakeCallback reports an exception as uncaught rather than
  // unwinding through C++; here it must not unwind through wasm either.
  function call(obj, fn, args) {
    if (typeof fn !== 'function') return undefined;
    if (depth === 0) return fn.apply(obj, args);
    try { return fn.apply(obj, args); } catch (e) { T.reportUncaught(e); return undefined; }
  }

  // ---- ClientHelloParser (crypto_clienthello.cc) ----
  const kChangeCipherSpec = 20, kAlert = 21, kHandshake = 22, kApplicationData = 23;
  const kClientHello = 1, kServerName = 0, kTLSSessionTicket = 35, kMaxTLSFrameLen = 16 * 1024 + 5;
  class ClientHelloParser {
    constructor() { this.state = 'ended'; this.onhello = null; this.onend = null; this.reset(); }
    reset() { this.frameLen = 0; this.bodyOffset = 0; this.sessionId = null; this.ticket = null; this.servername = null; }
    start(onhello, onend) { if (!this.isEnded()) return; this.reset(); this.state = 'waiting'; this.onhello = onhello; this.onend = onend; }
    end() {
      if (this.state === 'ended') return;
      this.state = 'ended';
      const cb = this.onend; this.onend = null;
      if (cb) cb();
    }
    isEnded() { return this.state === 'ended'; }
    parse(data) {
      if (this.state === 'waiting') { if (!this.parseRecordHeader(data)) return; }
      if (this.state === 'header') this.parseHeader(data);
    }
    parseRecordHeader(d) {
      if (d.length < 5) return false;
      if (d[0] === kChangeCipherSpec || d[0] === kAlert || d[0] === kHandshake || d[0] === kApplicationData) {
        this.frameLen = (d[3] << 8) + d[4]; this.state = 'header'; this.bodyOffset = 5;
      } else { this.end(); return false; }
      if (this.frameLen >= kMaxTLSFrameLen) { this.end(); return false; }
      return true;
    }
    parseHeader(d) {
      if (this.frameLen < 6) return this.end();
      if (this.bodyOffset + this.frameLen > d.length) return undefined;
      const b = this.bodyOffset;
      if (d[b + 4] !== 0x03 || d[b + 5] < 0x01 || d[b + 5] > 0x03) return this.end();
      if (d[b] === kClientHello) {
        if (!this.parseTLSClientHello(d)) return this.end();
        if (this.sessionId === null || this.sessionId.length > 32) return this.end();
      }
      this.state = 'paused';
      const hello = {
        sessionId: this.sessionId || new Uint8Array(0),
        hasTicket: this.ticket !== null && this.ticket > 0,
        servername: this.servername,
      };
      this.onhello(hello);
      return undefined;
    }
    parseExtension(type, d, off, len) {
      if (type === kServerName) {
        if (len < 2) return;
        const total = (d[off] << 8) + d[off + 1];
        if (total + 2 > len) return;
        for (let o = 2; o < 2 + total;) {
          if (o + 3 > len) return;
          if (d[off + o] !== 0) return;
          const nl = (d[off + o + 1] << 8) + d[off + o + 2];
          o += 3;
          if (o + nl > len) return;
          this.servername = d.subarray(off + o, off + o + nl);
          o += nl;
        }
      } else if (type === kTLSSessionTicket) {
        this.ticket = len;
      }
    }
    parseTLSClientHello(d) {
      const avail = d.length;
      const sessionOffset = this.bodyOffset + 4 + 2 + 32;
      if (sessionOffset + 1 >= avail) return false;
      const sl = d[sessionOffset];
      this.sessionId = d.subarray(sessionOffset + 1, Math.min(avail, sessionOffset + 1 + sl));
      if (sessionOffset + 1 + sl > avail) this.sessionId = null;
      const cipherOffset = sessionOffset + 1 + sl;
      if (cipherOffset + 1 >= avail) return false;
      const cipherLen = (d[cipherOffset] << 8) + d[cipherOffset + 1];
      const compOffset = cipherOffset + 2 + cipherLen;
      if (compOffset >= avail) return false;
      const extensionOffset = compOffset + 1 + d[compOffset];
      if (extensionOffset > avail) return false;
      if (extensionOffset === avail) return true;
      let o = extensionOffset + 2;
      while (o < avail) {
        if (o + 4 > avail) return false;
        const type = (d[o] << 8) + d[o + 1], len = (d[o + 2] << 8) + d[o + 3];
        o += 4;
        if (o + len > avail) return false;
        this.parseExtension(type, d, o, len);
        o += len;
      }
      return o <= avail;
    }
  }

  function bioError() {
    const o = takeOut((s, W, lp) => W.nc_tls_bio_error(lp));
    return o ? td.decode(o).replace(/\n$/, '') : '';
  }
  function asBytes(data, enc) {
    if (typeof data === 'string') return new Uint8Array(B().from(data, enc || 'utf8'));
    return viewBytes(data);
  }

  class TLSWrap {
    constructor() { throw new TypeError('Illegal constructor'); }

    // ---- StreamBase surface ----
    get isStreamBase() { return true; }
    get bytesRead() { return this._bytesRead; }
    get bytesWritten() { return this._bytesWritten; }
    get fd() { return this._stream && this._stream.fd !== undefined ? this._stream.fd : -1; }
    get _externalStream() { return this; }
    get writeQueueSize() { return this._t ? X().nc_tls_enc_out_pending(this._t) : 0; }
    getAsyncId() { return this._asyncId; }
    getProviderType() { return PROVIDER_TLSWRAP; }
    asyncReset() {}
    useUserBuffer(buf) { this._userBuf = buf; }

    readStart() {
      if (this._stream && !this._eof && typeof this._stream.readStart === 'function') return this._stream.readStart();
      return 0;
    }
    readStop() {
      return this._stream && typeof this._stream.readStop === 'function' ? this._stream.readStop() : 0;
    }
    shutdown(req) {
      if (this._t) inWasm(() => { X().nc_err_mark(); X().nc_tls_shutdown(this._t); X().nc_err_pop_mark(); });
      this._shutdown = true;
      this._encOut();
      return this._stream.shutdown(req);
    }
    writeBuffer(req, buf) { return this._write(req, [viewBytes(buf)]); }
    writeUtf8String(req, s) { return this._write(req, [asBytes(String(s), 'utf8')]); }
    writeLatin1String(req, s) { return this._write(req, [asBytes(String(s), 'latin1')]); }
    writeAsciiString(req, s) { return this._write(req, [asBytes(String(s), 'ascii')]); }
    writeUcs2String(req, s) { return this._write(req, [asBytes(String(s), 'ucs2')]); }
    writev(req, chunks, allBuffers) {
      const bufs = [];
      if (allBuffers) for (const c of chunks) bufs.push(viewBytes(c));
      else for (let i = 0; i < chunks.length; i += 2) bufs.push(asBytes(chunks[i], chunks[i + 1]));
      return this._write(req, bufs);
    }
    // StreamBase::Write: TLS writes are always async; the result goes through streamBaseState
    _write(req, bufs) {
      let total = 0;
      for (const b of bufs) total += b.length;
      this._bytesWritten += total;
      const err = this._doWrite(req, bufs, total);
      SBS[kBytesWritten] = total;
      SBS[kLastWriteWasAsync] = err === 0 ? 1 : 0;
      if (this._error !== null) { req.error = this._error; this._error = null; }
      return err;
    }

    // ---- the engine (crypto_tls.cc) ----
    _helloEnded() { return this._hello.isEnded(); }
    _emitRead(nread, bytes) {
      if (nread > 0) this._bytesRead += nread;
      if (typeof this.onread !== 'function') return;
      if (nread <= 0) {
        SBS[kReadBytesOrError] = nread;
        this.onread(undefined);
        return;
      }
      SBS[kArrayBufferOffset] = 0;
      if (this._userBuf) {
        for (let off = 0; off < bytes.length;) {
          const ub = this._userBuf, n = Math.min(ub.length, bytes.length - off);
          ub.set(bytes.subarray(off, off + n));
          SBS[kReadBytesOrError] = n;
          this.onread(undefined);
          off += n;
          if (!this._t) return;
        }
        return;
      }
      const ab = new ArrayBuffer(bytes.length);
      new Uint8Array(ab).set(bytes);
      SBS[kReadBytesOrError] = bytes.length;
      this.onread(ab);
    }
    _invokeQueued(status, errorStr) {
      if (!this._writeCallbackScheduled) return;
      if (this._currentWrite) {
        const w = this._currentWrite;
        this._currentWrite = null;
        this._done(w, status, errorStr);
      }
    }
    _done(req, status, errorStr) {
      if (errorStr) req.error = errorStr;
      if (typeof req.oncomplete === 'function') req.oncomplete(status, this, undefined);
    }
    _encOut() {
      if (!this._helloEnded()) return;
      if (this._writeSize !== 0) return;
      if (this._awaitingNewSession) return;
      if (this._hasActiveWriteByPrev) return;
      if (this._established && this._currentWrite) this._writeCallbackScheduled = true;
      if (!this._t) return;
      const W = X();
      const pending = W.nc_tls_enc_out_pending(this._t);
      if (pending === 0) {
        if (!this._pendingCleartext || this._pendingCleartext.length === 0) {
          if (!this._inDoWrite) this._invokeQueued(0);
          else setImmediateFn(() => this._invokeQueued(0));
        }
        return;
      }
      const data = scope((s) => { const p = s.alloc(pending); const n = W.nc_tls_enc_out(this._t, p, pending); return u8().slice(p, p + n); });
      this._writeSize = data.length;
      const stream = this._stream;
      const self = this;
      const req = { handle: stream, oncomplete(status) { self._onStreamAfterWrite(status); } };
      let err;
      try { err = stream.writeBuffer(req, B().from(data.buffer, data.byteOffset, data.length)); }
      catch (e) { err = UV_EPROTO; }
      const async = !!SBS[kLastWriteWasAsync];
      if (err) { this._invokeQueued(err); return; }
      if (!async) setImmediateFn(() => this._onStreamAfterWrite(0));
    }
    _onStreamAfterWrite(status) {
      if (this._hasActiveWriteByPrev) return;
      if (this._currentEmptyWrite) {
        const w = this._currentEmptyWrite;
        this._currentEmptyWrite = null;
        this._done(w, status);
        return;
      }
      if (!this._t) status = UV_ECANCELED;
      if (status) {
        if (this._shutdown) return;
        this._invokeQueued(status);
        return;
      }
      this._clearIn();
      this._writeSize = 0;
      this._encOut();
    }
    _clearOut() {
      if (!this._helloEnded()) return;
      if (this._eof) return;
      if (!this._t) return;
      const W = X();
      W.nc_err_mark();
      try {
        let r;
        for (;;) {
          const chunk = inWasm(() => scope((s) => {
            const p = s.alloc(kClearOutChunkSize);
            const n = W.nc_tls_read(this._t, p, kClearOutChunkSize);
            return n > 0 ? u8().slice(p, p + n) : n;
          }));
          if (typeof chunk === 'number') { r = chunk; break; }
          this._emitRead(chunk.length, chunk);
          if (!this._t) return;
        }
        const err = -r;
        let error;
        if (err === SSL_ERROR_ZERO_RETURN) {
          if (!this._eof) { this._eof = true; this._emitRead(UV_EOF); }
          return;
        } else if (err === SSL_ERROR_SSL || err === SSL_ERROR_SYSCALL) {
          const e = W.nc_err(0, 0) >>> 0;
          error = new Error(bioError());
          const ls = cstrAt(W.nc_err_lib(e)), rs = cstrAt(W.nc_err_reason(e));
          if (ls) error.library = ls;
          if (!rs) return;
          error.reason = rs;
          error.code = 'ERR_SSL_' + rs.replace(/ /g, '_').toUpperCase();
        } else {
          return;
        }
        if (W.nc_tls_enc_out_pending(this._t) !== 0) this._encOut();
        this.onerror(error);
      } finally {
        W.nc_err_pop_mark();
      }
    }
    _clearIn() {
      if (!this._helloEnded()) return;
      if (!this._t) return;
      if (!this._pendingCleartext || this._pendingCleartext.length === 0) return;
      const bs = this._pendingCleartext;
      this._pendingCleartext = null;
      const W = X();
      W.nc_err_mark();
      try {
        const r = inWasm(() => scope((s) => W.nc_tls_write(this._t, s.put(bs), bs.length)));
        if (r > 0) return;
        const err = -r;
        if (err === SSL_ERROR_SSL || err === SSL_ERROR_SYSCALL) {
          this._writeCallbackScheduled = true;
          this._invokeQueued(UV_EPROTO, bioError());
          return;
        }
        this._pendingCleartext = bs;
      } finally {
        W.nc_err_pop_mark();
      }
    }
    _doWrite(req, bufs, length) {
      if (!this._t) { this._error = 'Write after DestroySSL'; return UV_EPROTO; }
      if (length === 0) {
        this._clearOut();
        if (!this._t || X().nc_tls_enc_out_pending(this._t) === 0) {
          this._currentEmptyWrite = req;
          setImmediateFn(() => this._onStreamAfterWrite(0));
          return 0;
        }
      }
      this._currentWrite = req;
      if (length === 0) { this._encOut(); return 0; }
      const data = bufs.length === 1 ? bufs[0] : concat(bufs);
      const W = X();
      W.nc_err_mark();
      let r;
      try { r = inWasm(() => scope((s) => W.nc_tls_write(this._t, s.put(data), data.length))); }
      finally { W.nc_err_pop_mark(); }
      if (r <= 0) {
        const err = -r;
        if (err === SSL_ERROR_SSL || err === SSL_ERROR_SYSCALL) { this._currentWrite = null; return UV_EPROTO; }
        this._pendingCleartext = new Uint8Array(data);
      }
      this._inDoWrite = true;
      try { this._encOut(); } finally { this._inDoWrite = false; }
      return 0;
    }
    _onStreamRead(nread, bytes) {
      if (this._eof) return;
      if (nread < 0) {
        this._clearOut();
        if (nread === UV_EOF) this._eof = true;
        this._emitRead(nread);
        return;
      }
      if (!this._t) return;
      if (nread > 0) scope((s, W) => W.nc_tls_enc_in(this._t, s.put(bytes), bytes.length));
      if (!this._helloEnded()) {
        this._helloBuf = this._helloBuf ? concat([this._helloBuf, bytes]) : new Uint8Array(bytes);
        this._hello.parse(this._helloBuf);
        return;
      }
      this._cycle();
    }
    _cycle() {
      if (++this._cycleDepth > 1) return;
      for (; this._cycleDepth > 0; this._cycleDepth--) {
        this._clearIn();
        this._clearOut();
        this._encOut();
      }
    }
    _destroy() {
      if (!this._t) return;
      this._writeCallbackScheduled = true;
      this._invokeQueued(UV_ECANCELED, 'Canceled because of SSL destruction');
      const t = this._t;
      this._t = 0;
      T.untrack(this);
      T.targets.delete(this._id);
      if (depth > 0) deferredFrees.push(t); else X().nc_tls_free(t);
      this._detach();
      this._sc = null;
    }
    // PushStreamListener / RemoveStreamListener: the handle's reads come here while TLS owns it
    _attach(stream) {
      this._stream = stream;
      const desc = Object.getOwnPropertyDescriptor(stream, 'onread');
      this._prevOnread = desc;
      let shadow = desc && 'value' in desc ? desc.value : (desc && desc.get ? desc.get.call(stream) : undefined);
      const self = this;
      const tlsOnread = function onTlsUnderlyingRead(buf) {
        const n = SBS[kReadBytesOrError];
        self._onStreamRead(n, n > 0 ? viewBytes(buf).subarray(SBS[kArrayBufferOffset] || 0, (SBS[kArrayBufferOffset] || 0) + n) : null);
      };
      Object.defineProperty(stream, 'onread', {
        configurable: true, enumerable: true,
        get() { return tlsOnread; },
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
    }

    // ---- node's TLSWrap methods ----
    receive(buf) {
      const bytes = viewBytes(buf);
      if (bytes.length && this._t && this._stream && !this._stream._closed) this._onStreamRead(bytes.length, bytes);
    }
    start() {
      if (this._started) throw new Error('TLSWrap already started');
      this._started = true;
      this._clearOut();
      this._encOut();
    }
    setVerifyMode(requestCert, rejectUnauthorized) {
      let mode;
      if (this._server) {
        if (!requestCert) mode = SSL_VERIFY_NONE;
        else { mode = SSL_VERIFY_PEER; if (rejectUnauthorized) mode |= SSL_VERIFY_FAIL_IF_NO_PEER_CERT; }
      } else mode = SSL_VERIFY_NONE;
      X().nc_tls_set_verify(this._t, mode);
    }
    enableSessionCallbacks() {
      this._sessionCallbacks = true;
      if (!this._server) return;
      this._hello.start((hello) => this._onClientHello(hello), () => this._cycle());
    }
    _onClientHello(hello) {
      const obj = {
        sessionId: ownBuf(hello.sessionId),
        servername: hello.servername ? String.fromCharCode.apply(null, hello.servername) : '',
        tlsTicket: hello.hasTicket,
      };
      if (typeof this.onclienthello === 'function') this.onclienthello(obj);
    }
    enableKeylogCallback() { X().nc_tls_enable_keylog(this._t); }
    enableTrace() {}
    destroySSL() { this._destroy(); }
    enableCertCb() { this._certCb = () => this._cycle(); }
    enableALPNCb() { this._alpnCallbackEnabled = true; X().nc_tls_enable_alpn_cb(this._t); }
    getServername() {
      const p = this._t ? X().nc_tls_servername(this._t) : 0;
      return p ? cstrAt(p) : false;
    }
    setServername(name) {
      if (this._started || this._server) throw new Error('setServername: only a client, before start()');
      scope((s, W) => W.nc_tls_set_servername(this._t, s.cstr(String(name))));
    }
    setPskIdentityHint(hint) {
      if (!scope((s, W) => W.nc_tls_psk_hint(this._t, s.cstr(String(hint))))) {
        const err = new Error('Failed to set PSK identity hint');
        err.code = 'ERR_TLS_PSK_SET_IDENTIY_HINT_FAILED';
        call(this, this.onerror, [err]);
      }
    }
    enablePskCallback() { X().nc_tls_enable_psk(this._t); }
    certCbDone() {
      const ctx = this.sni_context;
      if (ctx instanceof SecureContext) {
        this._sniContext = ctx;
        const r = X().nc_tls_use_ctx(this._t, ctx._sc);
        if (r === -1) throw T.cryptoError('CertCbDone');
        T.clearErrors();
      } else if (ctx !== null && (typeof ctx === 'object' || typeof ctx === 'function')) {
        this.onerror(new TypeError('Invalid SNI context'));
        return;
      }
      const cb = this._certCb;
      this._certCbRunning = false;
      this._certCb = null;
      if (cb) cb();
    }
    setALPNProtocols(protos) {
      if (!protos || !B().isBuffer(protos)) throw new TypeError('Must give a Buffer as first argument');
      const d = viewBytes(protos);
      scope((s, W) => W.nc_tls_set_alpn(this._t, s.put(d), d.length));
    }
    setKeyCert(ctx) {
      if (!this._server) return;
      if (!(ctx instanceof SecureContext)) throw new TypeError('Must give a SecureContext as first argument');
      if (X().nc_tls_use_ctx(this._t, ctx._sc) !== 1) throw T.cryptoError('SetKeyCert');
    }
    getPeerCertificate(detailed) {
      if (!this._t) return undefined;
      const abbreviated = detailed !== true;
      const list = scope((s, W) => {
        const max = 32, out = s.alloc(4 * max), self = s.alloc(4);
        const n = W.nc_tls_peer_chain(this._t, abbreviated ? 1 : 0, out, max, self);
        const ps = [];
        for (let i = 0; i < n; i++) ps.push(dv().getUint32(out + 4 * i, true));
        return { ps, self: dv().getInt32(self, true) };
      });
      if (!list.ps.length) return undefined;
      const objs = list.ps.map((p) => T.x509From(p).toLegacy());
      for (let i = 0; i + 1 < objs.length; i++) objs[i].issuerCertificate = objs[i + 1];
      if (!abbreviated && list.self) objs[objs.length - 1].issuerCertificate = objs[objs.length - 1];
      return objs[0];
    }
    getPeerX509Certificate() {
      const p = this._t ? X().nc_tls_peer_x509(this._t) : 0;
      return p ? T.x509From(p) : undefined;
    }
    getCertificate() {
      const p = this._t ? X().nc_tls_own_cert(this._t) : 0;
      return p ? T.x509From(p).toLegacy() : undefined;
    }
    getX509Certificate() {
      const p = this._t ? X().nc_tls_own_cert(this._t) : 0;
      return p ? T.x509From(p) : undefined;
    }
    _finished(peer) {
      const o = takeOut((s, W, lp) => W.nc_tls_finished(this._t, peer ? 1 : 0, lp));
      return o ? ownBuf(o) : undefined;
    }
    getFinished() { return this._finished(false); }
    getPeerFinished() { return this._finished(true); }
    getSession() {
      if (!this._t) return undefined;
      const o = takeOut((s, W, lp) => W.nc_tls_session(this._t, lp));
      return o ? ownBuf(o) : undefined;
    }
    setSession(session) {
      if (arguments.length < 1) { const e = new TypeError('Session argument is mandatory'); e.code = 'ERR_MISSING_ARGS'; throw e; }
      if (!B().isBuffer(session)) { const e = new TypeError('Session must be a buffer'); e.code = 'ERR_INVALID_ARG_TYPE'; throw e; }
      const d = viewBytes(session);
      const r = scope((s, W) => W.nc_tls_set_session(this._t, s.put(d), d.length));
      T.clearErrors();
      if (r === -1) throw new Error('SSL_set_session error');
    }
    isSessionReused() { return !!(this._t && X().nc_tls_reused(this._t)); }
    verifyError() {
      const code = X().nc_tls_verify_result(this._t);
      if (code === 0) return null;
      const reason = cstrAt(X().nc_x509_verify_error_string(code));
      if (!reason) return undefined;
      const err = new Error(reason);
      err.code = X509_ERROR_CODES[code] || 'UNSPECIFIED';
      return err;
    }
    getCipher() {
      if (!this._t) return undefined;
      const W = X();
      const name = W.nc_tls_cipher(this._t, 0);
      if (!name) return undefined;
      const info = {};
      info.name = cstrAt(name);
      const std = W.nc_tls_cipher(this._t, 1);
      if (std) info.standardName = cstrAt(std);
      info.version = cstrAt(W.nc_tls_cipher(this._t, 2));
      return info;
    }
    loadSession(session) {
      if (session && B().isBuffer(session)) {
        const d = viewBytes(session);
        scope((s, W) => W.nc_tls_load_session(this._t, s.put(d), d.length));
        T.clearErrors();
      }
    }
    getSharedSigalgs() {
      const o = takeOut((s, W, lp) => W.nc_tls_shared_sigalgs(this._t, lp));
      return o ? td.decode(o).split('\n').filter(Boolean) : [];
    }
    exportKeyingMaterial(length, label, context) {
      const lab = utf8(label);
      const ctx = context === undefined ? null : viewBytes(context);
      const out = scope((s, W) => {
        const o = s.alloc(length);
        const ok = W.nc_tls_export_km(this._t, o, length, s.put(lab), lab.length, ctx ? s.put(ctx) : 0, ctx ? ctx.length : 0, ctx ? 1 : 0);
        return ok === 1 ? u8().slice(o, o + length) : null;
      });
      if (!out) throw T.cryptoError('SSL_export_keying_material');
      return ownBuf(out);
    }
    endParser() { this._hello.end(); }
    renegotiate() {
      T.clearErrors();
      const ok = X().nc_tls_renegotiate(this._t);
      if (ok !== 1) { const e = T.cryptoError(); T.clearErrors(); throw e; }
      T.clearErrors();
    }
    getTLSTicket() {
      const o = takeOut((s, W, lp) => W.nc_tls_ticket(this._t, lp));
      return o ? ownBuf(o) : undefined;
    }
    newSessionDone() { this._awaitingNewSession = false; this._cycle(); }
    setOCSPResponse(resp) {
      if (arguments.length < 1) { const e = new TypeError('OCSP response argument is mandatory'); e.code = 'ERR_MISSING_ARGS'; throw e; }
      if (!B().isBuffer(resp)) { const e = new TypeError('OCSP response must be a buffer'); e.code = 'ERR_INVALID_ARG_TYPE'; throw e; }
      this._ocspResponse = new Uint8Array(viewBytes(resp));
    }
    requestOCSP() { X().nc_tls_request_ocsp(this._t); }
    getEphemeralKeyInfo() {
      if (this._server) return null;
      const r = scope((s, W) => { const o = s.alloc(8); const name = W.nc_tls_ephemeral(this._t, o); return { kind: dv().getInt32(o, true), size: dv().getInt32(o + 4, true), name }; });
      const info = {};
      if (r.kind === 1) { info.type = 'DH'; info.size = r.size; }
      else if (r.kind === 2) { info.type = 'ECDH'; info.name = cstrAt(r.name); info.size = r.size; }
      return info;
    }
    getProtocol() { return cstrAt(X().nc_tls_version(this._t)); }
    getALPNNegotiatedProtocol() {
      const o = takeOut((s, W, lp) => W.nc_tls_alpn_selected(this._t, lp));
      return o ? String.fromCharCode.apply(null, o) : false;
    }
    writesIssuedByPrevListenerDone() { this._hasActiveWriteByPrev = false; this._encOut(); }
    setMaxSendFragment(n) { return X().nc_tls_max_fragment(this._t, n | 0); }
  }

  // OpenSSL's callbacks (nctls.c, kinds as there), synchronous like node's MakeCallback
  function dispatch(w, kind, a, b, c, d, e) {
    switch (kind) {
      case 1: call(w, w.onhandshakestart, [now()]); return 0;
      case 2: w._established = true; call(w, w.onhandshakedone, []); return 0;
      case 3: { // SSLCertCallback
        if (!w._server || !w._certCb) return 1;
        if (w._certCbRunning) return -1;
        w._certCbRunning = true;
        const sn = X().nc_tls_servername(w._t);
        const info = { servername: sn ? cstrAt(sn) : '', OCSPRequest: X().nc_tls_status_type_ocsp(w._t) === 1 };
        call(w, w.oncertcb, [info]);
        return w._certCbRunning ? -1 : 1;
      }
      case 4: { // NewSessionCallback
        if (!w._sessionCallbacks) return 0;
        const der = takeOut((s, W, lp) => W.nc_sess_der(a, lp));
        if (!der || der.length > kMaxSessionSize) return 0;
        const id = takeOut((s, W, lp) => W.nc_sess_id(a, lp));
        if (w._server) w._awaitingNewSession = true;
        call(w, w.onnewsession, [ownBuf(id || new Uint8Array(0)), ownBuf(der)]);
        return 0;
      }
      case 5: { // KeylogCallback
        const line = u8().slice(a, a + b);
        const buf = new Uint8Array(b + 1); buf.set(line); buf[b] = 10;
        call(w, w.onkeylog, [ownBuf(buf)]);
        return 0;
      }
      case 6: { // SelectALPNCallback
        if (!w._alpnCallbackEnabled) return -100;
        const arg = ownBuf(u8().slice(a, a + b));
        let r;
        try { r = typeof w.ALPNCallback === 'function' ? w.ALPNCallback(arg) : undefined; }
        catch (err) { T.reportUncaught(err); return -2; }
        if (r === undefined) return -1;
        return Number(r) >>> 0;
      }
      case 7: { // TLSExtStatusCallback, client
        const o = takeOut((s, W, lp) => W.nc_tls_ocsp_resp(w._t, lp));
        call(w, w.onocspresponse, [o ? ownBuf(o) : null]);
        return 1;
      }
      case 8: { // TLSExtStatusCallback, server
        const resp = w._ocspResponse;
        if (!resp) return SSL_TLSEXT_ERR_NOACK;
        scope((s, W) => W.nc_tls_set_ocsp_resp(w._t, s.put(resp), resp.length));
        w._ocspResponse = null;
        return SSL_TLSEXT_ERR_OK;
      }
      case 9: { // SelectSNIContextCallback
        const sn = X().nc_tls_servername(w._t);
        if (!sn) return SSL_TLSEXT_ERR_NOACK;
        const owner = owner_symbol ? w[owner_symbol] : undefined;
        if (owner) owner.servername = cstrAt(sn);
        const ctx = w.sni_context;
        if (ctx === undefined || ctx === null || typeof ctx !== 'object') return SSL_TLSEXT_ERR_NOACK;
        if (!(ctx instanceof SecureContext)) {
          call(w, w.onerror, [new TypeError('Invalid SNI context')]);
          return SSL_TLSEXT_ERR_NOACK;
        }
        w._sniContext = ctx;
        X().nc_tls_switch_ctx(w._t, ctx._sc);
        return SSL_TLSEXT_ERR_OK;
      }
      case 10: { // PskServerCallback(identity, psk, max_psk_len)
        const identity = cstrAt(a);
        if (identity === null || utf8(identity).length !== cstrLen(a)) return 0;
        const v = call(w, w[kOnPskExchange], [identity, c >>> 0]);
        if (!v || !ArrayBuffer.isView(v)) return 0;
        const pb = viewBytes(v);
        if (pb.length > (c >>> 0)) return 0;
        u8().set(pb, b);
        return pb.length;
      }
      case 11: { // PskClientCallback(hint, identity, max_identity_len, psk, max_psk_len)
        const hint = a ? cstrAt(a) : null;
        const ret = call(w, w[kOnPskExchange], [hint, e >>> 0, c >>> 0]);
        if (!ret || typeof ret !== 'object') return 0;
        const psk = ret.psk;
        if (!psk || !ArrayBuffer.isView(psk)) return 0;
        const pb = viewBytes(psk);
        if (pb.length > (e >>> 0)) return 0;
        if (typeof ret.identity !== 'string') return 0;
        const id = utf8(ret.identity);
        if (id.length > (c >>> 0)) return 0;
        u8().set(id, b);
        u8().set(pb, d);
        return pb.length;
      }
      default: return 0;
    }
  }
  function cstrLen(p) { const m = u8(); let n = 0; while (m[p + n]) n++; return n; }
  T.setDispatch(dispatch);

  let asyncIds = 1 << 20;
  // TLSWrap::Wrap(handle, secureContext, isServer, hasActiveWriteFromPrevOwner)
  function wrap(handle, sc, isServer, hasActive) {
    if (!handle || typeof handle !== 'object') throw new TypeError('wrap: handle must be an object');
    if (!(sc instanceof SecureContext)) throw new TypeError('wrap: context must be a SecureContext');
    X();
    const w = Object.create(TLSWrap.prototype);
    w._id = T.newId();
    w._server = !!isServer;
    w._t = X().nc_tls_new(sc._sc, w._server ? 1 : 0, w._id);
    if (!w._t) throw T.cryptoError('SSL_new');
    T.targets.set(w._id, new WeakRef(w));
    w._sc = sc; w._sniContext = null;
    w._stream = null; w._started = false; w._established = false; w._eof = false; w._shutdown = false;
    w._writeSize = 0; w._currentWrite = null; w._currentEmptyWrite = null; w._writeCallbackScheduled = false;
    w._pendingCleartext = null; w._inDoWrite = false; w._cycleDepth = 0;
    w._hello = new ClientHelloParser(); w._helloBuf = null;
    w._certCb = null; w._certCbRunning = false; w._awaitingNewSession = false; w._sessionCallbacks = false;
    w._alpnCallbackEnabled = false; w._ocspResponse = null; w._hasActiveWriteByPrev = !!hasActive;
    w._error = null; w._bytesRead = 0; w._bytesWritten = 0; w._userBuf = null; w._asyncId = ++asyncIds;
    w.onread = null;
    w._attach(handle);
    // an SSL the GC collects without destroySSL() is still freed
    T.track(w, 'nc_tls_free', w._t);
    return w;
  }

  return { wrap, TLSWrap, HAVE_SSL_TRACE: 0 };
}

module.exports = { makeTlsWrap };
