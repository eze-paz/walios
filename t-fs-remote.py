# Checks of storage behind fs-remote.js (the fake HTTP store of fs-hook.mjs): python3 remote.py /r
import os, sys, time, errno, subprocess, threading
os.chdir(sys.argv[1]); bad = n = 0
def t(name, f):
    global bad, n; n += 1; t0 = time.time()
    try: r = f()
    except BaseException as e: r = type(e).__name__ + ' ' + str(e)[:300]
    ok = r is None or r is True; bad += not ok; print('ok  ' if ok else 'FAIL', name, '' if ok else repr(r), '%.2f s' % (time.time() - t0), flush=True)
def w(p, d):
    with open(p, 'wb') as f: f.write(d)
def r(p):
    with open(p, 'rb') as f: return f.read()
def eq(a, b): return True if a == b else 'got %r, wanted %r' % (a, b)
def err(e, f, *a):
    try: f(*a)
    except OSError as x: return True if x.errno == e else 'got ' + errno.errorcode.get(x.errno, str(x.errno))
    return 'no error'
t('read', lambda: eq(r('docs/hello.txt'), b'hello from far away\n'))
t('list 300 names with their attributes', lambda: eq(len([os.stat(e.path) for e in os.scandir('many')]), 300))
t('read 20 MB', lambda: eq(r('big.bin') == b'abcdefghij' * (2 << 20), True))
def part():
    with open('big.bin', 'rb') as f: f.seek(15000003); return eq(f.read(7), b'defghij')
t('read from the middle', part)
def slow():
    out = []; th = threading.Thread(target=lambda: out.append(r('slow.txt'))); t0 = time.time(); th.start(); time.sleep(.1); k = 0; worst = 0
    while th.is_alive() and k < 100000: a = time.time(); os.stat('docs/hello.txt'); r('many/%d' % (k % 300)) if k < 300 else None; os.getppid(); worst = max(worst, time.time() - a); k += 1; time.sleep(.002)
    th.join(); took = time.time() - t0; print('     %d other reads of the same mount meanwhile, the slowest took %d ms' % (k, worst * 1000)); return eq((out, took > 1.9, k > 50, worst < 1), ([b'finally\n'], True, True, True))
t('an answer that takes 2 s holds up nobody else', slow)
def killed(): p = subprocess.Popen(['cat', 'hang.txt']); time.sleep(.3); p.kill(); t0 = time.time(); p.wait(); return eq(time.time() - t0 < 1, True)
t('a program that waits for an answer can be killed', killed)
# Linux reads files ahead and through its page cache: a failed read is always EIO there, on any network filesystem mounted like this one
t('no answer: EIO after the time limit', lambda: err(errno.EIO, r, 'hang.txt'))
t('refused while reading: EIO', lambda: err(errno.EIO, r, 'denied.txt')); t('broken: EIO', lambda: err(errno.EIO, r, 'broken.txt')); t('connection cut: EIO', lambda: err(errno.EIO, r, 'cut.txt')); t('not there: ENOENT', lambda: err(errno.ENOENT, r, 'nothing'))
t('a folder that may not be listed: EACCES', lambda: err(errno.EACCES, os.listdir, 'denied')); t('a file that may not be written: EACCES from close()', lambda: err(errno.EACCES, w, 'denied.txt', b'new'))
t('two failures, then fine', lambda: eq(r('flaky.txt'), b'third time lucky\n'))
def wr(): w('docs/new', b'1' * 300000); w('docs/new', b'22'); f = open('docs/new', 'ab'); f.write(b'3'); f.close(); os.rename('docs/new', 'docs/hello.txt'); return eq((r('docs/hello.txt'), sorted(os.listdir('docs'))), (b'223', ['hello.txt']))
t('write, append, rename over a file', wr)
def full():
    f = open('full.txt', 'wb'); f.write(b'x' * 100000); return err(errno.ENOSPC, f.close)
t('no room there: close() says ENOSPC', full)
def fsy():
    fd = os.open('full2.txt', os.O_CREAT | os.O_WRONLY); os.write(fd, b'x'); a = err(errno.ENOSPC, os.fsync, fd)
    try: os.close(fd)
    except OSError: pass
    return a
t('fsync says it too', fsy)
def dirs(): os.makedirs('a/b'); w('a/b/f', b'x'); x = err(errno.ENOTEMPTY, os.rmdir, 'a/b'); os.rename('a', 'c'); y = r('c/b/f'); os.unlink('c/b/f'); os.rmdir('c/b'); os.rmdir('c'); return eq((x, y, os.path.exists('c'), os.path.exists('a')), (True, b'x', False, False))
t('folders', dirs)
t('links are refused: EPERM', lambda: eq((err(errno.EPERM, os.symlink, 'x', 'l'), err(errno.EPERM, os.link, 'docs/hello.txt', 'l')), (True, True)))
def else_():
    a = r('many/1'); print('@page elsewhere', flush=True)
    for i in range(80):
        time.sleep(.1)
        if os.path.exists('docs/came.txt') and r('many/1') != a: return eq((r('docs/came.txt'), r('many/1')), (b'new one', b'changed there'))
    return 'never seen'
t('changes made elsewhere', else_)
print('# %d checks, %d failed' % (n, bad), flush=True); os._exit(bad)
