# File checks on a mounted folder: python3 fs.py <folder>. Run it after every boot: what the last boot left is checked first. See notes/files.md.
import os, sys, stat, time, errno, hashlib, json, threading, subprocess
M = sys.argv[1]; os.chdir(M); bad = n = 0; t00 = time.time()
def t(name, f):
    global bad, n; n += 1; t0 = time.time()
    try: r = f()
    except BaseException as e: r = type(e).__name__ + ' ' + str(e)[:300]
    ok = r is None or r is True; bad += not ok; print('ok  ' if ok else 'FAIL', name, '' if ok else repr(r), '%.2f s' % (time.time() - t0) if time.time() - t0 > .5 else '', flush=True)
def w(p, d, m='wb'):
    with open(p, m) as f: f.write(d)
def r(p):
    with open(p, 'rb') as f: return f.read()
def eq(a, b): return True if a == b else 'got %r, wanted %r' % (a, b)
def err(e, f, *a):
    try: f(*a)
    except OSError as x: return True if x.errno == e else 'got ' + errno.errorcode.get(x.errno, str(x.errno))
    return 'no error'
def tree():
    o = {}
    for d, ds, fs in os.walk('keep'):
        for x in ds + fs:
            p = os.path.join(d, x); s = os.lstat(p); k = stat.S_IFMT(s.st_mode)
            o[p] = [s.st_mode, s.st_uid, s.st_gid, s.st_ino, s.st_mtime_ns, 0 if k == stat.S_IFDIR else s.st_size, s.st_nlink, os.readlink(p) if k == stat.S_IFLNK else hashlib.md5(r(p)).hexdigest() if k == stat.S_IFREG else '']
    return o
boot = 1
if os.path.exists('boot'): boot = int(r('boot')) + 1
print('# boot', boot, 'of this folder'); w('boot', b'%d' % boot)
if boot > 1:
    def same():
        a, b = json.loads(r('keep.json')), json.loads(json.dumps(tree())); d = [(k, a.get(k), b.get(k)) for k in sorted(set(a) | set(b)) if a.get(k) != b.get(k)]
        return True if not d else '%d of %d differ: %r' % (len(d), len(a), d[:3])
    t('everything is as the last boot left it (%d entries)' % len(json.loads(r('keep.json'))), same)
    t('a folder renamed right before the power went', lambda: eq((len(os.listdir('moved%d' % (boot - 1))), os.path.exists('many%d' % (boot - 1))), (300, False)))
    t('its files are whole', lambda: all(r('moved%d/f%d' % (boot - 1, i)) == b'%d' % i * 50 for i in range(300)))
    t('a file deleted while open is gone', lambda: not os.path.exists('gone'))
subprocess.run('rm -rf w; mkdir w keep 2>/dev/null', shell=True)
def basic():
    w('w/a', b'one'); w('w/a', b'two', 'ab'); assert r('w/a') == b'onetwo'
    with open('w/a', 'r+b') as f: f.seek(1); f.write(b'XX'); f.flush(); f.seek(0); assert f.read() == b'oXXtwo'
    os.truncate('w/a', 2); os.truncate('w/a', 5); assert r('w/a') == b'oX\0\0\0'; w('w/a', b''); return eq(os.stat('w/a').st_size, 0)
t('create, write, append, truncate', basic)
t('O_EXCL on an existing file', lambda: err(errno.EEXIST, os.open, 'w/a', os.O_CREAT | os.O_EXCL))
def over():
    w('w/new', b'new'); w('w/old', b'old' * 1000); f = open('w/old', 'rb'); os.rename('w/new', 'w/old'); x = f.read(); f.close(); return eq((x, r('w/old'), os.path.exists('w/new')), (b'old' * 1000, b'new', False))
t('rename over a file that is open', over)
def dele():
    f = open('w/d', 'w+b'); f.write(b'a' * 5000); f.flush(); os.unlink('w/d'); w('w/d', b'second'); f.write(b'b'); f.flush(); f.seek(0); x = f.read(); k = os.fstat(f.fileno()).st_nlink; f.close(); return eq((x, r('w/d'), k), (b'a' * 5000 + b'b', b'second', 0))
t('delete while open, and the name used again', dele)
def saves():
    for i in range(100): w('w/.tmp', b'%d' % i * 300); os.rename('w/.tmp', 'w/doc')
    return eq((r('w/doc'), os.path.exists('w/.tmp')), (b'99' * 300, False))
t('100 saves through a temporary file', saves)
def chain():
    w('w/1', b'A'); w('w/2', b'B')
    for i in range(30): os.rename('w/1', 'w/t'); os.rename('w/2', 'w/1'); os.rename('w/t', 'w/2')
    return eq((r('w/1'), r('w/2')), (b'A', b'B'))
t('names swapped 30 times', chain)
def dirs():
    os.makedirs('w/x/y/z'); w('w/x/y/z/f', b'deep'); a = err(errno.ENOTEMPTY, os.rmdir, 'w/x'); os.rename('w/x', 'w/q'); assert r('w/q/y/z/f') == b'deep'; w('w/q/y/g', b'late'); os.mkdir('w/e'); os.rename('w/q/y', 'w/e')
    b = err(errno.ENOTEMPTY, os.rename, 'w/q', 'w/e'); return eq((a, b, r('w/e/z/f'), r('w/e/g'), os.listdir('w/q'), os.stat('w/e').st_nlink, err(errno.EINVAL, os.rename, 'w/e', 'w/e/z/k')), (True, True, b'deep', b'late', [], 3, True))
t('folders: rename, over an empty one, not over a full one', dirs)
def perm():
    w('w/p', b''); os.chmod('w/p', 0o4711); os.chown('w/p', 1000, 100); s = os.stat('w/p'); a = (oct(s.st_mode), s.st_uid, s.st_gid); os.chmod('w/p', 0o640); return eq((a, oct(os.stat('w/p').st_mode)), (('0o100711', 1000, 100), '0o100640'))
t('mode and owner (chown takes setuid away)', perm)
t('another user is refused', lambda: eq(subprocess.run(['sh', '-c', 'echo secret > w/s; chmod 600 w/s; adduser -D -H u1 2>/dev/null; su u1 -s /bin/sh -c "cat w/s" 2>&1 | grep -c -i denied'], capture_output=True, text=True).stdout.strip(), '1') if os.path.exists('/etc/passwd') else True)
def times():
    w('w/t', b''); os.utime('w/t', ns=(1234567890123456789, 987654321987654321)); s = os.stat('w/t'); w('w/t', b'x'); return eq((s.st_atime_ns, s.st_mtime_ns, abs(os.stat('w/t').st_mtime - time.time()) < 5), (1234567890123456789, 987654321987654321, True))
t('times to the nanosecond', times)
def links():
    w('w/h1', b'one'); os.link('w/h1', 'w/h2'); os.link('w/h2', 'w/e/h3'); w('w/h2', b'!', 'ab'); a = os.stat('w/h1').st_nlink; os.unlink('w/h1'); w('w/e/h3', b'?', 'ab'); w('w/h1', b'other'); os.rename('w/h2', 'w/h4')
    return eq((a, r('w/h4'), r('w/e/h3'), os.stat('w/h4').st_nlink, os.stat('w/h4').st_ino == os.stat('w/e/h3').st_ino, r('w/h1')), (3, b'one!?', b'one!?', 2, True, b'other'))
t('hard links', links)
def sym(): os.symlink('../w/h4', 'w/l'); os.symlink('nowhere', 'w/l2'); return eq((r('w/l'), os.readlink('w/l2'), os.path.exists('w/l2'), os.lstat('w/l').st_size), (b'one!?', 'nowhere', False, 7))
t('symbolic links', sym)
N = ['ü' * 100, 'a\\b', 'a:b*?"<>|', 'con', 'CON', ' lead', 'trail ', 'dot.', '-x', 'new\nline', 'é', 'é', '😀', 'x' * 255, 'a.crswap', '.penguin']
def names():
    os.mkdir('w/n'); [w('w/n/' + x, x.encode()) for x in N]; return eq((sorted(os.listdir('w/n')), [x for x in N if r('w/n/' + x) != x.encode()], err(errno.ENAMETOOLONG, w, 'w/n/' + 'x' * 256, b'')), (sorted(N), [], True))
t('names that browsers or Windows dislike, %d of them' % len(N), names)
def case():
    os.mkdir('w/c'); w('w/c/readme.md', b'1'); w('w/c/README.md', b'2'); w('w/c/one', b'3'); os.rename('w/c/one', 'w/c/ONE'); os.mkdir('w/c/dir'); w('w/c/dir/x', b'4'); os.rename('w/c/dir', 'w/c/Dir'); os.mkdir('w/c/dir'); w('w/c/dir/X', b'5')
    w('w/c/gone', b'6'); os.remove('w/c/gone'); w('w/c/Gone', b'7'); os.sync()
    return eq((sorted(os.listdir('w/c')), r('w/c/readme.md'), r('w/c/README.md'), r('w/c/ONE'), r('w/c/Dir/x'), r('w/c/dir/X'), r('w/c/Gone')), (['Dir', 'Gone', 'ONE', 'README.md', 'dir', 'readme.md'], b'1', b'2', b'3', b'4', b'5', b'7'))
t('names that differ only in upper and lower case', case)
def long():   # Safari on a Mac stops at about 840: then Linux has to say so, and what it accepted has to be there after a reload
    p = 'w/long'; os.mkdir(p); n = 0
    for i in range(7):
        try: os.mkdir(p + '/' + 'n' * 200)
        except OSError as e: return eq((e.errno, i > 2, err(errno.ENAMETOOLONG, w, p + '/' + 'f' * 201, b'')), (errno.ENAMETOOLONG, True, True))
        p += '/' + 'n' * 200; w(p + '/file', p.encode())
    return True
t('very long paths: kept, or refused', long)
def fifo(): os.mkfifo('w/ff'); p = subprocess.Popen('echo through > w/ff', shell=True); x = r('w/ff'); p.wait(); return eq((x, stat.S_ISFIFO(os.stat('w/ff').st_mode)), (b'through\n', True))
t('fifo', fifo)
def xa():   # this Python has no calls for them; overlay keeps its marks for replaced folders in them
    os.makedirs('w/low/d'); os.makedirs('w/up'); os.makedirs('w/wk'); os.makedirs('/merged', exist_ok=True); w('w/low/d/old', b'1'); w('w/low/gone', b'2'); sh = lambda c: subprocess.run(c, shell=True, capture_output=True, text=True); m = 'mount -t overlay o -o lowerdir=%s/w/low,upperdir=%s/w/up,workdir=%s/w/wk /merged' % (M, M, M)
    x = sh(m); assert x.returncode == 0, x.stderr
    sh('rm -r /merged/d /merged/gone; mkdir /merged/d; echo n > /merged/d/new; umount /merged'); x = sh(m + ' && ls /merged /merged/d; umount /merged'); return eq((x.stdout.split(), x.stderr), (['/merged:', 'd', '/merged/d:', 'new'], ''))
t('extended attributes (an overlay with its changes here)', xa)
def small():
    os.mkdir('w/many'); t0 = time.time(); [w('w/many/%d' % i, b'%d' % i * 20) for i in range(1000)]; a = time.time(); l = len(os.listdir('w/many')); ok = all(r('w/many/%d' % i) == b'%d' % i * 20 for i in range(1000)); b = time.time()
    with os.scandir('w/many') as it: [os.unlink(e.path) for e in it if int(e.name) % 2]
    c = time.time(); print('     1000 files of 20 to 60 bytes: written in %d ms, read in %d ms, half deleted in %d ms' % ((a - t0) * 1000, (b - a) * 1000, (c - b) * 1000)); return eq((l, ok, sorted(map(int, os.listdir('w/many')))), (1000, True, list(range(0, 1000, 2))))
t('1,000 small files, half deleted while listing', small)
def big():
    h = hashlib.md5(); b = bytearray(os.urandom(1 << 20)); t0 = time.time()
    with open('w/big', 'wb') as f:
        for i in range(60): b[0:4] = i.to_bytes(4, 'little'); f.write(b); h.update(b)
        f.flush(); os.fsync(f.fileno())
    t1 = time.time(); g = hashlib.md5()
    with open('w/big', 'rb') as f:
        while x := f.read(1 << 20): g.update(x)
    with open('w/big', 'r+b') as f: f.seek(30 << 20); f.write(b'middle'); f.seek(-6, 1); assert f.read(6) == b'middle'
    return eq((g.digest() == h.digest(), os.stat('w/big').st_size), (True, 60 << 20))
t('60 MB written, read and changed in the middle', big)
def hole():
    with open('w/hole', 'wb') as f: f.seek(40 << 20); f.write(b'end')
    with open('w/hole', 'rb') as f: f.seek((40 << 20) - 3); return eq((f.read(), os.stat('w/hole').st_size), (b'\0\0\0end', (40 << 20) + 3))
t('a hole of 40 MB', hole)
def par():   # shells, not threads: Python's threads are somebody else's test
    l = [subprocess.Popen(['sh', '-c', 'i=0; while [ $i -lt 20 ]; do echo $i >> w/p%d; echo x >> w/all; i=$((i+1)); done' % k]) for k in range(8)]; [p.wait() for p in l]; want = b''.join(b'%d\n' % i for i in range(20)); return eq((all(r('w/p%d' % k) == want for k in range(8)), r('w/all')), (True, b'x\n' * 160))
t('eight writers at once', par)
def sq():
    import sqlite3; c = sqlite3.connect('w/db'); c.execute('create table a(x)'); [(c.execute('insert into a values(?)', (i,)), c.commit()) for i in range(20)]; c.close(); return eq(sqlite3.connect('w/db').execute('select sum(x) from a').fetchone()[0], 190)
t('sqlite, 20 transactions', sq)
def page():
    w('w/linux.txt', 'from Linux\n'.encode()); w('w/both.txt', b'Linux wrote this\n'); os.stat('w/both.txt'); r('w/both.txt'); os.sync(); print('@page files', flush=True)
    for i in range(100):
        time.sleep(.1)
        if os.path.exists('w/page.txt') and r('w/both.txt') != b'Linux wrote this\n': break
    return eq((r('w/page.txt'), r('w/both.txt')), (b'from the page', b'the page wrote over it'))
if '--page' in sys.argv: t('the page sees our files, and we see its changes', page)
# ---- for the next boot ----
def keep():
    k = 'keep/b%d' % boot; os.makedirs(k + '/d1/d2'); w(k + '/f', os.urandom(3000)); w(k + '/big', os.urandom(700000)); os.chmod(k + '/f', 0o601); os.chown(k + '/d1', 7, 8); os.symlink('f', k + '/l'); os.link(k + '/f', k + '/d1/hard'); w(k + '/a\\b', b'bs'); os.mkfifo(k + '/fifo'); os.mkdir(k + '/d1/empty')
    for i in range(200): w(k + '/d1/d2/%d' % i, b'%d' % i * i)
    w(k + '/r1', b'r'); os.rename(k + '/r1', k + '/d1/r2'); os.link(k + '/d1/hard', k + '/hard3'); os.unlink(k + '/f'); os.utime(k + '/big', ns=(5, 1600000000123456789)); w('keep.json', json.dumps(tree()).encode())
t('files for the next boot', keep)
def last(): os.mkdir('many%d' % boot); [w('many%d/f%d' % (boot, i), b'%d' % i * 50) for i in range(300)]; os.sync(); global hold; hold = open('gone', 'wb'); hold.write(b'x' * 100000); hold.flush(); os.unlink('gone'); os.rename('many%d' % boot, 'moved%d' % boot)
t('a folder of 300 files renamed', last)
print('# %d checks, %d failed, %.1f s' % (n, bad, time.time() - t00), flush=True); os._exit(bad)
