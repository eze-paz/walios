// What walios thinks it holds (/proc/walios-mem "held", the tab's memory budget) against what the
// browser's page process really uses. macOS only (`footprint`), WebKit with an iPhone's user agent,
// so the kernel runs in its iOS mode. The constants WORKER_EST and CODE_EST of wali-worker.js come
// from here.
//   BROWSER=webkit node tests/bench/mem-budget/cal.mjs
import { startRig } from '../../lib/lib-kernel-rig.mjs';
import { execFileSync } from 'node:child_process';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const ps = () => execFileSync('ps', ['-axo', 'pid=,comm=']).toString().split('\n').filter((l) => /WebContent/.test(l)).map((l) => parseInt(l, 10));
const old = new Set(ps());
const rig = await startRig({ browser: 'webkit', userAgent: UA, persist: true });
const foot = () => { let n = 0; for (const p of ps()) if (!old.has(p)) { try { const m = /Footprint: ([\d.]+) (\w)B/.exec(execFileSync('footprint', ['-p', String(p)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()); n += m[1] * { K: 1 / 1024, M: 1, G: 1024 }[m[2]]; } catch (_) {} } return Math.round(n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hog = (n, s) => `python3 -c "
import time
b = bytearray(${n} << 20)
for i in range(0, len(b), 4096): b[i] = 1
time.sleep(${s})"`;
// the job runs in the background; `at` seconds in, its memory is read from both sides
const show = async (name, sh, at = 3) => {
  const p = rig.call('run', 'k', `(${sh}) & sleep ${at}; tail -2 /proc/walios-mem; wait`, 40000);
  await sleep(at * 1000 - 300); const f = foot(); const r = await p, h = /held (.*)/.exec(r.out);
  console.log(name.padEnd(18), 'page process', String(f).padStart(5), 'MB | held', h ? h[1] : '-', (r.err || '').replace(/\[host\] (OPFS|loaded)[^\n]*/g, '').replace(/\s+/g, ' ').slice(0, 160));
};
console.log('page only', foot(), 'MB');
await rig.call('boot', 'k', { wisp: false, opfs: false });
await rig.call('run', 'k', 'echo hi', 60000);
await show('shell', ':');
await show('20 sleeps', 'i=0; while [ $i -lt 20 ]; do sleep 4 & i=$((i+1)); done; wait');
await show('60 sleeps', 'i=0; while [ $i -lt 60 ]; do sleep 6 & i=$((i+1)); done; wait', 5);
await show('python idle', hog(0, 5), 4);
await show('python 90 MB', hog(90, 3));
await show('python 90 MB x4', [0, 0, 0, 0].map(() => hog(90, 5)).join(' & ') + '; wait', 5);
await show('24 threads', `python3 -c "
import threading, time
for i in range(24): threading.Thread(target=time.sleep, args=(4,)).start()"`, 4);
await show('git', 'cd /tmp; git init -q r; cd r; echo a > a; git add a; git -c user.name=a -c user.email=a@a commit -qm a; sleep 3', 5);
await show('file 300 MB', 'dd if=/dev/zero bs=1M count=300 2>/dev/null | tr "\\0" x > /tmp/big; sleep 4', 5);
await show('file deleted', 'rm /tmp/big; sleep 3');
await rig.call('boot', 'k2', { wisp: false, opfs: false }); await rig.call('run', 'k2', 'echo hi', 60000);
await show('+ a second kernel', ':');
await rig.close();
process.exit(0);
