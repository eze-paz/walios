// Kernel A vs kernel B speed, interleaved: both kernels live in ONE page and run the same short
// workloads alternately (A B A B ...), so whatever else loads the machine hits both alike. Each
// workload is one walios run, timed from the host. Prints median and quartiles per workload.
// Headless; nothing on the screen.
//
//   node tests/walios/bench-kernel-ab.mjs [coi|nocoi]
//   A_DIR / B_DIR (default A = walios origin/main kernel/, B = walios/), TRIALS=12
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { startRig, repoRoot } from './lib-kernel-rig.mjs';

const ENGINE = process.argv[2] === 'nocoi' ? 'nocoi' : 'coi';
const TRIALS = +(process.env.TRIALS || 12);
let A = process.env.A_DIR;
if (!A) {
  A = path.join(process.env.TEMP || '/tmp', 'bench-kernel-A'); fs.mkdirSync(A, { recursive: true });
  const W = path.resolve(repoRoot, '..', '..', '..', '..', 'walios-reliab');
  for (const f of ['wali-worker.js', 'wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js'])
    fs.writeFileSync(path.join(A, f), execSync(`git -C "${W}" show origin/main:kernel/${f}`, { maxBuffer: 1 << 26 }));
}
const B = process.env.B_DIR || path.join(repoRoot, 'kernel');
const WORK = [
  ['/tmp syscalls (3000 x write+read)', 'i=0; while [ $i -lt 3000 ]; do echo $i > /tmp/x; read v < /tmp/x; i=$((i+1)); done'],
  ['/tmp 300 files create+cat+rm', 'mkdir -p /tmp/w; i=0; while [ $i -lt 300 ]; do echo $i > /tmp/w/f$i; i=$((i+1)); done; cat /tmp/w/* >/dev/null; rm -rf /tmp/w'],
  ['/root 150 files create+cat+rm', 'mkdir -p $D/w; i=0; while [ $i -lt 150 ]; do echo $i > $D/w/f$i; i=$((i+1)); done; cat $D/w/* >/dev/null; rm -rf $D/w'],
  ['/root stat x300 (ls -l)', 'for i in 1 2 3; do ls -l $D/fixed >/dev/null; done'],
  ['/root read 8 MB x2', 'cat $D/big >/dev/null; cat $D/big >/dev/null'],
  ['/root write 8 MB', 'dd if=/dev/zero of=$D/wr bs=65536 count=128 2>/dev/null; rm -f $D/wr'],
  ['/root git status x3 (100 files)', 'cd $D/g && git status --short >/dev/null && git status --short >/dev/null && git status --short >/dev/null'],
];
const rig = await startRig({ nocoi: ENGINE === 'nocoi', kernels: { A, B } });
const t = {};
try {
  for (const k of ['A', 'B']) {
    await rig.call('boot', k, { opfs: true, base: '/k/' + k + '/' });
    const D = '/root/bab-' + k;
    const r = await rig.call('run', k, `rm -rf ${D}; mkdir -p ${D}/fixed ${D}/g; i=0; while [ $i -lt 100 ]; do echo $i > ${D}/fixed/f$i; echo $i > ${D}/g/f$i; i=$((i+1)); done; dd if=/dev/urandom of=${D}/big bs=65536 count=128 2>/dev/null; cd ${D}/g && git init -q && git config user.email b@b && git config user.name b && git add -A && git commit -qm x; echo ready`, 600000);
    if (!/ready/.test(r.out)) throw new Error(k + ' setup failed: ' + r.out + r.err.slice(-400));
  }
  for (let i = 0; i < TRIALS; i++) {
    for (const [name, cmd] of WORK) {
      for (const k of (i % 2 ? ['B', 'A'] : ['A', 'B'])) {
        const r = await rig.call('run', k, 'D=/root/bab-' + k + '; ' + cmd, 300000);
        ((t[name] ??= { A: [], B: [] })[k]).push(r.code === 0 ? r.ms : NaN);
      }
    }
    process.stdout.write('.');
  }
} finally { await rig.close(); }
const q = (a, p) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
console.log(`\n${ENGINE}: ${TRIALS} interleaved trials, ms: median [25%-75%]  (A = old kernel, B = new)`);
for (const [name] of WORK) {
  const r = t[name];
  const f = (a) => `${q(a, 0.5)} [${q(a, 0.25)}-${q(a, 0.75)}]`.padEnd(20);
  console.log(name.padEnd(36) + 'A ' + f(r.A) + 'B ' + f(r.B) + (r.A.some(Number.isNaN) || r.B.some(Number.isNaN) ? ' (failed runs!)' : ''));
}
console.log('RAW ' + JSON.stringify(t));
