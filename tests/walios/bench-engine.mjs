// Where the worker engine (cross-origin isolated: a Web Worker per process, syscalls served on
// the kernel thread over SharedArrayBuffer) loses time against the in-process engine (JSPI, one
// thread): process starts, plain syscalls, /root calls -- each isolated by one walios run timed
// from inside (date +%s%N around the loop). Engines alternate per repetition. Headless.
//
//   node tests/walios/bench-engine.mjs            REPS=3  KERNEL_DIR=<dir> (default walios/)
// Prints per-operation cost (us) per engine.
import path from 'node:path';
import { startRig, repoRoot } from './lib-kernel-rig.mjs';

const REPS = +(process.env.REPS || 3);
const KDIR = process.env.KERNEL_DIR || path.join(repoRoot, 'kernel');
// [name, ops, script]: the script prints the loop's elapsed ns on its last line
const T = (body) => ({ host: true, body });   // timed from the host, minus an empty run
const PY = (body) => `python3 -c "
import os, time
t0 = time.perf_counter_ns()
${body}
print(time.perf_counter_ns() - t0)"`;
const ONLY = process.env.STEPS ? new RegExp(process.env.STEPS) : null;
const STEPS0 = [
  ['sh arithmetic loop (no syscalls)', 20000, T('i=0; while [ $i -lt 20000 ]; do i=$((i+1)); done')],
  ['process start: sh -c :', 100, T('i=0; while [ $i -lt 100 ]; do sh -c :; i=$((i+1)); done')],
  ['process start: /bin/true (exec)', 100, T('i=0; while [ $i -lt 100 ]; do /bin/true; i=$((i+1)); done')],
  ['pipeline: echo | cat', 100, T('i=0; while [ $i -lt 100 ]; do echo x | cat >/dev/null; i=$((i+1)); done')],
  ['python start', 5, T('for i in 1 2 3 4 5; do python3 -c pass; done')],
  ['syscall getppid (python)', 20000, PY(`for _ in range(20000): os.getppid()`)],
  ['stat /tmp file (python)', 5000, 'echo x > /tmp/bf; ' + PY(`for _ in range(5000): os.stat('/tmp/bf')`)],
  ['stat /root file (python)', 5000, 'echo x > /root/bf; ' + PY(`for _ in range(5000): os.stat('/root/bf')`)],
  ['open+read+close /tmp (python)', 2000, PY(`for _ in range(2000):\n  f = os.open('/tmp/bf', os.O_RDONLY); os.read(f, 64); os.close(f)`)],
  ['open+read+close /root (python)', 2000, PY(`for _ in range(2000):\n  f = os.open('/root/bf', os.O_RDONLY); os.read(f, 64); os.close(f)`)],
  ['write 4 KB x2000 /tmp (python)', 2000, PY(`f = os.open('/tmp/bw', os.O_WRONLY | os.O_CREAT | os.O_TRUNC)\nfor _ in range(2000): os.write(f, b'x' * 4096)\nos.close(f)`)],
  ['write 4 KB x2000 /root (python)', 2000, PY(`f = os.open('/root/bw', os.O_WRONLY | os.O_CREAT | os.O_TRUNC)\nfor _ in range(2000): os.write(f, b'x' * 4096)\nos.close(f)`)],
  ['create+unlink /root x200 (python)', 200, PY(`for i in range(200):\n  p = '/root/bc%d' % i; f = os.open(p, os.O_WRONLY | os.O_CREAT); os.close(f); os.unlink(p)`)],
  ['create+unlink /tmp x200 (python)', 200, PY(`for i in range(200):\n  p = '/tmp/bc%d' % i; f = os.open(p, os.O_WRONLY | os.O_CREAT); os.close(f); os.unlink(p)`)],
];
const STEPS = STEPS0.filter(([n]) => !ONLY || ONLY.test(n));
const res = {};   // step -> engine -> [us per op]
for (let rep = 0; rep < REPS; rep++) {
  for (const eng of rep % 2 ? ['nocoi', 'coi'] : ['coi', 'nocoi']) {
    const rig = await startRig({ nocoi: eng === 'nocoi', kernelDir: KDIR });
    try {
      await rig.call('boot', 'k', { opfs: true });
      await rig.call('run', 'k', 'python3 -c pass; true', 180000);   // warm: python fetched, caches filled
      let base = Infinity; for (let i = 0; i < 3; i++) base = Math.min(base, (await rig.call('run', 'k', 'true', 60000)).ms);
      for (const [name, ops, script] of STEPS) {
        const r = await rig.call('run', 'k', script.host ? script.body : script, 600000);
        const ns = script.host ? (r.ms - base) * 1e6 : +(r.out.trim().split('\n').pop());
        const us = r.code === 0 && ns > 0 ? ns / 1000 / ops : -1;
        ((res[name] ??= {})[eng] ??= []).push(us);
        if (us < 0) console.log(`  ! ${eng} ${name}: code ${r.code} ${(r.out + r.err).slice(-300)}`);
      }
    } finally { await rig.close(); }
  }
  console.log(`rep ${rep + 1}/${REPS} done`);
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
console.log(`\nus per operation, median of ${REPS}`);
console.log('step'.padEnd(36) + 'worker'.padStart(11) + 'in-proc'.padStart(11));
for (const [name] of STEPS) console.log(name.padEnd(36) + med(res[name].coi).toFixed(1).padStart(11) + med(res[name].nocoi).toFixed(1).padStart(11));
