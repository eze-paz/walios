// node t-access.mjs [random programs] [seed]: tests the converter (to-block.js) without Linux, in plain Node.
// 1. Every kind of memory access at, just outside and far outside the block: it must never touch anything but the block and its two spare pages (the one before it also has the header).
// 2. Random programs, original against converted: same result and same memory whenever the original runs to its end; whatever happens,
//    nothing outside the block changes, and nothing outside it can be seen (two runs with other bytes around the block give the same result).
//    The host moves the block at calls, at loop checks and when memory grows. Programs and side modules.
import './queue.mjs'; import fs from 'node:fs'; import { toBlock } from './to-block.mjs';
const PAGE = 65536, U = (n) => { n = Number(BigInt.asUintN(64, BigInt(n))); const r = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; r.push(b); } while (n); return r; };
const S = (v) => { v = BigInt(v); const r = []; for (;;) { const b = Number(v & 127n); v >>= 7n; if ((v === 0n && !(b & 64)) || (v === -1n && b & 64)) { r.push(b); return r; } r.push(b | 128); } };
const str = (s) => [...U(s.length), ...Buffer.from(s)], vec = (l) => [...U(l.length), ...l.flat()], sec = (id, b) => [id, ...U(b.length), ...b];
const I = 0x7f, J = 0x7e, F = 0x7d, D = 0x7c, V = 0x7b, K = (n) => [0x41, ...S(n | 0)], get = (x) => [0x20, ...U(x)], set = (x) => [0x21, ...U(x)], tee = (x) => [0x22, ...U(x)];
// funcs: [type, locals, code]; function 0 is the import env.move, 1 is wali.SYS_brk
let EXPALL = true;   // false: only f0 is exported, so the converter may assume things about the others' parameters (option params)
function build(types, funcs, { side = false, min = 2, max = 8 } = {}) {
  const imp = [[...str('env'), ...str('move'), 0, 0], [...str('wali'), ...str('SYS_brk'), 0, 1], [...str('env'), ...str('memory'), 2, 1, min, max], [...str('env'), ...str('__memory_base'), 3, I, 0], [...str('env'), ...str('table'), 1, 0x70, 0, 1]];
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...(side ? sec(0, [...str('dylink.0'), 1, 6, ...U(60000), 0, 0, 0]) : []), ...sec(1, vec([[0x60, 0, 0], [0x60, 1, I, 1, J], ...types.map(([a, r]) => [0x60, ...vec(a.map((x) => [x])), ...vec(r.map((x) => [x]))])])), ...sec(2, vec(imp)), ...sec(3, vec(funcs.map((f) => U(f[0] + 2)))),
    ...sec(13, [1, 0, 0]), ...sec(6, vec([[I, 1, ...K(0), 0x0b]])), ...sec(7, vec(funcs.map((f, i) => [...str('f' + i), 0, ...U(i + 2)]).filter((x, i) => EXPALL || !i))), ...sec(12, [1]), ...sec(10, vec(funcs.map((f) => { const b = [...vec(f[1].map((t) => [1, t])), ...f[2], 0x0b]; return [...U(b.length), ...b]; }))), ...sec(11, [1, 1, ...U(300), ...Array(300).fill(0x5a)])]);
}
let seed = +(process.argv[3] || Date.now() % 1e9); const seed0 = seed, rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; let x = seed; x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d); x ^= x >>> 12; return (x >>> 0) / 2 ** 32; }, R = (n) => Math.floor(rnd() * n), one = (l) => l[R(l.length)];
// The host of a converted program: a block of `size` pages at page `at` of a shared memory, everything else filled with noise.
const PAGES = 40, shared = new WebAssembly.Memory({ initial: PAGES, maximum: 65536, shared: true }), all = new Uint8Array(shared.buffer);
// trap 'mask' (POW): a block owns the next power of two of its size, as in pool.js; an address beyond the size wraps inside that instead of stopping.
let POW = false; const span = (n) => (POW ? 2 ** Math.ceil(Math.log2(n)) : n);
function boot(mod, side, noise, pages, plan, data) {
  let at = 3, size = pages, n = 0, moves = 0; const head = () => { const h = new Int32Array(shared.buffer, at * PAGE - 65532, 2); h[0] = plan.ticks ? 1 : 0; h[1] = size * PAGE; };
  const fill = (a, b) => { for (let i = a; i < b; i++) all.fill((noise * 37 + i * 11 + 3) & 255, i * PAGE, (i + 1) * PAGE); };
  fill(0, PAGES); all.fill(0, at * PAGE, (at + span(size)) * PAGE); all.fill(0x77, (at + span(size)) * PAGE, (at + span(size) + 1) * PAGE); all.fill(0x66, (at - 1) * PAGE, at * PAGE); if (data) all.set(data, at * PAGE); head();
  const table = new WebAssembly.Table({ initial: 1, element: 'anyfunc' }); let inst;
  const sync = () => { const e = inst.exports; e.__blk_set(at * PAGE, size * PAGE); };
  const place = (n2) => { const to = 3 + ((moves = (moves + 7) % 25)), keep = all.slice(at * PAGE, (at + size) * PAGE), spare = all.slice((at + span(size)) * PAGE, (at + span(size) + 1) * PAGE), front = all.slice((at - 1) * PAGE, at * PAGE); fill(at - 1, at + span(size) + 1); at = to; const same = span(n2) === span(size); size = n2; all.fill(0, at * PAGE, (at + span(size)) * PAGE); all.set(keep, at * PAGE); all.set(same ? spare : spare.fill(0x77), (at + span(size)) * PAGE); all.set(front, (at - 1) * PAGE); head(); sync(); };
  const brk = (v) => { if (v === -1) { new Int32Array(shared.buffer, at * PAGE - 65532, 1)[0] = plan.ticks && n++ < 50 ? 1 : 0; place(size); return 0n; } const add = v & 0x7fffffff, old = size; if (size + add > 8) return -1n; place(size + add); return BigInt(old); };
  inst = new WebAssembly.Instance(mod, { env: { move: () => place(size), memory: shared, __memory_base: new WebAssembly.Global({ value: 'i32' }, 1000), table }, wali: { SYS_brk: brk } });
  if (side) { table.set(0, new WebAssembly.Instance(ticker, { e: { f: () => brk(-1) } }).exports.f); inst.exports.__blk_T.value = 0; } sync();
  return { f: inst.exports, mem: () => all.slice(at * PAGE, (at + size) * PAGE), outside: () => { for (let i = 0; i < PAGES; i++) { if (i >= at - 1 && i <= at + span(size)) continue; const want = (noise * 37 + i * 11 + 3) & 255, b = all.subarray(i * PAGE, (i + 1) * PAGE); if (b[0] !== want || Buffer.compare(b.subarray(1), b.subarray(0, b.length - 1))) return i; } return new Int32Array(shared.buffer, at * PAGE - 65528, 1)[0] === size * PAGE ? -1 : at - 1; }, get at() { return at; } };
}
const ticker = new WebAssembly.Module(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, vec([[0x60, 0, 0]])), ...sec(2, vec([[...str('e'), ...str('f'), 0, 0]])), ...sec(3, [1, 0]), ...sec(7, vec([[...str('f'), 0, 1]])), ...sec(10, vec([[4, 0, 0x10, 0, 0x0b]]))]));
const run = (f, a) => { try { return { r: f(...a) }; } catch (e) { if (!(e instanceof WebAssembly.RuntimeError) && !(e instanceof RangeError)) throw e; return { trap: e.message }; } };
let bad = 0; const fail = (m) => { if (bad++ < 10) console.log('FAIL ' + m); };

// --- 1. every kind of access
const kinds = [], L2 = { 1: 0, 2: 1, 4: 2, 8: 3, 16: 4 }, zero = { [I]: K(1), [J]: [0x42, 1], [F]: [0x43, 1, 1, 1, 1], [D]: [0x44, 1, 1, 1, 1, 1, 1, 1, 1], [V]: [0xfd, 12, ...Array(16).fill(1)] };
[[4, I], [8, J], [4, F], [8, D], [1, I], [1, I], [2, I], [2, I], [1, J], [1, J], [2, J], [2, J], [4, J], [4, J]].forEach(([n, t], i) => kinds.push({ name: 'load ' + (0x28 + i).toString(16), op: [0x28 + i], n, vals: [], res: t }));
[[4, I], [8, J], [4, F], [8, D], [1, I], [2, I], [1, J], [2, J], [4, J]].forEach(([n, t], i) => kinds.push({ name: 'store ' + (0x36 + i).toString(16), op: [0x36 + i], n, vals: [t], res: 0 }));
const AT = [[4, I], [8, J], [1, I], [2, I], [1, J], [2, J], [4, J]];
for (let s = 0x10; s <= 0x4e; s++) { const [n, t] = AT[(s - 0x10) % 7]; kinds.push({ name: 'atomic ' + s.toString(16), op: [0xfe, s], n, vals: s < 0x17 ? [] : s >= 0x48 ? [t, t] : [t], res: s >= 0x17 && s <= 0x1d ? 0 : t, atomic: true }); }
kinds.push({ name: 'notify', op: [0xfe, 0], n: 4, vals: [I], res: I, atomic: true });
for (const [s, n] of [[0, 16], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [6, 8], [7, 1], [8, 2], [9, 4], [10, 8], [92, 4], [93, 8]]) kinds.push({ name: 'simd load ' + s, op: [0xfd, s], n, vals: [], res: V });
kinds.push({ name: 'simd store', op: [0xfd, 11], n: 16, vals: [V], res: 0 }); for (let i = 0; i < 8; i++) kinds.push({ name: 'simd lane ' + (84 + i), op: [0xfd, 84 + i], n: 1 << (i & 3), vals: [V], res: i < 4 ? V : 0, lane: true });
const drop = (k, code) => (k.res ? [...code, 0x1a] : code); let tried = 0;
for (const side of [false, true]) for (const opt of [{}, { facts: false }, { fold: false }, { loops: false }, { trap: 'div' }, { trap: 'pick' }, { params: 1 }, { trap: 'mask' }, { trap: 'mask', facts: false }, { trap: 'mask', fold: false }]) { POW = opt.trap === 'mask';
  for (const k of kinds) { const offs = [0, 16, 65520, 64992, 65536, 200000, 2 ** 31, 2 ** 32 - 16], acc = (off, lane = 0) => [...k.op, k.atomic ? L2[k.n] : 0, ...U(off), ...(k.lane ? [lane] : [])], v = k.vals.flatMap((t) => zero[t]);
    const one = (off) => [...get(0), ...v, ...acc(off)]; const fs = [];
    for (const off of offs) fs.push([0, [], drop(k, one(off))]);                                                          // plain
    for (const off of offs) fs.push([0, [], [...drop(k, one(0)), ...get(0), ...K(64), 0x6a, ...v, ...drop(k, acc(off)), ...get(0), ...K(64), 0x6b, ...v, ...drop(k, acc(off))]]); // the same pointer again, moved up and down
    fs.push([0, [], [...drop(k, one(0)), ...get(0), ...K(65536), 0x6a, ...set(0), ...drop(k, one(0)), ...get(0), ...K(65536), 0x6a, ...set(0), ...drop(k, one(0))]]);             // the pointer walks away
    fs.push([0, [I], [0x03, 0x40, ...drop(k, one(0)), ...get(0), ...K(4096), 0x6a, ...set(0), ...get(1), ...K(1), 0x6a, ...tee(1), ...K(60), 0x48, 0x0d, 0, 0x0b]]);              // and in a loop
    const mod = new WebAssembly.Module(toBlock(build([[[I], []]], fs, { side }), opt)), L = 2 * PAGE, G = 3 * PAGE, ok = new Set(), E = [0, 16, L - 16, L, L + 16, L + PAGE - 16, L + PAGE, L + 2 * PAGE, -16, -64, -80, -PAGE, -PAGE - 16, -G, -G - 16, 2 ** 31 - 16, -(2 ** 31), 65536, 65600, L - 65536, L - 64, 200000, ...(k.atomic ? [] : [L - 1, L - k.n, L - k.n + 1, L + PAGE - 1, L + PAGE - k.n + 1, -1, -k.n])];
    const b = boot(mod, side, 1, 2, {}); fs.forEach((f, i) => { for (const a of E) { tried++; const r = run(b.f['f' + i], [a]); if (!r.trap) ok.add(i);
      if (i < offs.length) { const ad = (a >>> 0) + offs[i], inside = ad + k.n <= L; if (inside && r.trap) fail(`${k.name} f${i}(${a}) stopped inside the block: ${r.trap}`); if (!POW && !inside && !r.trap && !(ad < L + PAGE) && !(a < 0 && a >= -65472) && !(((ad % 2 ** 32) < L) && offs[i] >= 65000)) fail(`${k.name} ${JSON.stringify(opt)} f${i}(${a}) offset ${offs[i]} was let through`); } } const o = b.outside(); if (o >= 0 && !bad) fail(`${k.name} ${side ? 'side ' : ''}${JSON.stringify(opt)} f${i} changed page ${o}`); }); if (!ok.has(0)) fail(k.name + ' never ran'); }
  // bulk copy, fill, init: (a, b, n) all from the edges
  const fs = [[0, [], [...get(0), ...get(1), ...get(2), 0xfc, 10, 0, 0]], [0, [], [...get(0), ...get(1), ...get(2), 0xfc, 11, 0]], [0, [], [...get(0), ...get(1), ...get(2), 0xfc, 8, 0, 0]]], b = boot(new WebAssembly.Module(toBlock(build([[[I, I, I], []]], fs, { side }), opt)), side, 1, 2, {}), L = 2 * PAGE, E = [0, 1, 100, L - 100, L - 1, L, L + 1, L + PAGE, -1, -100, -PAGE, 2 ** 31, 2 ** 31 - 1];
  for (let i = 0; i < 3; i++) for (const a of E) for (const c of E) for (const n of E) { tried++; const r = run(b.f['f' + i], [a, c, n]), A = a >>> 0, C = c >>> 0, M = n >>> 0, fine = A + M <= L && (i === 1 || C + M <= (i ? 300 : L)); if (fine === !!r.trap) fail(`bulk ${i}(${a}, ${c}, ${n}) ${fine ? 'stopped' : 'let through'}`); } const o = b.outside(); if (o >= 0) fail('bulk changed page ' + o); }
// an exception leaves a block after the pointer moved, while the normal way puts it back; and a constant larger than the block's start
const body = [...get(0), ...K(300000), 0x6a, ...set(2), ...get(1), 0x04, 0x40, 0x08, 0, 0x0b, ...get(0), ...set(2)], use2 = [...get(2), 0x2d, 0, 0], first = [...get(0), ...set(2), ...use2, 0x1a];
for (const trap of ['if', 'div', 'pick', 'mask']) { POW = trap === 'mask'; const exc = (l) => new WebAssembly.Module(toBlock(build([[[I, I], [I]]], l), { trap })), NEW = exc([[0, [I], [...first, 0x02, 0x40, 0x1f, 0x40, 1, 0x02, 0, ...body, 0x0b, 0x0b, ...use2]]]), OLD = exc([[0, [I], [...first, 0x06, 0x40, ...body, 0x19, 0x0b, ...use2]], [0, [I], [...first, 0x06, 0x40, ...body, 0x19, ...use2, ...set(1), 0x0b, ...use2]],
  [0, [], [...get(0), ...K(400000), 0x6a, 0x2d, 0, 0, 0x1a, ...get(0), ...K(400000), 0x6a, 0x2d, 0, 0]]]);   // two modules: browsers refuse both kinds of exceptions in one
  for (const [m, i] of [[NEW, 0], [OLD, 0], [OLD, 1]]) { const b = boot(m, false, 1, 2, {}); for (const x of [0, 5000, 131071]) for (const t of [0, 1]) { tried++; const r = run(b.f['f' + i], [x, t]); if (b.outside() >= 0) fail(`exception ${trap} changed page ${b.outside()}`); if ((!POW && !!r.trap !== !!t) || (!t && (r.trap || r.r !== 0))) fail(`exception ${m === NEW ? 'new' : 'old'} f${i}(${x},${t}): ${JSON.stringify(r)}`); } }
  const c = boot(OLD, false, 1, 8, {}); for (const x of [-400000, -390000, 0, 100000]) { tried++; const r = run(c.f.f2, [x, 0]); if (r.trap) fail(`large constant (${x}): ${r.trap}`); } }
console.log((bad ? 'FAIL' : 'ok  ') + ' every kind of access at the edges: ' + tried + ' tries, ' + kinds.length + ' kinds');

// --- 2. random programs
// Global 1 counts the loop rounds of a run and ends it at 3,000: the converted program may go on where the original trapped, and a round that moves the block takes a millisecond.
const FUEL = [0x23, 1, ...K(1), 0x6a, 0x24, 1, 0x23, 1, ...K(3000), 0x4b, 0x04, 0x40, 0x00, 0x0b];
// A callee gets far pointers too, functions 1 to 3 call each other, and a parameter is often used as a pointer: the converter must not trust parameters blindly (option params).
function program(side) {
  const types = [[[I, I], [I]], [[I], [I]]], funcs = []; const nf = 4;
  for (let f = nf - 1; f >= 0; f--) { const leaf = f >= nf - 2 && R(2), np = f ? 1 : 2, vars = [I, I, I, I, J, F, D, V], locals = vars, li = (t) => { const c = []; for (let i = 0; i < np; i++) if (t === I) c.push(i); vars.forEach((x, i) => { if (x === t) c.push(np + i); }); return one(c); }; let depth = [], fuel = np + vars.length; locals.push?.(); let budget = 60, nloop = 0; const loopVars = [];
    const small = () => one([0, 4, 8, 12, 16, -4, -8, -16, 1, 100, 4096, 65000, 65536, 131072, 131000, 70000, -70000]);
    const ptr = (d) => { const r = R(12); return f && r < 2 ? get(0) : r < 5 ? get(li(I)) : r < 8 ? [...get(li(I)), ...K(small()), one([0x6a, 0x6a, 0x6b])] : r < 9 ? K(R(140000)) : r < 10 ? [...get(li(I)), ...K(one([255, 1020, -16, -4096, 65535, 131071, -65536])), 0x71] : r < 11 && side ? [0x23, 0, ...K(small()), 0x6a] : ex(I, d - 1); };
    const mem = (al, n) => [0, ...U(one([0, 0, 0, 4, 8, 16, 100, 1000, 40000, 64999, 65000, 65530, 65536, 70000, 131072, 2 ** 32 - 8]))];
    const ex = (t, d = 2) => { budget--; if (d <= 0 || budget < 0) return R(2) ? get(li(t)) : zero[t]; const r = R(12);
      if (r < 4) return get(li(t)); if (r === 4) return [...ex(t, d - 1), ...ex(t, d - 1), ...ex(I, d - 1), ...(t === V ? [0x1c, 1, V] : [0x1b])]; if (r === 5) return [...ex(t, d - 1), ...tee(li(t))];
      if (r === 6) return [...ex(I, d - 1), 0x04, t, ...inner(() => ex(t, d - 1)), 0x05, ...inner(() => ex(t, d - 1)), 0x0b]; if (r === 7) return [0x02, t, ...inner(() => [...stmts(1), ...ex(t, d - 1), ...ex(I, d - 1), 0x0d, 0]), 0x0b];
      if (t === I) { if (r < 10) { const o = one([[0x28, 4], [0x2c, 1], [0x2d, 1], [0x2e, 2], [0x2f, 2], [0xfe, 4]]); return o[0] === 0xfe ? [...ptr(d), ...K(-4), 0x71, 0xfe, 0x10, 2, ...U(4 * R(20))] : [...ptr(d), o[0], ...mem()]; }
        if (R(10) === 0 && f) return [...FUEL, ...(R(2) ? ex(I, d - 1) : ptr(d)), 0x10, 3 + R(nf - 1)];   // recursion, ended by the fuel
        if (R(6) === 0 && f < nf - 1) return [...(R(2) ? ex(I, d - 1) : R(2) ? K(one([196608, 200000, -70000, -200000, 2 ** 31, 131072 + 65536 + R(9) * 4, R(1 << 20)])) : ptr(d)), 0x10, 2 + f + 1 + R(nf - 1 - f)]; if (R(8) === 0) return [0x3f, 0]; if (R(8) === 0 && !side && !leaf) return [...K(R(2)), 0x40, 0]; return R(6) ? [...ex(I, d - 1), ...ex(I, d - 1), one([0x6a, 0x6a, 0x6b, 0x6c, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x46, 0x49, 0x4e])] : [...ex(I, d - 1), one([0x45, 0x67, 0x68, 0x69, 0xc0, 0xc1])]; }
      if (t === J) return r < 10 ? [...ptr(d), one([0x29, 0x30, 0x31, 0x34, 0x35]), ...mem()] : [...ex(I, d - 1), 0xad]; if (t === F) return [...ptr(d), 0x2a, ...mem()]; if (t === D) return [...ptr(d), 0x2b, ...mem()]; return [...ptr(d), 0xfd, one([0, 1, 8, 9, 92]), ...mem()]; };
    const inner = (g) => { depth.push(0); const r = g(); depth.pop(); return r; };
    const stmt = () => { budget--; const r = R(17); if (budget < 0) return [0x01];
      if (r < 4) { const t = one([I, I, I, J, F, D, V]); return [...ex(t), ...set(li(t))]; }
      if (r < 8) { const [o, t] = one([[0x36, I], [0x37, J], [0x38, F], [0x39, D], [0x3a, I], [0x3b, I], [0x3e, J], [0xfd, V]]); return [...ptr(2), ...ex(t, 1 + R(2)), ...(o === 0xfd ? [0xfd, 11] : [o]), ...mem()]; }
      if (r === 8) return [...ex(I), 0x04, 0x40, ...inner(() => stmts(1 + R(3))), ...(R(2) ? [0x05, ...inner(() => stmts(1 + R(3)))] : []), 0x0b];
      if (r === 9) return [0x02, 0x40, ...inner(() => stmts(1 + R(4))), 0x0b];
      if (r < 12) { nloop++; const c = np + vars.length + nloop - 1; return [...K(0), ...set(c), 0x03, 0x40, ...inner(() => [...FUEL, ...stmts(1 + R(3)), ...get(c), ...K(1), 0x6a, ...tee(c), ...K(1 + R(12)), 0x49, 0x0d, 0]), 0x0b]; }
      if (r === 12 && depth.length) { const d = R(depth.length); return depth[depth.length - 1 - d] === 0 && d < depth.length && !types.x ? [...ex(I), 0x04, 0x40, ...stmts(1), 0x0f, 0x0b].length ? [...ex(I), 0x04, 0x40, ...ex(I), 0x0f, 0x0b] : [] : []; }
      if (r === 13) return leaf ? [...ex(I), ...ex(I), 0x6a, ...set(li(I))] : [0x10, 0]; if (r === 14) return [...ptr(2), ...K(-4), 0x71, ...ex(I, 1), 0xfe, 0x1e, 2, ...U(4 * R(30)), 0x1a];
      if (r === 15) return R(2) ? [...ptr(1), ...ex(I, 1), ...K(R(200)), 0xfc, 11, 0] : [...ptr(1), ...ptr(1), ...K(R(200)), 0xfc, 10, 0, 0];
      return [0x02, 0x40, 0x02, 0x40, 0x02, 0x40, ...ex(I), ...K(3), 0x71, 0x0e, 2, 0, 1, 2, 0x0b, ...stmts(1), ...(R(2) ? [0x0c, 1] : []), 0x0b, ...stmts(1), 0x0b]; };
    const stmts = (n) => { const r = []; for (let i = 0; i < n; i++) r.push(...stmt()); return r; };
    const code = [...stmts(6 + R(8)), ...ex(I), ...[0, 1, 2, 3].flatMap((i) => [...get(np + i), 0x73])];
    funcs[f] = [f ? 1 : 0, [...vars, ...Array(nloop).fill(I)], code]; }
  return build(types, funcs, { side });
}
// The other kind of program: a few pointers near the edges, used again and again, moved by constants, in branches and in loops that walk away.
function pointers(side) { const funcs = [], NEAR = [0, 0, 4, 8, -4, -8, 100, 4000, 4096, -4096, 4100, 30000, -30000, 60000, -60000, 65000, 65532, 65536, -65000, -65536], OFF = [0, 0, 0, 0, 4, 100, 4096, 30000, 50000, 60000, 65000, 65532];
  for (let f = 1; f >= 0; f--) { const np = 2 - f, acc = np, ptrs = [0, np + 1, np === 2 ? 1 : 0], P = () => one(ptrs); let n = 0, budget = 26; const cnt0 = np + 2;
    const addr = () => { const c = one(NEAR); return c ? [...get(P()), ...K(Math.abs(c)), c > 0 ? 0x6a : 0x6b] : get(P()); }, load = () => [...addr(), ...one([[0x28, 0], [0x2d, 0], [0x2f, 0]]), ...U(one(OFF))], step = (x) => [...get(x), ...K(one([1, 4, 64, 1000, 4000, 4096, 4100, -4, -1000, -4096, -4100, 9000, -9000])), 0x6a, ...set(x)];
    const block = (k) => { const l = []; for (let i = 0; i < k; i++) l.push(...stmt()); return l; }, cond = () => one([[...get(acc), ...K(1), 0x71], [...get(P()), ...K(one([1, 64, 4096])), 0x71], [...get(acc), 0x45]]);
    const stmt = () => { if (budget-- < 0) return [0x01]; const r = R(22);
      if (r < 6) return [...get(acc), ...K(31), 0x6c, ...load(), 0x73, ...set(acc)]; if (r < 9) return [...addr(), ...get(acc), ...one([[0x36, 0], [0x3a, 0], [0x3b, 0]]), ...U(one(OFF))]; if (r < 11) return [...addr(), ...set(P())]; if (r === 11) return step(P());
      if (r === 12) return [...get(P()), ...tee(P()), 0x1a]; if (r === 13) return [...load(), ...K(0x1ffff), 0x71, ...set(P())]; if (r < 16) return [...cond(), 0x04, 0x40, ...block(1 + R(3)), ...(R(2) ? [0x05, ...block(1 + R(3))] : []), 0x0b];
      if (r === 16) return [0x02, 0x40, ...block(1 + R(2)), ...cond(), 0x0d, 0, ...block(1 + R(2)), 0x0b]; if (r === 17) return [...K(64), ...get(acc), 0x36, 2, 0]; if (r === 18 || (r === 19 && f === 0)) return f === 0 ? [...(R(3) ? addr() : get(P())), 0x10, 3, ...set(acc)] : [0x10, 0];
      const c = cnt0 + n++; return [...K(0), ...set(c), 0x03, 0x40, ...FUEL, ...block(1 + R(3)), ...(R(3) ? step(P()) : []), ...get(c), ...K(1), 0x6a, ...tee(c), ...K(one([2, 5, 20, 40])), 0x49, 0x0d, 0, 0x0b]; };
    const code = [...K(0), ...set(acc), ...get(0), ...set(np + 1), ...block(5 + R(8)), ...get(acc)]; funcs[f] = [f, [I, I, ...Array(n).fill(I)], code]; }
  return build([[[I, I], [I]], [[I], [I]]], funcs, { side }); }
// SHOW=1: a seed every 50 programs, SHOW=2: every step, to find where a run hangs
const N = +(process.argv[2] || 3000); let done = 0, full = 0, calls = 0; const show = (x, n = 1) => { if (+(process.env.SHOW || 0) >= n) fs.writeSync(1, x + '\n'); }; const t0 = performance.now();
for (let i = 0; i < N && bad < 10; i++) { if (i % 50 === 0) { show(`at ${i} seed ${seed}`); await new Promise((r) => setTimeout(r)); } const s1 = seed, side = R(3) === 0, near = R(2); EXPALL = R(3) === 0; const src = near ? pointers(side) : program(side), opt = { every: one([2, 3, 1024]), facts: R(6) > 0, loops: R(6) > 0, loopFacts: R(5) > 0, fold: R(6) > 0, trap: one(['if', 'div', 'pick', 'mask', 'mask']), params: R(3) ? 1 : 0 }; POW = opt.trap === 'mask'; let a, b; const note = `program ${i} (seed ${s1})${side ? ' side' : ''} ${JSON.stringify(opt)}`;
  show(note + ': convert', 2); try { a = new WebAssembly.Module(src); } catch (e) { throw Error('the generator made an invalid program: ' + e.message); } try { b = new WebAssembly.Module(toBlock(src, opt)); } catch (e) { fail(note + ': ' + e.message); if (process.env.KEEP) fs.writeFileSync('bad.wasm', src); continue; } done++;
  const data = new Uint8Array(2 * PAGE); for (let j = 0; j < 600; j++) { const v = R(150000); data.set([v & 255, (v >> 8) & 255, v >> 16, 0], 4 * R(PAGE / 2)); } const plan = { ticks: R(2) };
  for (let c = 0; c < 3; c++) { calls++; const E = () => one([0, 4, 100, 4096, 30000, 65536, 100000, 126972, 131000, 131064, 131068, 131071, 131072 - R(200), R(200), -4, -R(5000)]), args = near ? [E(), E()] : [one([0, 64, 1000, 65536, 131000, 131072, 131068, R(131072), -4, 196608]), one([4, 2000, 70000, 131060, R(140000), R(140000)])], mem = new WebAssembly.Memory({ initial: 2, maximum: 8 }); new Uint8Array(mem.buffer).set(data);
    const m = () => { const r = mem.buffer.byteLength; return r; }, A = new WebAssembly.Instance(a, { env: { move: () => {}, memory: mem, __memory_base: new WebAssembly.Global({ value: 'i32' }, 1000), table: new WebAssembly.Table({ initial: 1, element: 'anyfunc' }) }, wali: { SYS_brk: () => 0n } }), r = (show(`original f0(${args})`, 2), run(A.exports.f0, args)); show('original: ' + JSON.stringify(r) + '; converted', 2); m();
    const B1 = boot(b, side, 1, 2, plan, data), r1 = run(B1.f.f0, args), o1 = B1.outside(), m1 = B1.mem(), B2 = boot(b, side, 90, 2, plan, data), r2 = run(B2.f.f0, args), o2 = B2.outside(), m2 = B2.mem();
    if (o1 >= 0 || o2 >= 0) fail(`${note} f0(${args}) changed page ${Math.max(o1, o2)}`); if (!!r1.trap !== !!r2.trap || r1.r !== r2.r || Buffer.compare(m1, m2)) fail(`${note} f0(${args}) saw something outside its block: ${JSON.stringify([r1, r2])}`);
    if (!r.trap) { full++; if (r1.trap || r.r !== r1.r || Buffer.compare(new Uint8Array(mem.buffer), m1)) { fail(`${note} f0(${args}): ${JSON.stringify(r)} became ${JSON.stringify(r1)}`); if (process.env.KEEP) fs.writeFileSync('bad.wasm', src); } } } }
console.log((bad ? 'FAIL' : 'ok  ') + ` random programs: ${done} programs, ${calls} runs, ${full} of them to the end in the original; seed ${seed0}; ${Math.round((performance.now() - t0) / 1000)} s`); process.exit(bad ? 1 : 0);
