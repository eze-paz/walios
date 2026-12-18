# Best times of small pieces of work, for t-cost.sh. loopcost.py <version> np: numpy and small loops.
# loopcost.py <version>: the 7 workloads of bench.py in short slices after a warm-up, scaled to bench.py's sizes: a busy PC disturbs short slices less.
import time, sys, json, re
def best(f, n, warm=0):
    e = time.perf_counter() + warm
    while time.perf_counter() < e: f()
    b = 1e9
    for _ in range(n): s = time.perf_counter(); f(); b = min(b, time.perf_counter() - s)
    return b * 1000
if sys.argv[2:] == ['np']:
    import numpy as np
    r = np.random.default_rng(1); a = r.random((200, 200)); v = r.random(300000); txt = json.dumps([{'a': i, 'b': [1.5] * 5} for i in range(2000)])
    def loop(n=200000):
        x = 0
        for i in range(n): x += i & 3
    def calls(n=60000):
        def f(x): return x + 1
        for i in range(n): f(i)
    T = {'matmul': lambda: a @ a, 'inv': lambda: np.linalg.inv(a), 'sort': lambda: np.sort(v), 'sum': lambda: (v * 2 + 1).sum(), 'fft': lambda: np.fft.fft(v[:65536]), 'loop': loop, 'calls': calls, 'json': lambda: json.loads(txt), 'regex': lambda: re.findall('[0-9]+.[a-z]', txt)}
    for n, f in T.items(): print('@', sys.argv[1], n, '%.3f' % best(f, 30), flush=True)
else:
    me = sys.argv[1]; sys.argv[1:] = []; g = {'__name__': 'bench'}; exec(open('/root/bench.py').read().split('WORKLOADS =')[0], g)
    T = [('nbody', 'nbody', 500, 20), ('float', 'float_bench', 4000, 15), ('spectral_norm', 'spectral_norm', 30, 9), ('fannkuch', 'fannkuch', 6, 80), ('json', 'json_bench', 120, 5), ('regex', 'regex_bench', 1, 4), ('dispatch', 'dispatch_bench', 10000, 20)]
    for n, f, size, scale in T: print('@', me, n, '%.3f' % (scale * best(lambda: g[f](size), 15, .15)), flush=True)
    for n, f, size, scale in T: print('@', me, n, '%.3f' % (scale * best(lambda: g[f](size), 15)), flush=True)
