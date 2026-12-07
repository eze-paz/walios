// smoke.mjs <crypto.wasm>: instantiate crypto.wasm with a minimal WASI and compare its answers
// with this Node's own crypto (OpenSSL) -- the first check of every build (node-crypto.yml).
import { readFileSync } from 'node:fs';
import * as nodeCrypto from 'node:crypto';

const bytes = readFileSync(process.argv[2]);
const mod = new WebAssembly.Module(bytes);
let mem;
const u8 = () => new Uint8Array(mem.buffer);
const dv = () => new DataView(mem.buffer);
const wasi = {
  random_get(p, n) { nodeCrypto.getRandomValues(u8().subarray(p, p + n)); return 0; },
  clock_time_get(id, prec, out) { dv().setBigUint64(out, BigInt(Date.now()) * 1000000n, true); return 0; },
  clock_res_get(id, out) { dv().setBigUint64(out, 1000n, true); return 0; },
  fd_write(fd, iovs, n, nw) { let t = 0; for (let i = 0; i < n; i++) { const p = dv().getUint32(iovs + i * 8, true), l = dv().getUint32(iovs + i * 8 + 4, true); process.stderr.write(u8().slice(p, p + l)); t += l; } dv().setUint32(nw, t, true); return 0; },
  environ_get() { return 0; }, environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
  proc_exit(c) { throw new Error('proc_exit ' + c); },
  fd_prestat_get() { return 8; },   // EBADF: no preopened directories (no files at all)
};
const imports = {};
for (const i of WebAssembly.Module.imports(mod)) {
  imports[i.module] = imports[i.module] || {};
  imports[i.module][i.name] = wasi[i.name] || ((...a) => { console.log('UNANSWERED import', i.module + '.' + i.name, a); return 8; });
}
console.log('imports:', WebAssembly.Module.imports(mod).map((i) => i.module + '.' + i.name).join(' '));
const inst = new WebAssembly.Instance(mod, imports);
const X = inst.exports; mem = X.memory;
if (X._initialize) X._initialize();
const cstr = (s) => { const b = Buffer.from(s + '\0'); const p = X.nc_alloc(b.length); u8().set(b, p); return p; };
const put = (buf) => { const p = X.nc_alloc(buf.length); u8().set(buf, p); return p; };
const rd = (p) => { const a = u8(); let e = p; while (a[e]) e++; return Buffer.from(a.slice(p, e)).toString(); };
let ok = 0, bad = 0;
const eq = (name, a, b) => { const same = Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0; same ? ok++ : bad++; console.log((same ? 'OK  ' : 'BAD ') + name + (same ? '' : `  got ${Buffer.from(a).toString('hex')} want ${Buffer.from(b).toString('hex')}`)); };

console.log('version', rd(X.nc_version()));
const data = Buffer.from('walios crypto smoke test '.repeat(40));
for (const alg of ['sha256', 'sha512', 'sha1', 'md5', 'sha3-256', 'blake2b512']) {
  const c = X.nc_md_new(cstr(alg));
  if (!c) { bad++; console.log('BAD no digest ' + alg); continue; }
  X.nc_md_update(c, put(data), data.length);
  const out = X.nc_alloc(64), n = X.nc_md_final(c, out, -1);
  eq('hash ' + alg, u8().slice(out, out + n), nodeCrypto.createHash(alg).update(data).digest());
}
{ const key = Buffer.from('k3y'); const c = X.nc_hmac_new(cstr('sha256'), put(key), key.length); X.nc_hmac_update(c, put(data), data.length);
  const out = X.nc_alloc(64), n = X.nc_hmac_final(c, out, 64); eq('hmac sha256', u8().slice(out, out + n), nodeCrypto.createHmac('sha256', key).update(data).digest()); }
{ const out = X.nc_alloc(32); X.nc_pbkdf2(cstr('sha256'), put(Buffer.from('pw')), 2, put(Buffer.from('salt')), 4, 1000, out, 32);
  eq('pbkdf2', u8().slice(out, out + 32), nodeCrypto.pbkdf2Sync('pw', 'salt', 1000, 32, 'sha256')); }
{ const out = X.nc_alloc(32); X.nc_hkdf(cstr('sha256'), put(Buffer.from('ikm')), 3, put(Buffer.from('salt')), 4, put(Buffer.from('info')), 4, out, 32);
  eq('hkdf', u8().slice(out, out + 32), Buffer.from(nodeCrypto.hkdfSync('sha256', 'ikm', 'salt', 'info', 32))); }
{ const out = X.nc_alloc(32); X.nc_scrypt(put(Buffer.from('pw')), 2, put(Buffer.from('salt')), 4, 1024n, 8n, 1n, 64n * 1024n * 1024n, out, 32);
  eq('scrypt', u8().slice(out, out + 32), nodeCrypto.scryptSync('pw', 'salt', 32, { N: 1024, r: 8, p: 1 })); }
{ const key = nodeCrypto.randomBytes(32), iv = nodeCrypto.randomBytes(12);
  const x = X.nc_cipher_new(cstr('aes-256-gcm'), 1); X.nc_cipher_init(x, put(key), put(iv), 1);
  const out = X.nc_alloc(data.length + 32); const n = X.nc_cipher_update(x, out, put(data), data.length); const f = X.nc_cipher_final(x, out + n);
  const tag = X.nc_alloc(16); X.nc_cipher_get_tag(x, tag, 16);
  const c2 = nodeCrypto.createCipheriv('aes-256-gcm', key, iv); const want = Buffer.concat([c2.update(data), c2.final()]);
  eq('aes-256-gcm ct', u8().slice(out, out + n + f), want); eq('aes-256-gcm tag', u8().slice(tag, tag + 16), c2.getAuthTag()); }
{ const out = X.nc_alloc(16); console.log('rand', X.nc_rand(out, 16) ? 'OK' : 'BAD'); }
const lists = [0, 1, 2].map((w) => rd(X.nc_list(w)).trim().split('\n').length);
console.log('hashes', lists[0], 'ciphers', lists[1], 'curves', lists[2]);
console.log(bad ? `SMOKE FAIL ${ok} ok ${bad} bad` : `SMOKE PASS ${ok}`);
process.exit(bad ? 1 : 0);
