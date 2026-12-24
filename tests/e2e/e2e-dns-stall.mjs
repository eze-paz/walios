// A name lookup makes only its own program wait. The kernel used to wait for the answer: with a relay that does not
// answer walios's lookup message (0xf6: any relay but network/wisp.js), every program stood still ~0.9 s per name
// (Chromium in the desktop demo looks up three before its first page, 2026-12-24).
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-dns-stall.mjs      (headless; KERNEL_DIR: another kernel/)
import dns from 'node:dns';
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

// *.silent.test: the relay never answers. known.test: it does. (nothing leaves this computer)
const fake = (host) => (/\.silent\.test$/.test(host) ? new Promise(() => {}) : host === 'known.test' ? Promise.resolve([{ address: '93.184.215.14', family: 4 }]) : null);
const real = dns.lookup, realP = dns.promises.lookup, one = (l, o) => (o && o.all ? l : l[0]);
dns.promises.lookup = (host, o) => { const f = fake(host); return f ? f.then((l) => one(l, o)) : realP(host, o); };
dns.lookup = (host, o, cb) => { const f = fake(host); if (!f) return real(host, o, cb); if (typeof o === 'function') { cb = o; o = {}; } f.then((l) => (o && o.all ? cb(null, l) : cb(null, l[0].address, 4))); };

const PY = String.raw`
import socket, subprocess, sys, threading, time
def ip(n):
    try: return socket.gethostbyname(n)
    except OSError as e: return 'fail'
if sys.argv[1] == 'tick':     # another program: the longest it was kept from a system call
    import os
    end, last, worst = time.monotonic() + 5, time.monotonic(), 0
    while last < end:
        os.stat('/tmp'); time.sleep(0.002); t = time.monotonic(); worst = max(worst, t - last); last = t
    print(int(worst * 1000))
elif sys.argv[1] == 'down': t = time.monotonic(); print('down', ip('late.silent.test'), int(time.monotonic() - t))
else:
    p = subprocess.Popen([sys.executable, __file__, 'tick'], stdout=subprocess.PIPE, text=True); time.sleep(1.5)
    a = [ip('n%d.silent.test' % i) for i in range(3)]
    print('silent', *a); print('again', ip('n0.silent.test') == a[0]); print('known', ip('known.test'))
    r = {}; T = [threading.Thread(target=lambda i=i: r.__setitem__(i, ip('t%d.silent.test' % i))) for i in range(4)]
    [t.start() for t in T]; [t.join() for t in T]; print('threads', len(set(r.values())), 'fail' in r.values())
    print('worst', p.communicate()[0].strip())
`;
const C = checker(), rig = await startRig({ wisp: true });
try {
  await rig.call('boot', 'k', { wisp: true });
  const r = await rig.call('run', 'k', `cat > /tmp/t.py <<'EOF'\n${PY}\nEOF\npython3 /tmp/t.py all 2>&1`, 60000), o = r.out + r.err, worst = +(/worst (\d+)/.exec(o) || [])[1];
  C.check('names the relay is silent about get an address each', /silent 10\.\S+ 10\.\S+ 10\.\S+/.test(o), o);
  C.check('the same name has the same address', /again True/.test(o), o);
  C.check('a name the relay knows has its real address', /known 93\.184\.215\.14/.test(o), o);
  C.check('four lookups at once: four addresses', /threads 4 False/.test(o), o);
  C.check(`another program kept running meanwhile (longest wait ${worst} ms; was ~900)`, worst < 400, o);
  await rig.call('relay', 'k', 'ws://127.0.0.1:9/', null);
  const d = await rig.call('run', 'k', 'python3 /tmp/t.py down 2>&1', 60000);
  C.check('no relay: the lookup fails', /down fail/.test(d.out), d.out + d.err);
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed` + (C.failed ? '\n  ' + C.fails.join('\n  ') : ''));
process.exit(C.failed ? 1 : 0);
