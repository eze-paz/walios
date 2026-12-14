// git clone / index-pack speed, kernel against kernel, interleaved in ONE page (A B C, then
// C B A, ...) so whatever else loads the machine hits every kernel alike. Each workload is one
// walios run timed from the host; prints median and quartiles per workload and kernel.
// Headless; nothing on the screen.
//
//   node tests/walios/bench-ipack-ab.mjs
//   KERNELS  "A=dir,B=dir,..."  (default A = this repo's kernel/)
//   REPO     bare repo served by a local git daemon as git://10.9.9.9:9418/<name>
//   TRIALS   default 5
//   OUT      json file for the raw numbers
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const { startRig, repoRoot } = await import(pathToFileURL(path.join(here, '_rig-img.mjs')).href);
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
const TRIALS = +(process.env.TRIALS || 5);
const KS = Object.fromEntries((process.env.KERNELS || 'A=' + path.join(repoRoot, 'kernel')).split(',').map((s) => s.split('=')));
const NAMES = Object.keys(KS);
const REPO = path.resolve(process.env.REPO || '');
if (!process.env.REPO || !fs.existsSync(REPO)) { console.log('REPO (a bare git repository) is required'); process.exit(2); }
const RNAME = path.basename(REPO);
const IMG = { disk: '/root', opfs: '/root/sandpie' };

const gd = spawn('git', ['daemon', '--export-all', '--reuseaddr', '--base-path=' + path.dirname(REPO), '--listen=127.0.0.1', '--port=9418'], { stdio: 'ignore' });
// git on Windows runs the daemon as a child of git.exe: kill the tree, or it keeps the port
const stopDaemon = () => { try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(gd.pid), '/T', '/F'], { stdio: 'ignore' }); else gd.kill(); } catch (_) {} };
await sl(1500);

const ip = (t, k) => `cd /tmp/e-${k} && rm -f /tmp/o-${k}.idx && git index-pack --threads=${t} -o /tmp/o-${k}.idx /tmp/p-${k}.pack`;
const WORK = [
  ['index-pack --threads=1', (k) => ip(1, k)],
  ['index-pack --threads=3', (k) => ip(3, k)],
  ['clone -n', (k) => `cd /root && rm -rf c-${k} && git clone -n -q git://10.9.9.9:9418/${RNAME} c-${k} && rm -rf c-${k}`],
];
// WORK: only these workloads (comma-separated prefixes: ip1, ip3, clone), for parallel CI jobs
if (process.env.WORK) { const want = process.env.WORK.split(','); const key = (n) => n.startsWith('clone') ? 'clone' : 'ip' + n.slice(-1); for (let i = WORK.length - 1; i >= 0; i--) if (!want.includes(key(WORK[i][0]))) WORK.splice(i, 1); }
const rig = await startRig({ kernels: KS, wisp: true, wispLoopback: true, disk: true, wispPorts: '9418', wispNat: { '10.9.9.9': '127.0.0.1' } });
const t = {}, hashes = {};
try {
  for (const k of NAMES) {
    const b = await rig.call('boot', k, { opfs: true, wisp: true, base: '/k/' + k + '/' }); if (b && b.err) throw new Error(k + ' boot: ' + b.err);
    for (let i = 0; i < 2; i++) await rig.call('run', k, 'true; git --version >/dev/null', 120000, IMG);
    const r = await rig.call('run', k, `cd /root && rm -rf s-${k} && git clone -n -q git://10.9.9.9:9418/${RNAME} s-${k} && cp s-${k}/.git/objects/pack/*.pack /tmp/p-${k}.pack && rm -rf s-${k} /tmp/e-${k} && mkdir -p /tmp/e-${k} && cd /tmp/e-${k} && git init -q && echo ready; nproc`, 900000, IMG);
    if (!/ready/.test(r.out || '')) throw new Error(k + ' setup failed: ' + (r.out || '') + (r.err || '').slice(-400));
    console.log(k, 'ready, nproc', (r.out || '').trim().split('\n').pop(), 'kernel', KS[k]);
  }
  for (let i = 0; i < TRIALS; i++) {
    for (const [name, cmd] of WORK) {
      for (const k of (i % 2 ? [...NAMES].reverse() : NAMES)) {
        const r = await rig.call('run', k, cmd(k), 900000, IMG);
        ((t[name] ??= {})[k] ??= []).push(r.code === 0 ? r.ms : NaN);
        if (name.startsWith('index-pack')) (hashes[k] ??= new Set()).add((r.out || '').trim().split('\n')[0]);
      }
    }
    process.stdout.write('.');
  }
} catch (e) { console.log('\nFAIL', e && e.stack || e); process.exitCode = 1; }
finally { await rig.close(); stopDaemon(); }
const q = (a, p) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
console.log(`\n${TRIALS} interleaved trials of ${RNAME}, ms: median [25%-75%]`);
for (const [name] of WORK) {
  const r = t[name] || {};
  console.log(name.padEnd(26) + NAMES.map((k) => `${k} ${q(r[k] || [], 0.5)} [${q(r[k] || [], 0.25)}-${q(r[k] || [], 0.75)}]`.padEnd(24)).join('') + (NAMES.some((k) => (r[k] || []).some(Number.isNaN)) ? ' (failed runs!)' : ''));
}
for (const k of NAMES) console.log('index-pack pack hash', k, [...(hashes[k] || [])].join(' '));
console.log('RAW ' + JSON.stringify(t));
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ kernels: KS, trials: TRIALS, t, hashes: Object.fromEntries(Object.entries(hashes).map(([k, v]) => [k, [...v]])) }, null, 1));
