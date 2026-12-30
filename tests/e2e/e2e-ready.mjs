// What poll, select and epoll call readable is readable, and a reader is woken:
//   - a netlink socket and a local UDP socket with nothing in them were always "ready" (2026-12-30:
//     Chromium's network watcher went round 58,000 times a launch);
//   - a pipe's reader is woken when the writer waits, has filled the pipe, ends, or just computes on.
//
//   node tests/e2e/e2e-ready.mjs        (headless; BROWSER, KERNEL_DIR: see lib-kernel-rig)
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
const C = checker();
const PY = String.raw`
import select, socket, struct, threading, time, os, subprocess, sys
def ready(s, ms=0):
    p = select.poll(); p.register(s, select.POLLIN); e = select.epoll(); e.register(s, select.EPOLLIN)
    return ''.join('01'[bool(x)] for x in (p.poll(ms), select.select([s], [], [], ms / 1000)[0], e.poll(ms / 1000)))
def later(f): threading.Timer(0.1, f).start()
nl = socket.socket(16, socket.SOCK_RAW, 0); req = struct.pack('=IHHIIB3x', 20, 18, 0x301, 1, 0, 0)   # RTM_GETLINK, dump
a = ready(nl); b = ready(nl, 30); nl.send(req); c = ready(nl); nl.recv(65536)
later(lambda: nl.send(req)); e = select.epoll(); e.register(nl, select.EPOLLIN); t = time.time(); w = e.poll(5)
print('netlink', a, b, c, ready(nl), bool(w) and time.time() - t < 2)
nl.recv(65536); print('netlink drained', ready(nl))
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.bind(('127.0.0.1', 0)); v = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
a = ready(u); v.sendto(b'x', u.getsockname()); c = ready(u); u.recv(9)
later(lambda: v.sendto(b'y', u.getsockname())); e = select.epoll(); e.register(u, select.EPOLLIN); t = time.time(); w = e.poll(5)
print('udp', a, c, bool(w) and time.time() - t < 2)
CHILD = '''import os, sys, time
k = sys.argv[1]; os.read(0, 1); os.write(1, b"1" * int(sys.argv[2]))
if k == "wait": os.read(0, 1)
if k == "compute":
    t = time.perf_counter()
    while time.perf_counter() - t < 2: pass
'''
for kind, n in (('wait', 1), ('compute', 1), ('end', 1), ('wait', 300000)):
    p = subprocess.Popen([sys.executable, '-c', CHILD, kind, str(n)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    p.stdin.write(b'g'); got = 0
    while got < n: d = p.stdout.read(65536); got += len(d); t = time.time()
    alive = p.poll() is None; p.stdin.close(); p.wait(); late = time.time() - t
    print('pipe', kind, n, got == n, kind != 'compute' or late > 1)
r, w = os.pipe(); L = []
def rd():
    while (d := os.read(r, 65536)): L.append(len(d))
th = threading.Thread(target=rd); th.start()
for i in range(20000): os.write(w, b'x' * 100)
os.close(w); th.join(); print('threads', sum(L))
`;
const rig = await startRig({});
try {
  await rig.call('boot', 'k', {});
  const r = await rig.call('run', 'k', `cat > /tmp/t.py <<'EOF'\n${PY}\nEOF\npython3 /tmp/t.py 2>&1`, 60000), o = r.out;
  const want = [['netlink: empty, waited for, with a reply', 'netlink 000 000 111 111 True'], ['netlink: read empty again', 'netlink drained 000'], ['local UDP', 'udp 000 111 True'],
    ['pipe: the writer waits', 'pipe wait 1 True True'], ['pipe: the writer computes on', 'pipe compute 1 True True'], ['pipe: the writer ends', 'pipe end 1 True True'],
    ['pipe: more than it holds', 'pipe wait 300000 True True'], ['pipe between threads', 'threads 2000000']];
  for (const [n, line] of want) C.check(n, o.split('\n').includes(line), o + r.err);
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
