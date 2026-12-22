// node run again and again in one kernel: every run answers.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-node-rerun.mjs      (headless; RUNS=10, RUN_MS=10000)
// In WebKit every second `node -e` hung (2026-12-22): a finished node worker, which has closed itself,
// went into the kernel's pool of reusable workers and the next node process waited for it forever.
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const RUNS = +(process.env.RUNS || 10), MS = +(process.env.RUN_MS || 10000);
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const c = checker();
const answered = (r, want) => r.code === 0 && r.out === want;
const show = (r) => JSON.stringify({ code: r.code, out: r.out, err: r.err, ms: r.ms });

for (const [name, opts] of [['desktop', {}], ['iPhone user agent', { userAgent: IPHONE }]]) {
  const rig = await startRig(opts);
  try {
    console.log('# ' + rig.browser.browserType().name() + ' ' + rig.browser.version() + ', ' + name);
    await rig.call('boot', 'k', { wisp: false, opfs: false });
    for (let i = 1; i <= RUNS; i++) {
      const r = await rig.call('run', 'k', 'node -e "console.log(40+2)"', MS);
      c.check(`run ${i}: node answers (${r.ms} ms)`, answered(r, '42\n'), show(r));
    }
    // the same inside one shell, and a node that starts a node
    const loop = await rig.call('run', 'k', 'for i in 1 2 3 4; do node -p "$i*2"; done', 2 * MS);
    c.check(`4 nodes in one shell (${loop.ms} ms)`, answered(loop, '2\n4\n6\n8\n'), show(loop));
    const child = await rig.call('run', 'k', `node -e "for (let i = 0; i < 3; i++) process.stdout.write(require('child_process').execFileSync('node', ['-p', String(i)]))"`, 2 * MS);
    c.check(`3 nodes started by a node (${child.ms} ms)`, answered(child, '0\n1\n2\n'), show(child));
    const code = await rig.call('run', 'k', 'node -e "process.exit(3)"; echo $?; node -p 1', 2 * MS);
    c.check(`node after a node that called process.exit (${code.ms} ms)`, answered(code, '3\n1\n'), show(code));
  } finally { await rig.close(); }
}
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
