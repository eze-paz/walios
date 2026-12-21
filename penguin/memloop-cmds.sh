# memloop-cmds.sh: the speed checks of notes/memloop.md, one t-bench.mjs run (setup's unpack is timed apart; pass 0 = cold):
# TIMING=1 ENGINES=penguin CMDFILE=memloop-cmds.sh WARM=2 TMO=110 ENGINE_TMO=105 node -r ./pw-159.cjs t-bench.mjs
# bench.py is walios's tests/bench/python/bench.py, written by setup; its line BENCHSUM is the sum of its 7 workloads.

#: setup
cat > /root/bench.py <<'PYEOF'
# Pure-Python CPU benchmark, the same file on every engine (walios, Pyodide, WebVM, native).
# Standard library only, Python 3.7+ syntax, no I/O inside the timed region. Each workload
# runs once to warm up, then REPS times; prints "BENCH <name> <median_ms> <min_ms>" per
# workload and "BENCH_DONE <python version>" last. Workloads follow the classic
# pyperformance / benchmarks-game programs (nbody, float, spectral_norm, fannkuch,
# json, regex, richards-style object dispatch).
import json, math, re, sys, time

REPS = int(sys.argv[1]) if len(sys.argv) > 1 else 5


def nbody(steps=10000):
    PI, DAYS = math.pi, 365.24
    SM = 4 * PI * PI
    bodies = [
        [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], SM],
        [[4.84143144246472090e+00, -1.16032004402742839e+00, -1.03622044471123109e-01],
         [1.66007664274403694e-03 * DAYS, 7.69901118419740425e-03 * DAYS, -6.90460016972063023e-05 * DAYS], 9.54791938424326609e-04 * SM],
        [[8.34336671824457987e+00, 4.12479856412430479e+00, -4.03523417114321381e-01],
         [-2.76742510726862411e-03 * DAYS, 4.99852801234917238e-03 * DAYS, 2.30417297573763929e-05 * DAYS], 2.85885980666130812e-04 * SM],
        [[1.28943695621391310e+01, -1.51111514016986312e+01, -2.23307578892655734e-01],
         [2.96460137564761618e-03 * DAYS, 2.37847173959480950e-03 * DAYS, -2.96589568540237556e-05 * DAYS], 4.36624404335156298e-05 * SM],
        [[1.53796971148509165e+01, -2.59193146099879641e+01, 1.79258772950371181e-01],
         [2.68067772490389322e-03 * DAYS, 1.62824170038242295e-03 * DAYS, -9.51592254519715870e-05 * DAYS], 5.15138902046611451e-05 * SM],
    ]
    pairs = [(bodies[i], bodies[j]) for i in range(5) for j in range(i + 1, 5)]
    dt = 0.01
    for _ in range(steps):
        for ((x1, y1, z1), v1, m1), ((x2, y2, z2), v2, m2) in pairs:
            dx, dy, dz = x1 - x2, y1 - y2, z1 - z2
            mag = dt * ((dx * dx + dy * dy + dz * dz) ** -1.5)
            b1m, b2m = m1 * mag, m2 * mag
            v1[0] -= dx * b2m; v1[1] -= dy * b2m; v1[2] -= dz * b2m
            v2[0] += dx * b1m; v2[1] += dy * b1m; v2[2] += dz * b1m
        for r, (vx, vy, vz), m in bodies:
            r[0] += dt * vx; r[1] += dt * vy; r[2] += dt * vz
    return bodies[1][0][0]


class Point(object):
    __slots__ = ('x', 'y', 'z')

    def __init__(self, i):
        self.x = x = math.sin(i)
        self.y = math.cos(i) * 3
        self.z = (x * x) / 2

    def normalize(self):
        norm = math.sqrt(self.x * self.x + self.y * self.y + self.z * self.z)
        self.x /= norm; self.y /= norm; self.z /= norm

    def maximize(self, other):
        self.x = self.x if self.x > other.x else other.x
        self.y = self.y if self.y > other.y else other.y
        self.z = self.z if self.z > other.z else other.z
        return self


def float_bench(n=60000):
    points = [Point(i) for i in range(n)]
    for p in points:
        p.normalize()
    nxt = points[0]
    for p in points[1:]:
        nxt = nxt.maximize(p)
    return nxt.x


def spectral_norm(n=90):
    def a(i, j):
        return 1.0 / (((i + j) * (i + j + 1) >> 1) + i + 1)

    def av(u):
        return [sum(a(i, j) * uj for j, uj in enumerate(u)) for i in range(n)]

    def atv(u):
        return [sum(a(j, i) * uj for j, uj in enumerate(u)) for i in range(n)]

    u = [1.0] * n
    for _ in range(10):
        v = atv(av(u))
        u = atv(av(v))
    vbv = sum(x * y for x, y in zip(u, v))
    vv = sum(y * y for y in v)
    return math.sqrt(vbv / vv)


def fannkuch(n=8):
    perm1 = list(range(n))
    count = [0] * n
    max_flips = 0
    r = n
    while True:
        while r != 1:
            count[r - 1] = r
            r -= 1
        if perm1[0] != 0 and perm1[n - 1] != n - 1:
            perm = perm1[:]
            flips = 0
            k = perm[0]
            while k:
                perm[:k + 1] = perm[k::-1]
                flips += 1
                k = perm[0]
            if flips > max_flips:
                max_flips = flips
        while r != n:
            perm1.insert(r, perm1.pop(0))
            count[r] -= 1
            if count[r] > 0:
                break
            r += 1
        else:
            return max_flips


DOC = {'id': 12345, 'name': 'walios benchmark', 'tags': ['a', 'b', 'c', 'd'] * 5, 'ok': True,
       'nested': [{'k%d' % i: [i, i * 1.5, 'v%d' % i, None, {'deep': [1, 2, 3]}]} for i in range(20)]}


def json_bench(n=600):
    out = 0
    for _ in range(n):
        s = json.dumps(DOC)
        out += len(json.loads(s)['nested'])
    return out


TEXT = ' '.join('user%d@example%d.com visited /path/%d/item?id=%d on 2026-%02d-%02d' % (i, i % 7, i, i * 3, i % 12 + 1, i % 28 + 1)
                for i in range(3000))
PATTERNS = [r'[\w.]+@[\w.]+\.com', r'/path/(\d+)/item\?id=(\d+)', r'\d{4}-\d{2}-\d{2}', r'example[0-6]\.com']


def regex_bench(n=4):
    total = 0
    for _ in range(n):
        for p in PATTERNS:
            total += len(re.findall(p, TEXT))
    return total


class Task(object):
    def __init__(self, ident, prio):
        self.ident, self.prio, self.count = ident, prio, 0

    def step(self, sched):
        self.count += 1
        return sched.pick((self.ident * 7 + self.count) % sched.size)


class Worker(Task):
    def step(self, sched):
        self.count += 2
        return sched.pick((self.ident + self.count * 3) % sched.size)


class Scheduler(object):
    def __init__(self, size):
        self.size = size
        self.tasks = [(Worker if i % 3 else Task)(i, i % 5) for i in range(size)]

    def pick(self, i):
        return self.tasks[i]


def dispatch_bench(n=200000):
    s = Scheduler(97)
    t = s.tasks[0]
    for _ in range(n):
        t = t.step(s)
    return sum(t.count for t in s.tasks)


WORKLOADS = [('nbody', nbody), ('float', float_bench), ('spectral_norm', spectral_norm), ('fannkuch', fannkuch),
             ('json', json_bench), ('regex', regex_bench), ('dispatch', dispatch_bench)]

for name, fn in WORKLOADS:
    fn()  # warm-up
    times = []
    for _ in range(REPS):
        t0 = time.perf_counter()
        fn()
        times.append((time.perf_counter() - t0) * 1000.0)
    times.sort()
    print('BENCH %s %.1f %.1f' % (name, times[len(times) // 2], times[0]))
    sys.stdout.flush()
print('BENCH_DONE %s' % sys.version.split()[0])
PYEOF
echo ok

#: unpack
rm -rf /root/proj && mkdir -p /root/proj && tar -xf /tmp/proj.tar -C /root/proj && ls /root/proj/src | wc -l

#: git-status
cd /root/proj && git status --short | wc -l

#: loop200
i=0; while [ $i -lt 200 ]; do ls / >/dev/null; i=$((i+1)); done; echo $i

#: bench-py
cd /root && python3 bench.py | awk '/^BENCH [a-z]/ { s += $3 } END { printf "BENCHSUM %.1f\n", s }'
