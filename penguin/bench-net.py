# python3 bench-net.py [size ...]: network speed through the guest's sockets, against the test server web.test (net-testservers.mjs).
# For each size (bytes): download over HTTP (urllib), upload over a raw socket. Then 200 round trips of 10 bytes on one connection and
# 50 small HTTP requests, each on a new connection. Prints "B <name> <ms>" per test.
import socket, time, sys
from urllib.request import urlopen
def ms(n, f):
    a = time.perf_counter(); f(); print('B', n, '%.1f' % ((time.perf_counter() - a) * 1000), flush=True)
def name(n): return '%dMB' % (n // 1000000) if n >= 1000000 else '%dKB' % (n // 1000)
def down(size):
    def f():
        r = urlopen('http://web.test/down?n=%d' % size); n = 0; b = bytearray(1 << 18)
        while k := r.readinto(b): n += k
        assert n == size, n
    return f
def up(size):
    def f():
        s = socket.create_connection(('web.test', 80)); d = bytes(1 << 18); n = size
        s.sendall(b'POST /up HTTP/1.0\r\nContent-Length: %d\r\n\r\n' % n)
        while n: k = min(n, len(d)); s.sendall(d[:k]); n -= k
        r = b''
        while x := s.recv(4096): r += x
        assert b'\n%d ' % size in r, r
    return f
def trips():
    s = socket.create_connection(('web.test', 7)); s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    for _ in range(200): s.sendall(b'0123456789'); s.recv(10)
def conns():
    for _ in range(50): urlopen('http://web.test/x').read()
urlopen('http://web.test/x').read()
for size in [int(a) for a in sys.argv[1:]] or [1000000, 50000000]:
    ms('download_' + name(size), down(size)); ms('upload_' + name(size), up(size))
ms('200_round_trips', trips); ms('50_requests', conns)
