// Converts a walios program so that it runs inside a block of one memory shared by all programs.
// Every address gets a bounds check and the block's start added: both are globals the host sets, so
// the block can be moved while the program waits in a system call. node to-block.mjs in.wasm out.wasm
import fs from 'node:fs';
export function toBlock(src) {
  const U = (n) => { n >>>= 0; const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; };
  const S = (n) => { n |= 0; const r = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && (b & 64))) { r.push(b); return r; } r.push(b | 128); } };
  const str = (s) => [...U(s.length), ...Buffer.from(s)];
  let p = 8; const u = () => { let r = 0, s = 0, b; do { b = src[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; }, sk = () => { while (src[p++] & 128); };
  const secs = []; while (p < src.length) { const id = src[p++], n = u(); secs.push({ id, s: p, e: p + n }); p += n; }
  const sec = (id) => secs.find((x) => x.id === id), body = (id) => { const s = sec(id); p = s.s; const n = u(); return [n, src.subarray(p, s.e)]; };
  // types, imports (functions, memory), globals
  p = sec(1).s; const types = []; for (let i = u(); i > 0; i--) { if (src[p++] !== 0x60) throw Error('type'); const np = u(), a = [...src.subarray(p, p + np)]; p += np; const nr = u(), r = [...src.subarray(p, p + nr)]; p += nr; types.push([a, r]); }
  let min = 0, max = 0, brk = -1, nif = 0, nig = 0; const imps = [];
  p = sec(2).s; for (let i = u(); i > 0; i--) { const a = p; const ml = u(), m = Buffer.from(src.subarray(p, p + ml)).toString(); p += ml; const fl = u(), f = Buffer.from(src.subarray(p, p + fl)).toString(); p += fl; const k = src[p++];
    if (k === 0) { const t = u(); if (m === 'wali' && f === 'SYS_brk') { brk = nif; if (types[t][0].join() !== '127' || types[t][1].join() !== '126') throw Error('brk type'); } nif++; imps.push(src.subarray(a, p)); }
    else if (k === 2) { u(); min = u(); max = u(); }
    else if (k === 3) { p += 2; nig++; imps.push(src.subarray(a, p)); } else if (k === 1) { p++; const g = u(); u(); if (g & 1) u(); imps.push(src.subarray(a, p)); } else throw Error('import kind ' + k); }
  if (sec(5)) { p = sec(5).s; u(); u(); min = u(); max = u(); }
  if (brk < 0) throw Error('no SYS_brk import to carry memory.grow');
  p = sec(3).s; const ft = []; for (let i = u(); i > 0; i--) ft.push(u());
  const [ng, globs] = body(6), [ne, exps] = body(7), G = nig + ng, L = G + 1, XL = nif + ft.length;
  if (sec(11)) { p = sec(11).s; for (let i = u(); i > 0; i--) { if (src[p] !== 1) throw Error('active data segment'); p++; const n = u(); p += n; } }
  const g = (x) => [0x20, ...U(x)], st = (x) => [0x21, ...U(x)], te = (x) => [0x22, ...U(x)], k = (n) => [0x41, ...S(n)], gg = [0x23, ...U(G)], gl = [0x23, ...U(L)];
  const VT = { 0x7f: 0, 0x7e: 1, 0x7d: 2, 0x7c: 3, 0x7b: 4 }, STORE = { 0x36: 0x7f, 0x3a: 0x7f, 0x3b: 0x7f, 0x37: 0x7e, 0x3c: 0x7e, 0x3d: 0x7e, 0x3e: 0x7e, 0x38: 0x7d, 0x39: 0x7c };
  const RM = [0x7f, 0x7e, 0x7f, 0x7f, 0x7e, 0x7e, 0x7e];
  let sites = 0; const bodies = []; p = sec(10).s; const n = u(), chunks = [];
  for (let i = 0; i < n; i++) {
    const size = u(), end = p + size, ls = p; let nl = types[ft[i]][0].length; const lg = u(), l0 = p; for (let j = 0; j < lg; j++) { nl += u(); p++; } const locals = src.subarray(l0, p), code = p;
    const T = nl, N = nl + 1, o = []; // locals: T address, N length; then two of each value type
    const V = (ty, nth) => nl + 2 + VT[ty] * 2 + nth; let used = false, from = p; const flush = (to) => { if (to > from) o.push(src.subarray(from, to)); };
    const emit = (a, bytes) => { flush(a); o.push(bytes); from = p; used = true; };
    // [address] -> [address inside the shared memory]; small offsets stay in the instruction (each block is followed by a spare page)
    const tr = (off) => [...(off >= 65000 ? [0x41, ...S(off), 0x6a] : []), ...te(T), ...gl, 0x4f, 0x04, 0x40, 0x00, 0x0b, ...g(T), ...gg, 0x6a];
    const acc = (a, pre, vals) => { const al = u(), off = u(); if (al >= 64) throw Error('memory index'); const lane = pre.lane ? [src[p++]] : []; sites++; const c = {}, idx = vals.map((v) => V(v, (c[v] = (c[v] ?? -1) + 1)));
      emit(a, [...idx.slice().reverse().flatMap(st), ...tr(off), ...idx.flatMap(g), ...pre.op, ...U(al), ...U(off >= 65000 ? 0 : off), ...lane]); };
    while (p < end) {
      const a = p, op = src[p++];
      if (op >= 0x28 && op <= 0x3e) { acc(a, { op: [op] }, STORE[op] ? [STORE[op]] : []); continue; }
      if (op === 0x3f) { p++; emit(a, [...gg, ...k(8), 0x6b, 0x28, 2, 0, ...k(16), 0x76]); continue; }
      if (op === 0x40) { p++; emit(a, [...k(-0x80000000), 0x72, 0x10, ...U(brk), 0xa7]); continue; }
      if (op === 0xfc) { const s = u();
        if (s === 8) { const seg = u(); p++; emit(a, [...st(N), ...st(V(0x7f, 0)), ...g(N), 0x10, ...U(XL), ...g(V(0x7f, 0)), ...g(N), 0xfc, 8, ...U(seg), 0]); }
        else if (s === 10) { p += 2; emit(a, [...st(N), ...st(V(0x7f, 0)), ...g(N), 0x10, ...U(XL), ...g(V(0x7f, 0)), ...g(N), 0x10, ...U(XL), ...g(N), 0xfc, 10, 0, 0]); }
        else if (s === 11) { p++; emit(a, [...st(N), ...st(V(0x7f, 0)), ...g(N), 0x10, ...U(XL), ...g(V(0x7f, 0)), ...g(N), 0xfc, 11, 0]); }
        else if (s === 12 || s === 14) { u(); u(); } else if (s > 7) u(); continue; }
      if (op === 0xfe) { const s = u(), pre = { op: [0xfe, ...U(s)] };
        if (s === 3) p++; else if (s === 0) acc(a, pre, [0x7f]); else if (s === 1) acc(a, pre, [0x7f, 0x7e]); else if (s === 2) acc(a, pre, [0x7e, 0x7e]); else if (s <= 0x16) acc(a, pre, []);
        else if (s <= 0x1d) acc(a, pre, [RM[s - 0x17]]); else if (s <= 0x47) acc(a, pre, [RM[(s - 0x1e) % 7]]); else { const t = RM[s - 0x48]; acc(a, pre, [t, t]); } continue; }
      if (op === 0xfb) { const s = u(); if (s >= 20 && s <= 23) sk(); else if (s < 28) throw Error('gc opcode ' + s); continue; }   // ref.test, ref.cast: CPython's call trampolines
      if (op === 0xfd) { const s = u(), pre = { op: [0xfd, ...U(s)] };
        if (s <= 10 || s === 92 || s === 93) acc(a, pre, []); else if (s === 11) acc(a, pre, [0x7b]); else if (s >= 84 && s <= 91) acc(a, { ...pre, lane: true }, [0x7b]);
        else if (s === 12 || s === 13) p += 16; else if (s >= 21 && s <= 34) p++; continue; }
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) sk();
      else if (op === 0x07 || op === 0x08 || op === 0x09 || op === 0x18 || op === 0x0c || op === 0x0d || op === 0x10 || op === 0x12 || (op >= 0x20 && op <= 0x26) || op === 0x41 || op === 0x42 || op === 0xd0 || op === 0xd2) sk();
      else if (op === 0x0e) { const c = u(); for (let j = 0; j <= c; j++) u(); } else if (op === 0x11 || op === 0x13) { u(); u(); } else if (op === 0x1c) { const c = u(); p += c; }
      else if (op === 0x1f) { sk(); for (let c = u(); c > 0; c--) { const t = src[p++]; if (t < 2) u(); u(); } }
      else if (op === 0x43) p += 4; else if (op === 0x44) p += 8; else if (op > 0xc4) throw Error('opcode ' + op.toString(16));
    }
    if (!used) { chunks.push(src.subarray(ls, end)); continue; }
    flush(end); const head = [...U(lg + 6), ...locals, 2, 0x7f, 2, 0x7f, 2, 0x7e, 2, 0x7d, 2, 0x7c, 2, 0x7b]; chunks.push([head, ...o]);
  }
  // xl(address, length) for the bulk instructions; the block's true size is kept just before its start.
  // (The check must stay free of calls: a call on its failure path made Python over twice as slow in Chromium.)
  const xl = [1, 1, 0x7f, ...gg, ...k(8), 0x6b, 0x28, 2, 0, 0x22, 2, ...g(0), 0x49, ...g(1), ...g(2), ...g(0), 0x6b, 0x4b, 0x72, 0x04, 0x40, 0x00, 0x0b, ...g(0), ...gg, 0x6a, 0x0b];
  chunks.push(xl);
  const parts = [src.subarray(0, 8)]; const len = (b) => b.reduce((t, x) => t + x.length, 0), add = (id, b) => { parts.push(Uint8Array.from([id, ...U(len(b))])); for (const x of b) parts.push(x instanceof Uint8Array ? x : Uint8Array.from(x)); };
  for (const s of secs) { const raw = src.subarray(s.s, s.e);
    if (s.id === 0 || s.id === 5 || s.id === 8) continue;
    if (s.id === 1) { p = s.s; const c = u(); add(1, [U(c + 1), src.subarray(p, s.e), [0x60, 2, 0x7f, 0x7f, 1, 0x7f]]); }
    else if (s.id === 2) add(2, [U(imps.length + 1), ...imps, [...str('env'), ...str('memory'), 2, 3, 1, ...U(65536)]]);
    else if (s.id === 3) { p = s.s; u(); add(3, [U(ft.length + 1), src.subarray(p, s.e), U(types.length)]); }
    else if (s.id === 6) add(6, [U(ng + 2), globs, [0x7f, 1, 0x41, 0, 0x0b, 0x7f, 1, 0x41, 0, 0x0b]]);
    else if (s.id === 7) { const ex = [[...str('__blk_G'), 3, ...U(G)], [...str('__blk_L'), 3, ...U(L)]]; if (sec(8)) { p = sec(8).s; ex.push([...str('__blk_start'), 0, ...U(u())]); } add(7, [U(ne + ex.length), exps, ...ex]); }
    else if (s.id === 10) { const b = [U(chunks.length)]; for (const c of chunks) { const list = c instanceof Uint8Array ? [c] : Array.isArray(c[0]) || c[0] instanceof Uint8Array ? c : [c]; b.push(U(len(list))); for (const x of list) b.push(x); } add(10, b); }
    else add(s.id, [raw]); }
  add(0, [str('walios.block'), [...new Uint8Array(new Uint32Array([min, max]).buffer)]]);
  const out = new Uint8Array(len(parts)); let q = 0; for (const x of parts) { out.set(x, q); q += x.length; } out.sites = sites; return out;
}
if (process.argv[2]?.endsWith('.wasm')) { const a = fs.readFileSync(process.argv[2]), t = performance.now(), b = toBlock(a); console.log(process.argv[2], a.length, '->', b.length, 'bytes,', b.sites, 'accesses,', Math.round(performance.now() - t), 'ms'); new WebAssembly.Module(b); console.log('valid'); fs.writeFileSync(process.argv[3], b); }
