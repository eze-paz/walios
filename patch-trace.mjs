// TRACE=1: a timeline shared by every worker, to see where a program start spends its time. trace.mjs reads it.
// Each event is [time, worker, code, value] in one shared buffer, so events of different workers are in true order.
import fs from 'node:fs';
export const CODES = ['', 'sys>', 'sys<', 'spawn_worker>', 'spawn_worker<', 'page', 'message', 'context', 'kernel inst', 'program inst', 'reported', 'enter', 'compile>', 'write>', 'write<', 'end>', 'end<', 'handoff>', 'go', 'halt', 'unwind>', 'unwind<', 'rewind>', 'rewind<', 'call', 'prepare>', 'prepare<', 'ready', 'grow>', 'grow<', 'program file'];
const C = (n) => { const i = CODES.indexOf(n); if (i < 0) throw new Error(n); return i; };
if (process.env.TRACE && process.argv[1].endsWith('patch-host.mjs')) {
  const edit = (f, list) => { let s = fs.readFileSync(f, 'utf8'); for (const [a, b, opt] of list) { if (s.split(a).length !== 2) { if (opt) continue; throw new Error('trace anchor (' + (s.split(a).length - 1) + ') in ' + f + ': ' + a); } s = s.replace(a, () => b); } fs.writeFileSync(f, s); };
  const X = `const __now = () => performance.now() + performance.timeOrigin; let __tb = null, __tc = null, __me = Math.random() * 1e6 | 0, __early = [];
globalThis.__trace = (sab) => { if (!sab || __tb) return; __tc = new Int32Array(sab, 0, 2); __tb = new Float64Array(sab, 16); for (const e of __early) globalThis.__T(...e); __early = null; };
globalThis.__T = (c, v = 0, t = __now()) => { if (!__tb) { if (__early) __early.push([c, v, t]); return; } const i = Atomics.add(__tc, 0, 1) * 4; if (i + 4 > __tb.length) return; __tb[i] = t; __tb[i + 1] = __me; __tb[i + 2] = c; __tb[i + 3] = v; };
`;
  fs.writeFileSync('host/dist/trace-in.js', X);
  edit('host/dist/worker.js', [
    ['import { listen_endpoint, post_endpoint } from "./endpoint.js";', 'import "./trace-in.js";\nimport { listen_endpoint, post_endpoint } from "./endpoint.js";'],
    ['function start(init) {', `function start(init) {\n    __trace(init.trace); if (!init.fleet) __T(${C('message')});`],
    ['function start_fast(init) {', `function start_fast(init) { __T(${C('message')});`, 1],
    ['function setup_fast(m) {', 'function setup_fast(m) { __trace(m.trace);', 1],
    ['        user.adopt(context, program);', `        __T(${C('context')}); user.adopt(context, program);`, 1],
    ['    if (spawn_wait !== null) report_spawn(memory, spawn_wait, 1, instance);\n    for (let next = { fn, arg }; next; next = user.take_exec()) {', `    __T(${C('program inst')}); if (spawn_wait !== null) report_spawn(memory, spawn_wait, 1, instance); __T(${C('reported')});\n    for (let next = { fn, arg }; next; next = user.take_exec()) { __T(${C('enter')});`, 1],
    ['function retire() {', `function retire() { __T(${C('halt')});`, 1],
    ['    prepare_fast(); fast.crew.ready(!!fast.spare);', `    prepare_fast(); fast.crew.ready(!!fast.spare); __T(${C('ready')});`, 1],
    ['            exec_prepare() {', `            exec_prepare() { __T(${C('prepare>')});`, 1],
    ['            exec_instantiate() {', `            exec_instantiate() { __T(${C('prepare<')});`, 1],
    ['    let instance;\n    try {\n        instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));', `    let instance;\n    __T(${C('context')});\n    try {\n        instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));\n        __T(${C('kernel inst')});`, 1],
    ['        user.prepare();', `        user.prepare(); __T(${C('program inst')});`, 1],
    ['        report_spawn(memory, spawn_wait, 1, instance);', `        { report_spawn(memory, spawn_wait, 1, instance); __T(${C('reported')}); }`, 1],
    ['        instance.exports.__indirect_function_table.get(fn >>> 0)(arg);', `        __T(${C('enter')}); instance.exports.__indirect_function_table.get(fn >>> 0)(arg);`, 1],
    ['            compile_begin(size) {', `            compile_begin(size) { __T(${C('compile>')});`, 1],
    ['            compile_write(buf, offset, size) {', `            compile_write(...a) { __T(${C('write>')}); const r = this_write(...a); __T(${C('write<')}); return r; },\n            compile_write0(buf, offset, size) {`, 1],
    ['            compile_end(maximum_memory_pages) {', `            compile_end(m) { __T(${C('end>')}); const r = this_end(m); __T(${C('end<')}); return r; },\n            compile_end0(maximum_memory_pages) {`, 1],
    ['            exec_handoff() {', `            exec_handoff() { __T(${C('handoff>')});`, 1],
    ['            call() {', `            call() { __T(${C('call')});`, 1],
    ['            worker_exit() {\n                leave();', `            worker_exit() { __T(${C('halt')});\n                leave();`, 1],
    ['            spawn_worker(fn, arg, name, user_memory, context, spawn_wait) {', `            spawn_worker(...a) { __T(${C('spawn_worker>')}, a[3]); const r = spawn_worker0(...a); __T(${C('spawn_worker<')}); return r; },\n            spawn_worker0(fn, arg, name, user_memory, context, spawn_wait) {`, 1],
    ['                    vmlinux,\n                    pool: poolRaw,', '                    vmlinux, trace: init.trace,\n                    pool: poolRaw,', 1],
  ]);
  let s = fs.readFileSync('host/dist/worker.js', 'utf8');   // the wrapped methods live in object literals: give them names
  if (s.includes('compile_write0(')) s = s.replace('    return {\n        get context() {', '    const api = {\n        get context() {').replace('this_write(...a)', 'api.imports.compile_write0(...a)').replace('this_end(m)', 'api.imports.compile_end0(m)').replace(/\n    \};\n\}\n\/\*\*\n \* Moves the user context/, (x) => x.replace('    };\n}', '    };\n    return api;\n}'));
  if (s.includes('spawn_worker0(fn')) { const i = s.indexOf('            spawn_worker0(fn'), j = s.indexOf('\n            },\n', i) + 15; const fnText = s.slice(i, j); s = s.slice(0, i) + s.slice(j); s = s.replace('function worker_imports({ vmlinux, memory }, user) {', (x) => x.replace('{ vmlinux, memory }', 'init') + '\n    const { vmlinux, memory } = init;\n    const spawn_worker0 = function' + fnText.trim().replace('spawn_worker0', '').replace(/,$/, '') + ';'); }
  fs.writeFileSync('host/dist/worker.js', s);
  edit('host/dist/wali-adapter.js', [
    ["export function makeWali(module, memory, K0, blk, dlFrom) {", `export function makeWali(module, memory, K00, blk, dlFrom) {\n  const K0 = (n, a, b, c, d, e, f) => { __T(${C('sys>')}, n); const r = K00(n, a, b, c, d, e, f); __T(${C('sys<')}, n); return r; };`],
    ["e.asyncify_start_unwind(abuf + 16); state = 'unwinding'; return 0;", `__T(${C('unwind>')}); e.asyncify_start_unwind(abuf + 16); state = 'unwinding'; return 0;`],
    ["inst.exports.asyncify_stop_unwind();", `inst.exports.asyncify_stop_unwind(); __T(${C('unwind<')});`],
    ["if (state === 'rewinding') { inst.exports.asyncify_stop_rewind();", `if (state === 'rewinding') { inst.exports.asyncify_stop_rewind(); __T(${C('rewind<')});`],
    ['  const growBy = (n) => { if (blk) { const r = blk.grow(n);', `  const growBy = (n) => { if (blk) { __T(${C('grow>')}, n); const r = blk.grow(n); __T(${C('grow<')});`],
    ["function forkChild(at) {", `function forkChild(at) { __T(${C('rewind>')});`],
  ]);
  edit('host/dist/warm-worker.js', [["import { Block, Pool } from './pool.js';", "import './trace-in.js'; import { Block, Pool } from './pool.js';"]]);
  edit('host/dist/index.js', [
    ['import { generate_devicetree } from "./devicetree.js";', 'import "./trace-in.js";\nimport { generate_devicetree } from "./devicetree.js";\nexport const traceBuf = new SharedArrayBuffer(16 + 8 * 4 * 2000000); __trace(traceBuf);'],
    ['                vmlinux,\n                pool: options.pool,', '                vmlinux, trace: traceBuf,\n                pool: options.pool,'],
    ['pool: options.pool, memory: wasm_memory }, globalThis', 'pool: options.pool, memory: wasm_memory, trace: traceBuf }, globalThis', 1],
    ['                        case "spawn_worker":', `                        case "spawn_worker": __T(${C('page')});`],
  ]);
}
// BOOTLOG=1: the page logs when each step of booting is done (run-chrome's VERBOSE=1 shows it); `dmesg` in the script has Linux's own times.
if (process.env.BOOTLOG && process.argv[1].endsWith('patch-host.mjs')) {
  let s = fs.readFileSync('host/dist/index.js', 'utf8'); const at = (a, b) => { if (s.split(a).length !== 2) throw new Error('boot anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
  const L = (n) => `console.log('BOOT ${n} ' + Math.round(performance.now()));`;
  at('        const { sections, vmlinux, initramfs, memory: memory_type } = await load_resources();', `        ${L('bootMachine called')}\n        const { sections, vmlinux, initramfs, memory: memory_type } = await load_resources(); ${L('kernel fetched and compiled')}`);
  at('        devicetree.chosen.sections = sections;', `        ${L('init files copied in')}\n        devicetree.chosen.sections = sections;`);
  at('        instance.exports.boot();', `        ${L('kernel instance')}\n        instance.exports.boot(); ${L('boot() returned')}`);
  fs.writeFileSync('host/dist/index.js', s);
}
