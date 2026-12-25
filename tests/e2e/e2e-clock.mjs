// The clock is read in the process's own worker, not in the kernel (kernel/wali-proc-worker.js clockCall). Signals still
// reach a program that does nothing but read it, processes and the kernel agree on the time, and it never runs backwards.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-clock.mjs      (headless)
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const PY = String.raw`
import os, signal, subprocess, sys, threading, time
if len(sys.argv) > 1: print(time.monotonic(), time.time()); sys.exit()
t0 = time.monotonic(); n = 0
while time.monotonic() - t0 < 0.5: n += 1
print('reads', n * 2)
hits = []
signal.signal(signal.SIGALRM, lambda *a: hits.append(time.monotonic()))
signal.setitimer(signal.ITIMER_REAL, 0.2, 0.2); end = time.monotonic() + 5
while len(hits) < 3 and time.monotonic() < end: pass
signal.setitimer(signal.ITIMER_REAL, 0); print('signals', len(hits))
gap = 0
for i in range(3):
    a = time.monotonic(), time.time(); o = subprocess.run([sys.executable, sys.argv[0], 'x'], capture_output=True, text=True).stdout.split(); b = time.monotonic(), time.time()
    for k in (0, 1): gap = max(gap, a[k] - float(o[k]), float(o[k]) - b[k])
print('outside', round(gap * 1000, 3))
last = [time.monotonic()]; lock = threading.Lock(); back = [0]
def run():
    for i in range(3000):
        with lock: t = time.monotonic(); back[0] = max(back[0], last[0] - t); last[0] = t
ts = [threading.Thread(target=run) for i in range(3)]; [t.start() for t in ts]; [t.join() for t in ts]
print('back', round(back[0] * 1000, 3))
t = time.monotonic(); time.sleep(0.3); print('slept', round((time.monotonic() - t) * 1000))
open('/tmp/f', 'w').close(); print('file', round(abs(os.stat('/tmp/f').st_mtime - time.time()) * 1000))
`;
const C = checker(), rig = await startRig({});
try {
  await rig.call('boot', 'k', {});
  const r = await rig.call('run', 'k', `cat > /tmp/t.py <<'EOF'\n${PY}\nEOF\npython3 /tmp/t.py; echo date $(date +%s)`, 90000), o = r.out + r.err;
  const v = (n) => parseFloat((new RegExp('^' + n + ' (-?[\\d.e-]+)$', 'm').exec(o) || [])[1]);
  console.log(o);
  C.check('a loop that only reads the clock gets its signals', v('signals') === 3, o);
  C.check(`a child's time is between its parent's before and after (at most ${v('outside')} ms outside)`, v('outside') < 5, o);
  C.check(`threads: never backwards (${v('back')} ms)`, v('back') < 1, o);
  C.check(`sleep(0.3) takes ${v('slept')} ms`, v('slept') >= 299 && v('slept') < 1500, o);
  C.check(`a new file's time is now (${v('file')} ms)`, v('file') < 1000, o);
  C.check('and it is the real time', Math.abs(v('date') - Date.now() / 1000) < 10, o);
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed` + (C.failed ? '\n  ' + C.fails.join('\n  ') : ''));
process.exit(C.failed ? 1 : 0);
