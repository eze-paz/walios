# Hybrid, step 8: a program exec'd by a fork child (the shell's `cmd` = fork + exec) uses the
# fork's rule: in-process if its parent did no other work since the fork and waits for any child
# (wait4(-1) with a background job alive counted as "not waiting for me": 15 ms + a worker).
# python -I hybrid8.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""function hybWaitsFor(par, pid) {
  const w = par._w4t; if (w === undefined) return false;
  return w === pid || (w <= 0 && par.childTasks && par.childTasks.size === 1 && par.childTasks.has(pid));
}""",
"""// pid -> the parent's work count when that pid was forked (see _hybDecideFork)
const hybForkN0 = new Map();
function hybWaitsFor(par, pid) {
  const w = par._w4t; if (w === undefined) return false;
  if (w === pid || (w <= 0 && par.childTasks && par.childTasks.size === 1 && par.childTasks.has(pid))) return true;
  // forked by a parent that did nothing else since, and now waits for any child (fork + exec)
  return w <= 0 && hybForkN0.has(pid) && (par._hybWork || 0) === hybForkN0.get(pid);
}""")

rep("""        const n0 = this._hybWork || 0;""",
"""        const n0 = this._hybWork || 0;
        hybForkN0.set(childPid, n0);""")

rep("""        const ctask = placed.then((code) => {""",
"""        const ctask = placed.finally(() => hybForkN0.delete(childPid)).then((code) => {""")
open(p, 'wb').write(s.encode()); print('hybrid8 patched', p)
