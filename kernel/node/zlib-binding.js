'use strict';
// internalBinding('zlib') for walios-node: node's own lib/zlib.js runs unmodified over this
// binding, which is node v22's src/node_zlib.cc. The C++ CompressionStream<> half (argument
// checks, write-in-progress / pending-close state, write results, onerror and write callbacks,
// sync vs async writes) is here in JS; the compression contexts (ZlibContext, Brotli*Context,
// Zstd*Context) are zlibwasm/nzlib.c over zlib 1.3.1, brotli 1.1.0 and zstd 1.5.7 -- the
// versions node v22.23.2 bundles -- in zlib.wasm, a standalone wasm32-wasip1 reactor with its
// own memory, loaded synchronously on first use through realm.loadWasm('zlib.wasm').
//
// Each write copies the caller's input window into wasm memory, runs the context once and
// copies what it produced back into the caller's output window. An async write() does the work
// as a loop completion (libuv's threadpool work + AfterThreadPoolWork, in one step), so the
// process stays alive until its callback has run.

// node_zlib.cc DefineZlibConstants (node v22.23.2: zlib 1.3.1, brotli 1.1.0, zstd 1.5.7)
const constants = {"Z_NO_FLUSH":0,"Z_PARTIAL_FLUSH":1,"Z_SYNC_FLUSH":2,"Z_FULL_FLUSH":3,"Z_FINISH":4,"Z_BLOCK":5,"Z_OK":0,"Z_STREAM_END":1,"Z_NEED_DICT":2,"Z_ERRNO":-1,"Z_STREAM_ERROR":-2,"Z_DATA_ERROR":-3,"Z_MEM_ERROR":-4,"Z_BUF_ERROR":-5,"Z_VERSION_ERROR":-6,"Z_NO_COMPRESSION":0,"Z_BEST_SPEED":1,"Z_BEST_COMPRESSION":9,"Z_DEFAULT_COMPRESSION":-1,"Z_FILTERED":1,"Z_HUFFMAN_ONLY":2,"Z_RLE":3,"Z_FIXED":4,"Z_DEFAULT_STRATEGY":0,"ZLIB_VERNUM":4880,"DEFLATE":1,"INFLATE":2,"GZIP":3,"GUNZIP":4,"DEFLATERAW":5,"INFLATERAW":6,"UNZIP":7,"BROTLI_DECODE":8,"BROTLI_ENCODE":9,"ZSTD_DECOMPRESS":11,"ZSTD_COMPRESS":10,"Z_MIN_WINDOWBITS":8,"Z_MAX_WINDOWBITS":15,"Z_DEFAULT_WINDOWBITS":15,"Z_MIN_CHUNK":64,"Z_MAX_CHUNK":Infinity,"Z_DEFAULT_CHUNK":16384,"Z_MIN_MEMLEVEL":1,"Z_MAX_MEMLEVEL":9,"Z_DEFAULT_MEMLEVEL":8,"Z_MIN_LEVEL":-1,"Z_MAX_LEVEL":9,"Z_DEFAULT_LEVEL":-1,"BROTLI_OPERATION_PROCESS":0,"BROTLI_OPERATION_FLUSH":1,"BROTLI_OPERATION_FINISH":2,"BROTLI_OPERATION_EMIT_METADATA":3,"BROTLI_PARAM_MODE":0,"BROTLI_MODE_GENERIC":0,"BROTLI_MODE_TEXT":1,"BROTLI_MODE_FONT":2,"BROTLI_DEFAULT_MODE":0,"BROTLI_PARAM_QUALITY":1,"BROTLI_MIN_QUALITY":0,"BROTLI_MAX_QUALITY":11,"BROTLI_DEFAULT_QUALITY":11,"BROTLI_PARAM_LGWIN":2,"BROTLI_MIN_WINDOW_BITS":10,"BROTLI_MAX_WINDOW_BITS":24,"BROTLI_LARGE_MAX_WINDOW_BITS":30,"BROTLI_DEFAULT_WINDOW":22,"BROTLI_PARAM_LGBLOCK":3,"BROTLI_MIN_INPUT_BLOCK_BITS":16,"BROTLI_MAX_INPUT_BLOCK_BITS":24,"BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING":4,"BROTLI_PARAM_SIZE_HINT":5,"BROTLI_PARAM_LARGE_WINDOW":6,"BROTLI_PARAM_NPOSTFIX":7,"BROTLI_PARAM_NDIRECT":8,"BROTLI_DECODER_RESULT_ERROR":0,"BROTLI_DECODER_RESULT_SUCCESS":1,"BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT":2,"BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT":3,"BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION":0,"BROTLI_DECODER_PARAM_LARGE_WINDOW":1,"BROTLI_DECODER_NO_ERROR":0,"BROTLI_DECODER_SUCCESS":1,"BROTLI_DECODER_NEEDS_MORE_INPUT":2,"BROTLI_DECODER_NEEDS_MORE_OUTPUT":3,"BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE":-1,"BROTLI_DECODER_ERROR_FORMAT_RESERVED":-2,"BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE":-3,"BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET":-4,"BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME":-5,"BROTLI_DECODER_ERROR_FORMAT_CL_SPACE":-6,"BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE":-7,"BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT":-8,"BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1":-9,"BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2":-10,"BROTLI_DECODER_ERROR_FORMAT_TRANSFORM":-11,"BROTLI_DECODER_ERROR_FORMAT_DICTIONARY":-12,"BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS":-13,"BROTLI_DECODER_ERROR_FORMAT_PADDING_1":-14,"BROTLI_DECODER_ERROR_FORMAT_PADDING_2":-15,"BROTLI_DECODER_ERROR_FORMAT_DISTANCE":-16,"BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET":-19,"BROTLI_DECODER_ERROR_INVALID_ARGUMENTS":-20,"BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES":-21,"BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS":-22,"BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP":-25,"BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1":-26,"BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2":-27,"BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES":-30,"BROTLI_DECODER_ERROR_UNREACHABLE":-31,"ZSTD_e_continue":0,"ZSTD_e_flush":1,"ZSTD_e_end":2,"ZSTD_fast":1,"ZSTD_dfast":2,"ZSTD_greedy":3,"ZSTD_lazy":4,"ZSTD_lazy2":5,"ZSTD_btlazy2":6,"ZSTD_btopt":7,"ZSTD_btultra":8,"ZSTD_btultra2":9,"ZSTD_c_compressionLevel":100,"ZSTD_c_windowLog":101,"ZSTD_c_hashLog":102,"ZSTD_c_chainLog":103,"ZSTD_c_searchLog":104,"ZSTD_c_minMatch":105,"ZSTD_c_targetLength":106,"ZSTD_c_strategy":107,"ZSTD_c_enableLongDistanceMatching":160,"ZSTD_c_ldmHashLog":161,"ZSTD_c_ldmMinMatch":162,"ZSTD_c_ldmBucketSizeLog":163,"ZSTD_c_ldmHashRateLog":164,"ZSTD_c_contentSizeFlag":200,"ZSTD_c_checksumFlag":201,"ZSTD_c_dictIDFlag":202,"ZSTD_c_nbWorkers":400,"ZSTD_c_jobSize":401,"ZSTD_c_overlapLog":402,"ZSTD_d_windowLogMax":100,"ZSTD_CLEVEL_DEFAULT":3,"ZSTD_error_no_error":0,"ZSTD_error_GENERIC":1,"ZSTD_error_prefix_unknown":10,"ZSTD_error_version_unsupported":12,"ZSTD_error_frameParameter_unsupported":14,"ZSTD_error_frameParameter_windowTooLarge":16,"ZSTD_error_corruption_detected":20,"ZSTD_error_checksum_wrong":22,"ZSTD_error_literals_headerWrong":24,"ZSTD_error_dictionary_corrupted":30,"ZSTD_error_dictionary_wrong":32,"ZSTD_error_dictionaryCreation_failed":34,"ZSTD_error_parameter_unsupported":40,"ZSTD_error_parameter_combination_unsupported":41,"ZSTD_error_parameter_outOfBound":42,"ZSTD_error_tableLog_tooLarge":44,"ZSTD_error_maxSymbolValue_tooLarge":46,"ZSTD_error_maxSymbolValue_tooSmall":48,"ZSTD_error_stabilityCondition_notRespected":50,"ZSTD_error_stage_wrong":60,"ZSTD_error_init_missing":62,"ZSTD_error_memory_allocation":64,"ZSTD_error_workSpace_tooSmall":66,"ZSTD_error_dstSize_tooSmall":70,"ZSTD_error_srcSize_wrong":72,"ZSTD_error_dstBuffer_null":74,"ZSTD_error_noForwardProgress_destFull":80,"ZSTD_error_noForwardProgress_inputEmpty":82};

// NODE_DEFINE_CONSTANT: ReadOnly | DontDelete
for (const k of Object.keys(constants)) Object.defineProperty(constants, k, { writable: false, configurable: false });

// The view's REAL extent (Buffer::Data / Buffer::Length), not its (overridable) JS properties
const TA = Object.getPrototypeOf(Uint8Array.prototype);
const getter = (proto, k) => Object.getOwnPropertyDescriptor(proto, k).get;
const taBuffer = getter(TA, 'buffer'), taOffset = getter(TA, 'byteOffset'), taLength = getter(TA, 'byteLength');
const dvBuffer = getter(DataView.prototype, 'buffer'), dvOffset = getter(DataView.prototype, 'byteOffset'), dvLength = getter(DataView.prototype, 'byteLength');
function viewBytes(v) {
  return v instanceof DataView
    ? new Uint8Array(dvBuffer.call(v), dvOffset.call(v), dvLength.call(v))
    : new Uint8Array(taBuffer.call(v), taOffset.call(v), taLength.call(v));
}

const ZLIB_VERSION = '1.3.1';
const { DEFLATE, INFLATE, GZIP, GUNZIP, UNZIP, BROTLI_DECODE, BROTLI_ENCODE, ZSTD_COMPRESS, ZSTD_DECOMPRESS } = constants;
const FLUSHES = new Set([0, 1, 2, 3, 4, 5]);   // Z_NO_FLUSH .. Z_BLOCK, the only values write() takes

function makeZlibBinding(realm) {
  // ---- the wasm, on first use ------------------------------------------------------------
  let X = null;
  const u8 = () => new Uint8Array(X.memory.buffer);
  const dv = () => new DataView(X.memory.buffer);
  function wasm() {
    if (X) return X;
    if (typeof realm.loadWasm !== 'function') throw new Error('walios zlib: no zlib.wasm loader in this realm');
    const mod = new WebAssembly.Module(realm.loadWasm('zlib.wasm'));
    const wasi = {
      fd_write(fd, iovs, n, nw) {
        let t = 0; const d = dv(), parts = [];
        for (let i = 0; i < n; i++) { const p = d.getUint32(iovs + i * 8, true), l = d.getUint32(iovs + i * 8 + 4, true); parts.push(u8().slice(p, p + l)); t += l; }
        if (typeof realm.rawStderr === 'function') { try { for (const b of parts) realm.rawStderr(new TextDecoder().decode(b)); } catch (_) {} }
        dv().setUint32(nw, t, true); return 0;
      },
      environ_get() { return 0; },
      environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      args_get() { return 0; },
      args_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
      clock_time_get(id, prec, out) { dv().setBigUint64(out, BigInt(Date.now()) * 1000000n, true); return 0; },
      fd_prestat_get() { return 8; },   // EBADF: no preopened directories
      proc_exit(c) { throw new Error('zlib.wasm called proc_exit(' + c + ')'); },
    };
    const imports = {};
    for (const i of WebAssembly.Module.imports(mod)) {
      (imports[i.module] = imports[i.module] || {})[i.name] = i.kind === 'function' ? (wasi[i.name] || (() => 8)) : undefined;
    }
    X = new WebAssembly.Instance(mod, imports).exports;
    if (typeof X._initialize === 'function') X._initialize();
    return X;
  }
  const cstrAt = (p) => { const a = u8(); let e = p; while (a[e]) e++; return new TextDecoder().decode(a.subarray(p, e)); };
  const bytesOf = viewBytes;
  // a block of wasm memory holding `bytes` (freed by the caller)
  function put(bytes) {
    const W = wasm(), p = W.nz_alloc(bytes.length || 1);
    if (bytes.length) u8().set(bytes, p);
    return p;
  }
  // streams the GC frees if JS drops a handle without closing it (MakeWeak)
  const reg = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((st) => free(st)) : null;
  function free(st) {
    if (!X) return;
    if (st.s) { X.nz_destroy(st.s); st.s = 0; }
    if (st.inP) { X.nz_free(st.inP); st.inP = 0; st.inCap = 0; }
    if (st.outP) { X.nz_free(st.outP); st.outP = 0; st.outCap = 0; }
  }

  // ---- errors (node_errors.h THROW_ERR_*) ---------------------------------------------------
  function nodeErr(Ctor, code, msg) { const e = new Ctor(msg); e.code = code; return e; }
  function check(cond, what) { if (!cond) throw new Error('walios zlib: CHECK failed: ' + what); }
  const isView = (v) => ArrayBuffer.isView(v);

  // ---- CompressionStream<Context> ----------------------------------------------------------
  class CompressionStream {
    constructor(mode) {
      // the native state lives apart from the handle so the FinalizationRegistry can free it
      const st = { s: 0, inP: 0, inCap: 0, outP: 0, outCap: 0 };
      Object.defineProperty(this, '_z', { value: st });
      st.s = wasm().nz_new(mode);
      if (!st.s) throw new Error('walios zlib: out of memory');
      st.mode = mode;
      st.initDone = false; st.writeInProgress = false; st.pendingClose = false; st.closed = false;
      st.writeResult = null; st.writeCallback = null;
      if (reg) reg.register(this, st, st);
    }

    close() { closeStream(this); }

    // write(flush, in, in_off, in_len, out, out_off, out_len)
    write(...args) { writeArgs(this, true, args); }
    writeSync(...args) { writeArgs(this, false, args); }

    reset() {
      const st = this._z;
      if (st.writeInProgress) throw new Error('Cannot reset zlib stream while a write is in progress');
      if (!st.s) return;
      if (X.nz_reset(st.s)) emitError(this);
    }

    getAsyncId() { return this._asyncId || (this._asyncId = ++asyncIds.n); }
    getProviderType() { return 0; }
  }
  const asyncIds = { n: 1 << 20 };

  function closeStream(h) {
    const st = h._z;
    if (st.writeInProgress) { st.pendingClose = true; return; }
    st.pendingClose = false;
    st.closed = true;
    if (!st.initDone) return;   // node: CHECK(init_done_ && "close before init")
    if (st.s) X.nz_close(st.s);
    free(st);                   // nothing can use the context once it is closed
    if (reg) reg.unregister(st);
  }

  function emitError(h) {
    const st = h._z;
    const message = cstrAt(X.nz_err_message(st.s)), errno = X.nz_err_num(st.s), code = cstrAt(X.nz_err_code(st.s));
    if (typeof h.onerror === 'function') h.onerror(message, errno, code);
    // no hope of rescue
    st.writeInProgress = false;
    if (st.pendingClose) closeStream(h);
  }

  function writeArgs(h, async, args) {
    check(args.length === 7, 'args.Length() == 7');
    const [flushV, inBuf, inOffV, inLenV, outBuf, outOffV, outLenV] = args;
    check(flushV !== undefined, 'must provide flush value');
    const flush = flushV >>> 0;
    check(FLUSHES.has(flush), 'Invalid flush value');
    let inBytes = null, inOff = 0, inLen = 0;
    if (inBuf !== null) {
      check(isView(inBuf), 'Buffer::HasInstance(args[1])');
      inOff = inOffV >>> 0; inLen = inLenV >>> 0;
      inBytes = bytesOf(inBuf);
      if (inOff + inLen > inBytes.length) throw nodeErr(RangeError, 'ERR_OUT_OF_RANGE', 'input buffer is out of bounds');
    }
    check(isView(outBuf), 'Buffer::HasInstance(args[4])');
    const outOff = outOffV >>> 0, outLen = outLenV >>> 0;
    const outBytes = bytesOf(outBuf);
    if (outOff + outLen > outBytes.length) throw nodeErr(RangeError, 'ERR_OUT_OF_RANGE', 'output buffer is out of bounds');

    const st = h._z;
    check(st.initDone, 'write before init');
    check(!st.closed, 'already finalized');
    check(!st.writeInProgress, 'write_in_progress_ == false');
    check(!st.pendingClose, 'pending_close_ == false');
    st.writeInProgress = true;

    const job = { flush, inBytes, inOff, inLen, outBytes, outOff, outLen };
    if (!async) {
      work(st, job);
      if (checkError(h)) { updateWriteResult(st); st.writeInProgress = false; }
      return;
    }
    // ScheduleWork: DoThreadPoolWork + AfterThreadPoolWork as one loop completion
    const after = () => {
      work(st, job);
      st.writeInProgress = false;
      if (!checkError(h)) return;
      updateWriteResult(st);
      const cb = st.writeCallback;
      if (typeof cb === 'function') cb.call(h);
      if (st.pendingClose) closeStream(h);
    };
    if (realm.loop && typeof realm.loop.complete === 'function') realm.loop.complete(after);
    else {
      const p = realm.pending; if (p) p.n++;
      setTimeout(() => { try { after(); } finally { if (p) p.n--; } }, 0);
    }
  }

  // SetBuffers + SetFlush + DoThreadPoolWork, through scratch windows in wasm memory
  function work(st, j) {
    if (j.inLen > st.inCap) { if (st.inP) X.nz_free(st.inP); st.inCap = Math.max(j.inLen, 4096); st.inP = X.nz_alloc(st.inCap); }
    if (j.outLen > st.outCap) { if (st.outP) X.nz_free(st.outP); st.outCap = Math.max(j.outLen, 4096); st.outP = X.nz_alloc(st.outCap); }
    if (j.inLen) u8().set(j.inBytes.subarray(j.inOff, j.inOff + j.inLen), st.inP);
    X.nz_set_buffers(st.s, j.inBytes ? st.inP : 0, j.inLen, st.outP, j.outLen);
    X.nz_set_flush(st.s, j.flush);
    X.nz_work(st.s);
    const produced = j.outLen - X.nz_avail_out(st.s);
    if (produced > 0) j.outBytes.set(u8().subarray(st.outP, st.outP + produced), j.outOff);
  }
  function checkError(h) {
    if (!X.nz_error(h._z.s)) return true;
    emitError(h);
    return false;
  }
  function updateWriteResult(st) {
    const r = st.writeResult;
    r[1] = X.nz_avail_in(st.s);
    r[0] = X.nz_avail_out(st.s);
  }
  function initStream(h, writeResult, cb) {
    const st = h._z;
    st.writeResult = writeResult; st.writeCallback = cb; st.initDone = true;
  }

  // ---- Zlib (ZlibStream) -------------------------------------------------------------------
  class Zlib extends CompressionStream {
    constructor(mode) {
      check(Number.isInteger(mode) && (mode | 0) === mode, 'args[0]->IsInt32()');
      super(mode);
    }
    // init(windowBits, level, memLevel, strategy, writeResult, writeCallback, dictionary)
    init(...args) {
      if (args.length === 5) {
        const msg = 'WARNING: You are likely using a version of node-tar or npm that is incompatible with this version of Node.js.\nPlease use either the version of npm that is bundled with Node.js, or a version of npm (> 5.5.1 or < 5.4.0) or node-tar (> 4.0.1) that is compatible with Node.js 9 and above.\n';
        if (typeof realm.rawStderr === 'function') realm.rawStderr(msg);
      }
      check(args.length === 7, 'init(windowBits, level, memLevel, strategy, writeResult, writeCallback, dictionary)');
      const windowBits = args[0] >>> 0, level = args[1] | 0, memLevel = args[2] >>> 0, strategy = args[3] >>> 0;
      check(args[4] instanceof Uint32Array && args[4].length >= 2, 'args[4]->IsUint32Array()');
      check(typeof args[5] === 'function', 'args[5]->IsFunction()');
      const dict = isView(args[6]) ? bytesOf(args[6]) : null;
      initStream(this, args[4], args[5]);
      const st = this._z, mode = st.mode;
      if (!(windowBits === 0 && (mode === INFLATE || mode === GUNZIP || mode === UNZIP)))
        check(windowBits >= 8 && windowBits <= 15, 'invalid windowBits');
      check(level >= -1 && level <= 9, 'invalid compression level');
      check(memLevel >= 1 && memLevel <= 9, 'invalid memlevel');
      check([0, 1, 2, 3, 4].includes(strategy), 'invalid strategy');
      const dp = dict && dict.length ? put(dict) : 0;
      try { X.nz_zlib_init(st.s, level, windowBits, memLevel, strategy, dp, dp ? dict.length : 0); }
      finally { if (dp) X.nz_free(dp); }
    }
    params(...args) {
      check(args.length === 2, 'params(level, strategy)');
      const st = this._z;
      if (!st.s) return;
      if (X.nz_zlib_params(st.s, args[0] | 0, args[1] | 0)) emitError(this);
    }
  }

  // ---- BrotliEncoder / BrotliDecoder (BrotliCompressionStream) ------------------------------
  function initFailed(msg) { return nodeErr(Error, 'ERR_ZLIB_INITIALIZATION_FAILED', msg); }
  class BrotliStream extends CompressionStream {
    constructor(mode) {
      check(Number.isInteger(mode), 'args[0]->IsInt32()');
      super(mode);
    }
    // init(params, writeResult, writeCallback)
    init(...args) {
      check(args.length === 3, 'init(params, writeResult, writeCallback)');
      check(args[1] instanceof Uint32Array && args[1].length >= 2, 'args[1]->IsUint32Array()');
      check(typeof args[2] === 'function', 'args[2]->IsFunction()');
      initStream(this, args[1], args[2]);
      const st = this._z;
      if (X.nz_brotli_init(st.s)) { emitError(this); throw initFailed('Initialization failed'); }
      check(args[0] instanceof Uint32Array, 'args[0]->IsUint32Array()');
      const data = args[0];
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 0xFFFFFFFF) continue;
        if (X.nz_brotli_set(st.s, i, data[i])) { emitError(this); throw initFailed('Initialization failed'); }
      }
    }
    params() {}   // a no-op in node too
  }
  class BrotliEncoder extends BrotliStream {}
  class BrotliDecoder extends BrotliStream {}

  // ---- ZstdCompress / ZstdDecompress (ZstdStream) --------------------------------------------
  class ZstdStream extends CompressionStream {
    // init(params, pledgedSrcSize, writeResult, writeCallback[, dictionary])
    init(...args) {
      check(args.length === 4 || args.length === 5, 'init(params, pledgedSrcSize, writeResult, writeCallback[, dictionary])');
      check(args[2] instanceof Uint32Array && args[2].length >= 2, 'args[2]->IsUint32Array()');
      check(typeof args[3] === 'function', 'args[3]->IsFunction()');
      initStream(this, args[2], args[3]);
      let unknown = 1, lo = 0, hi = 0;
      if (typeof args[1] === 'number') {
        const v = Math.trunc(args[1]);
        if (Number.isNaN(v)) throw nodeErr(TypeError, 'ERR_INVALID_ARG_VALUE', 'pledgedSrcSize should be an integer');
        if (v < 0) throw nodeErr(TypeError, 'ERR_INVALID_ARG_VALUE', 'pledgedSrcSize may not be negative');
        const b = BigInt.asUintN(64, BigInt(Number.isFinite(v) ? v : Number.MAX_SAFE_INTEGER));
        unknown = 0; lo = Number(b & 0xFFFFFFFFn); hi = Number(b >> 32n);
      }
      let dict = null;
      if (args.length === 5 && args[4] !== undefined) {
        if (!isView(args[4])) throw nodeErr(TypeError, 'ERR_INVALID_ARG_TYPE', 'dictionary must be an ArrayBufferView if provided');
        dict = bytesOf(args[4]);
      }
      const st = this._z;
      const dp = dict && dict.length ? put(dict) : 0;
      let bad;
      try { bad = X.nz_zstd_init(st.s, lo, hi, unknown, dp, dp ? dict.length : 0); }
      finally { if (dp) X.nz_free(dp); }
      if (bad) { const m = cstrAt(X.nz_err_message(st.s)); emitError(this); throw initFailed(m); }
      check(args[0] instanceof Uint32Array, 'args[0]->IsUint32Array()');
      const data = args[0];
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 0xFFFFFFFF) continue;
        if (X.nz_zstd_set(st.s, i, data[i] | 0)) { const m = cstrAt(X.nz_err_message(st.s)); emitError(this); throw initFailed(m); }
      }
    }
    params() {}
  }
  class ZstdCompress extends ZstdStream { constructor() { super(ZSTD_COMPRESS); } }
  class ZstdDecompress extends ZstdStream { constructor() { super(ZSTD_DECOMPRESS); } }

  // crc32(data: string | ArrayBufferView, value: uint32)
  function crc32(data, value) {
    check(isView(data) || typeof data === 'string', 'args[0]->IsArrayBufferView() || args[0]->IsString()');
    check(Number.isInteger(value) && value >= 0 && value <= 0xFFFFFFFF, 'args[1]->IsUint32()');
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : bytesOf(data);
    const p = put(bytes);
    try { return X.nz_crc32(value, p, bytes.length) >>> 0; } finally { X.nz_free(p); }
  }

  // node's classes are FunctionTemplates: callable only with `new`, named as registered
  for (const [C, name] of [[Zlib, 'Zlib'], [BrotliEncoder, 'BrotliEncoder'], [BrotliDecoder, 'BrotliDecoder'], [ZstdCompress, 'ZstdCompress'], [ZstdDecompress, 'ZstdDecompress']])
    Object.defineProperty(C, 'name', { value: name });

  return { Zlib, BrotliEncoder, BrotliDecoder, ZstdCompress, ZstdDecompress, crc32, ZLIB_VERSION };
}

module.exports = { makeZlibBinding, constants, ZLIB_VERSION };
