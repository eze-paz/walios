# Hybrid, step 2: the in-process lane runs loop-checked modules (irqInstrument), so a loop
# without syscalls can still be interrupted/killed. Only modules that take the rewrite (and have
# no threads, git excepted) are eligible for the lane. python -I hybrid2.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
irq = open('C:/w/bench-ri/irq-kernel.js', 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("const QUANTUM_MS = 10;", irq + "const QUANTUM_MS = 10;")

rep("""  modCache.set(key, new WebAssembly.Module(b));
  modSigs.set(key, parseImportSigs(b));""",
"""  modCache.set(key, new WebAssembly.Module(b));
  // the in-process lane's copy (HYBRID): threads cannot run there (git copes with EAGAIN)
  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) {
    try {
      const thr = WebAssembly.Module.imports(modCache.get(key)).some((i) => i.name === '__wasm_thread_spawn' || i.name === 'thread-spawn');
      const ib = (!thr || /(^|\\/)git[-.]/.test(key)) ? irqInstrument(b) : null;
      if (ib) modIrq.set(key, new WebAssembly.Module(ib));
    } catch (_) {}
  }
  modSigs.set(key, parseImportSigs(b));""")

# eligibility = a loop-checked module exists
a0 = s.index("const hybThreadCap = new Map();")
a1 = s.index("// is par parked in a wait4")
s = s[:a0] + "const hybWorkerOnly = (P) => !modIrq.has(P.modKey);\n" + s[a1:]

rep("""    const mod = modCache.get(this.modKey);
    if (!mod) { post(`[host] no module for ${this.modKey}\\n`, 2); this.retire(); return 127; }""",
"""    const mod = inprocMod(this.modKey);
    if (!mod) { post(`[host] no module for ${this.modKey}\\n`, 2); this.retire(); return 127; }""")
rep("""  _spawnForkChildInProc(childPid) {
    const mod = modCache.get(this.modKey);""",
"""  _spawnForkChildInProc(childPid) {
    const mod = inprocMod(this.modKey);""")

rep("""    const wali = imp.wali;
    const asyncifyCap = WebAssembly.Module.exports(mod).some((e) => e.name === 'asyncify_start_unwind');""",
"""    const wali = imp.wali;
    if (WebAssembly.Module.imports(mod).some((i) => i.module === 'wali' && i.name === 'irq')) wali.irq = irqMemory();
    const asyncifyCap = WebAssembly.Module.exports(mod).some((e) => e.name === 'asyncify_start_unwind');""")
rep("""      wali[name] = new WebAssembly.Suspending((...a2) => {
        S.syscalls++; syscallTotal++;""",
"""      wali[name] = new WebAssembly.Suspending((...a2) => {
        if (IRQ_I32) Atomics.store(IRQ_I32, 0, 0);
        S.syscalls++; syscallTotal++;""")
open(p, 'wb').write(s.encode()); print('hybrid2 patched', p)

# hybrid: an in-process start that runs out of memory starts on a worker instead
s = open(p, 'rb').read().decode()
rep("""    try { this.inst = new WebAssembly.Instance(mod, this._makeInProcImports(mod)); }
    catch (e) { const s = String((e && e.message) || e); const oom = oomNote(s);""",
"""    try { this.inst = new WebAssembly.Instance(mod, this._makeInProcImports(mod)); }
    catch (e) { const s = String((e && e.message) || e); const oom = oomNote(s);
      if (oom && HYBRID && !INPROC && !this._hybRetried) { this._hybRetried = true; this.inst = null; procCount--; hybStats.oomW = (hybStats.oomW | 0) + 1; return this.runInWorker(); }""")
open(p, 'wb').write(s.encode()); print('hybrid2: oom -> worker')

# hybrid: in-process memories are freed when the program exits or execs (V8 reserves address
# space per wasm memory and only a GC returns it), and programs that mostly run in-process
# keep 1 spare worker, not 4
s = open(p, 'rb').read().decode()
rep("const SPARE_POOL = (lim) => (LOWMEM ? 0 : (!lim || lim.initial <= 160 ? 4 : 1));",
    "const SPARE_POOL = (lim, key) => (LOWMEM ? 0 : (key && HYBRID && !INPROC && modIrq.has(key)) ? 1 : (!lim || lim.initial <= 160 ? 4 : 1));")
rep("  while (list.length < SPARE_POOL(lim)) {", "  while (list.length < SPARE_POOL(lim, modKey)) {")
rep("        if (e instanceof ReplacedError) { const code = await e.task;",
    "        if (e instanceof ReplacedError) { this._inprocRelease(); const code = await e.task;")
rep("""  retire() {
    if (lockTab.size)""", """  _inprocRelease() {   // drop this image's memory (the address space comes back at the next GC)
    if (!this._inproc) return;
    this.inst = null; this.sharedMem = null; this.memory = DEAD_MEM; this.membuf = null; this.u8 = null; this.dv = null; this.refresh();
  }
  retire() {
    this._inprocRelease();
    if (lockTab.size)""")
rep("const modIrq = new Map();", "const DEAD_MEM = { buffer: new ArrayBuffer(0) };\nconst modIrq = new Map();")
open(p, 'wb').write(s.encode()); print('hybrid2: release + spares')
