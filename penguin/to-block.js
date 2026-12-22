// Converts a walios program so that it runs inside a block of one memory shared by all programs.
// An address is checked against the program's size (global __blk_L) and the block's start is added (global __blk_G);
// the host sets both, so the block can be moved while the program waits in a system call. Every loop also looks at one
// word of the block's header, so that Linux can stop the program (kill, Ctrl+C) or give another one its turn.
// Works on programs and on .so side modules. Command line: to-block.mjs.
//
// What makes it cheap: the converter follows every value through a function. It knows which addresses are "a checked
// pointer plus a small number" and leaves their check out (the spare page after a block's memory belongs to the block),
// and it keeps __blk_G in a local until something runs that may move the block (a call, a system call).
// Two assumptions, true in pool.js: a program's size never shrinks while a function of it runs, and a block's memory is
// followed by a spare page. Each option below switches one idea off, for measurements.
const enc = new TextEncoder(), dec = new TextDecoder(), SPARE = 65536, FRONT = 65536 - 64, BIG = 2 ** 32 - 1, HI = 2 ** 30, STEP = 4096, TICK = 65532, SIZE = 65528;   // the two header words, counted back from the block's start
// How many values each plain instruction takes (each gives one back), and how many bytes each load and store touches.
const UN = new Uint8Array(256), WID = new Uint8Array(256), STORE = new Uint8Array(256);
for (let o = 0x45; o <= 0xc4; o++) UN[o] = o === 0x45 || o === 0x50 || (o >= 0x67 && o <= 0x69) || (o >= 0x79 && o <= 0x7b) || (o >= 0x8b && o <= 0x91) || (o >= 0x99 && o <= 0x9f) || o >= 0xa7 ? 1 : 2;
[4, 8, 4, 8, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4, 4, 8, 4, 8, 1, 2, 1, 2, 4].forEach((n, i) => { WID[0x28 + i] = n; });
for (const [o, t] of [[0x36, 0x7f], [0x3a, 0x7f], [0x3b, 0x7f], [0x37, 0x7e], [0x3c, 0x7e], [0x3d, 0x7e], [0x3e, 0x7e], [0x38, 0x7d], [0x39, 0x7c]]) STORE[o] = t;
const SIMD1 = new Set([...[15, 16, 17, 18, 19, 20, 21, 22, 24, 25, 27, 29, 31, 33, 77, 83, 94, 95, 96, 97, 98, 99, 100, 103, 104, 105, 106, 116, 117, 122, 124, 125, 126, 127, 128, 129, 131, 132, 135, 136, 137, 138, 148, 160, 161, 163, 164, 167, 168, 169, 170, 192, 193, 195, 196, 199, 200, 201, 202, 224, 225, 227, 236, 237, 239], ...[248, 249, 250, 251, 252, 253, 254, 255, 257, 258, 259, 260]]);
const simdArity = (s) => (s === 12 ? 0 : SIMD1.has(s) ? 1 : s === 82 || (s >= 261 && s <= 268) || s === 275 ? 3 : 2);
const RM = [0x7f, 0x7e, 0x7f, 0x7f, 0x7e, 0x7e, 0x7e], RMW = [4, 8, 1, 2, 1, 2, 4], SW = [16, 8, 8, 8, 8, 8, 8, 1, 2, 4, 8, 16];
// The form of the limit check, per browser (measured with bench.py, notes/speed.md): WebKit pays for a branch on every check, so there a bad
// address is sent to the last byte of the 4 GB instead ('pick', branch-free); Chromium and Firefox do best with the branch ('if').
// A program converted in one browser and run in another is still safe, only slower. In Node: BROWSER (the browser the test runs).
const TRAP = (() => { try { const b = typeof process !== 'undefined' && process.env?.BROWSER; if (b) return b === 'webkit' ? 'pick' : 'if';
  const ua = globalThis.navigator?.userAgent || ''; return /AppleWebKit/.test(ua) && !/Chrom|Android|Node/.test(ua) ? 'pick' : 'if'; } catch { return 'if'; } })();
export function toBlock(src, { loops = true, every = 1024, hint = true, keepG = true, facts = true, loopFacts = true, fold = true, check = true, trap = TRAP, own = true, names = false, params = 0, attn = -1 } = {}) {
  const U = (n) => { n >>>= 0; const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; };
  const S = (n) => { n |= 0; const r = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { r.push(b); return r; } r.push(b | 128); } }, LOOK = [0x41, ...S(TICK), 0x6b, 0x28, 2, 0];   // an ordinary load is enough: the loop it is in also has the tick call, so no compiler moves it out; an atomic one cost 2 to 12 ms of 250 to 340
  const str = (s) => [...U(s.length), ...enc.encode(s)];
  let p = 8; const u = () => { let b = src[p++]; if (b < 128) return b; let r = b & 127, s = 128; do { b = src[p++]; r += (b & 127) * s; s *= 128; } while (b & 128); return r; }, sk = () => { while (src[p++] & 128); };
  const si = () => { let r = 0, s = 0, b; do { b = src[p++]; r |= (b & 127) << s; s += 7; } while (b & 128); return s < 32 && b & 64 ? r | (-1 << s) : r; };
  const secs = []; while (p < src.length) { const id = src[p++], n = u(); secs.push({ id, s: p, e: p + n }); p += n; }
  let data = 0, dataBase = -1; const side = secs[0].id === 0 && dec.decode(src.subarray(secs[0].s + 1, secs[0].s + 9)) === 'dylink.0';
  if (side) { p = secs[0].s + 9; while (p < secs[0].e) { const k = src[p++], n = u(), e = p + n; if (k === 1) data = u(); p = e; } }   // how much memory a .so gets at __memory_base
  const sec = (id) => secs.find((x) => x.id === id), body = (id) => { const s = sec(id); p = s.s; const n = u(); return [n, src.subarray(p, s.e)]; };
  // types, imports (functions, memory), globals
  p = sec(1).s; const types = []; for (let i = u(); i > 0; i--) { if (src[p++] !== 0x60) throw Error('type'); const np = u(), a = [...src.subarray(p, p + np)]; p += np; const nr = u(), r = [...src.subarray(p, p + nr)]; p += nr; types.push([a, r]); }
  let min = 0, max = 0, brk = -1, wide = true, nif = 0, nig = 0, ntab = 0; const imps = [], ft = [], fixed = [], tags = [];
  p = sec(2).s; for (let i = u(); i > 0; i--) { const a = p; const ml = u(), m = dec.decode(src.subarray(p, p + ml)); p += ml; const fl = u(), f = dec.decode(src.subarray(p, p + fl)); p += fl; const k = src[p++];
    if (k === 0) { const t = u(); if (m === 'wasi_snapshot_preview1' && f === 'fd_close') { brk = nif; wide = false; } /* a WASI program has no SYS_brk: wasi.js takes this call instead */ if (m === 'wali' && f === 'SYS_brk') { brk = nif; wide = true; if (types[t][0].join() !== '127' || types[t][1].join() !== '126') throw Error('brk type'); } nif++; ft.push(t); imps.push(src.subarray(a, p)); }
    else if (k === 2) { u(); min = u(); max = u(); }
    else if (k === 3) { p++; if (f === '__memory_base' && !src[p]) dataBase = nig; fixed.push(!src[p++]); nig++; imps.push(src.subarray(a, p)); } else if (k === 1) { ntab++; p++; const g = u(); u(); if (g & 1) u(); imps.push(src.subarray(a, p)); } else if (k === 4) { p++; tags.push(u()); imps.push(src.subarray(a, p)); } else throw Error('import kind ' + k); }
  if (sec(5)) { p = sec(5).s; u(); u(); min = u(); max = u(); }
  if (sec(13)) { p = sec(13).s; for (let i = u(); i > 0; i--) { p++; tags.push(u()); } }
  if (brk < 0 && !side) throw Error('no SYS_brk import to carry memory.grow');
  p = sec(3).s; for (let i = u(); i > 0; i--) ft.push(u());
  if (sec(6)) { p = sec(6).s; for (let i = u(); i > 0; i--) { p++; fixed.push(!src[p++]); for (let o; (o = src[p++]) !== 0x0b;) { if (o === 0x43) p += 4; else if (o === 0x44) p += 8; else if (o === 0xfd) { u(); p += 16; } else if (o < 0x6a || o > 0x7e) sk(); } } }
  const nf = ft.length - nif, [ng, globs] = body(6), [ne, exps] = body(7), G = nig + ng, L = G + 1, TK = G + 2, XL = ft.length;
  if (sec(11)) { p = sec(11).s; for (let i = u(); i > 0; i--) { if (src[p] !== 1) throw Error('active data segment'); p++; const n = u(); p += n; } }
  // a program is never smaller than it starts: lower addresses need no check. A .so does not know its program.
  const MINB = side ? SPARE : Math.min(min * SPARE, HI), gg = [0x23, ...U(G)], gl = [0x23, ...U(L)], gm = [0x23, ...U(G + 3), 0x71];   // gm: address & M (trap 'mask'; 'mask1' only measures: there M is always -1)
  // a program calls its own SYS_brk import with -1; a side module reaches that function through the table
  // attn >= 0 (blink.wasm's translated code, which has no table): the loop check sets the byte at the first parameter + attn (Blink's
  // m->attention), so the code goes back to Blink's own converted loop, whose check makes the system call
  const tick = attn >= 0 ? [0x20, 0, 0x23, ...U(G), 0x6a, 0x41, 1, 0x3a, 0, ...U(attn)] : side ? [0x23, ...U(TK), 0x11, ...U(types.length + 1), 0] : [0x10, ...U(XL + 1)];
  // ...so a .so without a table of its own (no function pointers: perl's Encode::HanExtra) imports the program's
  const nit = ntab; if (sec(4)) { p = sec(4).s; ntab += u(); }
  const addTab = side && !ntab && attn < 0 ? 1 : 0;   // Blink's translated modules (attn) need no table
  // as walios does at load: a program's own table is exported, also when it was linked without --export-table, since a signal handler is a table index
  let expTab = !side && !nit && ntab ? 1 : 0;
  if (expTab) { const [n, b] = body(7); let q = 0; const v = () => { let r = 0, k = 0, c; do { c = b[q++]; r |= (c & 127) << k; k += 7; } while (c & 128); return r >>> 0; };
    for (let i = 0; i < n; i++) { const l = v(), nm = dec.decode(b.subarray(q, q + l)); q += l; q++; v(); if (nm === '__indirect_function_table') expTab = 0; } }

  const twice = (a) => { const b = new a.constructor(a.length * 2); b.set(a); return b; };
  // Functions that something outside the code itself may call (exports, tables, ref.func, start): their parameters are never known.
  const esc = new Uint8Array(ft.length), callersOf = [], callees = [];
  if (params) { esc.fill(1, 0, nif); if (sec(8)) { p = sec(8).s; esc[u()] = 1; }
    p = sec(7).s; for (let i = u(); i > 0; i--) { const n = u(); p += n; const k = src[p++], x = u(); if (k === 0) esc[x] = 1; }
    const expr = () => { for (let o; (o = src[p++]) !== 0x0b;) { if (o === 0xd2) esc[u()] = 1; else if (o === 0xd0) p++; else if (o === 0x43) p += 4; else if (o === 0x44) p += 8; else if (o === 0x42 || o === 0x41) si(); else if (o === 0x23) u(); } };
    if (sec(9)) { p = sec(9).s; for (let i = u(); i > 0; i--) { const f = u(); if (f & 2 && !(f & 1)) u(); if (!(f & 1)) expr(); if (f & 3) p++; if (f & 4) { for (let n = u(); n > 0; n--) expr(); } else for (let n = u(); n > 0; n--) esc[u()] = 1; } }
    if (sec(6)) { p = sec(6).s; for (let i = u(); i > 0; i--) { p += 2; expr(); } } }
  // First pass: what each loop contains (assigned locals, calls, memory accesses), which functions can never move the block, and which ifs have an else.
  const codeAt = new Int32Array(nf), codeEnd = new Int32Array(nf), locN = new Int32Array(nf), locAt = new Int32Array(nf); p = sec(10).s; if (u() !== nf) throw Error('function count');
  const moves = new Uint8Array(ft.length), loopOf = new Array(nf).fill(null), callers = []; let ifs = new Uint8Array(4096), nifs = 0; const if0 = new Int32Array(nf); moves.fill(1, 0, nif);
  const memarg = () => { if (src[p] >= 64) throw Error('memory index'); p++; sk(); };
  const fcSkip = (s) => { if (s === 8 || s === 10 || s === 12 || s === 14) { u(); u(); } else if (s > 7) u(); };
  const fbSkip = (s) => { if (s >= 20 && s <= 23) sk(); else throw Error('gc opcode ' + s); };   // ref.test, ref.cast: CPython's call trampolines
  const fdSkip = (s) => { if (s <= 11 || s === 92 || s === 93) memarg(); else if (s >= 84 && s <= 91) { memarg(); p++; } else if (s === 12 || s === 13) p += 16; else if (s >= 21 && s <= 34) p++; };
  for (let i = 0; i < nf; i++) { const size = u(), end = p + size; locAt[i] = p; codeEnd[i] = end; let nl = types[ft[nif + i]][0].length; for (let j = u(); j > 0; j--) { nl += u(); p++; } codeAt[i] = p; locN[i] = nl;
    if0[i] = nifs; const asg = [], open = [], list = []; let acc = 0, calls = 0, move = 0, seen = null;
    while (p < end) { const a = p, op = src[p++];
      if (op === 0x20 || op === 0x23 || op === 0x24 || op === 0x41 || op === 0x42 || op === 0x0c || op === 0x0d) sk();
      else if (op === 0x21 || op === 0x22) { const x = u(); if (open.length) asg.push(x); }
      else if (op >= 0x28 && op <= 0x3e) { acc++; memarg(); }
      else if (op === 0x10) { const f = u(); calls++; if (params && f >= nif) { (callersOf[f] ||= new Set()).add(nif + i); (callees[i] ||= []).push(f); } if (f < nif) move = 1; else if (!move) (seen ||= []).push(f); }
      else if (op === 0x04) { sk(); if (nifs === ifs.length) ifs = twice(ifs); ifs[nifs] = 0; open.push({ n: nifs++ }); } else if (op === 0x05) { const b = open[open.length - 1]; if (b) ifs[b.n] = 1; } else if (op === 0x02 || op === 0x06) { sk(); open.push(null); }
      else if (op === 0x03) { const l = { at: a, leaf: src[a + 1] >= 0x40 && src[a + 1] < 0x80, asg0: asg.length, calls0: calls, acc0: acc, move: false, acc: false, asg: null, as: null, no: new Set(), tops: null, grow: new Map() }; sk(); for (const b of open) if (b) b.leaf = false; open.push(l); list.push(l); }
      else if (op === 0x0b) { const l = open.pop(); if (l && l.asg0 !== undefined) { l.move = calls > l.calls0; if (l.move) l.leaf = false; l.acc = acc > l.acc0; l.asg = [...new Set(asg.slice(l.asg0))]; } }
      else if (op === 0x11 || op === 0x13) { u(); u(); calls++; move = 1; } else if (op === 0x12) { const f = u(); calls++; move = 1; if (params && f >= nif) { (callersOf[f] ||= new Set()).add(nif + i); (callees[i] ||= []).push(f); } } else if (op === 0x14 || op === 0x15) { sk(); calls++; move = 1; }
      else if (op === 0x40) { p++; calls++; move = 1; } else if (op === 0x3f) { p++; acc++; }
      else if (op === 0x0e) { for (let c = u(); c >= 0; c--) sk(); } else if (op === 0x43) p += 4; else if (op === 0x44) p += 8; else if (op === 0x1c) { const c = u(); p += c; }
      else if (op === 0x07 || op === 0x08 || op === 0x09) { sk(); calls++; } else if (op === 0xd2) { const x = u(); esc[x] = 1; } else if (op === 0x25 || op === 0x26 || op === 0xd0 || op === 0xd5 || op === 0xd6) sk(); else if (op === 0x19 || op === 0x0a) calls++;
      else if (op === 0x18) { sk(); calls++; open.pop(); }
      else if (op === 0x1f) { sk(); calls++; open.push(null); for (let c = u(); c > 0; c--) { if (src[p++] < 2) u(); u(); } }
      else if (op === 0xfc) { acc++; fcSkip(u()); } else if (op === 0xfd) { acc++; fdSkip(u()); }
      else if (op === 0xfe) { acc++; if (u() === 3) p++; else memarg(); } else if (op === 0xfb) fbSkip(u()); else if (op > 0xc4) throw Error('opcode ' + op.toString(16)); }
    if (p !== end) throw Error('function end'); if (list.length) { loopOf[i] = list; if (loops) move = 1; }
    moves[nif + i] = move; if (!move && seen) callers.push([nif + i, seen]); }
  for (let again = true; again;) { again = false; for (const [f, l] of callers) if (!moves[f] && l.some((x) => moves[x])) { moves[f] = 1; again = true; } }

  // Second pass: writes the new code to B. `w` is its end; the bytes from..p of the source are still to be copied.
  let B = new Uint8Array(src.length * 2), w = 0, from = 0, sites = 0, checks = 0, nloops = 0, nh = 0; const hints = [];
  const flush = (to) => { const n = to - from; if (n > 0) { if (n < 24) for (let i = from; i < to; i++) B[w++] = src[i]; else { B.set(src.subarray(from, to), w); w += n; } } from = to; };
  const put = (a) => { for (let i = 0; i < a.length; i++) B[w++] = a[i]; }, pU = (n) => { while (n > 127) { B[w++] = (n & 127) | 128; n >>>= 7; } B[w++] = n; }, pS = (n) => { for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { B[w++] = b; return; } B[w++] = b | 128; } };
  // A value is a base (a number for "this unknown value") plus a constant. A fact (lo, hi) about base X says: X + lo >= 0 and
  // X + hi < the program's size, where X is the base or the base - 2^32. Base 0 is the number zero. top: the largest value the base can have.
  let fk = new Uint8Array(4096), flo = new Float64Array(4096), fhi = new Float64Array(4096), top = new Float64Array(4096), nv = 0;
  const fresh = (m = BIG) => { if (++nv === fk.length) { fk = twice(fk); flo = twice(flo); fhi = twice(fhi); top = twice(top); } top[nv] = m; if (facts && m < MINB) { fk[nv] = 1; flo[nv] = 0; fhi[nv] = MINB - 1 - m; } else fk[nv] = 0; return nv; };
  // the operand stack: base, constant, where the value's code ends in B, the local it was read from (-2: a constant, -1: neither).
  // sn: not 0 if the code is "something, then plus this constant"; sq: where that something ends
  let sb = new Int32Array(1024), sc = new Int32Array(1024), se = new Int32Array(1024), sx = new Int32Array(1024), sn = new Float64Array(1024), sq = new Int32Array(1024), sy = new Int32Array(1024), sp = 0;   // sy: the local that 'something' was read from, or -1
  const MADE = 65536, made = new Int32Array(MADE * 7); let madeOf = 0, assumed = new Map(); const seenAt = [];   // a table of calculations: in which try of which function, the calculation, its base
  const one = (i, tries) => { let again = false; const sites0 = sites, checks0 = checks, nloops0 = nloops;
    const code = codeAt[i], end = codeEnd[i], nl = locN[i], list = loopOf[i], w0 = w, ty = types[ft[nif + i]], code0 = w0 + 40; if (B.length < code0 + (end - code) * 8 + 4096) { const b = new Uint8Array(B.length * 2 + (end - code) * 8); b.set(B.subarray(0, w0)); B = b; } w = code0; from = p = code;
    // new locals, in this order, the unused end left out: block start, address, loop counter, length, two values of each type
    const LG = nl, T = nl + 1, C = nl + 2, N = nl + 3, VT = { 0x7f: nl + 4, 0x7e: nl + 6, 0x7c: nl + 8, 0x7d: nl + 10, 0x7b: nl + 12 }; let last = nl - 1; const use = (x) => { if (x > last) last = x; return x; };
    const lb = new Int32Array(nl), lc = new Int32Array(nl), stamp = new Int32Array(nl), fv = new Map(), marks = []; let round = 0, nlist = 0, nmade = 0; madeOf++; let nif_ = if0[i], wrapAt = -1;
    nv = 0; sp = 0; fk[0] = facts ? 1 : 0; flo[0] = 0; fhi[0] = MINB - 1; top[0] = 0; for (let j = 0; j < ty[0].length; j++) { const v = lb[j] = fresh(), a = assumed.get((nif + i) * 4096 + j); if (a && facts) { fk[v] = 1; flo[v] = a.lo; fhi[v] = a.hi; } } const seen0 = seenAt.length;
    // tr: how to undo facts and assignments when control comes from an earlier state; asg: every assigned local in code order.
    // gOK: the local LG holds __blk_G, gAt: since where in B. barrier: a call that may move the block, or a branch; code before it must not be added to.
    const tr = [], asg = [], fr = []; let gOK = false, gAt = 0, barrier = 0, dead = false;
    const now = () => w + (p - from);
    const push = (v, c, x = -1) => { if (sp === sb.length) { sb = twice(sb); sc = twice(sc); se = twice(se); sx = twice(sx); sn = twice(sn); sq = twice(sq); sy = twice(sy); } sb[sp] = v; sc[sp] = c; se[sp] = w + (p - from); sn[sp] = 0; sx[sp++] = x; };
    // before an add or sub is taken off the stack: is it "something, constant, add" written without anything between? Then afterwards marks the result so.
    const constant = (sign) => { const a = sp - 2, b = sp - 1; return fold && sx[b] === -2 && sc[b] !== 0 && se[a] === sq[b] && se[b] === now() - 1 ? [sign * sc[b], se[a]] : null; }, mark2 = (m, y = -1) => { if (m) { sn[sp - 1] = m[0]; sq[sp - 1] = m[1]; sy[sp - 1] = y; } };
    const some = (t) => { for (let j = 0; j < t.length; j++) push(fresh(), 0); };
    const pop = (n) => { sp -= n; if (sp < fr[fr.length - 1].h) throw Error('stack in function ' + i); };
    const assign = (x, v, c) => { tr.push(1, x, lb[x], lc[x], 0); asg.push(x); lb[x] = v; lc[x] = c; };
    // Where paths meet (the end of a block, an if, a try): f.n paths so far, f.tr = how much of the trail all of them share. For a local that differs
    // from the shared part, f.vars has what is known on every path that changed it (n of them): the same value, or at least a common fact. f.facts: the same for facts about bases.
    const back = (q) => { while (tr.length > q) { const e = tr.pop(), d = tr.pop(), c = tr.pop(), b = tr.pop(); if (tr.pop() === 1) { lb[b] = c; lc[b] = d; } else { fk[b] = e; flo[b] = c; fhi[b] = d; } } };
    const meet = (d, v, c) => { d.top = Math.max(d.top, most(v, c)); if (d.v === -1) { d.v = v; d.c = c; } else if (d.v !== v || d.c !== c) d.v = -2; if (!fk[v]) d.ok = false; else if (d.ok) { d.lo = Math.max(d.lo, flo[v] - c); d.hi = Math.min(d.hi, fhi[v] - c); } };
    // adds the present state to f, for everything that changed since trail position q: as one more path, or (low) as what all paths had that did not change it later
    const note = (f, q, low) => { round++; f.vars ||= new Map(); f.facts ||= new Map(); for (let j = tr.length - 5; j >= q; j -= 5) { const x = tr[j + 1]; if (tr[j] === 1) { if (stamp[x] === round) continue; stamp[x] = round; let d = f.vars.get(x); if (!d) f.vars.set(x, d = { n: 0, v: -1, c: 0, top: 0, ok: facts, lo: -Infinity, hi: Infinity });
        if (!low || d.n < f.n) { meet(d, lb[x], lc[x]); d.n = low ? f.n : d.n + 1; } }
      else { let d = f.facts.get(x); if (!d) f.facts.set(x, d = { n: 0, at: 0, lo: -Infinity, hi: Infinity }); if (d.at === round) continue; d.at = round; if (low && d.n === f.n) continue; d.n = low ? f.n : d.n + 1; if (fk[x]) { d.lo = Math.max(d.lo, flo[x]); d.hi = Math.min(d.hi, fhi[x]); } else { d.lo = Infinity; d.hi = -Infinity; } } } };
    const undo = (q) => { let l = null; for (const f of fr) if (f.n && f.tr > q) (l ||= []).push(f); if (l) { l.sort((x, y) => y.tr - x.tr); for (const f of l) { back(f.tr); note(f, q, true); f.tr = q; } } back(q); };
    const join = (f) => { undo(f.tr); const vars = f.vars, fs = f.facts; if (vars) { for (const [x, d] of vars) { if (d.n < f.n) meet(d, lb[x], lc[x]); } for (const [x, d] of fs) if (d.n === f.n && d.lo < Infinity && d.hi > -Infinity) { tr.push(2, x, flo[x], fhi[x], fk[x]); fk[x] = 1; flo[x] = d.lo; fhi[x] = d.hi; }
        for (const [x, d] of vars) { if (d.v >= 0) { assign(x, d.v, d.c); continue; } const v = fresh(d.top); if (!fk[v] && d.ok && d.hi > -SPARE && d.lo < SPARE) { fk[v] = 1; flo[v] = d.lo; fhi[v] = d.hi; } assign(x, v, 0); } } if (f.rest >= 0) renew(f.rest); };
    const renew = (a) => { round++; if (asg.length - a > nl * 2) { for (let x = 0; x < nl; x++) assign(x, fresh(), 0); } else for (let j = a, n = asg.length; j < n; j++) { const x = asg[j]; if (stamp[x] !== round) { stamp[x] = round; assign(x, fresh(), 0); } } };
    // in a loop: a local that always comes back as a checked pointer moved by less than STEP is taken as one at the loop's start, too.
    // First every assigned local is taken as such; if one turns out not to be, the function is converted again without it.
    const holds = (x) => { const v = lb[x], c = lc[x]; return fk[v] && flo[v] - c <= STEP && fhi[v] - c >= -STEP; }, notSo = (f, all) => { const l = f.list; for (const x of l.as) if (all || !holds(x)) { l.no.add(x); again = true; } for (const [x, m] of l.tops) if (all || most(lb[x], lc[x]) > m) { l.grow.set(x, all ? BIG : Math.max(most(lb[x], lc[x]), l.grow.get(x) || 0)); again = true; } };
    const mark = (f) => { if (f.op === 3) { notSo(f, false); return; } if (!f.n++) { f.tr = tr.length; f.g = gOK; } else { f.g &&= gOK; note(f, f.tr, false); } };
    const loseG = () => { gOK = false; barrier = now(); };
    const stop = () => { dead = true; sp = fr[fr.length - 1].h; };
    // trap 'mask': the address was made x & M. If it is exactly local x, x gets the masked value (the same for a good pointer), and later
    // accesses through x need nothing. With n: x + n was masked and x holds that minus n (the fact is about x + n). A loop that did not assign x before must know now: the function is converted again.
    const masked = (x, n = 0) => { tee(x); const v = fresh(); fk[v] = 1; flo[v] = n; fhi[v] = n; assign(x, v, 0); for (const f of fr) if (f.list && !f.list.asg.includes(x)) { f.list.asg.push(x); again = true; } };
    const callSite = (f, ps) => { for (let k = 0; k < ps.length; k++) if (ps[k] === 0x7f) { const j = sp - ps.length + k, v = sb[j], c = sc[j]; seenAt.push(f * 4096 + k, fk[v] ? flo[v] - c : Infinity, fk[v] ? fhi[v] - c : -Infinity); } };
    const most = (v, c) => { if (v === 0) return c >>> 0; const m = top[v]; return m < BIG && c >= 0 && m + c < BIG ? m + c : BIG; }, maxOf = (j) => most(sb[j], sc[j]);
    // the same calculation with the same values gives the same base again; its fact follows from the facts of what it was made of
    const calc = (op, v, c, w, d, m) => { let h = Math.imul(Math.imul(Math.imul(Math.imul(v ^ op << 24, 0x9e3779b1) ^ c, 0x85ebca6b) ^ w, 0xc2b2ae35) ^ d, 0x27d4eb2f); h = (h ^ h >>> 15) & MADE - 1;
      for (;; h = h + 1 & MADE - 1) { const k = h * 7; if (made[k] !== madeOf) { const x = fresh(m); if (nmade++ < MADE / 2) { made[k] = madeOf; made[k + 1] = op; made[k + 2] = v; made[k + 3] = c; made[k + 4] = w; made[k + 5] = d; made[k + 6] = x; } return x; }
        if (made[k + 2] === v && made[k + 3] === c && made[k + 4] === w && made[k + 5] === d && made[k + 1] === op) return made[k + 6]; } };
    const derive = (x, lo, hi) => { if (facts && !fk[x] && lo < SPARE && hi > -SPARE) { tr.push(2, x, 0, 0, 0); fk[x] = 1; flo[x] = lo; fhi[x] = Math.min(hi, HI); } return x; };
    const get = (x) => { B[w++] = 0x20; pU(x); }, set = (x) => { B[w++] = 0x21; pU(use(x)); }, tee = (x) => { B[w++] = 0x22; pU(use(x)); };
    const pushG = () => { if (gOK) get(LG); else { put(gg); if (keepG) { tee(LG); gOK = true; gAt = w; } } }, loadG = () => { if (keepG) { put(gg); set(LG); gOK = true; gAt = w; } };
    // An access of `size` bytes by the instruction at a..opEnd, with values of the types `vals` above the address; p is behind the offset.
    const access = (a, opEnd, al, off, size, vals) => { sites++; const j = sp - 1 - vals.length, aEnd = p; if (j < fr[fr.length - 1].h) throw Error('address in function ' + i); const v = sb[j], c = sc[j], q = se[j]; if (al >= 64) throw Error('memory index');
      const bad = (c, e) => !fk[v] || c < flo[v] - FRONT || c + e - fhi[v] > SPARE, need = bad(c, off + size), big = need && off + size > SPARE, k = big ? c + off : c;
      // the values above the address: if only plain code made them, the address is made ready before them, else they are set aside
      const aside = vals.length > 0 && q < barrier; let tail = null; flush(a); const at = vals.length ? q : w;
      if (aside) { for (let n = vals.length - 1; n >= 0; n--) set(VT[vals[n]] + (n > 0 && vals[0] === vals[n] ? 1 : 0)); } else if (vals.length) { tail = B.slice(q, w); w = q; if (gAt > q) gOK = false; }
      // a checked address "x plus the constant n": n moves into the instruction, so that several accesses through x share one addition
      let pick = -1, more = 0; const n = sn[j], into = fold && n !== 0 && q === at && !aside && !need && !bad(c - n, 0) && off + n >= 0 && off + n <= BIG ? n : 0, bare = into !== 0 && sx[j] === -2; if (into) w = sq[j];
      if (big) { B[w++] = 0x41; pS(off | 0); B[w++] = 0x6a; }
      if (need) { checks++; if (check && trap === 'mask1') put(gm); else if (check && trap === 'mask') { const x = sx[j], y = sn[j] ? sy[j] : -1, nn = sn[j] | 0;
          if (!big && x >= 0 && lb[x] === v && lc[x] === c) { put(gm); masked(x); }
          // "local y plus constant n": (y + n) & M - n goes back into y, and n into the instruction. Exact for every good access: y alone may be
          // outside (an end pointer, end[-1]; or a pointer before address 0 plus a constant, as loop rewrites make), so y itself is not masked.
          else if (!big && y >= 0 && !aside && q === at && lb[y] === v && lc[y] === ((c - nn) | 0) && nn >= 0 && off + nn + size <= SPARE) { put(gm); B[w++] = 0x41; pS(nn); B[w++] = 0x6b; masked(y, nn); more = nn; }
          else put(gm); } else if (check) { let x = big || aside || q !== at ? -1 : sx[j]; if (x < 0) tee(x = T);
          if (trap === 'pick') pick = x; else if (trap === 'div') { B[w++] = 0x41; B[w++] = 1; get(x); put(gl); B[w++] = 0x49; B[w++] = 0x6e; B[w++] = 0x1a; }
          else { put(gl); B[w++] = 0x4f; B[w++] = 0x04; B[w++] = 0x40; B[w++] = 0; B[w++] = 0x0b; get(x); } }
        if (facts && trap !== 'mask') { const near = fk[v] && Math.abs(k - flo[v]) <= SPARE && Math.abs(k - fhi[v]) <= SPARE; if (near || !fk[v] || top[v] === BIG) { tr.push(2, v, flo[v], fhi[v], fk[v]); if (near) { if (k < flo[v]) flo[v] = k; if (k > fhi[v]) fhi[v] = k; } else { fk[v] = 1; flo[v] = fhi[v] = k; } } } }
      pushG(); if (!bare) B[w++] = 0x6a; if (pick >= 0) { B[w++] = 0x41; B[w++] = 0x7f; get(pick); put(gl); B[w++] = 0x49; B[w++] = 0x1b; }
      if (tail) for (let n = 0; n < tail.length; n++) B[w++] = tail[n]; else if (aside) for (let n = 0; n < vals.length; n++) get(VT[vals[n]] + (n > 0 && vals[0] === vals[n] ? 1 : 0));
      from = a; flush(opEnd); pU(al); pU(big ? 0 : off + into + more); from = aEnd; };
    const look = () => put(LOOK), arm = () => { marks.push(w); B[w++] = 0x04; B[w++] = 0x40; };
    const open = (op) => { let np = 0, nr = 0; const b = src[p]; if (b === 0x40) p++; else if (b > 0x40 && b < 0x80) { p++; nr = 1; if (b < 0x6a) throw Error('block type'); } else { const t = types[si()]; np = t[0].length; nr = t[1].length; } if (op === 4) pop(1);
      return { op, h: sp - np, np, nr, n: 0, tr: 0, vars: null, facts: null, rest: -1, g: false, g0: gOK, tr0: tr.length, asg0: asg.length, wrap: false, list: null }; };
    const lab = (d) => (wrapAt >= 0 && fr.length - 1 - d < wrapAt ? d + 1 : d);   // a wrapped loop is two loops
    fr.push({ op: 2, h: 0, np: 0, nr: ty[1].length, n: 0, tr: 0, vars: null, facts: null, rest: -1, g: false, g0: false, tr0: 0, asg0: 0, wrap: false });
    while (p < end) { const a = p;
      if (dead) { // unreachable code is left out
        let d = 0; for (;;) { const o = src[p]; if (d === 0 && (o === 0x0b || o === 0x05 || o === 0x07 || o === 0x19 || o === 0x18)) break; p++;
          if (o === 0x0b) d--; else if (o === 0x18) { sk(); d--; } else if (o === 0x02 || o === 0x03 || o === 0x04 || o === 0x06) { if (o === 3) nlist++; else if (o === 4) nif_++; sk(); d++; } else if (o === 0x1f) { sk(); d++; for (let c = u(); c > 0; c--) { if (src[p++] < 2) u(); u(); } }
          else if ((o >= 0x20 && o <= 0x26) || o === 0x41 || o === 0x42 || o === 0x0c || o === 0x0d || o === 0x10 || o === 0x12 || o === 0x14 || o === 0x15 || (o >= 0x07 && o <= 0x09) || o === 0xd0 || o === 0xd2 || o === 0xd5 || o === 0xd6) sk();
          else if (o === 0x11 || o === 0x13) { u(); u(); } else if (o >= 0x28 && o <= 0x3e) memarg(); else if (o === 0x3f || o === 0x40) p++; else if (o === 0x0e) { for (let c = u(); c >= 0; c--) sk(); } else if (o === 0x43) p += 4; else if (o === 0x44) p += 8; else if (o === 0x1c) { const c = u(); p += c; }
          else if (o === 0xfc) fcSkip(u()); else if (o === 0xfd) fdSkip(u()); else if (o === 0xfe) { if (u() === 3) p++; else memarg(); } else if (o === 0xfb) fbSkip(u()); }
        if (p > a) { flush(a); from = p; continue; } }
      const op = src[p++];
      if (op === 0x20) { const x = u(); push(lb[x], lc[x], x); }
      else if (op === 0x21) { const x = u(); pop(1); assign(x, sb[sp], sc[sp]); }
      else if (op === 0x22) { const x = u(); assign(x, sb[sp - 1], sc[sp - 1]); se[sp - 1] = now(); sx[sp - 1] = x; sn[sp - 1] = 0; }
      else if (op === 0x41) { const c = si(); push(0, c, -2); sn[sp - 1] = c >>> 0; sq[sp - 1] = now() - (p - a); sy[sp - 1] = -1; }
      else if (op === 0x6a) { const how = constant(1); pop(2); let v = sb[sp], c = sc[sp], w = sb[sp + 1], d = sc[sp + 1]; if (w === 0) { const y = sx[sp]; push(v, (c + d) | 0); mark2(how, y); } else if (v === 0) push(w, (c + d) | 0);
        else { const k = maxOf(sp), m = maxOf(sp + 1), x = calc(op, v, 0, w, 0, Math.min(k + m, BIG)); if (k < m) { [v, c, w, d] = [w, d, v, c]; } if (fk[v] && Math.min(k, m) < 32768) derive(x, flo[v] + d, fhi[v] + d - Math.min(k, m)); push(x, (c + d) | 0); } }   // a pointer plus a small index
      else if (op === 0x6b) { const how = constant(-1); pop(2); if (sb[sp + 1] === 0) { const y = sx[sp]; push(sb[sp], (sc[sp] - sc[sp + 1]) | 0); mark2(how, y); } else push(calc(op, sb[sp], sc[sp], sb[sp + 1], sc[sp + 1], BIG), 0); }
      else if (op >= 0x28 && op <= 0x35) { const al = u(), off = u(); access(a, a + 1, al, off, WID[op], []); sp--; push(fresh(op === 0x2d ? 255 : op === 0x2f ? 65535 : BIG), 0); }
      else if (op >= 0x36 && op <= 0x3e) { const al = u(), off = u(); access(a, a + 1, al, off, WID[op], [STORE[op]]); pop(2); }
      else if (op >= 0x45 && op <= 0xc4) { const n = UN[op]; pop(n); let m = BIG, f = -1;
        if (op <= 0x66) m = 1; else if (op <= 0x69) m = 32;
        else if (op >= 0x6c && op <= 0x78) { const x = maxOf(sp), y = maxOf(sp + 1), k = sb[sp + 1] === 0 ? sc[sp + 1] : null;
          const j = sb[sp] === 0 ? sp : sp + 1, o = j === sp ? sp + 1 : sp, mk = sc[j], v = sb[o], c = sc[o];
          if (op === 0x71) { m = Math.min(x, y); if (sb[j] === 0 && mk < 0) { f = calc(op, v, c, 0, mk, m); if (fk[v]) { if (flo[v] <= c) derive(f, 0, fhi[v] - c); else if (mk >= -4096) derive(f, flo[v] - c - mk - 1, fhi[v] - c); } } }   // a checked pointer, rounded down
          else if (op === 0x72 && sb[j] === 0 && mk > 0 && mk < 4096 && fk[v] && x >= 2 ** 31) { f = calc(op, v, c, 0, mk, BIG); derive(f, flo[v] - c, fhi[v] - c - mk); }
          else if (op === 0x72 || op === 0x73) { if (x < 2 ** 31 && y < 2 ** 31) m = 2 ** (32 - Math.clz32(Math.max(x, y))) - 1; }
          else if (op === 0x74) { if (k !== null && x * 2 ** (k & 31) < BIG) m = x * 2 ** (k & 31); } else if (op === 0x76) m = k !== null ? Math.floor(x / 2 ** (k & 31)) : x; else if (op === 0x75) { if (x < 2 ** 31) m = x; }
          else if (op === 0x6c) { if (x * y < BIG) m = x * y; } else if (op === 0x6e) m = x; else if (op === 0x70) m = Math.min(x, Math.max(y - 1, 0)); }
        push(f > 0 ? f : op >= 0x6a && op <= 0x78 ? calc(op, sb[sp], sc[sp], sb[sp + 1], sc[sp + 1], m) : fresh(m), 0); }
      else if (op === 0x10) { const f = u(), t = types[ft[f]]; if (params && !esc[f]) callSite(f, t[0]); pop(t[0].length); if (moves[f]) loseG(); some(t[1]); }
      else if (op === 0x11) { const t = types[u()]; u(); pop(1 + t[0].length); loseG(); some(t[1]); }
      else if (op === 0x23) { const x = u(); let v; if (fixed[x]) { v = fv.get(x); if (v === undefined) { fv.set(x, v = fresh()); if (x === dataBase && data > 0 && facts) { fk[v] = 1; flo[v] = 0; fhi[v] = Math.min(data, HI) - 1; } } } else v = fresh(); push(v, 0); }
      else if (op === 0x24) { sk(); pop(1); }
      else if (op === 0x0c || op === 0x0d) { if (op === 0x0d) pop(1); const d = u(), n = lab(d); if (n !== d) { flush(a); B[w++] = op; pU(n); from = p; } mark(fr[fr.length - 1 - d]); if (op === 0x0c) stop(); barrier = now(); }
      else if (op === 0x0e) { pop(1); const c = u(), ds = []; for (let j = 0; j <= c; j++) ds.push(u()); if (wrapAt >= 0) { flush(a); B[w++] = op; pU(c); for (const d of ds) pU(lab(d)); from = p; } for (const d of new Set(ds)) mark(fr[fr.length - 1 - d]); stop(); }
      else if (op === 0x02 || op === 0x04 || op === 0x06) { const f = open(op); fr.push(f); if (op === 4 && !ifs[nif_++]) mark(f); barrier = now(); }
      else if (op === 0x03) { const l = list[nlist++], f = open(op), bt = src.subarray(a + 1, p); if (l.at !== a) throw Error('loop list'); fr.push(f); flush(a);
        f.list = l; l.as = []; l.tops = [];
        for (const x of l.asg) { let m = Math.max(most(lb[x], lc[x]), l.grow.get(x) || 0); m = !loopFacts || tries > 8 || m > 65535 ? BIG : m > 255 ? 65535 : m > 1 ? 255 : 1; const ok = loopFacts && facts && tries <= 8 && !l.no.has(x) && holds(x), v = fresh(m); if (m < BIG) l.tops.push([x, m]); if (fk[v]) { assign(x, v, 0); continue; }
          if (ok) { fk[v] = 1; flo[v] = STEP; fhi[v] = -STEP; l.as.push(x); } else l.no.add(x); assign(x, v, 0); } for (let j = 0; j < f.np; j++) { sb[f.h + j] = fresh(); sc[f.h + j] = 0; }
        if (loops && l.leaf && every > 1) { // loop { if the counter is full { look, perhaps call; counter = 0 }; loop { count; if full, back to the outer loop; body } }: no call inside the hot loop
          nloops++; f.wrap = true; wrapAt = fr.length - 1; if (l.acc && !gOK) loadG();
          B[w++] = 3; put(bt); get(use(C)); B[w++] = 0x41; pS(every); B[w++] = 0x4e; arm(); put(gg); look(); arm(); put(tick); if (gOK) loadG(); B[w++] = 0x0b; B[w++] = 0x41; B[w++] = 0; set(C); B[w++] = 0x0b;
          B[w++] = 3; put(bt); get(C); B[w++] = 0x41; B[w++] = 1; B[w++] = 0x6a; tee(C); B[w++] = 0x41; pS(every); B[w++] = 0x4e; marks.push(w); B[w++] = 0x0d; B[w++] = 1; from = p; }
        else if (loops) { nloops++; gOK = false; B[w++] = 3; put(bt); pushG(); look(); arm(); put(tick); if (gOK) loadG(); B[w++] = 0x0b; from = p; }
        else if (l.move) gOK = false; else if (l.acc && !gOK) { loadG(); from = a; }
        barrier = now(); }
      else if (op === 0x05) { const f = fr[fr.length - 1]; if (!dead) { if (sp !== f.h + f.nr) throw Error('else in function ' + i); mark(f); } undo(f.tr0); gOK = f.g0; gAt = 0; dead = false; f.op = 5; sp = f.h; for (let j = 0; j < f.np; j++) push(fresh(), 0); barrier = now(); }
      else if (op === 0x07 || op === 0x19) { const f = fr[fr.length - 1]; if (!dead) mark(f); undo(f.tr0); renew(f.asg0); gOK = false; dead = false; f.op = 7; sp = f.h; if (op === 7) some(types[tags[u()]][0]); barrier = now(); }
      else if (op === 0x0b || op === 0x18) { const f = fr[fr.length - 1]; if (!dead && sp !== f.h + f.nr) throw Error('end in function ' + i + ' at ' + (a - code)); if (op === 0x18) sk();
        fr.pop(); if (!fr.length) { if (p !== end) throw Error('code after the end'); break; }
        if (f.wrap) { flush(p); B[w++] = 0x0b; wrapAt = -1; }
        if (f.n) { if (!dead) mark(f); dead = false; gOK = f.g; join(f); }
        gAt = 0; sp = f.h; for (let j = 0; j < f.nr; j++) push(fresh(), 0); barrier = now(); if (dead) { flush(p); B[w++] = 0; stop(); } }
      else if (op === 0x0f || op === 0x00) stop(); else if (op === 0x01) { /* nop */ }
      else if (op === 0x1a) pop(1);
      else if (op === 0x1b || op === 0x1c) { if (op === 0x1c) { const c = u(); p += c; } pop(3); const x = sb[sp], y = sb[sp + 1], v = fresh(Math.max(maxOf(sp), maxOf(sp + 1))); if (facts && !fk[v] && fk[x] && fk[y]) { fk[v] = 1; flo[v] = Math.max(flo[x] - sc[sp], flo[y] - sc[sp + 1]); fhi[v] = Math.min(fhi[x] - sc[sp], fhi[y] - sc[sp + 1]); } push(v, 0); }
      else if (op === 0x42) { sk(); push(fresh(), 0); } else if (op === 0x43) { p += 4; push(fresh(), 0); } else if (op === 0x44) { p += 8; push(fresh(), 0); }
      else if (op === 0x3f) { p++; flush(a); pushG(); put([0x41, ...S(SIZE), 0x6b, 0x28, 2, 0, 0x41, 16, 0x76]); from = p; push(fresh(), 0); }
      else if (op === 0x40) { if (side) throw Error('memory.grow in a side module'); p++; pop(1); flush(a); B[w++] = 0x41; pS(-0x80000000); B[w++] = 0x72; B[w++] = 0x10; pU(brk); if (wide) B[w++] = 0xa7; from = p; loseG(); push(fresh(), 0); }
      else if (op === 0x12) { const f = u(); if (params && !esc[f]) callSite(f, types[ft[f]][0]); stop(); } else if (op === 0x15) { sk(); stop(); } else if (op === 0x13) { u(); u(); stop(); }
      else if (op === 0x14) { const t = types[u()]; pop(1 + t[0].length); loseG(); some(t[1]); }
      else if (op === 0x08 || op === 0x09) { sk(); stop(); } else if (op === 0x0a) stop();
      else if (op === 0x1f) { const f = open(op), g = gOK; gOK = false; for (let c = u(); c > 0; c--) { if (src[p++] < 2) u(); const at = p, d = u(), n = lab(d); if (n !== d) { flush(at); pU(n); from = p; } const t = fr[fr.length - 1 - d]; if (t.op === 3) notSo(t, true); else { mark(t); if (t.rest < 0) t.rest = asg.length; } } gOK = g; fr.push(f); barrier = now(); }
      else if (op === 0x25) { sk(); pop(1); push(fresh(), 0); } else if (op === 0x26) { sk(); pop(2); } else if (op === 0xd0 || op === 0xd2) { sk(); push(fresh(), 0); } else if (op === 0xd1 || op === 0xd4) { pop(1); push(fresh(), 0); } else if (op === 0xd3) { pop(2); push(fresh(), 0); }
      else if (op === 0xd5 || op === 0xd6) { if (wrapAt >= 0) throw Error('br_on_null in a loop'); pop(1); mark(fr[fr.length - 1 - u()]); if (op === 0xd5) push(fresh(), 0); barrier = now(); }
      else if (op === 0xfb) { fbSkip(u()); pop(1); push(fresh(), 0); }
      else if (op === 0xfc) { const s = u();
        if (s < 8) { pop(1); push(fresh(), 0); } else if (s === 9 || s === 13) u(); else if (s === 15) { u(); pop(2); push(fresh(), 0); } else if (s === 16) { u(); push(fresh(), 0); } else if (s === 12 || s === 14) { u(); u(); pop(3); } else if (s === 17) { u(); pop(3); }
        else { const seg = s === 8 ? u() : 0, A = VT[0x7f], xl = () => { get(N); B[w++] = 0x10; pU(XL); }; p += s === 10 ? 2 : 1; pop(3); flush(a);   // the true size is checked by a function of its own (xl), also when the program has threads
          set(N); set(A); xl(); get(A); if (s === 10) xl(); get(N); B[w++] = 0xfc; pU(s); if (s === 8) pU(seg); B[w++] = 0; if (s === 10) B[w++] = 0; from = p; } }
      else if (op === 0xfe) { const s = u(), oe = p; if (s === 3) p++; else { const al = u(), off = u(); let n = [], sz, r = true;
          if (s === 0) { n = [0x7f]; sz = 4; } else if (s === 1) { n = [0x7f, 0x7e]; sz = 4; } else if (s === 2) { n = [0x7e, 0x7e]; sz = 8; } else if (s <= 0x16) sz = RMW[s - 0x10]; else if (s <= 0x1d) { n = [RM[s - 0x17]]; sz = RMW[s - 0x17]; r = false; }
          else if (s <= 0x47) { n = [RM[(s - 0x1e) % 7]]; sz = RMW[(s - 0x1e) % 7]; } else { const t = RM[s - 0x48]; n = [t, t]; sz = RMW[s - 0x48]; } access(a, oe, al, off, sz, n); pop(1 + n.length); if (r) push(fresh(), 0); } }
      else if (op === 0xfd) { const s = u(), oe = p;
        if (s <= 11 || (s >= 84 && s <= 93)) { const al = u(), off = u(), lane = s >= 84 && s <= 91, n = s === 11 || lane ? [0x7b] : []; access(a, oe, al, off, s <= 11 ? SW[s] : s === 92 ? 4 : s === 93 ? 8 : 1 << ((s - 84) & 3), n); if (lane) p++; pop(1 + n.length); if (s !== 11 && !(s >= 88 && s <= 91)) push(fresh(), 0); }
        else { fdSkip(s); pop(simdArity(s)); push(fresh(), 0); } }
      else throw Error('opcode ' + op.toString(16)); }
    if (again) { w = w0; sites = sites0; checks = checks0; nloops = nloops0; seenAt.length = seen0; return false; }
    flush(end);
    // size, locals and code, moved down to where the function starts
    p = locAt[i]; const lg = u(), ol = src.subarray(p, code), add = []; let left = last - nl + 1; for (const [n, t] of [[6, 0x7f], [2, 0x7e], [2, 0x7c], [2, 0x7d], [2, 0x7b]]) if (left > 0) { add.push(Math.min(n, left), t); left -= n; }
    const head = U(lg + add.length / 2), hl = head.length + ol.length + add.length, n = w - code0, size = U(hl + n), body0 = w0 + size.length; B.copyWithin(body0 + hl, code0, w);
    w = w0; put(size); put(head); put(ol); put(add); w += n; p = end;
    if (hint && marks.length) { for (const x of U(nif + i)) hints.push(x); for (const x of U(marks.length)) hints.push(x); for (const m of marks) { for (const x of U(m - code0 + hl)) hints.push(x); hints.push(1, 0); } nh++; }
    return true; };
  // Parameters (option params): callers are converted before their callees, so when a function's turn comes every call of it is in its final
  // form, and its i32 parameters are assumed to be what all those calls pass (the same facts as after a check). A function that something outside
  // may call (esc), or that has a caller not yet converted (recursion), assumes nothing. By induction over the calls of a run, every assumption holds:
  // the first call comes from outside or from a function that assumes nothing. The output is put back in the order of the functions.
  let code = null, hintsOut = hints;
  if (!params) for (let i = 0; i < nf; i++) for (let t = 0; !one(i, t);) t++;
  else { const order = [], state = new Uint8Array(nf), st = new Int32Array(nf), en = new Int32Array(nf), hs = new Array(nf), obs = new Map(), done = new Uint8Array(ft.length);
    for (let r = 0; r < nf; r++) { if (state[r]) continue; const stack = [[r, 0]]; state[r] = 1;   // depth first over caller -> callee, reversed post-order
      while (stack.length) { const top = stack[stack.length - 1], l = callees[top[0]]; if (l && top[1] < l.length) { const g = l[top[1]++] - nif; if (!state[g]) { state[g] = 1; stack.push([g, 0]); } } else { order.push(top[0]); stack.pop(); } } }
    order.reverse();
    for (const i of order) { const f = nif + i, cs = callersOf[f]; assumed = new Map();
      if (!esc[f] && cs && [...cs].every((g) => done[g] && g !== f)) { const ps = types[ft[f]][0]; for (let k = 0; k < ps.length; k++) { const d = obs.get(f * 4096 + k); if (d && d.lo < SPARE && d.hi > -SPARE && d.lo <= d.hi + SPARE) assumed.set(f * 4096 + k, d); } }
      const h0 = hints.length; st[i] = w; for (let t = 0; !one(i, t);) t++; en[i] = w; hs[i] = hints.slice(h0); done[f] = 1;
      for (let j = 0; j < seenAt.length; j += 3) { const k = seenAt[j], d = obs.get(k); if (!d) obs.set(k, { lo: seenAt[j + 1], hi: seenAt[j + 2] }); else { d.lo = Math.max(d.lo, seenAt[j + 1]); d.hi = Math.min(d.hi, seenAt[j + 2]); } } seenAt.length = 0; }
    code = new Uint8Array(w); let q = 0; for (let i = 0; i < nf; i++) { code.set(B.subarray(st[i], en[i]), q); q += en[i] - st[i]; } hintsOut = hs.flat(); }
  // xl(address, length) for the bulk instructions; the block's true size is kept just before its start.
  // (The check must stay free of calls: a call on its failure path made Python over twice as slow in Chromium.)
  const g = (x) => [0x20, x], xl = [1, 1, 0x7f, ...gg, 0x41, ...S(SIZE), 0x6b, 0x28, 2, 0, 0x22, 2, ...g(0), 0x49, ...g(1), ...g(2), ...g(0), 0x6b, 0x4b, 0x72, 0x04, 0x40, 0x00, 0x0b, ...g(0), ...gg, 0x6a, 0x0b];
  const setter = [0, 0x20, 0, 0x24, ...U(G), 0x20, 1, 0x24, ...U(L), ...(trap === 'mask' ? [0x41, 0x7f, 0x20, 1, 0x41, 1, 0x6b, 0x67, 0x76, 0x24, ...U(G + 3)] : []), 0x0b], more = (side ? 1 : 2) + (own ? 1 : 0);   // __blk_set(start, limit)
  const extra = []; for (const f of [xl, ...(side ? [] : [[0, 0x41, 0x7f, 0x10, ...U(brk), 0x1a, 0x0b]]), ...(own ? [setter] : [])]) extra.push(...U(f.length), ...f);
  const parts = [src.subarray(0, 8)]; const len = (b) => b.reduce((t, x) => t + x.length, 0), add = (id, b) => { parts.push(Uint8Array.from([id, ...U(len(b))])); for (const x of b) parts.push(x instanceof Uint8Array ? x : Uint8Array.from(x)); };
  for (const s of secs) { const raw = src.subarray(s.s, s.e);
    if (s.id === 0 && (s === secs[0] ? side : names && dec.decode(raw.subarray(1, 5)) === 'name')) { add(0, [raw]); continue; }
    if (s.id === 0 && dec.decode(raw.subarray(1, 9)) === 'wali.abi') add(0, [raw]);   // says how long a long is
    if (s.id === 0 && dec.decode(raw.subarray(1, 10)) === 'wali.fork') add(0, [raw]);   // says how the program forks (wali-adapter.js)
    if (s.id === 0 && raw[0] < 128 && /^walios\.(ld|needed|fpcast|slots|fns)$/.test(dec.decode(raw.subarray(1, 1 + raw[0])))) add(0, [raw]);   // what load-time linking needs (ld-link.js)
    if (s.id === 0 || s.id === 5 || s.id === 8) continue;
    if (s.id === 1) { p = s.s; const c = u(); add(1, [U(c + 3), src.subarray(p, s.e), [0x60, 2, 0x7f, 0x7f, 1, 0x7f, 0x60, 0, 0, 0x60, 2, 0x7f, 0x7f, 0]]); }
    else if (s.id === 2) add(2, [U(imps.length + 1 + addTab), ...imps, ...(addTab ? [[...str('env'), ...str('__indirect_function_table'), 1, 0x70, 0, 0]] : []), [...str('env'), ...str('memory'), 2, 3, 1, ...U(65536)]]);
    else if (s.id === 3) { p = s.s; u(); add(3, [U(nf + more), src.subarray(p, s.e), U(types.length), side ? [] : U(types.length + 1), own ? U(types.length + 2) : []]); }
    else if (s.id === 6) add(6, [U(ng + 3 + (trap === 'mask1' || trap === 'mask')), globs, [0x7f, 1, 0x41, 0, 0x0b, 0x7f, 1, 0x41, 0, 0x0b, 0x7f, 1, 0x41, 0, 0x0b, ...(trap === 'mask1' ? [0x7f, 1, 0x41, 0x7f, 0x0b] : trap === 'mask' ? [0x7f, 1, 0x41, 0, 0x0b] : [])]]);
    else if (s.id === 7) { const ex = [...(own ? [[...str('__blk_set'), 0, ...U(XL + more - 1)]] : [[...str('__blk_G'), 3, ...U(G)], [...str('__blk_L'), 3, ...U(L)]]), [...str('__blk_T'), 3, ...U(TK)]]; if (!side) ex.push([...str('__blk_tick'), 0, ...U(XL + 1)]); if (expTab) ex.push([...str('__indirect_function_table'), 1, 0]); if (sec(8)) { p = sec(8).s; ex.push([...str('__blk_start'), 0, ...U(u())]); } add(7, [U(ne + ex.length), exps, ...ex]); }
    else if (s.id === 10) { if (nh) add(0, [str('metadata.code.branch_hint'), U(nh), hintsOut]); add(10, [U(nf + more), code || B.subarray(0, w), extra]); }
    else add(s.id, [raw]); }
  add(0, [str('walios.block'), [...new Uint8Array(new Uint32Array([min, max]).buffer)]]);
  const out = new Uint8Array(len(parts)); let q = 0; for (const x of parts) { out.set(x, q); q += x.length; } out.sites = sites; out.checks = checks; out.loops = nloops; return out;
}
