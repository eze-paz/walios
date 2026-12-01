// Which internalBinding members node's lib/ uses that walios-node's bindings do not provide.
// Static: every `const {a, b: c} = internalBinding('x')` and `internalBinding('x').y` in lib/,
// checked against makeBindings(). Prints per binding the missing members and how many lib
// files use each -- the to-do list for "full node", ranked.
//   node binding-audit.mjs [--all]
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
const require = createRequire(import.meta.url);
const here = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const LIB = join(here, 'lib');
const { makeBindings } = require(join(here, 'bindings.js'));
const { Vfs } = require(join(here, 'vfs.js'));

const uses = new Map();   // binding -> member -> Set(files)
const add = (b, m, f) => { if (!uses.has(b)) uses.set(b, new Map()); const u = uses.get(b); if (!u.has(m)) u.set(m, new Set()); u.get(m).add(f); };
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.js')) continue;
    const src = readFileSync(p, 'utf8'), f = relative(LIB, p).replace(/\\/g, '/');
    for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*internalBinding\(\s*'([\w]+)'\s*\)/g)) {
      for (const part of m[1].split(',')) { const k = part.trim().split(/[:\s=]/)[0]; if (k && k !== '...' && /^\w+$/.test(k)) add(m[2], k, f); }
    }
    for (const m of src.matchAll(/internalBinding\(\s*'([\w]+)'\s*\)\s*\.\s*(\w+)/g)) add(m[1], m[2], f);
    // const binding = internalBinding('x'); ... binding.y
    for (const m of src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*internalBinding\(\s*'([\w]+)'\s*\)\s*;/g)) {
      const v = m[1], b = m[2];
      for (const n of src.matchAll(new RegExp('\\b' + v + '\\.(\\w+)', 'g'))) add(b, n[1], f);
      add(b, '<whole>', f);
    }
  }
})(LIB);

const trace = { bindings: new Set(), stubbed: new Set(), used: new Set(), missing: new Set(), loaded: [], stderr: [] };
const B = makeBindings(new Vfs(), trace, {});
const get = (name) => { try { return typeof B === 'function' ? B(name) : B[name]; } catch (e) { return undefined; } };

const rows = [];
for (const [b, members] of uses) {
  const obj = get(b);
  if (trace.stubbed.has(b)) { rows.push([b, '(STUB: no real binding; ' + [...members.keys()].filter((k) => k !== '<whole>').join(' ') + ')', 99]); continue; }
  if (!obj) { rows.push([b, '(whole binding missing)', [...members.values()].reduce((n, s) => n + s.size, 0)]); continue; }
  for (const [m, files] of members) {
    if (m === '<whole>') continue;
    let has = false;
    try { has = m in obj; } catch (_) {}
    if (!has) rows.push([b, m, files.size]);
  }
}
rows.sort((a, b) => b[2] - a[2]);
const byBinding = new Map();
for (const [b, m, n] of rows) { if (!byBinding.has(b)) byBinding.set(b, []); byBinding.get(b).push(m + (n > 1 ? '(' + n + ')' : '')); }
console.log('bindings used by lib/:', uses.size, ' missing members:', rows.length);
for (const [b, ms] of [...byBinding].sort((x, y) => y[1].length - x[1].length)) console.log(b + ': ' + ms.join(' '));
