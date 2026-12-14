// A new kernel never boots with a stale package-index.json from the browser cache. sandpie-server
// sent the index with max-age=86400; a browser that had it kept it a day, every new kernel read that
// copy, and a file added since (git moved to the farm package) was "not in the package index" in
// every sandpie chat (2026-12-14). The rig serves the index the same way here.
//   node tests/e2e/pkg-index-cached.mjs
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const rig = await startRig({ indexCacheControl: 'public, max-age=86400' }); const c = checker();
const src = rig.index.packages.jq.file, late = 'late-added/' + src.split('/').pop();
await rig.call('boot', 'a', {});
let r = await rig.call('run', 'a', 'jq --version', 60000, { manifest: { jq: 'pkg:' + src } });
c.check('first kernel read (and the browser cached) the index', r.code === 0 && /jq-/.test(r.out), r.out + r.err);
rig.index.files[late] = { ...rig.index.files[src] };
await rig.call('boot', 'b', {});   // a new kernel, right away (no 10 s re-read window)
r = await rig.call('run', 'b', 'lateprog --version', 60000, { manifest: { lateprog: 'pkg:' + late } });
c.check('new kernel sees a file added after the browser cached the index', r.code === 0 && /jq-/.test(r.out), (r.out + r.err).slice(-400));
await rig.close(); console.log(c.passed + ' passed, ' + c.failed + ' failed'); process.exit(c.failed ? 1 : 0);
