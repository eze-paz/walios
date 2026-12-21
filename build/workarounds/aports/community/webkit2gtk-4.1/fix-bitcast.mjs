// node fix-bitcast.mjs in.wasm out.wasm: LLVM's "<name>_bitcast" wrappers that wasm-ld left calling the real function (same type as
// the wrapper) without passing its arguments (an invalid module: "not enough arguments on the stack") get the arguments passed on.
import fs from 'node:fs';
const d = fs.readFileSync(process.argv[2]); let p = 8;
const u = () => { let r = 0, s = 0, b; do { b = d[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; };
const leb = (n) => { const a = []; do { let b = n & 127; n = Math.floor(n / 128); if (n) b |= 128; a.push(b); } while (n); return a; };
const types = [], ft = [], secs = []; let nimp = 0; const names = new Map();
while (p < d.length) { const at = p, id = d[p++], n = u(), s = p, e = p + n; secs.push({ id, at, s, e });
  if (id === 1) for (let c = u(); c > 0; c--) { if (d[p++] !== 0x60) throw Error('type form'); const a = []; for (let k = u(); k > 0; k--) a.push(d[p++]); const r = []; for (let k = u(); k > 0; k--) r.push(d[p++]); types.push([a, r]); }
  else if (id === 2) for (let c = u(); c > 0; c--) { let q = u(); p += q; q = u(); p += q; const k = d[p++]; if (k === 0) { ft.push(u()); nimp++; } else if (k === 1) { p++; const f = d[p++]; u(); if (f & 1) u(); } else if (k === 2) { const f = d[p++]; u(); if (f & 1) u(); } else if (k === 3) p += 2; else { p++; u(); } }
  else if (id === 3) for (let c = u(); c > 0; c--) ft.push(u());
  else if (id === 0) { const l = u(); if (d.subarray(p, p + l).toString() === 'name') { p += l; while (p < e) { const sid = d[p++], sn = u(), se = p + sn; if (sid === 1) for (let c = u(); c > 0; c--) { const i = u(), l2 = u(); if (l2 > 8 && d.subarray(p + l2 - 8, p + l2).toString() === '_bitcast') names.set(i, d.subarray(p, p + l2).toString()); p += l2; } p = se; } } }
  p = e; }
const code = secs.find((x) => x.id === 10); p = code.s; const nf = u(), first = p, parts = []; let from = p, fixed = 0;
for (let i = 0; i < nf; i++) { const at = p, sz = u(), b = p, e = p + sz; p = e; if (!names.has(nimp + i) || d[b] !== 0 || d[b + 1] !== 0x10 || d[e - 1] !== 0x0b) continue;
  p = b + 2; const f = u(), end = p; p = e; const me = types[ft[nimp + i]], to = types[ft[f]];
  if (end !== e - 1 || !me[0].length || JSON.stringify(me) !== JSON.stringify(to)) continue;
  const body = [0, ...me[0].flatMap((_, k) => [0x20, ...leb(k)]), 0x10, ...leb(f), 0x0b];
  parts.push(d.subarray(from, at), Buffer.from([...leb(body.length), ...body])); from = e; fixed++; console.log('arguments passed on: ' + names.get(nimp + i).slice(0, 100)); }
parts.push(d.subarray(from, code.e));
const body = Buffer.concat([d.subarray(code.s, first), ...parts]);
const out = Buffer.concat([d.subarray(0, code.at), Buffer.from([10, ...leb(body.length)]), body, d.subarray(code.e)]);
new WebAssembly.Module(out); console.log(fixed + ' wrappers fixed, valid, ' + out.length + ' bytes'); fs.writeFileSync(process.argv[3], out);
