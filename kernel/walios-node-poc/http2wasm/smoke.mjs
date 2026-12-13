// smoke.mjs <http2.wasm>: a client and a server nghttp2 session in one instance, talking through
// memory: GET / -> 200 + "hello" (NO_COPY data through h2_send_data, as http2-binding.js does).
import { readFileSync } from 'node:fs';

const mod = new WebAssembly.Module(readFileSync(process.argv[2]));
let X;
const u8 = () => new Uint8Array(X.memory.buffer);
const dv = () => new DataView(X.memory.buffer);
const log = [];
const sess = {};
const body = Buffer.from('hello');
let sent = false, gotBody = '', status = '', closed = 0;
const walios = {
  h2_begin_headers(sid, id, cat) { log.push(`${sid} begin ${id} cat ${cat}`); return 0; },
  h2_header(sid, id, n, nl, v, vl) {
    const name = Buffer.from(u8().slice(n, n + nl)).toString('latin1'), value = Buffer.from(u8().slice(v, v + vl)).toString('latin1');
    if (name === ':status') status = value;
    log.push(`${sid} header ${id} ${name}: ${value}`); return 0;
  },
  h2_frame_recv(sid, f, type, id, flags, len) {
    log.push(`${sid} frame ${type} id ${id} flags ${flags} len ${len}`);
    if (sid === 1 && type === 1) {   // server: request headers -> respond with a body
      const nv = nvs([[':status', '200'], ['content-type', 'text/plain']]);
      const r = X.h2_submit_response(sess[1], id, nv.p, nv.n, 1);
      log.push('submit_response ' + r);
    }
    return 0;
  },
  h2_frame_not_send(sid, f, type, id, err) { log.push(`${sid} not sent ${type} ${err}`); return 0; },
  h2_frame_send(sid, type) { return 0; },
  h2_stream_close(sid, id, code) { closed++; log.push(`${sid} close ${id} ${code}`); return 0; },
  h2_data_chunk(sid, flags, id, d, len) { gotBody += Buffer.from(u8().slice(d, d + len)).toString(); X.nghttp2_session_consume(X.h2_ng(sess[sid]), id, len); return 0; },
  h2_error(sid, code) { log.push(`${sid} error ${code}`); return 0; },
  h2_invalid_frame(sid, code) { log.push(`${sid} invalid frame ${code}`); return 0; },
  h2_send_data(sid, id, hd, length, padlen) {
    out[sid].push(u8().slice(hd, hd + 9), body.subarray(0, length));
    return 0;
  },
  h2_read(sid, id, length, flagsPtr) {
    if (sent) return -508;   // NGHTTP2_ERR_DEFERRED
    sent = true;
    dv().setUint32(flagsPtr, dv().getUint32(flagsPtr, true) | 0x01 | 0x04, true);   // EOF | NO_COPY
    return body.length;
  },
};
const wasi = {
  clock_time_get(id, prec, o) { dv().setBigUint64(o, BigInt(Math.round(performance.now() * 1e6)), true); return 0; },
  fd_prestat_get() { return 8; },
  proc_exit(c) { throw new Error('proc_exit ' + c); },
  environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
};
const imports = {};
for (const i of WebAssembly.Module.imports(mod)) {
  const fn = i.module === 'walios' ? walios[i.name] : (wasi[i.name] || (() => 8));
  if (!fn) throw new Error('no import ' + i.module + '.' + i.name);
  (imports[i.module] = imports[i.module] || {})[i.name] = fn;
}
console.log('imports:', WebAssembly.Module.imports(mod).map((i) => i.module + '.' + i.name).join(' '));
X = new WebAssembly.Instance(mod, imports).exports;
if (X._initialize) X._initialize();
function nvs(list) {
  const p = X.h2_alloc(20 * list.length);
  list.forEach(([n, v], i) => {
    const nb = Buffer.from(n, 'latin1'), vb = Buffer.from(v, 'latin1');
    const np = X.h2_alloc(nb.length), vp = X.h2_alloc(vb.length);
    u8().set(nb, np); u8().set(vb, vp);
    const d = dv(), o = p + 20 * i;
    d.setUint32(o, np, true); d.setUint32(o + 4, vp, true); d.setUint32(o + 8, nb.length, true); d.setUint32(o + 12, vb.length, true); d.setUint8(o + 16, 0);
  });
  return { p, n: list.length };
}
const opts = X.h2_alloc(14 * 4); u8().fill(0, opts, opts + 56);
sess[0] = X.h2_session_new(0, 1, opts, 0);   // client
sess[1] = X.h2_session_new(1, 0, opts, 0);   // server
const out = { 0: [], 1: [] };
const pri = X.h2_alloc(12); u8().fill(0, pri, pri + 12); dv().setInt32(pri + 4, 16, true);
const settings = X.h2_alloc(8); dv().setInt32(settings, 3, true); dv().setUint32(settings + 4, 100, true);
console.log('client settings', X.nghttp2_submit_settings(X.h2_ng(sess[0]), 0, settings, 1));
console.log('server settings', X.nghttp2_submit_settings(X.h2_ng(sess[1]), 0, settings, 1));
const req = nvs([[':method', 'GET'], [':path', '/'], [':scheme', 'http'], [':authority', 'localhost']]);
console.log('request id', X.h2_submit_request(sess[0], pri, req.p, req.n, 0));
const pp = X.h2_alloc(4);
for (let round = 0; round < 10; round++) {
  for (const s of [0, 1]) {
    for (;;) {
      const n = X.nghttp2_session_mem_send(X.h2_ng(sess[s]), pp);
      if (n <= 0) break;
      const p = dv().getUint32(pp, true);
      out[s].push(u8().slice(p, p + n));
    }
    const bytes = Buffer.concat(out[s]); out[s] = [];
    if (!bytes.length) continue;
    const ip = X.h2_alloc(bytes.length); u8().set(bytes, ip);
    const r = X.nghttp2_session_mem_recv(X.h2_ng(sess[1 - s]), ip, bytes.length);
    X.h2_free(ip);
    if (r !== bytes.length) console.log('mem_recv', 1 - s, r);
  }
}
console.log(log.join('\n'));
console.log('mem client', X.h2_mem(sess[0]), 'server', X.h2_mem(sess[1]));
const ok = status === '200' && gotBody === 'hello' && closed >= 2;
console.log(ok ? 'SMOKE OK' : `SMOKE FAILED status=${status} body=${gotBody} closed=${closed}`);
X.h2_session_del(sess[0]); X.h2_session_del(sess[1]);
process.exit(ok ? 0 : 1);
