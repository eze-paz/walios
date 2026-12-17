# programs of mixed sizes that grow, shrink, start others, use threads and end at random, in a memory that cannot hold them: N programs, up to MB each
cat > /tmp/c.py <<'P'
import sys, random, time, threading, subprocess
k, mb = int(sys.argv[1]), int(sys.argv[2]); r = random.Random(k); have = []; full = 0; fail = []; stop = False; lock = threading.Lock()
def step(r):
    global full
    a = r.random()
    if a < .45:
        n = r.choice([1, 1, 2, 4, 8, mb // 4 + 1]); v = r.randrange(256)
        try: b = bytearray(bytes([v]) * (n * 1048576))
        except MemoryError: full += 1; return
        with lock:
            have.append((v, n, b))
            while sum(x[1] for x in have) > mb: have.pop(r.randrange(len(have)))
    elif a < .7: time.sleep(r.random() * .2)
    elif a < .85: sum(range(r.randrange(400000)))
    elif a < .9 and threading.active_count() == 1: assert subprocess.run(['echo', str(k)], capture_output=True, text=True).stdout == '%d\n' % k
    else:
        with lock: x = r.choice(have) if have else None
        if x and x[2].count(x[0]) != x[1] * 1048576: fail.append('%d MB of %d' % (x[1], x[0]))
def work(s):
    q = random.Random(s)
    for i in range(q.randrange(8, 25)): step(q)
work(k)
if k % 3 == 0: ts = [threading.Thread(target=work, args=(k * 100 + i,)) for i in range(3)]; [t.start() for t in ts]; [t.join() for t in ts]
for v, n, b in have:
    if b.count(v) != n * 1048576: fail.append('%d MB of %d at the end' % (n, v))
try: bytearray(2000 << 20); print('     2000 MB given', flush=True)
except MemoryError: pass
print('FAIL' if fail else 'ok  ', 'program', k, 'threads' if k % 3 == 0 else '', 'refused %d' % full if full else '', *fail, flush=True)
P
i=1; while [ $i -le ${N:-12} ]; do python3 /tmp/c.py $i ${MB:-40} & [ $((i % ${AT:-5})) = 0 ] && sleep 1; i=$((i+1)); done; wait; i=0; while [ $i -lt 20 ]; do (true); i=$((i+1)); done; echo "ok   all ended"
