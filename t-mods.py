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
if len(sys.argv) > 1: t('pandas groupby', pd1)
