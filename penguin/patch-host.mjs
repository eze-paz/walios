// Makes host/ = the published low.land kernel package with walios programs accepted: copies it
// and edits dist/worker.js in five places. The kernel (vmlinux.wasm) is untouched.
import fs from 'node:fs'; import { WALIOS } from './walios-dir.mjs';
const src = 'vendor/low/static/' + fs.readdirSync('vendor/low/static')[0];
fs.rmSync('host', { recursive: true, force: true }); fs.cpSync(src, 'host', { recursive: true });
fs.writeFileSync('host/package.json', '{"type":"module"}'); fs.copyFileSync('wali-adapter.js', 'host/dist/wali-adapter.js'); fs.copyFileSync('wasi.js', 'host/dist/wasi.js');
for (const f of fs.readdirSync('.')) if (/^(net|x11|ld)-.*\.js$/.test(f)) fs.copyFileSync(f, 'host/dist/' + f);
for (const f of fs.readdirSync('host', { recursive: true })) if (/\.js$/.test(f)) { const p = 'host/' + f, s = fs.readFileSync(p, 'utf8'); if (s.includes('"@lowland/bytes"')) fs.writeFileSync(p, s.replaceAll('"@lowland/bytes"', JSON.stringify(f.split(/[\\/]/).slice(1).map(() => '..').join('/') + '/bytes/index.js'))); }
let s = fs.readFileSync('host/dist/worker.js', 'utf8');
const sub = (a, b) => { if (s.split(a).length !== 2) throw new Error('anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
sub('import { read_wasm_memories } from "./wasm_binary.js";', 'import { read_wasm_memories } from "./wasm_binary.js";\nimport { FORK_ENTRY, THREAD_ENTRY, VFORK_ENTRY, importMemory, exportTable, isWali, makeWali } from "./wali-adapter.js";\nconst waliSigs = new WeakMap(), waliOf = new WeakMap();');
sub('const bytes = pending_module_bytes;', 'let bytes = pending_module_bytes;');
sub('const memories = read_wasm_memories(bytes);', 'let memories = read_wasm_memories(bytes);\n                if (memories.definitions.length === 1 && memories.imports.length === 0) { bytes = importMemory(bytes); memories = read_wasm_memories(bytes); }\n                bytes = exportTable(bytes);');
sub('if (!user_module_imports_supported(module, bytes, memory_import.type.address)) {', 'if (!isWali(module) && !user_module_imports_supported(module, bytes, memory_import.type.address)) {');
sub('created = new WebAssembly.Instance(context.module, {', `if (isWali(context.module)) {
            const w = makeWali(context.module, context.memory, kernel_instance.exports.syscall);
            created = new WebAssembly.Instance(context.module, w.imports(typesOf(context.module)));
            w.attach(created); waliOf.set(created, w);
            w.copySiginfo = (to) => kernel_instance.exports.copy_siginfo(to);
            return created;
        }
        created = new WebAssembly.Instance(context.module, {`);
sub('const { _start } = instance.exports;', 'if (waliOf.has(instance)) { waliOf.get(instance).run(); return; }\n        const { _start } = instance.exports;');
sub('call_entry = () => {', 'call_entry = () => {\n                    if (waliOf.has(instance) && (fn >>> 0) === FORK_ENTRY) { waliOf.get(instance).forkChild(arg); return; }\n                    if (waliOf.has(instance) && (fn >>> 0) === THREAD_ENTRY) { waliOf.get(instance).threadChild(arg); return; }\n                    if (waliOf.has(instance) && (fn >>> 0) === VFORK_ENTRY) { waliOf.get(instance).vforkChild(arg); return; }');
sub('        get context() {\n            return context;\n        },', '        get context() {\n            return context;\n        },\n        dlState(fork) {\n            return waliOf.get(instance)?.dlState(fork);\n        },');
s = s.replace('const f = user_function(fn, 1);\n                    return run_handler(() => f(sig))', 'const w = waliOf.get(instance);\n                    const f = w ? instance.exports.__indirect_function_table.get(w.handlerOf(fn)) : user_function(fn, 1);\n                    return run_handler(() => (w ? w.callHandler(f, sig) : f(sig)))');
s = s.replace('const f = user_function(trampoline, 2, "Invalid siginfo trampoline");', 'const w = waliOf.get(instance);\n                        if (w) { const h = instance.exports.__indirect_function_table.get(w.handlerOf(fn)); return run_handler(() => w.callHandler(h, sig, w.copySiginfo)) ? 0 : WASM_HANDLER_ESCAPED; }\n                        const f = user_function(trampoline, 2, "Invalid siginfo trampoline");');
if (s.split('w.callHandler').length !== 3) throw new Error('signal anchors');
// Import types: JS cannot read them from a Module, so each module carries its own table.
s += `
function typesOf(module) {
    let t = waliSigs.get(module); if (t) return t;
    t = new Map(); for (const i of WebAssembly.Module.imports(module)) if (i.kind === "function") {
        const i32 = i.module !== "wali" || !i.name.startsWith("SYS_") || i.name === "SYS_posix_spawn";
        t.set(i.module + "\\0" + i.name, i32 ? "->i32" : "->i64"); }
    waliSigs.set(module, t); return t;
}
`;
// node (wali-adapter.js serveNode): a worker made in a program's worker, which never returns to its event loop, never starts. So the
// machine's thread makes node's worker: the program asks with {type: 'penguin_node'} on its own channel to the machine (machine-worker.js).
sub('const postMessage = (message, transfer) => post_endpoint(endpoint, message, transfer);', 'const postMessage = (message, transfer) => post_endpoint(endpoint, message, transfer);\nglobalThis.__penguinPost = postMessage;');
fs.writeFileSync('host/dist/worker.js', s); console.log('host/ ready');
{ let x = fs.readFileSync('host/dist/index.js', 'utf8'); const a = '                        case "worker_exit": {';
  if (x.split(a).length !== 2) throw new Error('anchor (index.js): ' + a);
  x = x.replace(a, () => '                        case "penguin_node":\n                            globalThis.penguinNode?.(message);\n                            break;\n' + a); fs.writeFileSync('host/dist/index.js', x); }

{ // ctypes (libffi): walios's own host functions, taken from its source as they are
  const w = fs.readFileSync(WALIOS + '/kernel/wali-proc-worker.js', 'utf8'), i = w.indexOf('function waliFfiImports('), j = w.indexOf('\n}', i);
  if (i < 0 || j < 0) throw new Error('waliFfiImports not found'); fs.writeFileSync('host/dist/wali-ffi.js', 'export ' + w.slice(i, j + 2).replaceAll('.memory.buffer)', '.memory.buffer, exp().__at || 0)') + '\n'); }

await import('./patch-blocks.mjs');
await import('./patch-fast.mjs');
await import('./patch-trace.mjs');
await import('./patch-hib.mjs');    // hibernation of idle tasks, with the option hibernate (patch-hib.mjs)
await import('./patch-once.mjs');   // a shared library is compiled by one worker, the others wait for it (ld-once.js)
await import('./patch-caps.mjs');   // bootMachine({ kernelMB }): a ceiling for Linux's memory (patch-caps.mjs)
await import('./patch-bell.mjs');   // bootMachine({ pool }): interrupts reach a CPU that runs a program at once, not at the next 10 ms tick (irq-bell.js)

{ // node's worker_threads (wali-adapter.js serveNode): the start message of a new Linux thread carries what the creating thread set in
  // globalThis.__penguinNodeNext (node's memory, the node thread's control block); the new worker finds it in __penguinNodeThread.
  let w = fs.readFileSync('host/dist/worker.js', 'utf8');
  const put = (a, b) => { if (w.split(a).length !== 2) throw new Error('anchor (worker.js, node threads): ' + a); w = w.replace(a, () => b); };
  put('crew.send({ type: "init", fleet: true, fn, arg, user, copy: kind === UserMemory.Copy, vfork, spawn_wait });',
    'crew.send({ type: "init", fleet: true, fn, arg, user, copy: kind === UserMemory.Copy, vfork, spawn_wait, pnode: globalThis.__penguinNodeNext || undefined });');
  put('                    copy: user_memory === UserMemory.Copy,\n                    spawn_wait,\n                    exec,\n',
    '                    copy: user_memory === UserMemory.Copy,\n                    spawn_wait,\n                    exec,\n                    pnode: globalThis.__penguinNodeNext || undefined,\n');
  put('function start(init) {\n', 'function start(init) {\n    globalThis.__penguinNodeThread = init.pnode || null;\n');
  put('function start_fast(init) {\n', 'function start_fast(init) {\n    globalThis.__penguinNodeThread = init.pnode || null;\n');
  fs.writeFileSync('host/dist/worker.js', w);
}

// Process start speed: the worker's code as one file loaded from a blob (no fetches per worker),
// and POOL workers started ahead of time. Chromium and Firefox; Node keeps the original path.
import { buildSync } from './tools/node_modules/esbuild/lib/main.js';
buildSync({ entryPoints: ['host/dist/worker.js'], bundle: true, format: 'esm', outfile: 'host/dist/worker.bundle.js', logLevel: 'error' });
let p = fs.readFileSync('host/dist/platform.js', 'utf8');
const old = p.slice(p.indexOf('    spawn_worker(name, handlers) {'), p.indexOf('    worker_endpoint() {'));
p = p.replace(old, () => `    spawn_worker(name, handlers) {
        const worker = pool.pop() || fresh(); refill();
        return worker_handle(worker, () => worker.terminate(), handlers);
    },
`);
p = p.replace('const web = {', () => `const POOL = globalThis.WORKER_POOL ?? 8, pool = [];
let blobUrl = null, filling = false;
const fresh = () => new Worker(blobUrl || new URL("./worker.js", import.meta.url), { type: "module" });
const refill = () => { if (${process.env.FAST !== '0'} || filling || pool.length >= POOL) return; filling = true; setTimeout(() => { filling = false; while (pool.length < POOL) pool.push(fresh()); }, 0); };
export async function preparePool() { blobUrl = URL.createObjectURL(await (await fetch(new URL("./worker.bundle.js", import.meta.url))).blob()); for (let i = 0; i < POOL; i++) pool.push(fresh()); }
const web = {`);
fs.writeFileSync('host/dist/platform.js', p);
await import('./patch-light.mjs');   // kernel-thread workers without the code only programs need (patch-light.mjs)

if (process.env.PROFILE) {   // stage times of every process start, summed on the console by run-chrome's VERBOSE=prof
  let b = fs.readFileSync('host/dist/worker.bundle.js', 'utf8'); const rep = (x, y) => { if (b.split(x).length !== 2) throw new Error('prof ' + x + ' ' + b.split(x).length); b = b.replace(x, () => y); };
  rep('function start(init) {', 'const T = () => performance.now() + performance.timeOrigin; const born = T();\nfunction start(init) { const t0 = T();');
  rep('const context = take_user_context(init);', 'const context = take_user_context(init); const t1 = T();');
  b = b.replace(/throw new RangeError\("user memory allocation failed"\);\n/, (x) => x + 'var t2 = T();\n');
  rep('user.prepare();', 'user.prepare(); console.log("PROF", init.copy ? "fork" : init.exec ? "exec" : init.user ? "thread" : "kthread", "post->start", (t0 - (init.t || t0)).toFixed(1), "idle", (t0 - born).toFixed(0), "memory", (t1 - t0).toFixed(1), "kernel inst", (t2 - t1).toFixed(1), "program inst", (T() - t2).toFixed(1));\n');
  rep('copy: user_memory === UserMemory.Copy,', 'copy: user_memory === UserMemory.Copy, t: T(),');
  fs.writeFileSync('host/dist/worker.bundle.js', b);
}

// RAM cap (idle-mem round 10): shrink the machine's physical memory so Linux reclaims
// page cache under pressure instead of growing its wasm memory for ever. Build time:
//   RAM_PAGES=2560 node patch-host.mjs   (2560 pages = 160 MB; unset = stock 4 GiB)
let ix = fs.readFileSync('host/dist/index.js', 'utf8');
const capA = 'const KERNEL_MEMORY_MAXIMUM_PAGES = 0xffff;';
if (ix.split(capA).length !== 2) throw new Error('index.js cap anchor: ' + (ix.split(capA).length - 1));
ix = ix.replace(capA, () => 'const KERNEL_MEMORY_MAXIMUM_PAGES = Math.min(0xffff, ' + (+(process.env.RAM_PAGES || 0) || 0xffff) + ');');
fs.writeFileSync('host/dist/index.js', ix);
