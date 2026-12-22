// recv(MSG_PEEK) leaves the bytes for the next read, on relay sockets and on local ones; MSG_DONTWAIT never waits.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-msg-peek.mjs      (headless; a TCP server of its own on 127.0.0.1)
// On a relay socket the peek used to take the bytes: Chromium peeks one byte of an idle connection, and the next
// TLS record had lost its first byte (ERR_SSL_PROTOCOL_ERROR, pages without styles, 2026-12-23).
import net from 'node:net';
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const big = Buffer.from(Array.from({ length: 300000 }, (_, i) => (i * 7 + (i >> 8)) & 255));
const srv = net.createServer((s) => { s.on('error', () => {}); s.on('data', (d) => { if (d.toString() === 'go') s.write('hello world'); else if (d.toString() === 'big') s.write(big); else if (d.toString() === 'bye') s.end(); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PY = String.raw`
import socket, sys, time, select
P, D = socket.MSG_PEEK, socket.MSG_DONTWAIT
def ok(n, x): print(('ok ' if x else 'BAD ') + n)
def same(name, s, peer_send):
    try: s.recv(5, D); ok(name + ': DONTWAIT with nothing there', False)
    except BlockingIOError: ok(name + ': DONTWAIT with nothing there', True)
    peer_send(); select.select([s], [], [], 10)
    a = s.recv(1, P); b = s.recv(5, P | D); c = s.recvmsg(4, 0, P)[0]
    ok(name + ': peeks see the same bytes', (a, b, c) == (b'h', b'hello', b'hell'))
    ok(name + ': still readable', select.select([s], [], [], 0)[0] == [s])
    x, y = bytearray(3), bytearray(100); n = s.recvmsg_into([x, y])[0]
    ok(name + ': the read gets them all', (n, bytes(x), bytes(y[:8])) == (11, b'hel', b'lo world'))
c = socket.create_connection(('127.0.0.1', int(sys.argv[1]))); same('relay', c, lambda: c.send(b'go'))
c.send(b'big'); got = b''
while len(got) < 300000:
    c.recv(1 + len(got) % 70000, P); got += c.recv(17408)
ok('relay: 300000 bytes with a peek before each read', got == bytes((i * 7 + (i >> 8)) & 255 for i in range(300000)))
c.send(b'bye'); select.select([c], [], [], 10); ok('relay: a peek at the end is the end', c.recv(1, P) == b'' and c.recv(1) == b'')
a, b = socket.socketpair(); same('pair', a, lambda: b.send(b'hello world'))
l = socket.socket(); l.bind(('127.0.0.1', 0)); l.listen(1); q = socket.create_connection(l.getsockname()); w = l.accept()[0]; same('local tcp', q, lambda: w.send(b'hello world'))
`;
const c = checker(), rig = await startRig({ wisp: true, wispLoopback: true, wispPorts: '*', wispNat: { '10.99.0.2': '127.0.0.1' } });
try {
  await rig.call('boot', 'k', { wisp: true });
  const r = await rig.call('run', 'k', "cat > /tmp/t.py <<'__E'\n" + PY.replace("'127.0.0.1', int(sys", "'10.99.0.2', int(sys") + '\n__E\npython3 /tmp/t.py ' + srv.address().port, 40000);
  for (const l of r.out.split('\n').filter((x) => /^(ok|BAD) /.test(x))) c.check(l.replace(/^\w+ /, ''), l.startsWith('ok '));
  c.check('all 14 ran', (r.out.match(/^(ok|BAD) /gm) || []).length === 14, JSON.stringify({ code: r.code, err: (r.err || '').slice(-600) }));
} finally { await rig.close(); srv.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
