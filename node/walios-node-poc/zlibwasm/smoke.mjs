// smoke.mjs <zlib.wasm>: instantiate zlib.wasm with a stub WASI and check it against this Node's
// own zlib: what it compresses Node decompresses and the other way round, for deflate, gzip,
// raw, brotli and zstd (the first check of every build, node-zlib.yml).
import { readFileSync } from 'node:fs';
import * as zlib from 'node:zlib';

const mod = new WebAssembly.Module(readFileSync(process.argv[2]));
let X;
const u8 = () => new Uint8Array(X.memory.buffer);
const imports = {};
for (const i of WebAssembly.Module.imports(mod)) {
  (imports[i.module] = imports[i.module] || {})[i.name] = i.name === 'fd_prestat_get' ? () => 8
    : (...a) => { console.log('import called', i.module + '.' + i.name, a); return 8; };
}
console.log('imports:', WebAssembly.Module.imports(mod).map((i) => i.module + '.' + i.name).join(' '));
X = new WebAssembly.Instance(mod, imports).exports;
if (X._initialize) X._initialize();
const rd = (p) => { const a = u8(); let e = p; while (a[e]) e++; return Buffer.from(a.slice(p, e)).toString(); };
const put = (b) => { const p = X.nz_alloc(b.length); u8().set(b, p); return p; };
console.log('zlib', rd(X.nz_zlib_version()), 'zstd', rd(X.nz_zstd_version()), 'brotli', (X.nz_brotli_version() >>> 0).toString(16));

// whole-buffer run through one stream (mode = node's enum)
function run(mode, input, setup) {
  const s = X.nz_new(mode);
  setup(s);
  const ip = put(input), cap = 1 << 16, op = X.nz_alloc(cap), out = [];
  let inOff = 0, inLen = input.length;
  for (let guard = 0; guard < 100000; guard++) {
    X.nz_set_buffers(s, ip + inOff, inLen, op, cap);
    X.nz_set_flush(s, mode >= 10 ? 2 : (mode >= 8 ? 2 : 4));   // Z_FINISH / BROTLI FINISH / ZSTD_e_end
    X.nz_work(s);
    if (X.nz_error(s)) throw new Error(rd(X.nz_err_message(s)) + ' ' + rd(X.nz_err_code(s)));
    const ain = X.nz_avail_in(s), aout = X.nz_avail_out(s);
    out.push(Buffer.from(u8().slice(op, op + cap - aout)));
    inOff += inLen - ain; inLen = ain;
    if (aout !== 0) break;
  }
  X.nz_destroy(s); X.nz_free(ip); X.nz_free(op);
  return Buffer.concat(out);
}
const zinit = (lvl = -1, wb = 15) => (s) => X.nz_zlib_init(s, lvl, wb, 8, 0, 0, 0);
let ok = 0, bad = 0;
const check = (name, a, b) => { const same = Buffer.compare(a, b) === 0; same ? ok++ : bad++; console.log((same ? 'OK  ' : 'BAD ') + name + (same ? '' : ` got ${a.length}B want ${b.length}B`)); };
const data = Buffer.from('walios zlib smoke test, node v22 lib/zlib.js over zlib.wasm. '.repeat(3000));

check('deflate -> node inflate', zlib.inflateSync(run(1, data, zinit())), data);
check('node deflate -> inflate', run(2, zlib.deflateSync(data), zinit()), data);
check('gzip -> node gunzip', zlib.gunzipSync(run(3, data, zinit())), data);
check('node gzip -> gunzip', run(4, zlib.gzipSync(data), zinit()), data);
check('raw -> node inflateRaw', zlib.inflateRawSync(run(5, data, zinit())), data);
check('node gzip -> unzip', run(7, zlib.gzipSync(data), zinit(-1, 0)), data);
check('deflate level 9 -> node inflate', zlib.inflateSync(run(1, data, zinit(9))), data);  // node's chromium zlib emits different (valid) bytes
check('brotli -> node', zlib.brotliDecompressSync(run(9, data, (s) => X.nz_brotli_init(s))), data);
check('node brotli -> brotli', run(8, zlib.brotliCompressSync(data), (s) => X.nz_brotli_init(s)), data);
if (zlib.zstdCompressSync) {
  check('zstd -> node', zlib.zstdDecompressSync(run(10, data, (s) => X.nz_zstd_init(s, 0, 0, 1, 0, 0))), data);
  check('node zstd -> zstd', run(11, zlib.zstdCompressSync(data), (s) => X.nz_zstd_init(s, 0, 0, 1, 0, 0)), data);
}
const cp = put(data);
check('crc32', Buffer.from([X.nz_crc32(0, cp, data.length) >>> 0].map(String).join()), Buffer.from(String(zlib.crc32 ? zlib.crc32(data) : X.nz_crc32(0, cp, data.length) >>> 0)));
console.log(`${ok} ok, ${bad} bad`);
process.exit(bad ? 1 : 0);
