# System call cost and process timings. usage: micro.py calls | micro.py wrap <label> <count>  (time stamps from stdin pairs)
import os, sys, time
def per(n, f, k):
    f(); best = 9e9
    for _ in range(5):
        t = time.perf_counter()
        for _ in range(k): f()
        best = min(best, (time.perf_counter() - t) / k)
    print('MICRO %-22s %8.2f us' % (n, best * 1e6), flush=True)
z = os.open('/dev/zero', 0); r, w = os.pipe(); open('/tmp/sf', 'w').write('x' * 100)
per('python loop itself', lambda: None, 20000)
per('getppid', os.getppid, 3000)
per('read 64 B', lambda: os.read(z, 64), 3000)
per('pipe write+read', lambda: (os.write(w, b'x'), os.read(r, 1)), 1000)
per('stat', lambda: os.stat('/tmp/sf'), 1000)
def oc():
    f = os.open('/tmp/sf', 0); os.read(f, 100); os.close(f)
per('open+read+close', oc, 1000)
