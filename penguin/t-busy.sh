# programs that calculate without a pause and together do not fit in memory: each must get its turn, and a shell next to them must still answer
cat > /tmp/b.py <<'P'
import sys, time, threading
k, mb, th = map(int, sys.argv[1:]); b = [bytearray(bytes([k * 16 + i % 13]) * 1048576) for i in range(mb)]; n = [0] * (th + 1); end = time.perf_counter() + 12; bad = []
def work(j):
    while time.perf_counter() < end:
        for i in range(0, mb, 7):
            if b[i].count(k * 16 + i % 13) != 1048576: bad.append(i)
        for i in range(60000): pass
        n[j] += 1
ts = [threading.Thread(target=work, args=(j + 1,)) for j in range(th)]; [t.start() for t in ts]; work(0); [t.join() for t in ts]
print('FAIL' if bad or 0 in n else 'ok  ', 'busy program', k, 'rounds', n, 'ended %.1f s late' % (time.perf_counter() - end), bad[:3] or '', flush=True)
P
for k in 1 2 3 4; do python3 /tmp/b.py $k ${MB:-50} $((k % 2 * 2)) & done; sleep 3; i=0; while [ $i -lt 10 ]; do /bin/true; (true); i=$((i+1)); done; echo "ok   shell answers"; wait; echo "ok   all ended"
