#!/usr/bin/env node
// C regression tests in the real kernel (headless Chromium): each program given must exit 0 and end
// its output with PASS. tests/c/run.sh builds them from tests/c/src-kernel and calls this.
//   node tests/e2e/e2e-c.mjs <test.wasm>...
import fs from 'node:fs';
import path from 'node:path';
import { startRig } from '../lib/lib-kernel-rig.mjs';

const files = process.argv.slice(2);
if (!files.length) { console.error('usage: e2e-c.mjs <test.wasm>...'); process.exit(2); }
const rig = await startRig({}), p = rig.page;
let bad = 0;
for (const f of files) {
  const name = path.basename(f, '.wasm');
  // a kernel of its own for each: one test's leftovers cannot reach the next
  const r = await p.evaluate(async ([id, b64]) => {
    await RIG.boot(id, {});
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const out = await RIG.run(id, `chmod +x /tmp/${id} && /tmp/${id}`, 30000, { blobs: { ['/tmp/' + id]: bytes } });
    RIG.terminate(id); return out;
  }, [name, fs.readFileSync(f).toString('base64')]);
  const ok = r.code === 0 && r.out.trim().split('\n').pop() === 'PASS';
  if (!ok) bad++;
  console.log(ok ? `ok   ${name}` : `FAIL ${name} (${r.code})\n     | ${r.out.trim()}\n     ! ${r.err.trim().slice(-400)}`);
}
await rig.close();
console.log(`---\npass=${files.length - bad} fail=${bad} (real kernel)`);
process.exit(bad ? 1 : 0);
