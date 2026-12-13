# Hybrid engine: on a COI page, a process runs in-process (JSPI, on the kernel thread) when
# nothing else could need the CPU while it runs, and on a worker otherwise.
# python -I hybrid.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("engine: INPROC ? 'inproc' : 'workers', cores:", "engine: INPROC ? 'inproc' : 'workers', hyb: hybStats, cores:")

rep("const QUANTUM_MS = 10;",
"""// HYBRID (COI pages): each new program picks its engine when it starts. In-process (no worker
// start, no syscall round trips: about half the time of a worker for short commands) only when
// nothing could need the CPU beside it: no live process outside its own line (itself, its
// parent, theirs...), its parent blocked in wait4 for it (a foreground command, not `cmd &`),
// and no threads (thread-capable modules always get a worker; git copes with EAGAIN). A
// program that spins without syscalls holds the kernel thread; with no one else to serve and
// its waiter parked, only kills/timeouts are late (see the notes on the branch).
const HYBRID = !(self.WALI_HYBRID === 0);
const HYB_DECIDE_MS = 15;   // how long a new program waits for its parent to block in wait4
let hybStats = { inproc: 0, worker: 0, forkW: 0, why: '' };
function laneIdle(pid) {
  const line = new Set(); for (let q = pid, n = 0; q && n < 64 && !line.has(q); n++) { line.add(q); const P = procs.get(q); q = P ? P.ppid : 0; }
  for (const P of procs.values()) {
    if (line.has(P.pid) || P._dead !== undefined) continue;
    hybStats.why = P.pid + ':' + (P.modKey || '?'); return false;
  }
  return true;
}
const hybThreadCap = new Map();
function hybWorkerOnly(P) {
  if (hybThreadCap.has(P.modKey)) return hybThreadCap.get(P.modKey);
  const mod = modCache.get(P.modKey); if (!mod) return true;
  const thr = WebAssembly.Module.imports(mod).some((i) => i.name === '__wasm_thread_spawn' || i.name === 'thread-spawn');
  const v = thr && !/(^|\\/)git[^/]*$/.test(String(P.modKey).replace(/\\.wasm$/, '')) && !/git-[0-9]/.test(P.modKey);
  hybThreadCap.set(P.modKey, v); return v;
}
// is par parked in a wait4 that this child's exit ends?
function hybWaitsFor(par, pid) {
  const w = par._w4t; if (w === undefined) return false;
  return w === pid || (w <= 0 && par.childTasks && par.childTasks.size === 1 && par.childTasks.has(pid));
}
const QUANTUM_MS = 10;""")

# wait4: park marker + wake deferred children
rep("""      if (a[2] & 1) return 0n; // WNOHANG
      const w = await S.sigRace(res => S.waitWaiters.push(() => res('ev')));""",
"""      if (a[2] & 1) return 0n; // WNOHANG
      S._w4t = want; if (S._hybW && S._hybW.length) for (const f of S._hybW.slice()) f();
      let w; try { w = await S.sigRace(res => S.waitWaiters.push(() => res('ev'))); } finally { S._w4t = undefined; }""")

# any other blocking syscall of the parent: its deferred children go to workers now
rep("""  async sysAsync(name, a) {
    const S = this;""",
"""  async sysAsync(name, a) {
    const S = this;
    if (S._hybW && S._hybW.length && name !== 'wait4') for (const f of S._hybW.slice()) f(false);""")

rep("  run() { return INPROC ? this.runInProc() : this.runInWorker(); }",
"""  run() {
    if (INPROC) return this.runInProc();
    if (!HYBRID || !INPROC_AVAILABLE || hybWorkerOnly(this)) { hybStats.worker++; return this.runInWorker(); }
    return this._hybPlace();
  }
  async _hybPlace() {
    await null;   // startProcess may still be setting ppid
    const inproc = await this._hybDecide();
    if (inproc && laneIdle(this.pid)) { hybStats.inproc++; return this.runInProc(); }
    hybStats.worker++; return this.runInWorker();
  }
  _hybDecide() {
    if (!laneIdle(this.pid)) return false;
    const par = this.ppid ? procs.get(this.ppid) : null;
    if (!par || par === this) return true;          // a top-level command: the kernel waits for it
    if (hybWaitsFor(par, this.pid)) return true;
    return new Promise((res) => {
      let done = false;
      const fin = (v) => { if (done) return; done = true; clearTimeout(t);
        const i = par._hybW.indexOf(fin); if (i >= 0) par._hybW.splice(i, 1);
        res(v === false ? false : hybWaitsFor(par, this.pid)); };
      (par._hybW || (par._hybW = [])).push(fin);
      const t = setTimeout(() => fin(false), HYB_DECIDE_MS);
    });
  }""")

# in-process slow path: mark blocked guests (laneIdle no longer reads it, kept for stats)
# fork: when the lane is not idle, the child runs on a worker over the unwound copy
rep("""      this.inst.exports.asyncify_stop_unwind();
      const childPid = allocPid();
      const child = this._spawnForkChildInProc(childPid);""",
"""      this.inst.exports.asyncify_stop_unwind();
      const childPid = allocPid();
      if (HYBRID && !INPROC && !laneIdle(this.pid)) {
        // something else is live: this child runs on a worker, in parallel
        hybStats.forkW++;
        const child = this.spawnForkChildMeta(childPid);
        const spg = this.inst.exports.__stack_pointer, tlsg = this.inst.exports.__tls_base;
        let started; const boot = new Promise((res) => { started = res; });
        const wtask = child.runInWorker({ forkFrom: this, asyncifyBuf: this.asyncifyBuf, sp: spg ? spg.value : -1, tls: tlsg ? tlsg.value : -1, thread: null, onForkReady: started })
          .then((code) => {
            this.reaped.set(childPid, code);
            releaseFds(child.fds);
            this.childTasks.delete(childPid);
            postSignal(this, SIG.CHLD); wakeWaiters(this);
            return code;
          });
        inflight.add(wtask); wtask.finally(() => inflight.delete(wtask));
        this.childTasks.set(childPid, wtask);
        await Promise.race([boot, wtask]);
        this.forkRet = BigInt(childPid); this.forkState = 'rewinding';
        this.inst.exports.asyncify_start_rewind(this.asyncifyBuf);
        continue;
      }
      const child = this._spawnForkChildInProc(childPid);""")
open(p, 'wb').write(s.encode()); print('hybrid patched', p)
