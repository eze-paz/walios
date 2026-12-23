// A run that may write only in some folders (m.diskWritable on the disk image, m.opfsWritable on
// the bridge): making what is already there outside them is EEXIST, as on Linux's read-only
// filesystems, so `mkdir -p /root/projects/mine` works when only projects/mine is writable. A NEW
// name outside them is still EROFS. Headless Chromium, a fresh profile.
//   node tests/e2e/e2e-ro-exists.mjs [walios kernel dir]
import path from 'node:path';
import { startRig, checker, repoRoot } from '../lib/_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const C = checker();
const rig = await startRig({ kernels: { K: KDIR }, disk: true });
const LAYOUTS = [
  ['disk image', { scope: 'app' }, { disk: '/root', opfs: '/root/app' }, { diskWritable: ['projects/mine'] }],
  ['bridge', { scope: '' }, { opfs: '/root' }, { opfsWritable: ['projects/mine'] }],
];
try {
  for (const [name, bo, base, fence] of LAYOUTS) {
    const id = 'k-' + name.replace(' ', ''), sh = (c, x) => rig.call('run', id, c, 60000, Object.assign({}, base, x));
    await rig.call('boot', id, Object.assign({ opfs: true, base: '/k/K/' }, bo));
    await sh('mkdir -p /root/projects/mine /root/projects/other && echo o > /root/projects/other/f && ln -s f /root/projects/other/l; echo made');
    // a second kernel, so the fence applies from its first run and nothing is listed yet
    await rig.call('terminate', id); const id2 = id + '2';
    await rig.call('boot', id2, Object.assign({ opfs: true, base: '/k/K/' }, bo));
    const run = async (c) => { const q = await rig.call('run', id2, c + ' 2>&1; echo "rc=$?"', 60000, Object.assign({}, base, fence)); return String(q.out) + String(q.err || ''); };
    let o = await run('mkdir -p /root/projects/mine && echo x > /root/projects/mine/a && cat /root/projects/mine/a');
    C.check(name + ': mkdir -p of the writable folder by its full path', /^x$/m.test(o) && /rc=0/.test(o), o);
    o = await run('mkdir -p /root/projects/mine/new/deep && ls /root/projects/mine');
    C.check(name + ': mkdir -p of a new folder inside it', /new/.test(o) && /rc=0/.test(o), o);
    o = await run('mkdir -p /root/projects/other');
    C.check(name + ': mkdir -p of a folder that is there, outside it', /rc=0/.test(o), o);
    o = await run('mkdir /root/projects');
    C.check(name + ': mkdir of a folder that is there says so', /File exists/.test(o) && /rc=1/.test(o), o);
    o = await run('ln -s x /root/projects/other/l');
    C.check(name + ': ln -s over a name that is there says so', /File exists/.test(o) && /rc=1/.test(o), o);
    o = await run('mkdir -p /root/projects/other/new');
    C.check(name + ': a new folder outside it is still refused', /Read-only file system/.test(o) && /rc=1/.test(o), o);
    o = await run('echo z > /root/projects/other/f; rm -f /root/projects/other/f; cat /root/projects/other/f');
    C.check(name + ': writing and deleting outside it are still refused', /Read-only/.test(o) && /^o$/m.test(o), o);
    await rig.call('terminate', id2);
  }
} catch (e) { C.check('harness', false, String((e && e.stack) || e)); }
finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
