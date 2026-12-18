import time, sys
t0 = time.perf_counter()
def t(n, f):
    try: r = f(); print('ok  ' if r else 'FAIL', n, '' if r else repr(r), flush=True)
    except BaseException as e: print('FAIL', n, type(e).__name__, str(e)[-700:], flush=True)
def sq():
    import sqlite3; c = sqlite3.connect('/tmp/a.db'); c.execute('create table a(x)'); c.executemany('insert into a values(?)', [(i,) for i in range(1000)]); c.commit(); c.close()
    return sqlite3.connect('/tmp/a.db').execute('select sum(x) from a').fetchone()[0] == 499500
def z(): import zlib; return zlib.decompress(zlib.compress(b'a' * 100000)) == b'a' * 100000
def np1():
    global np; import numpy as np; print('     numpy', np.__version__, 'imported in', round(time.perf_counter() - t0, 2), 's'); return np.arange(10).sum() == 45
def la(): a = np.random.default_rng(1).random((120, 120)); return bool(np.allclose(np.linalg.inv(a) @ a, np.eye(120)))
def ft(): x = np.random.rand(1024); return bool(np.allclose(np.fft.ifft(np.fft.fft(x)).real, x))
def big(): a = np.ones((2000, 2000)); return float((a * 2 + a).sum()) == 12e6
t('zlib', z); t('sqlite3', sq); t('numpy import', np1); t('linear algebra', la); t('fft + random', ft); t('32 MB arrays', big)
def pd1():
    import pandas as pd; df = pd.DataFrame({'k': np.arange(100000) % 7, 'v': np.arange(100000.)}); print('     pandas', pd.__version__); return df.groupby('k').v.sum().sum() == 4999950000.0
def sp(cmd, want, **k): import subprocess; r = subprocess.run(cmd, capture_output=True, text=True, timeout=10, **k); return (r.stdout, r.returncode) == want or (r, want)
def nofile():
    import subprocess
    try: subprocess.run(['/no/such'])
    except FileNotFoundError: return True
def popen():
    import subprocess; p = subprocess.Popen(['cat'], stdin=subprocess.PIPE, stdout=subprocess.PIPE); return p.communicate(b'y' * 300000)[0] == b'y' * 300000
def killit():
    import subprocess; p = subprocess.Popen(['sleep', '30']); p.terminate(); return p.wait(5) == -15
def osys(): import os; return os.system('exit 3') == 768 and os.popen('echo hey').read() == 'hey\n'
def thr():
    import threading; out = []
    def f(i):
        import zlib, sqlite3; a = np.random.default_rng(i).random((60, 60)); out.append(bool(np.allclose(np.linalg.inv(a) @ a, np.eye(60))) and sqlite3.connect(':memory:').execute('select 5').fetchone()[0] == 5)
    ts = [threading.Thread(target=f, args=(i,)) for i in range(4)]; [x.start() for x in ts]; [x.join(15) for x in ts]; return out == [True] * 4 or out
t('subprocess echo', lambda: sp(['echo', 'x'], ('x\n', 0)) is True); t('shell pipe, exit code', lambda: sp('seq 3 | tail -1; exit 4', ('3\n', 4), shell=True) is True)
t('own cwd, env, session', lambda: sp(['sh', '-c', 'pwd; echo $Q'], ('/tmp\n7\n', 0), cwd='/tmp', env={'Q': '7', 'PATH': '/bin:/usr/bin'}, start_new_session=True) is True)
t('missing program', nofile); t('300 KB through cat', popen); t('terminate', killit); t('os.system, popen', osys)
t('python from python', lambda: sp([sys.executable or 'python3', '-c', 'print(6*7)'], ('42\n', 0)) is True)
if 'np' in globals(): t('numpy in 4 threads', thr)
if len(sys.argv) > 1: t('pandas groupby', pd1)
