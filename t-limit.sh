# a program with threads writes past its own end: it must stop itself and leave the others alone (needs PKGS=walios-extras)
cat > /tmp/near.py <<'P'
import sys, time, os
b = [bytearray(bytes([65 + i]) * 1048576) for i in range(24)]; open('/tmp/near' + sys.argv[1], 'w').close()
while not os.path.exists('/tmp/checknow'): time.sleep(.05)
print('ok   neighbour' if all(x.count(65 + i) == 1048576 for i, x in enumerate(b)) else 'FAIL neighbour: its memory was overwritten', sys.argv[1], flush=True)
P
cat > /tmp/wild.py <<'P'
import ctypes, mmap, sys, threading, time
m = mmap.mmap(-1, 1 << 20); m2 = mmap.mmap(-1, 1 << 20); end = max(ctypes.addressof(ctypes.c_char.from_buffer(x)) for x in (m, m2)) + (1 << 20)
stop = False
def busy():
    while not stop: sum(range(1000))
def wild():
    for a in range(end, end + (120 << 20), 4096): ctypes.c_char.from_address(a).value = b'!'
    print('FAIL wrote 120 MB past its end', flush=True)
for i in range(2): threading.Thread(target=busy, daemon=True).start()
time.sleep(.2); ctypes.c_char.from_address(end - 1).value = b'!'; print('last own byte written', flush=True)
if sys.argv[1] == 'main': wild()
else: t = threading.Thread(target=wild); t.start(); t.join(); time.sleep(5); print('FAIL the program lives on', flush=True)
P
cat > /tmp/grow.py <<'P'
# threads that grow the memory and read what the others put there, next to threads that never stop calculating
import threading, time, re
box, bad, stop = [], [], False
def busy():
    while not stop: sum(range(2000))
def put(k):
    for i in range(12): box.append((k + i, bytes([(k + i) % 251]) * 1500000)); time.sleep(.002)
def look():
    while not stop:
        for v, b in box[-4:]:
            if b.count(v % 251) != 1500000: bad.append(v)
ts = [threading.Thread(target=f, args=a) for f, a in [(busy, ()), (look, ()), (look, ()), (put, (0,)), (put, (50,)), (put, (100,))]]
[t.start() for t in ts]; [t.join() for t in ts[3:]]; stop = True; [t.join() for t in ts]
print('ok   threads grow together' if not bad and len(box) == 36 and all(b.count(v % 251) == 1500000 for v, b in box) else 'FAIL threads grow together %r' % bad[:5], flush=True)
P
python3 /tmp/near.py 1 & python3 /tmp/near.py 2 & while [ ! -e /tmp/near1 ] || [ ! -e /tmp/near2 ]; do sleep .1; done
python3 /tmp/near.py 3 & sleep 1
for w in main thread; do python3 /tmp/wild.py $w 2>/dev/null; r=$?; [ $r -ge 128 ] && echo "ok   stopped itself ($w, $r)" || echo "FAIL ended with $r ($w)"; done
python3 /tmp/grow.py; touch /tmp/checknow; wait; echo "ok   Linux lives on"
