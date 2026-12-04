# Hybrid, step 4: a fork child (busybox's `awk ... &` runs the applet in the forked shell, no
# exec) is placed like an exec'd program: the parent's memory is snapshotted at the fork, and
# the child starts in-process only if the parent then blocks in wait4 for it; otherwise it starts
# on a worker from the snapshot. python -I hybrid4.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""        continue;
      }
      const child = this._spawnForkChildInProc(childPid);""",
"""        continue;
      }
      if (HYBRID && !INPROC) {
        // the lane is free right now: the child is built in-process over a copy of this memory
        // taken now (the parent runs on as soon as it rewinds), then placed like an exec'd
        // program (_hybDecide). A worker child starts from that copy and the instance is dropped.
        const spg = this.inst.exports.__stack_pointer, tlsg = this.inst.exports.__tls_base;
        const sp = spg ? spg.value : -1, tls = tlsg ? tlsg.value : -1, abuf = this.asyncifyBuf;
        const child = this._spawnForkChildInProc(childPid);
        const placed = (async () => {
          await null;
          const ip = await child._hybDecide();
          if (ip && laneIdle(childPid)) {
            hybStats.inproc++;
            const r = await child._driveInProc(true);
            const code = r.replaced !== undefined ? r.replaced : r.code;
            if (r.replaced === undefined) child.retire();
            return code;
          }
          hybStats.forkW++;
          const m = child.memory;
          child._inproc = false; child.inst = null; child.memory = null; child.sharedMem = null; child.membuf = null; child.u8 = null; child.dv = null;
          child._plan = null; child.forkState = 'none'; child.callGuest = undefined;
          return child.runInWorker({ forkFrom: { memory: m }, asyncifyBuf: abuf, sp, tls, thread: null });
        })();
        const ctask = placed.then((code) => {
          this.reaped.set(childPid, code);
          releaseFds(child.fds);
          this.childTasks.delete(childPid);
          postSignal(this, SIG.CHLD); wakeWaiters(this);
          return code;
        });
        inflight.add(ctask); ctask.finally(() => inflight.delete(ctask));
        this.childTasks.set(childPid, ctask);
        this.forkRet = BigInt(childPid); this.forkState = 'rewinding';
        this.inst.exports.asyncify_start_rewind(this.asyncifyBuf);
        continue;
      }
      const child = this._spawnForkChildInProc(childPid);""")

open(p, 'wb').write(s.encode()); print('hybrid4 patched', p)
