import sys, os, time, threading, tempfile, json, socket, signal, queue, mmap
def t(n, f):
    try: r = f(); print('ok  ' if r else 'FAIL', n, '' if r else repr(r), flush=True)
    except BaseException as e: print('FAIL', n, type(e).__name__, e, flush=True)
def threads():
    q = queue.Queue(); ts = [threading.Thread(target=lambda i=i: q.put(i * i)) for i in range(4)]
    [x.start() for x in ts]; [x.join(5) for x in ts]; return sorted(q.get_nowait() for _ in range(4)) == [0, 1, 4, 9]
def db():
    import sqlite3
    p = tempfile.mktemp(); c = sqlite3.connect(p); c.execute('create table a(x)'); c.executemany('insert into a values(?)', [(i,) for i in range(1000)]); c.commit(); c.close()
    return sqlite3.connect(p).execute('select sum(x) from a').fetchone()[0] == 499500
def sock():
    a = socket.socket(); a.bind(('127.0.0.1', 0)); a.listen(1); b = socket.socket(); b.connect(a.getsockname()); c, _ = a.accept(); b.sendall(b'hi'); return c.recv(9) == b'hi'
def alarm():
    got = []; signal.signal(signal.SIGALRM, lambda *a: got.append(1)); signal.setitimer(signal.ITIMER_REAL, 0.05); time.sleep(0.3); return got == [1]
def mm():
    f = tempfile.TemporaryFile(); f.write(b'x' * 5000); f.flush(); return mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)[4999] == 120
def sub():
    import subprocess; return subprocess.run(['echo', 'x'], capture_output=True, text=True).stdout == 'x\n'
t('files', lambda: (open('/tmp/f', 'w').write('é'), os.stat('/tmp/f').st_size)[1] == 2)
t('mtime', lambda: abs(os.stat('/tmp/f').st_mtime - time.time()) < 5)
t('listdir', lambda: 'bench.py' in os.listdir('/root')); t('mmap', mm); t('alarm', alarm)
t('sqlite', db); t('tcp loopback', sock); t('threads', threads); t('subprocess', sub)
