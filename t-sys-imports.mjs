// node t-sys-imports.mjs survey.json     or     node t-sys-imports.mjs bin/pkg/*/*.wasm
// Compares what programs import with what wali-adapter.js answers and with what this kernel was built with. survey.json: {program: {imps: ["module.name:params>result"]}}.
// Prints every import without an answer, and every answered system call that this kernel itself says ENOSYS to, with the number of programs.
import fs from 'node:fs'; import { globSync } from 'node:fs'; import { makeWali, numbers, absent } from './host/dist/wali-adapter.js';
const files = process.argv.slice(2), by = new Map(), add = (n, p) => { if (!by.has(n)) by.set(n, new Set()); by.get(n).add(p); };
if (/\.json$/.test(files[0])) for (const [p, v] of Object.entries(JSON.parse(fs.readFileSync(files[0])))) for (const i of v.imps) add(i.split(':')[0], p);
else for (const f of files) for (const i of WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(f)))) if (i.kind === 'function') add(i.module + '.' + i.name, f);
const programs = new Set([...by.values()].flatMap((s) => [...s])).size, names = [...by.keys()].filter((n) => n !== 'env.memory');
// one module that imports everything
const U = (n) => { const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; }, str = (s) => [...U(s.length), ...new TextEncoder().encode(s)], sec = (id, b) => [id, ...U(b.length), ...b];
const mod = new WebAssembly.Module(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, ...sec(1, [1, 0x60, 0, 1, 0x7f]), ...sec(2, [...U(names.length), ...names.flatMap((n) => { const i = n.indexOf('.'); return [...str(n.slice(0, i)), ...str(n.slice(i + 1)), 0, 0]; })])]));
makeWali(mod, new WebAssembly.Memory({ initial: 1 }), () => -38).imports(new Map());
// system calls that are only a stub in the kernel: their function is the 4 bytes of sys_ni_syscall
const b = fs.readFileSync(globSync('vendor/low/static/*/vmlinux.wasm')[0]), d = new TextDecoder(), full = new Set(), stub = new Set(), fn = new Map(), size = []; let p = 8, nimp = 0; const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; }, skip = () => { const l = u(); p += l; };
while (p < b.length) { const id = b[p++], n = u(), e = p + n; if (id === 2) for (let c = u(); c > 0; c--) { skip(); skip(); const k = b[p++]; if (k === 0) { u(); nimp++; } else if (k === 2) { const f = u(); u(); if (f & 1) u(); } else if (k === 3) p += 2; else if (k === 1) { p++; const f = u(); u(); if (f & 1) u(); } else { p++; u(); } }
  if (id === 10) for (let c = u(); c > 0; c--) { const l = u(); size.push(l); p += l; } if (id === 0) { const l = u(), nm = d.decode(b.subarray(p, p + l)); p += l; if (nm === 'name') while (p < e) { const sid = b[p++], se = u() + p; if (sid === 1) for (let c = u(); c > 0; c--) { const i = u(), l = u(); fn.set(i, d.decode(b.subarray(p, p + l))); p += l; } p = se; } } p = e; }
for (const [i, n] of fn) if (n.startsWith('sys_')) (size[i - nimp] > 4 ? full : stub).add(n.slice(4));
const kname = { statfs64: 'statfs64', fadvise64: 'fadvise64_64', fcntl: 'fcntl64', sendfile: 'sendfile64', uname: 'newuname', umount2: 'umount', exit_group: 'exit_group' }, inKernel = (n) => { const k = kname[n] || n.replace(/64$/, ''); return full.has(k) || full.has(n); };
const un = globalThis.__waliStats.unknown, row = (n) => `  ${n} (${by.get(n).size}: ${[...by.get(n)].slice(0, 6).join(' ')})`;
console.log(`${programs} programs import ${names.length} different functions; ${names.length - un.size} of them have an answer in the adapter.`);
console.log(`No answer (${un.size}):`); for (const n of un) console.log(row(n));
const t = names.filter((n) => n.startsWith('wali.SYS_') && numbers[n.slice(9)] !== undefined && !inKernel(n.slice(9))); console.log(`Passed on, but this kernel is built without them (${t.length}):`); for (const n of t) console.log(row(n));
console.log('Do not exist on this kind of machine: ' + names.filter((n) => absent.has(n.slice(9))).map((n) => n.slice(9)).join(' '));
