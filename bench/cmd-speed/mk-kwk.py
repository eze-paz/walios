# KWK = <src> + reaping wakes the waiting wait4 BEFORE SIGCHLD is posted (as Linux: wait4
# returns the zombie, the signal is delivered on the way out), instead of the wait losing the
# race to the signal and going through the EINTR/handler path. SPIKE.
import shutil, sys
src = sys.argv[1] if len(sys.argv) > 1 else 'C:/w/bench-ri/KPC'
dst = sys.argv[2] if len(sys.argv) > 2 else 'C:/w/bench-ri/KWK'
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p = dst + '/wali-worker.js'; s = open(p, 'rb').read().decode()
a = 'postSignal(this, SIG.CHLD); wakeWaiters(this);'
n = s.count(a); assert n == 6, n
s = s.replace(a, 'wakeWaiters(this); postSignal(this, SIG.CHLD);')
open(p, 'wb').write(s.encode()); print('kwk', n)
