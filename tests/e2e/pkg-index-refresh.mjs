// A pkg: file added to package-index.json after a warm kernel read the index still loads: the
// kernel re-reads the index (uncached) on a miss instead of answering 404 from its old copy
// (sandpie, 2026-12-14: a pooled kernel had the index from before git moved to the farm package,
// and git died "failed to load pkg:farm-.../git.wasm: expected magic word ... found 66 61 72 6d",
// the 404 text compiled as wasm). A name in no index fails with its HTTP status.
//   node tests/e2e/pkg-index-refresh.mjs
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const rig = await startRig(); const c = checker();
await rig.call('boot', 'k', {});
const run = (sh, manifest) => rig.call('run', 'k', sh, 60000, { manifest });
// the kernel reads the index (a pkg: program), then a file appears in it under a new name
const src = rig.index.packages.jq.file, late = 'late-added/' + src.split('/').pop();
let r = await run('jq --version', { jq: 'pkg:' + src });
c.check('warm kernel read the index', r.code === 0 && /jq-/.test(r.out), r.out + r.err);
await new Promise((ok) => setTimeout(ok, 10500));   // the re-read happens at most every 10 s
rig.index.files[late] = { ...rig.index.files[src] };
r = await run('lateprog --version', { lateprog: 'pkg:' + late });
c.check('file added later loads', r.code === 0 && /jq-/.test(r.out), (r.out + r.err).slice(-400));
r = await run('nope --version; echo rc=$?', { nope: 'pkg:no-such/thing.wasm' });
c.check('missing file: HTTP status, not wasm magic', /HTTP 404/.test(r.out + r.err) && !/magic word/.test(r.out + r.err), (r.out + r.err).slice(-400));
await rig.close(); console.log(c.passed + ' passed, ' + c.failed + ' failed'); process.exit(c.failed ? 1 : 0);
