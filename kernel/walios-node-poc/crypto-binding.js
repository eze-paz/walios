'use strict';
// internalBinding('crypto') for walios-node, milestone 1: node's own lib/crypto.js and
// lib/internal/crypto/*.js run unmodified over this binding, which implements node v22's
// src/crypto/*.cc semantics (argument order, return values, thrown codes and messages) in JS
// over crypto.wasm -- OpenSSL 3.0 + crypto/ncrypto.c, a standalone wasm32-wasip1 reactor with
// its own memory, loaded synchronously on first use through realm.loadWasm('crypto.wasm').
//
// Implemented: hashes (Hash, oneShotDigest, HashJob), HMAC (Hmac, HmacJob), ciphers
// (CipherBase, getCipherInfo; GCM/CCM/OCB/ChaCha20-Poly1305 as crypto_cipher.cc), PBKDF2, scrypt,
// HKDF, random bytes/primes, secret KeyObjectHandles (+ SecretKeyGenJob, JWK 'oct'),
// timingSafeEqual and the FIPS/sec-level queries. Asymmetric keys, sign/verify, DH/ECDH, RSA
// ciphers, X509 and TLS contexts are present (so `require('crypto')` loads) but throw
// ERR_FEATURE_UNAVAILABLE_ON_PLATFORM when used. setEngine is deliberately ABSENT: node's
// util.js then throws its own ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED, as a no-engine build does.

const kNoAuthTagLength = -1;
const INT_MAX = 2147483647;

// EVP_CIPH_*_MODE (OpenSSL) and the labels ncrypto::Cipher::getModeLabel gives them
const MODE = { STREAM: 0x0, ECB: 0x1, CBC: 0x2, CFB: 0x3, OFB: 0x4, CTR: 0x5, GCM: 0x6, CCM: 0x7, XTS: 0x10001, WRAP: 0x10002, OCB: 0x10003, SIV: 0x10004 };
const MODE_LABEL = { 0x1: 'ecb', 0x2: 'cbc', 0x3: 'cfb', 0x4: 'ofb', 0x5: 'ctr', 0x6: 'gcm', 0x7: 'ccm', 0x10001: 'xts', 0x10002: 'wrap', 0x10003: 'ocb', 0x0: 'stream' };
const NID_chacha20_poly1305 = 1018;

// ERR_LIB_* (OpenSSL 3.0) -> the prefix node's crypto_util.cc puts into ERR_OSSL_ codes
const OSSL_LIBS = { 2: 'SYS', 3: 'BN', 4: 'RSA', 5: 'DH', 6: 'EVP', 7: 'BUF', 8: 'OBJ', 9: 'PEM', 10: 'DSA', 11: 'X509', 13: 'ASN1', 14: 'CONF', 15: 'CRYPTO', 16: 'EC', 20: 'SSL', 32: 'BIO', 33: 'PKCS7', 34: 'X509V3', 35: 'PKCS12', 36: 'RAND', 37: 'DSO', 38: 'ENGINE', 39: 'OCSP', 40: 'UI', 41: 'COMP', 42: 'ECDSA', 43: 'ECDH', 44: 'OSSL_STORE', 45: 'FIPS', 46: 'CMS', 47: 'TS', 48: 'HMAC', 50: 'CT', 51: 'ASYNC', 52: 'KDF', 53: 'SM2', 128: 'USER' };

function makeCryptoBinding(realm) {
  // The PLATFORM's CSPRNG, captured now: process setup later replaces globalThis.crypto with
  // node's webcrypto, whose getRandomValues -> randomFillSync -> RandomBytesJob comes back here.
  const platformCrypto = globalThis.crypto;
  const getRandom = platformCrypto && typeof platformCrypto.getRandomValues === 'function'
    ? platformCrypto.getRandomValues.bind(platformCrypto)
    : () => { throw new Error('walios crypto: this platform has no crypto.getRandomValues'); };
  const B = () => realm.Buffer || globalThis.Buffer;

  // ---- the wasm, on first use ------------------------------------------------------------
  let X = null;
  const u8 = () => new Uint8Array(X.memory.buffer);
  const dv = () => new DataView(X.memory.buffer);
  function wasm() {
    if (X) return X;
    if (typeof realm.loadWasm !== 'function') throw unavailable('crypto (no crypto.wasm loader in this realm)');
    const bytes = realm.loadWasm('crypto.wasm');
    const mod = new WebAssembly.Module(bytes);
    const wasi = {
      random_get(p, n) {
        const tmp = new Uint8Array(Math.min(n, 65536));
        for (let o = 0; o < n; o += 65536) {
          const k = Math.min(65536, n - o), t = k === tmp.length ? tmp : tmp.subarray(0, k);
          getRandom(t); u8().set(t, p + o);
        }
        return 0;
      },
      clock_time_get(id, prec, out) {
        const ns = id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6));
        dv().setBigUint64(out, ns, true); return 0;
      },
      clock_res_get(id, out) { dv().setBigUint64(out, 1000n, true); return 0; },
      fd_write(fd, iovs, n, nw) {
        let t = 0; const d = dv(), parts = [];
        for (let i = 0; i < n; i++) { const p = d.getUint32(iovs + i * 8, true), l = d.getUint32(iovs + i * 8 + 4, true); parts.push(u8().slice(p, p + l)); t += l; }
        if (typeof realm.rawStderr === 'function') { try { realm.rawStderr(new TextDecoder().decode(concat(parts))); } catch (_) {} }
        dv().setUint32(nw, t, true); return 0;
      },
      environ_get() { return 0; },
      environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      args_get() { return 0; },
      args_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      fd_prestat_get() { return 8; },   // EBADF: no preopened directories (no files at all)
      proc_exit(c) { throw new Error('crypto.wasm called proc_exit(' + c + ')'); },
    };
    const imports = {};
    for (const i of WebAssembly.Module.imports(mod)) {
      const fn = i.module === 'walios' && i.name === 'tls_cb' ? tlsCallback : (wasi[i.name] || (() => 8));
      (imports[i.module] = imports[i.module] || {})[i.name] = i.kind === 'function' ? fn : undefined;
    }
    const inst = new WebAssembly.Instance(mod, imports);
    X = inst.exports;
    if (typeof X._initialize === 'function') X._initialize();
    return X;
  }
  // process.emitWarning / a command-line option, as node's C++ reaches them through env
  function emitWarning(...args) {
    const proc = realm.process || globalThis.process;
    try { if (proc && typeof proc.emitWarning === 'function') proc.emitWarning(...args); } catch (_) {}
  }
  function cliOption(name) { const v = realm.cli && realm.cli.values; return v ? v[name] : undefined; }
  // A Buffer with its own exact-size ArrayBuffer, as node's Buffer::Copy makes (never the pool:
  // WebCrypto hands result.buffer to the caller)
  function ownBuf(x) {
    if (!(x instanceof Uint8Array)) return B().from(x);
    const ab = new ArrayBuffer(x.length); new Uint8Array(ab).set(x); return B().from(ab);
  }
  function concat(parts) { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); n = 0; for (const p of parts) { o.set(p, n); n += p.length; } return o; }

  // Allocations scoped to one call: every pointer made through `s` is freed when fn returns.
  function scope(fn) {
    const W = wasm(), ptrs = [];
    const s = {
      alloc(n) { const p = W.nc_alloc(n > 0 ? n : 1); ptrs.push(p); return p; },
      put(bytes) { const p = s.alloc(bytes.length); if (bytes.length) u8().set(bytes, p); return p; },
      cstr(str) { const b = new TextEncoder().encode(String(str) + '\0'); return s.put(b); },
      read(p, n) { return u8().slice(p, p + n); },
    };
    try { return fn(s, W); } finally { for (const p of ptrs) W.nc_free(p); }
  }
  function cstrAt(p) { if (!p) return null; const a = u8(); let e = p; while (a[e]) e++; return new TextDecoder().decode(a.subarray(p, e)); }
  // Contexts the GC frees if JS drops a handle without finishing it
  const reg = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry(({ fn, p }) => { try { X[fn](p); } catch (_) {} }) : null;
  const track = (obj, fn, p) => { if (reg) reg.register(obj, { fn, p }, obj); };
  const untrack = (obj) => { if (reg) reg.unregister(obj); };

  // ---- errors -----------------------------------------------------------------------------
  function nodeErr(code, msg, Ctor = Error) { const e = new Ctor(msg); e.code = code; return e; }
  function unavailable(what) {
    return nodeErr('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', `The feature ${what} is unavailable on the current platform, which is being used to run Node.js`, TypeError);
  }
  // The OpenSSL error queue, oldest first: [{ code, text }], emptied.
  function takeErrors() {
    const W = wasm();
    return scope((s2) => {
      const cap = 16384, buf = s2.alloc(cap);
      const n = W.nc_err_all(buf, cap);
      if (!n) return [];
      const NL = String.fromCharCode(10), TAB = String.fromCharCode(9);
      return (cstrAt(buf) || '').split(NL).filter(Boolean).map((l) => { const t = l.indexOf(TAB); return { code: Number(l.slice(0, t)) >>> 0, text: l.slice(t + 1) }; });
    });
  }
  // error::Decorate: .library/.reason/.code from an OpenSSL error code
  function decorate(err, e) {
    if (!e) return err;
    const W = X;
    const lib = cstrAt(W.nc_err_lib(e)), reason = cstrAt(W.nc_err_reason(e));
    if (lib) err.library = lib;
    if (reason) {
      err.reason = reason;
      const ln = (e & 0x80000000) ? 2 : ((e >>> 23) & 0xff);
      const libName = OSSL_LIBS[ln] || '';
      const prefix = libName === 'SSL' ? '' : 'OSSL_';
      err.code = 'ERR_' + prefix + (libName ? libName + '_' : '') + reason.replace(/ /g, '_').toUpperCase();
    }
    return err;
  }
  function errText(e) { return scope((s2, W) => { const b = s2.alloc(256); W.nc_err_string(e, b, 256); return cstrAt(b); }); }
  // node's ThrowCryptoError(env, ERR_get_error(), msg): the oldest error's text (else msg),
  // decorated; every other queued error goes to .opensslErrorStack (newest first).
  function cryptoError(msg) {
    wasm();
    const errs = takeErrors();
    const first = errs.shift();
    const err = decorate(new Error(first ? first.text : (msg != null ? msg : 'error:00000000:lib(0)::reason(0)')), first ? first.code : 0);
    if (errs.length) err.opensslErrorStack = errs.reverse().map((x) => x.text);
    return err;
  }
  // ThrowCryptoError with a code captured earlier (the queue was already cleared)
  function cryptoErrorFromCode(code, msg) {
    wasm();
    const err = new Error(code ? errText(code) : (msg != null ? msg : 'error:00000000:lib(0)::reason(0)'));
    return decorate(err, code);
  }
  // a CryptoJob's error (CryptoErrorStore::ToException): the oldest queued error, the rest in
  // .opensslErrorStack, or the job's own message when OpenSSL said nothing. Not decorated.
  function jobError(msg) {
    wasm();
    const errs = takeErrors();
    if (!errs.length) return new Error(msg);
    const err = new Error(errs[0].text);
    if (errs.length > 1) err.opensslErrorStack = errs.slice(1).reverse().map((x) => x.text);
    return err;
  }
  const clearErrors = () => { if (X) X.nc_err_clear(); };

  // ---- bytes and encodings ----------------------------------------------------------------
  function normEnc(e, def) {
    if (typeof e !== 'string') return def;
    switch (e.toLowerCase()) {
      case 'utf8': case 'utf-8': return 'utf8';
      case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'utf16le';
      case 'latin1': case 'binary': return 'latin1';
      case 'base64': return 'base64';
      case 'base64url': return 'base64url';
      case 'hex': return 'hex';
      case 'ascii': return 'ascii';
      case 'buffer': return 'buffer';
      default: return def;
    }
  }
  const isBufferSource = (v) => v instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && v instanceof SharedArrayBuffer) || ArrayBuffer.isView(v);
  function viewBytes(v) {
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && v instanceof SharedArrayBuffer)) return new Uint8Array(v);
    return new Uint8Array(0);
  }
  // node's Decode<T>: a string in `enc` (default utf8), or the bytes of a view
  function dataBytes(v, enc) {
    if (typeof v === 'string') { const e = normEnc(enc, 'utf8'); return new Uint8Array(B().from(v, e === 'buffer' ? 'utf8' : e)); }
    return viewBytes(v);
  }
  // ByteSource::FromSecretKeyBytes: a string or buffer source, or a secret KeyObjectHandle
  // Node's C++ unwraps a KeyObject (NativeKeyObject) the same as its KeyObjectHandle
  const nativeKeyHandles = new WeakMap();
  function asHandle(v) { return v instanceof KeyObjectHandle ? v : (v && typeof v === 'object' && nativeKeyHandles.get(v)) || null; }
  function secretBytes(v) {
    if (typeof v === 'string') return new Uint8Array(B().from(v, 'utf8'));
    if (isBufferSource(v)) return viewBytes(v);
    const h = asHandle(v);
    if (h) return h._secret();
    return new Uint8Array(0);
  }
  function encodeOut(bytes, enc, def) {
    const e = normEnc(enc, def);
    const buf = ownBuf(bytes.buffer ? bytes : new Uint8Array(bytes));
    return e === 'buffer' ? buf : buf.toString(e);
  }
  const toArrayBuffer = (bytes) => { const ab = new ArrayBuffer(bytes.length); new Uint8Array(ab).set(bytes); return ab; };

  // ---- digests ----------------------------------------------------------------------------
  const isXofName = (n) => scope((s2, W) => (W.nc_md_flags(s2.cstr(n)) & 0x2) !== 0);   // EVP_MD_FLAG_XOF
  const xofDefault = (n) => (/128/.test(n) ? 16 : 32);
  function mdSize(name) { return scope((s, W) => W.nc_md_size(s.cstr(name))); }

  // new Hash(algorithm | Hash, xofLen, algorithmId, algorithmCache)
  class Hash {
    constructor(algorithm, xofLen, algorithmId, cache) {
      const W = wasm(); clearErrors();
      const orig = algorithm instanceof Hash ? algorithm : null;
      const name = orig ? orig._name : String(algorithm);
      this._name = name; this._ctx = 0; this._digest = null;
      const def = mdSize(name);
      const ctx = def < 0 ? 0 : (orig ? W.nc_md_copy(orig._ctx) : scope((s) => W.nc_md_new(s.cstr(name))));
      if (!ctx) throw cryptoError(orig ? 'Digest copy error' : 'Digest method not supported');
      this._ctx = ctx; track(this, 'nc_md_free', ctx);
      const xof = isXofName(name);
      let len = def;
      if (xof && xofLen === undefined && len === 0) len = xofDefault(name);
      this._def = def;
      if (xofLen !== undefined && xofLen !== len) {
        // node's hack: createHash() with a hashSize that a non-XOF hash cannot give fails as OpenSSL would
        if (!xof) {
          this._free();
          const e = new Error('error:030000B2:digital envelope routines::not XOF or invalid length');
          e.library = 'digital envelope routines'; e.reason = 'not XOF or invalid length'; e.code = 'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH';
          throw e;
        }
        len = xofLen;
      }
      this._len = len;
    }
    _free() { if (this._ctx) { untrack(this); X.nc_md_free(this._ctx); this._ctx = 0; } }
    update(data, enc) {
      const bytes = dataBytes(data, enc);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too long', RangeError);
      if (!this._ctx) return false;
      return scope((s, W) => W.nc_md_update(this._ctx, s.put(bytes), bytes.length) === 1);
    }
    digest(enc) {
      const len = this._len;
      if (!this._digest && len > 0) {
        this._digest = scope((s, W) => {
          const out = s.alloc(Math.max(64, len));
          const n = W.nc_md_final(this._ctx, out, len === this._def ? -1 : len);
          if (n < 0) throw cryptoError();
          return s.read(out, len);
        });
      }
      return encodeOut(this._digest || new Uint8Array(0), enc, 'buffer');
    }
  }

  // crypto.digest(algorithm, algorithmId, algorithmCache, input, outputEncoding, outputEncodingId)
  function oneShotDigest(algorithm, algorithmId, cache, input, outputEncoding) {
    const W = wasm(); clearErrors();
    const name = String(algorithm);
    const bytes = typeof input === 'string' ? new Uint8Array(B().from(input, 'utf8')) : viewBytes(input);
    const out = scope((s) => {
      const ctx = mdSize(name) < 0 ? 0 : W.nc_md_new(s.cstr(name));
      if (!ctx) throw cryptoError(`Digest method ${name} is not supported`);
      try {
        W.nc_md_update(ctx, s.put(bytes), bytes.length);
        const o = s.alloc(64), n = W.nc_md_final(ctx, o, -1);
        if (n < 0) throw cryptoError();
        return s.read(o, n);
      } finally { W.nc_md_free(ctx); }
    });
    return encodeOut(out, outputEncoding, 'hex');
  }

  function digestOnce(name, bytes, len, def) {
    return scope((s, W) => {
      const ctx = W.nc_md_new(s.cstr(name));
      if (!ctx) throw cryptoError();
      try {
        W.nc_md_update(ctx, s.put(bytes), bytes.length);
        const o = s.alloc(Math.max(64, len)), n = W.nc_md_final(ctx, o, len === def ? -1 : len);
        if (n < 0) throw cryptoError();
        return s.read(o, len === def ? n : len);
      } finally { W.nc_md_free(ctx); }
    });
  }
  function hmacOnce(name, key, data) {
    return scope((s, W) => {
      const ctx = W.nc_hmac_new(s.cstr(name), s.put(key), key.length);
      if (!ctx) throw cryptoError();
      try {
        W.nc_hmac_update(ctx, s.put(data), data.length);
        const o = s.alloc(64), n = W.nc_hmac_final(ctx, o, 64);
        if (n < 0) throw cryptoError();
        return s.read(o, n);
      } finally { W.nc_hmac_free(ctx); }
    });
  }

  class Hmac {
    constructor() { this._ctx = 0; }
    init(hashType, key) {
      const W = wasm(); clearErrors();
      const name = String(hashType);
      if (mdSize(name) < 0) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`, TypeError);
      const k = secretBytes(key);
      const ctx = scope((s) => W.nc_hmac_new(s.cstr(name), s.put(k), k.length));
      if (!ctx) throw cryptoError();
      if (this._ctx) this._free();
      this._ctx = ctx; track(this, 'nc_hmac_free', ctx);
    }
    _free() { if (this._ctx) { untrack(this); X.nc_hmac_free(this._ctx); this._ctx = 0; } }
    update(data, enc) {
      const bytes = dataBytes(data, enc);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too long', RangeError);
      if (!this._ctx) return false;
      return scope((s, W) => W.nc_hmac_update(this._ctx, s.put(bytes), bytes.length) === 1);
    }
    digest(enc) {
      let md = new Uint8Array(0);
      if (this._ctx) {
        const r = scope((s, W) => { const o = s.alloc(64), n = W.nc_hmac_final(this._ctx, o, 64); return n < 0 ? null : s.read(o, n); });
        this._free();
        if (!r) throw cryptoError('Failed to finalize HMAC');
        md = r;
      }
      return encodeOut(md, enc, 'buffer');
    }
  }

  // ---- jobs (CryptoJob<Traits>) -------------------------------------------------------------
  // kCryptoJobSync: run() -> [err, result]; kCryptoJobAsync: run() computes, ondone(err, result)
  // runs as a loop completion (the process stays alive until then), run() returns undefined.
  function deliver(job, err, result) {
    const f = () => { if (typeof job.ondone === 'function') job.ondone(err, result); };
    if (realm.loop && typeof realm.loop.complete === 'function') realm.loop.complete(f);
    else {
      const p = realm.pending; if (p) p.n++;
      queueMicrotask(() => { try { f(); } finally { if (p) p.n--; } });
    }
  }
  class CryptoJob {
    constructor(mode) { this.mode = mode; this.ondone = undefined; }
    run() {
      let err, result;
      try { result = this._compute(); } catch (e) { err = e; result = undefined; }
      if (this.mode === kCryptoJobSync) return [err, result];
      deliver(this, err, result);
      return undefined;
    }
    _derived(fn) { clearErrors(); const r = fn(); if (r === null) throw cryptoError('Deriving bits failed'); return r; }
  }
  const copy = (b) => new Uint8Array(b);   // async jobs own their input (ToCopy)

  // new HashJob(mode, algorithm, data, outputLengthBits?)
  class HashJob extends CryptoJob {
    constructor(mode, algorithm, data, length) {
      super(mode); wasm();
      const name = String(algorithm), def = mdSize(name);
      if (def < 0) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`, TypeError);
      const bytes = viewBytes(data);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too big', RangeError);
      let len = def;
      if (typeof length === 'number' && length >>> 0 === length) {
        len = Math.floor(length / 8);
        if (len !== def && !isXofName(name)) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', 'Digest method not supported', TypeError);
      }
      this._a = { name, bytes: copy(bytes), len, def };
    }
    _compute() { const a = this._a; return toArrayBuffer(digestOnce(a.name, a.bytes, a.len, a.def)); }
  }

  // new HmacJob(mode, signMode, hash, keyHandle, data, signature?)
  class HmacJob extends CryptoJob {
    constructor(mode, signMode, hash, key, data, signature) {
      super(mode); wasm();
      const name = String(hash);
      if (mdSize(name) < 0) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`, TypeError);
      const d = viewBytes(data);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too big', RangeError);
      this._a = { signMode, name, key: copy(secretBytes(key)), data: copy(d), sig: signature === undefined ? null : copy(viewBytes(signature)) };
    }
    _compute() {
      const a = this._a, mac = hmacOnce(a.name, a.key, a.data);
      if (a.signMode === kSignJobModeSign) return toArrayBuffer(mac);
      return mac.length > 0 && a.sig && mac.length === a.sig.length && timingEq(mac, a.sig);
    }
  }

  // new PBKDF2Job(mode, password, salt, iterations, keylen, digest)
  class PBKDF2Job extends CryptoJob {
    constructor(mode, password, salt, iterations, keylen, digest) {
      super(mode); wasm();
      const pass = viewBytes(password), s = viewBytes(salt);
      if (pass.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'pass is too large', RangeError);
      if (s.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'salt is too large', RangeError);
      if (iterations < 0) throw nodeErr('ERR_OUT_OF_RANGE', `iterations must be <= ${INT_MAX}`, RangeError);
      if (keylen < 0) throw nodeErr('ERR_OUT_OF_RANGE', `length must be <= ${INT_MAX}`, RangeError);
      const name = String(digest);
      if (mdSize(name) < 0) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`, TypeError);
      this._a = { pass: copy(pass), salt: copy(s), iterations, keylen, name };
    }
    _compute() {
      const a = this._a;
      if (a.keylen === 0) return new ArrayBuffer(0);
      return toArrayBuffer(this._derived(() => scope((s, W) => {
        const o = s.alloc(a.keylen);
        return W.nc_pbkdf2(s.cstr(a.name), s.put(a.pass), a.pass.length, s.put(a.salt), a.salt.length, a.iterations, o, a.keylen) ? s.read(o, a.keylen) : null;
      })));
    }
  }

  // new ScryptJob(mode, password, salt, N, r, p, maxmem, keylen)
  class ScryptJob extends CryptoJob {
    constructor(mode, password, salt, N, r, p, maxmem, keylen) {
      super(mode); const W = wasm();
      const pass = viewBytes(password), s = viewBytes(salt);
      if (pass.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'pass is too large', RangeError);
      if (s.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'salt is too large', RangeError);
      const big = (v) => BigInt(Math.trunc(Number(v)));
      const a = { pass: copy(pass), salt: copy(s), N: big(N >>> 0), r: big(r >>> 0), p: big(p >>> 0), maxmem: big(maxmem), keylen: keylen | 0 };
      clearErrors();
      if (!W.nc_scrypt_check(a.N, a.r, a.p, a.maxmem)) {
        // crypto_scrypt.cc: not ThrowCryptoError -- ERR_CRYPTO_INVALID_SCRYPT_PARAMS, with OpenSSL's text if any
        const text = scope((s2) => { const b = s2.alloc(256); return (W.nc_err(b, 256) >>> 0) ? cstrAt(b) : null; });
        W.nc_err_clear();
        throw nodeErr('ERR_CRYPTO_INVALID_SCRYPT_PARAMS', text ? `Invalid scrypt params: ${text}` : 'Invalid scrypt params', RangeError);
      }
      this._a = a;
    }
    _compute() {
      const a = this._a;
      if (a.keylen === 0) return new ArrayBuffer(0);
      return toArrayBuffer(this._derived(() => scope((s, W) => {
        const o = s.alloc(a.keylen);
        return W.nc_scrypt(s.put(a.pass), a.pass.length, s.put(a.salt), a.salt.length, a.N, a.r, a.p, a.maxmem, o, a.keylen) ? s.read(o, a.keylen) : null;
      })));
    }
  }

  // new HKDFJob(mode, hash, keyHandle, salt, info, length)
  class HKDFJob extends CryptoJob {
    constructor(mode, hash, key, salt, info, length) {
      super(mode); wasm();
      const name = String(hash), def = mdSize(name);
      if (def < 0) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`, TypeError);
      const s = viewBytes(salt), i = viewBytes(info);
      if (s.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'salt is too big', RangeError);
      if (i.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'info is too big', RangeError);
      if (length > 255 * def) throw nodeErr('ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length', RangeError);
      this._a = { name, key: copy(secretBytes(key)), salt: copy(s), info: copy(i), length: length >>> 0 };
    }
    _compute() {
      const a = this._a;
      if (a.length === 0) return new ArrayBuffer(0);
      return toArrayBuffer(this._derived(() => scope((s, W) => {
        const o = s.alloc(a.length);
        return W.nc_hkdf(s.cstr(a.name), s.put(a.key), a.key.length, s.put(a.salt), a.salt.length, s.put(a.info), a.info.length, o, a.length) ? s.read(o, a.length) : null;
      })));
    }
  }

  // ---- random ---------------------------------------------------------------------------------
  function randomFill(view) {
    const tmp = new Uint8Array(Math.min(view.length, 65536));
    for (let o = 0; o < view.length; o += 65536) {
      const k = Math.min(65536, view.length - o), t = k === tmp.length ? tmp : tmp.subarray(0, k);
      getRandom(t); view.set(t, o);
    }
  }
  // new RandomBytesJob(mode, buffer, offset, size): fills in place; the result is undefined
  class RandomBytesJob extends CryptoJob {
    constructor(mode, buffer, offset, size) {
      super(mode);
      const v = viewBytes(buffer);
      this._view = v.subarray(offset >>> 0, (offset >>> 0) + (size >>> 0));
    }
    _compute() { randomFill(this._view); return undefined; }
  }

  const bnBig = (b) => { let v = 0n; for (const x of b) v = (v << 8n) | BigInt(x); return v; };
  const bitCount = (b) => { const v = bnBig(b); return v === 0n ? 0 : v.toString(2).length; };
  // new RandomPrimeJob(mode, bits, safe, add?, rem?): the prime as a big-endian ArrayBuffer
  class RandomPrimeJob extends CryptoJob {
    constructor(mode, size, safe, add, rem) {
      super(mode); wasm();
      const bits = size >>> 0;
      const a = add === undefined ? null : copy(viewBytes(add)), r = rem === undefined ? null : copy(viewBytes(rem));
      if (a) {
        if (bitCount(a) > bits) throw nodeErr('ERR_OUT_OF_RANGE', 'invalid options.add', RangeError);
        if (r && bnBig(a) <= bnBig(r)) throw nodeErr('ERR_OUT_OF_RANGE', 'invalid options.rem', RangeError);
      }
      this._a = { bits, safe: !!safe, add: a, rem: r };
    }
    _compute() {
      const a = this._a, cap = Math.ceil(a.bits / 8) + 1;
      const p = scope((s, W) => {
        const o = s.alloc(cap);
        const n = W.nc_prime_gen(a.bits, a.safe ? 1 : 0, a.add ? s.put(a.add) : 0, a.add ? a.add.length : 0, a.rem ? s.put(a.rem) : 0, a.rem ? a.rem.length : 0, o, cap);
        return n < 0 ? null : s.read(o, n);
      });
      if (!p) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'could not generate prime');
      return toArrayBuffer(p);
    }
  }
  // new CheckPrimeJob(mode, candidate, checks): a boolean
  class CheckPrimeJob extends CryptoJob {
    constructor(mode, candidate, checks) {
      super(mode); const W = wasm();
      // node parses the candidate here (CheckPrimeTraits::AdditionalConfig) and throws at once.
      // BN_bin2bn rejects more than INT_MAX/(4*BN_BITS2) words (32-bit words in this build) --
      // measured here rather than copying a huge buffer into the module's memory to find out.
      const v = viewBytes(candidate);
      let lead = 0; while (lead < v.length && v[lead] === 0) lead++;
      if (Math.ceil((v.length - lead) / 4) > Math.floor(0x7fffffff / 128)) { W.nc_raise_bn_too_long(); throw cryptoError('BignumPointer'); }
      this._a = { cand: copy(v), checks: checks | 0 };
    }
    _compute() {
      const a = this._a;
      const r = scope((s, W) => W.nc_prime_check(s.put(a.cand), a.cand.length, a.checks));
      if (r < 0) throw cryptoError('Deriving bits failed');
      return r === 1;
    }
  }

  // ---- keys -----------------------------------------------------------------------------------
  const kKeyFormatDER = 0, kKeyFormatPEM = 1, kKeyFormatJWK = 2;
  const kKeyEncodingPKCS1 = 0, kKeyEncodingPKCS8 = 1, kKeyEncodingSPKI = 2, kKeyEncodingSEC1 = 3;
  // EVP_PKEY_* (OpenSSL NIDs)
  const EVP = { RSA: 6, RSA2: 19, RSA_PSS: 912, DSA: 116, DH: 28, DHX: 920, EC: 408, ED25519: 1087, ED448: 1088, X25519: 1034, X448: 1035 };
  const ASYM_TYPE = { 6: 'rsa', 912: 'rsa-pss', 116: 'dsa', 28: 'dh', 408: 'ec', 1087: 'ed25519', 1088: 'ed448', 1034: 'x25519', 1035: 'x448' };
  const utf8 = (s) => new Uint8Array(B().from(String(s), 'utf8'));
  const td = new TextDecoder();

  // A C buffer (malloc'd, length in *len) as a Uint8Array; null when the call returned 0.
  function takeOut(fn) {
    return scope((s, W) => {
      const lenp = s.alloc(4);
      const p = fn(s, W, lenp);
      if (!p) return null;
      const n = dv().getUint32(lenp, true);
      const r = u8().slice(p, p + n);
      W.nc_free(p);
      return r;
    });
  }
  const i32At = (p) => dv().getInt32(p, true);

  // An EVP_PKEY*, shared by every handle that refers to it; freed when the last one is collected.
  class PKey {
    constructor(p) { this.p = p; track(this, 'nc_pk_free', p); }
    get id() { return X.nc_pk_id(this.p); }
  }

  // ncrypto TryParsePrivateKey (KeyObjectData::GetPrivateKeyFromJs for bytes)
  function parsePrivate(data, format, type, passphrase) {
    wasm();
    const d = typeof data === 'string' ? utf8(data) : viewBytes(data);
    const t = typeof type === 'number' ? type : kKeyEncodingPKCS1;
    const hasPass = isBufferSource(passphrase);
    const pw = hasPass ? viewBytes(passphrase) : null;
    if (pw && pw.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'passphrase is too big', RangeError);
    clearErrors();
    const r = scope((s, W) => {
      const st = s.alloc(4);
      const p = W.nc_pk_parse_private(s.put(d), d.length, format, t, pw ? s.put(pw) : 0, pw ? pw.length : 0, hasPass ? 1 : 0, st);
      return { p, status: i32At(st) };
    });
    if (r.p) { clearErrors(); return new PKey(r.p); }
    if (r.status === 3) { clearErrors(); throw nodeErr('ERR_MISSING_PASSPHRASE', 'Passphrase required for encrypted key', TypeError); }
    throw cryptoError('Failed to read private key');
  }
  // KeyObjectData::GetPublicOrPrivateKeyFromJs for bytes: { pk, type }
  function parsePublicOrPrivate(data, format, type, passphrase) {
    wasm();
    const d = viewBytes(data);
    if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'keyData is too big', RangeError);
    const t = typeof type === 'number' ? type : kKeyEncodingPKCS1;
    clearErrors();
    if (format === kKeyFormatPEM) {
      const r = scope((s, W) => { const st = s.alloc(4); const p = W.nc_pk_parse_public_pem(s.put(d), d.length, st); return { p, status: i32At(st) }; });
      if (r.p) { clearErrors(); return { pk: new PKey(r.p), type: kKeyTypePublic }; }
      if (r.status === 1) return { pk: parsePrivate(d, format, t, passphrase), type: kKeyTypePrivate };
      throw cryptoError('Failed to read asymmetric key');
    }
    const isPublic = t === kKeyEncodingPKCS1 ? !scope((s, W) => W.nc_is_rsa_private_der(s.put(d), d.length))
      : t === kKeyEncodingSPKI;
    if (isPublic) {
      const p = scope((s, W) => W.nc_pk_parse_public_der(s.put(d), d.length, t));
      if (!p) throw cryptoError('Failed to read asymmetric key');
      clearErrors();
      return { pk: new PKey(p), type: kKeyTypePublic };
    }
    return { pk: parsePrivate(d, format, t, passphrase), type: kKeyTypePrivate };
  }
  // A key given to Sign/Verify/SignJob/publicEncrypt...: a KeyObjectHandle (+3 ignored args) or (data, format, type, passphrase)
  function keyArg(args, i, privateOnly) {
    const v = asHandle(args[i]) || args[i];
    if (v instanceof KeyObjectHandle) return { pk: v._asym(), type: v._type };
    if (privateOnly) return { pk: parsePrivate(v, args[i + 1], args[i + 2], args[i + 3]), type: kKeyTypePrivate };
    return parsePublicOrPrivate(v, args[i + 1], args[i + 2], args[i + 3]);
  }
  function handleFor(pk, type) { const h = new KeyObjectHandle(); h._type = type; h._pk = pk; return h; }

  function writePublic(pk, format, type) {
    clearErrors();
    const out = takeOut((s, W, lp) => W.nc_pk_write_public(pk.p, format, typeof type === 'number' ? type : kKeyEncodingSPKI, lp));
    if (!out) throw cryptoError('Failed to encode public key');
    return format === kKeyFormatPEM ? td.decode(out) : ownBuf(out);
  }
  function cipherKnown(name) { return scope((s, W) => { const o = s.alloc(20); return W.nc_cipher_info(s.cstr(name), o) >= 0; }); }
  function writePrivate(pk, format, type, cipher, passphrase) {
    clearErrors();
    const hasPass = isBufferSource(passphrase);
    const pw = hasPass ? viewBytes(passphrase) : null;
    let status = 2;
    const out = takeOut((s, W, lp) => {
      const st = s.alloc(4);
      const p = W.nc_pk_write_private(pk.p, format, type, typeof cipher === 'string' ? s.cstr(cipher) : 0, pw ? s.put(pw) : 0, pw ? pw.length : 0, hasPass ? 1 : 0, lp, st);
      status = i32At(st);
      return p;
    });
    if (!out) {
      if (status === 1) { clearErrors(); throw new Error('Failed to encode private key'); }
      throw cryptoError('Failed to encode private key');
    }
    return format === kKeyFormatPEM ? td.decode(out) : ownBuf(out);
  }
  function checkExportCipher(cipher, passphrase) {
    if (typeof cipher === 'string' && !cipherKnown(cipher)) throw nodeErr('ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher');
    if (isBufferSource(passphrase) && viewBytes(passphrase).length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'passphrase is too big', RangeError);
  }

  const b64u = (bytes) => ownBuf(bytes).toString('base64url');
  const fromB64 = (s) => new Uint8Array(B().from(s, 'base64'));
  function rsaParam(pk, which) { return takeOut((s, W, lp) => W.nc_rsa_param(pk.p, which, lp)); }
  function ecParam(pk, which) { return takeOut((s, W, lp) => W.nc_ec_jwk_param(pk.p, which, lp)); }
  const EC_JWK_CRV = { 415: 'P-256', 714: 'secp256k1', 715: 'P-384', 716: 'P-521' };   // NID_X9_62_prime256v1, NID_secp256k1, NID_secp384r1, NID_secp521r1
  const OKP_NAME = { 1087: 'Ed25519', 1088: 'Ed448', 1034: 'X25519', 1035: 'X448' };
  const OKP_ID = { Ed25519: 1087, Ed448: 1088, X25519: 1034, X448: 1035 };

  function exportJwkAsym(pk, isPrivate, target, handleRsaPss) {
    const id = pk.id;
    if (id === EVP.RSA || (id === EVP.RSA_PSS && handleRsaPss)) {
      target.kty = 'RSA';
      target.n = b64u(rsaParam(pk, 0)); target.e = b64u(rsaParam(pk, 1));
      if (isPrivate) {
        target.d = b64u(rsaParam(pk, 2)); target.p = b64u(rsaParam(pk, 3)); target.q = b64u(rsaParam(pk, 4));
        target.dp = b64u(rsaParam(pk, 5)); target.dq = b64u(rsaParam(pk, 6)); target.qi = b64u(rsaParam(pk, 7));
      }
      return target;
    }
    if (id === EVP.EC) {
      const x = ecParam(pk, 0), y = ecParam(pk, 1);
      if (!x || !y) throw cryptoError('Failed to get elliptic-curve point coordinates');
      target.kty = 'EC'; target.x = b64u(x); target.y = b64u(y);
      const nid = X.nc_ec_curve_nid(pk.p);
      const crv = EC_JWK_CRV[nid];
      if (!crv) throw nodeErr('ERR_CRYPTO_JWK_UNSUPPORTED_CURVE', `Unsupported JWK EC curve: ${cstrAt(X.nc_nid2sn(nid))}.`);
      target.crv = crv;
      if (isPrivate) target.d = b64u(ecParam(pk, 2));
      return target;
    }
    if (OKP_NAME[id]) {
      target.crv = OKP_NAME[id];
      if (isPrivate) target.d = b64u(takeOut((s, W, lp) => W.nc_pk_raw_private(pk.p, lp)));
      target.x = b64u(takeOut((s, W, lp) => W.nc_pk_raw_public(pk.p, lp)));
      target.kty = 'OKP';
      return target;
    }
    throw nodeErr('ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE', 'Unsupported JWK Key Type.');
  }

  class KeyObjectHandle {
    constructor() { this._type = undefined; this._key = null; this._pk = null; }
    // init(kKeyTypeSecret, bytes) | init(kKeyTypePublic|Private, data, format, type, passphrase)
    init(type, data, format, ktype, passphrase) {
      if (type === kKeyTypeSecret) { this._type = kKeyTypeSecret; this._key = copy(viewBytes(data)); return; }
      if (type === kKeyTypePublic) { this._pk = data instanceof KeyObjectHandle ? data._asym() : parsePublicOrPrivate(data, format, ktype, passphrase).pk; this._type = kKeyTypePublic; return; }
      this._pk = parsePrivate(data, format, ktype, passphrase); this._type = kKeyTypePrivate;
    }
    _secret() { if (this._type !== kKeyTypeSecret) throw nodeErr('ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', 'Invalid key object type', TypeError); return this._key; }
    _asym() { if (!this._pk) throw nodeErr('ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', 'Invalid key object type', TypeError); return this._pk; }
    getSymmetricKeySize() { return this._secret().length; }
    getAsymmetricKeyType() { return ASYM_TYPE[this._asym().id]; }
    keyDetail(target) {
      if (this._type === kKeyTypeSecret) { target.length = this._key.length * 8; return target; }
      const pk = this._asym(), id = pk.id;
      if (id === EVP.RSA || id === EVP.RSA_PSS) {
        target.modulusLength = X.nc_rsa_modulus_bits(pk.p);
        target.publicExponent = toArrayBuffer(rsaParam(pk, 1));
        if (id === EVP.RSA_PSS) {
          const r = scope((s, W) => { const o = s.alloc(16); const k = W.nc_rsa_pss_params(pk.p, o); return { k, v: [i32At(o), i32At(o + 4), i32At(o + 8), i32At(o + 12)] }; });
          if (r.k < 0) throw cryptoError('ASN1_INTEGER_get_in64 error');
          if (r.k > 0) {
            target.hashAlgorithm = cstrAt(X.nc_nid2ln(r.v[1]));
            if (r.v[2]) target.mgf1HashAlgorithm = cstrAt(X.nc_nid2ln(r.v[2]));
            target.saltLength = r.v[3];
          }
        }
        return target;
      }
      if (id === EVP.DSA) { target.modulusLength = X.nc_dsa_bits(pk.p, 0); target.divisorLength = X.nc_dsa_bits(pk.p, 1); return target; }
      if (id === EVP.EC) { target.namedCurve = cstrAt(X.nc_nid2sn(X.nc_ec_curve_nid(pk.p))); return target; }
      if (id === EVP.DH) return target;
      throw nodeErr('ERR_CRYPTO_INVALID_KEYTYPE', 'Invalid key type', RangeError);
    }
    // export() secret | export(format, type) public | export(format, type, cipher, passphrase) private
    export(format, type, cipher, passphrase) {
      if (this._type === kKeyTypeSecret) return ownBuf(this._key);
      if (this._type === kKeyTypePublic) return writePublic(this._pk, format, type);
      checkExportCipher(cipher, passphrase);
      return writePrivate(this._pk, format, type, cipher, passphrase);
    }
    exportJwk(target, handleRsaPss) {
      if (this._type === kKeyTypeSecret) { target.kty = 'oct'; target.k = b64u(this._key); return target; }
      return exportJwkAsym(this._asym(), this._type === kKeyTypePrivate, target, !!handleRsaPss);
    }
    initJwk(jwk, namedCurve) {
      wasm();
      if (!jwk || typeof jwk.kty !== 'string') throw nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK format', TypeError);
      const kty = jwk.kty;
      if (kty === 'oct') {
        if (typeof jwk.k !== 'string') throw nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK secret key format', TypeError);
        this._type = kKeyTypeSecret; this._key = fromB64(jwk.k); this._pk = null;
        return kKeyTypeSecret;
      }
      if (kty === 'RSA') {
        const bad = () => nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK RSA key', TypeError);
        if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string' || (jwk.d !== undefined && typeof jwk.d !== 'string')) throw bad();
        const priv = typeof jwk.d === 'string';
        if (priv && ['p', 'q', 'dp', 'dq', 'qi'].some((k) => typeof jwk[k] !== 'string')) throw bad();
        const parts = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'].map((k) => (typeof jwk[k] === 'string' ? fromB64(jwk[k]) : new Uint8Array(0)));
        const p = scope((s, W) => {
          const a = []; for (const x of parts) { a.push(s.put(x), x.length); }
          return W.nc_rsa_from_jwk(priv ? 1 : 0, ...a);
        });
        if (!p) { clearErrors(); throw bad(); }
        this._pk = new PKey(p); this._type = priv ? kKeyTypePrivate : kKeyTypePublic; this._key = null;
        return this._type;
      }
      if (kty === 'EC') {
        const nid = scope((s, W) => W.nc_curve_nid(s.cstr(String(namedCurve))));
        if (!nid) throw nodeErr('ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name', TypeError);
        const bad = () => nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK EC key', TypeError);
        if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || (jwk.d !== undefined && typeof jwk.d !== 'string')) throw bad();
        const priv = typeof jwk.d === 'string';
        const x = fromB64(jwk.x), y = fromB64(jwk.y), d = priv ? fromB64(jwk.d) : new Uint8Array(0);
        const p = scope((s, W) => W.nc_ec_from_jwk(nid, s.put(x), x.length, s.put(y), y.length, priv ? 1 : 0, s.put(d), d.length));
        if (!p) { clearErrors(); throw bad(); }
        this._pk = new PKey(p); this._type = priv ? kKeyTypePrivate : kKeyTypePublic; this._key = null;
        return this._type;
      }
      throw nodeErr('ERR_CRYPTO_INVALID_JWK', `${kty} is not a supported JWK key type`, TypeError);
    }
    initECRaw(curve, data) {
      wasm(); clearErrors();
      const d = viewBytes(data);
      const p = scope((s, W) => { const nid = W.nc_txt2nid(s.cstr(String(curve))); return nid ? W.nc_ec_from_point(nid, s.put(d), d.length) : 0; });
      clearErrors();
      if (!p) return false;
      this._pk = new PKey(p); this._type = kKeyTypePublic; this._key = null;
      return true;
    }
    initEDRaw(name, data, type) {
      wasm(); clearErrors();
      const id = OKP_ID[name], d = viewBytes(data);
      const p = id ? scope((s, W) => W.nc_pk_new_raw(id, type === kKeyTypePrivate ? 1 : 0, s.put(d), d.length)) : 0;
      clearErrors();
      if (!p) return false;
      this._pk = new PKey(p); this._type = type; this._key = null;
      return true;
    }
    equals(other) {
      if (this._type === kKeyTypeSecret) {
        const a = this._key, b = other._secret();
        return a.length === b.length && timingEq(a, b);
      }
      const r = X.nc_pk_eq(this._asym().p, other._asym().p);
      clearErrors();
      if (r === -2) throw nodeErr('ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported crypto operation');
      return r === 1;
    }
    checkEcKeyData() { return X.nc_pk_check(this._asym().p, this._type === kKeyTypePrivate ? 1 : 0) === 1; }
  }
  const secretHandle = (bytes) => { const h = new KeyObjectHandle(); h._type = kKeyTypeSecret; h._key = bytes; return h; };

  // new SecretKeyGenJob(mode, lengthBits): a secret KeyObjectHandle of random bytes
  class SecretKeyGenJob extends CryptoJob {
    constructor(mode, length) { super(mode); this._len = Math.floor((length >>> 0) / 8); }
    _compute() { const k = new Uint8Array(this._len); randomFill(k); return secretHandle(k); }
  }

  // The KeyObject base class (C++ in node, so KeyObjects can be transferred between threads):
  // keys.js extends it and returns [KeyObject, SecretKeyObject, PublicKeyObject, PrivateKeyObject].
  class NativeKeyObject {
    constructor(handle) {
      if (!(handle instanceof KeyObjectHandle)) throw nodeErr('ERR_INVALID_ARG_TYPE', 'The "handle" argument must be of type object.', TypeError);
      nativeKeyHandles.set(this, handle);
    }
  }
  const createNativeKeyObjectClass = (cb) => cb(NativeKeyObject);

  // ---- key pairs (KeyPairGenTraits) ------------------------------------------------------------
  // The six encoding arguments every key-pair job ends with: public (format, type), private (format, type, cipher, passphrase)
  function keyPairEncoding(args) {
    const [pubFormat, pubType, privFormat, privType, cipher, passphrase] = args;
    if (privFormat !== undefined && privFormat !== kKeyFormatJWK) checkExportCipher(cipher, passphrase);
    return { pubFormat, pubType, privFormat, privType, cipher, passphrase: isBufferSource(passphrase) ? copy(viewBytes(passphrase)) : passphrase };
  }
  function encodePair(pk, e) {
    const pub = e.pubFormat === undefined ? handleFor(pk, kKeyTypePublic)
      : e.pubFormat === kKeyFormatJWK ? exportJwkAsym(pk, false, {}, false)
        : writePublic(pk, e.pubFormat, e.pubType);
    const priv = e.privFormat === undefined ? handleFor(pk, kKeyTypePrivate)
      : e.privFormat === kKeyFormatJWK ? exportJwkAsym(pk, true, {}, false)
        : writePrivate(pk, e.privFormat, typeof e.privType === 'number' ? e.privType : kKeyEncodingPKCS1, e.cipher, e.passphrase);
    return [pub, priv];
  }
  class KeyPairGenJob extends CryptoJob {
    _compute() {
      clearErrors();
      const p = this._gen();
      if (!p) throw jobError('Key generation job failed');
      return encodePair(new PKey(p), this._enc);
    }
  }
  const mdKnown = (name) => mdSize(name) >= 0;
  // new RsaKeyPairGenJob(mode, variant, bits, exponent, [hash, mgf1Hash, saltLength,] ...encoding)
  class RsaKeyPairGenJob extends KeyPairGenJob {
    constructor(mode, variant, bits, exponent, ...rest) {
      super(mode); wasm();
      const a = { pss: variant === kKeyVariantRSA_PSS, bits: bits >>> 0, exponent: exponent >>> 0, md: null, mgf1: null, salt: -1 };
      if (a.pss) {
        const [md, mgf1, salt] = rest.splice(0, 3);
        if (md !== undefined) { if (!mdKnown(md)) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${md}`, TypeError); a.md = String(md); }
        if (mgf1 !== undefined) { if (!mdKnown(mgf1)) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid MGF1 digest: ${mgf1}`, TypeError); a.mgf1 = String(mgf1); }
        if (salt !== undefined) { if (salt < 0) throw nodeErr('ERR_OUT_OF_RANGE', 'salt length is out of range', RangeError); a.salt = salt | 0; }
      }
      this._a = a; this._enc = keyPairEncoding(rest);
    }
    _gen() { const a = this._a; return scope((s, W) => W.nc_keygen_rsa(a.pss ? 1 : 0, a.bits, a.exponent, a.md ? s.cstr(a.md) : 0, a.mgf1 ? s.cstr(a.mgf1) : 0, a.salt)); }
  }
  class DsaKeyPairGenJob extends KeyPairGenJob {
    constructor(mode, bits, divisor, ...rest) { super(mode); wasm(); this._a = { bits: bits >>> 0, q: divisor | 0 }; this._enc = keyPairEncoding(rest); }
    _gen() { return X.nc_keygen_dsa(this._a.bits, this._a.q); }
  }
  class EcKeyPairGenJob extends KeyPairGenJob {
    constructor(mode, curve, paramEncoding, ...rest) {
      super(mode); wasm();
      const nid = scope((s, W) => W.nc_curve_nid(s.cstr(String(curve))));
      if (!nid) throw nodeErr('ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name', TypeError);
      if (paramEncoding !== 0 && paramEncoding !== 1) throw nodeErr('ERR_OUT_OF_RANGE', 'Invalid param_encoding specified', RangeError);
      this._a = { nid, enc: paramEncoding }; this._enc = keyPairEncoding(rest);
    }
    _gen() { return X.nc_keygen_ec(this._a.nid, this._a.enc); }
  }
  class NidKeyPairGenJob extends KeyPairGenJob {
    constructor(mode, id, ...rest) { super(mode); wasm(); this._id = id | 0; this._enc = keyPairEncoding(rest); }
    _gen() { return X.nc_keygen_nid(this._id); }
  }
  // new DhKeyPairGenJob(mode, groupName, ...enc) | (mode, prime | primeLength, generator, ...enc)
  class DhKeyPairGenJob extends KeyPairGenJob {
    constructor(mode, first, ...rest) {
      super(mode); wasm();
      if (typeof first === 'string') {
        if (!scope((s, W) => W.nc_dh_group_known(s.cstr(first)))) throw nodeErr('ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group');
        this._a = { group: first };
      } else {
        const generator = rest.shift();
        if (typeof first === 'number') {
          if (first < 0) throw nodeErr('ERR_OUT_OF_RANGE', 'Invalid prime size', RangeError);
          this._a = { size: first | 0, generator: generator | 0 };
        } else {
          const p = viewBytes(first);
          if (p.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'prime is too big', RangeError);
          this._a = { prime: copy(p), generator: generator | 0 };
        }
      }
      this._enc = keyPairEncoding(rest);
    }
    _gen() {
      const a = this._a;
      return scope((s, W) => W.nc_keygen_dh(a.group ? s.cstr(a.group) : 0, a.prime ? s.put(a.prime) : 0, a.prime ? a.prime.length : 0, a.size || 0, a.generator || 2));
    }
  }

  // ---- signatures (crypto_sig.cc) -------------------------------------------------------------------
  const RSA_PKCS1_PADDING = 1, RSA_PKCS1_OAEP_PADDING = 4, RSA_PKCS1_PSS_PADDING = 6;
  const defaultSignPadding = (pk) => (pk.id === EVP.RSA_PSS ? RSA_PKCS1_PSS_PADDING : RSA_PKCS1_PADDING);
  const isOneShot = (pk) => { const id = pk.id; return id === EVP.ED25519 || id === EVP.ED448; };
  const useP1363 = (pk, enc) => { const id = pk.id; return (id === EVP.EC || id === EVP.DSA) && enc === kSigEncP1363; };
  const kSigEncDER = 0, kSigEncP1363 = 1;
  function toP1363(pk, der) {
    const n = X.nc_sig_rs_bytes(pk.p);
    if (!n) return der;
    const r = scope((s, W) => { const o = s.alloc(2 * n); return W.nc_sig_der_to_p1363(s.put(der), der.length, n, o) ? s.read(o, 2 * n) : null; });
    clearErrors();
    return r || der;
  }
  // ConvertSignatureToDER: null when the P1363 signature has the wrong size
  function toDER(pk, sig) {
    const n = X.nc_sig_rs_bytes(pk.p);
    if (!n) return sig;
    if (sig.length !== 2 * n) return null;
    const r = takeOut((s, W, lp) => W.nc_sig_p1363_to_der(s.put(sig), n, lp));
    clearErrors();
    return r;
  }
  // CheckThrow for kSignInit/Update/PrivateKey/PublicKey: the OpenSSL error if any, else node's text
  function signError(fallback) {
    const errs = takeErrors();
    if (errs.length) {
      const first = errs.shift();
      const err = decorate(new Error(first.text), first.code);
      if (errs.length) err.opensslErrorStack = errs.reverse().map((x) => x.text);
      return err;
    }
    return nodeErr('ERR_CRYPTO_OPERATION_FAILED', fallback);
  }
  class SignBase {
    constructor() { this._ctx = 0; }
    init(algorithm) {
      wasm(); clearErrors();
      if (this._ctx) this._free();
      const r = scope((s, W) => { const st = s.alloc(4); const p = W.nc_sign_md_new(s.cstr(String(algorithm)), st); return { p, st: i32At(st) }; });
      if (r.st === 1) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', 'Invalid digest', TypeError);
      if (!r.p) throw signError('EVP_SignInit_ex failed');
      this._ctx = r.p; track(this, 'nc_md_free', r.p);
    }
    update(data, enc) {
      const bytes = dataBytes(data, enc);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too long', RangeError);
      if (!this._ctx) throw nodeErr('ERR_CRYPTO_INVALID_STATE', 'Not initialised');
      if (!scope((s, W) => W.nc_md_update(this._ctx, s.put(bytes), bytes.length))) throw signError('EVP_SignUpdate failed');
    }
    _free() { if (this._ctx) { untrack(this); X.nc_md_free(this._ctx); this._ctx = 0; } }
  }
  class Sign extends SignBase {
    // sign(key..., padding, saltLength, dsaEncoding)
    sign(...args) {
      wasm(); clearErrors();
      const { pk } = keyArg(args, 0, true);
      if (isOneShot(pk)) throw nodeErr('ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported crypto operation');
      const padding = args[4] === undefined ? defaultSignPadding(pk) : args[4] | 0;
      const hasSalt = args[5] !== undefined, salt = hasSalt ? args[5] | 0 : 0;
      const dsaEnc = args[6] | 0;
      if (!this._ctx) throw nodeErr('ERR_CRYPTO_INVALID_STATE', 'Not initialised');
      const ctx = this._ctx;
      let sig;
      try { sig = takeOut((s, W, lp) => W.nc_sign_digest(pk.p, ctx, padding, hasSalt ? 1 : 0, salt, lp)); } finally { this._free(); }
      if (!sig) throw signError('PEM_read_bio_PrivateKey failed');
      if (dsaEnc === kSigEncP1363) sig = toP1363(pk, sig);
      clearErrors();
      return ownBuf(sig);
    }
  }
  class Verify extends SignBase {
    // verify(key..., signature, padding, saltLength, dsaEncoding)
    verify(...args) {
      wasm(); clearErrors();
      const { pk } = keyArg(args, 0, false);
      if (isOneShot(pk)) throw nodeErr('ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported crypto operation');
      const hbuf = viewBytes(args[4]);
      if (hbuf.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buffer is too big', RangeError);
      const padding = args[5] === undefined ? defaultSignPadding(pk) : args[5] | 0;
      const hasSalt = args[6] !== undefined, salt = hasSalt ? args[6] | 0 : 0;
      const dsaEnc = args[7] | 0;
      let sig = hbuf;
      if (dsaEnc === kSigEncP1363) { sig = toDER(pk, hbuf); if (!sig) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Malformed signature'); }
      if (!this._ctx) throw nodeErr('ERR_CRYPTO_INVALID_STATE', 'Not initialised');
      const ctx = this._ctx;
      let r;
      try { r = scope((s, W) => W.nc_verify_digest(pk.p, ctx, padding, hasSalt ? 1 : 0, salt, s.put(sig), sig.length)); } finally { this._free(); }
      if (r < 0) throw signError('PEM_read_bio_PUBKEY failed');
      clearErrors();
      return r === 1;
    }
  }
  // new SignJob(mode, signMode, key..., data, digest, saltLength, padding, dsaEncoding, signature?)
  class SignJob extends CryptoJob {
    constructor(mode, signMode, ...args) {
      super(mode); wasm(); clearErrors();
      const key = signMode === kSignJobModeVerify ? keyArg(args, 0, false) : keyArg(args, 0, true);
      const data = viewBytes(args[4]);
      if (data.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too big', RangeError);
      let digest = null;
      if (typeof args[5] === 'string') { if (!mdKnown(args[5])) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${args[5]}`, TypeError); digest = args[5]; }
      const hasSalt = typeof args[6] === 'number' && (args[6] | 0) === args[6];
      const hasPadding = typeof args[7] === 'number' && (args[7] >>> 0) === args[7];
      let dsaEnc = kSigEncDER;
      if (typeof args[8] === 'number' && (args[8] >>> 0) === args[8]) {
        dsaEnc = args[8];
        if (dsaEnc !== kSigEncDER && dsaEnc !== kSigEncP1363) throw nodeErr('ERR_OUT_OF_RANGE', 'invalid signature encoding', RangeError);
      }
      let signature = null;
      if (signMode === kSignJobModeVerify) {
        const sig = viewBytes(args[9]);
        if (sig.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'signature is too big', RangeError);
        signature = useP1363(key.pk, dsaEnc) ? (toDER(key.pk, sig) || new Uint8Array(0)) : copy(sig);
      }
      clearErrors();
      this._a = { signMode, pk: key.pk, data: copy(data), digest, salt: hasSalt ? args[6] : 0, hasSalt, padding: hasPadding ? args[7] : defaultSignPadding(key.pk), dsaEnc, signature };
    }
    _compute() {
      const a = this._a, sync = this.mode === kCryptoJobSync;
      clearErrors();
      if (a.signMode === kSignJobModeSign) {
        let status = 0;
        const sig = takeOut((s, W, lp) => {
          const st = s.alloc(4);
          const p = W.nc_sign_oneshot(a.pk.p, a.digest ? s.cstr(a.digest) : 0, a.padding, a.hasSalt ? 1 : 0, a.salt, s.put(a.data), a.data.length, lp, st);
          status = i32At(st);
          return p;
        });
        if (!sig) {
          if (sync) throw signError(status === 1 ? 'EVP_SignInit_ex failed' : 'PEM_read_bio_PrivateKey failed');
          throw jobError('Deriving bits failed');
        }
        return toArrayBuffer(!isOneShot(a.pk) && useP1363(a.pk, a.dsaEnc) ? toP1363(a.pk, sig) : sig);
      }
      const r = scope((s, W) => W.nc_verify_oneshot(a.pk.p, a.digest ? s.cstr(a.digest) : 0, a.padding, a.hasSalt ? 1 : 0, a.salt,
        s.put(a.signature), a.signature.length, s.put(a.data), a.data.length));
      if (r < 0) {
        if (sync) throw signError(r === -1 ? 'EVP_SignInit_ex failed' : 'PEM_read_bio_PrivateKey failed');
        throw jobError('Deriving bits failed');
      }
      clearErrors();
      return r === 1;
    }
  }

  // ---- RSA public-key encryption (PublicKeyCipher) ------------------------------------------------
  // publicEncrypt(key..., buffer, padding, oaepHash, oaepLabel) and friends; op: 0 encrypt, 1 decrypt, 2 sign, 3 verify-recover
  function pkCipher(op, args) {
    wasm(); clearErrors();
    const { pk } = keyArg(args, 0, false);
    const buf = viewBytes(args[4]);
    if (buf.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buffer is too long', RangeError);
    const padding = Number(args[5]) >>> 0;
    if (op === 1 && padding === RSA_PKCS1_PADDING) {
      const r = X.nc_rsa_implicit_rejection(pk.p);
      if (r < 0) throw cryptoError();
      if (r === 0) { clearErrors(); throw nodeErr('ERR_INVALID_ARG_VALUE', 'RSA_PKCS1_PADDING is no longer supported for private decryption', TypeError); }
    }
    let md = null;
    if (typeof args[6] === 'string') { if (!mdKnown(args[6])) throw nodeErr('ERR_OSSL_EVP_INVALID_DIGEST', 'Invalid digest used'); md = args[6]; }
    const label = args[7] === undefined ? new Uint8Array(0) : viewBytes(args[7]);
    if (label.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'oaepLabel is too big', RangeError);
    const out = takeOut((s, W, lp) => W.nc_pk_cipher(op, pk.p, padding, md ? s.cstr(md) : 0, 0, s.put(label), label.length, s.put(buf), buf.length, lp));
    if (!out) throw cryptoError();
    clearErrors();
    return ownBuf(out);
  }

  // ---- ECDH (crypto_ec.cc) ------------------------------------------------------------------------
  class ECDH {
    constructor(curve) {
      wasm(); clearErrors();
      const nid = scope((s, W) => W.nc_sn2nid(s.cstr(String(curve))));
      if (!nid) throw nodeErr('ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name', TypeError);
      const k = X.nc_ecdh_new(nid);
      clearErrors();
      if (!k) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to create key using named curve');
      this._k = k; track(this, 'nc_ecdh_free', k);
    }
    generateKeys() { const ok = X.nc_ecdh_generate(this._k); clearErrors(); if (!ok) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to generate key'); }
    computeSecret(key) {
      const d = viewBytes(key);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buffer is too big', RangeError);
      let status = 0;
      const out = takeOut((s, W, lp) => { const st = s.alloc(4); const p = W.nc_ecdh_compute(this._k, s.put(d), d.length, lp, st); status = i32At(st); return p; });
      clearErrors();
      if (status === 1) throw nodeErr('ERR_CRYPTO_INVALID_KEYPAIR', 'Invalid key pair', RangeError);
      if (status === 2) return 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY';
      if (status === 3 || !out) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to compute ECDH key');
      return ownBuf(out);
    }
    getPublicKey(form) {
      const out = takeOut((s, W, lp) => W.nc_ecdh_get_public(this._k, form >>> 0, lp));
      clearErrors();
      if (!out) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get ECDH public key');
      return ownBuf(out);
    }
    getPrivateKey() {
      const out = takeOut((s, W, lp) => W.nc_ecdh_get_private(this._k, lp));
      if (!out) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get ECDH private key');
      return ownBuf(out);
    }
    setPrivateKey(key) {
      const d = viewBytes(key);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'key is too big', RangeError);
      const r = scope((s, W) => {
        const slot = s.alloc(4); dv().setUint32(slot, this._k, true);
        const st = W.nc_ecdh_set_private(slot, s.put(d), d.length);
        return { st, k: dv().getUint32(slot, true) };
      });
      clearErrors();
      const msg = [null, 'Failed to convert Buffer to BN', null, 'Failed to convert BN to a private key', 'Failed to generate ECDH public key', 'Failed to set generated public key'];
      if (r.st === 2) throw nodeErr('ERR_CRYPTO_INVALID_KEYTYPE', 'Private key is not valid for specified curve.', RangeError);
      if (r.st) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', msg[r.st]);
      if (r.k !== this._k) { untrack(this); this._k = r.k; track(this, 'nc_ecdh_free', r.k); }
    }
    setPublicKey(key) {
      const d = viewBytes(key);
      const st = scope((s, W) => W.nc_ecdh_set_public(this._k, s.put(d), d.length));
      if (st === 1) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to convert Buffer to EC_POINT');
      if (st === 2) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to set EC_POINT as the public key');
    }
  }
  function ECDHConvertKey(key, curve, form) {
    wasm();
    const d = viewBytes(key);
    if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'key is too big', RangeError);
    if (!d.length) return '';
    const nid = scope((s, W) => W.nc_sn2nid(s.cstr(String(curve))));
    if (!nid) throw nodeErr('ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name', TypeError);
    let status = 0;
    const out = takeOut((s, W, lp) => { const st = s.alloc(4); const p = W.nc_ecdh_convert(nid, s.put(d), d.length, form >>> 0, lp, st); status = i32At(st); return p; });
    if (status === 1) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get EC_GROUP');
    if (status === 2) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to convert Buffer to EC_POINT');
    if (!out) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get public key length');
    return ownBuf(out);
  }
  // new ECDHBitsJob(mode, publicKey, privateKey)
  class ECDHBitsJob extends CryptoJob {
    constructor(mode, pub, priv) {
      super(mode); wasm();
      if (!(pub instanceof KeyObjectHandle) || !(priv instanceof KeyObjectHandle) || priv._type !== kKeyTypePrivate || pub._type !== kKeyTypePublic)
        throw nodeErr('ERR_CRYPTO_INVALID_KEYTYPE', 'Invalid key type', RangeError);
      this._a = { pub: pub._pk, priv: priv._pk };
    }
    _compute() {
      const a = this._a, id = a.priv.id;
      clearErrors();
      const out = takeOut((s, W, lp) => (id === EVP.X25519 || id === EVP.X448) ? W.nc_pk_derive(a.priv.p, a.pub.p, lp) : W.nc_ecdh_bits(a.priv.p, a.pub.p, lp));
      if (!out) throw jobError('Deriving bits failed');
      return toArrayBuffer(out);
    }
  }

  // ---- Diffie-Hellman (crypto_dh.cc) ---------------------------------------------------------------
  class DHBase {
    _set(dh) { this._dh = dh; track(this, 'nc_dh_free', dh); }
    get verifyError() {
      const r = X.nc_dh_check(this._dh);
      if (r < 0) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Checking DH parameters failed');
      return r;
    }
    generateKeys() {
      if (!X.nc_dh_generate(this._dh)) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Key generation failed');
      return this.getPublicKey();
    }
    _get(which, err) { const o = takeOut((s, W, lp) => W.nc_dh_get(this._dh, which, lp)); if (!o) throw nodeErr('ERR_CRYPTO_INVALID_STATE', err); return ownBuf(o); }
    getPrime() { return this._get(0, 'p is null'); }
    getGenerator() { return this._get(1, 'g is null'); }
    getPublicKey() { return this._get(2, 'No public key - did you forget to generate one?'); }
    getPrivateKey() { return this._get(3, 'No private key - did you forget to generate one?'); }
    computeSecret(key) {
      const d = viewBytes(key);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'secret is too big', RangeError);
      const c = scope((s, W) => W.nc_dh_check_pub(this._dh, s.put(d), d.length));
      if (c === 1 || c === 2) throw nodeErr('ERR_CRYPTO_INVALID_KEYTYPE', 'Unspecified validation error', RangeError);
      if (c === 3) throw nodeErr('ERR_CRYPTO_INVALID_KEYLEN', 'Supplied key is too small', RangeError);
      if (c === 4) throw nodeErr('ERR_CRYPTO_INVALID_KEYLEN', 'Supplied key is too large', RangeError);
      const out = takeOut((s, W, lp) => W.nc_dh_compute(this._dh, s.put(d), d.length, lp));
      return ownBuf(out || new Uint8Array(0));
    }
    _setKey(which, key) {
      const d = viewBytes(key);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buf is too big', RangeError);
      scope((s, W) => W.nc_dh_set(this._dh, which, s.put(d), d.length));
    }
    setPublicKey(key) { this._setKey(0, key); }
    setPrivateKey(key) { this._setKey(1, key); }
  }
  const isInt32 = (v) => typeof v === 'number' && (v | 0) === v;
  class DiffieHellman extends DHBase {
    constructor(sizeOrKey, generator) {
      super(); wasm(); clearErrors();
      if (arguments.length !== 2) throw nodeErr('ERR_MISSING_ARGS', 'Constructor must have two arguments', TypeError);
      const badGenerator = () => { X.nc_raise(1); return cryptoError('Invalid generator'); };
      let dh;
      if (isInt32(sizeOrKey)) {
        if (sizeOrKey < 2) { X.nc_raise(0); throw cryptoError('Invalid prime length'); }
        if (!isInt32(generator)) throw nodeErr('ERR_INVALID_ARG_TYPE', 'Second argument must be an int32', TypeError);
        if (generator < 2) throw badGenerator();
        dh = X.nc_dh_new_size(sizeOrKey, generator);
      } else {
        const p = viewBytes(sizeOrKey);
        if (p.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'prime is too big', RangeError);
        let g = null, gword = 0;
        if (isInt32(generator)) { if (generator < 2) throw badGenerator(); gword = generator; }
        else {
          g = viewBytes(generator);
          if (g.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'generator is too big', RangeError);
          const w = Number(scope((s, W) => W.nc_bn_word(s.put(g), g.length)));
          if (w < 2) throw badGenerator();
        }
        dh = scope((s, W) => W.nc_dh_new_pg(s.put(p), p.length, g ? s.put(g) : 0, g ? g.length : 0, gword));
      }
      clearErrors();
      if (!dh) throw nodeErr('ERR_INVALID_ARG_VALUE', 'Invalid DH parameters', TypeError);
      this._set(dh);
    }
  }
  class DiffieHellmanGroup extends DHBase {
    constructor(name) {
      super(); wasm();
      if (typeof name !== 'string') throw nodeErr('ERR_INVALID_ARG_TYPE', 'Group name must be a string', TypeError);
      const dh = scope((s, W) => W.nc_dh_new_group(s.cstr(name)));
      if (!dh) throw nodeErr('ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group');
      this._set(dh);
    }
  }
  // statelessDH(ourPrivateKey, theirPublicKey)
  function statelessDH(ours, theirs) {
    wasm(); clearErrors();
    const out = takeOut((s, W, lp) => W.nc_pk_derive(ours._asym().p, theirs._asym().p, lp));
    if (!out || !out.length) throw cryptoError('diffieHellman failed');
    return ownBuf(out);
  }

  // ---- WebCrypto jobs (crypto_aes.cc, crypto_rsa.cc, crypto_ec.cc) --------------------------------------
  const kWebCryptoCipherEncrypt = 0, kWebCryptoCipherDecrypt = 1;
  const kWebCryptoKeyFormatRaw = 0, kWebCryptoKeyFormatPKCS8 = 1, kWebCryptoKeyFormatSPKI = 2, kWebCryptoKeyFormatJWK = 3;
  const kKeyVariantRSA_SSA_PKCS1_v1_5 = 0, kKeyVariantRSA_PSS = 1, kKeyVariantRSA_OAEP = 2;
  const AES_VARIANTS = ['aes-128-ctr', 'aes-192-ctr', 'aes-256-ctr', 'aes-128-cbc', 'aes-192-cbc', 'aes-256-cbc',
    'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'id-aes128-wrap', 'id-aes192-wrap', 'id-aes256-wrap'];
  // A CipherJob: new XCipherJob(mode, cipherMode, keyHandle, data, ...algorithm args)
  class WebCipherJob extends CryptoJob {
    constructor(mode, cipherMode, key, data) {
      super(mode); wasm();
      const d = viewBytes(data);
      if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too large', RangeError);
      this._key = key; this._cm = cipherMode; this._in = copy(d);
    }
  }
  // one EVP pass: init with key/iv, optional GCM aad/tag, update + final (+ the GCM tag when encrypting)
  function aesPass(name, encrypt, key, iv, input, gcm) {
    return scope((s, W) => {
      const x = W.nc_cipher_new(s.cstr(name), encrypt ? 1 : 0);
      if (!x) return null;
      try {
        if (gcm && !W.nc_cipher_set_ivlen(x, iv.length)) return null;
        if (!W.nc_cipher_set_keylen(x, key.length)) return null;
        if (!W.nc_cipher_init(x, s.put(key), s.put(iv), encrypt ? 1 : 0)) return null;
        if (gcm && !encrypt && !W.nc_cipher_set_tag(x, s.put(gcm.tag), gcm.tag.length)) return null;
        if (gcm && gcm.aad.length && !W.nc_cipher_aad(x, s.put(gcm.aad), gcm.aad.length)) return null;
        const block = W.nc_cipher_block(x);
        const out = s.alloc(input.length + block + 16);
        let n = 0;
        if (input.length) { n = W.nc_cipher_update(x, out, s.put(input), input.length); if (n < 0) return null; }
        const f = W.nc_cipher_final(x, out + n);
        if (f < 0) return null;
        n += f;
        if (gcm && encrypt) { if (!W.nc_cipher_get_tag(x, out + n, gcm.tagLen)) return null; n += gcm.tagLen; }
        return s.read(out, n);
      } finally { W.nc_cipher_free(x); }
    });
  }
  // new AESCipherJob(mode, cipherMode, key, data, variant, iv?, counterLength | tag | tagLength, additionalData?)
  class AESCipherJob extends WebCipherJob {
    constructor(mode, cipherMode, key, data, variant, iv, third, aad) {
      super(mode, cipherMode, key, data);
      const name = AES_VARIANTS[variant];
      const info = cipherInfoOf(name);
      if (!info) throw nodeErr('ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher');
      const a = { name, mode: info.mode, iv: null, length: 0, tag: null, aad: new Uint8Array(0) };
      if (info.mode !== MODE.WRAP) {
        a.iv = copy(viewBytes(iv));
        if (a.iv.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'iv is too big', RangeError);
        if (info.mode === MODE.CTR) {
          a.length = third >>> 0;
          if (a.iv.length !== 16 || a.length === 0 || a.length > 128) throw nodeErr('ERR_CRYPTO_INVALID_COUNTER', 'Invalid counter', TypeError);
        } else if (info.mode === MODE.GCM) {
          if (cipherMode === kWebCryptoCipherDecrypt) {
            if (!isBufferSource(third)) throw nodeErr('ERR_CRYPTO_INVALID_TAG_LENGTH', 'Invalid taglength', RangeError);
            a.tag = copy(viewBytes(third));
          } else {
            if (typeof third !== 'number' || (third >>> 0) !== third || third > 128) throw nodeErr('ERR_CRYPTO_INVALID_TAG_LENGTH', 'Invalid taglength', RangeError);
            a.length = third;
          }
          if (isBufferSource(aad)) a.aad = copy(viewBytes(aad));
        }
      } else {
        a.iv = new Uint8Array([0xa6, 0xa6, 0xa6, 0xa6, 0xa6, 0xa6, 0xa6, 0xa6]);
      }
      if (a.iv.length < info.iv) throw nodeErr('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector', TypeError);
      this._a = a;
    }
    _compute() {
      const a = this._a, key = this._key._secret(), enc = this._cm === kWebCryptoCipherEncrypt, input = this._in;
      clearErrors();
      let out;
      if (a.mode === MODE.CTR) out = this._ctr(key, enc, input);
      else out = aesPass(a.name, enc, key, a.iv, input, a.mode === MODE.GCM ? { tag: a.tag, tagLen: a.length, aad: a.aad } : null);
      if (!out) throw jobError('Cipher job failed');
      return toArrayBuffer(out);
    }
    // AES_CTR_Cipher: when the counter would wrap, the second part restarts from a zeroed counter
    _ctr(key, enc, input) {
      const a = this._a, len = a.length;
      const numCounters = 1n << BigInt(len);
      const ivBig = bnBig(a.iv);
      const current = ivBig & (numCounters - 1n);
      const numOutput = BigInt(Math.ceil(input.length / 16));
      if (numOutput > numCounters) return null;
      const remaining = numCounters - current;
      const pass = (data, counter) => { const o = aesPass(a.name, enc, key, counter, data, null); return o && o.length === data.length ? o : null; };
      if (remaining >= numOutput) return pass(input, a.iv);
      const part1 = Number(remaining) * 16;
      const first = pass(input.subarray(0, part1), a.iv);
      if (!first) return null;
      const zeroed = ivBig & ~(numCounters - 1n);
      const block = new Uint8Array(16);
      let z = zeroed; for (let i = 15; i >= 0; i--) { block[i] = Number(z & 0xffn); z >>= 8n; }
      const second = pass(input.subarray(part1), block);
      if (!second) return null;
      const out = new Uint8Array(input.length); out.set(first); out.set(second, part1);
      return out;
    }
  }
  // new RSACipherJob(mode, cipherMode, key, data, variant, digest, label?)
  class RSACipherJob extends WebCipherJob {
    constructor(mode, cipherMode, key, data, variant, digest, label) {
      super(mode, cipherMode, key, data);
      if (variant !== kKeyVariantRSA_OAEP) throw nodeErr('ERR_CRYPTO_INVALID_KEYTYPE', 'Invalid key type', RangeError);
      if (!mdKnown(digest)) throw nodeErr('ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${digest}`, TypeError);
      this._a = { digest: String(digest), label: isBufferSource(label) ? copy(viewBytes(label)) : new Uint8Array(0) };
    }
    _compute() {
      const a = this._a, pk = this._key._asym();
      clearErrors();
      const op = this._cm === kWebCryptoCipherEncrypt ? 0 : 1;
      const out = takeOut((s, W, lp) => W.nc_pk_cipher(op, pk.p, RSA_PKCS1_OAEP_PADDING, s.cstr(a.digest), 1, s.put(a.label), a.label.length, s.put(this._in), this._in.length, lp));
      if (!out) throw jobError('Cipher job failed');
      return toArrayBuffer(out);
    }
  }
  // A KeyExportJob: new XKeyExportJob(mode, format, keyHandle, ...)
  class KeyExportJob extends CryptoJob {
    constructor(mode, format, key) { super(mode); wasm(); this._format = format; this._key = key; }
    _compute() {
      clearErrors();
      const r = this._export();
      if (r === 'type') throw jobError('Invalid key type');
      if (!r) throw jobError('Cipher job failed');
      return toArrayBuffer(r);
    }
    _der(which) {
      const k = this._key;
      if (which === 'pkcs8') return k._type !== kKeyTypePrivate ? 'type' : takeOut((s, W, lp) => W.nc_pk_pkcs8_der(k._pk.p, lp));
      return k._type !== kKeyTypePublic ? 'type' : takeOut((s, W, lp) => W.nc_pk_spki_der(k._pk.p, lp));
    }
  }
  class ECKeyExportJob extends KeyExportJob {
    _export() {
      const k = this._key, pk = k._asym();
      switch (this._format) {
        case kWebCryptoKeyFormatRaw:
          if (pk.id !== EVP.EC) {
            const r = takeOut((s, W, lp) => (k._type === kKeyTypePrivate ? W.nc_pk_raw_private(pk.p, lp) : W.nc_pk_raw_public(pk.p, lp)));
            return r || 'type';
          }
          if (k._type !== kKeyTypePublic) return 'type';
          return takeOut((s, W, lp) => W.nc_ec_point(pk.p, 4, lp));   // POINT_CONVERSION_UNCOMPRESSED
        case kWebCryptoKeyFormatPKCS8: return this._der('pkcs8');
        case kWebCryptoKeyFormatSPKI:
          if (k._type !== kKeyTypePublic) return 'type';
          return pk.id !== EVP.EC ? this._der('spki') : takeOut((s, W, lp) => W.nc_ec_spki_uncompressed(pk.p, lp));
        default: return null;
      }
    }
  }
  class RSAKeyExportJob extends KeyExportJob {
    constructor(mode, format, key, variant) { super(mode, format, key); this._variant = variant; }
    _export() {
      switch (this._format) {
        case kWebCryptoKeyFormatPKCS8: return this._der('pkcs8');
        case kWebCryptoKeyFormatSPKI: return this._der('spki');
        default: return null;   // raw and jwk: RSA_JWK_Export fails, as in node (lib/ exports JWK itself)
      }
    }
  }

  // ---- X509 (crypto_x509.cc) -------------------------------------------------------------------------
  class X509Certificate {
    constructor(x) { this._x = x; track(this, 'nc_x509_free', x); }
    _text(which) { const o = takeOut((s, W, lp) => W.nc_x509_text(this._x, which, lp)); return o ? td.decode(o) : undefined; }
    subject() { return this._text(0); }
    issuer() { return this._text(1); }
    subjectAltName() { return this._text(2); }
    infoAccess() { return this._text(3); }
    validFrom() { return this._text(4); }
    validTo() { return this._text(5); }
    validFromDate() { return new Date(Number(X.nc_x509_time(this._x, 0)) * 1000); }
    validToDate() { return new Date(Number(X.nc_x509_time(this._x, 1)) * 1000); }
    serialNumber() { return this._text(6); }
    pem() { return this._text(7); }
    raw() { const o = takeOut((s, W, lp) => W.nc_x509_text(this._x, 8, lp)); return o ? ownBuf(o) : undefined; }
    _fp(md) { const o = takeOut((s, W, lp) => W.nc_x509_fingerprint(this._x, s.cstr(md), lp)); return o ? td.decode(o) : undefined; }
    fingerprint() { return this._fp('sha1'); }
    fingerprint256() { return this._fp('sha256'); }
    fingerprint512() { return this._fp('sha512'); }
    keyUsage() { const o = takeOut((s, W, lp) => W.nc_x509_keyusage(this._x, lp)); return o ? td.decode(o).split(String.fromCharCode(10)).filter(Boolean) : undefined; }
    publicKey() {
      const r = scope((s, W) => { const e = s.alloc(4); const p = W.nc_x509_pubkey(this._x, e); return { p, e: dv().getUint32(e, true) }; });
      if (!r.p) throw cryptoErrorFromCode(r.e);
      return handleFor(new PKey(r.p), kKeyTypePublic);
    }
    checkCA() { return X.nc_x509_is_ca(this._x) === 1; }
    checkIssued(other) { return X.nc_x509_issued_by(this._x, other._x) === 1; }
    checkPrivateKey(key) { return X.nc_x509_check_private(this._x, key._asym().p) === 1; }
    verify(key) { return X.nc_x509_verify(this._x, key._asym().p) === 1; }
    _match(r, name, invalid) {
      if (r === 1) return name;
      if (r === 0) return undefined;
      if (r === -2) throw nodeErr('ERR_INVALID_ARG_VALUE', invalid, TypeError);
      throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Operation failed');
    }
    checkHost(name, flags) {
      const n = utf8(name);
      const r = scope((s, W) => {
        const pp = s.alloc(4);
        const k = W.nc_x509_check_host(this._x, s.put(n), n.length, flags >>> 0, pp);
        const peer = dv().getUint32(pp, true);
        const str = peer ? cstrAt(peer) : null;
        if (peer) W.nc_free(peer);
        return { k, str };
      });
      return this._match(r.k, r.str != null ? r.str : name, 'Invalid name');
    }
    checkEmail(name, flags) { const n = utf8(name); return this._match(scope((s, W) => W.nc_x509_check_email(this._x, s.put(n), n.length, flags >>> 0)), name, 'Invalid name'); }
    checkIP(ip, flags) { return this._match(scope((s, W) => W.nc_x509_check_ip(this._x, s.cstr(String(ip)), flags >>> 0)), ip, 'Invalid IP'); }
    getIssuerCert() { return undefined; }
    _names(which) {
      const o = takeOut((s, W, lp) => W.nc_x509_name_entries(this._x, which, lp));
      const result = Object.create(null);
      if (!o) return result;
      const d = new DataView(o.buffer, o.byteOffset, o.byteLength);
      for (let i = 0; i < o.length;) {
        const kl = d.getUint32(i, true); i += 4;
        const k = td.decode(o.subarray(i, i + kl)); i += kl;
        const vl = d.getUint32(i, true); i += 4;
        let v;
        if (vl !== 0xffffffff) { v = td.decode(o.subarray(i, i + vl)); i += vl; }
        if (k in result) {
          if (Array.isArray(result[k])) { if (v !== undefined) result[k].push(v); }
          else result[k] = [result[k], v];
          continue;
        }
        if (v !== undefined) result[k] = v;
      }
      return result;
    }
    // X509ToObject: what tls's getPeerCertificate() returns
    toLegacy() {
      const info = {};
      const set = (k, v) => { if (v !== undefined) info[k] = v; };
      set('subject', this._names(0));
      set('issuer', this._names(1));
      set('subjectaltname', this.subjectAltName());
      set('infoAccess', this.infoAccess());
      set('ca', this.checkCA());
      const r = scope((s, W) => { const e = s.alloc(4); return W.nc_x509_pubkey(this._x, e); });
      if (r) {
        const pk = new PKey(r), id = pk.id;
        if (id === EVP.RSA) {
          set('modulus', td.decode(takeOut((s, W, lp) => W.nc_rsa_modulus_hex(pk.p, lp))));
          set('bits', X.nc_rsa_modulus_bits(pk.p));
          set('exponent', '0x' + BigInt.asUintN(64, BigInt(X.nc_rsa_exponent_word(pk.p))).toString(16));
          set('pubkey', ownBuf(takeOut((s, W, lp) => W.nc_rsa_pubkey_der(pk.p, lp))));
        } else if (id === EVP.EC) {
          const bits = X.nc_ec_order_bits(pk.p);
          if (bits > 0) set('bits', bits);
          const pt = takeOut((s, W, lp) => W.nc_ec_point(pk.p, X.nc_ec_conv_form(pk.p), lp));
          if (pt) set('pubkey', ownBuf(pt));
          const nid = X.nc_ec_curve_nid(pk.p);
          if (nid) {
            set('asn1Curve', cstrAt(X.nc_nid2sn(nid)) || undefined);
            set('nistCurve', cstrAt(X.nc_curve_nist(nid)) || undefined);
          }
        }
      }
      clearErrors();
      set('valid_from', this.validFrom());
      set('valid_to', this.validTo());
      set('fingerprint', this.fingerprint());
      set('fingerprint256', this.fingerprint256());
      set('fingerprint512', this.fingerprint512());
      set('ext_key_usage', this.keyUsage());
      set('serialNumber', this.serialNumber());
      set('raw', this.raw());
      return info;
    }
  }
  function parseX509(buf) {
    wasm();
    const d = viewBytes(buf);
    const r = scope((s, W) => { const e = s.alloc(4); const p = W.nc_x509_parse(s.put(d), d.length, e); return { p, e: dv().getUint32(e, true) }; });
    if (!r.p) throw cryptoErrorFromCode(r.e);
    return new X509Certificate(r.p);
  }

  // ---- TLS: SecureContext (src/crypto/crypto_context.cc) + the root store --------------------------
  // tls-wrap.js (internalBinding('tls_wrap')) drives libssl through the same wasm; tls_cb is how
  // OpenSSL's callbacks reach it (TLSWrap ids) or a SecureContext (the ticket-key callback).
  const tlsTargets = new Map();         // id -> WeakRef(TLSWrap | SecureContext)
  let tlsNextId = 1;
  let tlsDispatch = null;               // set by tls-wrap.js
  function tlsCallback(id, kind, a, b, c, d, e) {
    const ref = tlsTargets.get(id), obj = ref && ref.deref();
    if (!obj) return kind === 3 ? 1 : 0;
    if (kind === 12) return obj._ticketCallback(a, b);
    return tlsDispatch ? tlsDispatch(obj, kind, a, b, c, d, e) : 0;
  }
  // LoadBIO: a string (utf8) or an ArrayBufferView; anything else is "no BIO"
  function bioBytes(v) {
    if (typeof v === 'string') return utf8(v);
    if (ArrayBuffer.isView(v)) return viewBytes(v);
    return null;
  }
  function withBytes(bytes, fn) { return scope((s, W) => fn(s.put(bytes), bytes.length, s, W)); }
  const liveContexts = new WeakSet();
  class SecureContext {
    constructor() {
      this._sc = 0; this._id = tlsNextId++;
      liveContexts.add(this);
      tlsTargets.set(this._id, new WeakRef(this));
    }
    _ctx() { if (!this._sc || !X.nc_sc_live(this._sc)) throw nodeErr('ERR_CRYPTO_INVALID_STATE', 'SecureContext is closed'); return this._sc; }
    init(secureProtocol, minVersion, maxVersion) {
      wasm(); clearErrors();
      const r = scope((s, W) => {
        const st = s.alloc(4);
        const p = W.nc_sc_new(typeof secureProtocol === 'string' ? s.cstr(secureProtocol) : 0, minVersion | 0, maxVersion | 0, this._id, st);
        return { p, st: i32At(st) };
      });
      if (r.st === 1) throw nodeErr('ERR_TLS_INVALID_PROTOCOL_METHOD', 'SSLv2 methods disabled', TypeError);
      if (r.st === 2) throw nodeErr('ERR_TLS_INVALID_PROTOCOL_METHOD', 'SSLv3 methods disabled', TypeError);
      if (r.st === 3) throw nodeErr('ERR_TLS_INVALID_PROTOCOL_METHOD', `Unknown method: ${secureProtocol}`, TypeError);
      if (r.st === 4) throw cryptoError('SSL_CTX_new');
      if (r.st === 5) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Error generating ticket keys');
      if (this._sc) { untrack(this); X.nc_sc_free(this._sc); }
      this._sc = r.p;
      track(this, 'nc_sc_free', r.p);
    }
    setKey(key, passphrase) {
      const d = bioBytes(key);
      if (!d) return;
      clearErrors();
      const pass = typeof passphrase === 'string' ? utf8(passphrase) : null;
      const r = scope((s, W) => {
        const step = s.alloc(4);
        const ok = W.nc_sc_set_key(this._ctx(), s.put(d), d.length, pass ? s.put(pass) : 0, pass ? pass.length : 0, pass ? 1 : 0, step);
        return { ok, step: i32At(step) };
      });
      if (!r.ok) throw cryptoError(r.step === 1 ? 'PEM_read_bio_PrivateKey' : 'SSL_CTX_use_PrivateKey');
    }
    setCert(cert) {
      const d = bioBytes(cert);
      if (!d) return;
      const ok = withBytes(d, (p, n, s, W) => W.nc_sc_set_cert(this._ctx(), p, n));
      if (!ok) { const e = cryptoError('SSL_CTX_use_certificate_chain'); clearErrors(); throw e; }
      clearErrors();
    }
    addCACert(cert) { const d = bioBytes(cert); if (d) withBytes(d, (p, n, s, W) => W.nc_sc_add_ca(this._ctx(), p, n)); }
    setAllowPartialTrustChain() { X.nc_sc_partial_chain(this._ctx()); }
    addCRL(crl) {
      const d = bioBytes(crl);
      if (!d) return;
      if (!withBytes(d, (p, n, s, W) => W.nc_sc_add_crl(this._ctx(), p, n))) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to parse CRL');
    }
    addRootCerts() { X.nc_sc_add_root_certs(this._ctx()); }
    setCipherSuites(ciphers) {
      clearErrors();
      if (!scope((s, W) => W.nc_sc_set_ciphersuites(this._ctx(), s.cstr(ciphers)))) { const e = cryptoError('Failed to set ciphers'); clearErrors(); throw e; }
    }
    setCiphers(ciphers) {
      clearErrors();
      if (!scope((s, W) => W.nc_sc_set_ciphers(this._ctx(), s.cstr(ciphers)))) { const e = cryptoError('Failed to set ciphers'); clearErrors(); throw e; }
      clearErrors();
    }
    setSigalgs(sigalgs) {
      clearErrors();
      if (!scope((s, W) => W.nc_sc_set_sigalgs(this._ctx(), s.cstr(sigalgs)))) { const e = cryptoError(); clearErrors(); throw e; }
    }
    setECDHCurve(curve) {
      const c = String(curve);
      if (c !== 'auto' && !scope((s, W) => W.nc_sc_set_curves(this._ctx(), s.cstr(c)))) {
        clearErrors();
        throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Failed to set ECDH curve');
      }
    }
    setDHParam(dh) {
      let r;
      if (dh === true) r = X.nc_sc_set_dh(this._ctx(), 1, 0, 0);
      else {
        const d = bioBytes(dh);
        if (!d) return undefined;
        r = withBytes(d, (p, n, s, W) => W.nc_sc_set_dh(this._ctx(), 0, p, n));
      }
      if (r === -1) throw nodeErr('ERR_INVALID_ARG_VALUE', 'DH parameter is less than 1024 bits', TypeError);
      if (r === -2) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Error setting temp DH parameter');
      if (r === 2) return 'DH parameter is less than 2048 bits';
      return undefined;
    }
    setMinProto(v) { X.nc_sc_set_min_proto(this._ctx(), v | 0); }
    setMaxProto(v) { X.nc_sc_set_max_proto(this._ctx(), v | 0); }
    getMinProto() { return X.nc_sc_get_min_proto(this._ctx()) >>> 0; }
    getMaxProto() { return X.nc_sc_get_max_proto(this._ctx()) >>> 0; }
    setOptions(v) { X.nc_sc_set_options(this._ctx(), BigInt.asIntN(64, BigInt(Math.trunc(Number(v) || 0)))); }
    setSessionIdContext(sid) {
      const d = utf8(sid);
      const r = scope((s, W) => {
        const mp = s.alloc(4), ml = s.alloc(4);
        dv().setUint32(mp, 0, true);
        const ok = W.nc_sc_set_sid_ctx(this._ctx(), s.put(d), d.length, mp, ml);
        let msg = null;
        const p = dv().getUint32(mp, true);
        if (!ok && p) { msg = td.decode(u8().slice(p, p + dv().getUint32(ml, true))); W.nc_free(p); }
        return { ok, msg };
      });
      if (!r.ok) throw new TypeError(r.msg || 'SSL_CTX_set_session_id_context error');
    }
    setSessionTimeout(t) { X.nc_sc_set_timeout(this._ctx(), t | 0); }
    close() { if (this._sc) X.nc_sc_reset(this._sc); }
    loadPKCS12(pfx, pass) {
      if (arguments.length < 1) throw nodeErr('ERR_MISSING_ARGS', 'PFX certificate argument is mandatory', TypeError);
      const d = bioBytes(pfx);
      if (!d) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Unable to load PFX certificate');
      let pw = null;
      if (arguments.length >= 2) {
        if (!ArrayBuffer.isView(pass)) throw nodeErr('ERR_INVALID_ARG_TYPE', 'Pass phrase must be a buffer', TypeError);
        pw = viewBytes(pass);
      }
      const r = scope((s, W) => {
        const rp = s.alloc(4);
        dv().setUint32(rp, 0, true);
        const pb = pw ? s.put(concat([pw, new Uint8Array(1)])) : 0;
        const st = W.nc_sc_load_pkcs12(this._ctx(), s.put(d), d.length, pb, rp);
        return { st, reason: cstrAt(dv().getUint32(rp, true)) };
      });
      if (r.st === 1) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Unable to load private key from PFX data');
      if (r.st === 2) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'Unable to load certificate from PFX data');
      if (r.st === 3) throw nodeErr('ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported PKCS12 PFX data');
      if (r.st === 4) throw new Error(r.reason || 'Unknown error');
    }
    setTicketKeys(keys) {
      const k = viewBytes(keys);
      if (k.length !== 48) throw new RangeError('ticket keys must be 48 bytes');
      u8().set(k, X.nc_sc_ticket_keys(this._ctx()));
      return true;
    }
    getTicketKeys() { const p = X.nc_sc_ticket_keys(this._ctx()); return ownBuf(u8().slice(p, p + 48)); }
    enableTicketKeyCallback() { X.nc_sc_enable_ticket_cb(this._ctx()); }
    // TicketKeyCallback: io = [i32 r][i32 hmac_len][hmac 64][aes 16][name 16][iv 16]
    _ticketCallback(io, enc) {
      const name = ownBuf(u8().slice(io + 88, io + 104)), iv = ownBuf(u8().slice(io + 104, io + 120));
      let ret;
      try { ret = typeof this.ticketKeyCallback === 'function' ? this.ticketKeyCallback(name, iv, !!enc) : undefined; }
      catch (e) { reportUncaught(e); return 0; }
      if (!Array.isArray(ret)) return 0;
      const r = ret[0];
      if (typeof r !== 'number' || (r | 0) !== r) return 0;
      dv().setInt32(io, r, true);
      if (r < 0) return 1;
      const hmac = ret[1], aes = ret[2];
      if (!ArrayBuffer.isView(hmac) || !ArrayBuffer.isView(aes) || aes.byteLength !== 16) return 0;
      if (enc) {
        const n = ret[3], v = ret[4];
        if (!ArrayBuffer.isView(n) || !ArrayBuffer.isView(v) || n.byteLength !== 16 || v.byteLength !== 16) return 0;
        u8().set(viewBytes(n), io + 88); u8().set(viewBytes(v), io + 104);
      }
      const h = viewBytes(hmac).subarray(0, 64);
      dv().setInt32(io + 4, h.length, true);
      u8().set(h, io + 8); u8().set(viewBytes(aes), io + 72);
      return 1;
    }
    _der(issuer) {
      const x = X.nc_sc_cert(this._ctx(), issuer ? 1 : 0);
      if (!x) return null;
      const o = takeOut((s, W, lp) => W.nc_x509_text(x, 8, lp));
      X.nc_x509_free(x);
      return o ? ownBuf(o) : null;
    }
    getCertificate() { return this._der(false); }
    getIssuer() { return this._der(true); }
    // CtxGetter has a Signature: only a real SecureContext, not an object inheriting from one
    get _external() { if (!liveContexts.has(this)) throw new TypeError('Illegal invocation'); return this._sc; }
  }
  Object.assign(SecureContext, { kTicketKeyReturnIndex: 0, kTicketKeyHMACIndex: 1, kTicketKeyAESIndex: 2, kTicketKeyNameIndex: 3, kTicketKeyIVIndex: 4 });
  function reportUncaught(e) {
    const proc = realm.process || globalThis.process;
    if (proc && typeof proc.nextTick === 'function') proc.nextTick(() => { throw e; });
    else queueMicrotask(() => { throw e; });
  }
  const pemList = (o) => {
    if (!o) return [];
    const s = td.decode(o), out = [];
    const END = '-----END CERTIFICATE-----';
    for (let i = 0; ;) { const j = s.indexOf(END, i); if (j < 0) break; out.push(s.slice(s.indexOf('-----BEGIN', i), j + END.length) + String.fromCharCode(10)); i = j + END.length; }
    return out;
  };
  function getBundledRootCertificates() {
    wasm();
    const n = X.nc_root_cert_count(), out = [];
    for (let i = 0; i < n; i++) out.push(cstrAt(X.nc_root_cert(i)));
    return out;
  }
  function resetRootCertStore(certs) {
    wasm();
    if (!Array.isArray(certs)) throw new TypeError('certs must be an array');
    const parts = [];
    for (const c of certs) {
      const b = typeof c === 'string' ? utf8(c) : ArrayBuffer.isView(c) ? viewBytes(c) : null;
      if (!b) continue;
      const h = new Uint8Array(4); new DataView(h.buffer).setUint32(0, b.length, true);
      parts.push(h, b);
    }
    const all = concat(parts);
    const r = all.length ? withBytes(all, (p, n, s, W) => W.nc_reset_root_store(p, n)) : X.nc_reset_root_store(0, 0);
    if (r < 0) throw nodeErr('ERR_CRYPTO_OPERATION_FAILED', 'No valid certificates found in the provided array');
  }
  function getUserRootCertificates() { wasm(); return pemList(takeOut((s, W, lp) => W.nc_user_roots_pem(lp))); }
  function getSSLCiphers() {
    wasm();
    const o = takeOut((s, W, lp) => W.nc_ssl_ciphers(lp));
    if (!o) throw cryptoError('SSL_CTX_new');
    return td.decode(o).split(String.fromCharCode(10)).filter(Boolean);
  }
  // what tls-wrap.js needs from this binding (one wasm instance, one error model)
  const tlsInternals = {
    wasm, u8, dv, scope, takeOut, cstrAt, td, utf8, viewBytes, ownBuf, concat, i32At,
    clearErrors, cryptoError, decorate, nodeErr, reportUncaught,
    targets: tlsTargets, newId: () => tlsNextId++,
    setDispatch: (fn) => { tlsDispatch = fn; },
    SecureContext, X509Certificate, track, untrack,
    x509From: (p) => new X509Certificate(p),
  };

  // ---- SPKAC (crypto.Certificate) ---------------------------------------------------------------------
  function spkacInput(v) {
    const d = viewBytes(v);
    if (d.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'spkac is too large', RangeError);
    return d;
  }
  function certVerifySpkac(v) { wasm(); const d = spkacInput(v); if (!d.length) return ''; return scope((s, W) => W.nc_spkac_verify(s.put(d), d.length)) === 1; }
  function certExportPublicKey(v) { wasm(); const d = spkacInput(v); if (!d.length) return ''; const o = takeOut((s, W, lp) => W.nc_spkac_pubkey(s.put(d), d.length, lp)); return o ? ownBuf(o) : ''; }
  function certExportChallenge(v) { wasm(); const d = spkacInput(v); if (!d.length) return ''; const o = takeOut((s, W, lp) => W.nc_spkac_challenge(s.put(d), d.length, lp)); return o ? ownBuf(o) : ''; }


  // ---- ciphers --------------------------------------------------------------------------------
  function cipherInfoOf(name) {
    return scope((s, W) => {
      const o = s.alloc(20);
      if (W.nc_cipher_info(s.cstr(name), o) < 0) return null;
      const d = dv();
      return { key: d.getInt32(o, true), iv: d.getInt32(o + 4, true), block: d.getInt32(o + 8, true), mode: d.getInt32(o + 12, true), nid: d.getInt32(o + 16, true) };
    });
  }
  const isAuthMode = (info) => info.mode === MODE.GCM || info.mode === MODE.CCM || info.mode === MODE.OCB || info.nid === NID_chacha20_poly1305;
  const validGcmTag = (n) => n === 4 || n === 8 || (n >= 12 && n <= 16);

  // getCipherInfo(info, nameOrNid, keyLength?, ivLength?)
  function getCipherInfo(info, nameOrNid, keyLength, ivLength) {
    wasm(); clearErrors();
    let name;
    if (typeof nameOrNid === 'string') name = nameOrNid;
    else { name = cstrAt(X.nc_cipher_name_by_nid(nameOrNid | 0)); if (!name) return undefined; }
    const ci = cipherInfoOf(name);
    if (!ci) return undefined;
    let keyLen = ci.key, ivLen = ci.iv;
    const isInt = (v) => typeof v === 'number' && (v | 0) === v;
    if (isInt(keyLength) || isInt(ivLength)) {
      const ok = scope((s, W) => {
        const ctx = W.nc_cipher_new(s.cstr(name), 1);
        if (!ctx) return false;
        try {
          if (isInt(keyLength)) { if (!W.nc_cipher_set_keylen(ctx, keyLength)) return false; keyLen = keyLength; }
          if (isInt(ivLength)) {
            if (ci.mode === MODE.CCM) { if (ivLength < 7 || ivLength > 13) return false; }
            else if (ci.mode === MODE.GCM || ci.mode === MODE.OCB) { if (!W.nc_cipher_set_ivlen(ctx, ivLength)) return false; }
            else if (ivLength !== ci.iv) return false;
            ivLen = ivLength;
          }
          return true;
        } finally { W.nc_cipher_free(ctx); }
      });
      clearErrors();
      if (!ok) return undefined;
    }
    const label = MODE_LABEL[ci.mode];
    if (label) info.mode = label;
    // node's Cipher::getName: OpenSSL's short name for the nid, lowercased ('id-aes128-gcm')
    info.name = (cstrAt(X.nc_cipher_name_by_nid(ci.nid)) || name).toLowerCase();
    info.nid = ci.nid;
    if (ci.mode !== MODE.STREAM) info.blockSize = ci.block;
    if (ivLen !== 0) info.ivLength = ivLen;
    info.keyLength = keyLen;
    return info;
  }

  const kCipher = 0, kDecipher = 1;
  const kAuthTagUnknown = 0, kAuthTagKnown = 1, kAuthTagPassedToOpenSSL = 2;
  class CipherBase {
    constructor(isCipher) {
      this._kind = isCipher === true ? kCipher : kDecipher;
      this._ctx = 0; this._authTagLen = kNoAuthTagLength; this._tag = null;
      this._tagState = kAuthTagUnknown; this._pendingAuthFailed = false; this._maxMsg = INT_MAX;
      this._info = null;
    }
    // CipherBase::Init: key and iv from the password (EVP_BytesToKey, MD5, one round)
    init(cipherType, password, authTagLength) {
      wasm(); clearErrors();
      const name = String(cipherType);
      const pass = viewBytes(password);
      if (pass.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'password is too large', RangeError);
      const tagLen = typeof authTagLength === 'number' && authTagLength >= 0 ? authTagLength >>> 0 : kNoAuthTagLength;
      const info = cipherInfoOf(name);
      if (!info) throw nodeErr('ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher');
      const { key, iv } = scope((s2, W) => {
        const k = s2.alloc(64), v = s2.alloc(16);
        W.nc_bytes_to_key(s2.cstr(name), s2.put(pass), pass.length, k, v);
        return { key: s2.read(k, info.key), iv: s2.read(v, info.iv) };
      });
      if (this._kind === kCipher && (info.mode === MODE.CTR || info.mode === MODE.GCM || info.mode === MODE.CCM)) {
        emitWarning(`Use Cipheriv for counter mode of ${name}`);
      }
      this._commonInit(name, info, key, iv, tagLen);
    }
    initiv(cipherType, key, iv, authTagLength) {
      wasm(); clearErrors();
      const name = String(cipherType);
      const keyBytes = secretBytes(key);
      if (keyBytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'key is too big', RangeError);
      const ivBytes = iv === null || iv === undefined ? new Uint8Array(0) : viewBytes(iv);
      if (ivBytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'iv is too big', RangeError);
      const tagLen = typeof authTagLength === 'number' && authTagLength >= 0 ? authTagLength >>> 0 : kNoAuthTagLength;
      const info = cipherInfoOf(name);
      if (!info) throw nodeErr('ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher');
      const hasIv = ivBytes.length > 0;
      if (!hasIv && info.iv !== 0) throw nodeErr('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector', TypeError);
      if (!isAuthMode(info) && hasIv && ivBytes.length !== info.iv) throw nodeErr('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector', TypeError);
      if (info.nid === NID_chacha20_poly1305 && ivBytes.length > 12) throw nodeErr('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector', TypeError);
      this._commonInit(name, info, keyBytes, ivBytes, tagLen);
    }
    _commonInit(name, info, key, iv, tagLen) {
      const W = X, enc = this._kind === kCipher ? 1 : 0;
      this._info = info;
      const ctx = scope((s) => W.nc_cipher_new(s.cstr(name), enc));
      if (!ctx) throw cryptoError('Failed to initialize cipher');
      this._ctx = ctx; track(this, 'nc_cipher_free', ctx);
      if (isAuthMode(info)) this._initAuthenticated(name, iv.length, tagLen);
      if (!W.nc_cipher_set_keylen(ctx, key.length)) {
        this._free();
        throw nodeErr('ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length', RangeError);
      }
      const ok = scope((s) => W.nc_cipher_init(ctx, s.put(key), iv.length ? s.put(iv) : 0, enc));
      if (!ok) throw cryptoError('Failed to initialize cipher');
    }
    _initAuthenticated(name, ivLen, tagLen) {
      const W = X, ctx = this._ctx, mode = this._info.mode;
      if (!W.nc_cipher_set_ivlen(ctx, ivLen)) throw nodeErr('ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector', TypeError);
      if (mode === MODE.GCM) {
        if (tagLen !== kNoAuthTagLength) {
          if (!validGcmTag(tagLen)) throw nodeErr('ERR_CRYPTO_INVALID_AUTH_TAG', `Invalid authentication tag length: ${tagLen}`, TypeError);
          this._authTagLen = tagLen;
        }
        return;
      }
      if (tagLen === kNoAuthTagLength) {
        if (this._info.nid === NID_chacha20_poly1305) tagLen = 16;
        else throw nodeErr('ERR_CRYPTO_INVALID_AUTH_TAG', `authTagLength required for ${name}`, TypeError);
      }
      if (!W.nc_cipher_set_taglen(ctx, tagLen)) throw nodeErr('ERR_CRYPTO_INVALID_AUTH_TAG', `Invalid authentication tag length: ${tagLen}`, TypeError);
      this._authTagLen = tagLen;
      if (mode === MODE.CCM) {
        this._maxMsg = INT_MAX;
        if (ivLen === 12) this._maxMsg = 16777215;
        if (ivLen === 13) this._maxMsg = 65535;
      }
    }
    _free() { if (this._ctx) { untrack(this); X.nc_cipher_free(this._ctx); this._ctx = 0; } }
    _isAuth() { return !!this._info && isAuthMode(this._info); }
    _passTag() {
      if (this._tagState === kAuthTagKnown) {
        const ok = scope((s, W) => W.nc_cipher_set_tag(this._ctx, s.put(this._tag), this._tag.length));
        if (!ok) return false;
        this._tagState = kAuthTagPassedToOpenSSL;
      }
      return true;
    }
    update(data, enc) {
      const bytes = dataBytes(data, enc);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'data is too long', RangeError);
      if (!this._ctx) throw cryptoError('Trying to add data in unsupported state');
      clearErrors();
      const mode = this._info.mode;
      if (mode === MODE.CCM && bytes.length > this._maxMsg) throw nodeErr('ERR_CRYPTO_INVALID_MESSAGELEN', 'Invalid message length', RangeError);
      if (this._kind === kDecipher && this._isAuth()) this._passTag();
      const out = scope((s, W) => {
        const block = W.nc_cipher_block(this._ctx);
        const o = s.alloc(bytes.length + 2 * block + 16); // key-wrap modes write up to len+15
        const n = W.nc_cipher_update(this._ctx, o, s.put(bytes), bytes.length);
        if (n < 0) {
          // CCM: a wrong tag fails the update; final() reports it
          if (this._kind === kDecipher && mode === MODE.CCM) { this._pendingAuthFailed = true; return new Uint8Array(0); }
          return null;
        }
        return s.read(o, n);
      });
      if (!out) throw cryptoError('Trying to add data in unsupported state');
      return ownBuf(out);
    }
    final() {
      if (!this._ctx) throw nodeErr('ERR_CRYPTO_INVALID_STATE', 'Invalid state');
      clearErrors();
      const isAuth = this._isAuth(), mode = this._info.mode;
      if (this._kind === kDecipher && isAuth) this._passTag();
      let ok, out = new Uint8Array(0);
      if (this._kind === kDecipher && mode === MODE.CCM) ok = !this._pendingAuthFailed;
      else {
        const r = scope((s, W) => {
          const o = s.alloc(Math.max(W.nc_cipher_block(this._ctx), 16));
          const n = W.nc_cipher_final(this._ctx, o);
          return n < 0 ? null : s.read(o, n);
        });
        ok = r !== null;
        if (ok) out = r;
        if (ok && this._kind === kCipher && isAuth) {
          if (this._authTagLen === kNoAuthTagLength) this._authTagLen = 16;
          const tag = scope((s, W) => { const t = s.alloc(this._authTagLen); return W.nc_cipher_get_tag(this._ctx, t, this._authTagLen) ? s.read(t, this._authTagLen) : null; });
          ok = tag !== null;
          if (ok) this._tag = tag;
        }
      }
      let err = null;
      if (!ok) err = cryptoError(isAuth ? 'Unsupported state or unable to authenticate data' : 'Unsupported state');
      this._free();
      if (err) throw err;
      return ownBuf(out);
    }
    setAutoPadding(ap) {
      if (!this._ctx) return false;
      const r = X.nc_cipher_set_padding(this._ctx, arguments.length < 1 || ap === true ? 1 : 0) === 1;
      clearErrors();
      return r;
    }
    getAuthTag() {
      if (this._ctx || this._kind !== kCipher || this._authTagLen === kNoAuthTagLength || !this._tag) return undefined;
      return ownBuf(this._tag);
    }
    setAuthTag(tag) {
      if (!this._ctx || !this._isAuth() || this._kind !== kDecipher || this._tagState !== kAuthTagUnknown) return false;
      const t = viewBytes(tag);
      if (t.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buffer is too big', RangeError);
      const len = t.length, mode = this._info.mode;
      const valid = mode === MODE.GCM
        ? (this._authTagLen === kNoAuthTagLength || this._authTagLen === len) && validGcmTag(len)
        : this._authTagLen === len;
      if (!valid) throw nodeErr('ERR_CRYPTO_INVALID_AUTH_TAG', `Invalid authentication tag length: ${len}`, TypeError);
      if (mode === MODE.GCM && this._authTagLen === kNoAuthTagLength && len !== 16 && cliOption('--pending-deprecation')) {
        emitWarning('Using AES-GCM authentication tags of less than 128 bits without specifying the authTagLength option when initializing decryption is deprecated.', 'DeprecationWarning', 'DEP0182');
      }
      this._authTagLen = len; this._tagState = kAuthTagKnown; this._tag = copy(t);
      return true;
    }
    setAAD(data, plaintextLength) {
      if (!this._ctx || !this._isAuth()) return false;
      const bytes = viewBytes(data);
      if (bytes.length > INT_MAX) throw nodeErr('ERR_OUT_OF_RANGE', 'buffer is too big', RangeError);
      clearErrors();
      const W = X, mode = this._info.mode;
      if (mode === MODE.CCM) {
        if (plaintextLength < 0) throw nodeErr('ERR_MISSING_ARGS', 'options.plaintextLength required for CCM mode with AAD', TypeError);
        if (plaintextLength > this._maxMsg) throw nodeErr('ERR_CRYPTO_INVALID_MESSAGELEN', 'Invalid message length', RangeError);
        if (this._kind === kDecipher && !this._passTag()) { clearErrors(); return false; }
        if (W.nc_cipher_update(this._ctx, 0, 0, plaintextLength) < 0) { clearErrors(); return false; }
      }
      const r = scope((s) => W.nc_cipher_aad(this._ctx, s.put(bytes), bytes.length) === 1);
      clearErrors();
      return r;
    }
  }

  // ---- misc -----------------------------------------------------------------------------------
  function timingEq(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
  function timingSafeEqual(a, b) {
    if (!isBufferSource(a)) throw nodeErr('ERR_INVALID_ARG_TYPE', 'The "buf1" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.', TypeError);
    if (!isBufferSource(b)) throw nodeErr('ERR_INVALID_ARG_TYPE', 'The "buf2" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.', TypeError);
    const x = viewBytes(a), y = viewBytes(b);
    if (x.length !== y.length) throw nodeErr('ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH', 'Input buffers must have the same byte length', RangeError);
    return timingEq(x, y);
  }
  function list(which) { const W = wasm(); const p = W.nc_list(which); const s = cstrAt(p); W.nc_free(p); return s ? s.split('\n').filter(Boolean) : []; }

  // ---- what is not there yet: loads, throws by name when used ----------------------------------
  const unavailableClass = (name, what) => {
    const C = class { constructor() { throw unavailable(what); } };
    Object.defineProperty(C, 'name', { value: name });
    return C;
  };
  const unavailableFn = (name, what) => {
    const f = function () { throw unavailable(what); };
    Object.defineProperty(f, 'name', { value: name });
    return f;
  };

  // ---- constants (node v22 src/crypto + OpenSSL 3.0 values) ------------------------------------
  const kCryptoJobAsync = 0, kCryptoJobSync = 1;
  const kKeyTypeSecret = 0, kKeyTypePublic = 1, kKeyTypePrivate = 2;
  const kSignJobModeSign = 0, kSignJobModeVerify = 1;

  return {
    // constants
    kCryptoJobAsync, kCryptoJobSync,
    kKeyTypeSecret, kKeyTypePublic, kKeyTypePrivate,
    kKeyFormatDER: 0, kKeyFormatPEM: 1, kKeyFormatJWK: 2,
    kKeyEncodingPKCS1: 0, kKeyEncodingPKCS8: 1, kKeyEncodingSPKI: 2, kKeyEncodingSEC1: 3,
    kSigEncDER: 0, kSigEncP1363: 1,
    kSignJobModeSign, kSignJobModeVerify,
    kWebCryptoKeyFormatRaw: 0, kWebCryptoKeyFormatPKCS8: 1, kWebCryptoKeyFormatSPKI: 2, kWebCryptoKeyFormatJWK: 3,
    kWebCryptoCipherEncrypt: 0, kWebCryptoCipherDecrypt: 1,
    kKeyVariantRSA_SSA_PKCS1_v1_5: 0, kKeyVariantRSA_PSS: 1, kKeyVariantRSA_OAEP: 2,
    kKeyVariantAES_CTR_128: 0, kKeyVariantAES_CTR_192: 1, kKeyVariantAES_CTR_256: 2,
    kKeyVariantAES_CBC_128: 3, kKeyVariantAES_CBC_192: 4, kKeyVariantAES_CBC_256: 5,
    kKeyVariantAES_GCM_128: 6, kKeyVariantAES_GCM_192: 7, kKeyVariantAES_GCM_256: 8,
    kKeyVariantAES_KW_128: 9, kKeyVariantAES_KW_192: 10, kKeyVariantAES_KW_256: 11,
    EVP_PKEY_ED25519: 1087, EVP_PKEY_ED448: 1088, EVP_PKEY_X25519: 1034, EVP_PKEY_X448: 1035,
    OPENSSL_EC_NAMED_CURVE: 1, OPENSSL_EC_EXPLICIT_CURVE: 0,
    RSA_PKCS1_PSS_PADDING: 6,
    X509_CHECK_FLAG_ALWAYS_CHECK_SUBJECT: 0x1, X509_CHECK_FLAG_NO_WILDCARDS: 0x2,
    X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS: 0x4, X509_CHECK_FLAG_MULTI_LABEL_WILDCARDS: 0x8,
    X509_CHECK_FLAG_SINGLE_LABEL_SUBDOMAINS: 0x10, X509_CHECK_FLAG_NEVER_CHECK_SUBJECT: 0x20,

    // digests, MACs, KDFs
    Hash, Hmac, HashJob, HmacJob, oneShotDigest,
    getCachedAliases: () => Object.create(null),
    PBKDF2Job, ScryptJob, HKDFJob,
    // ciphers
    CipherBase, getCipherInfo,
    getHashes: () => list(0), getCiphers: () => list(1), getCurves: () => list(2),
    // random
    RandomBytesJob, RandomPrimeJob, CheckPrimeJob,
    secureBuffer: (n) => new Uint8Array(n >>> 0),
    secureHeapUsed: () => undefined,
    // keys
    KeyObjectHandle, createNativeKeyObjectClass, SecretKeyGenJob,
    // misc
    timingSafeEqual,
    getFipsCrypto: () => 0,
    testFipsCrypto: () => 0,
    setFipsCrypto: (on) => { if (on) throw nodeErr('ERR_CRYPTO_FIPS_FORCED', 'Cannot set FIPS mode in a non-FIPS build.'); },
    getOpenSSLSecLevelCrypto: () => 1,

    // milestone 2: asymmetric keys, signatures, RSA ciphers, ECDH/DH, webcrypto jobs, X509, SPKAC
    RsaKeyPairGenJob, DsaKeyPairGenJob, EcKeyPairGenJob, NidKeyPairGenJob, DhKeyPairGenJob,
    Sign, Verify, SignJob,
    publicEncrypt: (...a) => pkCipher(0, a),
    privateDecrypt: (...a) => pkCipher(1, a),
    privateEncrypt: (...a) => pkCipher(2, a),
    publicDecrypt: (...a) => pkCipher(3, a),
    ECDH, ECDHConvertKey, ECDHBitsJob,
    DiffieHellman, DiffieHellmanGroup, statelessDH,
    AESCipherJob, RSACipherJob, ECKeyExportJob, RSAKeyExportJob,
    parseX509,
    certVerifySpkac, certExportPublicKey, certExportChallenge,

    // TLS (milestone 3): SecureContext + root stores; TLSWrap is tls-wrap.js
    SecureContext, getSSLCiphers,
    getBundledRootCertificates,
    getExtraCACertificates: () => [],
    getSystemCACertificates: () => [],
    getUserRootCertificates, resetRootCertStore,
    startLoadingCertificatesOffThread: () => {},
    // tls-wrap.js reaches the same wasm through this (not a node binding member)
    [Symbol.for('walios.crypto.tls')]: tlsInternals,
  };
}

module.exports = { makeCryptoBinding };
