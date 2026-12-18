# threads that start and end again and again (report of penguin-files): must never hang
cat > /tmp/p.py <<'PY'
import threading, os
os.chdir('/tmp')
def job(k):
    for i in range(20):
        with open('p%d' % k, 'ab') as f: f.write(b'%d,' % i)
for n in range(40):
    l = [threading.Thread(target=job, args=(k,)) for k in range(8)]; [x.start() for x in l]; [x.join() for x in l]
    if n % 10 == 9: print('round', n + 1, flush=True)
good = all(open('p%d' % k, 'rb').read() == b''.join(b'%d,' % i for i in range(20)) * 40 for k in range(8)); [os.remove('p%d' % k) for k in range(8)]
print('ok   320 threads' if good else 'FAIL files of the threads', flush=True)
PY
i=0; while [ $i -lt ${R:-5} ]; do python3 /tmp/p.py || echo "FAIL exit $?"; i=$((i+1)); done; echo "ok   all ended"
