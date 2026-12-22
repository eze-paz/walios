// Fast program start (fast.js) in host/. FAST=0 leaves it out. Works with separate memories and with the one shared memory (blocks).
import fs from 'node:fs';
if (process.env.FAST !== '0') {
  let s; const sub = (a, b) => { if (s.split(a).length !== 2) throw new Error('fast anchor (' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
  fs.copyFileSync('fast.js', 'host/dist/fast.js');

  s = fs.readFileSync('host/dist/worker.js', 'utf8');
  sub('import { assert } from "./util.js";', 'import { assert } from "./util.js";\nimport { Crew, Images, LOW, SPARE_PAGES, copyInto, empty, wipe, freeBytes } from "./fast.js";\nlet fast = null;   // this worker\'s part in fast starts, see start_fast()');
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
  sub('maximum = Math.min(bi[1], rlimit_pages); }', 'maximum = Math.min(bi[1], rlimit_pages); }\n                    if (fast) { fast.cap = bi ? bi[1] : Number(memory_import.type.maximum); MAXMB_HERE; fast.images.store(original, module, minimum, fast.cap); freeBytes(original, bytes); }');
  s = s.replace('MAXMB_HERE;', process.env.MAXMB ? 'fast.cap = Math.min(fast.cap, ' + process.env.MAXMB * 16 + ');' : '');
  sub('            w.attach(created);', '            if (context.blk) { context.blk.g = context.blk.l = -1; context.blk.sides = []; }   // a block can get a second instance now\n            w.attach(created);');
  // a vfork helper runs no program code, so it gets no program instance unless a signal handler needs one
  sub('    let call_entry = call_start;\n', `    let call_entry = call_start, helper_at = 0, pending_exec = null;
    const late = () => { if (!instance && context && helper_at) { context.blk?.acquire(); instance = instantiate(context); const p = instance.exports.__stack_pointer; if (p) p.value = helper_at + 2 * 65536 - 16; } };
`);
  sub('                assert(context);\n                call_entry = () => {', '                assert(context);\n                if (!instance && (fn >>> 0) !== VFORK_ENTRY) instance = instantiate(context);\n                call_entry = () => {\n                    if (!instance) { helper_at = arg >>> 0; makeWali(context.module, context.memory, get_kernel_instance().exports.syscall, context.blk).vforkChild(arg); return; }');
  sub('            call_signal_handler(fn, sig) {\n                try {', '            call_signal_handler(fn, sig) {\n                try {\n                    late();');
  sub('                siginfo_copy_results.push(null);\n                let halted = false;\n                try {\n                    try {', '                siginfo_copy_results.push(null);\n                let halted = false;\n                try {\n                    try {\n                        late();');
  // memory above what a fresh start would have is room the program may use
  sub('            w.copySiginfo = ', '            if (fast && context.fresh) { context.blk?.acquire(); context.top = fast.top_of(context, created); const have = sizeOf(context); context.blk?.release(); if (have > context.fresh * 65536) w.addRoom(context.fresh * 65536, have - context.fresh * 65536); }\n            w.copySiginfo = ');
  // exec by a vfork helper: into the memory and instance this worker has ready
  sub('next = blockMemory(image) || {', 'next = (fast && fast.memory_for(image, null)) || blockMemory(image) || {');
  sub('pending_instance = instantiate(next);', 'pending_instance = next.program || instantiate(next); next.program = null;');
  sub('                leave(); myBlock = pending_context.blk || null;\n', '                leave(); myBlock = pending_context.blk || null;\n                if (fast) { myBlock = null; release_share(context); helper_at = 0; }\n');
  sub('                catch {\n                    return -8; // exec format error\n                }\n                pending_context = next;', '                catch {\n                    if (fast) fast.discard(next, context);\n                    return -8; // exec format error\n                }\n                pending_context = next;');
  // exec of a program with its own memory: no second worker; this one empties its memory and starts the new program
  sub('            exec_handoff() {', `            exec_handoff() {
                if (fast) { assert(pending_exec, "exec handoff without an image"); pending_exec.go = true; throw HALT_KERNEL; }`);
  sub('                pending_context = null;\n                pending_instance = null;\n                release_successor(HANDOFF_ABORT);', '                const unused = pending_exec?.next || pending_context; pending_context = null;\n                pending_instance = null; pending_exec = null; if (fast) fast.discard(unused, context);\n                release_successor(HANDOFF_ABORT);');
  sub('        take_exec_image() {', `        adopt(c, program) { context = c; instance = program; },
        room(at, n) { waliOf.get(instance)?.addRoom(at, n); },
        kernel_instance: get_kernel_instance,
        instantiate,
        plan_exec(fn, arg, image) { const next = fast.memory_for(image, context); pending_exec = { fn, arg, next, go: false }; },
        abandon() { const unused = pending_exec?.next || pending_context; pending_exec = pending_context = pending_instance = null; fast.discard(unused, context); },   // killed between preparing an exec and switching to it
        take_exec() {
            const x = pending_exec; pending_exec = null; if (!x?.go) return null;
            const { next } = x; if (context && (context.blk || context.memory) !== (next.blk || next.memory)) fast.drop(context);
            context = next; escape = null; siginfo_copy_results.length = 0; helper_at = 0; call_entry = call_start; instance = null;
            try { if (next.dirty) { next.blk?.acquire(); wipe(bytesOf(next), next.dirty.top); } next.dirty = null; instance = next.program || instantiate(next); next.program = null; }
            catch (error) { call_entry = () => { throw error; }; }   // too late to fail the exec: the program ends with SIGSEGV
            return x;
        },
        take_exec_image() {`);
  sub('function start(init) {', 'function start(init) {\n    if (init.fleet) { start_fast(init); return; }');
  sub('                let exec = null;\n                if (user_memory === UserMemory.Exec) {', `                if (fast) return fast.spawn(fn, arg, user_memory, context, spawn_wait);
                let exec = null;
                if (user_memory === UserMemory.Exec) {`);
  sub('                const c = user.context; if (!c) return c; const dl = user.dlState(false);\n', '                const c = user.context; if (!c) return c; const dl = user.dlState(false);\n                if (fast) return c;\n');
  sub('        const message = raw;\n', '        const message = raw;\n        if (message.type === "setup") { setup_fast(message); return; }\n        if (message.type === "link") { fast.crew.link(message.port, start_fast); return; }\n        if (message.type === "module") { fast.images.add(message.i, message.module); return; }\n        if (message.type === "module_drop") { fast.images.forget(); return; }\n        if (message.type === "rest") { fast_rest(); return; }\n        if (message.type === "lib") { (globalThis.__penguinLd ||= new Map()).set(message.k, message.v); return; }\n');
  sub('function worker_imports({ vmlinux, memory }, user) {', `/** One less worker that uses the memory of the program that lent it. */
function release_share(c) { if (c && c.borrowed) { c.borrowed = false; if (c.blk) c.blk.drop(); else Atomics.sub(c.shares, 0, 1); } }
// A program's memory: its own, or its block of the shared one (which its worker must hold meanwhile).
const sizeOf = (c) => (c.blk ? c.blk.size : c.memory.buffer.byteLength);
const bytesOf = (c) => { const at = c.blk ? c.blk.base : 0, n = sizeOf(c); if (c.memory.buffer.byteLength < at + n) c.memory.grow(0); return new Uint8Array(c.memory.buffer, at, n); };
const growTo = (c, pages) => { const add = pages - sizeOf(c) / 65536; if (add <= 0) return; if (!c.blk) c.memory.grow(add); else if (c.blk.grow(add) < 0) throw new RangeError("shared memory is full"); };
const letLoose = (c) => { if (c.blk) while (c.blk.held > 0) c.blk.release(); };
function setup_fast(m) {
    m.memory.grow(0); if (m.pool) { poolRaw = m.pool; pool = new Pool(poolRaw); }
    fast = { m, crew: new Crew(m, postMessage, listen_endpoint), images: new Images(m.shared, postMessage), ended: false, worn: false, spare: null, next: null, user: null };
    for (const [i, module] of m.modules) fast.images.add(i, module);
    for (const [k, v] of m.libs || []) (globalThis.__penguinLd ||= new Map()).set(k, v); globalThis.__penguinLdShare = (k, v) => postMessage({ type: 'fast_lib', k, v });
    const { crew, images } = fast;
    fast.drop = (c) => { if (c.own) { if (c.blk) c.blk.drop(); else fast.worn = true; } release_share(c); };
    // The spare memory, if it can hold a program of this kind. A block that was moved out meanwhile is not worth bringing back.
    fast.take_spare = (block) => { const s = fast.spare; if (!s || !s.blk === block) return null; fast.spare = null; crew.letGo();
        if (s.blk && !s.blk.tryAcquire()) { s.blk.drop(); return null; } return s; };
    // Where the main stack starts when it lies at the very bottom of memory (nothing but zeros below it in a fresh program), else 0.
    fast.top_of = (c, program) => { const i = images.ids.get(c.module); if (i === undefined) return 0; let t = images.top(i); if (t >= 0) return t; if (!c.clean) return 0;
        t = program.exports.__stack_pointer?.value >>> 0; if (!(t && t % 4 === 0 && t <= sizeOf(c) && empty(bytesOf(c), 0, t))) t = 0; return images.top(i, t); };
    const alone = (c) => c.blk ? !c.threads && pool.c[pool.f(c.blk.id, 5)] === 1 : !c.threads && !(c.shares && Atomics.load(c.shares, 0));
    fast.alone = alone;
    fast.discard = (c, keep) => { if (!c || (c.blk ? c.blk === keep?.blk : c.memory === keep?.memory)) return; if (c.blk) c.blk.drop(); else fast.worn = true; };   // an exec that failed
    const fresh_block = (image) => { const b = blockMemory(image); return b && { ...b, own: true, fresh: image.minimum_pages, clean: true }; };
    fast.memory_for = (image, own) => fast.exec_memory(image, own) || fresh_block(image) || { module: image.module, wanted: image.maximum_pages, ...allocate_shared_memory(image.minimum_pages, image.maximum_pages), own: true, fresh: image.minimum_pages, clean: true };
    // A memory for the program in \`image\`: the spare one, or (exec) the caller's own when nobody else uses it. null: allocate one.
    fast.exec_memory = (image, own) => {
        const block = !!(pool && blockInfo(image.module)), max = (c) => { if (c.blk) c.blk.max = image.maximum_pages; return c.blk ? image.maximum_pages : c.maximum_pages; };
        const fits = (c) => c && !!c.blk === block && (block || (c.wanted || c.maximum_pages) === image.maximum_pages) && sizeOf(c) <= SPARE_PAGES * 65536;
        const s = fits(fast.spare) ? fast.take_spare(block) : null;
        if (s) {
            const same = s.module === image.module, maximum_pages = max(s);
            if (!same && s.program) wipe(bytesOf(s), s.top); growTo(s, image.minimum_pages); if (same && s.program) s.blk?.release();
            return { module: image.module, memory: s.memory, blk: s.blk, maximum_pages, wanted: s.wanted, own: true, fresh: image.minimum_pages, top: s.top, program: same ? s.program : null };
        }
        if (own && own.own && fits(own) && alone(own)) { own.blk?.acquire(); try { growTo(own, image.minimum_pages); } finally { own.blk?.release(); } return { module: image.module, memory: own.memory, blk: own.blk, maximum_pages: max(own), wanted: own.wanted, own: true, fresh: image.minimum_pages, dirty: { top: own.top || 0 } }; }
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
            user = { module: context.module, image: images.ids.get(context.module), memory: context.blk ? undefined : context.memory, block: context.blk?.id, maximum_pages: context.maximum_pages, dl: fast.user.dlState(false), top: context.top || 0 };
            if (kind === UserMemory.Share && context.blk) pool.ref(context.blk.id);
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
    if (pool) for (const k of ["read", "write", "write_zeroes", "futex_atomic_op", "futex_atomic_cmpxchg"]) { const f = user.imports[k];
        user.imports[k] = (...a) => { const b = user.context?.blk; if (!b) return f(...a); b.acquire(); if (pool.memory.buffer.byteLength < b.base + b.size) pool.memory.grow(0); try { return f(...a); } finally { b.release(); } }; }
    instance = new WebAssembly.Instance(m.vmlinux, worker_imports(m, user)); fast.next = { user, instance };
    const s = fast.spare; if (!s) return;
    try { const c = { module: s.module, memory: s.memory, blk: s.blk, maximum_pages: s.maximum_pages, fresh: s.minimum_pages }; s.program = user.instantiate(c); s.top = c.top; }
    catch { s.program = null; fast.spare = null; fast.crew.letGo(); if (s.blk) s.blk.drop(); else fast.worn = true; }
}
function fast_context(init, next) {
    const u = init.user; init.user = null; if (!u) return null;
    const module = (u.image !== undefined && fast.images.mods.get(u.image)) || u.module; if (u.block !== undefined) return block_context(init, u, module); u.memory.grow(0); if (u.dl && init.copy) u.dl.fork = true;
    if (!init.copy) return { module, memory: u.memory, maximum_pages: u.maximum_pages, dl: u.dl, shares: u.shares, borrowed: true };
    const size = u.memory.buffer.byteLength; let s = fast.spare, memory, program = null, extra = 0;
    if (s && s.maximum_pages === u.maximum_pages && s.memory.buffer.byteLength <= size + (256 << 16)) {
        fast.spare = null; fast.crew.letGo(); memory = s.memory; const have = memory.buffer.byteLength; if (have < size) memory.grow((size - have) / 65536); else extra = have - size;
        if (s.program) { if (s.module === module && !u.dl) program = s.program; if (extra) new Uint8Array(memory.buffer, size).fill(0); }
    } else { memory = allocate_shared_memory(size / 65536, u.maximum_pages).memory; }
    // The stack below the stack pointer is dead: leave it out when the stack lies at the bottom of memory.
    const from = u.top && u.sp > 4096 && u.sp <= u.top ? (u.sp - 1024) & ~4095 : 0;
    new Uint8Array(memory.buffer).set(new Uint8Array(u.memory.buffer, from, size - from), from); if (from) new Uint8Array(memory.buffer).set(new Uint8Array(u.memory.buffer, 0, LOW));   // the first bytes are not dead stack (fast.js LOW)
    return { module, memory, maximum_pages: u.maximum_pages, dl: u.dl, own: true, shares: new Int32Array(new SharedArrayBuffer(4)), top: u.top, size, extra, program };
}
function block_context(init, u, module) {
    const src = new Block(pool, u.block, u.maximum_pages);
    if (!init.copy) { if (!init.vfork) src.acquire(); return { module, dl: u.dl, memory: pool.memory, blk: src, maximum_pages: u.maximum_pages, shares: u.shares, borrowed: true }; }
    if (u.dl) u.dl.fork = true;
    src.acquire();   // brings it back if it was moved out
    try {
        const size = src.size, from = u.top && u.sp > 4096 && u.sp <= u.top ? (u.sp - 1024) & ~4095 : 0;
        let blk = null, program = null, extra = 0; let s = fast.spare && sizeOf(fast.spare) <= size + (256 << 16) ? fast.take_spare(true) : null;
        if (s) { s.blk.max = u.maximum_pages; try { growTo(s, size / 65536); } catch { s.blk.drop(); s = null; } }   // no room next to the parent: the copy may start moved out
        if (s) {
            blk = s.blk; extra = blk.size - size;
            const old = bytesOf({ blk: src, memory: pool.memory }), u8 = bytesOf(s); if (s.program && extra) u8.fill(0, size);   // bytesOf: another worker may have enlarged the shared memory
            copyInto(u8, old, from, size); if (from) u8.set(old.subarray(0, LOW)); if (s.module === module && !u.dl) program = s.program;   // the first bytes are not dead stack (fast.js LOW)
        } else {
            const id = pool.alloc(size / 65536, u.block, from >>> 16); if (id < 0) throw new RangeError("shared memory is full");
            blk = new Block(pool, id, u.maximum_pages); if (pool.allocOut) { src.release(); blk.acquire(); } else { blk.held = 1; if (from) bytesOf({ blk, memory: pool.memory }).set(bytesOf({ blk: src, memory: pool.memory }).subarray(0, LOW)); }   // no room for both: the parent may go out for the child (copied whole then)
        }
        if (program) blk.release(); else blk.inst = null;   // instantiating lets go of it
        return { module, dl: u.dl, memory: pool.memory, blk, maximum_pages: u.maximum_pages, own: true, shares: new Int32Array(new SharedArrayBuffer(4)), top: u.top, size, extra, program };
    } finally { src.release(); }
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
/** The page ends this idle worker (the machine rests): its spare memory goes back to the shared memory. */
function fast_rest() {
    if (fast.spare) { fast.crew.letGo(); fast.spare.blk?.drop(); fast.spare = null; }
    fast.crew.gone(); postMessage({ type: "worker_exit" }); platform.quit();
}
function retire() {
    fast.user.abandon(); const c = fast.user.context; fast.user = null;
    if (c) {
        release_share(c);
        if (c.own) {
            const image = fast.images.ids.get(c.module), pages = sizeOf(c) / 65536; letLoose(c);
            if (fast.spare || !fast.alone(c) || image === undefined || pages > SPARE_PAGES || !fast.crew.keep() || !fast.crew.hold()) { if (c.blk) c.blk.drop(); else fast.worn = true; }
            else { c.blk?.acquire(); wipe(bytesOf(c), c.top || 0); fast.spare = { module: c.module, memory: c.memory, blk: c.blk, maximum_pages: c.maximum_pages, wanted: c.wanted, minimum_pages: fast.images.e(image, 2), top: c.top || 0, program: null }; }
        }
    }
    if (fast.worn || !fast.crew.keep()) { if (fast.spare) { fast.crew.letGo(); fast.spare.blk?.drop(); } fast.crew.gone(); postMessage({ type: "worker_exit" }); platform.quit(); return; }
    prepare_fast(); fast.crew.ready(!!fast.spare);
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
  sub('        const spawn_worker = (fn, arg, name, user_memory, user) => {', '        fleet = createFleet((on) => start_worker("", null, on), { vmlinux, pool: options.pool, memory: wasm_memory }, globalThis.WORKER_POOL ?? 8);\n        const spawn_worker = (fn, arg, name, user_memory, user) => {');
  sub('        closed = true;\n        finish_promise', '        closed = true; stop_fleet();\n        finish_promise');
  sub('    let closed = false;\n', '    let closed = false, stop_fleet = () => {};\n');
  // the page's own kernel instance comes first: it fills in the kernel's data
  sub('        instance = (await WebAssembly.instantiate(vmlinux, imports));', '        instance = (await WebAssembly.instantiate(vmlinux, imports));\n        if (fleet) { stop_fleet = fleet.close; fleet.open(); }');
  // Chromium keeps the compiled JavaScript of all workers of a page in one space of fixed size and ends the page when it is full, at about 375 workers (measured).
  // So Linux allows fewer tasks there (its own count, about 50 of them for the kernel) and starting one more fails with an error. MAX_TASKS sets another limit, 0 none.
  sub('bootargs: `console=hvc0 ${configured.args.join(" ")}`,', 'bootargs: `console=hvc0 ${[...(max_tasks ? ["sysctl.kernel.threads-max=" + max_tasks] : []), ...configured.args].join(" ")}`,');
  sub('        const devicetree = {\n', '        const max_tasks = globalThis.MAX_TASKS ?? (/Chrom/.test(globalThis.navigator?.userAgent || "") ? 320 : 0);\n        const devicetree = {\n');
  fs.writeFileSync('host/dist/index.js', s);

  s = fs.readFileSync('host/dist/wali-adapter.js', 'utf8');
  sub('      forkRet = K(NR.clone, FORK_ENTRY,', '      view(); globalThis.__waliForkSp = u32[abuf >> 2];\n      forkRet = K(NR.clone, FORK_ENTRY,');
  sub('const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0);', 'globalThis.__waliVfork = true; const pid = K1(NR.clone, VFORK_ENTRY, vpage, 0x100 | 17 /* CLONE_VM, SIGCHLD */, 0, 0, 0); globalThis.__waliVfork = false;');
  sub('ctl = words()[10]; const e = inst.exports; if (e.__stack_pointer)', 'ctl = words()[10]; const e = inst?.exports; if (e?.__stack_pointer)');
  fs.writeFileSync('host/dist/wali-adapter.js', s);
}
