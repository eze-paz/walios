# Hybrid, step 7: only processes ON the in-process lane make it busy. A process on a worker (a
# background job, another conversation's server) does not run on the kernel thread, so the
# shell's next commands no longer go to workers because of it (10 x true beside a background
# CPU job: every true was a worker fork from the in-process shell, slower than main).
# python -I hybrid7.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
a = "    if (line.has(P.pid) || P._dead !== undefined) continue;"
assert s.count(a) == 1, s.count(a)
s = s.replace(a, "    if (line.has(P.pid) || P._dead !== undefined || !P._inproc) continue;")
a = "    if (line.has(P.pid) || P._dead !== undefined || (par && P.ppid === par)) continue;"
assert s.count(a) == 1
s = s.replace(a, "    if (line.has(P.pid) || P._dead !== undefined || !P._inproc || (par && P.ppid === par)) continue;")
open(p, 'wb').write(s.encode()); print('hybrid7 patched', p)
