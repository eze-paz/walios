# the 10 ms tick must stop when every program waits, and start again by itself: compare ticks= at the end with the 12 s this takes
python3 -c "
import time, signal
time.sleep(5)
n = 0
def h(*a): global n; n += 1
signal.signal(signal.SIGALRM, h); signal.setitimer(signal.ITIMER_REAL, .05, .05); e = time.perf_counter() + 2
while n < 5 and time.perf_counter() < e: pass
print('ok   timer in a loop after a rest' if n >= 5 else 'FAIL timer %d' % n, flush=True)
signal.setitimer(signal.ITIMER_REAL, 0); time.sleep(5)"
python3 -c "while True: pass" & p=$!; sleep 1; kill -9 $p; wait $p 2>/dev/null; echo "ok   loop killed ($?)"
