// A tab still full of the page before it. After a reload the old page's program memories stay taken until the browser collects
// that page's garbage, and a kernel that found no room died ("walios exited (137)" / "(2)": the desktop's black screen, 2026-12-27).
//   node tests/e2e/e2e-reload-memory.mjs     (headless, under a minute; KERNEL_DIR=<an older kernel/> shows the failure)
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
const c = checker(), rig = await startRig();
// every shared memory the tab has room for, as an old page leaves them: held by nothing, not yet collected
const fill = () => rig.page.evaluate(() => { const a = []; try { while (a.length < 2000) a.push(new WebAssembly.Memory({ initial: 1, maximum: 32768, shared: true })); } catch (_) {} return a.length; });
const MANY = 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do (sleep 1; echo sub$i) & done; wait; echo done', all = (r) => r.code === 0 && /done/.test(r.out) && (r.out.match(/sub\d+/g) || []).length === 12;
const show = (r) => JSON.stringify(r).slice(0, 900);
try {
  let n = await fill(); console.log('  room for ' + n + ' memories');
  await rig.call('boot', 'a', {}); let r = await rig.call('run', 'a', MANY, 40000);
  c.check('a kernel starts in a tab full of an old page\'s memories, and its shell can fork', all(r), show(r));

  const going = rig.call('run', 'a', 'echo up; sleep 3; ' + MANY, 40000); await rig.page.waitForTimeout(1500); await fill();
  r = await going; c.check('a running shell forks although the tab filled up meanwhile', all(r), show(r));
  await rig.call('terminate', 'a');

  // really full: what the first kernel held is collected and taken too, until nothing more comes back
  await rig.page.evaluate(async () => { self.held = []; for (let quiet = 0, i = 0; quiet < 10 && i < 60; i++) { for (let j = 0; j < 8; j++) new ArrayBuffer(32 << 20); await new Promise((r) => setTimeout(r, 300));
    let k = 0; for (const maximum of [32768, 4096, 512, 64]) try { while (self.held.length < 9000) { self.held.push(new WebAssembly.Memory({ initial: 1, maximum, shared: true })); k++; } } catch (_) {} quiet = k ? 0 : quiet + 1; } });
  await rig.call('boot', 'b', {}); r = await rig.call('run', 'b', 'echo up', 30000);
  c.check('with no memory to be had a start still ends, and says why', r.code === 137 && /OUT OF MEMORY/.test(r.err), show(r));
} finally { await rig.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
