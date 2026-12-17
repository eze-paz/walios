// Runs a program ahead of time, while Linux is still booting, so that the browser has compiled and optimised it when
// somebody starts it for real. WebKit first runs wasm in an interpreter, about 30 times slower than its optimised code, and
// optimises only what has run often; the optimised code belongs to the compiled module, which all workers share.
// No Linux here: the system calls below answer just enough for a program that starts, reads files and ends. Nothing it
// does is visible to the system, and its block of the shared memory is given back.
// In: { pool, shared, program: { path, bytes, runs: [[argv]], env, files: Map path -> bytes, cwd } }. Shared memory version only.
import { Block, Pool } from './pool.js'; import { makeWali } from './wali-adapter.js'; import { Images } from './fast.js';
const PAGE = 65536, END = { end: true }, enc = new TextEncoder(), dec = new TextDecoder();
const ENOENT = -2, EBADF = -9, EINVAL = -22, ENOTTY = -25, ENOSYS = -38;
onmessage = ({ data: { pool: raw, shared, program } }) => {
  const t0 = performance.now(), log = [];
  try {
    const pool = new Pool(raw), images = new Images({ ...shared }, (m) => postMessage(m)), { bytes } = program; images.id = 0;
    const module = new WebAssembly.Module(bytes), s = WebAssembly.Module.customSections(module, 'walios.block')[0]; if (!s) return;
    const [min, max] = new Uint32Array(s); images.store(bytes, module, min, max); log.push('compiled ' + Math.round(performance.now() - t0));
    const types = new Map(); for (const i of WebAssembly.Module.imports(module)) if (i.kind === 'function') types.set(i.module + '\0' + i.name, i.module === 'wali' && i.name.startsWith('SYS_') && i.name !== 'SYS_posix_spawn' ? '->i64' : '->i32');
    for (const argv of program.runs) { const t = performance.now(); log.push(once(pool, module, types, min, max, program, argv) + ' ' + Math.round(performance.now() - t)); }
  } catch (e) { log.push('failed: ' + (e.message || e)); }
  postMessage({ type: 'warm_done', log }); self.close();
};
function once(pool, module, types, min, max, { env = [], files, cwd = '/' }, argv) {
  const id = pool.alloc(min); if (id < 0) return 'no memory'; const blk = new Block(pool, id, max); blk.held = 1; let said = '';
  try {
    const w = makeWali(module, pool.memory, kernel(blk, argv, env, files, cwd, (x) => { said += x; }), blk), inst = new WebAssembly.Instance(module, w.imports(types));
    w.attach(inst); blk.inst = inst; blk.sync(); if (inst.exports.__blk_start) inst.exports.__blk_start(); blk.release();
    try { w.run(); } catch (e) { if (e !== END) return 'stopped: ' + e.message + ' ' + said.slice(-200); }
    return 'ran' + (said ? ' (' + said.trim().slice(-60).replace(/\s+/g, ' ') + ')' : '');
  } finally { blk.drop(); }
}
function kernel(blk, argv, env, files, cwd, say) {
  const dirs = new Map([['/', new Set()]]); for (const f of files.keys()) { let p = f; while (p !== '/') { const d = p.slice(0, p.lastIndexOf('/')) || '/', n = p.slice(p.lastIndexOf('/') + 1); if (!dirs.has(d)) dirs.set(d, new Set()); if (dirs.get(d).has(n)) break; dirs.get(d).add(n); p = d; } }
  const fds = new Map([[0, null], [1, null], [2, null]]); let u8, dv;
  const str = (p) => { let e = p; while (u8[e]) e++; return dec.decode(u8.slice(p, e)); };
  const at = (dfd, p) => { let s = str(p); if (s[0] !== '/') s = (fds.get(dfd)?.path ?? cwd) + '/' + s; const o = []; for (const x of s.split('/')) if (x === '..') o.pop(); else if (x && x !== '.') o.push(x); return '/' + o.join('/'); };
  const read = (f, p, n, from) => { if (!f?.data) return EBADF; const k = Math.max(0, Math.min(n, f.data.length - from)); u8.set(f.data.subarray(from, from + k), p); return k; };
  const iov = (v, n, each) => { let t = 0; for (let i = 0; i < n; i++) t += each(dv.getUint32(v + 8 * i, true), dv.getUint32(v + 8 * i + 4, true)); return t; };
  const open = (path) => { const data = files.get(path); if (!data && !dirs.has(path)) return ENOENT; let fd = 3; while (fds.has(fd)) fd++; fds.set(fd, { path, data, pos: 0 }); return fd; };
  const stat = (path, p) => { const data = files.get(path), dir = dirs.has(path); if (!data && !dir && path) return ENOENT; u8.fill(0, p, p + 256);
    dv.setUint32(p, 0x7ff, true); dv.setUint32(p + 4, 4096, true); dv.setUint32(p + 16, 1, true); dv.setUint16(p + 28, dir ? 0o40755 : path ? 0o100644 : 0o20666, true); dv.setUint32(p + 32, path.length * 7919 + (data?.length || 0) + 1, true); dv.setUint32(p + 40, data?.length || 0, true); return 0; };
  const call = {
    245: (p) => { const base = p + 64; let q = base + 4 * (argv.length + env.length + 2); u8.fill(0, p, q); dv.setUint32(p + 4, env.length, true); dv.setUint32(p + 8, argv.length, true); dv.setUint32(p + 12, base, true); dv.setUint32(p + 16, base + 4 * (argv.length + 1), true);
      const put = (s, slot) => { const b = enc.encode(s); dv.setUint32(slot, q, true); u8.set(b, q); q += b.length; u8[q++] = 0; }; argv.forEach((s, i) => put(s, base + 4 * i)); env.forEach((s, i) => put(s, base + 4 * (argv.length + 1 + i))); return 0; },
    56: (d, p, f) => (f & 3 ? -30 : open(at(d, p))), 57: (fd) => (fds.delete(fd) ? 0 : EBADF),
    291: (d, p, f, m, o) => stat((f & 0x1000) && !u8[p] ? (fds.get(d)?.path ?? '') : at(d, p), o),
    63: (fd, p, n) => { const f = fds.get(fd); if (f === null) return 0; const r = read(f, p, n, f?.pos); if (r > 0) f.pos += r; return r; }, 67: (fd, p, n, o) => read(fds.get(fd), p, n, o >>> 0),
    65: (fd, v, n) => { const f = fds.get(fd); if (f === null) return 0; if (!f?.data) return EBADF; return iov(v, n, (p, k) => { const r = read(f, p, k, f.pos); f.pos += r; return r; }); },
    62: (fd, hi, lo, o, wh) => { const f = fds.get(fd); if (!f) return -29; f.pos = (wh === 0 ? 0 : wh === 1 ? f.pos : f.data?.length || 0) + lo; dv.setUint32(o, f.pos, true); dv.setUint32(o + 4, 0, true); return 0; },
    61: (fd, p, n) => { const f = fds.get(fd); if (!f || f.data) return -20; const l = f.list ||= ['.', '..', ...dirs.get(f.path)]; let q = p; while (f.pos < l.length) { const b = enc.encode(l[f.pos]), k = (19 + b.length + 1 + 7) & ~7; if (q + k > p + n) break; u8.fill(0, q, q + k);
      dv.setUint32(q, f.pos + 1, true); dv.setUint32(q + 8, f.pos + 1, true); dv.setUint16(q + 16, k, true); u8[q + 18] = dirs.has((f.path === '/' ? '' : f.path) + '/' + l[f.pos]) || f.pos < 2 ? 4 : 8; u8.set(b, q + 19); q += k; f.pos++; } return q - p; },
    64: (fd, p, n) => { say(dec.decode(u8.slice(p, p + n))); return n; }, 66: (fd, v, n) => iov(v, n, (p, k) => { say(dec.decode(u8.slice(p, p + k))); return k; }),
    17: (p) => { const b = enc.encode(cwd); u8.set(b, p); u8[p + b.length] = 0; return b.length + 1; }, 29: () => ENOTTY, 78: () => EINVAL, 48: (d, p) => (files.has(at(d, p)) || dirs.has(at(d, p)) ? 0 : ENOENT),
    25: (fd) => (fds.has(fd) ? 0 : EBADF), 134: (s, a, o) => { if (o) u8.fill(0, o, o + 24); return 0; }, 135: () => 0, 132: () => 0, 96: () => 1, 172: () => 1, 173: () => 0, 178: () => 1, 174: () => 0, 175: () => 0, 176: () => 0, 177: () => 0, 422: () => 0, 124: () => 0, 167: () => 0,
    261: (a, b, c, o) => { if (o) u8.fill(0xff, o, o + 16); return 0; }, 403: (c, p) => { const t = c === 0 ? Date.now() : performance.now(); dv.setBigInt64(p, BigInt(Math.floor(t / 1000)), true); dv.setBigInt64(p + 8, BigInt(Math.floor((t % 1000) * 1e6)), true); return 0; }, 406: (c, p) => { if (p) { dv.setBigInt64(p, 0n, true); dv.setBigInt64(p + 8, 1000n, true); } return 0; },
    278: (p, n) => { for (let i = 0; i < n; i++) u8[p + i] = Math.random() * 256; return n; }, 93: () => { throw END; }, 94: () => { throw END; },
  };
  return (nr, a, b, c, d, e) => { const f = call[nr]; if (!f) return ENOSYS; blk.acquire(); try { const m = blk.pool.memory; if (m.buffer.byteLength < blk.base + blk.size) m.grow(0); u8 = new Uint8Array(m.buffer, blk.base, blk.size); dv = new DataView(m.buffer, blk.base, blk.size); return f(a >>> 0 === a ? a : a | 0, b >>> 0, c, d, e) | 0; } finally { blk.release(); } };
}
