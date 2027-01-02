// A MAP_SHARED file map is the file: a write() shows in the map, a store in the map shows in the file.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-shared-map.mjs      (headless)
// A map used to be a copy taken at mmap() (Chromium's SQLite read zeros through it and stopped, 2026-12-23).
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const PY = String.raw`
import mmap, os, subprocess, sys
def ok(n, x): print(('ok ' if x else 'BAD ') + n)
f = '/tmp/m'; fd = os.open(f, os.O_RDWR | os.O_CREAT | os.O_TRUNC); os.ftruncate(fd, 200000)
m = mmap.mmap(fd, 200000, mmap.MAP_SHARED, mmap.PROT_READ | mmap.PROT_WRITE)
r = mmap.mmap(fd, 200000, mmap.MAP_SHARED, mmap.PROT_READ)
p = mmap.mmap(fd, 200000, mmap.MAP_PRIVATE, mmap.PROT_READ | mmap.PROT_WRITE)
os.pwrite(fd, b'written', 70000); ok('pwrite reaches the maps', m[70000:70007] == b'written' == r[70000:70007])
m[5:10] = b'store'; m[70003] = 88; ok('a store reaches pread', os.pread(fd, 5, 5) == b'store' and os.pread(fd, 7, 70000) == b'wriXten')
ok('and another program', subprocess.run(['dd', 'if=' + f, 'bs=1', 'skip=5', 'count=5'], capture_output=True).stdout == b'store')
subprocess.run(['sh', '-c', 'printf other | dd of=' + f + ' bs=1 seek=100 conv=notrunc 2>/dev/null']); ok('another program\'s write reaches the map', m[100:105] == b'other' and m[5:10] == b'store')
p[5:10] = b'mine!'; ok('a private map stays private', os.pread(fd, 5, 5) == b'store')
with open(f, 'ab') as g: g.write(b'tail')
ok('append past the map', os.fstat(fd).st_size == 200004 and os.pread(fd, 4, 200000) == b'tail')
m[199990:200000] = b'0123456789'; m.close(); ok('munmap keeps the stores', os.pread(fd, 10, 199990) == b'0123456789')
os.ftruncate(fd, 4096); os.ftruncate(fd, 200000); ok('truncate zeroes the map', r[70000:70007] == bytes(7) and r[5:10] == b'store')
subprocess.run([sys.executable, '-c', 'import mmap,os;fd=os.open("/tmp/m",2);m=mmap.mmap(fd,4096);m[0:4]=b"exit";os._exit(0)']); ok('exit without munmap keeps the stores', os.pread(fd, 4, 0) == b'exit' and r[0:4] == b'exit')
import sqlite3
d = sqlite3.connect('/tmp/d'); d.execute('pragma mmap_size=1000000'); d.execute('create table t(a)'); d.executemany('insert into t values(?)', [(i,) for i in range(20000)]); d.commit(); d.execute('vacuum')
ok('sqlite with mmap', d.execute('select count(*), sum(a) from t').fetchone() == (20000, 199990000) and d.execute('pragma integrity_check').fetchone() == ('ok',))
d.execute('pragma journal_mode=wal'); d.execute('insert into t values(1)'); d.commit(); d2 = sqlite3.connect('/tmp/d'); ok('sqlite in WAL mode, two connections', d2.execute('select count(*) from t').fetchone() == (20001,))
d.close(); d2.close()
# one thread maps a block, another frees it, a map of a file gets its address, the first thread unmaps that and maps a block again. (2027-01-02:
# the file's map was still in the kernel's books, so the next write to the file landed in the block: Chromium's SQLite did that to Blink's malloc.)
import threading, queue
Q, R = queue.Queue(), queue.Queue()
def thread():
    while True: R.put(Q.get()())
threading.Thread(target=thread, daemon=True).start()
def there(g): Q.put(g); return R.get()
N, ANON, bad = 65536, mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS, 0
fd = os.open('/tmp/s', os.O_RDWR | os.O_CREAT); os.ftruncate(fd, N)
for i in range(50):
    x = there(lambda: mmap.mmap(-1, N, ANON)); x.close()
    s = mmap.mmap(fd, N, mmap.MAP_SHARED, mmap.PROT_READ); there(s.close)
    y = there(lambda: mmap.mmap(-1, N, ANON)); y[:6] = b'memory'
    os.pwrite(fd, b'SQLite', 0); bad += y[:6] != b'memory'; there(y.close)
ok('a file map that another thread unmapped is gone', not bad)
if bad: print('%d of 50 were not' % bad, file=sys.stderr)
`;
const c = checker(), rig = await startRig({});
try {
  await rig.call('boot', 'k', { wisp: false, opfs: false });
  const r = await rig.call('run', 'k', "cat > /tmp/t.py <<'__E'\n" + PY + "\n__E\npython3 /tmp/t.py", 45000);
  for (const l of r.out.split('\n').filter((x) => /^(ok|BAD) /.test(x))) c.check(l.replace(/^\w+ /, ''), l.startsWith('ok '));
  c.check('all 12 ran', (r.out.match(/^(ok|BAD) /gm) || []).length === 12, JSON.stringify({ code: r.code, err: (r.err || '').slice(-600), out: r.out.slice(-300) }));
} finally { await rig.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
