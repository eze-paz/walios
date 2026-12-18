import errno, socket, time, select, threading, hashlib
def t(n, f):
    a = time.perf_counter()
    try: r = f(); print('ok  ' if r is True else 'FAIL', n, '%.2f s' % (time.perf_counter() - a) if r is True else repr(r), flush=True)
    except BaseException as e: print('FAIL', n, type(e).__name__, str(e)[-400:], flush=True)
def err(f):
    try: return f()
    except OSError as e: return errno.errorcode.get(e.errno, e)
def conn(p, h='web.test'): return socket.create_connection((h, p), 20)
def rest(s):
    b = bytearray()
    while x := s.recv(1 << 18): b += x
    return bytes(b)
def names(): return socket.gethostbyname('web.test') == '192.0.2.10' and err(lambda: socket.gethostbyname('nowhere.test')) != '192.0.2.10'
def noname():
    try: socket.getaddrinfo('nowhere.test', 80)
    except socket.gaierror as e: return e.errno == socket.EAI_NONAME or e
def url():
    from urllib.request import urlopen, Request
    d = urlopen('http://web.test/down?n=5000000').read(); w = urlopen('http://web.test/sum?n=5000000').read().decode().strip()
    u = urlopen(Request('http://web.test/up', data=d)).read().decode().split(); return hashlib.sha256(d).hexdigest() == w and u == ['5000000', w]
def tls():
    import ssl; from urllib.request import urlopen
    c = ssl.create_default_context(cafile='/root/ca.pem'); r = urlopen('https://web.test/down?n=5000000', context=c).read(); w = urlopen('http://web.test/sum?n=5000000').read().decode().strip(); return hashlib.sha256(r).hexdigest() == w
def tlsbad():
    import ssl
    try: ssl.create_default_context().wrap_socket(conn(443), server_hostname='web.test')
    except ssl.SSLError: return True
def refused(): r = err(lambda: conn(99)), err(lambda: conn(80, 'dead.test')), err(lambda: conn(80, 'no.test')); return r == ('ECONNREFUSED', 'EHOSTUNREACH', 'EHOSTUNREACH') or r
def nonblock():
    s = socket.socket(); s.setblocking(False); r = s.connect_ex(('192.0.2.10', 99)); _, w, _ = select.select([], [s], [], 10)
    return (r, bool(w), s.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)) == (errno.EINPROGRESS, True, errno.ECONNREFUSED)
def half():
    s = conn(9); s.sendall(b'a' * 1000000); s.shutdown(socket.SHUT_WR); return rest(s).decode().split() == ['1000000', hashlib.sha256(b'a' * 1000000).hexdigest()]
def reset():
    s = conn(12); s.send(b'x'); return err(lambda: s.recv(10)) == 'ECONNRESET'
def pipe():      # the server has closed: writing fails soon (the relay, a Node program, sees the reset only at its next write)
    s = conn(11); r = rest(s); time.sleep(.3); e = []
    while len(e) < 6 and e[-1:] in ([], [1]): e.append(err(lambda: s.send(b'x'))); time.sleep(.2)
    return r == b'bye\n' and e[0] == 1 and e[-1] in ('EPIPE', 'ECONNRESET') or (r, e)
def resetout():
    import struct; n = int(rest14()); s = conn(13); s.recv(1); s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0)); s.close(); time.sleep(.5); m = int(rest14()); return m == n + 1 or (n, m)
def rest14():
    from urllib.request import urlopen; return urlopen('http://web.test:14/').read()
def timeout():
    s = conn(7); s.settimeout(.3); a = time.time()
    try: s.recv(1)
    except TimeoutError: return .25 < time.time() - a < 3
def echo():      # both directions at once, pieces of every size
    s = conn(7); d = bytes(i * 7 & 255 for i in range(3000000)); r = []
    def send():
        o, n = 0, 1
        while o < len(d): s.sendall(d[o:o + n]); o += n; n = n * 3 % 100003
    th = threading.Thread(target=send); th.start(); n = 0
    while n < len(d): b = s.recv(50000); n += len(b); r.append(b)
    th.join(); return b''.join(r) == d
def small():
    s = conn(7); s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1); a = time.perf_counter()
    for i in range(200): s.sendall(b'x' * 10); s.recv(10)
    print('     200 round trips of 10 bytes: %.1f ms' % ((time.perf_counter() - a) * 1000)); return True
def many():
    ss = [conn(10) for _ in range(100)]; [s.sendall(b'c%d' % i) for i, s in enumerate(ss)]
    r = [rest(s) for s in ss]; return all(x.startswith(b'c%d of 100\n' % i) and len(x) > 100000 for i, x in enumerate(r))
def udp():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(5); r = []
    for d in (b'hi', b'', b'y' * 1472, b'z' * 1473, bytes(range(256)) * 30): s.sendto(d, ('udp.test', 7)); r.append(s.recvfrom(65535) == (d, ('192.0.2.11', 7)))
    s.sendto(b'twice', ('udp.test', 7)); r.append(s.recv(100) == b'twicetwice'); return all(r) or r
def udprefused():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(5); s.connect(('192.0.2.11', 99)); s.send(b'x'); return err(lambda: s.recv(1)) == 'ECONNREFUSED'
def server():    # socketserver, reached through Linux's own address
    import socketserver
    class H(socketserver.StreamRequestHandler):
        def handle(self): self.wfile.write(self.rfile.readline().upper())
    with socketserver.ThreadingTCPServer(('', 8123), H) as v:
        threading.Thread(target=v.serve_forever, daemon=True).start(); r = []
        for h in ('127.0.0.1', '10.0.2.15'): s = conn(8123, h); s.sendall(b'abc\n'); r.append(rest(s))
        v.shutdown(); return r == [b'ABC\n'] * 2
def aio():
    import asyncio
    async def one(i):
        r, w = await asyncio.open_connection('web.test', 80); w.write(b'GET /%d HTTP/1.0\r\n\r\n' % i); d = await r.read(); w.close(); return d.endswith(b'hello /%d\n' % i)
    async def all_(): return all(await asyncio.gather(*map(one, range(30))))
    return asyncio.run(all_())
for n, f in dict(names=names, no_such_name=noname, urllib=url, https=tls, https_unknown_ca=tlsbad, connect_errors=refused, nonblocking_connect=nonblock, half_close=half, reset_by_server=reset, write_after_close=pipe, reset_by_program=resetout, recv_timeout=timeout, echo_both_ways=echo, small_messages=small, hundred_at_once=many, udp=udp, udp_refused=udprefused, socketserver=server, asyncio_30=aio).items(): t(n, f)
