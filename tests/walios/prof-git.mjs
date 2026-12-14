// Where does git's time go in walios? One workload (WORK = ip1 | ip3 | clone), run on this repo's
// kernel/ (branch git-prof: the kernel keeps a per-syscall profile, see "SYSCALL PROFILE" in
// wali-worker.js). Prints, per run: wall, guest CPU (all its workers), kernel busy, the guests' time
// waiting on syscalls, and per syscall: count, wake / serve / resume time. Headless.
//
//   REPO   bare repo served by a local git daemon as git://10.9.9.9:9418/<name>
//   RUNS   timed runs (default 3)
//   V8PROF 1: one more run with V8's sampling profiler in every isolate (needs Chromium started
//          with --no-sandbox; the logs land in V8PROF_DIR, one per worker)
//   OUT    json with everything
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const { startRig, repoRoot } = await import(pathToFileURL(path.join(here, '_rig-img.mjs')).href);
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
const RUNS = +(process.env.RUNS || 3), WORKN = process.env.WORK || 'ip1';
const REPO = path.resolve(process.env.REPO || '');
if (!process.env.REPO || !fs.existsSync(REPO)) { console.log('REPO (a bare git repository) is required'); process.exit(2); }
const RNAME = path.basename(REPO);
const IMG = { disk: '/root', opfs: '/root/sandpie' };
const V8PROF = process.env.V8PROF === '1', V8DIR = path.resolve(process.env.V8PROF_DIR || 'v8prof');
if (V8PROF) { fs.mkdirSync(V8DIR, { recursive: true }); process.chdir(V8DIR); }

const gd = spawn('git', ['daemon', '--export-all', '--reuseaddr', '--base-path=' + path.dirname(REPO), '--listen=127.0.0.1', '--port=9418'], { stdio: 'ignore' });
const stopDaemon = () => { try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(gd.pid), '/T', '/F'], { stdio: 'ignore' }); else gd.kill(); } catch (_) {} };
await sl(1500);

const CMD = {
  ip1: 'cd /tmp/e && rm -f /tmp/o.idx && git index-pack --threads=1 -o /tmp/o.idx /tmp/p.pack',
  ip3: 'cd /tmp/e && rm -f /tmp/o.idx && git index-pack --threads=3 -o /tmp/o.idx /tmp/p.pack',
  clone: `cd /root && rm -rf c && git clone -n -q git://10.9.9.9:9418/${RNAME} c && rm -rf c`,
}[WORKN];
const args = V8PROF ? ['--no-sandbox', '--no-zygote', '--js-flags=--prof --prof-sampling-interval=250']
  : process.env.PERF === '1' ? ['--no-sandbox', '--no-zygote', '--js-flags=--perf-basic-prof --interpreted-frames-native-stack'] : [];
const rig = await startRig({ kernels: { P: path.join(repoRoot, 'kernel') }, wisp: true, wispLoopback: true, disk: true, wispPorts: '9418', wispNat: { '10.9.9.9': '127.0.0.1' }, args });
const out = { work: WORKN, cmd: CMD, runs: [] };
const diffSys = (a, b) => {
  const r = {};
  for (const [k, e] of Object.entries(b)) {
    const o = a[k] || { n: 0, wake: 0, serve: 0, res: 0, slept: 0, src: e.src.map(() => [0, 0]), h: e.h.map(() => 0) };
    if (e.n === o.n) continue;
    r[k] = { n: e.n - o.n, wake: e.wake - o.wake, serve: e.serve - o.serve, serveMax: e.serveMax, res: e.res - o.res, slept: e.slept - o.slept,
      src: e.src.map((s, i) => [s[0] - o.src[i][0], s[1] - o.src[i][1]]), h: e.h.map((x, i) => x - o.h[i]) };
  }
  return r;
};
try {
  const b = await rig.call('boot', 'P', { opfs: true, wisp: true, base: '/k/P/' }); if (b && b.err) throw new Error('boot: ' + b.err);
  for (let i = 0; i < 2; i++) await rig.call('run', 'P', 'true; git --version >/dev/null', 120000, IMG);
  const r = await rig.call('run', 'P', `cd /root && rm -rf s && git clone -n -q git://10.9.9.9:9418/${RNAME} s && cp s/.git/objects/pack/*.pack /tmp/p.pack && rm -rf s /tmp/e && mkdir -p /tmp/e && cd /tmp/e && git init -q && echo ready; nproc; git --version; echo ==gitconfig; cat /etc/gitconfig 2>/dev/null; echo ==config; git config -l --show-origin`, 900000, IMG);
  if (!/ready/.test(r.out || '')) throw new Error('setup failed: ' + (r.out || '') + (r.err || '').slice(-400));
  out.setup = r.out;
  fs.writeFileSync(path.join(process.env.GITHUB_WORKSPACE || '.', 'walios-gitconfig.txt'), ((r.out || '').split('==gitconfig\n')[1] || '').split('==config')[0]);
  console.log('setup:\n' + r.out.trim());
  for (let i = 0; i < RUNS + (V8PROF ? 0 : 0); i++) {
    const k0 = await rig.call('kstats', 'P');
    const x = await rig.call('run', 'P', CMD, 900000, IMG);
    const k1 = await rig.call('kstats', 'P');
    const run = { ms: x.code === 0 ? x.ms : NaN, code: x.code, cpuMs: k1.cpuMs - k0.cpuMs, kBusyMs: k1.prof.kBusyMs - k0.prof.kBusyMs,
      waitMs: k1.prof.wait - k0.prof.wait, fcReads: k1.prof.fc - k0.prof.fc, sys: diffSys(k0.prof.sys, k1.prof.sys) };
    out.runs.push(run); out.last = { fxAddr: k1.prof.fxAddr, sigWaitersMax: k1.prof.sigWaitersMax, stacks: k1.prof.stacks };
    console.log(`run ${i}: wall ${run.ms} ms, guest cpu ${Math.round(run.cpuMs)} ms, guest wait on syscalls ${Math.round(run.waitMs)} ms, kernel busy ${Math.round(run.kBusyMs)} ms, cached reads ${run.fcReads}, code ${x.code}`);
  }
} catch (e) { console.log('\nFAIL', e && e.stack || e); process.exitCode = 1; }
finally { await rig.close(); stopDaemon(); }

// the median run, its syscalls by total round trip
const ok = out.runs.filter((r) => !Number.isNaN(r.ms)).sort((a, b) => a.ms - b.ms);
const med = ok[Math.floor(ok.length / 2)];
if (med) {
  console.log(`\nMEDIAN RUN ${WORKN}: wall ${med.ms} ms | guest cpu ${Math.round(med.cpuMs)} | guest syscall wait ${Math.round(med.waitMs)} | kernel busy ${Math.round(med.kBusyMs)} | cached reads ${med.fcReads}`);
  const rows = Object.entries(med.sys).map(([k, e]) => [k.replace(/^wali\.SYS_/, ''), e]).sort((a, b) => (b[1].wake + b[1].serve + b[1].res) - (a[1].wake + a[1].serve + a[1].res));
  const tot = rows.reduce((s, [, e]) => ({ n: s.n + e.n, wake: s.wake + e.wake, serve: s.serve + e.serve, res: s.res + e.res }), { n: 0, wake: 0, serve: 0, res: 0 });
  console.log(`ALL syscalls: n ${tot.n}  wake ${Math.round(tot.wake)} ms  serve ${Math.round(tot.serve)} ms  resume ${Math.round(tot.res)} ms`);
  console.log('syscall'.padEnd(22) + 'n'.padStart(8) + 'wake ms'.padStart(10) + 'serve ms'.padStart(10) + 'res ms'.padStart(9) + 'us/call'.padStart(9) + '  slept  serveMax  wake by [loop spin poll pollwake waitAsync]');
  for (const [k, e] of rows.slice(0, 30)) {
    console.log(k.padEnd(22) + String(e.n).padStart(8) + e.wake.toFixed(0).padStart(10) + e.serve.toFixed(0).padStart(10) + e.res.toFixed(0).padStart(9) +
      ((e.wake + e.serve + e.res) * 1000 / e.n).toFixed(1).padStart(9) + String(e.slept).padStart(7) + e.serveMax.toFixed(1).padStart(10) + '  ' + e.src.map((s) => s[0]).join(' '));
  }
  const H = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; for (const [, e] of rows) e.h.forEach((x, i) => { H[i] += x; });
  console.log('wake histogram (<=5us <=10 <=20 <=50 <=100 <=200 <=500 <=1ms <=5ms more): ' + H.join(' '));
}
if (med) {
  console.log('\nFUTEX by op.outcome (median run): n, us/call (wake+serve+resume), wake ms, serve ms, resume ms, slept');
  for (const [k, e] of Object.entries(med.sys).filter(([k]) => k.startsWith('futex.')).sort((a, b) => b[1].n - a[1].n))
    console.log('  ' + k.padEnd(44) + String(e.n).padStart(8) + ((e.wake + e.serve + e.res) * 1000 / e.n).toFixed(1).padStart(9) + e.wake.toFixed(0).padStart(8) + e.serve.toFixed(0).padStart(8) + e.res.toFixed(0).padStart(8) + String(e.slept).padStart(8)
      + (k.includes('CHAIN') ? '   hist(<=5us <=10 <=20 <=50 <=100 <=200 <=500 <=1ms <=5ms more): ' + e.h.join(' ') : ''));
}
const kl = out.last || {};
console.log('futex addresses (whole session, [addr, waits, wakes]): ' + JSON.stringify(kl.fxAddr || []) + '  longest signal-waiter list: ' + kl.sigWaitersMax);
console.log('\nFUTEX CALLERS (1 in 97 calls sampled, whole session):'); for (const [k, n] of kl.stacks || []) console.log(String(n).padStart(7) + '  ' + k.slice(0, 400));
console.log('RUNMS ' + out.runs.map((r) => r.ms).join(' '));
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
