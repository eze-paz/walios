// Makes host/ = the published low.land kernel package with walios programs accepted: copies it
// and edits dist/worker.js in five places. The kernel (vmlinux.wasm) is untouched.
import fs from 'node:fs';
const src = 'vendor/low/static/' + fs.readdirSync('vendor/low/static')[0];
fs.rmSync('host', { recursive: true, force: true }); fs.cpSync(src, 'host', { recursive: true });
fs.writeFileSync('host/package.json', '{"type":"module"}'); fs.copyFileSync('wali-adapter.js', 'host/dist/wali-adapter.js');
for (const f of fs.readdirSync('host', { recursive: true })) if (/\.js$/.test(f)) { const p = 'host/' + f, s = fs.readFileSync(p, 'utf8'); if (s.includes('"@lowland/bytes"')) fs.writeFileSync(p, s.replaceAll('"@lowland/bytes"', JSON.stringify(f.split(/[\\/]/).slice(1).map(() => '..').join('/') + '/bytes/index.js'))); }
let s = fs.readFileSync('host/dist/worker.js', 'utf8');
const sub = (a, b) => { if (s.split(a).length !== 2) throw new Error('anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
sub('import { read_wasm_memories } from "./wasm_binary.js";', 'import { read_wasm_memories } from "./wasm_binary.js";\nimport { FORK_ENTRY, THREAD_ENTRY, importMemory, isWali, makeWali } from "./wali-adapter.js";\nconst waliSigs = new WeakMap(), waliOf = new WeakMap();');
sub('const bytes = pending_module_bytes;', 'let bytes = pending_module_bytes;');
sub('const memories = read_wasm_memories(bytes);', 'let memories = read_wasm_memories(bytes);\n                if (memories.definitions.length === 1 && memories.imports.length === 0) { bytes = importMemory(bytes); memories = read_wasm_memories(bytes); }');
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
sub('call_entry = () => {', 'call_entry = () => {\n                    if (waliOf.has(instance) && (fn >>> 0) === FORK_ENTRY) { waliOf.get(instance).forkChild(arg); return; }\n                    if (waliOf.has(instance) && (fn >>> 0) === THREAD_ENTRY) { waliOf.get(instance).threadChild(arg); return; }');
s = s.replace('const f = user_function(fn, 1);\n                    return run_handler(() => f(sig))', 'const w = waliOf.get(instance);\n                    const f = w ? instance.exports.__indirect_function_table.get(fn >>> 0) : user_function(fn, 1);\n                    return run_handler(() => (w ? w.callHandler(f, sig) : f(sig)))');
s = s.replace('const f = user_function(trampoline, 2, "Invalid siginfo trampoline");', 'const w = waliOf.get(instance);\n                        if (w) { const h = instance.exports.__indirect_function_table.get(fn >>> 0); return run_handler(() => w.callHandler(h, sig, w.copySiginfo)) ? 0 : WASM_HANDLER_ESCAPED; }\n                        const f = user_function(trampoline, 2, "Invalid siginfo trampoline");');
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
fs.writeFileSync('host/dist/worker.js', s); console.log('host/ ready');
