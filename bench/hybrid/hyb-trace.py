# debug copy: log each engine decision to stderr. python -I hyb-trace.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, a[:60]; s = s.replace(a, b)
NM = "String(this.modKey).split('/').pop()"
rep("    if (inproc && laneIdle(this.pid)) { hybStats.inproc++; return this.runInProc(); }\n",
    "    const ip = inproc && laneIdle(this.pid); post('[hyb] ' + this.pid + ' ' + " + NM + " + ' ppid ' + this.ppid + ' -> ' + (ip ? 'inproc' : 'worker (' + (inproc ? 'lane ' + hybStats.why : 'no wait; ' + hybStats.why) + ')') + '\\n', 2);\n"
    "    if (inproc && laneIdle(this.pid)) { hybStats.inproc++; return this.runInProc(); }\n")
rep("if (!HYBRID || !INPROC_AVAILABLE || hybWorkerOnly(this)) { hybStats.worker++;",
    "if (!HYBRID || !INPROC_AVAILABLE || hybWorkerOnly(this)) { post('[hyb] ' + this.pid + ' ' + " + NM + " + ' -> worker (no lane copy)\\n', 2); hybStats.worker++;")
rep("in parallel\n        hybStats.forkW++;\n", "in parallel\n        hybStats.forkW++; post('[hyb] fork of ' + this.pid + ' -> worker (lane ' + hybStats.why + ')\\n', 2);\n")
if "_forkChildInProcFrom(child, snap" in s:
    rep("          hybStats.forkW++;\n", "          hybStats.forkW++; post('[hyb] fork child ' + childPid + ' -> worker (deferred)\\n', 2);\n")
    rep("            hybStats.inproc++;\n", "            hybStats.inproc++; post('[hyb] fork child ' + childPid + ' -> inproc (deferred)\\n', 2);\n")
open(p, 'wb').write(s.encode()); print('trace', p)
