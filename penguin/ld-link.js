// Load-time linking of wasm shared libraries (dylink.0 side modules) into a walios program, as ld.so does for ELF.
// A program lists the libraries it needs (dylink.0's needed list, or the custom section walios.needed: sonames, one per line); each
// library may list its own. Before the program starts they are all found (LD_LIBRARY_PATH, /usr/lib, /lib, /usr/local/lib), compiled
// once per tab (ld-cache.js shares each WebAssembly.Module with every worker) and instantiated in the process's own block, the ones a
// library needs before it; symbols resolve in ELF's order (the program first, then the libraries breadth first). Constructors run in
// dependency order, from wali.__wali_ld_ctors when the program has it (shlibs/test/ldhook.c: after the libc is set up, before the
// program's own constructors), else just before _start.
//
// Calls between modules stay in wasm: an import whose definition is already instantiated is that export itself; any other (the
// program's calls into its libraries, which exist only once the program does; cycles) goes through a generated trampoline that
// does call_indirect on a small table filled in once everything is loaded. An unresolved function traps with its name when called;
// an unresolved data symbol stops the load. Function pointers: one table slot per symbol for the whole process, so &f is the
// same number in every module. Programs and libraries that went through binaryen's --fpcast-emu (every GObject program) have
// one type in the table, (i64 x N) -> i64: then a slot holds a generated thunk of that type around the function.
// A fork or a new thread instantiates the same modules at the same places again (state(): what it needs).
import { toBlock } from './to-block.js';
import { ldCache } from './ld-cache.js';

import { parse, pack, unpack, infoOf, forgetInfo, I32, I64, F32, F64 } from './ld-parse.js';
const enc = new TextEncoder();

// ---- writing small modules
const uleb = (v) => { const r = []; do { let x = v & 127; v >>>= 7; if (v) x |= 128; r.push(x); } while (v); return r; };
const sleb = (v) => { const r = []; for (;;) { const x = v & 127; v >>= 7; if ((v === 0 && !(x & 64)) || (v === -1 && (x & 64))) { r.push(x); return r; } r.push(x | 128); } };
const str = (s) => { const b = enc.encode(s); return [...uleb(b.length), ...b]; };
const vec = (items) => [...uleb(items.length), ...items.flat()];
const sec = (id, body) => [id, ...uleb(body.length), ...body];
const ftype = ([p, r]) => [0x60, ...uleb(p.length), ...p, ...uleb(r.length), ...r];
const key = ([p, r]) => p.join('.') + '>' + r.join('.');
function typeTable(list) { const ix = new Map(), out = []; const of = (s) => { const k = key(s); if (!ix.has(k)) { ix.set(k, out.length); out.push(s); } return ix.get(k); }; list.forEach(of); return { of, out }; }

// n trampolines: f<k> takes sigs[k], calls slot k of the imported table t.t; an empty slot calls t.m(k), which throws.
// Both kinds are kept for the tab (ld-cache.js) as well, not only for the worker: every thread of every process makes the same ones, and a
// worker of its own compiling them each time cost hundreds of MB of browser memory with the desktop's 35 threads.
const hash = (s) => { let a = 0x811c9dc5, b = 0x2545f491; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15); } return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length; };
const shared = (k, make) => { const c = 'gen:' + hash(k), hit = ldCache.get(c); if (hit) return hit.module; const m = make(); ldCache.put(c, { module: m, info: null }); return m; };
const trampMods = new Map();
export function trampModule(sigs) {
  const k = sigs.map(key).join(','); let m = trampMods.get(k); if (m) return m;
  m = shared('t' + k, () => trampModule1(sigs)); trampMods.set(k, m); return m;
}
function trampModule1(sigs) { let m;
  const T = typeTable([[[I32], []], ...sigs]);
  const imp = vec([[...str('t'), ...str('t'), 1, 0x70, 0, ...uleb(sigs.length)], [...str('t'), ...str('m'), 0, ...uleb(T.of([[I32], []]))]]);
  const fns = vec(sigs.map((s) => uleb(T.of(s)))), exps = vec(sigs.map((_, i) => [...str('f' + i), 0, ...uleb(i + 1)]));
  const code = vec(sigs.map((s, i) => { const b = [0, 0x41, ...sleb(i), 0x25, 0, 0xd1, 0x04, 0x40, 0x41, ...sleb(i), 0x10, 0, 0x00, 0x0b];
    for (let p = 0; p < s[0].length; p++) b.push(0x20, ...uleb(p)); b.push(0x41, ...sleb(i), 0x11, ...uleb(T.of(s)), 0, 0x0b); return [...uleb(b.length), ...b]; }));
  m = new WebAssembly.Module(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, ...sec(1, vec(T.out.map(ftype))), ...sec(2, imp), ...sec(3, fns), ...sec(7, exps), ...sec(10, code)]));
  return m;
}
// n fpcast thunks: t<k> has the type (i64 x N) -> i64 and calls the imported f.<k> (of type sigs[k]) as binaryen's FuncCastEmulation does
const thunkMods = new Map();
export function thunkModule(N, sigs) {
  const k = N + ':' + sigs.map(key).join(','); let m = thunkMods.get(k); if (m) return m;
  m = shared('f' + k, () => thunkModule1(N, sigs)); thunkMods.set(k, m); return m;
}
function thunkModule1(N, sigs) { let m;
  const U = [Array(N).fill(I64), [I64]], T = typeTable([U, ...sigs]);
  const imp = vec(sigs.map((s, i) => [...str('f'), ...str(String(i)), 0, ...uleb(T.of(s))]));
  const fns = vec(sigs.map(() => uleb(T.of(U)))), exps = vec(sigs.map((_, i) => [...str('t' + i), 0, ...uleb(sigs.length + i)]));
  const from = { [I32]: [0xa7], [I64]: [], [F32]: [0xa7, 0xbe], [F64]: [0xbf] }, to = { [I32]: [0xad], [I64]: [], [F32]: [0xbc, 0xad], [F64]: [0xbd] };
  const code = vec(sigs.map(([p, r], i) => { if (p.length > N) throw new Error('ld: a function with ' + p.length + ' parameters, more than fpcast-emu\'s ' + N);
    const b = [0]; p.forEach((t, j) => { if (!from[t]) throw new Error('ld: fpcast of a parameter of type ' + t); b.push(0x20, ...uleb(j), ...from[t]); });
    b.push(0x10, ...uleb(i)); if (!r.length) b.push(0x42, 0); else b.push(...to[r[0]]); b.push(0x0b); return [...uleb(b.length), ...b]; }));
  m = new WebAssembly.Module(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, ...sec(1, vec(T.out.map(ftype))), ...sec(2, imp), ...sec(3, fns), ...sec(7, exps), ...sec(10, code)]));
  return m;
}

// ---- the linker of one process (one per instance of the program: a thread or a fork has its own, made from state())
// io: { module, memory, blk, readLib(path) -> {module, ld} | null (ld: the packed info, ld-parse.js pack), envPaths() -> [dirs], room(size, align) -> address,
//       tlsRoom(exports) -> address, keepTls(exports, at) (fork: keeps the TLS data the parent had there), log(msg), debug() -> LD_DEBUG=1, peek32(address) }
export function makeLinker(main, io) {
  let info = infoOf(main);   // null once linked (slim())
  if (!info) return null; if (info.error) throw new Error('ld: ' + info.error);
  if (!info.dl.needed.length) return null;
  let inst = null, table = null, loaded = false, ctorsDone = false, free = Infinity;   // free: the next unused slot of what load() reserved
  const libs = [];        // { name, path, module, ld, info (unpack(ld)), memBase, tableBase, tls, inst, got: {mem, func} }
  const slots = new Map(), slotList = []; // symbol -> table index; [index, symbol] in the order made
  const mainGot = { 'GOT.mem': {}, 'GOT.func': {} }, Gm = (v) => new WebAssembly.Global({ value: 'i32', mutable: true }, v | 0), Gi = (v) => new WebAssembly.Global({ value: 'i32', mutable: false }, v | 0);
  let missing = new Set();
  // the program's imports of library functions: trampolines, bound once the libraries are there
  const mainFns = info.funcImports.filter((x) => x.module === 'env' && !/^(_Unwind_|__wali_)/.test(x.name));
  const mainTramp = mainFns.length ? tramps(mainFns.map((x) => x.sig), mainFns.map((x) => x.name), 'the program') : null;
  function tramps(sigs, syms, who) {
    const t = new WebAssembly.Table({ element: 'anyfunc', initial: sigs.length });
    const none = new Map(), i = new WebAssembly.Instance(trampModule(sigs), { t: { t, m: (k) => { throw new Error('unresolved symbol ' + none.get(k) + ' (needed by ' + who + ')'); } } });
    return { t, syms, none, fn: (k) => i.exports['f' + k] };
  }
  function importsForMain() {
    const env = {}; mainFns.forEach((x, k) => { env[x.name] = mainTramp.fn(k); });
    for (const x of info.imports) if (x.module === 'GOT.mem' || x.module === 'GOT.func') mainGot[x.module][x.name] = Gm(0);
    return { env, ...mainGot };
  }
  // ---- symbols, in ELF order: the program, then the libraries breadth first
  const scope = () => [{ info: (info ||= infoOf(main)), inst, memBase: 0, main: true }, ...libs];
  // what only linking needs (names, signatures: up to 1 MB in each thread) is given up; a later dlsym reads it again
  function slim() { info = null; forgetInfo(main); trampMods.clear(); thunkMods.clear(); mainFns.length = 0; }
  function def(name, kind) { for (const m of scope()) { const e = m.info.exports.get(name); if (e && e.kind === kind && !(m.main && /^(__stack_pointer|__tls_base|__memory_base|__table_base|__indirect_function_table|memory)$/.test(name))) return m; } return null; }
  function fnOf(name) { const m = def(name, 'function'); if (!m || !m.inst) return null; const e = m.info.exports.get(name); return { f: e.at === undefined ? m.inst.exports[name] : table.get(m.tableBase + e.at), sig: e.sig }; }
  function addr(name) { const m = def(name, 'global'); if (!m || !m.inst) return null; return ((m.info.exports.get(name).at ?? m.inst.exports[name].value) >>> 0) + (m.main ? 0 : m.memBase); }
  const fp = info.fpcast;
  // programs and libraries of shlibs/fuse.mjs are linked to each other already: the program calls its library (home) through the table, from that
  // library's place on, and has the C library's functions for the libraries in its own table (from libcAt). home[1]: the id both must carry
  const { libc: libcAt, home } = info;
  function settle() { if (!home) return; const l = libs.find((x) => x.name === home[0]); if (!l || !l.info.exports.get('#' + home[1])) throw new Error('ld: the program was built for another ' + home[0]); inst.exports.__ld_tb.value = l.tableBase; }
  // fpcast thunks for a batch of functions, one module for the batch
  function thunks(list) { if (!list.length) return []; const i = new WebAssembly.Instance(thunkModule(fp, list.map((x) => x.sig)), { f: Object.fromEntries(list.map((x, k) => [String(k), x.f])) }); return list.map((_, k) => i.exports['t' + k]); }
  function slotsFor(syms) {   // makes the slots of these symbols (those not made yet), in one batch
    const todo = [...new Set(syms)].filter((s) => !slots.has(s)), fns = [];
    for (const s of todo) { const m = def(s, 'function'), own = m ? m.info.exports.get(s).own : undefined, at = m && (m.main ? 0 : m.tableBase) + own;
      if (own !== undefined) { slots.set(s, at); slotList.push([at, s, 1]); continue; }   // the library's own slot: &f is the same everywhere
      const x = fnOf(s); if (x) fns.push({ s, ...x }); else missing.add(s); }
    const fs = fp ? thunks(fns) : fns.map((x) => x.f);
    if (fns.length) { let at = free; if (free + fns.length <= table.length) free += fns.length; else { at = table.length; table.grow(fns.length); } fns.forEach((x, k) => { table.set(at + k, fs[k]); slots.set(x.s, at + k); slotList.push([at + k, x.s]); }); }
  }
  // ---- finding and reading the libraries (breadth first, each once)
  function find(name) {
    const dirs = name.includes('/') ? [''] : [...io.envPaths(), '/usr/lib', '/lib', '/usr/local/lib'];
    for (const d of dirs) { const p = d ? d.replace(/\/$/, '') + '/' + name : name, r = io.readLib(p); if (r) return { path: p, module: r.module, ld: r.ld, info: unpack(r.ld) }; }
    return null;
  }
  function gather() {
    const seen = new Set(), queue = [...info.dl.needed];
    while (queue.length) { const n = queue.shift(); if (seen.has(n)) continue; seen.add(n); const r = find(n); if (!r) throw new Error('ld: cannot find ' + n + ' (needed by ' + (libs.find((l) => l.info.dl.needed.includes(n))?.name || 'the program') + ')');
      if (fp && r.info.fpcast !== fp) throw new Error('ld: ' + n + ' has fpcast ' + (r.info.fpcast || 'off') + ', the program ' + fp + ': build them alike');
      if (!fp && r.info.fpcast) throw new Error('ld: ' + n + ' went through fpcast-emu, the program did not');
      libs.push({ name: n, ...r }); queue.push(...r.info.dl.needed); }
  }
  // instantiation order: a library after the ones it needs (cycles: in load order)
  function order() { const out = [], state = new Map(), by = new Map(libs.map((l) => [l.name, l]));
    const visit = (l) => { if (state.get(l)) return; state.set(l, 1); for (const n of l.info.dl.needed) if (by.has(n)) visit(by.get(n)); out.push(l); };
    libs.forEach(visit); return out; }
  // ---- instantiating one library at its place (memBase/tableBase already set)
  function instantiate(l) {
    const env = { memory: io.memory, __indirect_function_table: table, __stack_pointer: inst.exports.__stack_pointer, __memory_base: Gi(l.memBase), __table_base: Gi(l.tableBase) }; if (libcAt !== undefined) env.__libc_base = Gi(libcAt);
    const late = [], gm = {}, gf = {};
    const imps = l.info.imports; for (const x of imps) {
      if (x.module === 'env') { if (x.name in env) continue;
        if (x.kind === 'function') { const f = fnOf(x.name); if (f) env[x.name] = f.f; else late.push(x.name); }
        else if (x.kind === 'tag' || x.kind === 'global') { const m = def(x.name, x.kind); if (!m || !m.inst) throw new Error('ld: ' + l.name + ' wants ' + x.kind + ' ' + x.name + ', which nothing loaded before it defines'); env[x.name] = m.inst.exports[x.name]; }
        else throw new Error('ld: ' + l.name + ' imports env.' + x.name + ' (' + x.kind + ')'); }
      else if (x.module === 'GOT.mem') gm[x.name] = Gm(0); else if (x.module === 'GOT.func') gf[x.name] = Gm(0); }
    if (late.length) { const g = new Map(imps.filter((y) => y.module === 'env' && y.kind === 'function').map((y) => [y.name, y.g])), sigs = late.map((n) => l.info.sig(g.get(n))); l.tramp = tramps(sigs, late, l.name); late.forEach((n, k) => { env[n] = l.tramp.fn(k); }); }
    const exp = inst.exports, wali = new Proxy({}, { get: (_, n) => io.wali()[n] || exp[n] || (() => { throw new Error(l.name + ' wants wali.' + String(n)); }) });
    l.inst = new WebAssembly.Instance(l.module, { env, wali, 'GOT.mem': gm, 'GOT.func': gf }); l.got = { mem: gm, func: gf };
    if (io.blk) io.blk.adopt(l.inst);
  }
  // after every module exists: GOT entries, trampolines, function slots
  function bind(quiet) {   // quiet: relink (fork, thread) runs before the worker holds its block, so no system call (the log writes fd 2)
    missing = new Set();
    const gotFns = []; for (const l of libs) gotFns.push(...Object.keys(l.got.func)); gotFns.push(...Object.keys(mainGot['GOT.func']));
    slotsFor(gotFns);
    const fill = (g, s, l) => { for (const n in g) { const a = addr(n); if (a === null) throw new Error('ld: unresolved data symbol ' + n + ' (needed by ' + l + ')'); g[n].value = a; } };
    for (const l of libs) { fill(l.got.mem, null, l.name); for (const n in l.got.func) if (slots.has(n)) l.got.func[n].value = slots.get(n); }
    fill(mainGot['GOT.mem'], null, 'the program'); for (const n in mainGot['GOT.func']) if (slots.has(n)) mainGot['GOT.func'][n].value = slots.get(n);
    const fillT = (tr) => { if (!tr) return; tr.syms.forEach((n, k) => { const f = fnOf(n); if (f) tr.t.set(k, f.f); else { missing.add(n); tr.none.set(k, n); } }); tr.syms = []; };
    fillT(mainTramp); for (const l of libs) fillT(l.tramp);
    if (missing.size && !quiet) io.log('ld: ' + missing.size + ' unresolved functions (they trap when called): ' + [...missing].slice(0, 20).join(' ') + (missing.size > 20 ? ' ...' : ''));
  }
  const hasHook = info.funcImports.some((x) => x.module === 'wali' && x.name === '__wali_ld_ctors');
  return {
    libs, imports: importsForMain,
    // a new process: find, place, instantiate, bind, relocate, TLS; constructors now if the program has no hook for them
    load(i) {
      inst = i; table = i.exports.__indirect_function_table; if (!table) throw new Error('ld: the program exports no table');
      const dbg = io.debug?.() ? (m) => io.log('ld: ' + (performance.now() / 1000).toFixed(3) + ' ' + m) : null;
      gather(); dbg?.(libs.length + ' libraries: ' + order().map((l) => l.name).join(' '));
      // the table grows once, to what the libraries and the slots bind() makes can need: V8 doubles a table's room when it grows again (24 bytes a place, in every thread)
      free = table.length; { const got = new Set(Object.keys(mainGot['GOT.func'])); let n = 0; for (const l of libs) { n += l.info.dl.table; for (const x of l.info.imports) if (x.module === 'GOT.func') got.add(x.name); } table.grow(n + [...got].filter((s) => { const m = def(s, 'function'); return m && m.info.exports.get(s).own === undefined; }).length); }
      for (const l of order()) { const d = l.info.dl; l.memBase = d.mem ? io.room(d.mem, 2 ** d.align) : 0; l.tableBase = free; free += d.table; instantiate(l); dbg?.(l.name + ' at ' + l.memBase + ' (' + d.mem + ' bytes), table ' + l.tableBase + ' (+' + d.table + ')'); }
      settle(); bind(); dbg?.('bound; table ' + table.length);
      this.dbg = dbg;
      for (const l of order()) { const x = l.inst.exports; if (x.__wasm_apply_data_relocs) x.__wasm_apply_data_relocs(); l.tls = x.__wasm_init_tls ? io.tlsRoom(x) : -1; if (l.tls >= 0) x.__wasm_init_tls(l.tls); }
      slim(); loaded = true; if (!hasHook) this.ctors();
    },
    ctors() { if (ctorsDone || !loaded) return; ctorsDone = true; for (const l of order()) { const c = l.inst.exports.__wasm_call_ctors; this.dbg?.('ctors ' + l.name); if (c) c(); } this.dbg?.('ctors done'); },
    // what a fork or a thread needs to link the same modules at the same places
    state(fork) { return loaded ? { libs: libs.map((l) => ({ name: l.name, path: l.path, module: l.module, ld: l.ld, memBase: l.memBase, tableBase: l.tableBase, tls: l.tls, flag: l.inst.exports.__wasm_init_memory_flag ? l.memBase + l.inst.exports.__wasm_init_memory_flag.value : -1 })), slots: slotList.slice(), len: table.length, fork } : null; },
    // the same, in a new instance of the program (fork: memory copied, so data, relocations and constructors are done; thread: new TLS)
    relink(i, st) {
      inst = i; table = i.exports.__indirect_function_table; libs.length = 0; for (const l of st.libs) libs.push({ ...l, info: unpack(l.ld) });
      const want = Math.max(...libs.map((l) => l.tableBase + l.info.dl.table), st.len); if (table.length < want) table.grow(want - table.length);
      // a library's start code (__wasm_init_memory) waits until its flag in the process's memory says 2 (done). A thread that starts while
      // its process exits finds that memory given back (0, or another process's bytes) and would wait forever, holding a CPU: give up instead
      for (const l of libs) if (l.flag >= 0 && io.peek32 && io.peek32(l.flag) !== 2) throw new Error('ld: ' + l.name + ' is not set up in this process any more (it is exiting)');
      for (const l of order()) instantiate(l);
      // the slots again, at the same numbers
      const fns = []; for (const [at, s, own] of st.slots) { if (own) { slots.set(s, at); slotList.push([at, s, 1]); continue; } const x = fnOf(s); if (x) fns.push({ at, s, ...x }); }
      const fs = fp ? thunks(fns) : fns.map((x) => x.f); fns.forEach((x, k) => { table.set(x.at, fs[k]); slots.set(x.s, x.at); slotList.push([x.at, x.s]); });
      settle(); bind(true);
      // a fork keeps the TLS it had (memory copied); a thread gets new TLS in threadTls(), once it holds its block: allocating makes a
      // system call, and attach() (where relink runs) comes before the thread worker acquires the block
      for (const l of order()) { const x = l.inst.exports; if (l.tls >= 0 && x.__wasm_init_tls) { if (st.fork) io.keepTls(x, l.tls); else l.tlsDue = true; } }
      slim(); loaded = true; ctorsDone = true;
    },
    threadTls() { for (const l of order()) if (l.tlsDue) { const x = l.inst.exports; l.tls = io.tlsRoom(x); x.__wasm_init_tls(l.tls); l.tlsDue = false; }
    },
    // dlopen()/dlsym() of the process see the loaded libraries too
    lookup(name) { const x = fnOf(name); return x ? x.f : undefined; },
    exportsOf: () => libs.map((l) => l.inst).filter(Boolean),
  };
}
// ---- reading a library through the process's own system calls; compiled modules come from ld-cache.js
export function libReader({ K, NR, stat, readAll, blk }) {
  return (path) => { const st = stat(path); if (!st) return null; const k = (blk ? 'b:' : 'm:') + path + ':' + st;
    const hit = ldCache.get(k); if (hit) return hit;
    let bytes = readAll(path); if (!bytes) return null; const info = parse(bytes);
    const read = bytes; if (blk && !info.block) bytes = toBlock(bytes);
    const r = { module: new WebAssembly.Module(bytes), ld: pack(info) }; ldCache.put(k, r);
    for (const b of [read, bytes]) try { if (b.buffer instanceof ArrayBuffer) b.buffer.transfer?.(0); } catch { /* left to the collector */ }   // tens of MB, else kept until this worker next collects
    return r; };
}
