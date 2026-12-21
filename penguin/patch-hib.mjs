// Hibernation of idle tasks (hib.js, notes/hibernate.md) in host/: patch-host.mjs runs this before the worker bundle is built.
// The kernel with the hib_wait import (hib/build.sh, built on the Mac) is bin/vmlinux-hib.wasm (HIBK=<file> another), served as
// host/vmlinux-hib.wasm; it is loaded only with the option hibernate (bootMachine, or globalThis.PENGUIN_HIBERNATE). Without the option
// nothing changes: the original vmlinux.wasm, and no import is called. pg-mem-floor: on by default when that kernel is there (HIB=0: off).
import fs from 'node:fs';
const sub = (f, a, b) => { let s = fs.readFileSync(f, 'utf8'); if (s.split(a).length !== 2) throw new Error('hib anchor (' + f + ', ' + (s.split(a).length - 1) + '): ' + a); fs.writeFileSync(f, s.replace(a, () => b)); };
fs.copyFileSync('hib.js', 'host/dist/hib.js');
const K = process.env.HIBK || 'bin/vmlinux-hib.wasm'; if (fs.existsSync(K)) { fs.copyFileSync(K, 'host/vmlinux-hib.wasm'); if (process.env.HIB !== '0') sub('host/dist/hib.js', 'export const HIB_DEFAULT = false;', 'export const HIB_DEFAULT = true;'); } else console.log('patch-hib: no ' + K + ' (hibernate unavailable)');

// index.js: which kernel; the option goes to the workers in the fleet's base
const I = 'host/dist/index.js';
sub(I, 'import { createFleet } from "./fast.js";', 'import { createFleet } from "./fast.js";\nimport { hibOptions } from "./hib.js";');
sub(I, 'await platform.load_wasm(new URL("../vmlinux.wasm", import.meta.url));', 'await platform.load_wasm(new URL(hibOptions(globalThis.PENGUIN_HIBERNATE) ? "../vmlinux-hib.wasm" : "../vmlinux.wasm", import.meta.url));');
sub(I, 'const load_resources = () => (resources ??= read_resources());', 'const load_resources = () => ((resources ??= {})[!!hibOptions(globalThis.PENGUIN_HIBERNATE)] ??= read_resources());');
sub(I, 'export async function bootMachine(options) {\n', 'export async function bootMachine(options) {\n    if (options.hibernate !== undefined) globalThis.PENGUIN_HIBERNATE = options.hibernate;\n');
sub(I, '{ vmlinux, pool: options.pool, memory: wasm_memory }', '{ vmlinux, pool: options.pool, memory: wasm_memory, hib: hibOptions(globalThis.PENGUIN_HIBERNATE) }');

// fast.js (the page's side of the fleet): the workers' reports
const F = 'host/dist/fast.js';
sub(F, 'export function createFleet(spawn, base, want) {\n', 'import { hibPage } from "./hib.js";\nexport function createFleet(spawn, base, want) {\n');
sub(F, '  return { open: refill, start(init) {', '  let me; const hibMsg = hibPage(base, (init) => me.start(init));\n  return me = { open: refill, start(init) {');
sub(F, "    case 'fast_gone':", "    case 'hib': hibMsg(m, id); return true;\n    case 'fast_gone':");

// worker.js: the import
const W = 'host/dist/worker.js';
sub(W, 'import { read_wasm_memories } from "./wasm_binary.js";', 'import { read_wasm_memories } from "./wasm_binary.js";\nimport { hibWait, hibUnwound, hibRewind } from "./hib.js";');
// start_fast: a kernel thread may hibernate; a hibernated one is rewound by its same entry. After it unwound, the worker is free (retire).
sub(W, '    fast.next = null; fast.user = user; fast.ended = false;\n', '    fast.next = null; fast.user = user; fast.ended = false; fast.kthread = !init.user; fast.hibRec = null;\n');
sub(W, '    for (let next = { fn, arg }; next; next = user.take_exec()) {\n        try { instance.exports.__indirect_function_table.get(next.fn >>> 0)(next.arg); }',
  '    fast.hibWoke = init.hib || null; if (init.hib) hibRewind(instance, init.hib);\n    for (let next = { fn, arg }; next; next = user.take_exec()) {\n        if (next.fn !== fn) fast.kthread = false;\n        try { instance.exports.__indirect_function_table.get(next.fn >>> 0)(next.arg);\n            if (fast.hibRec && hibUnwound(instance)) { postMessage({ type: "hib", what: "sleep", rec: { ...fast.hibRec, fn, arg } }); fast.hibRec = null; fast.kthread = false; fast.ended = true; break; } }');
sub(W, 'function worker_imports({ vmlinux, memory }, user) {\n    return {', 'function worker_imports(m, user) { const o = worker_imports0(m, user); o.kernel.hib_wait = hibWait(m.memory, m.hib || null, postMessage, fast && m.hib ? { instance: () => user.kernel_instance(), kthread: () => fast.kthread === true, sleep: (r) => { fast.hibRec = r; }, woke() { const r = fast.hibWoke; fast.hibWoke = null; if (r) postMessage({ type: "hib", what: "woke", ms: performance.now() + performance.timeOrigin - r.tWake }); } } : null); return o; }\nfunction worker_imports0({ vmlinux, memory }, user) {\n    return {');

// wasm.js: every kernel instance (the boot one in index.js too) gets the import; a worker's own replaces it (above)
sub('host/dist/wasm.js', '        get_now_nsec: () => {', '        hib_wait: hibWait(memory, null, null),\n        get_now_nsec: () => {');
sub('host/dist/wasm.js', 'export function kernel_imports(', 'import { hibWait } from "./hib.js";\nexport function kernel_imports(');
