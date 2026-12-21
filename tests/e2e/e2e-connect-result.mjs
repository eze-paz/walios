// connect() reports what the relay found (walios extension 0xfb, network/wisp.js connectFailReason).
// It returned 0 as soon as the CONNECT went out, so every port of every host looked open (nmap -sT)
// and a refused connection read as a server that hung up. Checks, through the real relay:
//   an open port connects; a closed one is ECONNREFUSED; one with no answer is ETIMEDOUT --
//   blocking connect, non-blocking connect + select + SO_ERROR, and nmap as an agent runs it
//   (no -sT, no hand-made data files: open/closed/filtered, -sn).
//
//   node tests/e2e/e2e-connect-result.mjs        (headless Chromium; KERNEL_DIR: another kernel/)
import net from 'node:net';
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const C = checker();
// The fixture: a TCP server on this PC that says hi. CLOSED: a port nothing listens on.
const fx = net.createServer((s) => { s.on('error', () => {}); s.end('hi\n'); });
await new Promise((r) => fx.listen(0, '127.0.0.1', r));
const OPEN = fx.address().port;
const tmp = net.createServer(); await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
const CLOSED = tmp.address().port; await new Promise((r) => tmp.close(r));

// 10.99.0.2 is this PC's loopback (the guest's 127.x is its own). 10.99.0.3 never answers: its
// connect goes to CLOSED and the refusal is turned into the timeout an unanswered SYN ends in.
const rig = await startRig({ wisp: true, wispLoopback: true, wispPorts: '*', wispNat: { '10.99.0.2': '127.0.0.1', '10.99.0.3': '127.0.0.1' } });
const c0 = net.connect;
net.connect = function (opt, ...rest) {
  if (!(opt && typeof opt === 'object' && opt.host === '10.99.0.3')) return c0.call(this, opt, ...rest);
  const sk = c0.call(this, { ...opt, port: CLOSED }, ...rest), e0 = sk.emit;
  sk.emit = function (ev, e, ...r) { if (ev === 'error' && e) { e.code = 'ETIMEDOUT'; e.message = 'connect ETIMEDOUT'; } return e0.call(this, ev, e, ...r); };
  return sk;
};

const PY = `
import socket, select, errno
def blocking(host, port):
    s = socket.socket()
    try:
        s.settimeout(None); s.connect((host, port)); return 'ok ' + s.recv(10).decode().strip()
    except OSError as e: return errno.errorcode.get(e.errno, str(e.errno))
    finally: s.close()
def nonblocking(host, port):
    s = socket.socket(); s.setblocking(False)
    r = s.connect_ex((host, port)); first = errno.errorcode.get(r, str(r))
    _, w, _ = select.select([], [s], [], 10)
    soerr = s.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR); s.close()
    return first + ' w=' + str(len(w)) + ' so=' + errno.errorcode.get(soerr, str(soerr))
for name, port in (('open', ${OPEN}), ('closed', ${CLOSED})):
    print('B', name, blocking('10.99.0.2', port)); print('N', name, nonblocking('10.99.0.2', port))
print('B silent', blocking('10.99.0.3', ${OPEN})); print('N silent', nonblocking('10.99.0.3', ${OPEN}))
`;

try {
  await rig.call('boot', 'k', { wisp: true });
  let r = await rig.call('run', 'k', `cat > /tmp/t.py <<'EOF'\n${PY}\nEOF\npython3 /tmp/t.py 2>&1`, 120000);
  const o = r.out;
  C.check('blocking connect: open port connects and reads', /B open ok hi/.test(o), o + r.err);
  C.check('blocking connect: closed port is ECONNREFUSED', /B closed ECONNREFUSED/.test(o), o);
  C.check('blocking connect: no answer is ETIMEDOUT', /B silent ETIMEDOUT/.test(o), o);
  C.check('non-blocking connect: open = EINPROGRESS, writable, SO_ERROR 0', /N open EINPROGRESS w=1 so=0/.test(o), o);
  C.check('non-blocking connect: closed = EINPROGRESS, writable, SO_ERROR ECONNREFUSED', /N closed EINPROGRESS w=1 so=ECONNREFUSED/.test(o), o);
  C.check('non-blocking connect: no answer = SO_ERROR ETIMEDOUT', /N silent EINPROGRESS w=1 so=ETIMEDOUT/.test(o), o);

  // nmap as an agent runs it: no -sT, no data files made by hand. walios runs everything as uid 0
  // without raw sockets: nmap took itself for privileged (a SYN scan, "failed to determine
  // route") until NMAP_UNPRIVILEGED (walios-backend env()) and a build that can read it; and
  // the 11-27 package had none of its data files (nmap-services, nmap-protocols...).
  r = await rig.call('run', 'k', `apk add nmap >/dev/null 2>&1; nmap -Pn -n --max-retries 0 -p ${OPEN},${CLOSED} 10.99.0.2 2>&1; nmap -Pn -n --max-retries 0 -p ${OPEN} 10.99.0.3 2>&1; nmap -sn -n 10.99.0.2 2>&1 | tail -2`, 120000);
  const n = r.out;
  C.check('nmap: its data files are there (no "Unable to find nmap-services")', !/Unable to (find|open)/.test(n), n + r.err);
  C.check('nmap: scans by default (was: setup_target: failed to determine route)', !/failed to determine route/.test(n) && /Nmap scan report for 10\.99\.0\.2/.test(n), n);
  C.check('nmap: the open port is open', new RegExp(`${OPEN}/tcp\\s+open`).test(n), n);
  C.check('nmap: the closed port is closed (was: open)', new RegExp(`${CLOSED}/tcp\\s+closed`).test(n), n);
  C.check('nmap: a port with no answer is filtered (was: open)', new RegExp(`${OPEN}/tcp\\s+filtered`).test(n.split('10.99.0.3').slice(1).join('')), n);
  C.check('nmap -sn: the host is up', /1 host up/.test(n), n);
} finally {
  net.connect = c0;
  await rig.close(); fx.close();
}
console.log(`\n${C.passed} passed, ${C.failed} failed` + (C.failed ? '\n  ' + C.fails.join('\n  ') : ''));
process.exit(C.failed ? 1 : 0);
