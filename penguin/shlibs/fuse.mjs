// node shlibs/fuse.mjs <in dir> <out dir> [binaryen bin dir]: the desktop's shared libraries fused into a few big ones.
// <in dir>: the files of a release pg-shared-libs-N (walios-shlibs.tar.gz and the packages). <out dir>: usr/lib/<group>.so for each group, and
// the packages again, their programs needing those files instead of 10 to 67 small ones. Nothing is compiled: it works on the finished modules.
// Why: a browser pays per instance and per exported function, in every thread. 60 libraries with 28,000 exports in each of the desktop's 35
// threads cost more than the static GTKs they replaced (notes/shared-libs.md); one module with only the exports the programs use does not.
//
// How: every library gets a fixed place inside the group's memory and table. Before Binaryen's wasm-merge joins them, each library's code is
// rewritten: __memory_base, __table_base, GOT.mem.X and GOT.func.X become "the group's base + a constant" when the group defines X; its imported
// functions name the library that defines them, so that the merge makes them direct calls. Then the export section is cut to what the programs
// (and the groups after this one) import, plus every *_get_type (GtkBuilder looks those up by name), and wasm-opt drops what nothing reaches.
// The result is again a library as ld-link.js knows it: dylink.0, walios.needed, walios.fpcast, walios.slots.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { execFile } from 'node:child_process'; import { createHash } from 'node:crypto'; import { parse, infoOf, ldInfo, hx, I64 } from '../ld-parse.js'; import { untarAll } from '../rootfs.mjs';
const [IN, OUT, BIN = 'node_modules/binaryen/bin'] = process.argv.slice(2), enc = new TextEncoder(), dec = new TextDecoder(), W = OUT + '/work'; fs.mkdirSync(W, { recursive: true }); fs.mkdirSync(OUT + '/usr/lib', { recursive: true });
const FEAT = ['--enable-threads', '--enable-bulk-memory', '--enable-mutable-globals', '--enable-nontrapping-float-to-int', '--enable-sign-ext', '--enable-exception-handling', '--enable-reference-types', '--enable-multivalue', '--enable-simd', '--enable-extended-const', '--enable-tail-call'];
// a native Binaryen (a release from GitHub) or the npm package's tools, which are JavaScript
const run = (tool, args) => new Promise((ok, no) => { const f = path.resolve(BIN, tool), native = /^(\x7fELF|\xcf\xfa\xed\xfe)/.test(fs.readFileSync(f).subarray(0, 4).toString('latin1'));
  execFile(native ? f : process.execPath, native ? args : ['--stack-size=8000', f, ...args], { maxBuffer: 1 << 28 }, (e, out, err) => (e ? no(new Error(tool + ': ' + err.slice(0, 3000))) : ok(out))); });
const U = (n) => { n >>>= 0; const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; }, S = (n) => { n |= 0; const r = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { r.push(b); return r; } r.push(b | 128); } };
const str = (s) => { const b = enc.encode(s); return [...U(b.length), ...b]; }, cat = (l) => Buffer.concat(l.map((x) => (x instanceof Uint8Array ? x : Uint8Array.from(x)))), sec = (id, l) => { const b = cat(l); return cat([[id], U(b.length), b]); }, custom = (n, b) => sec(0, [str(n), b]);
const HEAD = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]), al = (n, a) => Math.ceil(n / a) * a;
const INNER = /^(__wasm_|__tls_|__blk_|__memory_base$|__table_base$|__stack_|__data_end$|__heap_|__dso_handle$|__global_base$|__indirect_function_table$|memory$)/;

// ---- reading: sections, imports, exported globals' values
class R { constructor(b, p = 0) { this.b = b; this.p = p; } u() { let r = 0, s = 0, x; do { x = this.b[this.p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; } s() { let r = 0, s = 0, x; do { x = this.b[this.p++]; r |= (x & 127) << s; s += 7; } while (x & 128); return s < 32 && x & 64 ? r | (-1 << s) : r; } str() { const n = this.u(), s = dec.decode(this.b.subarray(this.p, this.p + n)); this.p += n; return s; } sk() { while (this.b[this.p++] & 128); } }
function sections(b) { const r = new R(b, 8), out = []; while (r.p < b.length) { const id = b[r.p++], n = r.u(); out.push({ id, s: r.p, e: r.p + n }); r.p += n; } return out; }
function importsOf(b, secs) { const s = secs.find((x) => x.id === 2), r = new R(b, s.s), out = []; for (let n = r.u(); n > 0; n--) { const m = r.str(), f = r.str(), k = b[r.p++], a = r.p; if (k === 0) r.u(); else if (k === 1) { r.p++; const g = r.u(); r.u(); if (g & 1) r.u(); } else if (k === 2) { const g = r.u(); r.u(); if (g & 1) r.u(); } else if (k === 3) r.p += 2; else { r.p++; r.u(); } out.push({ m, f, k, desc: b.subarray(a, r.p) }); } return out; }
function globalValues(b, secs, nig) {   // exported i32 constants (data symbols: offsets from the library's memory base)
  const v = []; const g = secs.find((x) => x.id === 6); if (g) { const r = new R(b, g.s); for (let n = r.u(); n > 0; n--) { r.p += 2; let val = null; if (b[r.p] === 0x41) { r.p++; val = r.s(); if (b[r.p] !== 0x0b) val = null; } while (b[r.p] !== 0x0b) { const o = b[r.p++]; if (o === 0x43) r.p += 4; else if (o === 0x44) r.p += 8; else if (o < 0x6a) r.sk(); } r.p++; v.push(val); } }
  const out = new Map(), x = secs.find((s) => s.id === 7), r = new R(b, x.s); for (let n = r.u(); n > 0; n--) { const f = r.str(), k = b[r.p++], i = r.u(); if (k === 3 && i >= nig) out.set(f, v[i - nig]); } return out; }

// ---- rewriting one library's code: get(i) gives [base global, constant] for a global that becomes base + constant
function recode(b, s, get) {
  const r = new R(b, s.s), n = r.u(), out = [U(n)];
  for (let i = 0; i < n; i++) { const size = r.u(), end = r.p + size, parts = []; let from = r.p, len = 0; const put = (x) => { parts.push(x); len += x.length; };
    for (let c = r.u(); c > 0; c--) { r.u(); r.p++; }
    while (r.p < end) { const a = r.p, op = b[r.p++];
      if (op === 0x23) { const g = get(r.u()); if (g) { put(b.subarray(from, a)); put([0x23, ...U(g[0]), 0x41, ...S(g[1]), 0x6a]); from = r.p; } }
      else if (op === 0x24) { if (get(r.u())) throw new Error('a base is written'); }
      else if ((op >= 0x20 && op <= 0x26) || op === 0x41 || op === 0x42 || op === 0x0c || op === 0x0d || op === 0x10 || op === 0x12 || op === 0x14 || op === 0x15 || (op >= 0x02 && op <= 0x04) || (op >= 0x06 && op <= 0x09) || op === 0x18 || op === 0xd0 || op === 0xd2) r.sk();
      else if (op >= 0x28 && op <= 0x3e) { r.sk(); r.sk(); } else if (op === 0x3f || op === 0x40) r.p++; else if (op === 0x11 || op === 0x13) { r.sk(); r.sk(); }
      else if (op === 0x0e) { for (let c = r.u(); c >= 0; c--) r.sk(); } else if (op === 0x43) r.p += 4; else if (op === 0x44) r.p += 8; else if (op === 0x1c) { const c = r.u(); r.p += c; }
      else if (op === 0xfc) { const x = r.u(); if (x === 8 || x === 10 || x === 12 || x === 14) { r.sk(); r.sk(); } else if (x > 7) r.sk(); }
      else if (op === 0xfe) { if (r.u() === 3) r.p++; else { r.sk(); r.sk(); } }
      else if (op === 0xfd) { const x = r.u(); if (x <= 11 || (x >= 84 && x <= 93)) { r.sk(); r.sk(); if (x >= 84 && x <= 91) r.p++; } else if (x === 12 || x === 13) r.p += 16; else if (x >= 21 && x <= 34) r.p++; }
      else if (op > 0xc4 || op === 0x1f) throw new Error('opcode 0x' + op.toString(16)); }
    if (r.p !== end) throw new Error('function end'); put(b.subarray(from, end)); out.push(U(len), ...parts); }
  return out; }

// a program and a library agree on places in the table: both carry this number of the two lists
const idOf = (list, libc) => createHash('sha256').update(JSON.stringify([list.map((x) => x.slice(0, 2)), [...libc.at]])).digest('hex').slice(0, 16);
// ---- fusing a group. libs: [{ name, data }] in ELF's order (the first that defines a symbol wins); want: exported names to keep; outer: symbols that groups before this one define
async function fuse(group, libs, want, wantAddr, needed, libc) {
  const W = OUT + '/work/' + group; fs.mkdirSync(W, { recursive: true });
  const L = libs.map((l, k) => { const b = new Uint8Array(l.data), i = parse(b), secs = sections(b), imps = importsOf(b, secs); return { ...l, k, b, i, secs, imps, vals: globalValues(b, secs, imps.filter((x) => x.k === 3).length) }; });
  let mem = 0, tab = 0, align = 0, tls = 0, tlsAl = 16; const by = new Map(), by2 = new Map(L.map((l) => [l.name, l]));
  for (const l of L) { const d = l.i.dl; align = Math.max(align, d.align); mem = al(mem, 2 ** d.align); l.mem = mem; mem += d.mem; l.tab = tab; tab += d.table;
    const n = l.vals.get('__tls_size') || 0; if (n) { const a = Math.max(l.vals.get('__tls_align') || 16, 16); tlsAl = Math.max(tlsAl, a); tls = al(tls, a); l.tls = tls; tls += n; } else l.tls = -1;
    for (const [n2, e] of l.i.exports) if (!INNER.test(n2) && !by.has(n2)) by.set(n2, { l, e }); }
  // a function whose address is taken by name and that has no place in its library's table gets one behind them all: a thunk of fpcast-emu's one type
  // (as ld-link.js makes at run time, once per thread, for what has none)
  const fp = L[0].i.fpcast, extra = [], addrs = new Set([...L.flatMap((l) => l.imps.filter((x) => x.m === 'GOT.func').map((x) => x.f)), ...wantAddr]);
  for (const n of addrs) { const d = by.get(n); if (d && d.e.kind === 'function' && d.e.own === undefined) { d.at = tab++; extra.push([n, d]); } }
  const thunkAt = tab - extra.length, fnsAt = tab;   // then the functions others call
  const slotOf = (d) => (d.at !== undefined ? d.at : d.e.own !== undefined ? d.l.tab + d.e.own : undefined);
  // the module that imports everything from outside once and hands it to the libraries
  const G = { types: [], tkey: new Map(), imps: [], exps: [], n: [0, 0, 0, 0, 0], seen: new Map(), at: new Map(), defs: [] }; const type = (raw) => { const k = raw.join(); let t = G.tkey.get(k); if (t === undefined) { t = G.types.length; G.types.push(raw); G.tkey.set(k, t); } return t; };
  const outer = (m, f, k, desc) => { const id = k + ':' + m + ':' + f; let x = G.seen.get(id); if (!x) { x = 'x' + G.seen.size; G.seen.set(id, x); G.at.set(id, G.n[k]);
    // the C library is in the program, at fixed places of its table (trim(), below); a function nobody defines (__lsan_*) traps when called
    if (k === 0 && m === 'env' && !libc.lower.has(f)) { G.defs.push([x, new R(desc).u(), libc.at.get(f)]); return x; } G.imps.push([...str(m), ...str(f), k, ...desc]); G.exps.push([...str(x), k, ...U(G.n[k]++)]); } return x; };
  outer('env', 'memory', 2, [3, 1, ...U(65536)]); outer('env', '__indirect_function_table', 1, [0x70, 0, 0]); outer('env', '__libc_base', 3, [0x7f, 0]);
  const files = [];
  for (const l of L) { const { b, secs, imps } = l, g = imps.filter((x) => x.k === 3), rt = new R(b, secs.find((x) => x.id === 1).s), types = []; for (let n = rt.u(); n > 0; n--) { const a = rt.p++; const np = rt.u(); rt.p += np; const nr = rt.u(); rt.p += nr; types.push([...b.subarray(a, rt.p)]); }
    // what each imported global is: [its own number, constant to add]; a GOT entry's import becomes one of the base it counts from (swap)
    const swap = new Map(), place = g.map((x, i) => { if (x.m === 'env' && x.f === '__memory_base') return [i, l.mem]; if (x.m === 'env' && x.f === '__table_base') return [i, l.tab];
      const d = by.get(x.f); if (!d) return null;
      if (x.m === 'GOT.mem' && d.e.kind === 'global') { const v = d.l.vals.get(x.f); if (v === null || v === undefined) throw new Error('no value of ' + x.f); swap.set(x, '__memory_base'); return [i, d.l.mem + v]; }
      if (x.m === 'GOT.func' && d.e.kind === 'function') { swap.set(x, '__table_base'); return [i, slotOf(d)]; }
      return null; });
    const imports = imps.map((x) => { if (swap.has(x)) return [...str('G'), ...str(outer('env', swap.get(x), 3, [0x7f, 0])), 3, 0x7f, 0]; let m = 'G', f; const d = x.m === 'env' ? by.get(x.f) : null;
      if (d && x.k === 0 && d.e.kind === 'function') { m = d.l.name; f = d.l.k + '$' + x.f; } else { let desc = [...x.desc]; if (x.k === 0) desc = U(type(types[new R(x.desc).u()])); else if (x.k === 1) desc = [0x70, 0, ...U(0)]; else if (x.k === 2) desc = [3, 1, ...U(65536)]; else if (x.k === 4) desc = [0, ...U(type(types[new R(x.desc, 1).u()]))]; f = outer(x.m, x.f, x.k, desc); }
      return [...str(m), ...str(f), x.k, ...(x.k === 1 ? [0x70, 0, 0] : x.k === 2 ? [3, 0, ...U(65536)] : x.desc)]; });
    const out = [HEAD]; for (const s of secs) { if (s.id === 0) continue;
      if (s.id === 2) out.push(sec(2, [U(imports.length), ...imports])); else if (s.id === 10) out.push(sec(10, recode(b, s, (i) => place[i])));
      // the library's own globals that start as "base + constant" (addresses of hidden data and functions)
      else if (s.id === 6) { const r = new R(b, s.s), n = r.u(), parts = [U(n)]; let from = r.p; for (let i = 0; i < n; i++) { r.p += 2; for (let o; (o = b[r.p++]) !== 0x0b;) { if (o === 0x23) { const x = place[r.u()]; if (x) { parts.push(b.subarray(from, r.p), [0x41, ...S(x[1]), 0x6a]); from = r.p; } } else if (o === 0x43) r.p += 4; else if (o === 0x44) r.p += 8; else if (o < 0x6a || o > 0x7e) r.sk(); } } parts.push(b.subarray(from, s.e)); out.push(sec(6, parts)); }
      // exports as '<number of the library>$<name>': every library has a __wasm_call_ctors, and some names are in two libraries
      else if (s.id === 7) { const r = new R(b, s.s), e = []; for (let n = r.u(); n > 0; n--) { const f = r.str(), k = b[r.p++]; e.push([...str(l.k + '$' + f), k, ...U(r.u())]); } out.push(sec(7, [U(e.length), ...e])); }
      else if (s.id === 9) { const r = new R(b, s.s), n = r.u(), parts = [U(n)]; let from = r.p; for (let i = 0; i < n; i++) { const f = r.u(); if (f !== 0 && f !== 2) throw new Error('element segment kind ' + f); if (f === 2) r.u(); if (b[r.p] !== 0x23) throw new Error('element offset'); const a = r.p++; const x = place[r.u()]; if (!x) throw new Error('element base'); parts.push(b.subarray(from, a), [0x23, ...U(x[0]), 0x41, ...S(x[1]), 0x6a]); from = r.p; while (b[r.p++] !== 0x0b) if (b[r.p - 1] === 0x41) r.sk(); if (f === 2) r.p++; for (let c = r.u(); c > 0; c--) r.u(); } parts.push(b.subarray(from, s.e)); out.push(sec(9, parts)); }
      else out.push(b.subarray(s.s - 1 - U(s.e - s.s).length, s.e)); }
    const f = W + '/' + l.name + '.wasm'; fs.writeFileSync(f, cat(out)); files.push(f, l.name); }
  // the module behind them all: constructors (a library after the ones it needs), relocations, TLS, and the constants of a library
  const state = new Set(), order = [], visit = (l) => { if (state.has(l)) return; state.add(l); for (const n of l.i.dl.needed) if (by2.has(n)) visit(by2.get(n)); order.push(l); }; L.forEach(visit);
  const Z = { imps: [], calls: { c: [], r: [], t: [] } }; const call = (l, f, k, arg) => { if (!l.i.exports.has(f)) return; Z.calls[k].push(...(arg === undefined ? [] : [0x20, 0, 0x41, ...S(arg), 0x6a]), 0x10, ...U(Z.imps.length)); Z.imps.push([...str(l.name), ...str(l.k + '$' + f), 0, arg === undefined ? 0 : 1]); };
  for (const l of order) { call(l, '__wasm_apply_data_relocs', 'r'); if (l.tls >= 0) call(l, '__wasm_init_tls', 't', l.tls); } for (const l of order) call(l, '__wasm_call_ctors', 'c');
  const odd = new Set(L.flatMap((l) => [...l.i.exports.keys()].filter((n) => /^__wasm_apply/.test(n) && !/^__wasm_apply_(data_relocs|global_relocs|global_tls_relocs)$/.test(n)))); if (odd.size) throw new Error('not handled: ' + [...odd]);   // (wasm-ld calls the global ones itself: from the start function, from __wasm_init_tls)
  const flagLib = order.find((l) => l.vals.get('__wasm_init_memory_flag') !== undefined), consts = [['__tls_size', tls], ['__tls_align', tlsAl]]; if (flagLib) consts.push(['__wasm_init_memory_flag', flagLib.mem + flagLib.vals.get('__wasm_init_memory_flag')]);
  const g = [], fns = [], keepF = new Set(); for (const n of want) { const d = by.get(n); if (!d) continue; if (d.e.kind === 'global') { const v = d.l.vals.get(n); if (v === null || v === undefined) throw new Error('no value of ' + n); g.push([n, d.l.mem + v]); } else if (d.e.kind === 'function') { keepF.add(d.l.name + '\0' + n + '\0' + d.l.k); fns.push([n, d]); } }
  tab += keepF.size;
  // functions to keep are imported by this module and put in the table behind the library's own slots; walios.fns lists them (and the data symbols): see ld-parse.js
  const zt = [[0x60, 0, 0], [0x60, 1, 0x7f, 0]], zk = new Map(); const zexp = [], sigs = [], sigN = new Map(), listF = []; for (const k of keepF) { const [ln, n, lk] = k.split('\0'), sig = by.get(n).e.sig, raw = [0x60, ...U(sig[0].length), ...sig[0], ...U(sig[1].length), ...sig[1]], q = raw.join(); if (!zk.has(q)) { zk.set(q, zt.length); zt.push(raw); } const h = hx(sig[0]) + '>' + hx(sig[1]); if (!sigN.has(h)) { sigN.set(h, sigs.length); sigs.push(h); } listF.push([n, fnsAt + zexp.length, sigN.get(h), slotOf(by.get(n))]); zexp.push(U(Z.imps.length)); Z.imps.push([...str(ln), ...str(lk + '$' + n), 0, ...U(zk.get(q))]); }
  const sigT = (sig) => { const raw = [0x60, ...U(sig[0].length), ...sig[0], ...U(sig[1].length), ...sig[1]], q = raw.join(); if (!zk.has(q)) { zk.set(q, zt.length); zt.push(raw); } return zk.get(q); };
  const from = { 0x7f: [0xa7], 0x7e: [], 0x7d: [0xa7, 0xbe], 0x7c: [0xbf] }, to = { 0x7f: [0xad], 0x7e: [], 0x7d: [0xbc, 0xad], 0x7c: [0xbd] }, thunks = [];
  for (const [n, d] of extra) { const [p, q] = d.e.sig, b = []; p.forEach((t, k) => b.push(0x20, ...U(k), ...from[t])); b.push(0x10, ...U(Z.imps.length)); if (q.length) b.push(...to[q[0]]); else b.push(0x42, 0); thunks.push(b); Z.imps.push([...str(d.l.name), ...str(d.l.k + '$' + n), 0, ...U(sigT(d.e.sig))]); }
  const gb = G.at.get('3:env:__libc_base'), gdef = G.defs.map(([, t, at]) => { const raw = G.types[t], np = new R(raw, 1).u(), b = [0]; if (at === undefined) b.push(0x00); else { for (let i = 0; i < np; i++) b.push(0x20, ...U(i)); b.push(0x23, ...U(gb), 0x41, ...S(at), 0x6a, 0x11, ...U(t), 0); } b.push(0x0b); return [...U(b.length), ...b]; }); G.defs.forEach(([x], i) => G.exps.push([...str(x), 0, ...U(G.n[0] + i)]));
  const ut = sigT([Array(fp).fill(I64), [I64]]), body = (c) => { const f = [0, ...c, 0x0b]; return [...U(f.length), ...f]; }, nf = Z.imps.length;
  Z.imps.push([...str('G'), ...str(outer('env', '__indirect_function_table', 1, [0x70, 0, 0])), 1, 0x70, 0, 0], [...str('G'), ...str(outer('env', '__table_base', 3, [0x7f, 0])), 3, 0x7f, 0]);
  fs.writeFileSync(W + '/G.wasm', cat([HEAD, sec(1, [U(G.types.length), ...G.types]), sec(2, [U(G.imps.length), ...G.imps]), sec(3, [U(G.defs.length), ...G.defs.map(([, t]) => U(t))]), sec(7, [U(G.exps.length), ...G.exps]), sec(10, [U(gdef.length), ...gdef])]));
  fs.writeFileSync(W + '/Z.wasm', cat([HEAD, sec(1, [U(zt.length), ...zt]), sec(2, [U(Z.imps.length), ...Z.imps]), sec(3, [U(3 + thunks.length), [0, 0, 1], ...thunks.map(() => U(ut))]), sec(6, [U(consts.length), ...consts.map(([, v]) => [0x7f, 0, 0x41, ...S(v), 0x0b])]),
    sec(7, [U(3 + consts.length), [...str('E$__wasm_call_ctors'), 0, ...U(nf)], [...str('E$__wasm_apply_data_relocs'), 0, ...U(nf + 1)], [...str('E$__wasm_init_tls'), 0, ...U(nf + 2)], ...consts.map(([n], i) => [...str('E$' + n), 3, ...U(i + 1)])]),
    sec(9, [[thunks.length ? 2 : 1], ...(thunks.length ? [[0, 0x23, 0, 0x41, ...S(thunkAt), 0x6a, 0x0b], U(thunks.length), ...thunks.map((_, i) => U(nf + 3 + i))] : []), [0, 0x23, 0, 0x41, ...S(fnsAt), 0x6a, 0x0b], U(zexp.length), ...zexp]),
    sec(10, [U(3 + thunks.length), body(Z.calls.c), body(Z.calls.r), body(Z.calls.t), ...thunks.map(body)])]));
  const M = W + '/' + group + '.merged.wasm', O = W + '/' + group + '.opt.wasm';
  await run('wasm-merge', [W + '/G.wasm', 'G', ...files, W + '/Z.wasm', 'Z', ...FEAT, '-o', M]);
  // only the E$ exports, by their own names
  { const b = new Uint8Array(fs.readFileSync(M)), secs = sections(b), out = [HEAD]; for (const s of secs) { if (s.id === 0) continue; if (s.id !== 7) { out.push(b.subarray(s.s - 1 - U(s.e - s.s).length, s.e)); continue; }
      const r = new R(b, s.s), e = []; for (let n = r.u(); n > 0; n--) { const f = r.str(), k = b[r.p++], i = r.u(); if (f.startsWith('E$')) e.push([...str(f.slice(2)), k, ...U(i)]); } out.push(sec(7, [U(e.length), ...e])); } fs.writeFileSync(M, cat(out)); }
  await run('wasm-opt', [M, ...FEAT, '--remove-unused-module-elements', '-O2', '-o', O]);
  // dylink.0 first; what the loader reads behind
  const b = fs.readFileSync(O), info = [1, 0]; { const d = [...U(mem), ...U(align), ...U(tab), 0]; info.length = 0; info.push(1, ...U(d.length), ...d); }
  const res = cat([HEAD, custom('dylink.0', info), b.subarray(8), ...(needed.length ? [custom('walios.needed', enc.encode(needed.join('\n')))] : []), custom('walios.fpcast', enc.encode(String(L[0].i.fpcast))), custom('walios.fns', enc.encode(JSON.stringify({ s: sigs, f: listF, g, id: idOf(listF, libc) })))]);
  fs.writeFileSync(OUT + '/usr/lib/' + group, res); const mod = new WebAssembly.Module(res), left = {}; for (const i of WebAssembly.Module.imports(mod)) left[i.module + ':' + i.kind] = (left[i.module + ':' + i.kind] || 0) + 1;
  console.log(`${group}: ${L.length} libraries, ${L.reduce((n, l) => n + l.b.length, 0)} -> ${res.length} bytes; memory ${mem}, table ${tab}, TLS ${tls}; ${fns.length} functions and ${g.length} data symbols kept of ${L.reduce((n, l) => n + l.i.exports.size, 0)} exports; imports ${JSON.stringify(left)}`);
  return { name: group, by, id: idOf(listF, libc), at: new Map(listF.map(([n, at, s]) => [n, [at, sigs[s]]])), outside: WebAssembly.Module.imports(mod).map((i) => i.name) }; }

// ---- the desktop: which libraries, which groups, which exports
const isWasm = (d) => d && typeof d !== 'string' && d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const lib = new Map(untarAll(IN + '/walios-shlibs.tar.gz').filter((e) => /\.so$/.test(e.path)).map((e) => [e.path.split('/').pop(), { name: e.path.split('/').pop(), data: e.data }]));
const need = new Map(); const needs = (n) => { let r = need.get(n); if (!r) need.set(n, r = parse(lib.get(n).data).dl.needed); return r; };
const closure = (first) => { const seen = [], q = [...first]; while (q.length) { const n = q.shift(); if (seen.includes(n)) continue; if (!lib.has(n)) throw new Error('no library ' + n); seen.push(n); q.push(...needs(n)); } return seen; };
const pkgs = fs.readdirSync(IN).filter((f) => /\.pkg\.tar\.gz$/.test(f)).map((f) => ({ f, ents: untarAll(IN + '/' + f) })), progs = [];
for (const p of pkgs) for (const e of p.ents) if (isWasm(e.data)) { const m = new WebAssembly.Module(e.data), i = infoOf(m); if (i?.dl?.needed.length) progs.push({ p, e, i, libs: closure(i.dl.needed), imps: WebAssembly.Module.imports(m) }); }
// the groups: everything the GTK programs of the desktop itself need, GLib included (one instance per thread, no calls between libraries); what a few
// other programs need besides (mousepad's text view, ...); and for xfconfd, which has no window, GLib alone, a second small copy
const libsOf = (re) => [...new Set(progs.filter((x) => re.test(x.e.path)).flatMap((x) => x.libs))], small = libsOf(/\/xfconfd$/), desk = libsOf(/\/(xfwm4|xfce4-panel|xfdesktop|thunar|xfsettingsd|wrapper-2\.0)$/), more = libsOf(/./).filter((n) => !desk.includes(n));
for (const x of progs) x.g = x.libs.every((n) => small.includes(n)) ? ['libdesk-glib.so'] : x.libs.every((n) => desk.includes(n)) ? ['libdesk.so'] : ['libdesk-more.so', 'libdesk.so'];
const groups = [['libdesk.so', desk, []], ['libdesk-more.so', more, ['libdesk.so']], ['libdesk-glib.so', small, []]].filter((g) => g[1].length && progs.some((x) => x.g.includes(g[0])));
const ENV = /^(env|GOT\.mem|GOT\.func)$/, lower = (g) => groups.filter((h) => h[2].includes(g)).flatMap((h) => h[1].flatMap((n) => WebAssembly.Module.imports(new WebAssembly.Module(lib.get(n).data))));
// what the libraries call and no group defines: the C library, which every program has. libcAt: name -> place in the program's list
const common = progs.map((x) => new Set(WebAssembly.Module.exports(new WebAssembly.Module(x.e.data)).map((e) => e.name))).reduce((a, s) => new Set([...a].filter((n) => s.has(n))));
const defines = (ls) => new Set(ls.flatMap((n) => [...parse(lib.get(n).data).exports].filter(([, e]) => e.kind === 'function').map(([f]) => f))), groupDefs = new Map(groups.map(([g, ls]) => [g, defines(ls)])), libcAt = new Map(), libcAddr = new Set();
for (const [g, ls, needed] of groups) for (const n of ls) for (const i of WebAssembly.Module.imports(new WebAssembly.Module(lib.get(n).data))) if (common.has(i.name) && ![g, ...needed].some((h) => groupDefs.get(h).has(i.name))) { if (i.module === 'env' && i.kind === 'function' && !libcAt.has(i.name)) libcAt.set(i.name, libcAt.size); if (i.module === 'GOT.func') libcAddr.add(i.name); }
const made = await Promise.all(groups.map(([g, ls, needed]) => { const imps = [...progs.filter((x) => x.g.includes(g)).flatMap((x) => x.imps), ...lower(g)].filter((i) => ENV.test(i.module)), want = new Set(imps.map((i) => i.name));
  for (const n of ls) for (const [f, e] of parse(lib.get(n).data).exports) if (e.kind === 'function' && /_get_type$/.test(f)) want.add(f);
  return fuse(g, ls.map((n) => lib.get(n)), want, new Set(imps.filter((i) => i.module === 'GOT.func').map((i) => i.name)), needed, { at: libcAt, lower: new Set(needed.flatMap((h) => [...groupDefs.get(h)])) }); }));
// ---- the programs. Linking by name costs a browser several MB in every thread (an object for each function that crosses, and the lists to match them), so it is done
// here: a program calls its library through the table (the library's base, __ld_tb, set by ld-link.js, + a constant), and its C library's functions stand at
// fixed places of its own table, where the libraries call them (__libc_base + a constant). Of the 950 functions each program exports the rest is cut. A name stays if a library asks for it by name, if it starts with _, if only some programs have it (the panel's functions for its plugins), or if the host's JavaScript mentions it
const PG = new URL('..', import.meta.url), js = new Set(fs.readdirSync(PG).filter((f) => /\.js$/.test(f)).flatMap((f) => fs.readFileSync(new URL(f, PG), 'utf8').match(/\w+/g) || [])), gone = new Set([...common].filter((n) => !libcAddr.has(n) && !/^_/.test(n) && !js.has(n)));
const sigOf = (h) => { const [p, r] = h.split('>').map((x) => (x.match(/../g) || []).map((y) => parseInt(y, 16))); return [p, r]; }, CAST = { 0x7f: [[0xa7], [0xad]], 0x7e: [[], []], 0x7d: [[0xa7, 0xbe], [0xbc, 0xad]], 0x7c: [[0xbf], [0xbd]] };
const trim = async (x, k) => { const d = new Uint8Array(x.e.data), out = [HEAD], F = W + '/p' + k, home = made.find((m) => m.name === x.g.at(-1)); let ld, L0; const secs = sections(d), kept = [];
  for (const s of secs) if (s.id === 0) { const r = new R(d, s.s); if (r.str() === 'walios.ld') ld = JSON.parse(dec.decode(d.subarray(r.p, s.e))); else if (!/^(name|walios\.needed|producers|target_features)$/.test(new R(d, s.s).str())) kept.push(d.subarray(s.s - 1 - U(s.e - s.s).length, s.e)); }
  const sigs = new Map(ld.exports), libcL = [...libcAt.keys()], addrL = [...libcAddr].filter((n) => sigs.has(n)), calls = ld.imports.filter(([n]) => home.at.has(n));
  for (const s of secs) { if (s.id === 0) continue; if (s.id === 4) { const r = new R(d, s.s + 2), fl = r.u(); L0 = r.u(); const more = libcL.length + addrL.length; out.push(sec(4, [[1, 0x70, fl], U(L0 + more), ...(fl & 1 ? [U(r.u() + more)] : [])])); continue; } out.push(d.subarray(s.s - 1 - U(s.e - s.s).length, s.e)); }
  // module A: the calls into the library, and the places of the C library's functions (and thunks of fpcast-emu's type for those whose address a library takes)
  const types = [], tk = new Map(), T = ([p, r]) => { const raw = [0x60, ...U(p.length), ...p, ...U(r.length), ...r], q = raw.join(); if (!tk.has(q)) { tk.set(q, types.length); types.push(raw); } return tk.get(q); }, code = [], fns = [], exps = [], imps = [...libcL, ...addrL].map((n) => [...str('P'), ...str(n), 0, ...U(T(sigOf(sigs.get(n))))]), ni = imps.length, body = (b) => { b = [0, ...b, 0x0b]; return [...U(b.length), ...b]; };
  imps.push([...str('P'), ...str('__indirect_function_table'), 1, 0x70, 0, 0]);
  for (const [n, h] of calls) { const [at, h2] = home.at.get(n), g = sigOf(h), t = T(g); if (h !== h2) throw new Error(x.e.path + ' calls ' + n + ' as ' + h + ', it is ' + h2); exps.push([...str(n), 0, ...U(ni + fns.length)]); fns.push(U(t)); code.push(body([...g[0].flatMap((_, i) => [0x20, ...U(i)]), 0x23, 0, 0x41, ...S(at), 0x6a, 0x11, ...U(t), 0])); }
  const th0 = ni + fns.length; addrL.forEach((n, i) => { const [p, r] = sigOf(sigs.get(n)); fns.push(U(T([Array(ld.fpcast).fill(I64), [I64]]))); code.push(body([...p.flatMap((t, j) => [0x20, ...U(j), ...CAST[t][0]]), 0x10, ...U(libcL.length + i), ...(r.length ? CAST[r[0]][1] : [0x42, 0])])); });
  exps.push([...str('__ld_tb'), 3, 0]); const el = [...libcL.map((_, i) => U(i)), ...addrL.map((_, i) => U(th0 + i))];
  fs.writeFileSync(F, cat(out)); fs.writeFileSync(F + '.a', cat([HEAD, sec(1, [U(types.length), ...types]), sec(2, [U(imps.length), ...imps]), sec(3, [U(fns.length), ...fns]), sec(6, [[1, 0x7f, 1, 0x41, 0, 0x0b]]), sec(7, [U(exps.length), ...exps]), sec(9, [[1, 0, 0x41, ...S(L0), 0x0b], U(el.length), ...el]), sec(10, [U(code.length), ...code])]));
  await run('wasm-merge', [F, 'P', F + '.a', 'env', ...FEAT, '-o', F + '.m']);
  { const b = new Uint8Array(fs.readFileSync(F + '.m')), o2 = [HEAD], mine = new Set(calls.map(([n]) => n)); for (const s of sections(b)) { if (s.id === 0) continue; if (s.id !== 7) { o2.push(b.subarray(s.s - 1 - U(s.e - s.s).length, s.e)); continue; }
      const r = new R(b, s.s), e = []; for (let n = r.u(); n > 0; n--) { const f = r.str(), t = b[r.p++], i = r.u(); if (t !== 0 || (!gone.has(f) && !mine.has(f))) e.push([...str(f), t, ...U(i)]); } o2.push(sec(7, [U(e.length), ...e])); } fs.writeFileSync(F, cat(o2)); }
  await run('wasm-opt', [F, ...FEAT, '--remove-unused-module-elements', '-o', F + '.o']); const b = fs.readFileSync(F + '.o'), m = new WebAssembly.Module(b), left = new Set(WebAssembly.Module.imports(m).filter((i) => i.module === 'env').map((i) => i.name)), has = new Set(WebAssembly.Module.exports(m).map((e) => e.name));
  Object.assign(ld, { needed: x.g, exports: ld.exports.filter(([n]) => has.has(n)), imports: ld.imports.filter(([n]) => left.has(n)), libc: L0, slots: Object.fromEntries(addrL.map((n, i) => [n, L0 + libcL.length + i])), home: [home.name, home.id] }); x.was = d.length; x.e.data = cat([b, ...kept, custom('walios.ld', enc.encode(JSON.stringify(ld))), custom('walios.needed', enc.encode(x.g.join('\n')))]); };
{ const q = progs.map((x, k) => () => trim(x, k)); await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) await q.shift()(); })); }
// ---- the packages again: programs that need the groups (walios.needed and the list inside walios.ld)
const tarOf = (ents) => { const parts = [], hdr = (name, size, type, mode, link = '') => { const h = Buffer.alloc(512); h.write(name.slice(0, 99)); h.write((mode & 0o7777).toString(8).padStart(7, '0'), 100); h.write('0000000', 108); h.write('0000000', 116); h.write(size.toString(8).padStart(11, '0'), 124); h.write('00000000000', 136); h[156] = type.charCodeAt(0); h.write(link.slice(0, 99), 157); h.write('ustar\x0000', 257); h.fill(32, 148, 156); let c = 0; for (const x of h) c += x; h.write(c.toString(8).padStart(6, '0') + '\0 ', 148); return h; };
  const long = (t, s) => { const d = Buffer.from(s + '\0'); parts.push(hdr('././@LongLink', d.length, t, 0o644), d, Buffer.alloc(-d.length & 511)); };
  for (const e of ents) { const name = e.dir ? e.path + '/' : e.path; if (Buffer.byteLength(name) > 99) long('L', name); if (e.dir) parts.push(hdr(name, 0, '5', e.mode || 0o755)); else if (e.link !== undefined) { if (e.link.length > 99) long('K', e.link); parts.push(hdr(name, 0, '2', 0o777, e.link)); } else { const d = Buffer.from(e.data); parts.push(hdr(name, d.length, '0', e.mode || 0o644), d, Buffer.alloc(-d.length & 511)); } } parts.push(Buffer.alloc(1024)); return zlib.gzipSync(Buffer.concat(parts), { level: 9 }); };
for (const x of progs) { const m = new WebAssembly.Module(x.e.data);
  const miss = [...new Set(x.imps.filter((i) => /^(env|GOT\.mem|GOT\.func)$/.test(i.module) && i.kind !== 'memory' && !made.some((m2) => x.g.includes(m2.name) && m2.by.has(i.name)) && !/^(__wali_|_Unwind_)/.test(i.name)).map((i) => i.name))]; console.log(`${x.e.path}: ${x.was} -> ${x.e.data.length} bytes, needs ${infoOf(m).dl.needed.join(' ')}${miss.length ? '; defined nowhere: ' + miss.join(' ') : ''}`); }
for (const p of pkgs) fs.writeFileSync(OUT + '/' + p.f, tarOf(p.ents));
fs.writeFileSync(OUT + '/walios-shlibs.tar.gz', tarOf(groups.map(([n]) => ({ path: 'usr/lib/' + n, data: fs.readFileSync(OUT + '/usr/lib/' + n), mode: 0o755 }))));
fs.rmSync(W, { recursive: true, force: true });
