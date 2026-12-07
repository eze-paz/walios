// /root (OPFS bridge) I/O speed, old kernel vs new: each step is one walios run, timed from the
// host, in /root and -- as a control that the bridge is not involved in -- in /tmp. Kernels
// alternate per repetition so drift hits both. Headless; nothing on the screen.
//
//   node tests/walios/bench-opfs-io.mjs [coi|nocoi]
//   A_DIR=<kernel dir> B_DIR=<kernel dir>   (default A = walios origin/main kernel/, B = walios/)
//   REPS=3
// Prints one line per step: A and B times (median ms) for /root and /tmp.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { startRig, repoRoot } from './lib-kernel-rig.mjs';

const ENGINE = process.argv[2] === 'nocoi' ? 'nocoi' : 'coi';
const REPS = +(process.env.REPS || 3);
const tmpA = path.join(process.env.TEMP || '/tmp', 'bench-kernel-A');
let A = process.env.A_DIR;
if (!A) {
  fs.mkdirSync(tmpA, { recursive: true });
  const W = path.resolve(repoRoot, '..', '..', '..', '..', 'walios-reliab');
  for (const f of ['wali-worker.js', 'wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js'])
    fs.writeFileSync(path.join(tmpA, f), execSync(`git -C "${W}" show origin/main:kernel/${f}`, { maxBuffer: 1 << 26 }));
  A = tmpA;
}
const B = process.env.B_DIR || path.join(repoRoot, 'kernel');
const STEPS = [
  ['write 32 MB (dd 64k blocks)', 'dd if=/dev/zero of=$D/big bs=65536 count=512 2>/dev/null'],
  ['read 32 MB x3', 'cat $D/big > /dev/null; cat $D/big > /dev/null; cat $D/big > /dev/null'],
  ['md5sum 32 MB', 'md5sum $D/big >/dev/null'],
  ['create 400 small files', 'mkdir -p $D/s; i=0; while [ $i -lt 400 ]; do echo "file $i" > $D/s/f$i; i=$((i+1)); done'],
  ['stat + read 400 files', 'ls -l $D/s >/dev/null; cat $D/s/* >/dev/null'],
  ['find 400 + grep', 'find $D/s -type f | wc -l >/dev/null; grep -l "file 3" $D/s/* >/dev/null'],
  ['git add+commit 400 files', 'cd $D/s && git init -q && git config user.email b@b && git config user.name b && git add -A && git commit -qm x'],
  ['git status x5', 'cd $D/s && for i in 1 2 3 4 5; do git status --short >/dev/null; done'],
  ['delete 400 files + big', 'rm -rf $D/s $D/big'],
];
const res = {};   // step -> kernel -> place -> [ms]
for (let rep = 0; rep < REPS; rep++) {
  for (const [label, dir] of (rep % 2 ? [['B', B], ['A', A]] : [['A', A], ['B', B]])) {
    const rig = await startRig({ nocoi: ENGINE === 'nocoi', kernelDir: dir });
    try {
      await rig.call('boot', 'k', { opfs: true });
      await rig.call('run', 'k', 'command -v git >/dev/null || echo NO-GIT; rm -rf /root/bench /tmp/bench', 120000);
      for (const place of ['/root/bench', '/tmp/bench']) {
        await rig.call('run', 'k', 'mkdir -p ' + place, 60000);
        for (const [name, cmd] of STEPS) {
          const r = await rig.call('run', 'k', 'D=' + place + '; ' + cmd, 600000);
          const ms = r.code === 0 ? r.ms : -1;
          ((res[name] ??= {})[label] ??= {})[place] ??= [];
          res[name][label][place].push(ms);
          if (r.code !== 0) console.log(`  ! ${label} ${place} ${name}: code ${r.code} ${r.err.slice(-200)}`);
        }
      }
    } finally { await rig.close(); }
  }
  console.log(`rep ${rep + 1}/${REPS} done`);
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
console.log(`\n${ENGINE}: median ms of ${REPS} (A = old kernel, B = new)`);
console.log('step'.padEnd(30) + '/root A'.padStart(9) + '/root B'.padStart(9) + '/tmp A'.padStart(9) + '/tmp B'.padStart(9));
for (const [name] of STEPS) {
  const r = res[name];
  console.log(name.padEnd(30) + [r.A['/root/bench'], r.B['/root/bench'], r.A['/tmp/bench'], r.B['/tmp/bench']].map((x) => String(med(x)).padStart(9)).join(''));
}
console.log('RAW ' + JSON.stringify(res));
