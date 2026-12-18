# Storage speed: python3 fsbench.py <folder> [cold]. "cold": only reads what an earlier run left (after a reload). Same script for walios.
import os, sys, time, shutil
d = sys.argv[1] + '/bench'; P = time.perf_counter; N = int(os.environ.get('N', 5000))
def drop():
    try: os.sync(); open('/proc/sys/vm/drop_caches', 'w').write('3\n')
    except OSError: pass
def t(name, f, per=0, best=1):
    b = 1e9
    for _ in range(best): a = P(); f(); b = min(b, P() - a)
    print('%-44s %s' % (name, '%9.1f us each' % (b / per * 1e6) if per else '%9.0f ms' % (b * 1e3)), flush=True)
def orc():
    for _ in range(2000): fd = os.open(d + '/one', 0); os.read(fd, 100); os.close(fd)
def mk(): os.mkdir(d + '/many'); [wr(d + '/many/f%d' % i, b'contents of file %d\n' % i) for i in range(N)]
def wr(p, b): fd = os.open(p, os.O_WRONLY | os.O_CREAT, 0o644); os.write(fd, b); os.close(fd)
def rd(): [rd1(d + '/many/f%d' % i) for i in range(N)]
def rd1(p): fd = os.open(p, 0); x = os.read(fd, 1000); os.close(fd); assert x
def ls(): assert len(os.listdir(d + '/many')) == N
def lsl():
    with os.scandir(d + '/many') as it: [e.stat() for e in it]
B = bytes(1 << 20)
def big():
    with open(d + '/big', 'wb', 0) as f: [f.write(B) for _ in range(100)]; os.fsync(f.fileno())
def rbig():
    with open(d + '/big', 'rb', 0) as f:
        b = bytearray(1 << 20); n = 0
        while k := f.readinto(b): n += k
        assert n == 100 << 20
if len(sys.argv) > 2:
    t('list %d names, after a reload' % N, ls); t('list %d names with attributes, again' % N, lsl); t('read %d files' % N, rd); t('read %d files again' % N, rd); t('read 100 MB', rbig); t('read 100 MB again', rbig); sys.exit()
shutil.rmtree(d, ignore_errors=True); os.makedirs(d); wr(d + '/one', b'x' * 100); os.sync()
t('open + read + close', orc, 2000, 3); t('stat', lambda: [os.stat(d + '/one') for _ in range(2000)], 2000, 3)
t('write 100 MB and fsync', big, 0, 2); t('read 100 MB', rbig, 0, 2); drop(); t('read 100 MB, nothing cached', rbig)
t('write %d small files' % N, mk); t('sync after that', os.sync); t('list %d names' % N, ls); t('list %d names with attributes' % N, lsl, 0, 2); t('read %d files' % N, rd, 0, 2); drop(); t('read %d files, nothing cached' % N, rd)
def mv(): os.rename(d + '/many', d + '/many2'); os.stat(d + '/many2/f77'); os.rename(d + '/many2', d + '/many')
t('rename the folder of %d, twice' % N, mv); os.sync()
