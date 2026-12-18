// Adds the shared memory (pool.js) to host/: used only when the page passes bootMachine({ pool }) and the program was converted by to-block.mjs.
import fs from 'node:fs';
for (const f of ['pool.js', 'swap-worker.js', 'to-block.js']) fs.copyFileSync(f, 'host/dist/' + f);
let s; const sub = (a, b, n = 1) => { if (s.split(a).length !== n + 1) throw new Error('anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.split(a).join(b); };
s = fs.readFileSync('host/dist/index.js', 'utf8');
sub('                vmlinux,\n                memory: wasm_memory,\n                user,', '                vmlinux,\n                pool: options.pool,\n                memory: wasm_memory,\n                user,');
fs.writeFileSync('host/dist/index.js', s);
s = fs.readFileSync('host/dist/worker.js', 'utf8');
sub('const waliSigs =', 'import { Block, Pool } from "./pool.js";\nlet pool = null, poolRaw = null, myBlock = null;\nconst leave = () => { const b = myBlock; myBlock = null; if (b) b.drop(); };\nconst blockInfo = (m) => { const s = WebAssembly.Module.customSections(m, "walios.block")[0]; return s ? new Uint32Array(s) : null; };\nconst blockMemory = (image) => { if (!pool || !blockInfo(image.module)) return null; const id = pool.alloc(image.minimum_pages); if (id < 0) throw new RangeError("shared memory is full"); const blk = new Block(pool, id, image.maximum_pages); blk.held = 1; return { module: image.module, memory: pool.memory, maximum_pages: image.maximum_pages, blk }; };\nconst waliSigs =');
sub('function quit() {', 'function quit() {\n    leave();');
sub('const size = context.memory.buffer.byteLength;', 'const size = context.blk ? context.blk.size : context.memory.buffer.byteLength;');
sub('copy_bytes(kernel_memory, to >>> 0, context.memory, source, copied)', 'copy_bytes(kernel_memory, to >>> 0, context.memory, source + at(), copied)');
sub('copy_bytes(context.memory, destination, kernel_memory, from >>> 0, copied)', 'copy_bytes(context.memory, destination + at(), kernel_memory, from >>> 0, copied)');
sub('memory_bytes(context.memory, address, cleared)', 'memory_bytes(context.memory, address + at(), cleared)');
sub('const bytes = memory_bytes(context.memory, address, Int32Array', 'const bytes = memory_bytes(context.memory, address + at(), Int32Array');
sub('    let instance = null;\n    let pending_module_bytes', '    const at = () => (context.blk ? context.blk.base : 0);\n    let instance = null;\n    let pending_module_bytes');
sub('makeWali(context.module, context.memory, kernel_instance.exports.syscall);', 'makeWali(context.module, context.memory, kernel_instance.exports.syscall, context.blk, context.dl);');
sub('w.attach(created); waliOf.set(created, w);', 'w.attach(created); waliOf.set(created, w);\n            if (context.blk) { const b = context.blk; b.inst = created; b.sync(); if (created.exports.__blk_start) created.exports.__blk_start(); b.release(); }');
sub('maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);', 'maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);\n                    const bi = pool && blockInfo(module); if (bi) { minimum = bi[0]; maximum = Math.min(bi[1], rlimit_pages); }');
sub('next = {\n                        module: image.module,', 'next = blockMemory(image) || {\n                        module: image.module,');
sub('                // Drop the parent\'s memory; its own worker keeps it alive.\n', '                leave(); myBlock = pending_context.blk || null;\n');
sub('            return {\n                module: exec.module,', '            return blockMemory(exec) || {\n                module: exec.module,');
sub('    user.memory.grow(0);\n    if (!copy)\n        return user;', `    if (user.block !== undefined) {
        const blk = new Block(pool, user.block, user.maximum_pages), make = (b) => ({ module: user.module, dl: user.dl, memory: pool.memory, maximum_pages: user.maximum_pages, blk: b });
        if (user.dl && copy) user.dl.fork = true;
        blk.acquire(); if (!copy) return make(blk);
        const id = pool.alloc(blk.size / 65536, user.block); blk.release(); if (id < 0) return undefined;
        const mine = new Block(pool, id, user.maximum_pages); if (pool.allocOut) mine.acquire(); else mine.held = 1; return make(mine);
    }
    user.memory.grow(0);
    if (user.dl && copy) user.dl.fork = true;
    if (!copy)
        return user;`);
sub('return { module: user.module, ...copied };', 'return { module: user.module, dl: user.dl, ...copied };');
sub('    const context = take_user_context(init);', '    if (init.pool) { poolRaw = init.pool; pool = new Pool(poolRaw); }\n    const context = take_user_context(init);\n    myBlock = context?.blk || null;\n    const copied = init.copy;');
sub('    let instance;\n    try {\n        instance = new WebAssembly.Instance(vmlinux', `    for (const k of ["read", "write", "write_zeroes", "futex_atomic_op", "futex_atomic_cmpxchg"]) { const f = user.imports[k];
        user.imports[k] = (...a) => { const b = user.context?.blk; if (!b) return f(...a); b.acquire(); try { return f(...a); } finally { b.release(); } }; }
    let instance;
    try {
        instance = new WebAssembly.Instance(vmlinux`);
// a fork's or thread's instance must not run the start function again
sub('if (created.exports.__blk_start) created.exports.__blk_start();', 'if (created.exports.__blk_start) created.exports.__blk_start();');
sub('                    vmlinux,\n                    memory,\n                    user: context,', '                    vmlinux,\n                    pool: poolRaw,\n                    memory,\n                    user: context,');
sub('                const direct = new MessageChannel();', '                if (context?.block !== undefined && user_memory === UserMemory.Share) pool.ref(context.block);\n                const direct = new MessageChannel();');
sub('                return user.context;\n', '                const c = user.context; if (!c) return c; const dl = user.dlState(false);\n                return c.blk ? { module: c.module, maximum_pages: c.maximum_pages, block: c.blk.id, dl } : { module: c.module, memory: c.memory, maximum_pages: c.maximum_pages, dl };\n');
sub('            worker_exit() {\n', '            worker_exit() {\n                leave();\n');
// A thread that breaks a rule (writes past the end, say) ends its whole program, as on any Linux; before, the other threads lived on and the program hung.
sub('                    console.error("error running user module:", error);', `                    console.error("error running user module:", error);
                    if (context?.blk) while (context.blk.held > 0) context.blk.release();
                    if (waliOf.has(instance)) { const K = get_kernel_instance().exports.syscall; K(129 /* kill */, K(172 /* getpid */, 0, 0, 0, 0, 0, 0), 11 /* SIGSEGV */, 0, 0, 0, 0); K(94 /* exit_group: it had a handler */, 139, 0, 0, 0, 0, 0); }`);
if (process.env.MAXMB) sub('if (maximum < minimum)', 'maximum = Math.min(maximum, ' + process.env.MAXMB * 16 + ');\n                if (maximum < minimum)');   // each program reserves at most this
fs.writeFileSync('host/dist/worker.js', s);
