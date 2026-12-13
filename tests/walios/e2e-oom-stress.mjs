// Too many workers or threads: does walios survive it? SAB is walios's only engine, so every
// process and every thread is a Web Worker plus a shared wasm memory. Nothing caps how many a
// guest starts, so this test drives the worst shapes and checks the tab lives through them.
//
//   node tests/walios/e2e-oom-stress.mjs            (headless; KERNEL_DIR / WALIOS_ASSETS as lib-kernel-rig)
//   PHONE=1   phone profile (small viewport, touch, CPU throttled 2x)
//   ONLY=bomb,threads   run only these cases
//   CDP=http://127.0.0.1:9334 ADB_SERIAL=<serial>   on a real phone: the sandpie debug app's WebView
//            (see lib-kernel-rig o.cdp; adb forward + reverse set up first). Memory is then the
//            phone's: how far MemAvailable fell; the PC guard does not apply.
//
// Cases (each in the same kernel, one after the other):
//   procs     200 background `sleep` processes at once, then wait
//   bomb      the classic fork bomb, killed after 20 s
//   threads   python3 with 32 threads, each holding 8 MB
//   parallel  16 python3 processes at once, each holding 64 MB (a `make -j16`)
// After each: the kernel still answers (`echo alive` within 15 s), and the peak RAM of the
// browser's processes is reported. PASS = the tab survived and the kernel answers; the case's own
// exit code is reported (an error such as EAGAIN or exit 137 is fine, a dead tab is not).
//
// THIS PC GUARD: the browser runs on the owner's PC. If free RAM falls below GUARD_MB (default
// 2500), the case is stopped (killall, then the browser is closed) and reported as
// "PC GUARD": walios would have taken the machine's memory, which is a FAIL too.
import { startRig, checker } from './lib-kernel-rig.mjs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const GUARD_MB = +(process.env.GUARD_MB || 2500);
const CDP = process.env.CDP || '';
const ADB = process.env.ADB || (process.env.USERPROFILE + '/.bubblewrap/android_sdk/platform-tools/adb.exe');
function phoneAvailMB() {
  try { const o = execFileSync(ADB, [...(process.env.ADB_SERIAL ? ['-s', process.env.ADB_SERIAL] : []), 'shell', 'grep MemAvailable /proc/meminfo'], { encoding: 'utf8', windowsHide: true });
    return Math.round(+/(\d+)/.exec(o)[1] / 1024); } catch (_) { return -1; }
}
let phoneAvail0 = 0;
// FOOT_MB: force the iOS footprint budget (normally 1536 MB on iOS only) on this browser
const EXTRA = process.env.FOOT_MB ? { footprintBudgetMB: +process.env.FOOT_MB } : undefined;
const BIG_MB = +(process.env.BIG_MB || 2048);   // bigalloc case: one allocation this large
const PAR_N = +(process.env.PAR_N || 16);   // parallel case: this many python3 processes
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const t = checker();

// RAM of every headless-shell process (the browser, its renderer, its GPU and utility processes)
function browserMB() {
  if (CDP) { const a = phoneAvailMB(); return a < 0 ? -1 : phoneAvail0 - a; }   // phone: how much MemAvailable fell
  try {
    const out = execFileSync('tasklist', ['/fi', 'imagename eq chrome-headless-shell.exe', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    let kb = 0; for (const line of out.split(/\r?\n/)) { const m = /"([\d.,]+) K"\s*$/.exec(line); if (m) kb += +m[1].replace(/[.,]/g, ''); }
    return Math.round(kb / 1024);
  } catch (_) { return -1; }
}

const PY_THREADS = `
import threading, time
bufs = []
def work(i):
    b = bytearray(8 << 20)
    for j in range(0, len(b), 4096): b[j] = 1
    bufs.append(b); time.sleep(3)
ts = []
for i in range(32):
    try:
        th = threading.Thread(target=work, args=(i,)); th.start(); ts.append(th)
    except Exception as e:
        print('thread', i, 'failed:', e); break
for th in ts: th.join()
print('threads started', len(ts), 'held MB', sum(len(b) for b in bufs) >> 20)
`;
const PY_HOLD = `b = bytearray(64 << 20)
for j in range(0, len(b), 4096): b[j] = 1
import time; time.sleep(3); print('ok')`;

const CASES = [
  // one allocation past the budget: python must get MemoryError, the tab must live
  { name: 'bigalloc', ms: 90000, sh: `python3 -c "
try:
    b = bytearray(${BIG_MB} << 20); print('allocated', len(b) >> 20, 'MB')
except MemoryError:
    print('MemoryError')
"` },
  { name: 'procs', ms: 90000, sh: 'n=0; i=0; while [ $i -lt 200 ]; do sleep 5 & i=$((i+1)); done; for p in $(jobs -p); do wait $p && n=$((n+1)); done; echo "started 200, finished ok $n"' },
  // the shell returns at once and the bomb grows in the background: measure for holdMs, run a
  // command while it runs, then the host's killall (what sandpie sends at a deadline or Stop)
  { name: 'bomb', ms: 20000, holdMs: 20000, sh: 'b(){ b | b & }; b' },
  { name: 'threads', ms: 90000, sh: `cat > /tmp/t.py <<'EOF'\n${PY_THREADS}\nEOF\npython3 /tmp/t.py` },
  { name: 'parallel', ms: 90000, sh: `cat > /tmp/h.py <<'EOF'\n${PY_HOLD}\nEOF\nok=0; for i in $(seq ${PAR_N}); do python3 /tmp/h.py > /tmp/h$i.out 2>&1 & done; wait; echo "ok: $(cat /tmp/h*.out | grep -c '^ok$')/${PAR_N}"; grep -hv '^ok$' /tmp/h*.out | sort | uniq -c | head -5` },
];

if (CDP) phoneAvail0 = phoneAvailMB();
const rig = await startRig(CDP ? { kernelDir: process.env.KERNEL_DIR, cdp: CDP, port: 8139 } : { kernelDir: process.env.KERNEL_DIR, phone: !!process.env.PHONE, cpuRate: 2 });
let crashed = false;
rig.page.on('crash', () => { crashed = true; console.log('  PAGE CRASHED (the renderer was killed)'); });
if (CDP) console.log('phone page', JSON.stringify(await rig.page.evaluate(() => ({ coi: self.crossOriginIsolated, sab: typeof SharedArrayBuffer, ua: (navigator.userAgent.match(/Android [\d.]+|Chrome\/[\d.]+/g) || []).join(' ') }))) + `; MemAvailable ${phoneAvail0} MB`);
let guardHit = false;
try {
  await rig.call('boot', 'k', { wisp: false, opfs: false });
  const warm = await rig.call('run', 'k', 'echo alive; python3 -c "print(1)"', 120000, EXTRA);
  console.log('warm-up:', warm.code, JSON.stringify((warm.out || '').trim()), warm.ms + ' ms');
  const base = browserMB();
  console.log(`browser RAM at rest ${base} MB; PC free ${Math.round(os.freemem() / 2 ** 20)} MB; guard ${GUARD_MB} MB`);
  for (const c of CASES) {
    if (ONLY && !ONLY.has(c.name)) continue;
    let peak = base, minFree = os.freemem() / 2 ** 20, stopped = false;
    const timer = setInterval(() => {
      const mb = browserMB(); if (mb > peak) peak = mb;
      if (CDP) return;
      const free = os.freemem() / 2 ** 20; if (free < minFree) minFree = free;
      if (free < GUARD_MB && !stopped) {
        stopped = true; guardHit = true;
        console.log(`  PC GUARD: free RAM ${Math.round(free)} MB < ${GUARD_MB} MB, closing the browser`);
        rig.close();
      }
    }, CDP ? 1500 : 500);
    const t0 = Date.now();
    let r;
    // watchdog: a page that stops answering (a hung renderer) must fail the case, not hang the test
    const hung = new Promise((res) => setTimeout(() => res({ code: 'page-hung', out: '', err: 'no answer from the page in ' + (c.ms + 30000) + ' ms; last page log: ' + rig.logs.slice(-8).join(' | ') }), c.ms + 30000));
    try { r = await Promise.race([rig.call('run', 'k', c.sh, c.ms, EXTRA), hung]); } catch (e) { r = { code: 'page-error', out: '', err: String(e.message || e).slice(0, 200) }; }
    if (r.code === 'page-hung') { console.log(`${c.name}: PAGE HUNG\n  ${r.err.slice(0, 1500)}`); t.check(c.name + ': the page keeps answering', false, 'hung'); break; }
    if (c.holdMs && !stopped) {
      await new Promise((res) => setTimeout(res, c.holdMs));
      // while the bomb still runs: a new command must start (the kernel keeps room for it)
      const n = await rig.call('run', 'k', 'echo alive-during; ls -d /proc/[0-9]* | wc -l', 15000, EXTRA).catch((e) => ({ code: 'page-error', out: String(e.message || e) }));
      console.log(`  after ${c.holdMs} ms, bomb still running: code ${n.code}, ${JSON.stringify((n.out || '').trim())}`);
      if (!stopped) t.check(c.name + ': a new command starts while it runs', n.code === 0 && /alive-during/.test(n.out || ''), JSON.stringify(n).slice(0, 300));
      // then stop it the way sandpie does at a deadline or Stop: the host's killall (no new process needed)
      if (!stopped) await rig.page.evaluate(() => { for (const [, k] of window.RIG.K) k.w.postMessage({ t: 'killall' }); });
      await new Promise((res) => setTimeout(res, 6000));
      if (!stopped) {
        const left = await rig.call('run', 'k', 'ls -d /proc/[0-9]* | wc -l', 15000, EXTRA).catch((e) => ({ code: 'page-error', out: String(e.message || e) }));
        const n = parseInt(left.out, 10);
        console.log(`  6 s after the host killall: ${n} processes`);
        t.check(c.name + ': the host killall leaves none of it running', left.code === 0 && n <= 5, JSON.stringify(left).slice(0, 200));
      }
    }
    clearInterval(timer);
    const out = ((r.out || '') + ' ' + (r.err || '')).replace(/\s+/g, ' ').trim().slice(0, 300);
    if (crashed) { t.check(c.name + ': the page was not killed', false, 'renderer crashed'); break; }
    console.log(`${c.name}: code ${r.code} in ${Date.now() - t0} ms; browser peak ${peak} MB (rest ${base}); PC free min ${Math.round(minFree)} MB\n  ${out}`);
    if (stopped) { t.check(c.name + ': stayed inside the PC guard', false, 'free RAM fell below ' + GUARD_MB + ' MB'); break; }
    const a = await rig.call('run', 'k', 'echo alive', 15000, EXTRA).catch((e) => ({ code: 'page-error', out: String(e.message || e) }));
    t.check(c.name + ': the tab survived and the kernel answers after it', a.code === 0 && /alive/.test(a.out || ''), JSON.stringify(a).slice(0, 200));
    const mem = await rig.call('run', 'k', 'cat /proc/walios-mem 2>/dev/null | head -12', 15000, EXTRA).catch(() => null);
    if (mem && mem.out) console.log('  /proc/walios-mem: ' + mem.out.replace(/\s+/g, ' ').slice(0, 300));
  }
} finally {
  if (!guardHit) await rig.close();
}
console.log(`${t.passed} passed, ${t.failed} failed`);
process.exit(t.failed ? 1 : 0);
