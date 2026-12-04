# Hybrid, step 9: no loop-checked copy for a program's FIRST run.
# The copy (helper-worker rewrite + WebAssembly.compile) was started when a module was first
# compiled, so every first run competed with it for CPU: farm e2e A/B #6 (each package runs once)
# COI median 161 -> 193 ms vs the worker engine, control unchanged. Now the bytes are kept (a
# bounded LRU) and the copy is built when the program starts a SECOND time; that run and every
# first run go to a worker exactly as on the worker engine.
# python -I hybrid9.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) irqPrepare(key, b);""",
"""  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) hybRemember(key, b);""")

rep("""function irqPrepare(key, bytes) {""",
"""// a module's bytes, kept until its second run asks for the loop-checked copy (LRU, capped)
const HYB_BYTES_MAX = 96 * 1024 * 1024;
const hybBytes = new Map(), hybRunN = new Map(); let hybBytesTotal = 0;
function hybRemember(key, b) {
  if (hybBytes.has(key) || modIrq.has(key) || irqPending.has(key)) return;
  const n = b.byteLength || b.length || 0;
  if (n > HYB_BYTES_MAX) return;
  hybBytes.set(key, b); hybBytesTotal += n;
  for (const [k, v] of hybBytes) { if (hybBytesTotal <= HYB_BYTES_MAX) break; hybBytes.delete(k); hybBytesTotal -= (v.byteLength || v.length || 0); }
  if ((hybRunN.get(key) || 0) >= 2) hybBuild(key);
}
// a program starts: on its second start, build its copy (this run still goes to a worker)
function hybNoteRun(key) {
  if (!key || modIrq.has(key) || irqPending.has(key)) return;
  const n = (hybRunN.get(key) || 0) + 1; hybRunN.set(key, n);
  if (n >= 2) hybBuild(key);
}
function hybBuild(key) {
  const b = hybBytes.get(key); if (!b) return;
  hybBytes.delete(key); hybBytesTotal -= (b.byteLength || b.length || 0);
  irqPrepare(key, b);
}
function irqPrepare(key, bytes) {""")

rep("""    if (!HYBRID || !INPROC_AVAILABLE || hybWorkerOnly(this)) { hybStats.worker++; return this.runInWorker(); }""",
"""    if (HYBRID && INPROC_AVAILABLE) hybNoteRun(this.modKey);
    if (!HYBRID || !INPROC_AVAILABLE || hybWorkerOnly(this)) { hybStats.worker++; return this.runInWorker(); }""")
open(p, 'wb').write(s.encode()); print('hybrid9 patched', p)
