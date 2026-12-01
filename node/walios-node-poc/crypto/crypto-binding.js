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
      (imports[i.module] = imports[i.module] || {})[i.name] = i.kind === 'function' ? (wasi[i.name] || (() => 8)) : undefined;
    }
    const inst = new WebAssembly.Instance(mod, imports);
    X = inst.exports;
    if (typeof X._initialize === 'function') X._initialize();
    return X;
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
  // node's ThrowCryptoError: the OpenSSL error's text if there is one (else `msg`), decorated
  // with .library/.reason/.code as crypto_util.cc's error::Decorate does. Clears the queue.
  function cryptoError(msg) {
    const W = wasm();
    return scope((s) => {
      const buf = s.alloc(256);
      const e = W.nc_err(buf, 256) >>> 0;
      const text = e ? cstrAt(buf) : (msg != null ? msg : 'error:00000000:lib(0)::reason(0)');
      const err = new Error(text);
      if (e) {
        const lib = cstrAt(W.nc_err_lib(e)), reason = cstrAt(W.nc_err_reason(e));
        if (lib) err.library = lib;
        if (reason) {
          err.reason = reason;
          const ln = (e & 0x80000000) ? 2 : ((e >>> 23) & 0xff);
          const libName = OSSL_LIBS[ln] || '';
          const prefix = libName === 'SSL' ? '' : 'OSSL_';
          err.code = 'ERR_' + prefix + (libName ? libName + '_' : '') + reason.replace(/ /g, '_').toUpperCase();
        }
      }
      W.nc_err_clear();
      return err;
    });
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
  function secretBytes(v) {
    if (typeof v === 'string') return new Uint8Array(B().from(v, 'utf8'));
    if (isBufferSource(v)) return viewBytes(v);
    if (v instanceof KeyObjectHandle) return v._secret();
    return new Uint8Array(0);
  }
  function encodeOut(bytes, enc, def) {
    const e = normEnc(enc, def);
    const buf = B().from(bytes.buffer ? bytes : new Uint8Array(bytes));
    return e === 'buffer' ? buf : buf.toString(e);
  }
  const toArrayBuffer = (bytes) => { const ab = new ArrayBuffer(bytes.length); new Uint8Array(ab).set(bytes); return ab; };

  // ---- digests ----------------------------------------------------------------------------
  const isXofName = (n) => /^shake-?(128|256)$/i.test(n);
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
  class KeyObjectHandle {
    constructor() { this._type = undefined; this._key = null; }
    init(type, ...args) {
      if (type === kKeyTypeSecret) { this._type = kKeyTypeSecret; this._key = copy(viewBytes(args[0])); return; }
      throw unavailable(type === kKeyTypePublic ? 'crypto public keys' : 'crypto private keys');
    }
    _secret() { if (this._type !== kKeyTypeSecret) throw unavailable('crypto asymmetric keys'); return this._key; }
    getSymmetricKeySize() { return this._secret().length; }
    export() { return B().from(this._secret()); }
    exportJwk(target, handleRsaPss) {
      if (this._type !== kKeyTypeSecret) throw unavailable('crypto asymmetric key JWK export');
      target.k = B().from(this._key).toString('base64url');
      return target;
    }
    initJwk(jwk) {
      if (!jwk || typeof jwk.kty !== 'string') throw nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK format', TypeError);
      if (jwk.kty !== 'oct') throw unavailable('crypto asymmetric JWK keys');
      if (typeof jwk.k !== 'string') throw nodeErr('ERR_CRYPTO_INVALID_JWK', 'Invalid JWK secret key format', TypeError);
      this._type = kKeyTypeSecret; this._key = new Uint8Array(B().from(jwk.k, 'base64'));
      return kKeyTypeSecret;
    }
    equals(other) {
      const a = this._secret(), b = other._secret();
      return a.length === b.length && timingEq(a, b);
    }
    getAsymmetricKeyType() { throw unavailable('crypto asymmetric keys'); }
    checkEcKeyData() { throw unavailable('crypto EC keys'); }
    initECRaw() { throw unavailable('crypto EC keys'); }
    initEDRaw() { throw unavailable('crypto Ed25519/Ed448/X25519/X448 keys'); }
    keyDetail() { throw unavailable('crypto asymmetric keys'); }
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
    }
  }
  const createNativeKeyObjectClass = (cb) => cb(NativeKeyObject);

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
    // createCipher/createDecipher (EVP_BytesToKey) were removed from node 22's public API
    init() { throw unavailable('crypto.createCipher (password-derived keys)'); }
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
        const o = s.alloc(bytes.length + block);
        const n = W.nc_cipher_update(this._ctx, o, s.put(bytes), bytes.length);
        if (n < 0) {
          // CCM: a wrong tag fails the update; final() reports it
          if (this._kind === kDecipher && mode === MODE.CCM) { this._pendingAuthFailed = true; return new Uint8Array(0); }
          return null;
        }
        return s.read(o, n);
      });
      if (!out) throw cryptoError('Trying to add data in unsupported state');
      return B().from(out);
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
      return B().from(out);
    }
    setAutoPadding(ap) {
      if (!this._ctx) return false;
      const r = X.nc_cipher_set_padding(this._ctx, arguments.length < 1 || ap === true ? 1 : 0) === 1;
      clearErrors();
      return r;
    }
    getAuthTag() {
      if (this._ctx || this._kind !== kCipher || this._authTagLen === kNoAuthTagLength || !this._tag) return undefined;
      return B().from(this._tag);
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

    // not yet (milestone 2+): present so lib/ loads, named errors when used
    AESCipherJob: unavailableClass('AESCipherJob', 'crypto.subtle AES'),
    RSACipherJob: unavailableClass('RSACipherJob', 'crypto.subtle RSA-OAEP'),
    RSAKeyExportJob: unavailableClass('RSAKeyExportJob', 'crypto.subtle RSA key export'),
    ECKeyExportJob: unavailableClass('ECKeyExportJob', 'crypto.subtle EC key export'),
    ECDHBitsJob: unavailableClass('ECDHBitsJob', 'crypto ECDH'),
    ECDH: unavailableClass('ECDH', 'crypto.createECDH'),
    ECDHConvertKey: unavailableFn('ECDHConvertKey', 'crypto.ECDH.convertKey'),
    DiffieHellman: unavailableClass('DiffieHellman', 'crypto.createDiffieHellman'),
    DiffieHellmanGroup: unavailableClass('DiffieHellmanGroup', 'crypto.getDiffieHellman'),
    statelessDH: unavailableFn('statelessDH', 'crypto.diffieHellman'),
    RsaKeyPairGenJob: unavailableClass('RsaKeyPairGenJob', 'crypto.generateKeyPair (RSA)'),
    DsaKeyPairGenJob: unavailableClass('DsaKeyPairGenJob', 'crypto.generateKeyPair (DSA)'),
    EcKeyPairGenJob: unavailableClass('EcKeyPairGenJob', 'crypto.generateKeyPair (EC)'),
    NidKeyPairGenJob: unavailableClass('NidKeyPairGenJob', 'crypto.generateKeyPair (Ed/X25519, Ed/X448)'),
    DhKeyPairGenJob: unavailableClass('DhKeyPairGenJob', 'crypto.generateKeyPair (DH)'),
    Sign: unavailableClass('Sign', 'crypto.createSign'),
    Verify: unavailableClass('Verify', 'crypto.createVerify'),
    SignJob: unavailableClass('SignJob', 'crypto.sign/crypto.verify'),
    publicEncrypt: unavailableFn('publicEncrypt', 'crypto.publicEncrypt'),
    publicDecrypt: unavailableFn('publicDecrypt', 'crypto.publicDecrypt'),
    privateEncrypt: unavailableFn('privateEncrypt', 'crypto.privateEncrypt'),
    privateDecrypt: unavailableFn('privateDecrypt', 'crypto.privateDecrypt'),
    parseX509: unavailableFn('parseX509', 'crypto.X509Certificate'),
    certExportChallenge: unavailableFn('certExportChallenge', 'crypto.Certificate'),
    certExportPublicKey: unavailableFn('certExportPublicKey', 'crypto.Certificate'),
    certVerifySpkac: unavailableFn('certVerifySpkac', 'crypto.Certificate'),
    SecureContext: unavailableClass('SecureContext', 'tls.createSecureContext'),
    getSSLCiphers: unavailableFn('getSSLCiphers', 'tls.getCiphers'),
    getBundledRootCertificates: unavailableFn('getBundledRootCertificates', 'tls.rootCertificates'),
    getExtraCACertificates: unavailableFn('getExtraCACertificates', 'tls extra CA certificates'),
    getSystemCACertificates: unavailableFn('getSystemCACertificates', 'tls system CA certificates'),
    getUserRootCertificates: unavailableFn('getUserRootCertificates', 'tls user root certificates'),
    resetRootCertStore: unavailableFn('resetRootCertStore', 'tls root certificate store'),
    startLoadingCertificatesOffThread: () => {},
  };
}

module.exports = { makeCryptoBinding };
