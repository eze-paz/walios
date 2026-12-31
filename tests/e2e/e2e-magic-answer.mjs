// A call that waits may answer 32343 (0x7e57, the number the kernel uses inside for "the vfork child is done").
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-magic-answer.mjs      (headless)
// It was turned into 0: a read of 32,343 bytes said "end of file", and a shell whose child was pid 32343 slept
// for good (pjdfstest rename/09, about one run in eight, 2026-12-31).
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const c = checker(), rig = await startRig({});
try {
  await rig.call('boot', 'k', {});
  const r = await rig.call('run', 'k', 'for n in 32342 32343 32344; do echo "n$n=$( (sleep 0.3; dd if=/dev/zero bs=$n count=1 2>/dev/null) | dd bs=65536 count=1 2>/dev/null | wc -c)."; done', 40000);
  for (const n of [32342, 32343, 32344]) c.check(`a read that waited returns all ${n} bytes`, r.out.includes(`n${n}=${n}.`), JSON.stringify({ out: r.out.slice(-300), err: (r.err || '').slice(-300) }));
} finally { await rig.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
