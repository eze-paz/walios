// SPDX-License-Identifier: MIT
import { listen_endpoint, post_endpoint } from "./endpoint.js";
import { platform } from "./platform.js";
import { assert } from "./util.js";
import { Crew, Images, LOW, SPARE_PAGES, copyInto, empty, wipe, freeBytes } from "./fast.js";
let fast = null;   // this worker's part in fast starts, see start_fast()
import { read_wasm_memories } from "./wasm_binary.js";
import { hibWait, hibUnwound, hibRewind } from "./hib.js";
import { FORK_ENTRY, THREAD_ENTRY, VFORK_ENTRY, importMemory, exportTable, isWali, makeWali } from "./wali-adapter.js";
import { Block, Pool } from "./pool.js";
let pool = null, poolRaw = null, myBlock = null;
const leave = () => { const b = myBlock; myBlock = null; if (b) b.drop(); };
const blockInfo = (m) => { const s = WebAssembly.Module.customSections(m, "walios.block")[0]; return s ? new Uint32Array(s) : null; };
const blockMemory = (image) => { if (!pool || !blockInfo(image.module)) return null; const id = pool.alloc(image.minimum_pages); if (id < 0) throw new RangeError("shared memory is full"); const blk = new Block(pool, id, image.maximum_pages); blk.held = 1; return { module: image.module, memory: pool.memory, maximum_pages: image.maximum_pages, blk }; };
const waliSigs = new WeakMap(), waliOf = new WeakMap();
import { allocate_shared_memory, create_halt_error, HALT_KERNEL, uncatchable, kernel_imports, memory_bytes, user_module_imports_supported, UserMemory, user_word_number, } from "./wasm.js";
/*
 * Exec runs the new image in a successor worker, so that every worker hosts
 * one user memory for its whole life and ending the worker releases it. A
 * CLONE_VM child's worker hosts its parent's memory, so its first exec swaps
 * in the new memory in place instead (exec_prepare). The two halves of a
 * handoff synchronize through the successor's control array:
 */
/** Whether the successor may enter the kernel: one of the HANDOFF_ values. */
const EXEC_HANDOFF = 0;
const HANDOFF_WAIT = 0;
const HANDOFF_RUN = 1;
const HANDOFF_ABORT = 2;
/** Thrown by user.unwind() to abandon the user stack, caught by user.call(). */
const HALT_USER = create_halt_error("halt user");
const unavailable = () => {
    throw new Error("not available on worker thread");
};
const endpoint = platform.worker_endpoint();
const postMessage = (message, transfer) => post_endpoint(endpoint, message, transfer);
globalThis.__penguinPost = postMessage;
/** Ends this worker. Kernel code must not run in it afterwards. */
function quit() {
    if (fast) { fast.ended = true; return; }
    leave();
    // Messages posted after platform.quit() are not guaranteed to arrive.
    postMessage({ type: "worker_exit" });
    platform.quit();
}
function user_imports({ kernel_memory, get_kernel_instance, context, }) {
    // Values of enum wasm_handler_result in asm/wasm_imports.h.
    const WASM_HANDLER_ESCAPED = 1;
    const at = () => (context.blk ? context.blk.base : 0);
    let instance = null;
    let pending_module_bytes = null;
    let pending_image = null;
    /** The image exec_prepare() made ready for an exec in place. */
    let pending_context = null;
    let pending_instance = null;
    let successor = null;
    // One slot per nested SA_SIGINFO callback; null means its trampoline has
    // not requested the active signal payload yet.
    const siginfo_copy_results = [];
    // The exception a signal handler left through, such as a siglongjmp(). It
    // waits here while the kernel returns through the frames of the syscall
    // that delivered the signal, and user.rethrow resumes it beyond them.
    let escape = null;
    // Runs a handler, catching a wasm exception that would otherwise unwind the
    // kernel frames beneath it without running their epilogues. Only a thrown
    // WebAssembly.Exception, as siglongjmp() and C++ throw make, is an escape.
    // Traps, which may come from a nested syscall's kernel code, and the host's
    // own halts, which abandon those frames on purpose, pass through.
    function run_handler(handler) {
        try {
            handler();
            return true;
        }
        catch (error) {
            if (!(error instanceof WebAssembly.Exception))
                throw error;
            escape = { error };
            return false;
        }
    }
    function copy_bytes(destination_memory, destination, source_memory, source, length) {
        const to = memory_bytes(destination_memory, destination, length);
        const from = memory_bytes(source_memory, source, length);
        if (!to || !from)
            return length;
        try {
            to.set(from);
            return 0;
        }
        catch {
            return length;
        }
    }
    // How many of the `length` bytes at `address` lie inside user memory. Like
    // a range that runs into an unmapped page, a range that runs off the end
    // of linear memory transfers up to the end: callers such as
    // generic_perform_write() rely on a short copy to make progress.
    function user_extent(address, length) {
        assert(context);
        const size = context.blk ? context.blk.size : context.memory.buffer.byteLength;
        return address < size ? Math.min(length, size - address) : 0;
    }
    function user_atomic_word(uaddr) {
        const address = uaddr >>> 0;
        if (!context || (address & 3) !== 0)
            return null;
        const bytes = memory_bytes(context.memory, address + at(), Int32Array.BYTES_PER_ELEMENT);
        return bytes ? new Int32Array(bytes.buffer, bytes.byteOffset, 1) : null;
    }
    function write_kernel_u32(addr, value) {
        const bytes = memory_bytes(kernel_memory, addr >>> 0, Uint32Array.BYTES_PER_ELEMENT);
        if (!bytes)
            return false;
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(0, value, true);
        return true;
    }
    function call_start() {
        assert(instance);
        if (waliOf.has(instance)) { waliOf.get(instance).run(); return; }
        const { _start } = instance.exports;
        assert(typeof _start === "function", "_start not found");
        _start();
        throw new Error("_start reached the end without exiting");
    }
    let call_entry = call_start, helper_at = 0, pending_exec = null;
    const late = () => { if (!instance && context && helper_at) { context.blk?.acquire(); instance = instantiate(context); const p = instance.exports.__stack_pointer; if (p) p.value = helper_at + 2 * 65536 - 16; } };
    function instantiate(context) {
        const kernel_instance = get_kernel_instance();
        // Unset while the start function runs, during construction.
        let created = null;
        if (isWali(context.module)) {
            const w = makeWali(context.module, context.memory, kernel_instance.exports.syscall, context.blk, context.dl);
            created = new WebAssembly.Instance(context.module, w.imports(typesOf(context.module)));
            if (context.blk) { context.blk.g = context.blk.l = -1; context.blk.sides = []; }   // a block can get a second instance now
            w.attach(created); waliOf.set(created, w);
            if (context.blk) { const b = context.blk; b.inst = created; b.sync(); if (created.exports.__blk_start) created.exports.__blk_start(); b.release(); }
            if (fast && context.fresh) { context.blk?.acquire(); context.top = fast.top_of(context, created); const have = sizeOf(context); context.blk?.release(); if (have > context.fresh * 65536) w.addRoom(context.fresh * 65536, have - context.fresh * 65536); }
            w.copySiginfo = (to) => kernel_instance.exports.copy_siginfo(to);
            return created;
        }
        created = new WebAssembly.Instance(context.module, {
            env: { memory: context.memory },
            linux: {
                // A direct wasm-to-wasm link with no JS frame. The kernel calls
                // user.unwind when an exec in place replaced this instance.
                syscall: kernel_instance.exports.syscall,
                get_thread_area: kernel_instance.exports.get_thread_area,
                copy_siginfo: (to) => {
                    const result = kernel_instance.exports.copy_siginfo(to);
                    // An image prepared for exec has no handler of its own yet: its
                    // start function must not report for the handler that is execing.
                    if (instance !== created)
                        return result;
                    const current = siginfo_copy_results.length - 1;
                    if (current >= 0)
                        siginfo_copy_results[current] = result;
                    return result;
                },
            },
        });
        return created;
    }
    function release_successor(state) {
        if (!successor)
            return;
        Atomics.store(successor, EXEC_HANDOFF, state);
        Atomics.notify(successor, EXEC_HANDOFF);
        successor = null;
    }
    // For host work done on top of guest frames. Halts and guest exceptions
    // (C++ throws, longjmp out of a signal handler) keep going; anything else
    // becomes a trap, so the guest cannot catch it and run on.
    function guest_safe(error) {
        if (error === HALT_USER || error === HALT_KERNEL)
            return error;
        if (error instanceof WebAssembly.Exception)
            return error;
        return uncatchable(error);
    }
    // Looks up a guest function pointer the kernel is about to call.
    function user_function(fn, length, message = "Invalid function signature") {
        assert(instance);
        const { __indirect_function_table } = instance.exports;
        assert(__indirect_function_table instanceof WebAssembly.Table, "Invalid function table");
        const f = __indirect_function_table.get(user_word_number(fn));
        assert(typeof f === "function" && f.length === length, message);
        return f;
    }
    return {
        get context() {
            return context;
        },
        dlState(fork) {
            return waliOf.get(instance)?.dlState(fork);
        },
        prepare() {
            if (context)
                instance = instantiate(context);
        },
        adopt(c, program) { context = c; instance = program; },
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
        take_exec_image() {
            const image = pending_image;
            pending_image = null;
            return image;
        },
        set_successor(control) {
            assert(!successor, "exec successor already spawned");
            successor = control;
        },
        imports: {
            // program management:
            compile_begin(size) {
                pending_module_bytes = null;
                pending_image = null;
                pending_context = null;
                pending_instance = null;
                try {
                    if (fast) { fast.images.begin(size >>> 0); pending_module_bytes = true; return 0; }
                    pending_module_bytes = new Uint8Array(size >>> 0);
                    return 0;
                }
                catch {
                    return -12; // out of memory
                }
            },
            compile_write(buf, offset, size) {
                const source = buf >>> 0;
                const destination = offset >>> 0;
                const length = size >>> 0;
                const kernel_buffer = kernel_memory.buffer;
                if (fast) return pending_module_bytes ? fast.images.write(kernel_buffer, source, destination, length) : -22;
                if (!pending_module_bytes ||
                    source > kernel_buffer.byteLength - length ||
                    destination > pending_module_bytes.length - length) {
                    return -22; // invalid argument
                }
                pending_module_bytes.set(new Uint8Array(kernel_buffer, source, length), destination);
                return 0;
            },
            compile_end(maximum_memory_pages) {
                let bytes = pending_module_bytes;
                pending_module_bytes = null;
                if (!bytes)
                    return -22; // invalid argument
                const rlimit_pages = maximum_memory_pages >>> 0;
                let original = null;
                if (fast) {
                    const h = fast.images.hit();
                    if (h) { const max = Math.min(h.max, rlimit_pages); if (max < h.min) return -12; pending_image = { module: h.module, minimum_pages: h.min, maximum_pages: max }; return 0; }
                    original = bytes = fast.images.take();
                }
                let module;
                let minimum;
                let maximum;
                try {
                    let memories = read_wasm_memories(bytes);
                if (memories.definitions.length === 1 && memories.imports.length === 0) { bytes = importMemory(bytes); memories = read_wasm_memories(bytes); }
                bytes = exportTable(bytes);
                    const memory_import = memories.imports[0];
                    if (memories.definitions.length !== 0 ||
                        memories.imports.length !== 1 ||
                        !memory_import ||
                        memory_import.module !== "env" ||
                        memory_import.name !== "memory" ||
                        memory_import.type.address !== "i32" ||
                        !memory_import.type.shared ||
                        memory_import.type.maximum === undefined) {
                        return -8; // exec format error
                    }
                    module = new WebAssembly.Module(bytes);
                    if (!isWali(module) && !user_module_imports_supported(module, bytes, memory_import.type.address)) {
                        return -8; // exec format error
                    }
                    minimum = Number(memory_import.type.minimum);
                    maximum = Math.min(Number(memory_import.type.maximum), rlimit_pages);
                    const bi = pool && blockInfo(module); if (bi) { minimum = bi[0]; maximum = Math.min(bi[1], rlimit_pages); }
                    if (fast) { fast.cap = bi ? bi[1] : Number(memory_import.type.maximum);  fast.images.store(original, module, minimum, fast.cap); freeBytes(original, bytes); }
                }
                catch {
                    return -8; // exec format error
                }
                if (maximum < minimum)
                    return -12; // out of memory
                // The worker that uses the memory allocates it, so that it is the
                // only one that ever references it: the successor, or this worker
                // for an exec in place.
                pending_image = { module, minimum_pages: minimum, maximum_pages: maximum };
                return 0;
            },
            compile_abort() {
                pending_module_bytes = null;
                pending_image = null;
                const unused = pending_exec?.next || pending_context; pending_context = null;
                pending_instance = null; pending_exec = null; if (fast) fast.discard(unused, context);
                release_successor(HANDOFF_ABORT);
            },
            exec_handoff() {
                if (fast) { assert(pending_exec, "exec handoff without an image"); pending_exec.go = true; throw HALT_KERNEL; }
                assert(successor, "exec handoff without a successor");
                release_successor(HANDOFF_RUN);
                // The successor now runs on the task's kernel stack.
                quit();
                throw HALT_KERNEL;
            },
            exec_prepare() {
                const image = pending_image;
                pending_image = null;
                if (!image)
                    return -22; // invalid argument
                let next;
                try {
                    next = (fast && fast.memory_for(image, null)) || blockMemory(image) || {
                        module: image.module,
                        ...allocate_shared_memory(image.minimum_pages, image.maximum_pages),
                    };
                }
                catch {
                    return -12; // out of memory
                }
                // Instantiate now, so that a failure, such as a data segment past
                // the memory, fails the exec rather than the task.
                try {
                    pending_instance = next.program || instantiate(next); next.program = null;
                }
                catch {
                    if (fast) fast.discard(next, context);
                    return -8; // exec format error
                }
                pending_context = next;
                return 0;
            },
            exec_instantiate() {
                assert(pending_context && pending_instance, "exec in place without a prepared image");
                leave(); myBlock = pending_context.blk || null;
                if (fast) { myBlock = null; release_share(context); helper_at = 0; }
                context = pending_context;
                instance = pending_instance;
                pending_context = null;
                pending_instance = null;
                // An escape from the replaced image has nowhere to go.
                escape = null;
                call_entry = call_start;
            },
            unwind() {
                // The kernel's syscall export calls this once an exec in place has
                // replaced the instance whose frames are still beneath it.
                throw HALT_USER;
            },
            call() {
                try {
                    call_entry();
                }
                catch (error) {
                    if (error === HALT_USER)
                        return 1;
                    if (error === HALT_KERNEL)
                        throw error;
                    console.error("error running user module:", error);
                    if (context?.blk) while (context.blk.held > 0) context.blk.release();
                    if (waliOf.has(instance)) { const K = get_kernel_instance().exports.syscall; K(129 /* kill */, K(172 /* getpid */, 0, 0, 0, 0, 0, 0), 11 /* SIGSEGV */, 0, 0, 0, 0); K(94 /* exit_group: it had a handler */, 139, 0, 0, 0, 0, 0); }
                }
                return 0;
            },
            switch_entry(fn, arg) {
                // This is called if this thread was created by a clone call,
                // so its entrypoint is a user-specified function.
                // The worker prepares an instance sharing the parent's user context
                // before the kernel enters this callback.
                assert(context);
                if (!instance && (fn >>> 0) !== VFORK_ENTRY) instance = instantiate(context);
                call_entry = () => {
                    if (!instance) { helper_at = arg >>> 0; makeWali(context.module, context.memory, get_kernel_instance().exports.syscall, context.blk).vforkChild(arg); return; }
                    if (waliOf.has(instance) && (fn >>> 0) === FORK_ENTRY) { waliOf.get(instance).forkChild(arg); return; }
                    if (waliOf.has(instance) && (fn >>> 0) === THREAD_ENTRY) { waliOf.get(instance).threadChild(arg); return; }
                    if (waliOf.has(instance) && (fn >>> 0) === VFORK_ENTRY) { waliOf.get(instance).vforkChild(arg); return; }
                    user_function(fn, 1)(arg);
                    // throw new Error("thread entrypoint reached the end without exiting");
                    console.warn("thread entrypoint reached the end without exiting");
                };
            },
            rethrow() {
                // The kernel's syscall export calls this after the syscall that ran
                // an escaping handler has returned through the kernel.
                assert(escape, "no signal handler escape to rethrow");
                const { error } = escape;
                escape = null;
                throw error;
            },
            // signal handling:
            // Signal handlers run on top of the interrupted guest's frames, so a
            // bad handler must not surface there as a catchable error.
            call_signal_handler(fn, sig) {
                try {
                    late();
                    const w = waliOf.get(instance);
                    const f = w ? instance.exports.__indirect_function_table.get(w.handlerOf(fn)) : user_function(fn, 1);
                    return run_handler(() => (w ? w.callHandler(f, sig) : f(sig))) ? 0 : WASM_HANDLER_ESCAPED;
                }
                catch (error) {
                    throw guest_safe(error);
                }
            },
            call_siginfo_handler(trampoline, fn, sig) {
                siginfo_copy_results.push(null);
                let halted = false;
                try {
                    try {
                        late();
                        const w = waliOf.get(instance);
                        if (w) { const h = instance.exports.__indirect_function_table.get(w.handlerOf(fn)); return run_handler(() => w.callHandler(h, sig, w.copySiginfo)) ? 0 : WASM_HANDLER_ESCAPED; }
                        const f = user_function(trampoline, 2, "Invalid siginfo trampoline");
                        if (!run_handler(() => f(fn, sig)))
                            return WASM_HANDLER_ESCAPED;
                    }
                    catch (error) {
                        throw guest_safe(error);
                    }
                    return siginfo_copy_results.at(-1) ?? -22;
                }
                catch (error) {
                    // After exec_handoff(), the successor owns the task: this worker
                    // must not run kernel code again.
                    halted = error === HALT_KERNEL;
                    throw error;
                }
                finally {
                    // Non-local exits can unwind the kernel callback before its C cleanup.
                    try {
                        if (!halted)
                            get_kernel_instance().exports.clear_siginfo();
                    }
                    finally {
                        siginfo_copy_results.pop();
                    }
                }
            },
            // memory:
            read(to, from, n) {
                const length = n >>> 0;
                if (!context)
                    return length;
                const source = from >>> 0;
                const copied = user_extent(source, length);
                return (length - copied + copy_bytes(kernel_memory, to >>> 0, context.memory, source + at(), copied));
            },
            write(to, from, n) {
                const length = n >>> 0;
                if (!context)
                    return length;
                const destination = to >>> 0;
                const copied = user_extent(destination, length);
                return (length -
                    copied +
                    copy_bytes(context.memory, destination + at(), kernel_memory, from >>> 0, copied));
            },
            write_zeroes(to, n) {
                const length = n >>> 0;
                if (!context)
                    return length;
                const address = to >>> 0;
                const cleared = user_extent(address, length);
                const destination = memory_bytes(context.memory, address + at(), cleared);
                if (!destination)
                    return length;
                try {
                    destination.fill(0);
                    return length - cleared;
                }
                catch {
                    return length;
                }
            },
            futex_atomic_op(oldval, uaddr, op, oparg) {
                const word = user_atomic_word(uaddr);
                if (!word)
                    return -14; // bad address
                let old;
                switch (op) {
                    case 0: // FUTEX_OP_SET
                        old = Atomics.exchange(word, 0, oparg);
                        break;
                    case 1: // FUTEX_OP_ADD
                        old = Atomics.add(word, 0, oparg);
                        break;
                    case 2: // FUTEX_OP_OR
                        old = Atomics.or(word, 0, oparg);
                        break;
                    case 3: // FUTEX_OP_ANDN
                        old = Atomics.and(word, 0, ~oparg);
                        break;
                    case 4: // FUTEX_OP_XOR
                        old = Atomics.xor(word, 0, oparg);
                        break;
                    default:
                        return -38; // function not implemented
                }
                return write_kernel_u32(oldval, old) ? 0 : -14; // bad address
            },
            futex_atomic_cmpxchg(oldval, uaddr, expected, replacement) {
                const word = user_atomic_word(uaddr);
                if (!word)
                    return -14; // bad address
                const old = Atomics.compareExchange(word, 0, expected, replacement);
                return write_kernel_u32(oldval, old) ? 0 : -14; // bad address
            },
        },
    };
}
/**
 * Moves the user context out of the init message, copying it first for a
 * COPY clone or allocating it for an exec successor. Returns undefined if
 * that failed.
 */
function take_user_context(init) {
    // The event that delivered the message keeps it reachable for the worker's
    // lifetime, so clear the references there.
    const { user, copy, exec } = init;
    init.user = null;
    if (exec) {
        assert(!user && !copy, "exec successor with a user context");
        try {
            return blockMemory(exec) || {
                module: exec.module,
                ...allocate_shared_memory(exec.minimum_pages, exec.maximum_pages),
            };
        }
        catch {
            return undefined;
        }
    }
    if (!user) {
        assert(!copy, "user memory copy without a user context");
        return null;
    }
    if (user.block !== undefined) {
        const blk = new Block(pool, user.block, user.maximum_pages), make = (b) => ({ module: user.module, dl: user.dl, memory: pool.memory, maximum_pages: user.maximum_pages, blk: b });
        if (user.dl && copy) user.dl.fork = true;
        blk.acquire(); if (!copy) return make(blk);
        const id = pool.alloc(blk.size / 65536, user.block); blk.release(); if (id < 0) return undefined;
        const mine = new Block(pool, id, user.maximum_pages); if (pool.allocOut) mine.acquire(); else mine.held = 1; return make(mine);
    }
    user.memory.grow(0);
    if (user.dl && copy) user.dl.fork = true;
    if (!copy)
        return user;
    // fork.c permits COPY only for a single-user mm, and the parent sleeps in
    // the kernel until this worker reports, so the source is stable. Allocate
    // here so the private backing store is owned by the destination isolate,
    // not the long-lived parent.
    try {
        const source = memory_bytes(user.memory, 0);
        if (!source)
            throw new RangeError("invalid source memory");
        const copied = allocate_shared_memory(source.byteLength / 0x10000, user.maximum_pages);
        const destination = memory_bytes(copied.memory, 0, source.byteLength);
        if (!destination)
            throw new RangeError("invalid destination memory");
        destination.set(source);
        return { module: user.module, dl: user.dl, ...copied };
    }
    catch {
        return undefined;
    }
}
/**
 * Reports a COPY clone's or exec successor's result to the kernel, which is
 * sleeping on the spawn wait: store it, then raise the wait's irq.
 */
function report_spawn(memory, wait, status, instance) {
    const words = new Int32Array(memory.buffer, wait >>> 0, 2);
    const irq = words[1];
    Atomics.store(words, 0, status);
    if (instance)
        instance.exports.trigger_irq(irq);
    // Without a kernel instance, the page raises it.
    else
        postMessage({ type: "trigger_irq", irq });
}
function start(init) {
    globalThis.__penguinNodeThread = init.pnode || null;
    if (init.fleet) { start_fast(init); return; }
    const { fn, arg, vmlinux, memory, exec, spawn_wait } = init;
    // Refresh every WebAssembly.Memory received across a worker boundary
    // immediately, including any future additions to InitMessage. Chromium can
    // retain the fixed-length buffer wrapper captured before another isolate
    // grows it; grow(0) refreshes the wrapper before constructing any views.
    memory.grow(0);
    // A failed copy or allocation fails the clone or execve with ENOMEM, before
    // execve's point of no return.
    if (init.pool) { poolRaw = init.pool; pool = new Pool(poolRaw); }
    const context = take_user_context(init);
    myBlock = context?.blk || null;
    const copied = init.copy;
    const user = user_imports({
        kernel_memory: memory,
        get_kernel_instance: () => instance,
        context: context ?? null,
    });
    for (const k of ["read", "write", "write_zeroes", "futex_atomic_op", "futex_atomic_cmpxchg"]) { const f = user.imports[k];
        user.imports[k] = (...a) => { const b = user.context?.blk; if (!b) return f(...a); b.acquire(); try { return f(...a); } finally { b.release(); } }; }
    let instance;
    try {
        instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));
    }
    catch (error) {
        if (spawn_wait === null)
            throw error;
        report_spawn(memory, spawn_wait, -12);
        quit();
        return;
    }
    try {
        if (context === undefined)
            throw new RangeError("user memory allocation failed");
        user.prepare();
    }
    catch (error) {
        if (spawn_wait === null)
            throw error;
        report_spawn(memory, spawn_wait, -12, instance);
        quit();
        return;
    }
    if (spawn_wait !== null)
        report_spawn(memory, spawn_wait, 1, instance);
    if (exec) {
        // The execing worker still runs on the task's kernel stack. Wait in JS,
        // so this worker runs no kernel code until that worker has left.
        let handoff;
        while ((handoff = Atomics.load(exec.control, EXEC_HANDOFF)) === HANDOFF_WAIT) {
            Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT);
        }
        if (handoff !== HANDOFF_RUN) {
            quit();
            return;
        }
    }
    try {
        instance.exports.__indirect_function_table.get(fn >>> 0)(arg);
    }
    catch (error) {
        if (error === HALT_KERNEL)
            return;
        throw error;
    }
}
/** One less worker that uses the memory of the program that lent it. */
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
    // A memory for the program in `image`: the spare one, or (exec) the caller's own when nobody else uses it. null: allocate one.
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
        crew.send({ type: "init", fleet: true, fn, arg, user, copy: kind === UserMemory.Copy, vfork, spawn_wait, pnode: globalThis.__penguinNodeNext || undefined });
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
    globalThis.__penguinNodeThread = init.pnode || null;
    const { fn, arg, spawn_wait, vfork } = init, { memory } = fast.m, { user, instance } = fast.next;
    fast.next = null; fast.user = user; fast.ended = false; fast.kthread = !init.user; fast.hibRec = null;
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
    fast.hibWoke = init.hib || null; if (init.hib) hibRewind(instance, init.hib);
    for (let next = { fn, arg }; next; next = user.take_exec()) {
        if (next.fn !== fn) fast.kthread = false;
        try { instance.exports.__indirect_function_table.get(next.fn >>> 0)(next.arg);
            if (fast.hibRec && hibUnwound(instance)) { postMessage({ type: "hib", what: "sleep", rec: { ...fast.hibRec, fn, arg } }); fast.hibRec = null; fast.kthread = false; fast.ended = true; break; } }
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
function worker_imports(m, user) { const o = worker_imports0(m, user); o.kernel.hib_wait = hibWait(m.memory, m.hib || null, postMessage, fast && m.hib ? { instance: () => user.kernel_instance(), kthread: () => fast.kthread === true, sleep: (r) => { fast.hibRec = r; }, woke() { const r = fast.hibWoke; fast.hibWoke = null; if (r) postMessage({ type: "hib", what: "woke", ms: performance.now() + performance.timeOrigin - r.tWake }); } } : null); return o; }
function worker_imports0({ vmlinux, memory }, user) {
    return {
        env: { memory },
        boot: {
            get_devicetree: unavailable,
            get_initramfs: unavailable,
        },
        user: user.imports,
        kernel: kernel_imports({
            is_worker: true,
            memory,
            spawn_worker(fn, arg, name, user_memory, context, spawn_wait) {
                if (fast) return fast.spawn(fn, arg, user_memory, context, spawn_wait);
                let exec = null;
                if (user_memory === UserMemory.Exec) {
                    const image = user.take_exec_image();
                    if (!image)
                        return -22; // invalid argument
                    exec = { ...image, control: new Int32Array(new SharedArrayBuffer(4)) };
                }
                if (context?.block !== undefined && user_memory === UserMemory.Share) pool.ref(context.block);
                const direct = new MessageChannel();
                postMessage({
                    type: "spawn_worker",
                    name,
                    port: direct.port1,
                }, [direct.port1]);
                direct.port2.postMessage({
                    type: "init",
                    fn,
                    arg,
                    vmlinux,
                    pool: poolRaw,
                    memory,
                    user: context,
                    copy: user_memory === UserMemory.Copy,
                    spawn_wait,
                    exec,
                    pnode: globalThis.__penguinNodeNext || undefined,
                });
                // Never wait here: the new worker may not start until another worker
                // exits. For COPY and EXEC the kernel sleeps on spawn_wait, which the
                // new worker completes; an exec that fails later aborts the successor.
                if (exec)
                    user.set_successor(exec.control);
                return 0;
            },
            boot_console_write(message) {
                postMessage({ type: "boot_console_write", message });
            },
            boot_console_close() {
                postMessage({ type: "boot_console_close" });
            },
            terminate_machine(reason) {
                postMessage({ type: "terminate_machine", reason });
            },
            run_on_main(fn, arg) {
                postMessage({ type: "run_on_main", fn, arg });
            },
            get_user_context() {
                const c = user.context; if (!c) return c; const dl = user.dlState(false);
                if (fast) return c;
                return c.blk ? { module: c.module, maximum_pages: c.maximum_pages, block: c.blk.id, dl } : { module: c.module, memory: c.memory, maximum_pages: c.maximum_pages, dl };
            },
            worker_exit() {
                if (fast) { fast.ended = true; return "kept"; }
                leave();
                postMessage({ type: "worker_exit" });
            },
        }),
        virtio: {
            set_features: unavailable,
            setup: unavailable,
            reset: unavailable,
            enable_vring: unavailable,
            disable_vring: unavailable,
            notify: unavailable,
        },
    };
}
listen_endpoint(endpoint, {
    message(raw) {
        const message = raw;
        if (message.type === "setup") { setup_fast(message); return; }
        if (message.type === "link") { fast.crew.link(message.port, start_fast); return; }
        if (message.type === "module") { fast.images.add(message.i, message.module); return; }
        if (message.type === "module_drop") { fast.images.forget(); return; }
        if (message.type === "rest") { fast_rest(); return; }
        if (message.type === "lib") { (globalThis.__penguinLd ||= new Map()).set(message.k, message.v); return; }
        // Initial workers receive InitMessage directly from the page. Workers
        // spawned by another worker receive their InitMessage over this port, which
        // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
        if (message.type === "forwarded_init") {
            const { port } = message;
            const stop_listening = listen_endpoint(port, {
                message(data) {
                    stop_listening();
                    port.close();
                    start(data);
                },
            });
            port.start();
            return;
        }
        start(message);
    },
});

function typesOf(module) {
    let t = waliSigs.get(module); if (t) return t;
    t = new Map(); for (const i of WebAssembly.Module.imports(module)) if (i.kind === "function") {
        const i32 = i.module !== "wali" || !i.name.startsWith("SYS_") || i.name === "SYS_posix_spawn";
        t.set(i.module + "\0" + i.name, i32 ? "->i32" : "->i64"); }
    waliSigs.set(module, t); return t;
}
