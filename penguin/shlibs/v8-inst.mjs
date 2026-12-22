import '../queue.mjs';
// What one worker's set of shared libraries costs V8 (Node on the Mac, same engine as Chromium): compile the libraries one
// desktop program loads (needed list, breadth first) and instantiate them 1, 2 and 3 times with stand-in imports, measuring
// the heap and RSS after each step (with a GC). Also: does compiling the same bytes twice cost twice?
// node shlibs/v8-inst.mjs [program]   (default usr/bin/xfwm4; the libraries and programs from bin/shlibs/*.tar.gz)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
if (!process.argv.includes('--child')) {
  const d = 'tmp-v8inst'; fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d);
  for (const f of fs.readdirSync('bin/shlibs').filter((f) => f.endsWith('.tar.gz'))) execFileSync('tar', ['-xzf', 'bin/shlibs/' + f, '-C', d]);
  try { process.stdout.write(execFileSync(process.execPath, ['--expose-gc', '--experimental-wasm-type-reflection', new URL(import.meta.url).pathname, '--child', d, process.argv[2] || 'usr/bin/xfwm4'], { encoding: 'utf8', maxBuffer: 1 << 26 })); }
  finally { fs.rmSync(d, { recursive: true, force: true }); }
  process.exit(0);
}
const { parse } = await import('../ld-parse.js'), { toBlock } = await import('../to-block.js');
const [, , , d, prog] = process.argv, mu = () => { gc(); gc(); return process.memoryUsage(); };
const lib = (n) => [d + '/usr/lib/' + n, d + '/usr/lib/' + n.replace(/\.so\..*$/, '.so')].find((p) => fs.existsSync(p));
const order = [], seen = new Set(), q = [...parse(fs.readFileSync(d + '/' + prog)).dl.needed];
while (q.length) { const n = q.shift(); if (seen.has(n)) continue; seen.add(n); const p = lib(n); if (!p) continue; const info = parse(fs.readFileSync(p)); order.push([p, info]); q.push(...info.dl.needed); }
const m0 = mu();
const mods = order.map(([p, info]) => { let b = fs.readFileSync(p); if (!info.block) b = toBlock(b); return [p, new WebAssembly.Module(b), info]; });
// what ld-link binds: every function import of every library, fetched from the library that defines it
const defs = new Map(); for (const [, m, info] of mods) for (const [n, e] of info.exports) if (e.kind === 'function' && !defs.has(n)) defs.set(n, [m, e]);
const wanted = new Set(); for (const [, , info] of mods) for (const x of info.imports) if (x.module === 'env' && x.kind === 'function' && defs.has(x.name)) wanted.add(x.name);
const m1 = mu();
const exportsN = mods.reduce((a, [, m]) => a + WebAssembly.Module.exports(m).filter((e) => e.kind === 'function').length, 0), tableN = mods.reduce((a, [, , i]) => a + i.dl.table, 0);
const mems = new Map(), memOf = (t) => { const k = t.minimum + ':' + t.maximum; if (!mems.has(k)) mems.set(k, new WebAssembly.Memory({ initial: t.minimum, maximum: t.maximum, shared: !!t.shared })); return mems.get(k); };
const keep = []; let per = null; const instOf = new Map();
function set(touch = true) {
  const table = new WebAssembly.Table({ element: 'anyfunc', initial: tableN + 16 }); let tb = 1;
  for (const [, m, info] of mods) { const imp = {};
    for (const i of WebAssembly.Module.imports(m)) { const t = i.type || {}; let v;
      if (i.kind === 'function') v = () => 0; else if (i.kind === 'memory') v = memOf(t); else if (i.kind === 'table') v = table;
      else if (i.kind === 'global') v = new WebAssembly.Global({ value: t.value || 'i32', mutable: !!t.mutable }, i.name === '__table_base' ? tb : 0);
      else if (i.kind === 'tag') v = new WebAssembly.Tag({ parameters: t.parameters || ['i32'] });
      (imp[i.module] ||= {})[i.name] = v; }
    tb += info.dl.table; void 0; const h0 = per ? mu().heapUsed : 0; const inst = new WebAssembly.Instance(m, imp); if (per) per.push([m, info, mu().heapUsed - h0]); keep.push(inst); instOf.set(m, inst); }
  if (touch) for (const n of wanted) { const [m, e] = defs.get(n), i = instOf.get(m); keep.push(i.exports[n]); }   // ld-link looks every export up
}
const row = (s, a, b) => console.log(s.padEnd(34) + ' rss ' + String(b.rss - a.rss).padStart(11) + '  heap ' + String(b.heapUsed - a.heapUsed).padStart(11) + '  external ' + String(b.external - a.external).padStart(11));
console.log('bound functions ' + wanted.size); console.log(prog + ': ' + mods.length + ' libraries, ' + mods.reduce((a, [p]) => a + fs.statSync(p).size, 0) + ' bytes, ' + exportsN + ' exported functions, ' + tableN + ' table slots');
row('compile (once)', m0, m1);
set(false); const m1b = mu(); row('instantiate, exports not read', m1, m1b);
set(false); const m1c = mu(); row('again, exports not read', m1b, m1c);
set(); const m2 = mu(); row('instantiate set 1', m1c, m2);
set(); const m3 = mu(); row('instantiate set 2', m2, m3);
set(); const m4 = mu(); row('instantiate set 3', m3, m4);
const again = mods.map(([p, , info]) => { let b = fs.readFileSync(p); if (!info.block) b = toBlock(b); return new WebAssembly.Module(b); }); const m5 = mu(); row('compile the same bytes again', m4, m5);
per = []; set(false); const fnN = (m) => { const b = fs.readFileSync(mods.find((x) => x[1] === m)[0]); return b.length; };
for (const [m, info, h] of per.sort((x, y) => y[2] - x[2]).slice(0, 12)) { const p = mods.find((x) => x[1] === m)[0]; console.log('per library ' + p.split('/').pop().padEnd(28) + ' heap ' + String(h).padStart(10) + '  table ' + String(info.dl.table).padStart(6) + '  exports ' + String(info.exports.size).padStart(6) + '  bytes ' + fs.statSync(p).size + '  imports ' + info.imports.length); }
{ const v8 = await import('node:v8'); const sp0 = v8.getHeapSpaceStatistics(); set(); gc(); const sp1 = v8.getHeapSpaceStatistics(); for (let i = 0; i < sp0.length; i++) { const d = sp1[i].space_used_size - sp0[i].space_used_size; if (Math.abs(d) > 1e5) console.log('space ' + sp1[i].space_name + ' ' + d); }
  const snap = JSON.parse(await new Promise((r) => { let t = ''; const st = v8.getHeapSnapshot(); st.on('data', (c) => { t += c; }); st.on('end', () => r(t)); })); const f = snap.snapshot.meta.node_fields, n = f.length, ty = snap.snapshot.meta.node_types[0], N = snap.nodes, S = snap.strings, by = new Map();
  for (let i = 0; i < N.length; i += n) { const k = ty[N[i]] + ':' + S[N[i + 1]].slice(0, 40); const e = by.get(k) || [0, 0]; e[0]++; e[1] += N[i + f.indexOf('self_size')]; by.set(k, e); }
  for (const [k, [c, b]] of [...by].sort((x, y) => y[1][1] - x[1][1]).slice(0, 25)) console.log('snap ' + String(b).padStart(11) + ' ' + String(c).padStart(8) + ' ' + k); }
console.log('kept', keep.length, again.length);
