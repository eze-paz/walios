# Hybrid, step 6: pipeline stages stay in-process.
# Step 4 placed a fork child in-process only if its parent then waited for exactly that child, so
# every stage of `a | b` (the shell forks both, then waits for any) went to a worker after being
# built in-process: agent-style commands got slower than main (ls|head 24-38 -> 45-72 ms).
# Now a fork child stays in-process when its parent, after the fork, does only "pipeline setup"
# syscalls (fork, pipe, close, dup2, signal masks...) and then waits for any or that child. A
# background job (`cmd &`: the parent goes on reading/running other things) still goes to a worker.
# python -I hybrid6.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""const hybWorkerOnly = (P) => !modIrq.has(P.modKey);""",
"""const hybWorkerOnly = (P) => !modIrq.has(P.modKey);
// syscalls a shell makes between the forks of one pipeline and its wait: they do not mean the
// parent went on to other work
const HYB_PIPE_OK = new Set(['fork', 'vfork', 'clone', 'close', 'pipe', 'pipe2', 'dup', 'dup2', 'dup3', 'fcntl',
  'rt_sigprocmask', 'rt_sigaction', 'sigprocmask', 'sigaction', 'getpid', 'getppid', 'gettid', 'setpgid', 'getpgid', 'getpgrp',
  'wait4', 'close_range', 'sched_yield', 'clock_gettime', 'ioctl']);
// laneIdle for a fork child: its siblings (other stages of the same pipeline) do not count
function laneIdleFork(pid) {
  const C = procs.get(pid); const par = C ? C.ppid : 0;
  const line = new Set(); for (let q = pid, n = 0; q && n < 64 && !line.has(q); n++) { line.add(q); const P = procs.get(q); q = P ? P.ppid : 0; }
  for (const P of procs.values()) {
    if (line.has(P.pid) || P._dead !== undefined || (par && P.ppid === par)) continue;
    hybStats.why = P.pid + ':' + (P.modKey || '?'); return false;
  }
  return true;
}""")

# the parent's "other work" counter, bumped by any syscall outside HYB_PIPE_OK
rep("""      wali[name] = new WebAssembly.Suspending((...a2) => {
        if (IRQ_I32) Atomics.store(IRQ_I32, 0, 0);""",
"""      const pipeOk = HYB_PIPE_OK.has(sysname);
      wali[name] = new WebAssembly.Suspending((...a2) => {
        if (IRQ_I32) Atomics.store(IRQ_I32, 0, 0);
        if (!pipeOk) { S._hybWork = (S._hybWork || 0) + 1; if (S._hybW && S._hybW.length) for (const f of S._hybW.slice()) f(false); }""")

rep("""  _hybDecide() {""",
"""  // a fork child: in-process if the parent did no other work since the fork and waits for it
  // (or for any child: a pipeline's stages)
  _hybDecideFork(n0) {
    const par = this.ppid ? procs.get(this.ppid) : null;
    const ok = () => par && (par._hybWork || 0) === n0 && laneIdleFork(this.pid) && par._w4t !== undefined && (par._w4t === this.pid || par._w4t <= 0);
    if (!par || (par._hybWork || 0) !== n0 || !laneIdleFork(this.pid)) return false;
    if (ok()) return true;
    return new Promise((res) => {
      let done = false;
      const fin = (v) => { if (done) return; done = true; clearTimeout(t);
        const i = par._hybW.indexOf(fin); if (i >= 0) par._hybW.splice(i, 1);
        res(v === false ? false : ok()); };
      (par._hybW || (par._hybW = [])).push(fin);
      const t = setTimeout(() => fin(false), HYB_DECIDE_MS);
    });
  }
  _hybDecide() {""")

rep("""        const child = this._spawnForkChildInProc(childPid);
        const placed = (async () => {
          await null;
          const ip = await child._hybDecide();
          if (ip && laneIdle(childPid)) {""",
"""        const child = this._spawnForkChildInProc(childPid);
        const n0 = this._hybWork || 0;
        const placed = (async () => {
          await null;
          const ip = await child._hybDecideFork(n0);
          if (ip && laneIdleFork(childPid)) {""")
open(p, 'wb').write(s.encode()); print('hybrid6 patched', p)
