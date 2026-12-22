// node shlibs/check-links.mjs <dir of unpacked packages and libraries>: every program and library checked offline, as the loader
// (ld-link.js) would link them in Penguin, without booting anything. For each wasm program that needs libraries:
//   - each library of its needed list (breadth-first, as makeLinker) is found under usr/lib or lib;
//   - each function import of module env, GOT.mem and GOT.func of the program and its libraries is defined by one of them
//     (a function import also with the same signature);
//   - each env tag or global import (__c_longjmp, ...) is exported by one of them;
//   - each library compiles after to-block (the form Penguin runs).
// Prints one line per problem (sorted, each once, with the programs it hits) and a summary; exit 1 when there is a problem.
// ALLOW=sym,sym: names left unresolved on purpose (weak in the source, e.g. __lsan_enable): reported apart, not counted.
import fs from 'node:fs'; import path from 'node:path';
import { parse } from '../ld-parse.js';
import { toBlock, OPT } from '../to-block.mjs';
const root = process.argv[2]; if (!root) { console.error('usage: node shlibs/check-links.mjs <dir>'); process.exit(2); }
const allow = new Set((process.env.ALLOW || '__lsan_enable,__lsan_disable,__lsan_ignore_object,__lsan_register_root_region,__lsan_unregister_root_region,__lsan_do_leak_check,__lsan_do_recoverable_leak_check').split(','));
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f, out); else if (e.isFile()) out.push(f); } return out; };
const isWasm = (f) => { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.equals(Buffer.from([0, 0x61, 0x73, 0x6d])); };
const files = walk(root).filter((f) => !fs.lstatSync(f).isSymbolicLink() && fs.statSync(f).size > 8 && isWasm(f));
const libDirs = ['usr/lib', 'lib', 'usr/local/lib'].map((d) => path.join(root, d));
const info = new Map(), getInfo = (f) => { if (!info.has(f)) { try { info.set(f, parse(fs.readFileSync(f))); } catch (e) { info.set(f, { error: e.message }); } } return info.get(f); };
const findLib = (n) => { for (const d of libDirs) { const f = path.join(d, n); if (fs.existsSync(f)) return fs.realpathSync(f); } return null; };
const sig = (s) => s ? s[0].join(',') + '>' + s[1].join(',') : '?';
const problems = new Map(), weak = new Map(), add = (m, k, who) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(who); };
const compiled = new Map(), compiles = (f) => { if (!compiled.has(f)) { let r = null; try { new WebAssembly.Module(toBlock(fs.readFileSync(f), OPT)); } catch (e) { r = e.message.slice(0, 160); } compiled.set(f, r); } return compiled.get(f); };
// names of the functions a module defines (not imports), from its name section
function definedNames(f) { const b = fs.readFileSync(f); let o = 8, nimp = 0; const out = [];
  const u = () => { let r = 0, h = 0, x; do { x = b[o++]; r += (x & 127) * 2 ** h; h += 7; } while (x & 128); return r; }, skipName = () => { const l = u(); o += l; };
  while (o < b.length) { const id = b[o++], n = u(), end = o + n;
    if (id === 2) { for (let c = u(); c-- > 0;) { skipName(); skipName(); const k = b[o++]; if (k === 0) { u(); nimp++; } else if (k === 1) { o++; const fl = b[o++]; u(); if (fl & 1) u(); } else if (k === 2) { const fl = b[o++]; u(); if (fl & 1) u(); } else if (k === 3) o += 2; else if (k === 4) { o++; u(); } } }
    else if (id === 0) { const ln = u(), nm = b.toString('latin1', o, o + ln); o += ln;
      if (nm === 'name') while (o < end) { const k = b[o++], sz = u(), e2 = o + sz; if (k === 1) for (let c = u(); c-- > 0;) { const i = u(), l2 = u(); if (i >= nimp) out.push(b.toString('utf8', o, o + l2)); o += l2; } o = e2; } }
    o = end; }
  return out; }
// copies a program and a library each carry of the same internal helper, without shared state: accepted (xfconf-query and libxfconf-0 both
// link xfconf's private common code)
const SAME = new RegExp(process.env.SAME || '^_xfconf_(gtype_from_string|gvalue_from_string|string_from_gvalue)$');
let progs = 0, statics = 0; const dups = new Map();
for (const f of files) {
  if (/\.so(\.|$)/.test(f)) continue;
  const p = getInfo(f), rel = path.relative(root, f).replace(/\\/g, '/');
  if (p.error) { add(problems, 'unreadable program: ' + p.error, rel); continue; }
  if (!p.dl.needed.length) { statics++; continue; }
  progs++;
  // the libraries, breadth-first
  const libs = [], seen = new Set(), queue = [...p.dl.needed];
  while (queue.length) { const n = queue.shift(); if (seen.has(n)) continue; seen.add(n); const lf = findLib(n); if (!lf) { add(problems, 'missing library ' + n, rel); continue; }
    const li = getInfo(lf); if (li.error) { add(problems, 'unreadable library ' + n + ': ' + li.error, rel); continue; } libs.push([n, lf, li]); queue.push(...li.dl.needed); }
  // what the program and its libraries define
  const fn = new Map(), glob = new Set(), tags = new Set();
  for (const [, x] of [['', p], ...libs.map(([n, , li]) => [n, li])]) for (const [name, e] of x.exports) { if (e.kind === 'function') { if (!fn.has(name)) fn.set(name, e.sig); } else if (e.kind === 'global') glob.add(name); else if (e.kind === 'tag') tags.add(name); }
  // a function two libraries define: the first in load order wins (cairo-trace's FT_New_Face won over FreeType's): by pair of libraries
  const by = new Map(); for (const [n, , li] of libs) for (const [name, e] of li.exports) if (e.kind === 'function' && !/^(__wasm_|__dso_handle$|__post_instantiate$|_initialize$|__cxx_global|__clang_|__wali_ld|__[a-z]+(ti|tf|di|si|sf|df|xf)[23]?$)/.test(name)) { if (!by.has(name)) by.set(name, []); by.get(name).push(n); }
  // a function the program defines and a library defines too: the program's wins for every library (cairo-trace linked into the
  // program shadowed libcairo's cairo_save). The program exports its libc for the libraries; a library defining a libc name is the same case
  // (exported or not: a copy inside the program is what the program's own code calls; the name section has them)
  for (const name of new Set([...[...p.exports].filter(([, e]) => e.kind === 'function').map(([n]) => n), ...definedNames(f)])) if (by.has(name) && !/^(__wasm_|_start$|__main_void$|main$|__[a-z]+(ti|tf|di|si|sf|df|xf)[23]?$)/.test(name) && !SAME.test(name)) add(problems, 'the program and ' + by.get(name).join(', ') + ' define ' + name, rel);
  for (const [name, ls] of by) if (ls.length > 1) { const k = ls.join(' before '); if (!dups.has(k)) dups.set(k, new Set()); dups.get(k).add(name); }
  for (const [who, x] of [[null, p], ...libs.map(([n, , li]) => [n, li])]) {
    const tag = (s) => (who ? s + ' (needed by ' + who + ')' : s + ' (in the program)');
    for (const im of x.funcImports) if (im.module === 'env' && !(who === null && /^(_Unwind_|__wali_)/.test(im.name))) { const d = fn.get(im.name);   // the program's __wali_* / _Unwind_*: the host's (ld-link.js mainFns)
      if (!d) add(allow.has(im.name) ? weak : problems, tag('unresolved function ' + im.name), rel);
      else if (sig(d) !== sig(im.sig) && !x.fpcast) add(problems, tag('signature of ' + im.name + ': wants ' + sig(im.sig) + ', defined ' + sig(d)), rel); }
    for (const im of x.imports) {
      if (im.module === 'env' && (im.kind === 'tag' && !tags.has(im.name) || im.kind === 'global' && !/^__(stack_pointer|memory_base|table_base|tls_base|libc_base)$/.test(im.name) && !glob.has(im.name))) add(problems, tag('unresolved ' + im.kind + ' ' + im.name), rel);
      if (im.module === 'GOT.mem' && !glob.has(im.name) && !fn.has(im.name)) add(allow.has(im.name) ? weak : problems, tag('unresolved data ' + im.name), rel);
      if (im.module === 'GOT.func' && !fn.has(im.name)) add(allow.has(im.name) ? weak : problems, tag('unresolved function address ' + im.name), rel);
    }
  }
  for (const [n, lf] of libs) { const e = compiles(lf); if (e) add(problems, 'library ' + n + ' does not compile after to-block: ' + e, rel); }
  if (p.fpcast) for (const [n, , li] of libs) if (li.fpcast !== p.fpcast) add(problems, 'fpcast mix: ' + n + ' ' + li.fpcast + ', program ' + p.fpcast, rel);
}
const show = (m) => [...m].sort().map(([k, s]) => '  ' + k + '  [' + s.size + ': ' + [...s].map((x) => path.basename(x)).slice(0, 6).join(' ') + (s.size > 6 ? ' ...' : '') + ']');
console.log('programs with libraries: ' + progs + ', static programs: ' + statics + ', libraries compiled: ' + compiled.size);
if (weak.size) { console.log('left unresolved on purpose (ALLOW): ' + weak.size); for (const l of show(weak)) console.log(l); }
console.log('functions defined by more than one library (the first wins; check each is meant): ' + dups.size + ' pairs'); for (const [k, v] of [...dups].sort((a, b) => b[1].size - a[1].size)) console.log('  ' + k + ': ' + v.size + ' (' + [...v].slice(0, 5).join(' ') + (v.size > 5 ? ' ...' : '') + ')');
console.log('problems: ' + problems.size); for (const l of show(problems)) console.log(l);
process.exit(problems.size ? 1 : 0);
