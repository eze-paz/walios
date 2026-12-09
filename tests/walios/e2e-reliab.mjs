// walios reliability regressions (2026-11-30), on the real kernel in headless Chromium
// (lib-kernel-rig.mjs), in each engine:
//
//  autostart  a server whose program came from `apk add` (lazily: "fetched on first run")
//             autostarts from argv ['rclone', 'rcd', ...] with need:'rclone' -- it used to run
//             on busybox ("rclone: applet not found") and every client was refused; a refusal
//             now says why; packages registered before a run survive the next run's manifest
//             (what sandpie now does with a restored VM's packages).
//  relay      a kernel whose WISP relay is dead fails fast (DNS SERVFAIL, connect ENETUNREACH,
//             'relay-down' to the host) instead of answering made-up 10.x addresses and hanging;
//             repointed at a live relay ({t:'relay'}) it works without a new kernel.
//  drop       the relay WebSocket cut mid-download: the guest's read ends (no hang) and the next
//             request works after the reconnect.
//  wispsend   one write() bigger than the 64 KB socket window is a partial write, not an error.
//  opfs       one /root request whose host round trips add up past the bridge's watchdog budget
//             answers EIO by itself (no 'stuck', channel not poisoned, /root keeps working); a
//             request that really stalls past the watchdog poisons the channel only until it
//             settles ('recovered').
//
//   node tests/walios/e2e-reliab.mjs [coi|nocoi|both] [only=autostart,relay,...]
//   KERNEL_DIR=<walios checkout>/kernel   test that kernel instead of walios/'s copy
// Needs walios/ core assets (busybox.wasm, rootfs.tar.gz, ...) and ../sandpie-server/wisp.js.
import http from 'node:http';
import { startRig, checker } from './lib-kernel-rig.mjs';

const which = process.argv[2] && !process.argv[2].startsWith('only=') ? process.argv[2] : 'both';
const onlyArg = process.argv.find((a) => a.startsWith('only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(5).split(',')) : null;
const want = (n) => !ONLY || ONLY.has(n);
const C = checker();
const req = (path, obj) => { const b = JSON.stringify(obj || {}); return 'POST /' + path + ' HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b; };

// fixture behind the relay: fx.test -> 10.99.0.2 (the guest) -> 127.0.0.1 (this PC)
const fx = http.createServer((q, s) => {
  if (q.url.startsWith('/hello')) { s.writeHead(200, { 'content-type': 'text/plain' }); return s.end('hello-fixture\n'); }
  if (q.url.startsWith('/slow')) {   // 64 KB every 100 ms for ~20 s
    s.writeHead(200, { 'content-type': 'application/octet-stream' });
    let n = 0; const t = setInterval(() => { if (++n > 200 || s.destroyed) { clearInterval(t); return s.end(); } s.write(Buffer.alloc(65536, 120)); }, 100);
    s.on('close', () => clearInterval(t)); return;
  }
  if (q.method === 'POST') { let n = 0; q.on('data', (d) => { n += d.length; }); q.on('end', () => { s.writeHead(200); s.end('got ' + n + '\n'); }); return; }
  s.writeHead(404); s.end();
});
fx.keepAliveTimeout = 600000;
await new Promise((r) => fx.listen(0, '127.0.0.1', r));
const FXP = fx.address().port;

async function engine(nocoi) {
  const tag = nocoi ? 'nocoi' : 'coi';
  console.log(`\n=== ${tag} ===`);
  const rig = await startRig({ nocoi, wisp: true, wispLoopback: true, wispPorts: '*', wispHosts: { 'fx.test': '10.99.0.2' }, wispNat: { '10.99.0.2': '127.0.0.1' } });
  try {
    if (want('autostart')) {
      await rig.call('boot', 'a', {});
      let r = await rig.call('run', 'a', 'apk add rclone', 300000);
      C.check(`${tag} autostart: apk add rclone is lazy`, /added \(fetched on first run\)/.test(r.out), r.out + r.err);
      // a server that needs a program nobody installed: refused, and the refusal says why
      await rig.call('autostart', 'a', [{ ports: [5599], need: 'no-such-prog', argv: ['no-such-prog'] }]);
      r = await rig.call('http', 'a', 5599, req('x'), 20000);
      C.check(`${tag} autostart: a missing need is named in the refusal`, !r.ok && /needs no-such-prog/.test(r.why || ''), JSON.stringify(r));
      // the program by its own name, need = the package: starts on the first client
      await rig.call('autostart', 'a', [{ ports: [5572], need: 'rclone', argv: ['rclone', 'rcd', '--rc-addr', '127.0.0.1:5572', '--rc-no-auth'], env: { HOME: '/tmp' }, wait: 90000 }]);
      r = await rig.call('http', 'a', 5572, req('rc/noop', { a: 1 }), 120000);
      C.check(`${tag} autostart: argv[0] = rclone (a lazily added package) starts and answers`, r.status === 200 && /"a": 1/.test(r.body), JSON.stringify(r).slice(0, 600));
      // a server that exits at once: the refusal carries its exit code
      await rig.call('autostart', 'a', [{ ports: [5598], argv: ['sh', '-c', 'exit 7'] }]);
      r = await rig.call('http', 'a', 5598, req('x'), 20000);
      C.check(`${tag} autostart: a server that dies is reported with its exit code`, !r.ok && /exited with code 7/.test(r.why || ''), JSON.stringify(r));
      // packages registered before a run (sandpie: a restored VM's) survive the next run
      await rig.call('boot', 'b', {});
      await rig.page.evaluate(() => { const k = window.RIG.K.get('b'); k.w.postMessage({ t: 'add-pkg', name: 'jq', url: location.origin + '/cdn/' + 'never-fetched.wasm' }); });
      r = await rig.call('run', 'b', 'command -v jq; echo run1', 60000);
      const r2 = await rig.call('run', 'b', 'command -v jq; echo run2', 60000);
      C.check(`${tag} add-pkg before a run: still installed on the next run`, /\/bin\/jq/.test(r.out) && /\/bin\/jq\s+run2/.test(r2.out), r.out + ' | ' + r2.out);
      await rig.call('terminate', 'b');
      // Python subprocess (posix_spawn): crashed on the in-process engine ('Cannot convert a BigInt value to a number')
      const sp = await rig.call('run', 'a', `python3 -c "import subprocess, os; print(subprocess.run(['echo', 'sub-ok'], capture_output=True, text=True).stdout.strip(), os.system('true'))"`, 120000);
      C.check(`${tag} python subprocess / os.system work`, /sub-ok 0/.test(sp.out), sp.out + sp.err.slice(-400));
      const ks = await rig.call('kstats', 'a', 10000);
      C.check(`${tag} kstats answers between runs (autostarts listed)`, ks && Array.isArray(ks.autostarts) && ks.autostarts.some((x) => x.ports.includes(5572) && x.pid), JSON.stringify(ks && ks.autostarts));
      await rig.call('terminate', 'a');
    }
    if (want('relay')) {
      await rig.call('boot', 'r', { wisp: 'ws://127.0.0.1:9/wisp' });   // nothing listens on port 9
      let r = await rig.call('run', 'r', 'sleep 3; t0=$(date +%s); wget -q -T 20 -O- http://fx.test:' + FXP + '/hello; echo "rc=$? dt=$(( $(date +%s) - t0 ))"', 90000);
      const dt = +((/dt=(\d+)/.exec(r.out) || [])[1] ?? 99);
      // <= 6 s: the relay answers SERVFAIL at once; musl's resolver retries and then waits out its own
      // 5 s timeout. (Before: a made-up 10.x address, then connect waited 8 s for the relay.)
      C.check(`${tag} relay: dead relay -> wget fails fast (${dt}s), not a hang`, /rc=[1-9]/.test(r.out) && dt <= 6, r.out + r.err);
      r = await rig.call('run', 'r', 'nslookup fx.test 2>&1 | tail -2; echo rc=$?', 60000);
      C.check(`${tag} relay: dead relay -> DNS fails instead of a made-up 10.x address`, !/Address:? *10\.0\.0\./.test(r.out), r.out);
      const ev = await rig.call('events', 'r');
      C.check(`${tag} relay: the host hears relay-down`, ev.some((e) => e.t === 'relay-down'), JSON.stringify(ev).slice(0, 400));
      await rig.call('relay', 'r', rig.wispUrl);
      r = await rig.call('run', 'r', 'sleep 1; wget -q -T 20 -O- http://fx.test:' + FXP + '/hello; echo rc=$?', 90000);
      C.check(`${tag} relay: repointed at a live relay, the same kernel connects`, /hello-fixture/.test(r.out) && /rc=0/.test(r.out), r.out + r.err);
      await rig.call('terminate', 'r');
    }
    if (want('drop')) {
      await rig.call('boot', 'd', { wisp: true });
      const p = rig.call('run', 'd', 't0=$(date +%s); wget -q -T 30 -O /tmp/slow http://fx.test:' + FXP + '/slow; echo "rc=$? size=$(wc -c < /tmp/slow) dt=$(( $(date +%s) - t0 ))"', 120000);
      await new Promise((r) => setTimeout(r, 6000));
      const n = rig.dropRelay();
      const r = await p;
      const dt = +((/dt=(\d+)/.exec(r.out) || [])[1] ?? 99);
      C.check(`${tag} drop: relay cut mid-download (${n} socket) -> the read ends (dt=${dt}s), no hang`, r.code !== 'timeout' && dt < 20 && /size=\d+/.test(r.out), r.out + r.err);
      const r2 = await rig.call('run', 'd', 'sleep 1; wget -q -T 20 -O- http://fx.test:' + FXP + '/hello; echo rc=$?', 90000);
      C.check(`${tag} drop: the next request works after the reconnect`, /hello-fixture/.test(r2.out), r2.out + r2.err);
      if (want('wispsend')) {
        // ONE write() of 300 KB (perl syswrite): a partial write the client continues, not an error
        // (it threw out of the syscall), and every byte arrives (Chromium sent the >64 KB WISP message
        // as several WebSocket frames and the relay dropped the continuations)
        const pl = 'use IO::Socket::INET; my $s = IO::Socket::INET->new(PeerAddr => "fx.test", PeerPort => ' + FXP + ') or die "connect: $!"; '
          + 'my $b = "POST /post HTTP/1.0\\r\\nContent-Length: 300000\\r\\n\\r\\n" . ("x" x 300000); my ($off, $first) = (0, -1); '
          + 'while ($off < length $b) { my $n = syswrite($s, $b, length($b) - $off, $off); die "write: $!" unless defined $n; $first = $n if $first < 0; $off += $n; } '
          + 'local $/; my $r = <$s>; print "first=$first\\n$r";';
        const r3 = await rig.call('run', 'd', "perl -e '" + pl + "'; echo rc=$?", 120000); if (r3.code !== 0) r3.out = 'code=' + r3.code + ' ms=' + r3.ms + ' ' + r3.out;
        C.check(`${tag} wispsend: a 300 KB single write() through the relay arrives whole`, /got 300000/.test(r3.out) && /rc=0/.test(r3.out), r3.out + r3.err);
      }
      await rig.call('terminate', 'd');
    }
    if (want('opfs')) {
      await rig.call('boot', 'o', { opfs: true });
      await rig.page.evaluate(() => { window.RIG_HOST_DELAY = 600000; });   // the host never answers in time
      await rig.call('run', 'o', 'echo warm > /root/warm.txt', 60000);
      // 4 host round trips x 5 s each, budget 8 s: the sum is past the watchdog
      await rig.call('opfsMsg', 'o', { t: 'debug-hostwaits', rel: 'slowdir', n: 4, ms: 5000, budgetMs: 8000 });
      await rig.call('events', 'o');
      let r = await rig.call('run', 'o', 't0=$(date +%s); cat /root/slowdir/x 2>&1; echo "rc=$? dt=$(( $(date +%s) - t0 ))"; echo after > /root/ok.txt && cat /root/ok.txt', 120000);
      let ev = await rig.call('events', 'o');
      C.check(`${tag} opfs: host waits past the budget -> EIO from the request itself`, /rc=[1-9]/.test(r.out) && /dt=([0-9]|1[0-2])\b/.test(r.out), r.out + r.err);
      C.check(`${tag} opfs: no 'stuck', the channel is not poisoned`, !ev.some((e) => e.t === 'stuck') && /^after$/m.test(r.out), JSON.stringify(ev).slice(0, 300) + ' ' + r.out);
      // a slow call that does settle (12 s > the 8 s watchdog): poisoned, then recovered. mkdir, not
      // cat: an open has the download budget (minutes), so the watchdog would not fire.
      await rig.call('opfsMsg', 'o', { t: 'debug-hostwaits', rel: 'slowfile', n: 1, ms: 12000, sleep: true, budgetMs: 8000 });
      r = await rig.call('run', 'o', 'mkdir /root/slowfile 2>&1; echo rc=$?; sleep ' + (process.env.OPFS_SLEEP || 15) + '; cat /root/ok.txt', 120000);
      ev = await rig.call('events', 'o');
      C.check(`${tag} opfs: a stall past the watchdog is 'stuck' then 'recovered'`, ev.some((e) => e.t === 'stuck') && ev.some((e) => e.t === 'recovered'), JSON.stringify(ev).slice(0, 400));
      C.check(`${tag} opfs: after the recovery /root serves again`, /^after$/m.test(r.out), r.out + r.err);
      await rig.call('opfsMsg', 'o', { t: 'debug-hostwaits', rel: '' });
      // write-behind (wali-worker.js): a stream of small writes is held and sent in batches. The
      // writer reads its own data back before closing; another kernel sees all of it after the
      // close; an out-of-order pwrite in the middle of a held run lands where it should.
      r = await rig.call('run', 'o', `python3 -c "
import os
f = os.open('/root/wb.bin', os.O_RDWR | os.O_CREAT | os.O_TRUNC)
for i in range(3000): os.write(f, (b'%07d\\\\n' % i))
os.pwrite(f, b'XXXXXXX', 8 * 1500)
for i in range(3000, 3100): os.write(f, (b'%07d\\\\n' % i))
mid = os.pread(f, 8, 8 * 2999); st = os.fstat(f).st_size
os.fsync(f); os.close(f)
print('self', mid, st)"`, 120000);
      C.check(`${tag} write-behind: the writer reads its held writes back (size and bytes)`, /self b'0002999\\n' 24800/.test(r.out), r.out + r.err);
      await rig.call('boot', 'o2', { opfs: true });
      const r2 = await rig.call('run', 'o2', 'wc -c < /root/wb.bin; sed -n "1p;1501p;3100p" /root/wb.bin; md5sum < /root/wb.bin', 60000);
      const wantText = (() => { let s = ''; for (let i = 0; i < 3100; i++) s += String(i).padStart(7, '0') + '\n'; return s.slice(0, 8 * 1500) + 'XXXXXXX' + s.slice(8 * 1500 + 7); })();
      const md5 = (await import('node:crypto')).createHash('md5').update(wantText).digest('hex');
      C.check(`${tag} write-behind: another kernel sees every byte after close`, /^\s*24800$/m.test(r2.out) && /^0000000$/m.test(r2.out) && /^XXXXXXX$/m.test(r2.out) && /^0003099$/m.test(r2.out) && r2.out.includes(md5), r2.out + r2.err + ' want md5 ' + md5);
      await rig.call('terminate', 'o2');
      // hard links on /root: one inode, so one content -- a write or truncate through any name is
      // seen through the others, a rename keeps the link (wali-worker linkMirror)
      r = await rig.call('run', 'o', `cd /root && rm -rf hl && mkdir hl && cd hl && echo a > f && ln f g && echo b >> f && echo "G1=$(cat g | tr '\\n' ,)" && : > g && echo "F2=$(wc -c < f)" && printf xyz > f && echo "G3=$(cat g)" && ln g h && echo q >> h && echo "F4=$(cat f | tr '\\n' ,)" && mv f f2 && echo r >> f2 && echo "G5=$(cat g | tr '\\n' ,)" && echo "N=$(stat -c %h f2 g h | tr '\\n' ,)"`, 60000);
      C.check(`${tag} /root hard links share their content`, /G1=a,b,/.test(r.out) && /F2=0\b/.test(r.out) && /G3=xyz\b/.test(r.out) && /F4=xyzq,/.test(r.out) && /G5=xyzq,r,/.test(r.out) && /N=3,3,3,/.test(r.out), r.out + r.err);
      // an unlinked file still open and too big for RAM (the limit lowered for the test): parked in
      // /root/.walios-unlinked (never listed, never synced), read through the open fd, deleted on close
      const opfsParked = () => rig.page.evaluate(async () => {
        try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('.walios-unlinked'); const n = []; for await (const k of d.keys()) n.push(k); return n.length; } catch (_) { return 0; } });
      const before = await opfsParked();
      const pr = rig.call('run', 'o', `cd /root && export WALIOS_ORPHAN_MAX=1000 && head -c 50000 /dev/zero > big && echo TAIL >> big && exec 3<big && /bin/rm big && echo "LISTED=$(ls -a /root | grep -c walios-unlinked)" && ([ -e big ] && echo BIG_STILL || echo BIG_GONE) && sleep 3 && echo "READ=$(tail -c 5 <&3)" && echo "SIZE=$(wc -c <&3)"`, 60000);
      await new Promise((res) => setTimeout(res, 1500));
      const during = await opfsParked();
      r = await pr;
      await new Promise((res) => setTimeout(res, 1500));
      const after = await opfsParked();
      C.check(`${tag} big unlinked-open file: parked while open, readable, gone on close`, during === before + 1 && after === before && /LISTED=0/.test(r.out) && /BIG_GONE/.test(r.out) && /READ=TAIL/.test(r.out),
        `parked before ${before} during ${during} after ${after}\n` + r.out + r.err);
      await rig.call('terminate', 'o');
      // ...and in the NEXT kernel (the bridge's link table, opfs-worker LK_KEY; wali-worker linkJoin):
      // a link the kernel copied to the store (a second link forces the copy), then a new kernel
      // sees one inode -- st_nlink, st_ino, a write through one name read through the other --
      // and a rename and an unlink keep the count right. (Sleep: the pending copy is made on a timer.)
      await rig.call('boot', 'L1', { opfs: true });
      r = await rig.call('run', 'L1', `cd /root && rm -rf hk && mkdir -p hk/sub && cd hk && echo a > f && ln f g && ln g sub/h && sleep 2 && stat -c "%h" f g sub/h | tr '\\n' ,`, 60000);
      await rig.call('terminate', 'L1');
      await rig.call('boot', 'L2', { opfs: true });
      r = await rig.call('run', 'L2', `cd /root/hk && echo "N=$(stat -c %h g sub/h f | tr '\\n' ,)" && echo "I=$(stat -c %i f g sub/h | sort -u | wc -l)" && echo b >> sub/h && echo "F=$(cat f | tr '\\n' ,)" && echo "G=$(cat g | tr '\\n' ,)" && mv g g2 && rm f && echo "M=$(stat -c %h g2 sub/h | tr '\\n' ,)"`, 60000);
      const rL = r;
      await rig.call('terminate', 'L2');
      await rig.call('boot', 'L3', { opfs: true });
      r = await rig.call('run', 'L3', `cd /root/hk && echo "M3=$(stat -c %h g2 sub/h | tr '\\n' ,)" && echo c >> g2 && echo "H=$(cat sub/h | tr '\\n' ,)"`, 60000);
      await rig.call('terminate', 'L3');
      C.check(`${tag} /root hard links: one inode in the next kernel too`, /N=3,3,3,/.test(rL.out) && /I=1\b/.test(rL.out) && /F=a,b,/.test(rL.out) && /G=a,b,/.test(rL.out) && /M=2,2,/.test(rL.out)
        && /M3=2,2,/.test(r.out) && /H=a,b,c,/.test(r.out), rL.out + rL.err + '\n' + r.out + r.err);
    }
  } catch (e) {
    C.check(`${tag} no harness error`, false, (e && e.stack) || e);
  } finally {
    await rig.close();
  }
}

if (which === 'coi' || which === 'both') await engine(false);
if (which === 'nocoi' || which === 'both') await engine(true);
fx.close();
console.log(`\n${C.passed} passed, ${C.failed} failed` + (C.failed ? '\n  ' + C.fails.join('\n  ') : ''));
process.exit(C.failed ? 1 : 0);
