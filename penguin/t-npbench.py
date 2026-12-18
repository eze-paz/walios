import time, numpy as np
r = np.random.default_rng(1); a = r.random((300, 300)); v = r.random(2000000)
def t(n, f):
    b = 1e9
    for _ in range(5): s = time.perf_counter(); f(); b = min(b, time.perf_counter() - s)
    print('np %-8s %.1f ms' % (n, b * 1000)); return b
print('np total %.1f ms' % (1000 * sum([t('matmul', lambda: a @ a), t('inv', lambda: np.linalg.inv(a)), t('sort', lambda: np.sort(v)), t('sum', lambda: (v * 2 + 1).sum()), t('fft', lambda: np.fft.fft(v[:262144]))])))
