// Build-side helpers for shared libraries (used on Actions by build-test.sh and build-desktop.sh; plain node, no deps).
//   node ld-tool.mjs wants <closure.txt> <out.rsp> <lib.so>...   what the libraries import that none of them defines and the libc can
//        give (closure.txt: build/os/libc-closure.js): the program link's response file (-u X / --export-if-defined=X per symbol)
//   node ld-tool.mjs needed <file.wasm> <soname>...              adds the custom section walios.needed (sonames, one per line), which
//        Penguin's ld-link.js reads besides dylink.0's own needed list
//   node ld-tool.mjs fpcast <file.wasm> <N>                      adds walios.fpcast = N (the module went through wasm-opt --fpcast-emu
//        with max-func-params N): every table entry then has the type (i64 x N) -> i64, and the loader puts thunks of that type in the table
//   node ld-tool.mjs ldinfo <main.wasm>                          adds walios.ld (ld-parse.js ldInfo): the program's import and export
//        signatures, its needed list and fpcast, which the loader cannot read from a compiled module. Run it last, after wasm-opt.
//   node ld-tool.mjs info <file.wasm>...                         imports and exports by kind, sizes, needed list
import fs from 'node:fs'; import { ldInfo } from '../ld-parse.js';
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
  const b = fs.readFileSync(a[0]); fs.appendFileSync(a[0], custom('walios.ld', [...Buffer.from(ldInfo(new Uint8Array(b)))]));
} else if (cmd === 'info') {
  for (const f of a) { const m = mod(f), c = {}; for (const i of WebAssembly.Module.imports(m)) { const k = i.module + ':' + i.kind; c[k] = (c[k] || 0) + 1; }
    const e = {}; for (const x of WebAssembly.Module.exports(m)) e[x.kind] = (e[x.kind] || 0) + 1;
    console.log(f, fs.statSync(f).size, 'bytes; imports', JSON.stringify(c), 'exports', JSON.stringify(e), 'dylink', WebAssembly.Module.customSections(m, 'dylink.0').length, 'needed', JSON.stringify(sections(m, 'walios.needed')), 'fpcast', sections(m, 'walios.fpcast').join()); }
} else { console.error('usage: see the head of ld-tool.mjs'); process.exit(2); }
