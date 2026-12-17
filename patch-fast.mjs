// Fast program start (fast.js) in host/. FAST=0 leaves it out. Not used together with the one shared memory (blocks), which keeps its own path.
import fs from 'node:fs';
if (process.env.FAST !== '0') {
  let s; const sub = (a, b) => { if (s.split(a).length !== 2) throw new Error('fast anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
  fs.copyFileSync('fast.js', 'host/dist/fast.js');

  s = fs.readFileSync('host/dist/worker.js', 'utf8');
  sub('import { assert } from "./util.js";', 'import { assert } from "./util.js";\nimport { Crew, Images, SPARE_PAGES, empty, wipe } from "./fast.js";\nlet fast = null;   // this worker\'s part in fast starts, see start_fast()');
  sub('function quit() {', 'function quit() {\n    if (fast) { fast.ended = true; return; }');
  sub('            worker_exit() {\n', '            worker_exit() {\n                if (fast) { fast.ended = true; return "kept"; }\n');
  // compiled programs
  sub('                pending_instance = null;\n                try {\n                    pending_module_bytes = new Uint8Array(size >>> 0);', '                pending_instance = null;\n                try {\n                    if (fast) { fast.images.begin(size >>> 0); pending_module_bytes = true; return 0; }\n                    pending_module_bytes = new Uint8Array(size >>> 0);');
  sub('                const kernel_buffer = kernel_memory.buffer;\n', '                const kernel_buffer = kernel_memory.buffer;\n                if (fast) return pending_module_bytes ? fast.images.write(kernel_buffer, source, destination, length) : -22;\n');
  sub('                const rlimit_pages = maximum_memory_pages >>> 0;', `                const rlimit_pages = maximum_memory_pages >>> 0;
                let original = null;
                if (fast) {
                    const h = fast.images.hit();
                    if (h) { const max = Math.min(h.max, rlimit_pages); if (max < h.min) return -12; pending_image = { module: h.module, minimum_pages: h.min, maximum_pages: max }; return 0; }
                    original = bytes = fast.images.take();
                }`);
  sub('                    maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);', '                    maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);\n                    if (fast) { fast.cap = Number(memory_import.type.maximum); MAXMB_HERE; fast.images.store(original, module, minimum, fast.cap); }');
  s = s.replace('MAXMB_HERE;', process.env.MAXMB ? 'fast.cap = Math.min(fast.cap, ' + process.env.MAXMB * 16 + ');' : '');
  // a vfork helper runs no program code, so it gets no program instance unless a signal handler needs one
  sub('    let call_entry = call_start;\n', `    let call_entry = call_start, helper_at = 0, pending_exec = null;
    const late = () => { if (!instance && context && helper_at) { instance = instantiate(context); const p = instance.exports.__stack_pointer; if (p) p.value = helper_at + 2 * 65536 - 16; } };
`);
  sub('                assert(context);\n                call_entry = () => {', '                assert(context);\n                if (!instance && (fn >>> 0) !== VFORK_ENTRY) instance = instantiate(context);\n                call_entry = () => {\n                    if (!instance) { helper_at = arg >>> 0; makeWali(context.module, context.memory, get_kernel_instance().exports.syscall).vforkChild(arg); return; }');
  sub('            call_signal_handler(fn, sig) {\n                try {', '            call_signal_handler(fn, sig) {\n                try {\n                    late();');
  sub('                siginfo_copy_results.push(null);\n                let halted = false;\n                try {\n                    try {', '                siginfo_copy_results.push(null);\n                let halted = false;\n                try {\n                    try {\n                        late();');
  // memory above what a fresh start would have is room the program may use
  sub('waliOf.set(created, w);\n', 'waliOf.set(created, w);\n            if (fast && context.fresh) { context.top = fast.top_of(context, created); const have = context.memory.buffer.byteLength; if (have > context.fresh * 65536) w.addRoom(context.fresh * 65536, have - context.fresh * 65536); }\n');
  // exec by a vfork helper: into the memory and instance this worker has ready
  sub('next = blockMemory(image) || {', 'next = (fast && fast.memory_for(image, null)) || blockMemory(image) || {');
  sub('pending_instance = instantiate(next);', 'pending_instance = next.program || instantiate(next); next.program = null;');
  sub('                leave(); myBlock = pending_context.blk || null;\n', '                leave(); myBlock = pending_context.blk || null;\n                if (fast) { release_share(context); helper_at = 0; }\n');
  // exec of a program with its own memory: no second worker; this one empties its memory and starts the new program
  sub('            exec_handoff() {', `            exec_handoff() {
                if (fast) { assert(pending_exec, "exec handoff without an image"); pending_exec.go = true; throw HALT_KERNEL; }`);
  sub('                pending_instance = null;\n                release_successor(HANDOFF_ABORT);', '                pending_instance = null; pending_exec = null;\n                release_successor(HANDOFF_ABORT);');
  sub('        take_exec_image() {', `        adopt(c, program) { context = c; instance = program; },
        room(at, n) { waliOf.get(instance)?.addRoom(at, n); },
        kernel_instance: get_kernel_instance,
        instantiate,
        plan_exec(fn, arg, image) { const next = fast.memory_for(image, context); pending_exec = { fn, arg, next, go: false }; },
        take_exec() {
            const x = pending_exec; pending_exec = null; if (!x?.go) return null;
            const { next } = x; if (context && context.memory !== next.memory) fast.drop(context);
            context = next; escape = null; siginfo_copy_results.length = 0; helper_at = 0; call_entry = call_start; instance = null;
            try { if (next.dirty) wipe(next.memory, next.dirty.top); next.dirty = null; instance = next.program || instantiate(next); next.program = null; }
            catch (error) { call_entry = () => { throw error; }; }   // too late to fail the exec: the program ends with SIGSEGV
            return x;
        },
        take_exec_image() {`);
  sub('function start(init) {', 'function start(init) {\n    if (init.fleet) { start_fast(init); return; }');
  sub('                let exec = null;\n                if (user_memory === UserMemory.Exec) {', `                if (fast) return fast.spawn(fn, arg, user_memory, context, spawn_wait);
                let exec = null;
                if (user_memory === UserMemory.Exec) {`);
  sub('                const c = user.context; if (!c) return c; const dl = user.dlState(false);\n', '                const c = user.context; if (!c) return c; const dl = user.dlState(false);\n                if (fast) return c;\n');
  sub('        const message = raw;\n', '        const message = raw;\n        if (message.type === "setup") { setup_fast(message); return; }\n        if (message.type === "link") { fast.crew.link(message.port, start_fast); return; }\n        if (message.type === "module") { fast.images.add(message.i, message.module); return; }\n');
  sub('function worker_imports({ vmlinux, memory }, user) {', `/** One less worker that uses the memory of the program that lent it. */
function release_share(c) { if (c && c.borrowed) { c.borrowed = false; Atomics.sub(c.shares, 0, 1); } }
function setup_fast(m) {
    m.memory.grow(0);
    fast = { m, crew: new Crew(m, postMessage, listen_endpoint), images: new Images(m.shared, postMessage), ended: false, worn: false, spare: null, next: null, user: null };
    for (const [i, module] of m.modules) fast.images.add(i, module);
    const { crew, images } = fast;
    fast.drop = (c) => { if (c.own && c.memory) fast.worn = true; release_share(c); };
    // Where the main stack starts when it lies at the very bottom of memory (nothing but zeros below it in a fresh program), else 0.
    fast.top_of = (c, program) => { const i = images.ids.get(c.module); if (i === undefined) return 0; let t = images.top(i); if (t >= 0) return t; if (!c.clean) return 0;
        t = program.exports.__stack_pointer?.value >>> 0; if (!(t && t % 4 === 0 && t <= c.memory.buffer.byteLength && empty(c.memory, 0, t))) t = 0; return images.top(i, t); };
    const alone = (c) => !c.threads && !(c.shares && Atomics.load(c.shares, 0));
    fast.alone = alone;
    fast.memory_for = (image, own) => fast.exec_memory(image, own) || { module: image.module, wanted: image.maximum_pages, ...allocate_shared_memory(image.minimum_pages, image.maximum_pages), own: true, fresh: image.minimum_pages, clean: true };
    // A memory for the program in \`image\`: the spare one, or (exec) the caller's own when nobody else uses it. null: allocate one.
    fast.exec_memory = (image, own) => {
        const fits = (c) => c && (c.wanted || c.maximum_pages) === image.maximum_pages && c.memory.buffer.byteLength <= SPARE_PAGES * 65536;
        const grow = (memory) => { const have = memory.buffer.byteLength / 65536; if (have < image.minimum_pages) memory.grow(image.minimum_pages - have); };
        const s = fast.spare;
        if (fits(s)) {
            fast.spare = null; crew.letGo(); const same = s.module === image.module;
            if (!same && s.program) wipe(s.memory, s.top); grow(s.memory);
            return { module: image.module, memory: s.memory, maximum_pages: s.maximum_pages, wanted: s.wanted, own: true, fresh: image.minimum_pages, top: s.top, program: same ? s.program : null };
        }
        if (own && own.own && fits(own) && alone(own)) { grow(own.memory); return { module: image.module, memory: own.memory, maximum_pages: own.maximum_pages, wanted: own.wanted, own: true, fresh: image.minimum_pages, dirty: { top: own.top || 0 } }; }
        return null;
    };
    fast.spawn = (fn, arg, kind, context, spawn_wait) => {
        if (kind === UserMemory.Exec) {
            const image = fast.user.take_exec_image(); if (!image) return -22;
            try { fast.user.plan_exec(fn, arg, image); } catch { return -12; }
            report_spawn(m.memory, spawn_wait, 1, fast.user.kernel_instance()); return 0;
        }
        let user = null, vfork = false;
        if (context) {
            user = { module: context.module, image: images.ids.get(context.module), memory: context.memory, maximum_pages: context.maximum_pages, dl: fast.user.dlState(false), top: context.top || 0 };
            if (kind === UserMemory.Share) { context.shares ||= new Int32Array(new SharedArrayBuffer(4)); Atomics.add(context.shares, 0, 1); user.shares = context.shares; vfork = globalThis.__waliVfork === true; if (!vfork) context.threads = true; }
            else user.sp = globalThis.__waliForkSp >>> 0;
        }
        crew.send({ type: "init", fleet: true, fn, arg, user, copy: kind === UserMemory.Copy, vfork, spawn_wait });
        return 0;
    };
    prepare_fast();
    if (m.idle) { crew.ready(); postMessage({ type: "fast_ready" }); }
}
/** Gets a kernel instance, and the program instance for the spare memory, ready for the next start. */
function prepare_fast() {
    let instance; const { m } = fast;
    const user = user_imports({ kernel_memory: m.memory, get_kernel_instance: () => instance, context: null });
    instance = new WebAssembly.Instance(m.vmlinux, worker_imports(m, user)); fast.next = { user, instance };
    const s = fast.spare; if (!s) return;
    try { const c = { module: s.module, memory: s.memory, maximum_pages: s.maximum_pages, fresh: s.minimum_pages }; s.program = user.instantiate(c); s.top = c.top; }
    catch { s.program = null; fast.spare = null; fast.crew.letGo(); fast.worn = true; }
}
function fast_context(init, next) {
    const u = init.user; init.user = null; if (!u) return null;
    const module = (u.image !== undefined && fast.images.mods.get(u.image)) || u.module; u.memory.grow(0); if (u.dl && init.copy) u.dl.fork = true;
    if (!init.copy) return { module, memory: u.memory, maximum_pages: u.maximum_pages, dl: u.dl, shares: u.shares, borrowed: true };
    const size = u.memory.buffer.byteLength; let s = fast.spare, memory, program = null, extra = 0;
    if (s && s.maximum_pages === u.maximum_pages && s.memory.buffer.byteLength <= size + (256 << 16)) {
        fast.spare = null; fast.crew.letGo(); memory = s.memory; const have = memory.buffer.byteLength; if (have < size) memory.grow((size - have) / 65536); else extra = have - size;
        if (s.program) { if (s.module === module && !u.dl) program = s.program; if (extra) new Uint8Array(memory.buffer, size).fill(0); }
    } else { memory = allocate_shared_memory(size / 65536, u.maximum_pages).memory; }
    // The stack below the stack pointer is dead: leave it out when the stack lies at the bottom of memory.
    const from = u.top && u.sp > 4096 && u.sp <= u.top ? (u.sp - 1024) & ~4095 : 0;
    new Uint8Array(memory.buffer).set(new Uint8Array(u.memory.buffer, from, size - from), from);
    return { module, memory, maximum_pages: u.maximum_pages, dl: u.dl, own: true, shares: new Int32Array(new SharedArrayBuffer(4)), top: u.top, size, extra, program };
}
function start_fast(init) {
    const { fn, arg, spawn_wait, vfork } = init, { memory } = fast.m, { user, instance } = fast.next;
    fast.next = null; fast.user = user; fast.ended = false;
    try {
        const context = fast_context(init, fast.next), program = context?.program || null;
        if (context) context.program = null;
        user.adopt(context, program);
        if (context && !program && !vfork) user.prepare();
        if (init.copy) user.room(context.size, context.extra);   // a ready instance was made for a fresh start: what it took for free room holds the parent's data now
    } catch (error) {
        if (spawn_wait === null) throw error;
        report_spawn(memory, spawn_wait, -12, instance); fast.worn = true; retire(); return;
    }
    if (spawn_wait !== null) report_spawn(memory, spawn_wait, 1, instance);
    for (let next = { fn, arg }; next; next = user.take_exec()) {
        try { instance.exports.__indirect_function_table.get(next.fn >>> 0)(next.arg); }
        catch (error) { if (error !== HALT_KERNEL) throw error; }
    }
    if (fast.ended) retire();
}
/** The program is over: this worker cleans up and waits for another, or ends. */
function retire() {
    const c = fast.user.context; fast.user = null;
    if (c) {
        release_share(c);
        if (c.own) {
            const image = fast.images.ids.get(c.module), pages = c.memory.buffer.byteLength / 65536;
            if (fast.spare || !fast.alone(c) || image === undefined || pages > SPARE_PAGES || !fast.crew.keep() || !fast.crew.hold()) fast.worn = true;
            else { wipe(c.memory, c.top || 0); fast.spare = { module: c.module, memory: c.memory, maximum_pages: c.maximum_pages, wanted: c.wanted, minimum_pages: fast.images.e(image, 2), top: c.top || 0, program: null }; }
        }
    }
    if (fast.worn || !fast.crew.keep()) { if (fast.spare) fast.crew.letGo(); fast.crew.gone(); postMessage({ type: "worker_exit" }); platform.quit(); return; }
    prepare_fast(); fast.crew.ready();
}
function worker_imports({ vmlinux, memory }, user) {`);
  fs.writeFileSync('host/dist/worker.js', s);

  s = fs.readFileSync('host/dist/wasm.js', 'utf8');
  sub('            worker_exit();\n            platform.quit();', '            if (worker_exit() !== "kept") platform.quit();');
  fs.writeFileSync('host/dist/wasm.js', s);

  s = fs.readFileSync('host/dist/index.js', 'utf8');
  sub('import { platform } from "./platform.js";', 'import { platform } from "./platform.js";\nimport { createFleet } from "./fast.js";');
  sub('        const start_worker = (name, init) => {', '        let fleet = null;\n        const start_worker = (name, init, on) => {\n            if (fleet && !on) { init.fleet = true; init.vmlinux = init.memory = init.exec = null; fleet.start(init); return; }');
  sub('                on_message(raw) {', '                on_message(raw) {\n                    if (on && on(raw)) return;');
  sub('            worker.post(init, init.type', '            if (on) return worker;\n            worker.post(init, init.type');
  sub('        const spawn_worker = (fn, arg, name, user_memory, user) => {', '        if (!options.pool) fleet = createFleet((on) => start_worker("", null, on), { vmlinux, memory: wasm_memory }, globalThis.WORKER_POOL ?? 8);\n        const spawn_worker = (fn, arg, name, user_memory, user) => {');
  sub('        closed = true;\n        finish_promise', '        closed = true; stop_fleet();\n        finish_promise');
  sub('    let closed = false;\n', '    let closed = false, stop_fleet = () => {};\n');
  // the page's own kernel instance comes first: it fills in the kernel's data
  sub('        instance = (await WebAssembly.instantiate(vmlinux, imports));', '        instance = (await WebAssembly.instantiate(vmlinux, imports));\n        if (fleet) { stop_fleet = fleet.close; fleet.open(); }');
  fs.writeFileSync('host/dist/index.js', s);

  s = fs.readFileSync('host/dist/wali-adapter.js', 'utf8');
  sub("export const isWali = (module) => WebAssembly.Module.imports(module).some((i) => i.module === 'wali');", "const importsOf = new WeakMap(), listImports = (m) => { let l = importsOf.get(m); if (!l) importsOf.set(m, l = WebAssembly.Module.imports(m)); return l; };\nexport const isWali = (module) => listImports(module).some((i) => i.module === 'wali');");
  sub("    for (const i of WebAssembly.Module.imports(module)) {\n      if (i.kind !== 'function') continue;", "    for (const i of listImports(module)) {\n      if (i.kind !== 'function') continue;");
  sub('scratch || (scratch = growBy(1))', 'scratch || (scratch = mapRange(PAGE))');
  sub('const p = growBy(ARGS_PAGES),', 'const p = mapRange(ARGS_PAGES * PAGE),');
  sub('if (!abuf) abuf = growBy(ASYNC_PAGES);', 'if (!abuf) abuf = mapRange(ASYNC_PAGES * PAGE);');
  sub('vpage = growBy(2);', 'vpage = mapRange(2 * PAGE);');
  sub('      forkRet = K(NR.clone, FORK_ENTRY,', '      view(); globalThis.__waliForkSp = u32[abuf >> 2];\n      forkRet = K(NR.clone, FORK_ENTRY,');
  sub('const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0);', 'globalThis.__waliVfork = true; const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0); globalThis.__waliVfork = false;');
  sub('vpage = at; const e = inst.exports; if (e.__stack_pointer)', 'vpage = at; const e = inst?.exports; if (e?.__stack_pointer)');
  sub('  return { imports, attach:', '  return { imports, addRoom: (p, n) => { free.length = 0; if (n) free.push([p, n]); }, attach:');
  fs.writeFileSync('host/dist/wali-adapter.js', s);
}
