# programs that never make a system call: can Linux still reach them?
L='while True: pass'
dead() { for j in 1 2 3 4 5 6; do [ -d /proc/$1 ] && ! grep -q "^State:.Z" /proc/$1/status && sleep .5; done; if [ -d /proc/$1 ] && ! grep -q '^State:.Z' /proc/$1/status; then echo "FAIL $2: $(grep State /proc/$1/status)"; kill -9 $1; else echo "ok   $2"; fi; }
python3 -c "$L" & p=$!; sleep 2; kill $p; sleep 1; dead $p 'kill'
# a shell without a terminal starts '&' programs with SIGINT ignored, so they set it themselves; and Python needs a while to start on a busy machine
up() { for j in $(seq 40); do [ -s /tmp/up ] && break; sleep .5; done; rm -f /tmp/up; }
python3 -c "
import signal
signal.signal(signal.SIGINT, signal.SIG_DFL); open('/tmp/up', 'w').write('1')
$L" 2>/tmp/e & p=$!; up; sleep 1; kill -INT $p; sleep 1; dead $p 'kill -INT'
python3 -c "
import signal
signal.signal(signal.SIGINT, signal.default_int_handler)
open('/tmp/up', 'w').write('1')
try:
    $L
except KeyboardInterrupt: print('ok   Python sees KeyboardInterrupt', flush=True)" & p=$!; up; sleep 1; kill -INT $p; sleep 1; dead $p 'and it ended'
mkdir -p /dev/pts; mount -t devpts devpts /dev/pts 2>/dev/null
python3 -c "
import os, pty, time, subprocess
m, s = pty.openpty()
p = subprocess.Popen(['python3', '-c', 'import fcntl, termios\nfcntl.ioctl(0, termios.TIOCSCTTY, 0)\nprint(1, flush=True)\n$L'], stdin=s, stdout=s, stderr=s, start_new_session=True)
os.read(m, 99); time.sleep(1); os.write(m, b'\x03')
try: p.wait(20); print('ok   Ctrl+C in a terminal' if b'KeyboardInterrupt' in os.read(m, 4096) else 'FAIL Ctrl+C: no KeyboardInterrupt')
except subprocess.TimeoutExpired: print('FAIL Ctrl+C'); p.kill()"
python3 -c "
import signal, time
n = 0
def h(*a): global n; n += 1
signal.signal(signal.SIGALRM, h); signal.setitimer(signal.ITIMER_REAL, .1, .1)
e = time.perf_counter() + 2
while n < 5 and time.perf_counter() < e:
    for i in range(1000000): pass
print('ok   timer in a loop' if n >= 5 else 'FAIL timer %d' % n)"
awk 'BEGIN { while (1) i++ }' & p=$!; sleep 1; kill -STOP $p; sleep 1; grep -q '^State:.T' /proc/$p/status && echo 'ok   stop' || echo "FAIL stop: $(grep State /proc/$p/status)"; kill -CONT $p; sleep 1; grep -q '^State:.R' /proc/$p/status && echo 'ok   continue' || echo "FAIL continue: $(grep State /proc/$p/status)"; kill -9 $p; sleep 1; dead $p 'busybox awk killed'
timeout 2 python3 -c "$L"; echo "ok   timeout 2 returned $?"
python3 -c "
import threading, time
for i in range(3): threading.Thread(target=lambda: [None for _ in iter(int, 1)], daemon=True).start()
$L" & p=$!; sleep 3; kill -9 $p; sleep 1; dead $p 'four looping threads'
[ -n "$NP" ] && { python3 -c "
import numpy as np
a = np.ones((3000, 3000), dtype=object); a = a * 2**70
while True: np.sort(np.random.random(40000000))" & p=$!; sleep 6; kill -9 $p; sleep 1; dead $p 'inside a numpy call'; }
python3 -c "
import re
re.match('(a+)+b', 'a' * 60)" & p=$!; sleep 2; kill -9 $p; sleep 1; dead $p 'endless regular expression'
