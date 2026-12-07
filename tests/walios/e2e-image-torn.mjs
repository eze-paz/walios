// A disk image whose tail is torn (a crash mid-write, a lost flush): the image file is cut or
// padded with garbage while no kernel runs, then fresh kernels load it. Every record before the
// tear is kept, the torn tail is dropped (st.torn), the verified end (header f64 at 16) never
// stays past the cut, and the image takes writes again.
//   node tests/walios/e2e-image-torn.mjs <walios kernel dir> [assets dir]
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const C = checker();
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const IMG = { disk: '/root', opfs: '/root/sandpie' };
const run = async (id, c) => rig.call('run', id, c, 180000, IMG);
const show = (r) => JSON.stringify(r.out).slice(0, 300) + ' ' + String(r.err || '').slice(0, 300);
const stat = async (id) => { const r = await run(id, 'cat /proc/walios-disk'); const m = {}; for (const l of r.out.split('\n')) { const i = l.indexOf(' '); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1); } return m; };
const SUMS = 'cd /root/tt && find . -type f | sort | xargs md5sum';
// the page edits the image file while no kernel holds it
const img = (name, op) => rig.page.evaluate(async ({ name, op }) => {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('.walios-image');
  const fh = await d.getFileHandle(name), f = await fh.getFile();
  const vend = new DataView(await f.slice(16, 24).arrayBuffer()).getFloat64(0, true);
  if (op.cut || op.pad) {
    const w = await fh.createWritable({ keepExistingData: true });
    if (op.cut) await w.truncate(op.cut === 'vend' ? vend - 1000 : f.size - op.cut);
    if (op.pad) { const b = new Uint8Array(op.pad); for (let i = 0; i < b.length; i++) b[i] = (i * 131 + 7) & 255; await w.write({ type: 'write', position: f.size, data: b }); }
    await w.close();
  }
  const g = await fh.getFile();
  return { before: f.size, size: g.size, vend: new DataView(await g.slice(16, 24).arrayBuffer()).getFloat64(0, true), vendBefore: vend };
}, { name, op });
try {
  // 1. files, then the last one written alone in its own pass (the record the cut tears)
  let A = await boot();
  let r = await run(A, 'set -e; mkdir -p /root/tt; for i in $(seq 20); do echo file$i > /root/tt/f$i; done; ' + SUMS);
  const sum1 = r.out;
  r = await run(A, 'echo last-one > /root/tt/last; echo ok');
  const name = (await stat(A)).file.split(' ')[0];
  await rig.call('terminate', A);
  let e = await img(name, { cut: 5 });
  C.check('setup: the last record cut by 5 bytes', e.size === e.before - 5, JSON.stringify(e));
  let F = await boot();
  r = await run(F, SUMS + '; test -e /root/tt/last && echo LAST || echo nolast');
  C.check('a fresh kernel keeps every record before the tear, and drops the torn one', r.out === sum1 + 'nolast\n', show(r));
  let s = await stat(F);
  C.check('... and counts the torn tail', +s.torn > 0 && s.errors === '0', JSON.stringify(s));
  r = await run(F, 'echo again > /root/tt/last; cat /root/tt/last');
  await rig.call('terminate', F);
  let G = await boot();
  r = await run(G, 'cat /root/tt/last');
  C.check('the image takes writes after the cut, and keeps them', r.out === 'again\n', show(r));
  await rig.call('terminate', G);

  // 2. garbage after the last record (a write that never finished its bytes)
  e = await img(name, { pad: 300 });
  C.check('setup: 300 bytes of garbage after the last record', e.size === e.before + 300, JSON.stringify(e));
  F = await boot();
  r = await run(F, SUMS + " | grep -v '/last$'; cat /root/tt/last");
  C.check('garbage after the records is dropped, every file kept', r.out === sum1 + 'again\n', show(r));
  s = await stat(F);
  C.check('... counted as torn', +s.torn >= 300, JSON.stringify(s));
  r = await run(F, 'echo after-garbage > /root/tt/g; echo ok');
  await rig.call('terminate', F);
  G = await boot();
  r = await run(G, 'cat /root/tt/g; ' + SUMS + ' | wc -l');
  C.check('writes after it are kept', r.out === 'after-garbage\n22\n', show(r));

  // 3. a cut below the verified end (bytes lost under it): a 6 MB file moves the verified end
  //    past it, the cut lands inside that file's record
  r = await run(G, 'head -c 6000000 /dev/urandom > /root/tt/big; sleep 3; echo ok');   // a tick pass sets the verified end
  r = await run(G, 'true');
  const name2 = (await stat(G)).file.split(' ')[0];
  await rig.call('terminate', G);
  e = await img(name2, { });
  // without shared handles (Firefox, Safari) there is no verified end: every load checks every record
  const hasVend = e.vend > 0;
  if (!hasVend) { console.log('  skip the cut below the verified end (no verified end: no shared handles)'); r = await run(await boot(), 'echo after-cut > /root/tt/c; echo ok'); }
  else {
  C.check('setup: the verified end is past the 6 MB file', e.vend > 6000000 && e.vend <= e.size, JSON.stringify(e));
  e = await img(name2, { cut: 'vend' });
  C.check('setup: cut 1,000 bytes below the verified end', e.size === e.vendBefore - 1000, JSON.stringify(e));
  F = await boot();
  r = await run(F, 'test -e /root/tt/big && echo BIG || echo nobig; ' + SUMS + ' | wc -l');
  C.check('the record cut below the verified end is dropped, the rest kept', r.out === 'nobig\n22\n', show(r));
  r = await run(F, 'echo after-cut > /root/tt/c; echo ok');
  await rig.call('terminate', F);
  e = await img(name2, { });
  C.check('the verified end came back to the cut (records after it are checked again)', e.vend <= e.size && e.vend < e.vendBefore + 1, JSON.stringify(e));
  }
  G = await boot();
  r = await run(G, 'cat /root/tt/c; cat /root/tt/last; cat /root/tt/g');
  C.check('a fresh kernel after all three tears reads every kept file', r.out === 'after-cut\nagain\nafter-garbage\n', show(r));
  s = await stat(G);
  C.check('... with no image errors', s.errors === '0', JSON.stringify(s));
} catch (e) { C.check('no exception', false, e && e.stack || e); }
finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
