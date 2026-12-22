// Build-side helpers for shared libraries (used on Actions by build-test.sh and build-desktop.sh; plain node, no deps).
//   node ld-tool.mjs wants <closure.txt> <out.rsp> <lib.so>...   what the libraries import that none of them defines and the libc can
//        give (closure.txt: build/os/libc-closure.js): the program link's response file (-u X / --export-if-defined=X per symbol)
//   node ld-tool.mjs needed <file.wasm> <soname>...              adds the custom section walios.needed (sonames, one per line), which
//        Penguin's ld-link.js reads besides dylink.0's own needed list
//   node ld-tool.mjs fpcast <file.wasm> <N>                      adds walios.fpcast = N (the module went through wasm-opt --fpcast-emu
//        with max-func-params N): every table entry then has the type (i64 x N) -> i64, and the loader puts thunks of that type in the table
//   node ld-tool.mjs ldinfo <main.wasm>                          adds walios.ld (ld-parse.js ldInfo): the program's import and export
//        signatures, its needed list and fpcast, which the loader cannot read from a compiled module. Run it last, after wasm-opt.
//   node ld-tool.mjs deps <exported.txt> <so dir> <file>...           for each file (a library or a program), the libraries in <so dir>
//        that define what it imports and the program does not export (exported.txt: the names the program exports for them),
//        written into the file as walios.needed; prints what nothing defines
//   node ld-tool.mjs slots <lib.so>...                          adds walios.slots: each exported function's own table slot, for &f to be one
//        number in every module (Penguin's to-block.js drops the name section the loader would find binaryen's fpcast thunks by)
//   node ld-tool.mjs table <lib.so>...                          adds an env.__indirect_function_table import to a library without a table
//        (Penguin's to-block.js calls a side module's tick through table 0)
//   node ld-tool.mjs info <file.wasm>...                         imports and exports by kind, sizes, needed list
import fs from 'node:fs'; import { ldInfo, parse } from '../ld-parse.js';
const [cmd, ...a] = process.argv.slice(2);
const leb = (v) => { const r = []; do { let x = v & 127; v >>>= 7; if (v) x |= 128; r.push(x); } while (v); return r; };
const str = (s) => { const b = Buffer.from(s); return [...leb(b.length), ...b]; };
const custom = (name, payload) => { const body = [...str(name), ...payload]; return Buffer.from([0, ...leb(body.length), ...body]); };
const mod = (f) => new WebAssembly.Module(fs.readFileSync(f));
const sections = (m, n) => WebAssembly.Module.customSections(m, n).map((s) => Buffer.from(s).toString());
if (cmd === 'wants') {
  const [closure, out, ...libs] = a, have = new Set(fs.readFileSync(closure, 'utf8').split('\n').filter(Boolean)), defined = new Set(), wanted = new Set();
  for (const f of libs) for (const e of WebAssembly.Module.exports(mod(f))) defined.add(e.name);
  for (const f of libs) for (const i of WebAssembly.Module.imports(mod(f))) if (/^(env|GOT\.mem|GOT\.func)$/.test(i.module) && !defined.has(i.name)) wanted.add(i.name);
  const skip = /^(memory|__indirect_function_table|__stack_pointer|__memory_base|__table_base)$/, tag = /^(__c_longjmp|__cpp_exception)$/, ok = [...wanted].filter((n) => !skip.test(n) && (have.has(n) || tag.test(n))).sort();
  const left = [...wanted].filter((n) => !skip.test(n) && !have.has(n) && !tag.test(n)).sort();
  fs.writeFileSync(out, ok.map((n) => '-u ' + n + '\n--export-if-defined=' + n + '\n').join(''));
  console.log(ok.length + ' libc symbols for the program to export; ' + left.length + ' wanted elsewhere: ' + left.slice(0, 60).join(' ') + (left.length > 60 ? ' ...' : ''));
} else if (cmd === 'needed') {
  const [f, ...names] = a; fs.appendFileSync(f, custom('walios.needed', [...Buffer.from(names.join('\n'))]));
} else if (cmd === 'fpcast') {
  fs.appendFileSync(a[0], custom('walios.fpcast', [...Buffer.from(String(+a[1]))]));
} else if (cmd === 'ldinfo') {
  // a program keeps no dylink.0 (wasm-ld writes one under import-dynamic): Penguin's to-block.js takes a module that starts with it for a library
  let b = fs.readFileSync(a[0]); if (b[8] === 0) { let o = 9, n = 0, sh = 0, x; do { x = b[o++]; n |= (x & 127) << sh; sh += 7; } while (x & 128); if (b.subarray(o + 1, o + 1 + b[o]).toString() === 'dylink.0') b = Buffer.concat([b.subarray(0, 8), b.subarray(o + n)]); }
  fs.writeFileSync(a[0], Buffer.concat([b, custom('walios.ld', [...Buffer.from(ldInfo(new Uint8Array(b)))])]));
} else if (cmd === 'deps') {
  const [exported, dir, ...files] = a, have = new Set(fs.readFileSync(exported, 'utf8').split(/\s+/).filter(Boolean)), by = new Map();
  const sos = fs.readdirSync(dir).filter((f) => /\.so$/.test(f)).sort();
  for (const f of sos) for (const e of WebAssembly.Module.exports(mod(dir + '/' + f))) if (!/^__(wasm_|tls_|data_end|heap_|dso_handle|stack_|memory_base|table_base)/.test(e.name)) { if (!by.has(e.name)) by.set(e.name, []); by.get(e.name).push(f); }
  const skip = /^(memory|__indirect_function_table|__stack_pointer|__memory_base|__table_base)$/; let total = 0;
  for (const f of files) { const self = f.split('/').pop(), need = new Set(), none = [];
    for (const i of WebAssembly.Module.imports(mod(f))) { if (!/^(env|GOT\.mem|GOT\.func)$/.test(i.module) || skip.test(i.name) || have.has(i.name)) continue;
      const p = (by.get(i.name) || []).filter((x) => x !== self); if (p.length) need.add(p[0]); else if (!(by.get(i.name) || []).includes(self)) none.push(i.module + '.' + i.name); }
    if (need.size) fs.appendFileSync(f, custom('walios.needed', [...Buffer.from([...need].join('\n'))])); total += none.length;
    console.log(self + ': needs ' + ([...need].join(' ') || 'nothing') + (none.length ? '; defined nowhere (' + none.length + '): ' + [...new Set(none)].slice(0, 40).join(' ') : '')); }
  console.log(total + ' imports defined nowhere');
} else if (cmd === 'slots') {   // walios.slots: each exported function's own table slot (from __table_base), read while the name section is there
  for (const f of a) { const i = parse(new Uint8Array(fs.readFileSync(f))), o = {}; for (const [n, e] of i.exports) if (e.own !== undefined) o[n] = e.own; fs.appendFileSync(f, custom('walios.slots', [...Buffer.from(JSON.stringify(o))])); }
} else if (cmd === 'table') {
  // a library that uses no function pointer has no table import, but Penguin's to-block.js calls a side module's tick through table 0:
  // add env.__indirect_function_table (funcref, min 0). A module without any table has no other table index to shift.
  for (const f of a) { const b = fs.readFileSync(f), m = mod(f);
    if (WebAssembly.Module.imports(m).some((i) => i.kind === 'table') || WebAssembly.Module.exports(m).some((e) => e.kind === 'table')) continue;
    const out = [b.subarray(0, 8)]; let q = 8, done = false;
    const rd = (buf, i) => { let v = 0, sh = 0, x; do { x = buf[i++]; v |= (x & 127) << sh; sh += 7; } while (x & 128); return [v >>> 0, i]; };
    const ent = [...str('env'), ...str('__indirect_function_table'), 1, 0x70, 0, 0];
    while (q < b.length) { const id = b[q]; const [sz, r] = rd(b, q + 1), body = b.subarray(r, r + sz);
      if (id === 2) { const [c, i] = rd(body, 0), nb = Buffer.from([...leb(c + 1), ...body.subarray(i), ...ent]); out.push(Buffer.from([2, ...leb(nb.length)]), nb); done = true; }
      else { if (!done && id !== 0 && id > 2) { const nb = Buffer.from([1, ...ent]); out.push(Buffer.from([2, ...leb(nb.length)]), nb); done = true; } out.push(b.subarray(q, r + sz)); }
      q = r + sz; }
    const nb = Buffer.concat(out); new WebAssembly.Module(nb); fs.writeFileSync(f, nb); console.log('table import added: ' + f); }
} else if (cmd === 'info') {
  for (const f of a) { const m = mod(f), c = {}; for (const i of WebAssembly.Module.imports(m)) { const k = i.module + ':' + i.kind; c[k] = (c[k] || 0) + 1; }
    const e = {}; for (const x of WebAssembly.Module.exports(m)) e[x.kind] = (e[x.kind] || 0) + 1;
    console.log(f, fs.statSync(f).size, 'bytes; imports', JSON.stringify(c), 'exports', JSON.stringify(e), 'dylink', WebAssembly.Module.customSections(m, 'dylink.0').length, 'needed', JSON.stringify(sections(m, 'walios.needed')), 'fpcast', sections(m, 'walios.fpcast').join()); }
} else { console.error('usage: see the head of ld-tool.mjs'); process.exit(2); }
