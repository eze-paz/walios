// Reads what load-time linking needs from a wasm module (no dependencies: the loader ld-link.js and the build's shlibs/ld-tool.mjs use it).
// parse(bytes) -> { dl: {mem, align, table, needed}, fpcast, funcImports: [{module, name, sig}], imports: [{module, name, kind}],
//                   exports: Map(name -> {kind, sig?}), block }   where sig = [params, results] as wasm value type bytes.
// A program's own bytes are gone once it is compiled, so its build stores this in the custom section walios.ld (ldInfo, below);
// infoOf(module) reads it back. A library is read from its file, so it needs no such section.
const dec = new TextDecoder(), enc = new TextEncoder();
export const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c;
const KIND = ['function', 'table', 'memory', 'global', 'tag'];

export function parse(b) {
  let o = 8; const u = () => { let r = 0, s = 0, x; do { x = b[o++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; };
  const name = () => { const n = u(), s = dec.decode(b.subarray(o, o + n)); o += n; return s; };
  const limits = () => { const f = b[o++]; u(); if (f & 1) u(); };
  const types = [], imports = [], funcs = [], exports = [], custom = {}, elem = [];   // elem: [function index, position from __table_base]
  while (o < b.length) {
    const id = b[o++], n = u(), end = o + n;
    if (id === 0) { const k = name(); (custom[k] ||= []).push(b.subarray(o, end)); }
    else if (id === 1) for (let c = u(); c-- > 0;) { if (b[o++] !== 0x60) throw new Error('ld: type form ' + b[o - 1]); const np = u(), p = [...b.subarray(o, o + np)]; o += np; const nr = u(), r = [...b.subarray(o, o + nr)]; o += nr; types.push([p, r]); }
    else if (id === 2) for (let c = u(); c-- > 0;) { const e = { module: name(), name: name(), kind: b[o++] };
      if (e.kind === 0) e.type = u(); else if (e.kind === 1) { o++; limits(); } else if (e.kind === 2) limits(); else if (e.kind === 3) o += 2; else if (e.kind === 4) { o++; e.type = u(); }
      imports.push(e); }
    else if (id === 3) for (let c = u(); c-- > 0;) funcs.push(u());
    else if (id === 7) for (let c = u(); c-- > 0;) exports.push({ name: name(), kind: b[o++], index: u() });
    else if (id === 9) for (let c = u(); c-- > 0;) {   // active segments placed at global.get g (+ i32.const k): a side module's, from __table_base
      const f = u(); if (f !== 0 && f !== 2) break; if (f === 2) u();
      let base = null, k = 0; for (;;) { const op = b[o++]; if (op === 0x0b) break; if (op === 0x23) { u(); base = 0; } else if (op === 0x41) { let r = 0, sh = 0, x; do { x = b[o++]; r |= (x & 127) << sh; sh += 7; } while (x & 128); if (sh < 32 && (x & 64)) r |= -1 << sh; k = r; } else if (op !== 0x6a) { base = null; break; } }
      if (f === 2) o++; const n2 = u(); for (let i = 0; i < n2; i++) { const fi = u(); if (base !== null) elem.push([fi, k + i]); } }
    o = end;
  }
  const fi = imports.filter((x) => x.kind === 0), fnType = (i) => (i < fi.length ? fi[i].type : funcs[i - fi.length]);
  const dl = { mem: 0, align: 0, table: 0, needed: [] };
  if (custom['dylink.0']) { const s = custom['dylink.0'][0]; let p = 0; const v = () => { let r = 0, h = 0, x; do { x = s[p++]; r += (x & 127) * 2 ** h; h += 7; } while (x & 128); return r; };
    while (p < s.length) { const k = s[p++], n = v(), e = p + n; if (k === 1) { dl.mem = v(); dl.align = v(); dl.table = v(); } else if (k === 2) for (let c = v(); c-- > 0;) { const m = v(); dl.needed.push(dec.decode(s.subarray(p, p + m))); p += m; } p = e; } }
  for (const s of custom['walios.needed'] || []) for (const x of dec.decode(s).split('\n')) if (x && !dl.needed.includes(x)) dl.needed.push(x);
  let fpcast = custom['walios.fpcast'] ? +dec.decode(custom['walios.fpcast'][0]) || 0 : 0;
  if (!custom['walios.fpcast']) for (const [p, r] of types) if ((p.length === 32 || p.length === 16) && p.every((x) => x === I64) && r.length === 1 && r[0] === I64) { fpcast = p.length; break; }
  // a library's own table slot of an exported function (its code takes &f there, hidden visibility binding locally): the function itself
  // in the element segment, or after --fpcast-emu its thunk, which binaryen names byn$fpcast-emu$<name> (the name section, wasm-opt -g)
  const fname = new Map(); if (custom.name) { const s = custom.name[0]; let p = 0; const v = () => { let r = 0, h = 0, x; do { x = s[p++]; r += (x & 127) * 2 ** h; h += 7; } while (x & 128); return r; };
    while (p < s.length) { const k = s[p++], n = v(), e = p + n; if (k === 1) for (let c = v(); c-- > 0;) { const i = v(), m = v(); fname.set(i, dec.decode(s.subarray(p, p + m))); p += m; } p = e; } }
  const posOf = new Map(), posByName = new Map(); for (const [fi, at] of elem) { if (!posOf.has(fi)) posOf.set(fi, at); const n = fname.get(fi); if (n !== undefined && !posByName.has(n)) posByName.set(n, at); }
  const kept = custom['walios.slots'] ? JSON.parse(dec.decode(custom['walios.slots'][0])) : null;   // written at build time (ld-tool.mjs slots): to-block.js drops the name section
  const ex = new Map(); for (const e of exports) { if (e.kind !== 0) { ex.set(e.name, { kind: KIND[e.kind] }); continue; }
    const n = fname.get(e.index), own = kept ? kept[e.name] : (n !== undefined ? posByName.get('byn$fpcast-emu$' + n) : undefined) ?? posOf.get(e.index);
    ex.set(e.name, { kind: 'function', sig: types[fnType(e.index)], ...(own !== undefined ? { own } : {}) }); }
  // a fused library (shlibs/fuse.mjs) has the functions others may call in the table, behind its own slots, and lists them here with its data symbols' offsets: an engine
  // makes an object for every export of every instance, but only for those entries of a table that are asked for
  if (custom['walios.fns']) { const j = JSON.parse(dec.decode(custom['walios.fns'][0])), sg = j.s.map(sh); for (const [n, at, s, own] of j.f) ex.set(n, { kind: 'function', sig: sg[s], at, ...(own !== undefined ? { own } : {}) }); for (const [n, at] of j.g) ex.set(n, { kind: 'global', at }); ex.set('#' + j.id, { kind: 'global', at: 0 }); }   // '#id': see ld-link.js home
  return { dl, fpcast, funcImports: fi.map((x) => ({ module: x.module, name: x.name, sig: types[x.type] })),
    imports: imports.map((x) => ({ module: x.module, name: x.name, kind: KIND[x.kind] })), exports: ex, block: !!custom['walios.block'] };
}

// walios.ld: what the loader needs of a program, as JSON (signatures as hex strings "7f7f>7f")
export const hx = (a) => a.map((x) => x.toString(16).padStart(2, '0')).join(''), hs = ([p, r]) => hx(p) + '>' + hx(r);
const sh = (s) => { const [p, r] = s.split('>'), h = (x) => (x.match(/../g) || []).map((y) => parseInt(y, 16)); return [h(p), h(r)]; };
export function ldInfo(bytes) {
  const i = parse(bytes);
  return JSON.stringify({ v: 1, fpcast: i.fpcast, needed: i.dl.needed, imports: i.funcImports.filter((x) => x.module === 'env').map((x) => [x.name, hs(x.sig)]),
    exports: [...i.exports].filter(([, e]) => e.kind === 'function').map(([n, e]) => [n, hs(e.sig)]) });
}
const infos = new WeakMap();
export function infoOf(module) {
  let r = infos.get(module); if (r !== undefined) return r; r = null;
  const s = WebAssembly.Module.customSections(module, 'walios.ld')[0];
  const needed = WebAssembly.Module.customSections(module, 'walios.needed').flatMap((x) => dec.decode(x).split('\n')).filter(Boolean);
  if (s) { const j = JSON.parse(dec.decode(s)), ex = new Map(); for (const e of WebAssembly.Module.exports(module)) ex.set(e.name, { kind: e.kind });
    for (const [n, g] of j.exports) ex.set(n, { kind: 'function', sig: sh(g), own: j.slots?.[n] });
    r = { libc: j.libc, home: j.home, dl: { mem: 0, align: 0, table: 0, needed: [...new Set([...j.needed, ...needed])] }, fpcast: j.fpcast, funcImports: j.imports.map(([n, g]) => ({ module: 'env', name: n, sig: sh(g) })),
      imports: WebAssembly.Module.imports(module).map((x) => ({ module: x.module, name: x.name, kind: x.kind })), exports: ex, block: WebAssembly.Module.customSections(module, 'walios.block').length > 0 };
  } else if (needed.length || WebAssembly.Module.customSections(module, 'dylink.0').length) r = { error: 'it needs shared libraries but was built without the walios.ld section (penguin/shlibs/ld-tool.mjs ldinfo)' };
  infos.set(module, r); return r;
}
export const forgetInfo = (module) => infos.delete(module);   // read again when it is asked for

// ---- a library's info for the loader, packed: pack(parse(bytes)) is one flat buffer (on a SharedArrayBuffer where there is one), so the
// tab's workers share a single copy (posting it copies nothing; ld-cache.js) instead of each holding its own Map of every export, about
// 24 MB of objects for walios's 198 libraries. unpack(buf) reads it in place: exports.get(name) probes a hash table in the buffer.
// Layout (little endian u32 unless said): header H words; needed [off, len]; imports [name off, module off, name len u16, module len u16,
// kind u8, 3 pad, sig]; exports [name off, hash, name len u16, kind u8, pad, sig, own (-1: none), at (a function's place in the table from __table_base, a data symbol's offset; valid when pad is 1)]; hash table (entry + 1, 0 empty);
// signature offsets; signatures [np, params, nr, results]; strings (UTF-8).
const H = 16, NOSIG = 0xffffffff, K = { name: null, buf: new Uint8Array(1024), kb: null, n: 0, h: 0 };
const fnv = (u, o, n) => { let h = 0x811c9dc5; for (let i = 0; i < n; i++) h = Math.imul(h ^ u[o + i], 0x01000193); return h >>> 0; };
export function pack(i) {
  const strs = [], sOff = new Map(); let sLen = 0;
  const S = (s) => { let o = sOff.get(s); if (!o) { const b = enc.encode(s); o = [sLen, b.length, b]; sOff.set(s, o); strs.push(b); sLen += b.length; } return o; };
  const sigs = [], sigIx = new Map(); const G = (g) => { if (!g) return NOSIG; const k = g[0].join(',') + '>' + g[1].join(','); let x = sigIx.get(k); if (x === undefined) { x = sigs.length; sigIx.set(k, x); sigs.push(g); } return x; };
  const fsig = new Map(i.funcImports.map((x) => [x.module + '\0' + x.name, x.sig]));
  const need = i.dl.needed.map(S), imps = i.imports.map((x) => [S(x.name), S(x.module), KIND.indexOf(x.kind), x.kind === 'function' ? G(fsig.get(x.module + '\0' + x.name)) : NOSIG]);
  const exps = [...i.exports].map(([n, e]) => { const s = S(n); return [s, fnv(s[2], 0, s[1]), KIND.indexOf(e.kind), G(e.sig), e.own ?? -1, e.at]; });
  let hs = 1; while (hs < exps.length * 2) hs <<= 1;
  const sigB = sigs.reduce((a, [p, r]) => a + 2 + p.length + r.length, 0);
  const oNeed = H * 4, oImp = oNeed + need.length * 8, oExp = oImp + imps.length * 20, oHash = oExp + exps.length * 24, oSigO = oHash + hs * 4, oSig = oSigO + sigs.length * 4, oStr = oSig + sigB, len = oStr + sLen;
  const buf = typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(len) : new ArrayBuffer(len), u = new Uint8Array(buf), d = new DataView(buf), w = (o, v) => d.setUint32(o, v >>> 0, true);
  [1, i.fpcast, i.dl.mem, i.dl.align, i.dl.table, i.block ? 1 : 0, need.length, imps.length, exps.length, hs, sigs.length, oNeed, oImp, oExp, oSig, oStr].forEach((v, k) => w(k * 4, v));
  need.forEach(([o, n], k) => { w(oNeed + k * 8, o); w(oNeed + k * 8 + 4, n); });
  imps.forEach(([n, m, kind, g], k) => { const o = oImp + k * 20; w(o, n[0]); w(o + 4, m[0]); d.setUint16(o + 8, n[1], true); d.setUint16(o + 10, m[1], true); u[o + 12] = kind; w(o + 16, g); });
  exps.forEach(([n, h, kind, g, own, at], k) => { const o = oExp + k * 24; w(o, n[0]); w(o + 4, h); d.setUint16(o + 8, n[1], true); u[o + 10] = kind; w(o + 12, g); d.setInt32(o + 16, own, true); if (at !== undefined) { u[o + 11] = 1; w(o + 20, at); }
    let j = h & (hs - 1); while (d.getUint32(oHash + j * 4, true)) j = (j + 1) & (hs - 1); w(oHash + j * 4, k + 1); });
  let p = oSig; sigs.forEach(([pa, r], k) => { w(oSigO + k * 4, p); u[p++] = pa.length; u.set(pa, p); p += pa.length; u[p++] = r.length; u.set(r, p); p += r.length; });
  p = oStr; for (const b of strs) { u.set(b, p); p += b.length; }
  return u;
}
export function unpack(u) {
  const d = new DataView(u.buffer, u.byteOffset, u.byteLength), r = (k) => d.getUint32(k * 4, true);
  const [fpcast, mem, align, table, block, nNeed, nImp, nExp, hs, , oNeed, oImp, oExp, oSig, oStr] = Array.from({ length: 15 }, (_, k) => r(k + 1)), oHash = oExp + nExp * 24, oSigO = oHash + hs * 4;
  const str = (o, n) => { o += oStr; let s = ''; for (let k = 0; k < n; k++) { const c = u[o + k]; if (c > 127) return dec.decode(u.slice(o, o + n)); s += String.fromCharCode(c); } return s; };
  const sig = (g) => { if (g === NOSIG) return undefined; let p = d.getUint32(oSigO + g * 4, true); const np = u[p++], pa = Array.from(u.subarray(p, p + np)); p += np; const nr = u[p++]; return [pa, Array.from(u.subarray(p, p + nr))]; };
  const exports = { get(name) {
    if (name !== K.name) { let n = name.length, kb = K.buf; if (n > kb.length) { kb = enc.encode(name); n = kb.length; } else for (let k = 0; k < n; k++) { const c = name.charCodeAt(k); if (c > 127) { kb = enc.encode(name); n = kb.length; break; } kb[k] = c; }
      K.name = name; K.kb = kb; K.n = n; K.h = fnv(kb, 0, n); }   // the loader asks every library in turn for the same name: hash it once
    const { kb, n, h } = K;
    for (let j = h & (hs - 1); ; j = (j + 1) & (hs - 1)) { const e = d.getUint32(oHash + j * 4, true); if (!e) return undefined; const o = oExp + (e - 1) * 24;
      if (d.getUint32(o + 4, true) !== h || d.getUint16(o + 8, true) !== n) continue; const so = oStr + d.getUint32(o, true); let k = 0; while (k < n && u[so + k] === kb[k]) k++; if (k < n) continue;
      const own = d.getInt32(o + 16, true); return { kind: KIND[u[o + 10]], sig: sig(d.getUint32(o + 12, true)), ...(own >= 0 ? { own } : {}), ...(u[o + 11] ? { at: d.getUint32(o + 20, true) } : {}) }; } } };
  const imp = (k) => { const o = oImp + k * 20; return { name: str(d.getUint32(o, true), d.getUint16(o + 8, true)), module: str(d.getUint32(o + 4, true), d.getUint16(o + 10, true)), kind: KIND[u[o + 12]], g: d.getUint32(o + 16, true) }; };
  return { fpcast, block: !!block, dl: { mem, align, table, needed: Array.from({ length: nNeed }, (_, k) => str(d.getUint32(oNeed + k * 8, true), d.getUint32(oNeed + k * 8 + 4, true))) }, exports,
    get imports() { return Array.from({ length: nImp }, (_, k) => { return imp(k); }); },   // [{module, name, kind, g}]: g, a function's signature for sig(g)
    sig };
}
