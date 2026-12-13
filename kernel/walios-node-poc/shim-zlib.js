'use strict';
// `zlib` for walios-node, over the platform's DecompressionStream.
//
// npm's install path needs exactly one thing from zlib: ungzip a .tgz. Both the
// worker and node have DecompressionStream, which is a real, fast, correct inflate --
// far better than a hand-rolled one, and the whole reason not to write 200 lines of
// Huffman decoding that would be wrong in some edge case.
//
// The catch is that it is ASYNC. gunzipSync therefore cannot be implemented on it and
// throws a directive rather than a wrong answer; everything in the install path uses
// the callback or promise form anyway.

let PENDING = null;

async function decompress(bytes, format) {
  if (PENDING) PENDING.n++;
  try { return await doDecompress(bytes, format); }
  finally { if (PENDING) PENDING.n--; }
}

async function doDecompress(bytes, format) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const ds = new DecompressionStream(format);
  const stream = new Blob([src]).stream().pipeThrough(ds);
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  return out;
}

const mk = (format) => {
  const asyncFn = (buf, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    const p = decompress(buf, format);
    if (!cb) return p;
    p.then((r) => cb(null, r), (e) => cb(e));
    return undefined;
  };
  return asyncFn;
};

const notSync = (name, alt) => () => {
  const e = new Error(
    name + ' is not available in walios-node: it is built on DecompressionStream, '
    + 'which is asynchronous. Use ' + alt + ' instead.');
  e.code = 'ERR_METHOD_NOT_IMPLEMENTED';
  throw e;
};

async function compress(bytes, format) {
  if (PENDING) PENDING.n++;
  try {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const stream = new Blob([src]).stream().pipeThrough(new CompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } finally { if (PENDING) PENDING.n--; }
}
const mkc = (format) => (buf, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const p = compress(typeof buf === 'string' ? new TextEncoder().encode(buf) : buf, format);
  if (!cb) return p;
  p.then((r) => cb(null, r), (e) => cb(e));
  return undefined;
};

// The stream classes (zlib.Inflate, createGunzip(), ...), as node's Transform streams over the
// platform's CompressionStream / DecompressionStream -- streaming, not buffered: every chunk
// written goes into the platform stream and whatever it yields is pushed as it comes.
// Packages subclass them at load (playwright-core's bundled pngjs: util.inherits(X,
// zlib.Inflate), which threw at require() when the class was missing) or pipe through them
// (tar, unzip readers). Unzip picks gzip or zlib by the first two bytes, as node's does.
// Brotli has no platform stream: those classes load and fail by name on first use.
let R = null;
function unsupportedBrotli(what) {
  const e = new Error('zlib.' + what + ' is not available in walios-node: the platform has no '
    + 'Brotli stream (CompressionStream does gzip, deflate and deflate-raw).');
  e.code = 'ERR_METHOD_NOT_IMPLEMENTED';
  return e;
}
function streamClass(name, kind, format) {
  function Z(opts) {
    if (!(this instanceof Z)) return new Z(opts);
    R('stream').Transform.call(this, opts);
    this._wz = null; this._wzDone = null;
  }
  Z.prototype._wzStart = function (first) {
    let fmt = format;
    if (fmt === 'auto') fmt = first && first[0] === 0x1f && first[1] === 0x8b ? 'gzip' : 'deflate';
    if (!fmt) throw unsupportedBrotli(name);
    const ts = kind === 'c' ? new CompressionStream(fmt) : new DecompressionStream(fmt);
    this._wz = ts.writable.getWriter();
    const rd = ts.readable.getReader();
    const { Buffer } = R('buffer');
    if (PENDING) PENDING.n++;
    this._wzDone = (async () => {
      try { for (;;) { const { value, done } = await rd.read(); if (done) break; this.push(Buffer.from(value)); } }
      finally { if (PENDING) PENDING.n--; }
    })();
    this._wzDone.catch(() => {});
  };
  Z.prototype._transform = function (chunk, enc, cb) {
    try {
      const u8 = typeof chunk === 'string' ? new TextEncoder().encode(chunk)
        : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (!this._wz) this._wzStart(u8);
      this._wz.write(u8.slice()).then(() => cb(), cb);
    } catch (e) { cb(e); }
  };
  Z.prototype._flush = function (cb) {
    try {
      if (!this._wz) this._wzStart(null);
      this._wz.close().catch(() => {});
      this._wzDone.then(() => cb(), cb);
    } catch (e) { cb(e); }
  };
  Z.prototype.params = function (level, strategy, cb) { if (cb) process.nextTick(cb); };
  Z.prototype.reset = function () {};
  Z.prototype.close = function (cb) { if (cb) this.once('close', cb); this.destroy(); };
  Object.defineProperty(Z, 'name', { value: name });
  return Z;
}
const CLASSES = {
  Gzip: ['c', 'gzip'], Deflate: ['c', 'deflate'], DeflateRaw: ['c', 'deflate-raw'],
  Gunzip: ['d', 'gzip'], Inflate: ['d', 'deflate'], InflateRaw: ['d', 'deflate-raw'],
  Unzip: ['d', 'auto'], BrotliCompress: ['c', null], BrotliDecompress: ['d', null],
};
function installClasses(target) {
  const { inherits } = R('util');
  const { Transform } = R('stream');
  for (const [name, [kind, format]] of Object.entries(CLASSES)) {
    const Z = streamClass(name, kind, format);
    inherits(Z, Transform);
    target[name] = Z;
    target['create' + name] = (o) => new Z(o);
  }
}

const api = {
  gunzip: mk('gzip'),
  inflate: mk('deflate'),
  inflateRaw: mk('deflate-raw'),
  unzip: (buf, o, cb) => {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    return mk(b[0] === 0x1f && b[1] === 0x8b ? 'gzip' : 'deflate')(buf, o, cb);
  },
  gzip: mkc('gzip'),
  deflate: mkc('deflate'),
  deflateRaw: mkc('deflate-raw'),
  brotliDecompress: (buf, o, cb) => mk('deflate')(buf, o, cb),   // best effort

  // Promise forms, which is what our own code uses.
  promises: {
    gunzip: (b) => decompress(b, 'gzip'),
    inflate: (b) => decompress(b, 'deflate'),
    inflateRaw: (b) => decompress(b, 'deflate-raw'),
  },

  gunzipSync: notSync('zlib.gunzipSync', 'zlib.promises.gunzip or the callback form'),
  inflateSync: notSync('zlib.inflateSync', 'zlib.promises.inflate'),
  gzipSync: notSync('zlib.gzipSync', 'CompressionStream directly'),
  deflateSync: notSync('zlib.deflateSync', 'CompressionStream directly'),

  constants: { Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1,
    Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4, Z_BLOCK: 5, Z_NO_COMPRESSION: 0,
    Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1, Z_FILTERED: 1,
    Z_HUFFMAN_ONLY: 2, Z_RLE: 3, Z_FIXED: 4, Z_DEFAULT_STRATEGY: 0 },
};
api.promises.gzip = (b) => compress(b, 'gzip');
api.promises.deflate = (b) => compress(b, 'deflate');
api.promises.deflateRaw = (b) => compress(b, 'deflate-raw');

// install(pending, require) so decompression keeps the process alive, like a request does;
// the builtin require gives the stream classes node's own Transform.
api.install = (pending, req) => {
  PENDING = pending;
  if (req && !R) { R = req; installClasses(api); }
  return api;
};

module.exports = api;
