// Go's compiler writes a program's data as active segments, which wasm copies to fixed addresses when an instance is made: in the shared
// memory (to-block.js) the program's block is not known then. This makes them passive and adds a start function that copies them, once per
// memory: address 16, which Go never uses, says that it was done. Other programs come back unchanged.
export function toPassive(src) {
  const enc = new TextEncoder(), dec = new TextDecoder(), U = (n) => { const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; }, S = (n) => { n |= 0; const r = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && (b & 64))) { r.push(b); return r; } r.push(b | 128); } };
  let p = 8; const u = () => { let r = 0, s = 0, b; do { b = src[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; }, leb = () => { let r = 0, s = 0, b; do { b = src[p++]; r |= (b & 127) << s; s += 7; } while (b & 128); return s < 32 && b & 64 ? r | (-1 << s) : r; };
  const secs = []; while (p < src.length) { const id = src[p++], n = u(); secs.push({ id, s: p, e: p + n }); p += n; } const sec = (id) => secs.find((x) => x.id === id), data = sec(11); if (!data || sec(8)) return src;
  p = data.s; const segs = [], n = u(); for (let i = 0; i < n; i++) { const mode = u(); if (mode === 1) return src; if (mode !== 0 || src[p++] !== 0x41) throw Error('data segment'); const at = leb(); if (src[p++] !== 0x0b) throw Error('data offset'); const len = u(); segs.push([at, src.subarray(p, p + len)]); p += len; } if (!segs.length) return src;
  p = sec(1).s; const nt = u(), types = src.subarray(p, sec(1).e); p = sec(3).s; const nf = u(), funcs = src.subarray(p, sec(3).e); p = sec(10).s; const nc = u(), codes = src.subarray(p, sec(10).e);
  let imported = 0; p = sec(2).s; for (let i = u(); i > 0; i--) { for (let k = 0; k < 2; k++) { const l = u(); p += l; } const k = src[p++]; if (k === 0) { u(); imported++; } else if (k === 1) { p++; const f = u(); u(); if (f & 1) u(); } else if (k === 2) { const f = u(); u(); if (f & 1) u(); } else if (k === 3) p += 2; else { p++; u(); } }
  const body = [0, 0x41, 16, 0x28, 2, 0, 0x04, 0x40, 0x0f, 0x0b, 0x41, 16, 0x41, 1, 0x36, 2, 0], list = [U(segs.length)];
  segs.forEach(([at, d], i) => { for (const x of [0x41, ...S(at), 0x41, 0, 0x41, ...S(d.length), 0xfc, 8, ...U(i), 0, 0xfc, 9, ...U(i)]) body.push(x); list.push([1], U(d.length), d); }); body.push(0x0b);
  const fresh = { 1: [U(nt + 1), types, [0x60, 0, 0]], 3: [U(nf + 1), funcs, U(nt)], 8: [U(imported + nf)], 12: [U(segs.length)], 10: [U(nc + 1), codes, U(body.length), body], 11: list };
  const out = [src.subarray(0, 8)], add = (id, b) => { b = b.map((x) => (x instanceof Uint8Array ? x : Uint8Array.from(x))); out.push(Uint8Array.from([id, ...U(b.reduce((t, x) => t + x.length, 0))])); for (const x of b) out.push(x); };
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 10, 11]) if (fresh[id]) add(id, fresh[id]); else if (sec(id)) add(id, [src.subarray(sec(id).s, sec(id).e)]);
  for (const s of secs) if (s.id === 0) add(0, [src.subarray(s.s, s.e)]);
  const r = new Uint8Array(out.reduce((t, x) => t + x.length, 0)); let q = 0; for (const x of out) { r.set(x, q); q += x.length; } return r;
}
