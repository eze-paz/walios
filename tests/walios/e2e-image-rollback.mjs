// The way back out of the disk image (wali-worker.js dskExport, the host's fsop 'export';
// sandpie-worker.js _wsfsInit runs it when _IMG_ROLLBACK is set or SandpieWsfs.rollback() asked):
// a plain-OPFS workspace moves into the image, changes there (edits, a delete, chmod, a symlink,
// an mtime, an odd name), then the export -- plain OPFS must be what the image held, with the
// bridge's metadata, the app store untouched, the image emptied and the old layout kept.
// Headless Chromium, a fresh profile.
//   node tests/walios/e2e-image-rollback.mjs <walios kernel dir> [walios assets dir]
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod');
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const C = checker();
const rig = await startRig({ kernels: { K: KDIR }, route });
let kn = 0;
const boot = async (scope) => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope, base: '/k/K/' }); return id; };
const MIG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] } };
const clean = (s) => String(s || '').replace(/\[host\] (OPFS lazily|loaded|engine)[^\n]*\n/g, '');
const run = async (id, c, o) => { const r = await rig.call('run', id, c, 120000, o); r.err = clean(r.err); return r; };
const show = (r) => JSON.stringify(r.out) + ' ' + String(r.err).slice(0, 400);
// plain OPFS and walios-fsmeta, as the page sees them
const plain = () => rig.page.evaluate(async () => {
  const root = await navigator.storage.getDirectory(), out = { files: {}, dirs: [] };
  const walk = async (d, rel) => { for await (const [n, h] of d.entries()) { const r = rel ? rel + '/' + n : n; if (!rel && n === '.walios-image') continue;
    if (h.kind === 'directory') { out.dirs.push(r); await walk(h, r); } else out.files[r] = await (await h.getFile()).text(); } };
  await walk(root, '');
  out.meta = await new Promise((res) => { const q = indexedDB.open('walios-fsmeta', 1); q.onupgradeneeded = () => q.result.createObjectStore('modes');
    q.onsuccess = () => { const tx = q.result.transaction('modes', 'readonly'), s = tx.objectStore('modes'), k = s.getAllKeys(), v = s.getAll();
      tx.oncomplete = () => { const m = {}; (k.result || []).forEach((key, i) => { m[String(key).replace('\u0000', '~')] = v.result[i]; }); q.result.close(); res(m); }; }; });
  const sd = await root.getDirectoryHandle('.walios-image');
  out.img = {}; for await (const [n, h] of sd.entries()) if (h.kind === 'file') { const f = await h.getFile(); out.img[n] = /\.json$/.test(n) ? await f.text() : f.size; }
  return out;
});
try {
  // 1. a plain-OPFS workspace
  await rig.page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const put = async (rel, text) => { const ps = rel.split('/'); let d = root; for (const s of ps.slice(0, -1)) d = await d.getDirectoryHandle(s, { create: true }); const w = await (await d.getFileHandle(ps.at(-1), { create: true })).createWritable(); await w.write(text); await w.close(); };
    await put('docs/a.txt', 'alpha'); await put('old.txt', 'deleted later'); await put('gone/x.txt', 'whole folder deleted later');
    await put('bin/run.sh', '#!/bin/sh\necho ran\n'); await put('sandpie/keep.txt', 'app store'); await put('.sandpie-cloudcache/c', 'cache');
    await new Promise((res) => { const q = indexedDB.open('walios-fsmeta', 1); q.onupgradeneeded = () => q.result.createObjectStore('modes');
      q.onsuccess = () => { const tx = q.result.transaction('modes', 'readwrite'), s = tx.objectStore('modes'); s.put(0o755, 'bin/run.sh'); s.put(0o600, 'sandpie/keep.txt'); tx.oncomplete = () => { q.result.close(); res(); }; }; });
  });
  // 2. into the image, and changed there
  const A = await boot('sandpie');
  let r = await run(A, 'cat /root/docs/a.txt', MIG);
  C.check('the workspace moved into the image', r.out === 'alpha' && /moved into the disk image/.test(r.err), show(r));
  r = await run(A, [
    'set -e', 'echo changed > /root/docs/a.txt', 'rm /root/old.txt', 'rm -r /root/gone',
    'mkdir -p /root/new/deep /root/emptydir', 'echo secret > /root/new/key', 'chmod 600 /root/new/key', 'ln -s ../docs/a.txt /root/new/link',
    'echo dated > /root/new/deep/d.txt', 'touch -t 200102030405.06 /root/new/deep/d.txt', 'echo odd > "/root/new/b\\\\s.txt"', 'chown 1000:1000 /root/new/deep',
    'echo M'].join('\n'), MIG);
  C.check('changes made in the image', r.code === 0 && /M/.test(r.out), show(r));
  const before = await plain();
  C.check('plain OPFS does not have them yet', before.files['docs/a.txt'] === 'alpha' && !before.files['new/key'], JSON.stringify(before.files));
  // 3. the export
  // two kernels with the image mounted (two tabs) export at the same moment: one moves it out,
  // the other finds that done inside the lock and writes nothing (its view is stale)
  const A2 = await boot('sandpie');
  r = await run(A2, 'echo mounted', MIG);
  C.check('a second kernel has the image mounted', r.code === 0 && /mounted/.test(r.out), show(r));
  const EXP = { op: 'export', skip: ['.sandpie-cloudcache', 'sandpie_config.json'], disk: '/root', opfs: '/root/sandpie' };
  const [x1, x2] = await Promise.all([rig.call('fsop', A, EXP), rig.call('fsop', A2, EXP)]);
  const x = x1 && x1.already ? x2 : x1, xo = x1 && x1.already ? x1 : x2;
  C.check('two exports at once: one exports, the other finds it done', x && x.ok && !x.already && xo && xo.ok && xo.already === true, JSON.stringify([x1, x2]));
  C.check('export: ok', x && x.ok && x.files >= 5 && x.removed >= 2, JSON.stringify(x));
  C.check('files unchanged since the migration are not written again', x && x.same >= 1, JSON.stringify(x));
  const p = await plain();
  C.check('edited files have their new bytes', p.files['docs/a.txt'] === 'changed\n', JSON.stringify(p.files));
  C.check('files deleted in the image are gone (a file, a folder)', !('old.txt' in p.files) && !p.dirs.includes('gone'), JSON.stringify(Object.keys(p.files)) + ' ' + p.dirs);
  C.check('new files, folders and odd names are there', p.files['new/key'] === 'secret\n' && p.files['new/deep/d.txt'] === 'dated\n' && p.dirs.includes('emptydir') && p.files['new/b\uf05cs.txt'] === 'odd\n', JSON.stringify(Object.keys(p.files)) + ' ' + p.dirs);
  C.check('modes, a symlink, an mtime and an owner in walios-fsmeta', p.meta['new/key'] === 0o600 && p.meta['bin/run.sh'] === 0o755 && p.meta['new/link'] === 0o120777 && p.files['new/link'] === '../docs/a.txt'
    && Array.isArray(p.meta['~mt:new/deep/d.txt']) && p.meta['~mt:new/deep/d.txt'][0] === Date.UTC(2001, 1, 3, 4, 5, 6) && JSON.stringify(p.meta['~ow:new/deep']) === '[1000,1000]', JSON.stringify(p.meta));
  C.check('the app store and skipped folders are untouched', p.files['sandpie/keep.txt'] === 'app store' && p.meta['sandpie/keep.txt'] === 0o600 && p.files['.sandpie-cloudcache/c'] === 'cache', JSON.stringify(p.meta));
  C.check('the image is emptied and marked rolled back', p.img['a.img'] === 0 && !p.img['migrated.json'] && /"reason":"rollback"/.test(p.img['legacy.json'] || ''), JSON.stringify(p.img));
  r = await run(A, 'echo after > /root/after.txt; echo M', MIG);
  const p2 = await plain();
  C.check('the exporting kernel never writes the image again', p2.img['a.img'] === 0, JSON.stringify(p2.img));
  await rig.call('terminate', A);
  // 4. after: the old layout, as main runs it (every /root on the bridge)
  const B = await boot('');
  r = await run(B, 'cat /root/docs/a.txt; stat -c %a /root/new/key; readlink /root/new/link; cat /root/new/link; stat -c %Y /root/new/deep/d.txt; stat -c %u /root/new/deep; cat "/root/new/b\\\\s.txt"; test -e /root/old.txt || echo noold', { opfs: '/root' });
  C.check('the bridge (main\'s layout) sees the workspace as the image had it', r.out === 'changed\n600\n../docs/a.txt\nchanged\n' + Date.UTC(2001, 1, 3, 4, 5, 6) / 1000 + '\n1000\nodd\nnoold\n', show(r));
  const S = await boot('sandpie');
  r = await rig.call('fsop', S, { op: 'state', disk: '/root', opfs: '/root/sandpie', diskMigrate: MIG.diskMigrate });
  C.check('the image stays off in this browser (no new migration)', r.ok && r.image === false && r.legacy && r.legacy.reason === 'rollback', JSON.stringify(r));
  await rig.call('terminate', S);
  // 5. a workspace that does not fit twice in the browser's storage stays on the bridge (quota faked low)
  const Q = await boot('sandpie');
  r = await run(Q, 'ls /root | head -2', { disk: '/root', opfs: '/root/sandpie', diskStore: '.img-q', diskMigrate: { skip: ['.sandpie-cloudcache', '.walios-image'], quota: 1 } });
  C.check('it says why', /does not fit a second time/.test(r.err), show(r));
  r = await rig.call('fsop', Q, { op: 'state', disk: '/root', opfs: '/root/sandpie', diskStore: '.img-q' });
  C.check('not enough storage for a second copy: no migration, the bridge stays', r.ok && r.image === false && r.legacy && r.legacy.reason === 'quota', JSON.stringify(r));
} catch (e) { C.check('no exception', false, e && e.stack || e); }
finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
