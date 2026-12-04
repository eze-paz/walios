# KDS = <src> + the next spare worker is started AFTER this process has been told to run
# (rewind / run posted), not before: prepareSpare (new Worker + new shared Memory + SABs)
# cost 1.0-1.5 ms per process start on GitHub runners, on the critical path. SPIKE.
import shutil, sys
src = sys.argv[1] if len(sys.argv) > 1 else 'C:/w/bench-ri/KTR2'
dst = sys.argv[2] if len(sys.argv) > 2 else 'C:/w/bench-ri/KDS'
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p = dst + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:70], s.count(a)); s = s.replace(a, b)
rep("_mark('oomchk'); try { if (!wasmMemPressure) prepareSpare(this.modKey, plan); } catch (_) {} _mark('prepSpare');",
    "_mark('oomchk'); const _spareLater = () => { try { if (!wasmMemPressure) prepareSpare(this.modKey, plan); } catch (_) {} };")
rep("    _mark('post');\n", "    _mark('post'); setTimeout(_spareLater, 0);\n")
open(p, 'wb').write(s.encode()); print('kds')
