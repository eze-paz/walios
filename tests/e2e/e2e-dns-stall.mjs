// A name lookup makes only its own program wait. The kernel used to wait for the answer: with a relay that does not
// answer walios's lookup message (0xf6: any relay but network/wisp.js), every program stood still ~0.9 s per name
// (Chromium in the desktop demo looks up three before its first page, 2026-12-24).
//   BROWSER=chromium|firefox  node tests/e2e/e2e-dns-stall.mjs      (headless; KERNEL_DIR: another kernel/)
// Playwright's WebKit on Windows fails the last check: 0.6-5 s when several programs start (Safari on a Mac: under 100 ms, 2026-12-25).
import dns from 'node:dns';
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

// *.silent.test: the relay never answers. known.test: it does. (nothing leaves this computer)
const fake = (host) => (/\.silent\.test$/.test(host) ? new Promise(() => {}) : host === 'known.test' ? Promise.resolve([{ address: '93.184.215.14', family: 4 }]) : null);
const real = dns.lookup, realP = dns.promises.lookup, one = (l, o) => (o && o.all ? l : l[0]);
dns.promises.lookup = (host, o) => { const f = fake(host); return f ? f.then((l) => one(l, o)) : realP(host, o); };
dns.lookup = (host, o, cb) => { const f = fake(host); if (!f) return real(host, o, cb); if (typeof o === 'function') { cb = o; o = {}; } f.then((l) => (o && o.all ? cb(null, l) : cb(null, l[0].address, 4))); };

// Another program: the longest it was kept from a system call, until the lookups are done. (One Python, and lookups by
// busybox: two Pythons run out of memory in WebKit.)
const PY = String.raw`
import os, time
print('ticking', flush=True); open('/tmp/on', 'w').close(); last, worst, end = time.monotonic(), 0, time.monotonic() + 40
while not os.path.exists('/tmp/done') and last < end:
    time.sleep(0.002); t = time.monotonic(); worst = max(worst, t - last); last = t
print('worst', int(worst * 1000))
`;
const SH = `cat > /tmp/t.py <<'EOF'
${PY}
EOF
look() { echo "$1 $(nslookup $1 2>&1 | grep '^Address' | tail -1 | grep -o '[0-9.]*$')"; }
python3 /tmp/t.py & while [ ! -e /tmp/on ]; do sleep 0.1; done
for i in 1 2 3; do look n$i.silent.test; done; look n1.silent.test; look known.test
look a.silent.test & look b.silent.test & look c.silent.test & wait %2 %3 %4; touch /tmp/done; wait`;
const C = checker(), rig = await startRig({ wisp: true });
try {
  await rig.call('boot', 'k', { wisp: true });
  const r = await rig.call('run', 'k', SH, 90000), o = r.out + r.err, worst = +(/worst (\d+)/.exec(o) || [])[1];
  const ips = (n) => [...o.matchAll(new RegExp('^' + n + '\\.(?:silent\\.)?test (\\d+\\.\\d+\\.\\d+\\.\\d+)$', 'gm'))].map((m) => m[1]);
  C.check('names the relay is silent about get an address each', new Set([...ips('n1'), ...ips('n2'), ...ips('n3')]).size === 3, o);
  C.check('the same name has the same address', ips('n1').length === 2 && ips('n1')[0] === ips('n1')[1], o);
  C.check('a name the relay knows has its real address', ips('known')[0] === '93.184.215.14', o);
  C.check('three lookups at once: three addresses', new Set([...ips('a'), ...ips('b'), ...ips('c')]).size === 3, o);
  C.check(`another program kept running meanwhile (longest wait ${worst} ms; was ~900 a name)`, worst < 700, o);
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed` + (C.failed ? '\n  ' + C.fails.join('\n  ') : ''));
process.exit(C.failed ? 1 : 0);
