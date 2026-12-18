import socket, time, sys
from urllib.request import urlopen, Request
def ms(n, f): a = time.perf_counter(); f(); print('B', n, '%.1f' % ((time.perf_counter() - a) * 1000), flush=True)
def down():
    r = urlopen('http://web.test/down?n=50000000'); n = 0; b = bytearray(1 << 18)
    while k := r.readinto(b): n += k
    assert n == 50000000, n
def up():
    s = socket.create_connection(('web.test', 80)); d = bytes(1 << 18); n = 50000000; s.sendall(b'POST /up HTTP/1.0\r\nContent-Length: %d\r\n\r\n' % n)
    while n: k = min(n, len(d)); s.sendall(d[:k]); n -= k
    r = b''
    while x := s.recv(4096): r += x
    assert b'\n50000000 ' in r, r
def trips():
    s = socket.create_connection(('web.test', 7)); s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    for _ in range(200): s.sendall(b'0123456789'); s.recv(10)
def conns():
    for _ in range(50): urlopen('http://web.test/x').read()
urlopen('http://web.test/x').read(); ms('download_50MB', down); ms('upload_50MB', up); ms('200_round_trips', trips); ms('50_requests', conns)
