# Hybrid, step 3: thread-capable programs (python, sqlite, rsync...) run on the in-process lane
# too. Their main thread stays in-process; each pthread is a worker over the SAME shared memory,
# served by this kernel thread like any worker thread (futexes are the kernel's own table, so an
# in-process waiter and a worker waker meet there). No package names: a program is eligible when
# its loop-checked copy builds. python -I hybrid3.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""  // the in-process lane's copy (HYBRID): threads cannot run there (git copes with EAGAIN)
  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) {
    try {
      const thr = WebAssembly.Module.imports(modCache.get(key)).some((i) => i.name === '__wasm_thread_spawn' || i.name === 'thread-spawn');
      const ib = (!thr || /(^|\\/)git[-.]/.test(key)) ? irqInstrument(b) : null;
      if (ib) modIrq.set(key, new WebAssembly.Module(ib));
    } catch (_) {}
  }""",
"""  // the in-process lane's copy (HYBRID); a thread it starts runs on a worker (threadSpawn)
  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) {
    try { const ib = irqInstrument(b); if (ib) modIrq.set(key, new WebAssembly.Module(ib)); } catch (_) {}
  }""")

rep("""    entry = entry || 'wasi_thread_start';
    if (this._inproc) {""",
"""    entry = entry || 'wasi_thread_start';
    // HYBRID: an in-process process on a COI page starts its threads on workers over its shared
    // memory, exactly as a worker process does; only its main thread stays on the lane.
    let plan = this._plan;
    if (this._inproc && !INPROC && HYBRID && this.memory && this.memory.buffer instanceof SharedArrayBuffer) {
      if (!this._thrPlan) { try { this._thrPlan = this._workerPlan(modCache.get(this.modKey)); } catch (_) { this._thrPlan = null; } }
      if (this._thrPlan && this._thrPlan.memory === this.memory) {
        plan = this._thrPlan;
        if (!this._bulk) { try { this._bulk = new SharedArrayBuffer(1 << 20, { maxByteLength: 64 << 20 }); } catch (_) { this._bulk = new SharedArrayBuffer(32 << 20); } }
        const table = this.inst && this.inst.exports.__indirect_function_table;
        if (this.dlRecs && this.dlRecs.length) this.dlState = { t: 'dl-state', tableLen: table ? table.length : 0, dl: this.dlRecs.slice(), table: [...(this.tableLog || new Map())] };
        hybStats.thrInproc = (hybStats.thrInproc | 0) + 1;
      }
    }
    if (this._inproc && plan === this._plan) {""")
rep("""    const plan = this._plan, mod = modCache.get(this.modKey);
    if (!plan || !mod || !this.memory) return -1;""",
"""    const mod = modCache.get(this.modKey);
    if (!plan || !mod || !this.memory) return -1;""")

# the in-process main's syscalls run as the main thread (a worker thread's serve may have left curTid)
rep("""      wali[name] = new WebAssembly.Suspending((...a2) => {
        if (IRQ_I32) Atomics.store(IRQ_I32, 0, 0);""",
"""      wali[name] = new WebAssembly.Suspending((...a2) => {
        if (IRQ_I32) Atomics.store(IRQ_I32, 0, 0);
        if (S._threads && S._threads.length) S.curTid = 0;""")
rep("""            else if (blocking || ((sysname === 'fcntl' || sysname === 'flock') && lockWaits(sysname, a2))) v = await Promise.race([S_await(S, sysname, map(a2)), S._goneP]);""",
"""            else if (blocking || ((sysname === 'fcntl' || sysname === 'flock') && lockWaits(sysname, a2))) { v = await Promise.race([S_await(S, sysname, map(a2)), S._goneP]); if (S._threads && S._threads.length) S.curTid = 0; }""")

# the process ends (exit_group from any thread, or its main returns): its thread workers go too
rep("""    if (this._inproc) {
      // No worker to terminate: the guest unwinds at its next syscall boundary""",
"""    if (this._inproc) {
      for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }
      // No worker to terminate: the guest unwinds at its next syscall boundary""")
rep("""    if (!this._inproc) return;
    this.inst = null; this.sharedMem = null;""",
"""    if (!this._inproc) return;
    for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }
    this.inst = null; this.sharedMem = null;""")
open(p, 'wb').write(s.encode()); print('hybrid3 patched', p)
