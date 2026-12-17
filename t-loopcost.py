import time, sys, json, re, numpy as np
r = np.random.default_rng(1); a = r.random((200, 200)); v = r.random(300000); txt = json.dumps([{'a': i, 'b': [1.5] * 5} for i in range(2000)])
def loop(n=200000):
    x = 0
    for i in range(n): x += i & 3
def calls(n=60000):
    def f(x): return x + 1
    for i in range(n): f(i)
T = {'matmul': lambda: a @ a, 'inv': lambda: np.linalg.inv(a), 'sort': lambda: np.sort(v), 'sum': lambda: (v * 2 + 1).sum(), 'fft': lambda: np.fft.fft(v[:65536]), 'loop': loop, 'calls': calls, 'json': lambda: json.loads(txt), 'regex': lambda: re.findall('[0-9]+.[a-z]', txt)}
for n, f in T.items():
    b = 1e9
    for _ in range(30): s = time.perf_counter(); f(); b = min(b, time.perf_counter() - s)
    print('@', sys.argv[1], n, '%.3f' % (b * 1000), flush=True)
